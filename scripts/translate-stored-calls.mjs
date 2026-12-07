#!/usr/bin/env node
/**
 * One-off: translates German call texts that are already stored in the database (power dialer outcomes, call scripts)
 * into English. Built-in defaults are translated by the server; texts saved earlier stay as they were until this runs.
 *
 *   node scripts/translate-stored-calls.mjs [--db data/pghl.db]           dry run: shows what would change
 *   node scripts/translate-stored-calls.mjs [--db data/pghl.db] --apply   backs the database up, then changes it
 *
 * Only exact known texts are changed; anything you wrote yourself stays as it is. Tags are never touched.
 * Needs Node 22+ (node:sqlite). Stop the app first for a production database; for a local dev copy it is not needed.
 */
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : undefined; };
const dbPath = arg('--db') ?? 'data/pghl.db';
const apply = process.argv.includes('--apply');

const MAP = {
  // dialer outcomes
  'Besetzt': 'Busy',
  'Mailbox, nichts hinterlassen': 'Voicemail, left no message',
  'Falsche Number': 'Wrong number',
  'Falsche Nummer': 'Wrong number',
  'Termin vereinbart': 'Appointment booked',
  'Rückruf vereinbart': 'Callback agreed',
  'Nicht erreicht': 'Not reached',
  'Nachricht auf der Mailbox hinterlassen': 'Left a voicemail',
  'Kein Interesse': 'Not interested',
  'Nicht mehr anrufen': 'Do not call again',
  'Interessiert': 'Interested',
  // call scripts
  'Begrüßung': 'Greeting',
  'Bedarf klären': 'Clarify needs',
  'Termin vereinbaren': 'Book appointment',
  'Rückruf': 'Callback',
  'Ja': 'Yes',
  'Später': 'Later',
  'Passt zu uns': 'Fits us',
  'Passt nicht': 'Does not fit',
  'Worum geht es genau, bis wann soll es fertig sein und gibt es schon ein Budget?': 'What exactly is it about, by when should it be done, and is there already a budget?',
  'Dann schlage ich einen Termin vor – vormittags oder nachmittags?': 'Then I suggest an appointment – morning or afternoon?',
  'Wann darf ich Sie zurückrufen? Ich trage es mir als Aufgabe ein.': 'When may I call you back? I will note it down as a task.',
  'Erstgespräch Website': 'First call – website',
  'Anfrage Photovoltaik': 'Solar enquiry',
  'Demo-Call Qualifizierung': 'Demo call qualification',
};
const GREETING = /^Hallo, hier ist (\{\{user\.name\}\}) von (.+?)\. Sie hatten bei uns angefragt – passt es gerade für fünf Minuten\?$/;
const tr = (s) => {
  if (MAP[s] !== undefined) return MAP[s];
  const m = GREETING.exec(s);
  return m ? `Hello, this is ${m[1]} from ${m[2]}. You contacted us – is now a good time for five minutes?` : s;
};
const KEEP = new Set(['id', 'key', 'next', 'kind', 'tag']);
const walk = (v, k = '') => (typeof v === 'string' ? (KEEP.has(k) ? v : tr(v)) : Array.isArray(v) ? v.map((x) => walk(x, k)) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([kk, x]) => [kk, walk(x, kk)])) : v);

const db = new DatabaseSync(dbPath);
const jobs = [];
for (const r of db.prepare('SELECT location_id, data FROM dialer_settings').all()) {
  const before = JSON.parse(r.data);
  const after = before.dispositions ? { ...before, dispositions: walk(before.dispositions) } : before;
  if (JSON.stringify(after) !== JSON.stringify(before)) jobs.push({ what: `dialer outcomes ${r.location_id}`, sql: 'UPDATE dialer_settings SET data = ? WHERE location_id = ?', args: [JSON.stringify(after), r.location_id], before: before.dispositions.map((d) => d.label), after: after.dispositions.map((d) => d.label) });
}
for (const r of db.prepare('SELECT id, name, steps FROM call_scripts').all()) {
  const name = tr(r.name);
  const steps = walk(JSON.parse(r.steps));
  if (name !== r.name || JSON.stringify(steps) !== r.steps) jobs.push({ what: `call script ${r.id}`, sql: 'UPDATE call_scripts SET name = ?, steps = ? WHERE id = ?', args: [name, JSON.stringify(steps), r.id], before: [r.name], after: [name, ...steps.map((s) => s.title)] });
}
for (const j of jobs) console.log(`${apply ? 'change' : 'would change'} ${j.what}\n  ${j.before.join(' | ')}\n  → ${j.after.join(' | ')}`);
if (!jobs.length) console.log('Nothing to change.');
else if (apply) {
  const backup = path.join(path.dirname(dbPath), `${path.basename(dbPath)}.before-translate-${new Date().toISOString().slice(0, 10)}.bak`);
  if (fs.existsSync(backup)) fs.rmSync(backup);
  db.exec(`VACUUM INTO '${backup.replace(/'/g, "''")}'`);
  for (const j of jobs) db.prepare(j.sql).run(...j.args);
  console.log(`Done. Backup: ${backup}`);
} else console.log('\nDry run – add --apply to change it (a backup is made first).');
db.close();
