import type { App } from '../core/app.js';
import { getDefaultCurrency, id, now, slugify, token as randomToken } from '../core/util.js';
import { ensureTags, upsertContact } from './contacts.js';

/**
 * Pulls a GoHighLevel sub-account into this app: custom fields, tags, contacts, pipelines,
 * opportunities, calendars and appointments. Idempotent (re-running updates by external id).
 * The token is only held in memory for the run.
 */

const BASE = 'https://services.leadconnectorhq.com';
export const IMPORT_PARTS = ['custom_fields', 'tags', 'contacts', 'pipelines', 'opportunities', 'calendars', 'appointments', 'notes'] as const;
/** What an import brings when nothing is chosen: notes take one request per contact, so they are asked for. */
export const DEFAULT_PARTS = IMPORT_PARTS.filter((p) => p !== 'notes');
export type ImportPart = (typeof IMPORT_PARTS)[number];

export class GhlClient {
  constructor(
    private token: string,
    private fetchImpl: typeof fetch = fetch,
    private pauseMs = 120,
  ) {}

  async req(path: string, init: { method?: string; body?: any; query?: Record<string, any> } = {}): Promise<any> {
    const url = new URL(BASE + path);
    for (const [k, v] of Object.entries(init.query ?? {})) if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
    for (let attempt = 0; attempt < 5; attempt++) {
      const r = await this.fetchImpl(url, {
        method: init.method ?? 'GET',
        headers: {
          authorization: `Bearer ${this.token}`,
          version: '2021-07-28',
          accept: 'application/json',
          ...(init.body ? { 'content-type': 'application/json' } : {}),
        },
        body: init.body ? JSON.stringify(init.body) : undefined,
        signal: AbortSignal.timeout(30_000),
      });
      if (r.status === 429) {
        await sleep(2000 * (attempt + 1));
        continue;
      }
      const j: any = await r.json().catch(() => ({}));
      if (!r.ok) throw new GhlError(r.status, j.message ? (Array.isArray(j.message) ? j.message.join(', ') : j.message) : `HTTP ${r.status}`, path);
      if (this.pauseMs) await sleep(this.pauseMs);
      return j;
    }
    throw new GhlError(429, 'Rate-Limit', path);
  }
}

export class GhlError extends Error {
  constructor(
    public status: number,
    message: string,
    public path: string,
  ) {
    super(`${message} (${path})`);
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** What the token can see: its locations and which data scopes work. */
export async function probeGhl(client: GhlClient, ghlLocationId?: string) {
  const out: { locations: { id: string; name: string; companyId?: string }[]; scopes: Record<string, boolean | string> } = { locations: [], scopes: {} };
  try {
    const j = await client.req('/locations/search', { query: { limit: 100 } });
    out.locations = (j.locations ?? []).map((l: any) => ({ id: l.id, name: l.name, companyId: l.companyId }));
  } catch (e) {
    out.scopes['locations'] = (e as Error).message;
  }
  const loc = ghlLocationId || out.locations[0]?.id;
  if (!loc) return out;
  if (!out.locations.length) {
    try {
      const j = await client.req(`/locations/${loc}`);
      out.locations = [{ id: j.location?.id ?? loc, name: j.location?.name ?? loc, companyId: j.location?.companyId }];
    } catch {
      /* sub-account token without locations.readonly */
    }
  }
  const checks: [string, string, Record<string, any>?][] = [
    ['contacts', '/contacts/', { locationId: loc, limit: 1 }],
    ['custom_fields', `/locations/${loc}/customFields`],
    ['tags', `/locations/${loc}/tags`],
    ['pipelines', '/opportunities/pipelines', { locationId: loc }],
    ['opportunities', '/opportunities/search', { location_id: loc, limit: 1 }],
    ['calendars', '/calendars/', { locationId: loc }],
  ];
  for (const [name, path, query] of checks) {
    try {
      await client.req(path, { query });
      out.scopes[name] = true;
    } catch (e) {
      out.scopes[name] = (e as Error).message;
    }
  }
  return out;
}

/** An agency token can mint a sub-account token (needs the oauth.write scope). */
export async function locationTokenFromAgency(client: GhlClient, companyId: string, locationId: string): Promise<string | undefined> {
  try {
    const j = await client.req('/oauth/locationToken', { method: 'POST', body: { companyId, locationId } });
    return j.access_token;
  } catch {
    return undefined;
  }
}

const DAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const pad = (n: number) => String(n ?? 0).padStart(2, '0');

function mapFieldType(t: string): string {
  switch (t) {
    case 'LARGE_TEXT':
      return 'textarea';
    case 'NUMERICAL':
    case 'MONETORY':
      return 'number';
    case 'DATE':
      return 'date';
    case 'SINGLE_OPTIONS':
    case 'RADIO':
      return 'select';
    case 'CHECKBOX':
    case 'MULTIPLE_OPTIONS':
      return 'checkbox';
    case 'PHONE':
      return 'phone';
    default:
      return 'text';
  }
}

export interface ImportProgress {
  part: string;
  done: number;
  total?: number;
  log: string[];
  counts: Record<string, number>;
}

export interface ImportCursor {
  completedParts?: string[];
  contacts?: { startAfterId?: string; startAfter?: string | number; done: number; total?: number };
  opportunities?: { startAfterId?: string; startAfter?: string | number; done: number; total?: number };
  notes?: { after: number; done: number; total?: number };
}

export interface ImportOptions {
  cursor?: ImportCursor;
  onSave?: (cursor: ImportCursor, progress: ImportProgress) => void;
}

export async function importFromGhl(
  app: App,
  locationId: string,
  client: GhlClient,
  ghlLocationId: string,
  parts: ImportPart[],
  progress: ImportProgress = { part: '', done: 0, log: [], counts: {} },
  opts: ImportOptions = {},
) {
  const db = app.db;
  const cursor: ImportCursor = {
    completedParts: [...(opts.cursor?.completedParts ?? [])],
    contacts: opts.cursor?.contacts ? { ...opts.cursor.contacts } : undefined,
    opportunities: opts.cursor?.opportunities ? { ...opts.cursor.opportunities } : undefined,
    notes: opts.cursor?.notes ? { ...opts.cursor.notes } : undefined,
  };
  const completed = new Set(cursor.completedParts ?? []);
  const save = () => {
    cursor.completedParts = [...completed];
    opts.onSave?.(cursor, progress);
  };
  const say = (s: string) => {
    progress.log.push(`${new Date().toLocaleTimeString('en-US')} ${s}`);
    if (progress.log.length > 200) progress.log.splice(0, progress.log.length - 200);
  };
  const count = (k: string, n = 1) => (progress.counts[k] = (progress.counts[k] ?? 0) + n);
  const fieldKeyById = new Map<string, string>();
  const want = (p: ImportPart) => parts.includes(p);

  // Custom fields first: contacts and opportunities reference them by id.
  const oppFieldById = new Map<string, { key: string; type: string }>();
  if (want('custom_fields') || want('contacts') || want('opportunities')) {
    progress.part = 'custom_fields';
    try {
      const j = await client.req(`/locations/${ghlLocationId}/customFields`, { query: { model: 'all' } });
      const all: any[] = (j.customFields ?? []).filter((f: any) => f.documentType !== 'folder');
      const folders = new Map<string, string>();
      // The list names a field's folder only by id: ask for each folder once.
      for (const fid of new Set<string>(all.map((f) => f.parentId).filter(Boolean))) {
        let label = (j.customFields ?? []).find((f: any) => f.id === fid)?.name;
        if (!label) {
          try {
            const r = await client.req(`/locations/${ghlLocationId}/customFields/${fid}`);
            label = r.customField?.name ?? r.customFieldFolder?.name ?? r.name;
          } catch {
            /* no name for this folder: numbered below */
          }
        }
        folders.set(fid, String(label || `Folder ${folders.size + 1}`).slice(0, 80));
      }
      const groups = new Map<string, string>();
      const groupFor = (object: 'contact' | 'opportunity', folderId?: string) => {
        if (!folderId) return '';
        const key = `ghl_${folderId.toLowerCase().replace(/[^a-z0-9_]/g, '_')}`.slice(0, 60);
        if (!groups.has(`${object}:${key}`)) {
          db.run(
            `INSERT INTO property_groups (id, location_id, object_key, key, label, position, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(location_id, object_key, key) DO UPDATE SET label = excluded.label`,
            id(), locationId, object, key, folders.get(folderId)!, groups.size + 1, now(),
          );
          groups.set(`${object}:${key}`, key);
        }
        return key;
      };
      const taken = new Set<string>();
      for (const f of all) {
        // Folders named "Ignore: …" hold test fields.
        if (/^ignore\b/i.test(folders.get(f.parentId) ?? '')) continue;
        const raw = String(f.fieldKey ?? f.name);
        const opp = f.model === 'opportunity' || raw.startsWith('opportunity.');
        if (!opp && f.model && f.model !== 'contact') continue;
        let key = raw.replace(/^(contact|opportunity)\./, '').replace(/[^a-z0-9_]/gi, '_').toLowerCase() || slugify(f.name).replace(/-/g, '_');
        if (opp) {
          // Property names: start with a letter, at most 60 characters, unique, and not a reserved word.
          if (!/^[a-z]/.test(key) || ['id', 'created_at', 'updated_at', 'owner_id', 'display', 'object', 'type', 'properties'].includes(key)) key = `f_${key}`;
          key = key.slice(0, 60);
          if (taken.has(key)) key = `${key.slice(0, 50)}_${String(f.id).slice(-8).toLowerCase().replace(/[^a-z0-9]/g, '_')}`;
          taken.add(key);
        }
        const options = (f.picklistOptions ?? []).map((o: any) => String(o?.label ?? o?.value ?? o)).filter(Boolean);
        const position = Number(f.position) || 0;
        if (opp) {
          let type: string = mapFieldType(f.dataType);
          if (f.dataType === 'MULTIPLE_OPTIONS' || (f.dataType === 'CHECKBOX' && options.length)) type = 'multiselect';
          if ((type === 'select' || type === 'multiselect') && !options.length) type = 'text';
          oppFieldById.set(f.id, { key, type });
          if (!want('custom_fields') && !want('opportunities')) continue;
          db.run(
            `INSERT INTO object_properties (id, location_id, object_key, key, label, type, options, group_key, position, created_at, updated_at)
             VALUES (?, ?, 'opportunity', ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(location_id, object_key, key) DO UPDATE SET label = excluded.label, type = excluded.type, options = excluded.options, group_key = excluded.group_key, position = excluded.position`,
            id(), locationId, key, String(f.name ?? key).slice(0, 120), type, JSON.stringify(options), groupFor('opportunity', f.parentId), position, now(), now(),
          );
          count('opportunity_fields');
          continue;
        }
        fieldKeyById.set(f.id, key);
        if (!want('custom_fields')) continue;
        db.run(
          `INSERT INTO custom_fields (id, location_id, key, label, type, options, position, group_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(location_id, key) DO UPDATE SET label = excluded.label, type = excluded.type, options = excluded.options, group_key = excluded.group_key`,
          id(), locationId, key, f.name ?? key, mapFieldType(f.dataType), JSON.stringify(options), position, groupFor('contact', f.parentId), now(),
        );
        count('custom_fields');
      }
      say(`Custom fields: ${progress.counts.custom_fields ?? 0} contact, ${progress.counts.opportunity_fields ?? 0} opportunity, ${folders.size} folders`);
    } catch (e) {
      say(`Custom fields skipped: ${(e as Error).message}`);
    }
  }

  /** Stores an opportunity's field values next to the deal; fields already there stay unless GHL sends them again. */
  const saveOppFields = (dealId: string, o: any) => {
    const props: Record<string, unknown> = {};
    for (const cf of o.customFields ?? []) {
      const def = oppFieldById.get(cf.id);
      let v = cf.value ?? cf.fieldValue ?? cf.fieldValueString ?? cf.fieldValueArray ?? cf.fieldValueNumber ?? cf.fieldValueDate;
      if (!def || v === undefined || v === null || v === '') continue;
      if (def.type === 'multiselect') v = Array.isArray(v) ? v.map(String) : [String(v)];
      else if (def.type === 'date' && (typeof v === 'number' || /^\d{12,}$/.test(String(v)))) v = new Date(Number(v)).toISOString().slice(0, 10);
      else if (def.type === 'checkbox') v = !!v && v !== 'false';
      else if (Array.isArray(v)) v = v.join(', ');
      props[def.key] = v;
    }
    if (!Object.keys(props).length) return;
    db.run(
      `INSERT INTO record_props (location_id, object_key, record_id, props, updated_at) VALUES (?, 'opportunity', ?, ?, ?)
       ON CONFLICT(object_key, record_id) DO UPDATE SET props = json_patch(record_props.props, excluded.props), updated_at = excluded.updated_at`,
      locationId, dealId, JSON.stringify(props), now(),
    );
    count('opportunities_with_fields');
  };

  if (want('tags') && !completed.has('tags')) {
    progress.part = 'tags';
    try {
      const j = await client.req(`/locations/${ghlLocationId}/tags`);
      const names = (j.tags ?? []).map((t: any) => String(t.name)).filter(Boolean);
      ensureTags(app, locationId, names);
      count('tags', names.length);
      completed.add('tags');
      say(`Tags: ${names.length}`);
      save();
    } catch (e) {
      say(`Tags skipped: ${(e as Error).message}`);
    }
  }

  const contactIdByGhl = new Map<string, string>();
  for (const r of db.all('SELECT id, external_id FROM contacts WHERE location_id = ? AND external_id IS NOT NULL', locationId)) contactIdByGhl.set(r.external_id, r.id);

  const importContact = (c: any) => {
    const custom: Record<string, any> = {};
    for (const cf of c.customFields ?? c.customField ?? []) {
      const key = fieldKeyById.get(cf.id);
      if (key && cf.value !== undefined && cf.value !== null && cf.value !== '') custom[key] = Array.isArray(cf.value) ? cf.value.join(', ') : cf.value;
    }
    const existing = contactIdByGhl.get(c.id);
    const { contact } = upsertContact(
      app,
      locationId,
      {
        id: existing,
        first_name: c.firstName ?? '',
        last_name: c.lastName ?? '',
        email: c.email ?? '',
        phone: c.phone ?? '',
        company: c.companyName ?? '',
        address: c.address1 ?? '',
        city: c.city ?? '',
        postal_code: c.postalCode ?? '',
        country: c.country ?? '',
        website: c.website ?? '',
        source: c.source ?? 'GHL',
        date_of_birth: c.dateOfBirth ?? undefined,
        tags: c.tags ?? [],
        custom,
        dnd: !!c.dnd,
        created_at: c.dateAdded,
      },
      { source: 'GHL-Import', quiet: true },
    );
    db.run('UPDATE contacts SET external_id = ? WHERE id = ?', c.id, contact.id);
    contactIdByGhl.set(c.id, contact.id);
    count('contacts');
    return contact.id;
  };

  if (want('contacts') && !completed.has('contacts')) {
    progress.part = 'contacts';
    progress.done = cursor.contacts?.done ?? 0;
    progress.total = cursor.contacts?.total;
    try {
      let startAfterId: string | undefined = cursor.contacts?.startAfterId;
      let startAfter: string | number | undefined = cursor.contacts?.startAfter;
      if (startAfterId) say(`Resuming contacts from ${progress.done}…`);
      for (let page = 0; page < 100_000; page++) {
        const j = await client.req('/contacts/', { query: { locationId: ghlLocationId, limit: 100, startAfterId, startAfter } });
        const list = j.contacts ?? [];
        progress.total = j.meta?.total ?? progress.total;
        db.tx(() => list.forEach(importContact));
        progress.done += list.length;
        const nextId = j.meta?.startAfterId;
        const nextAfter = j.meta?.startAfter;
        cursor.contacts = { startAfterId: nextId, startAfter: nextAfter, done: progress.done, total: progress.total };
        save();
        if (!list.length || !nextId || list.length < 100) break;
        startAfterId = nextId;
        startAfter = nextAfter;
      }
      completed.add('contacts');
      save();
      say(`Contacts: ${progress.counts.contacts ?? 0}`);
    } catch (e) {
      say(`Contacts interrupted: ${(e as Error).message}`);
      save();
      throw e;
    }
  }

  const pipelineByGhl = new Map<string, { id: string; stages: Map<string, string> }>();
  if (want('pipelines') || want('opportunities')) {
    progress.part = 'pipelines';
    try {
      const j = await client.req('/opportunities/pipelines', { query: { locationId: ghlLocationId } });
      for (const p of j.pipelines ?? []) {
        const stages = (p.stages ?? []).map((s: any) => ({ id: `g${String(s.id).slice(0, 20)}`, name: s.name }));
        const existing = db.get('SELECT id FROM pipelines WHERE location_id = ? AND external_id = ?', locationId, p.id);
        const pid = existing?.id ?? id();
        if (existing) db.run('UPDATE pipelines SET name = ?, stages = ? WHERE id = ?', p.name, JSON.stringify(stages), pid);
        else db.insert('pipelines', { id: pid, location_id: locationId, name: p.name, stages, external_id: p.id, created_at: now() });
        pipelineByGhl.set(p.id, { id: pid, stages: new Map((p.stages ?? []).map((s: any) => [s.id, `g${String(s.id).slice(0, 20)}`])) });
        count('pipelines');
      }
      say(`Pipelines: ${progress.counts.pipelines ?? 0}`);
    } catch (e) {
      say(`Pipelines übersprungen: ${(e as Error).message}`);
    }
  }

  if (want('opportunities') && !completed.has('opportunities')) {
    progress.part = 'opportunities';
    progress.done = cursor.opportunities?.done ?? 0;
    progress.total = cursor.opportunities?.total;
    try {
      let startAfterId: string | undefined = cursor.opportunities?.startAfterId;
      let startAfter: string | number | undefined = cursor.opportunities?.startAfter;
      if (startAfterId) say(`Resuming opportunities from ${progress.done}…`);
      for (let page = 0; page < 100_000; page++) {
        const j = await client.req('/opportunities/search', { query: { location_id: ghlLocationId, limit: 100, startAfterId, startAfter } });
        const list = j.opportunities ?? [];
        progress.total = j.meta?.total ?? progress.total;
        db.tx(() => {
          for (const o of list) {
            const p = pipelineByGhl.get(o.pipelineId);
            if (!p) continue;
            const ghlContactId = o.contactId ?? o.contact?.id;
            let contactId = contactIdByGhl.get(ghlContactId);
            if (!contactId && o.contact) contactId = importContact({ id: ghlContactId, firstName: o.contact.name, email: o.contact.email, phone: o.contact.phone, tags: o.contact.tags });
            if (!contactId) continue;
            const status = ['open', 'won', 'lost', 'abandoned'].includes(o.status) ? o.status : 'open';
            const row = { pipeline_id: p.id, stage_id: p.stages.get(o.pipelineStageId) ?? [...p.stages.values()][0], contact_id: contactId, name: o.name || 'Opportunity', value: Math.round(Number(o.monetaryValue) || 0), status, currency: getDefaultCurrency(), source: o.source ?? 'GHL', updated_at: now() };
            const existing = db.get('SELECT id FROM opportunities WHERE location_id = ? AND external_id = ?', locationId, o.id);
            const dealId = existing?.id ?? id();
            if (existing) db.update('opportunities', dealId, row);
            else db.insert('opportunities', { id: dealId, location_id: locationId, external_id: o.id, created_at: o.createdAt ?? now(), stage_changed_at: now(), ...row });
            saveOppFields(dealId, o);
            count('opportunities');
          }
        });
        progress.done += list.length;
        const nextId = j.meta?.startAfterId;
        const nextAfter = j.meta?.startAfter;
        cursor.opportunities = { startAfterId: nextId, startAfter: nextAfter, done: progress.done, total: progress.total };
        save();
        if (!list.length || !nextId || list.length < 100) break;
        startAfterId = nextId;
        startAfter = nextAfter;
      }
      completed.add('opportunities');
      save();
      say(`Opportunities: ${progress.counts.opportunities ?? 0}`);
    } catch (e) {
      say(`Opportunities interrupted: ${(e as Error).message}`);
      save();
      throw e;
    }
  }

  const calendarByGhl = new Map<string, { id: string; duration: number }>();
  if (want('calendars') || want('appointments')) {
    progress.part = 'calendars';
    try {
      const j = await client.req('/calendars/', { query: { locationId: ghlLocationId } });
      const tz = app.location(locationId)!.timezone;
      for (const c of j.calendars ?? []) {
        const availability: Record<string, [string, string][]> = {};
        for (const oh of c.openHours ?? []) {
          for (const d of oh.daysOfTheWeek ?? []) {
            for (const h of oh.hours ?? []) (availability[DAY_KEYS[d]] ??= []).push([`${pad(h.openHour)}:${pad(h.openMinute)}`, `${pad(h.closeHour)}:${pad(h.closeMinute)}`]);
          }
        }
        const duration = Number(c.slotDuration) || 30;
        const existing = db.get('SELECT id FROM calendars WHERE location_id = ? AND external_id = ?', locationId, c.id);
        const row = { name: c.name, description: c.description ?? '', duration, interval: Number(c.slotInterval) || duration, buffer: Number(c.slotBuffer) || 0, availability: Object.keys(availability).length ? availability : undefined };
        let cid = existing?.id;
        if (cid) db.update('calendars', cid, row);
        else {
          cid = id();
          let slug = slugify(c.widgetSlug || c.name);
          for (let i = 2; db.get('SELECT id FROM calendars WHERE slug = ?', slug); i++) slug = `${slugify(c.name)}-${i}`;
          db.insert('calendars', {
            id: cid,
            location_id: locationId,
            slug,
            timezone: tz,
            settings: { confirmation_email: true, notify_team: true, reminder_hours: 24, ask_phone: true, ask_notes: true, tags: [] },
            external_id: c.id,
            created_at: now(),
            ...row,
            availability: row.availability ?? { mon: [['09:00', '17:00']], tue: [['09:00', '17:00']], wed: [['09:00', '17:00']], thu: [['09:00', '17:00']], fri: [['09:00', '15:00']] },
          });
        }
        calendarByGhl.set(c.id, { id: cid, duration });
        count('calendars');
      }
      say(`Kalender: ${progress.counts.calendars ?? 0}`);
    } catch (e) {
      say(`Kalender übersprungen: ${(e as Error).message}`);
    }
  }

  if (want('appointments')) {
    progress.part = 'appointments';
    const startTime = Date.now() - 365 * 864e5;
    const endTime = Date.now() + 365 * 864e5;
    for (const [ghlCal, cal] of calendarByGhl) {
      try {
        const j = await client.req('/calendars/events', { query: { locationId: ghlLocationId, calendarId: ghlCal, startTime, endTime } });
        db.tx(() => {
          for (const ev of j.events ?? []) {
            const status = ev.appointmentStatus === 'cancelled' ? 'cancelled' : ev.appointmentStatus === 'showed' ? 'showed' : ev.appointmentStatus === 'noshow' ? 'noshow' : 'confirmed';
            const row = { calendar_id: cal.id, contact_id: contactIdByGhl.get(ev.contactId) ?? null, title: ev.title || 'Termin', start_at: new Date(ev.startTime).toISOString(), end_at: new Date(ev.endTime).toISOString(), status };
            const existing = db.get('SELECT id FROM appointments WHERE location_id = ? AND external_id = ?', locationId, ev.id);
            if (existing) db.update('appointments', existing.id, row);
            else db.insert('appointments', { id: id(), location_id: locationId, external_id: ev.id, manage_token: randomToken(18), reminder_sent: 1, source: 'GHL-Import', notes: ev.notes ?? '', created_at: now(), ...row });
            count('appointments');
          }
        });
      } catch (e) {
        say(`Termine (${ghlCal}) übersprungen: ${(e as Error).message}`);
      }
    }
    completed.add('appointments');
    say(`Appointments: ${progress.counts.appointments ?? 0}`);
    save();
  }

  if (want('notes') && !completed.has('notes')) {
    progress.part = 'notes';
    // ponytail: one request per contact and a rowid cursor (a VACUUM may renumber rows – rerunning is harmless).
    const at = cursor.notes ?? { after: 0, done: 0 };
    at.total = db.get<{ n: number }>('SELECT COUNT(*) AS n FROM contacts WHERE location_id = ? AND external_id IS NOT NULL', locationId)!.n;
    progress.done = at.done;
    progress.total = at.total;
    try {
      for (;;) {
        const rows = db.all<{ rid: number; id: string; external_id: string }>('SELECT rowid AS rid, id, external_id FROM contacts WHERE location_id = ? AND rowid > ? AND external_id IS NOT NULL ORDER BY rowid LIMIT 50', locationId, at.after);
        if (!rows.length) break;
        for (const c of rows) {
          try {
            count('notes', await importContactNotes(app, locationId, client, c.id, c.external_id));
          } catch (e) {
            // A contact deleted in GHL is skipped; a bad token or rate limit stops the run so it can be resumed.
            if (!(e instanceof GhlError) || ![400, 404, 422].includes(e.status)) throw e;
          }
          at.after = c.rid;
          at.done++;
        }
        progress.done = at.done;
        cursor.notes = { ...at };
        save();
      }
      completed.add('notes');
      say(`Notes: ${progress.counts.notes ?? 0}`);
    } catch (e) {
      cursor.notes = { ...at };
      say(`Notes interrupted: ${(e as Error).message}`);
      save();
      throw e;
    }
  }

  progress.part = 'done';
  save();
  return progress;
}

/** The notes of one contact; running it again updates them instead of adding them twice. Returns how many are new. */
export async function importContactNotes(app: App, locationId: string, client: GhlClient, contactId: string, ghlContactId: string): Promise<number> {
  const j = await client.req(`/contacts/${encodeURIComponent(ghlContactId)}/notes`);
  let added = 0;
  for (const n of j.notes ?? []) {
    const body = String(n.body ?? '')
      .replace(/<br\s*\/?>|<\/(p|div|li)>/gi, '\n')
      .replace(/<[^>]+>/g, '')
      .replace(/&nbsp;/g, ' ')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&')
      .trim()
      .slice(0, 20000);
    if (!n.id || !body) continue;
    const noteId = `ghl_${n.id}`;
    if (!app.db.get('SELECT 1 AS x FROM notes WHERE id = ?', noteId)) added++;
    app.db.run(
      `INSERT INTO notes (id, location_id, contact_id, body, user_id, created_at) VALUES (?, ?, ?, ?, NULL, ?)
       ON CONFLICT(id) DO UPDATE SET body = excluded.body`,
      noteId, locationId, contactId, body, n.dateAdded ?? now(),
    );
  }
  return added;
}
