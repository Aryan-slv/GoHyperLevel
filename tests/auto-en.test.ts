import { describe, expect, it } from 'vitest';
import { makeTranslator } from '../web/src/i18n/auto-en';
import { DICT } from '../web/src/i18n/auto-en.dict';

describe('on-screen English fallback', () => {
  const tr = makeTranslator(DICT);
  it('translates exact texts and patterns, keeps outer spaces, leaves other text alone', () => {
    expect(tr('Neuer Agent')).toBe('New agent');
    expect(tr(' Noch kein KI-Modell verbunden. ')).toBe(' No AI model connected yet. ');
    expect(tr('Anbieter für example.com')).toBe('Provider for example.com');
    expect(tr('James Hutchison')).toBeUndefined();
  });
  it('translates the known pieces of a list the app joined itself', () => {
    expect(tr('Nettogewinn: $5; Eigener Posten: $3; Gewerbesteuer: $1')).toBe('Net profit: $5; Eigener Posten: $3; Trade tax: $1');
    expect(tr('Smith: $5; Jones: $3')).toBeUndefined();
  });
  it('translating twice changes nothing more', () => {
    const wrong = Object.entries(DICT).filter(([de, en]) => !de.includes('{0}') && tr(en) !== undefined && tr(en) !== en);
    expect(wrong).toEqual([]);
  });
});
