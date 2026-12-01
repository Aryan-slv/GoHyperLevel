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
  it('translating twice changes nothing more', () => {
    const wrong = Object.entries(DICT).filter(([de, en]) => !de.includes('{0}') && tr(en) !== undefined && tr(en) !== en);
    expect(wrong).toEqual([]);
  });
});
