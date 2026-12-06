import { afterEach, describe, expect, it } from 'vitest';
import { setDateLocale } from '../server/core/time';
import { localize } from '../server/i18n/localize-en';
import { BUILTIN_TEMPLATES } from '../server/services/pm-templates';
import { STARTERS, TEMPLATE_CATEGORIES } from '../server/services/boards-templates';
import { WIKI_TEMPLATES } from '../server/services/wiki-templates';
import { TEMPLATES as REPORTS } from '../server/services/report-templates';
import { PRESETS as AI } from '../server/services/ai-presets';
import { MCP_PRESETS } from '../server/services/mcp-presets';
import { PRESETS as CALC } from '../server/services/calc-presets';
import { KPI_PRESETS, CHART_PRESETS, RANGES } from '../server/services/boards-presets';
// @ts-expect-error – plain .mjs script without type declarations
import { looksGerman } from '../scripts/german-words.mjs';

const texts = (v: unknown, k = ''): string[] => (typeof v === 'string' ? (['key', 'ref', 'id', 'type', 'preset', 'icon', 'accent', 'section_key', 'unit', 'viz', 'range', 'op', 'color', 'format', 'field', 'by', 'metric', 'entity', 'status'].includes(k) ? [] : [v]) : Array.isArray(v) ? v.flatMap((x) => texts(x, k)) : v && typeof v === 'object' ? Object.entries(v).flatMap(([kk, x]) => texts(x, kk)) : []);

describe('board and project templates on an English install', () => {
  afterEach(() => setDateLocale('de'));

  it('stay German on a German install', () => {
    expect(localize(RANGES)[1]![1]).toBe('Heute');
  });

  it('have no German left in project templates, board starters and presets', () => {
    setDateLocale('en');
    const found = texts(localize({ BUILTIN_TEMPLATES, STARTERS, TEMPLATE_CATEGORIES, KPI_PRESETS, CHART_PRESETS, RANGES, WIKI_TEMPLATES, REPORTS, AI: AI.map((p) => ({ label: p.label, hint: p.keyHint, note: p.note })), MCP_PRESETS, CALC }));
    const german = found.filter((s) => /\p{L}{3}/u.test(s) && (looksGerman(s) || /[äöüß]/i.test(s)));
    expect([...new Set(german)].slice(0, 15)).toEqual([]);
  });
});
