import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setDateLocale } from '../server/core/time';
// @ts-expect-error – plain .mjs script without type declarations
import { looksGerman } from '../scripts/german-words.mjs';
import { newApp, type T } from './wfx-helpers.js';

const keep = (k: string, v: string) => ['type', 'key', 'id', 'category', 'kind', 'app', 'name'].includes(k) || /^[a-z0-9_:.\-/{}]+$/.test(v);
const texts = (v: unknown, k = ''): string[] => (typeof v === 'string' ? (keep(k, v) ? [] : [v]) : Array.isArray(v) ? v.flatMap((x) => texts(x, k)) : v && typeof v === 'object' ? Object.entries(v).flatMap(([kk, x]) => texts(x, kk)) : []);

describe('workflow catalogue on an English install', () => {
  let t: T;
  beforeAll(async () => {
    t = await newApp();
  });
  afterAll(() => setDateLocale('de'));

  it('has no German left in labels, summaries, docs, fields and function help', async () => {
    setDateLocale('en');
    const all = (await t.api.get('/api/workflow-catalog')).data;
    const german = texts(all).flatMap((s) => s.split('\n').map((x) => x.trim())).filter((s) => /\p{L}{3}/u.test(s) && (looksGerman(s) || /[äöüß]/i.test(s)) && s !== 'Türkçe');
    expect([...new Set(german)].slice(0, 15)).toEqual([]);
    expect(all.actions.find((a: any) => a.type === 'send_email').label).toBe('Send email');
  });
});
