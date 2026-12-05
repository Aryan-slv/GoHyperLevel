#!/usr/bin/env node
/**
 * German texts in the sources that no English translation covers (docs/fix-plan-calls-and-english.md, step B-1).
 * An estimate from reading the code, not from the screen: scripts/german-crawl.mjs shows what is really visible.
 *
 *   node --import tsx scripts/german-scan.mjs [--out report.json]
 */
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readCatalog, readRegistry, repoRoot, scanSource } from './i18n-check.mjs';
import { looksGerman } from './german-words.mjs';

const load = (rel) => import(pathToFileURL(join(repoRoot, rel)));
const { makeTranslator } = await load('web/src/i18n/auto-en.ts');
const { DICT } = await load('web/src/i18n/auto-en.dict.ts');
const server = [
  (await load('server/i18n/errors-en.ts')).errorText,
  (await load('server/i18n/activities-en.ts')).activityText,
  (await load('server/i18n/notifications-en.ts')).translateNotificationText,
  (await load('server/i18n/undo-en.ts')).translateUndoLabel,
  (await load('server/i18n/agent-en.ts')).agentText,
  (await load('server/i18n/agent-en.ts')).toolTitle,
];
// the guided tours have their own German → English map, loaded when a tour runs in English
const { TOURS_EN } = await load('web/src/tour/tours.en.ts');
const { HANDBOOK_EN } = await load('web/src/tour/handbook.en.ts');
const screen = makeTranslator({ ...TOURS_EN, ...HANDBOOK_EN, ...DICT });

const walk = (dir) =>
  readdirSync(join(repoRoot, dir)).flatMap((f) => {
    const rel = `${dir}/${f}`;
    if (statSync(join(repoRoot, rel)).isDirectory()) return f === 'i18n' ? [] : walk(rel);
    // German content files with an English sibling (x.ts + x.en.ts) are already translated
    return /\.tsx?$/.test(f) && !/\.(d|en)\.tsx?$/.test(f) && !existsSync(join(repoRoot, rel.replace(/(\.de)?\.(tsx?)$/, '.en.$2'))) ? [rel] : [];
  });

const reg = readRegistry();
const keys = new Set(Object.values(reg.catalogs.en).flatMap((rel) => [...readCatalog(rel).keys()]));
const found = [];
for (const file of [...walk('web/src'), ...walk('server')]) {
  const web = file.startsWith('web/');
  const r = scanSource(file, readFileSync(join(repoRoot, file), 'utf8'), { catalogKeys: keys, scan: web });
  const texts = web
    ? [...r.untranslated, ...r.calls.filter((c) => !keys.has(c.key)).map((c) => ({ line: c.line, text: c.key }))]
    : [...r.literals].map((text) => ({ text }));
  for (const { text, line } of texts) {
    const s = text.replace(/\s+/g, ' ').trim();
    if (!looksGerman(s) || keys.has(s)) continue;
    if (web ? screen(s) !== undefined : server.some((t) => t(s) !== s) || screen(s) !== undefined) continue;
    found.push({ side: web ? 'web' : 'server', file, line, text: s });
  }
}

const summary = {};
for (const side of ['web', 'server']) {
  const mine = found.filter((f) => f.side === side);
  const unique = new Set(mine.map((f) => f.text));
  const files = {};
  for (const f of mine) files[f.file] = (files[f.file] ?? 0) + 1;
  summary[side] = { unique: unique.size, chars: [...unique].join('').length, files: Object.keys(files).length, top: Object.entries(files).sort((a, b) => b[1] - a[1]).slice(0, 20) };
}
console.log(JSON.stringify(summary, null, 1));
const out = process.argv.indexOf('--out');
if (out > 0) writeFileSync(process.argv[out + 1], JSON.stringify(found, null, 1));
