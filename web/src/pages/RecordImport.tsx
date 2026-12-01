import { useState, type ReactNode } from 'react';
import { api } from '../api';
import { readCsvFile } from '../csv-file';
import { serverText, useT } from '../i18n';
import { Badge, Check, Field, Input, Modal, Select, Textarea, toastError } from '../ui';

/**
 * CSV import of contacts and opportunities in three steps, like GoHighLevel: upload (file and how to import), map the
 * columns (a preview that writes nothing; the last step opens only once every required field has a column), verify (name,
 * tags, what will happen) and import. Large files go in parts.
 */

const PART = 500;
const PART_CHARS = 3_000_000;

interface Result {
  headers: string[];
  mapping: Record<string, string>;
  sample: Record<string, string>;
  targets: { key: string; label: string; required: boolean }[];
  missing_required: string[];
  rows: number;
  created: number;
  updated: number;
  skipped: number;
  rows_missing_required: number;
  kinds: Record<string, number>;
  errors: { row: number; error: string }[];
}

/** The records of a CSV file (a line break inside quotes belongs to its field). */
export function csvRecords(text: string): string[] {
  const out: string[] = [];
  let quoted = false;
  let from = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '"') quoted = !quoted;
    else if (!quoted && (text[i] === '\n' || text[i] === '\r')) {
      out.push(text.slice(from, i));
      if (text[i] === '\r' && text[i + 1] === '\n') i++;
      from = i + 1;
    }
  }
  out.push(text.slice(from));
  return out.filter((r) => r.replace(/[,;\s]/g, ''));
}

export interface ImportPipeline {
  id: string;
  name: string;
  stages: { id: string; name: string }[];
}

export function RecordImport({ object, title, hint, body, options, pipelines, pipelineId, onClose, onDone }: { object: 'contacts' | 'opportunities'; title: string; hint: string; body?: Record<string, unknown>; options?: ReactNode; pipelines?: ImportPipeline[]; pipelineId?: string; onClose: () => void; onDone: () => void }) {
  const t = useT('lists');
  const [csv, setCsv] = useState('');
  const [file, setFile] = useState<{ name: string; size: number }>();
  const [ignore, setIgnore] = useState(false);
  const [mode, setMode] = useState('upsert');
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<Result>();
  const [done, setDone] = useState<Result>();
  const [progress, setProgress] = useState('');
  const [verify, setVerify] = useState(false);
  const [name, setName] = useState('');
  const [tags, setTags] = useState('');
  const [requiredRows, setRequiredRows] = useState('report');
  const [unknownPipeline, setUnknownPipeline] = useState('skip');
  // Where rows without a pipeline or stage of their own go (asked on the first step).
  const [target, setTarget] = useState(pipelineId ?? pipelines?.[0]?.id ?? '');
  const [stage, setStage] = useState('');
  const pipeline = pipelines?.find((p) => p.id === target);
  const label = (s: string) => t(s);

  const send = async (dry: boolean, map: Record<string, string>, how = mode, unknown = unknownPipeline): Promise<Result | undefined> => {
    const [head, ...rows] = csvRecords(csv.replace(/^﻿/, ''));
    if (!head || !rows.length) return void toastError(new Error(t('Die Datei braucht eine Kopfzeile und mindestens eine Zeile.')));
    let sum: Result | undefined;
    try {
      for (let at = 0, end = 0; at < rows.length; at = end) {
        for (let size = 0; end < rows.length && end - at < PART && (end === at || size + rows[end].length < PART_CHARS); end++) size += rows[end].length;
        setProgress(`${end} / ${rows.length}`);
        const part = [head, ...rows.slice(at, end)].join('\n');
        const r = await api.post<Result>(`/api/${object}/import`, { ...body, ...(pipeline ? { pipeline_id: pipeline.id, stage_id: stage || pipeline.stages[0]?.id } : {}), name, tags, required_rows: requiredRows, unknown_pipeline: unknown, csv: part, mapping: map, mode: how, row_offset: at, preview: dry });
        sum = !sum
          ? r
          : { ...sum, rows: sum.rows + r.rows, created: sum.created + r.created, updated: sum.updated + r.updated, skipped: sum.skipped + r.skipped, rows_missing_required: sum.rows_missing_required + r.rows_missing_required, kinds: Object.fromEntries([...new Set([...Object.keys(sum.kinds), ...Object.keys(r.kinds)])].map((k) => [k, (sum!.kinds[k] ?? 0) + (r.kinds[k] ?? 0)])), errors: [...sum.errors, ...r.errors].slice(0, 100) };
      }
      return sum;
    } catch (e) {
      toastError(e);
      return undefined;
    } finally {
      setProgress('');
    }
  };
  const check = async (map = mapping, how = mode, unknown = unknownPipeline) => {
    const r = await send(true, map, how, unknown);
    if (r) (setPreview(r), setMapping(r.mapping), setIgnore(false));
  };
  const run = async () => {
    const r = await send(false, mapping);
    if (r) (setDone(r), onDone());
  };

  const required = new Set(preview?.targets.filter((x) => x.required).map((x) => x.key));
  // Required columns matter for new records; a file that only updates existing ones may carry just the columns to change.
  const missing = preview && preview.created > 0 ? preview.missing_required : [];
  const step = done || verify ? 3 : preview ? 2 : 1;
  const unmapped = preview ? preview.headers.filter((h) => !mapping[h]).length : 0;
  const fieldName = (key: string) => {
    const x = preview?.targets.find((y) => y.key === key);
    return x ? (x.key.startsWith('custom.') ? x.label : label(x.label)) : '';
  };
  const fileCard = file && (
    <div className="card" style={{ padding: '10px 14px', marginBottom: 10 }}>
      <strong>{file.name}</strong>
      <div className="muted small">{t('{size} KB', { size: Math.max(1, Math.round(file.size / 1024)) })}</div>
    </div>
  );
  /** Column, sample values, status and field – editable in step 2, read only in step 3. */
  const table = (edit: boolean) =>
    preview && (
      <div className="table-wrap" style={{ maxHeight: '48vh', overflow: 'auto', marginBottom: 10 }}>
        <table className="t">
          <thead>
            <tr>
              <th>{t('Spalte in der Datei')}</th>
              <th>{t('Beispielwerte')}</th>
              <th>{t('Zustand')}</th>
              <th>{t('Feld')}</th>
            </tr>
          </thead>
          <tbody>
            {preview.headers.map((h) => (
              <tr key={h}>
                <td>
                  {h} {required.has(mapping[h]) && <strong title={t('Pflichtfeld')}>*</strong>}
                </td>
                <td className="muted small" style={{ whiteSpace: 'pre-line', maxWidth: 220, overflowWrap: 'anywhere' }}>
                  {preview.sample[h]}
                </td>
                <td>
                  <Badge tone={mapping[h] ? 'green' : 'gray'}>{mapping[h] ? t('Zugeordnet') : t('Nicht zugeordnet')}</Badge>
                </td>
                <td>
                  {edit ? (
                    <Select
                      value={mapping[h] ?? ''}
                      aria={t('Feld für Spalte {name}', { name: h })}
                      onChange={(v) => {
                        // One column per field: the field leaves the column it was on.
                        const next = Object.fromEntries(Object.entries(mapping).map(([k, x]) => [k, v && x === v ? '' : x]));
                        next[h] = v;
                        setMapping(next);
                        void check(next);
                      }}
                      options={[['', t('– nicht importieren –')], ...preview.targets.map((x) => [x.key, `${fieldName(x.key)}${x.required ? ' *' : ''}`] as [string, string])]}
                    />
                  ) : (
                    fieldName(mapping[h]) || '–'
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  const busy = !!progress;

  // What each kind of row problem means and what to do about it – shown before anything is imported.
  const explain: Record<string, string> = {
    assigned: t('Der Name unter „Zugewiesen an“ ist kein Teammitglied: importiert ohne Zuweisung. Zum Zuweisen die Person unter Einstellungen → Team anlegen (Name oder E-Mail wie in der Datei). Ist damit der Eigentümer eines Grundstücks gemeint, die Spalte einem eigenen Feld zuordnen.'),
    pipeline: t('Die Pipeline aus der Datei gibt es hier nicht. Name oder ID stehen unter „Pipeline bearbeiten“.'),
    stage: t('Die Stufe aus der Datei gibt es in der Pipeline nicht. Namen und IDs stehen unter „Pipeline bearbeiten“.'),
    required: t('Ein Pflichtfeld ist leer.'),
    contact: t('Der Kontakt wurde nicht gefunden: eine Kontakt-ID von hier, E-Mail, Telefon oder Name angeben.'),
    other: t('Werte, die nicht passen – Einzelheiten in der Liste.'),
  };
  const guide = (r: Result) =>
    Object.keys(r.kinds).length > 0 && (
      <div className="card" role="note" style={{ padding: 10, marginBottom: 10 }}>
        <strong>{t('Hinweise vor dem Import')}</strong>
        {Object.entries(r.kinds).map(([kind, n]) => (
          <p key={kind} className="small" style={{ margin: '6px 0 0' }}>
            <strong>{t('{n} Zeilen:', { n })}</strong> {explain[kind] ?? explain.other}
          </p>
        ))}
      </div>
    );
  const notes = (r: Result) =>
    r.errors.length > 0 && (
      <div className="card" style={{ padding: 10, marginTop: 10, maxHeight: 180, overflow: 'auto' }}>
        {r.errors.map((e, i) => (
          <div key={i} className="small">
            {t('Zeile {row}: {error}', { row: e.row, error: serverText(e.error) })}
          </div>
        ))}
      </div>
    );

  const steps = [t('Hochladen'), t('Zuordnen'), t('Prüfen')];
  const counts = preview && t('{rows} Zeilen: {created} neu, {updated} aktualisiert, {skipped} übersprungen.', { rows: preview.rows, created: preview.created, updated: preview.updated, skipped: preview.skipped });

  return (
    <Modal
      title={title}
      onClose={onClose}
      wide
      className="import-modal"
      footer={
        done ? (
          <button className="btn" onClick={onClose}>
            {t('Fertig')}
          </button>
        ) : step === 3 && preview ? (
          <>
            <button className="btn secondary" disabled={busy} onClick={() => setVerify(false)}>
              {t('Zurück')}
            </button>
            <button className="btn" disabled={busy || !name.trim() || preview.created + preview.updated === 0} onClick={run}>
              {busy ? progress : t('Import starten ({n} Zeilen)', { n: preview.created + preview.updated })}
            </button>
          </>
        ) : step === 2 && preview ? (
          <>
            <button className="btn secondary" disabled={busy} onClick={() => setPreview(undefined)}>
              {t('Zurück')}
            </button>
            {unmapped > 0 && !ignore && <span className="small" role="status" style={{ color: 'var(--red)' }}>{t('Zum Weitergehen das Häkchen setzen →')}</span>}
            {unmapped > 0 && <Check checked={ignore} onChange={setIgnore} label={t('Daten aus {n} nicht zugeordneten Spalten nicht importieren', { n: unmapped })} />}
            <button className="btn" disabled={busy || missing.length > 0 || (unmapped > 0 && !ignore) || preview.created + preview.updated === 0} onClick={() => setVerify(true)}>
              {busy ? progress : t('Weiter')}
            </button>
          </>
        ) : (
          <button className="btn" disabled={!csv || busy} onClick={() => check({})}>
            {busy ? progress : t('Weiter')}
          </button>
        )
      }
    >
      <ol className="row small" style={{ listStyle: 'none', padding: 0, gap: 18, marginTop: 0 }}>
        {steps.map((s, i) => (
          <li key={s} aria-current={step === i + 1 ? 'step' : undefined} className={step === i + 1 ? undefined : 'muted'}>
            {i + 1 < step || done ? '✓' : i + 1}. <strong>{s}</strong>
          </li>
        ))}
      </ol>
      {done ? (
        <>
          <p role="status">{t('{created} neu, {updated} aktualisiert, {skipped} übersprungen.', { created: done.created, updated: done.updated, skipped: done.skipped })}</p>
          {done.rows_missing_required > 0 && <p>{t('{n} Zeilen haben eine Pflichtangabe nicht.', { n: done.rows_missing_required })}</p>}
          {notes(done)}
        </>
      ) : step === 3 && preview ? (
        <>
          {fileCard}
          <p>{counts}</p>
          {preview.rows_missing_required > 0 && <p>{t('{n} Zeilen haben eine Pflichtangabe nicht.', { n: preview.rows_missing_required })}</p>}
          {guide(preview)}
          {table(false)}
          <Field label={t('Name des Imports')} hint={t('Wird bei neuen Datensätzen als Quelle gespeichert, wenn die Datei keine hat.')}>
            <Input value={name} onChange={setName} />
          </Field>
          <Field label={t('Tags (Komma-getrennt)')} hint={object === 'opportunities' ? t('Werden dem Hauptkontakt jeder importierten Opportunity gegeben.') : t('Werden jedem importierten Kontakt gegeben.')}>
            <Input value={tags} onChange={setTags} placeholder="import-2026" />
          </Field>
          {options}
          {notes(preview)}
        </>
      ) : step === 2 && preview ? (
        <>
          <p>{counts}</p>
          {preview.created + preview.updated === 0 && (
            <p role="alert" style={{ color: 'var(--red)' }}>
              {t('Keine Zeile kann so importiert werden – die Gründe stehen unter der Tabelle.')}
            </p>
          )}
          {object === 'opportunities' && (
            <Field label={t('Wenn Pipeline oder Stufe aus der Datei hier nicht existieren')}>
              <Select
                value={unknownPipeline}
                onChange={(v) => (setUnknownPipeline(v), void check(mapping, mode, v))}
                options={[['skip', t('Zeile überspringen')], ['default', t('In die oben gewählte Pipeline und Stufe legen und melden')]]}
              />
            </Field>
          )}
          {missing.length > 0 && (
            <div className="card" role="alert" style={{ padding: 10, borderColor: 'var(--red)' }}>
              <strong>{t('Diese Pflichtfelder brauchen noch eine Spalte, bevor es weitergeht:')}</strong> {missing.map(label).join(', ')}
            </div>
          )}
          {guide(preview)}
          {table(true)}
          {notes(preview)}
        </>
      ) : (
        <>
          <p className="muted">{hint}</p>
          <Field label={t('Datei')}>
            <input
              type="file"
              accept=".csv,text/csv"
              onChange={async (e) => {
                const f = e.target.files?.[0];
                setCsv(f ? await readCsvFile(f) : '');
                setFile(f ? { name: f.name, size: f.size } : undefined);
                if (f) setName(f.name.replace(/\.csv$/i, ''));
              }}
            />
          </Field>
          {file ? (
            fileCard
          ) : (
            <Field label={t('…oder einfügen')}>
              <Textarea value={csv} onChange={(v) => (setCsv(v), setName(name || 'CSV-Import'))} rows={5} />
            </Field>
          )}
          <Field label={t('Wie soll importiert werden?')}>
            <Select value={mode} onChange={setMode} options={[['upsert', t('Neue anlegen und vorhandene aktualisieren')], ['create', t('Nur neue anlegen')], ['update', t('Nur vorhandene aktualisieren')]]} />
          </Field>
          <Field label={t('Neue Zeilen ohne Pflichtangabe')}>
            <Select value={requiredRows} onChange={setRequiredRows} options={[['report', t('Trotzdem importieren und melden')], ['skip', t('Überspringen und melden')]]} />
          </Field>
          {pipeline && (
            <>
              <div className="grid2">
                <Field label={t('Pipeline')} hint={t('Für Zeilen ohne eigene Pipeline')}>
                  <Select value={target} onChange={(v) => (setTarget(v), setStage(''))} options={pipelines!.map((p) => [p.id, p.name] as [string, string])} />
                </Field>
                <Field label={t('Stufe')} hint={t('Für neue Zeilen ohne eigene Stufe')}>
                  <Select value={stage || pipeline.stages[0]?.id} onChange={setStage} options={pipeline.stages.map((s) => [s.id, s.name] as [string, string])} />
                </Field>
              </div>
              <Field label={t('Wenn Pipeline oder Stufe aus der Datei hier nicht existieren')}>
                <Select value={unknownPipeline} onChange={setUnknownPipeline} options={[['skip', t('Zeile überspringen')], ['default', t('In die oben gewählte Pipeline und Stufe legen und melden')]]} />
              </Field>
            </>
          )}
          <p className="muted small">{object === 'contacts' ? t('Vorhandene Kontakte werden an der ID erkannt, sonst an E-Mail, sonst an Telefon.') : t('Vorhandene Opportunities werden an der ID erkannt (eigene oder GoHighLevel-ID).')}</p>
        </>
      )}
    </Modal>
  );
}
