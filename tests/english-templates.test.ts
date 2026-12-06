import { afterEach, describe, expect, it } from 'vitest';
import { setDateLocale } from '../server/core/time';
import { TEMPLATES, categories, searchTemplates, templateByKey } from '../server/services/mk-gallery';
import { STARTERS } from '../server/services/email-starters';
import { localize } from '../server/i18n/localize-en';
// @ts-expect-error – plain .mjs script without type declarations
import { looksGerman } from '../scripts/german-words.mjs';

const texts = (v: unknown): string[] => (typeof v === 'string' ? [v] : Array.isArray(v) ? v.flatMap(texts) : v && typeof v === 'object' ? Object.values(v).flatMap(texts) : []);
const plain = (s: string) => s.replace(/\{\{[^}]*\}\}/g, ' ').replace(/https?:\/\/\S+/g, ' ');

describe('built-in email templates on an English install', () => {
  afterEach(() => setDateLocale('de'));

  it('stay German on a German install', () => {
    expect(localize('Willkommen an Bord!')).toBe('Willkommen an Bord!');
    expect(categories()[0]!.description).toContain('Regelmäßige');
  });

  it('have no German left in the gallery and the starters', () => {
    setDateLocale('en');
    const found = [...categories(), ...searchTemplates('').map((t) => ({ ...t, build: undefined })), ...TEMPLATES.map((t) => templateByKey(t.key)!.build()), ...STARTERS.map((s) => localize(s.build()))];
    const german = texts(found).filter((s) => looksGerman(plain(s)) || /[äöüß]/i.test(plain(s)));
    expect([...new Set(german)].slice(0, 15)).toEqual([]);
  });
});
