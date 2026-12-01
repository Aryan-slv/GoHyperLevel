import type { App } from '../core/app.js';
import { guessContactField, parseCsv } from '../core/csv.js';
import { parseJson } from '../core/db.js';
import { bad, type Ctx } from '../core/http.js';
import { errorText } from '../i18n/errors-en.js';
import { id as newId, now, slugify } from '../core/util.js';
import { getContact, upsertContact } from './contacts.js';
import { cleanCloseDate, cleanCurrency } from './opportunities.js';

/**
 * CSV import of contacts and opportunities (docs/import.md): which column goes where (guessed, then changed by the person),
 * a preview that writes nothing, and the run. Every record has an ID; a file may carry it (ours, or the one from the system
 * it comes from) to update that record. A file without IDs creates records with new ones.
 */

export interface ImportTarget {
  key: string;
  label: string;
  required: boolean;
}
export interface RowNote {
  row: number;
  error: string;
}
export interface ImportRequest {
  csv: string;
  /** Header → target key; '' skips the column; a header not named here is guessed. */
  mapping?: Record<string, string>;
  /** Rows before this part of the file (large files are sent in parts). */
  row_offset?: number;
  /** Name of the import: the source of new records that bring none. */
  name?: string;
  /** Comma-separated tags for every imported contact (for opportunities: their primary contact). */
  tags?: string;
  /** A row without a required value: skipped (default) or imported and reported. */
  required_rows?: 'skip' | 'report';
  /** What to do with records: create and update (default), only create new ones, or only update existing ones. */
  mode?: 'upsert' | 'create' | 'update';
}

const MAX_NOTES = 100;
const sourceOf = (req: ImportRequest) => String(req.name ?? '').trim().slice(0, 120) || 'CSV-Import';
const tagsOf = (req: ImportRequest) => String(req.tags ?? '').split(',').map((t) => t.trim()).filter(Boolean);
const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
/** Exports put an apostrophe in front of =, +, -, @ so spreadsheets do not run them (core/csv.ts csvSafe): take it off again. */
const unguard = (s: string) => s.trim().replace(/^'(?=[=+\-@])/, '');

function read(req: ImportRequest, guess: (header: string) => string | undefined, targets: ImportTarget[]) {
  const rows = parseCsv(String(req.csv ?? ''));
  if (rows.length < 2) throw bad('CSV braucht eine Kopfzeile und mindestens eine Zeile');
  const headers = rows[0].map((h) => h.trim());
  const known = new Set(targets.map((t) => t.key));
  const mapping: Record<string, string> = {};
  const taken = new Set<string>();
  // The person's choices first, then guesses for the other columns – one column per target.
  for (const h of headers) {
    const chosen = req.mapping?.[h];
    if (chosen !== undefined) {
      mapping[h] = known.has(chosen) ? chosen : '';
      if (mapping[h]) taken.add(mapping[h]);
    }
  }
  for (const h of headers) {
    if (mapping[h] !== undefined) continue;
    const g = guess(h);
    mapping[h] = g && known.has(g) && !taken.has(g) ? g : '';
    if (mapping[h]) taken.add(mapping[h]);
  }
  // A custom field with the same name as a column that went to a built-in field (e.g. a custom "Opportunity name") is filled
  // from that column too: the data is in the file, so it is not missing.
  const also: [number, string][] = [];
  for (const t of targets) {
    if (!t.key.startsWith('custom.') || taken.has(t.key)) continue;
    const i = headers.findIndex((h) => mapping[h] && !mapping[h].startsWith('custom.') && norm(h) === norm(t.label));
    if (i >= 0) (also.push([i, t.key]), taken.add(t.key));
  }
  const values = rows.slice(1).map((r) => {
    const v: Record<string, string> = {};
    headers.forEach((h, i) => {
      const cell = unguard(r[i] ?? '');
      if (mapping[h] && cell) v[mapping[h]] = cell;
    });
    for (const [i, key] of also) {
      const cell = unguard(r[i] ?? '');
      if (cell) v[key] = cell;
    }
    return v;
  });
  const sample: Record<string, string> = {};
  headers.forEach((h, i) => {
    const first: string[] = [];
    for (let r = 1; r < rows.length && first.length < 3; r++) if (rows[r][i]?.trim()) first.push(rows[r][i].trim().slice(0, 60));
    sample[h] = first.join('\n');
  });
  return {
    headers,
    mapping,
    sample,
    values,
    offset: Math.max(0, Number(req.row_offset) || 0),
    missing_required: targets.filter((t) => t.required && !taken.has(t.key)).map((t) => t.label),
  };
}

export type NoteKind = 'assigned' | 'pipeline' | 'stage' | 'required' | 'contact' | 'other';
const kindOf = (message: string): NoteKind => (message.startsWith('Pipeline') ? 'pipeline' : message.startsWith('Stufe') ? 'stage' : message.startsWith('Pflichtfeld') ? 'required' : /^(Kontakt|Ohne Name)/.test(message) ? 'contact' : 'other');

function report() {
  const errors: RowNote[] = [];
  const kinds: Partial<Record<NoteKind, number>> = {};
  return {
    errors,
    kinds,
    created: 0,
    updated: 0,
    skipped: 0,
    rows_missing_required: 0,
    note(row: number, error: string, kind: NoteKind = kindOf(error)) {
      kinds[kind] = (kinds[kind] ?? 0) + 1;
      if (errors.length < MAX_NOTES) errors.push({ row, error });
    },
  };
}

/** A row the chosen mode leaves alone: an existing record when only creating, an unknown one when only updating. */
const skipByMode = (mode: ImportRequest['mode'], exists: boolean) => (mode === 'create' && exists) || (mode === 'update' && !exists);

// --- contacts -------------------------------------------------------------------------------------------------------
const CONTACT_LABELS: [string, string][] = [
  ['id', 'ID'], ['first_name', 'Vorname'], ['last_name', 'Nachname'], ['name', 'Vollständiger Name'], ['email', 'E-Mail'], ['phone', 'Telefon'], ['company', 'Firma'], ['address', 'Adresse'], ['city', 'Ort'], ['postal_code', 'PLZ'], ['country', 'Land'], ['website', 'Webseite'], ['source', 'Quelle'], ['tags', 'Tags'], ['date_of_birth', 'Geburtstag'],
];

export function contactTargets(app: App, locationId: string): ImportTarget[] {
  return [
    ...CONTACT_LABELS.map(([key, label]) => ({ key, label, required: false })),
    ...app.db.all<{ key: string; label: string; is_required: number }>('SELECT key, label, is_required FROM custom_fields WHERE location_id = ? ORDER BY position, label', locationId).map((f) => ({ key: `custom.${f.key}`, label: f.label, required: !!f.is_required })),
  ];
}

function customGuess(targets: ImportTarget[], header: string) {
  const h = norm(header);
  const slug = `custom.${slugify(header).replace(/-/g, '_')}`;
  return targets.find((t) => t.key.startsWith('custom.') && (t.key === slug || norm(t.key.slice(7)) === h || norm(t.label) === h))?.key;
}

const findContact = (app: App, loc: string, ref: string) =>
  getContact(app, loc, ref) ?? parseJson(app.db.get<any>('SELECT * FROM contacts WHERE location_id = ? AND external_id = ?', loc, ref), ['tags', 'custom']);

export function importContacts(app: App, locationId: string, req: ImportRequest & { triggerWorkflows?: boolean }, preview: boolean) {
  const targets = contactTargets(app, locationId);
  const file = read(req, (h) => (['id', 'contactid', 'kontaktid'].includes(norm(h)) ? 'id' : (guessContactField(h) ?? customGuess(targets, h))), targets);
  const required = targets.filter((t) => t.required);
  const extraTags = tagsOf(req);
  const schema = app.services.objectSchema;
  const out = report();
  const touched: string[] = [];

  const one = (v: Record<string, string>, row: number) => {
    const input: Record<string, any> = { custom: {} };
    for (const [key, value] of Object.entries(v)) {
      if (key === 'tags') input.tags = value.split(/[,;|]/).map((t) => t.trim()).filter(Boolean);
      else if (key.startsWith('custom.')) input.custom[key.slice(7)] = value;
      else if (key !== 'id') input[key] = value;
    }
    const byId = v.id ? findContact(app, locationId, v.id) : undefined;
    const email = String(input.email ?? '').toLowerCase();
    const existing =
      byId ??
      (email ? parseJson(app.db.get<any>('SELECT * FROM contacts WHERE location_id = ? AND email = ?', locationId, email), ['tags', 'custom']) : undefined) ??
      (input.phone ? parseJson(app.db.get<any>('SELECT * FROM contacts WHERE location_id = ? AND phone = ?', locationId, input.phone), ['tags', 'custom']) : undefined);
    if (!existing && !input.email && !input.phone && !input.first_name && !input.last_name && !input.name) {
      out.skipped++;
      return out.note(row, 'Ohne Name, E-Mail und Telefon – übersprungen');
    }
    if (skipByMode(req.mode, !!existing)) return void out.skipped++;
    // Bad values refuse the row; a missing required value does not (it is imported and reported).
    if (schema) input.custom = schema.validate(locationId, 'contact', input.custom, { partial: true, current: existing?.custom ?? {}, recordId: existing?.id });
    // Required values are asked of new records; an update may carry just the columns it changes.
    const missing = existing ? [] : required.filter((t) => [undefined, null, ''].includes(input.custom[t.key.slice(7)]));
    if (missing.length) {
      out.rows_missing_required++;
      out.note(row, `Pflichtfeld fehlt: ${missing.map((t) => t.label).join(', ')}`);
      if (req.required_rows !== 'report') return void out.skipped++;
    }
    if (preview) return void (existing ? out.updated++ : out.created++);
    if (existing) input.id = existing.id;
    const r = upsertContact(app, locationId, input, { source: sourceOf(req), tags: extraTags, quiet: !req.triggerWorkflows });
    // An ID from another system stays with the record, so importing the file again updates it.
    if (r.created && v.id) app.db.run('UPDATE contacts SET external_id = ? WHERE id = ?', v.id.slice(0, 120), r.contact.id);
    r.created ? out.created++ : out.updated++;
    touched.push(r.contact.id);
  };

  const all = () =>
    file.values.forEach((v, i) => {
      const row = file.offset + i + 2;
      try {
        one(v, row);
      } catch (e) {
        out.skipped++;
        out.note(row, (e as Error).message);
      }
    });
  preview ? all() : app.db.tx(all);
  return { file, targets, out, touched };
}

// --- opportunities --------------------------------------------------------------------------------------------------
const DEAL_LABELS: [string, string, string[]][] = [
  ['id', 'ID', ['opportunityid', 'dealid']],
  ['name', 'Name', ['opportunityname', 'dealname', 'title', 'titel']],
  ['value', 'Wert', ['leadvalue', 'monetaryvalue', 'amount', 'betrag']],
  ['currency', 'Währung', []],
  ['status', 'Status', []],
  ['pipeline', 'Pipeline', ['pipelinename', 'pipelineid']],
  ['stage', 'Stufe', ['stagename', 'pipelinestage', 'stageid', 'pipelinestageid']],
  ['source', 'Quelle', ['opportunitysource']],
  ['expected_close_date', 'Erwarteter Abschluss', ['expectedclose', 'closedate', 'expectedclosedate']],
  ['lost_reason', 'Verlustgrund', ['lostreason', 'lostreasonname']],
  // The team member who works the deal. Not "owner": in a file that is data (the owner of a property …) and stays a field.
  ['assigned_to', 'Zugewiesen an', ['assigned', 'assignedto', 'assigneduser', 'zuständig']],
  ['contact_id', 'Kontakt-ID', ['contactid']],
  ['contact_email', 'Kontakt-E-Mail', ['email', 'contactemail']],
  ['contact_phone', 'Kontakt-Telefon', ['phone', 'telefon', 'contactphone']],
  ['contact_name', 'Kontaktname', ['contactname', 'contact', 'kontakt', 'fullname']],
  ['tags', 'Tags', ['tag']],
  ['notes', 'Notizen', ['note', 'notiz']],
];

export function dealTargets(app: App, locationId: string): ImportTarget[] {
  const props: { key: string; label: string; required?: boolean }[] = app.services.objectSchema?.defs(locationId, 'opportunity') ?? [];
  return [...DEAL_LABELS.map(([key, label]) => ({ key, label, required: false })), ...props.map((p) => ({ key: `custom.${p.key}`, label: p.label, required: !!p.required }))];
}

/** "$1,500.00", "1.500,50 €" or "1500" → 1500 / 1501 (deal values are whole amounts). */
export function parseAmount(raw: string): number | undefined {
  let s = raw.replace(/[^\d.,-]/g, '');
  if (!/\d/.test(s)) return undefined;
  const decimal = /[.,]\d{1,2}$/.exec(s)?.[0];
  if (decimal) s = s.slice(0, -decimal.length);
  const n = Number(s.replace(/[.,]/g, '') + (decimal ? `.${decimal.slice(1)}` : ''));
  return Number.isFinite(n) ? Math.round(n) : undefined;
}

const STATUS_WORDS: Record<string, string> = { open: 'open', offen: 'open', won: 'won', gewonnen: 'won', lost: 'lost', verloren: 'lost', abandoned: 'abandoned', aufgegeben: 'abandoned' };

function isoDate(raw: string): string | null {
  if (/^\d{4}-\d{2}-\d{2}/.test(raw)) return cleanCloseDate(raw);
  const t = Date.parse(raw);
  if (Number.isNaN(t)) throw new Error('Erwarteter Abschluss: Datum als JJJJ-MM-TT angeben');
  const d = new Date(t);
  return cleanCloseDate(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`);
}

export function importOpportunities(app: App, locationId: string, req: ImportRequest & { pipeline_id?: string; stage_id?: string; unknown_pipeline?: 'skip' | 'default' }, preview: boolean) {
  const { db } = app;
  const targets = dealTargets(app, locationId);
  const file = read(
    req,
    (h) => {
      const n = norm(h);
      return DEAL_LABELS.find(([key, label, also]) => n === norm(key) || n === norm(label) || also.includes(n))?.[0] ?? customGuess(targets, h);
    },
    targets,
  );
  const mapped = new Set(Object.values(file.mapping));
  if (!['id', 'contact_id', 'contact_email', 'contact_phone', 'contact_name'].some((k) => mapped.has(k))) file.missing_required.unshift('Kontakt (ID, E-Mail, Telefon oder Name)');
  const required = targets.filter((t) => t.required);
  const schema = app.services.objectSchema;
  const links = app.services.associations as { link(loc: string, a: { type: string; id: string }, b: { type: string; id: string }): unknown };
  const pipelines = db.all<any>('SELECT * FROM pipelines WHERE location_id = ? ORDER BY created_at', locationId).map((p) => parseJson(p, ['stages'])!);
  const users = db.all<{ id: string; name: string; email: string }>('SELECT id, name, email FROM users');
  const by = <T extends { id: string; name: string }>(list: T[], ref: string) => list.find((x) => x.id === ref) ?? list.find((x) => x.name.trim().toLowerCase() === ref.trim().toLowerCase());
  const out = report();
  const extraTags = tagsOf(req);

  const one = (v: Record<string, string>, row: number) => {
    const existing = v.id ? db.get<any>('SELECT * FROM opportunities WHERE location_id = ? AND (id = ? OR external_id = ?)', locationId, v.id, v.id) : undefined;

    if (skipByMode(req.mode, !!existing)) return void out.skipped++;

    // A pipeline or stage the file names but that does not exist here: the row is skipped, or – if chosen – it goes into the
    // selected pipeline (an existing deal stays where it is) and is reported.
    const fallback = req.unknown_pipeline === 'default';
    const here = by(pipelines, existing?.pipeline_id ?? req.pipeline_id ?? '') ?? pipelines[0];
    const named = v.pipeline ? (by(pipelines, v.pipeline) ?? pipelines.find((p) => p.external_id === v.pipeline)) : undefined;
    if (v.pipeline && !named) {
      if (!fallback) throw new Error(`Pipeline „${v.pipeline}“ gibt es nicht`);
      out.note(row, `Pipeline „${v.pipeline}“ gibt es nicht – „${here?.name}“ genommen`);
    }
    const pipeline = named ?? here;
    if (!pipeline) throw new Error('Pipeline nicht gefunden');
    const stages: { id: string; name: string }[] = pipeline.stages;
    let stageId: string | undefined;
    // An existing deal keeps its stage; a new one gets the stage chosen in the import window.
    const keep = existing?.pipeline_id === pipeline.id ? (existing.stage_id as string) : (stages.find((s) => s.id === req.stage_id)?.id ?? stages[0]?.id);
    if (v.stage) {
      // By name or ID; the GoHighLevel import keeps its stage IDs as "g" + the first 20 characters.
      stageId = (by(stages, v.stage) ?? stages.find((s) => s.id === `g${v.stage.slice(0, 20)}`))?.id;
      if (!stageId) {
        if (!fallback) throw new Error(`Stufe „${v.stage}“ gibt es in der Pipeline „${pipeline.name}“ nicht`);
        out.note(row, `Stufe „${v.stage}“ gibt es in der Pipeline „${pipeline.name}“ nicht – Standardstufe genommen`);
        stageId = keep;
      }
    } else stageId = keep;

    const status = v.status ? STATUS_WORDS[v.status.toLowerCase()] : undefined;
    if (v.status && !status) throw new Error(`Unbekannter Status „${v.status}“`);

    const fields: Record<string, unknown> = { pipeline_id: pipeline.id, stage_id: stageId, updated_at: now() };
    if (v.name) fields.name = v.name.slice(0, 200);
    if (status) fields.status = status;
    if (v.value !== undefined) {
      const n = parseAmount(v.value);
      if (n === undefined) throw new Error(`„${v.value}“ ist kein Betrag`);
      fields.value = n;
    }
    if (v.currency) fields.currency = cleanCurrency(v.currency);
    if (v.source) fields.source = v.source.slice(0, 200);
    if (v.lost_reason) fields.lost_reason = v.lost_reason.slice(0, 200);
    if (v.expected_close_date) fields.expected_close_date = isoDate(v.expected_close_date);
    if (v.assigned_to) {
      const ref = v.assigned_to.toLowerCase();
      const user = users.find((u) => u.id === v.assigned_to || u.email.toLowerCase() === ref || u.name.toLowerCase() === ref);
      if (user) fields.assigned_to = user.id;
      else out.note(row, `„${v.assigned_to}“ ist kein Teammitglied – ohne Zuweisung importiert`, 'assigned');
    }

    // The primary contact: by ID, then e-mail, then phone – else a new contact from what the row says.
    const email = (v.contact_email ?? '').toLowerCase();
    let contact: { id: string } | undefined =
      (v.contact_id ? findContact(app, locationId, v.contact_id) : undefined) ??
      (email ? db.get<{ id: string }>('SELECT id FROM contacts WHERE location_id = ? AND email = ?', locationId, email) : undefined) ??
      (v.contact_phone ? db.get<{ id: string }>('SELECT id FROM contacts WHERE location_id = ? AND phone = ?', locationId, v.contact_phone) : undefined);
    const canCreate = !!(email || v.contact_phone || v.contact_name);
    if (!contact && !existing && !canCreate) throw new Error(v.contact_id ? `Kontakt „${v.contact_id}“ nicht gefunden` : 'Kontakt fehlt (ID, E-Mail, Telefon oder Name)');

    // Custom properties one by one: a bad value drops that property only, and is reported.
    const current: Record<string, unknown> = existing ? JSON.parse(db.get<{ props: string }>(`SELECT props FROM record_props WHERE object_key = 'opportunity' AND record_id = ?`, existing.id)?.props ?? '{}') : {};
    const props = { ...current };
    for (const [key, value] of Object.entries(v)) {
      if (!key.startsWith('custom.') || !schema) continue;
      try {
        const clean = schema.validate(locationId, 'opportunity', { [key.slice(7)]: value }, { partial: true, current, recordId: existing?.id });
        for (const [k, x] of Object.entries(clean)) if (x !== null) props[k] = x;
      } catch (e) {
        out.note(row, (e as Error).message);
      }
    }
    const missing = existing ? [] : required.filter((t) => [undefined, null, ''].includes(props[t.key.slice(7)] as undefined));
    if (missing.length) {
      out.rows_missing_required++;
      out.note(row, `Pflichtfeld fehlt: ${missing.map((t) => t.label).join(', ')}`);
      if (req.required_rows !== 'report') return void out.skipped++;
    }
    if (preview) return void (existing ? out.updated++ : out.created++);

    if (!contact && !existing) {
      const [first, ...rest] = (v.contact_name ?? '').split(/\s+/).filter(Boolean);
      contact = upsertContact(app, locationId, { first_name: first ?? '', last_name: rest.join(' '), email, phone: v.contact_phone ?? '' }, { source: sourceOf(req), quiet: true }).contact;
      if (v.contact_id) db.run('UPDATE contacts SET external_id = COALESCE(external_id, ?) WHERE id = ?', v.contact_id.slice(0, 120), contact.id);
    }
    const dealId = existing?.id ?? newId();
    // Written directly (like the GoHighLevel import): automations do not run for imported rows.
    if (existing) {
      if (contact && contact.id !== existing.contact_id) {
        for (const cid of [existing.contact_id, contact.id]) links.link(locationId, { type: 'contact', id: cid }, { type: 'opportunity', id: dealId });
        fields.contact_id = contact.id;
      }
      if (fields.stage_id !== existing.stage_id) fields.stage_changed_at = now();
      db.update('opportunities', dealId, fields);
    } else {
      db.insert('opportunities', {
        name: v.contact_name || email || 'Opportunity',
        source: sourceOf(req),
        value: 0,
        status: 'open',
        currency: cleanCurrency(''),
        ...fields,
        id: dealId,
        location_id: locationId,
        contact_id: contact!.id,
        external_id: v.id ? v.id.slice(0, 120) : null,
        created_at: now(),
        stage_changed_at: now(),
      });
    }
    if (Object.keys(props).length) {
      db.run(
        `INSERT INTO record_props (location_id, object_key, record_id, props, updated_at) VALUES (?, 'opportunity', ?, ?, ?)
         ON CONFLICT(object_key, record_id) DO UPDATE SET props = excluded.props, updated_at = excluded.updated_at`,
        locationId,
        dealId,
        JSON.stringify(props),
        now(),
      );
    }
    // Tags and notes live on contacts: the primary contact gets them (without starting automations).
    const primaryId: string = contact?.id ?? existing!.contact_id;
    const tags = [...extraTags, ...(v.tags ?? '').split(/[,;|]/).map((t) => t.trim()).filter(Boolean)];
    if (tags.length) upsertContact(app, locationId, { id: primaryId }, { tags, quiet: true });
    const note = v.notes?.slice(0, 20_000);
    // The same note once: importing the file again adds nothing.
    if (note && !db.get('SELECT 1 AS x FROM notes WHERE contact_id = ? AND body = ?', primaryId, note)) db.insert('notes', { id: newId(), location_id: locationId, contact_id: primaryId, body: note, user_id: null, created_at: now() });
    existing ? out.updated++ : out.created++;
  };

  const all = () =>
    file.values.forEach((v, i) => {
      const row = file.offset + i + 2;
      try {
        // A savepoint per row: a row that fails half way leaves nothing behind.
        preview ? one(v, row) : db.tx(() => one(v, row));
      } catch (e) {
        out.skipped++;
        out.note(row, (e as Error).message);
      }
    });
  preview ? all() : db.tx(all);
  return { file, targets, out };
}

/** What the import window shows: the columns, where they go, what is missing and what would happen. */
export const summary = (r: { file: ReturnType<typeof read>; targets: ImportTarget[]; out: ReturnType<typeof report> }, ctx?: Ctx) => ({
  headers: r.file.headers,
  mapping: r.file.mapping,
  sample: r.file.sample,
  targets: r.targets,
  missing_required: r.file.missing_required,
  rows: r.file.values.length,
  created: r.out.created,
  updated: r.out.updated,
  skipped: r.out.skipped,
  rows_missing_required: r.out.rows_missing_required,
  kinds: r.out.kinds,
  // Row messages in English when the web app is (like error responses, core/app.ts).
  errors: String(ctx?.req.headers['x-pghl-lang'] ?? '') === 'en' ? r.out.errors.map((e) => ({ row: e.row, error: errorText(e.error) })) : r.out.errors,
  mapped: Object.values(r.file.mapping).filter(Boolean),
});
