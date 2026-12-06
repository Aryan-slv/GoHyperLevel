import { afterEach, describe, expect, it } from 'vitest';
import { setDateLocale } from '../server/core/time';
import { localize } from '../server/i18n/localize-en';
import { BUILTIN_TEMPLATES } from '../server/services/pm-templates';
import { STARTERS, TEMPLATE_CATEGORIES } from '../server/services/boards-templates';
import { WIKI_TEMPLATES } from '../server/services/wiki-templates';
import { TEMPLATES as REPORTS } from '../server/services/report-templates';
import { TEMPLATES as SITES, templates } from '../server/services/site-templates';
import { PRESETS as AI } from '../server/services/ai-presets';
import { MCP_PRESETS } from '../server/services/mcp-presets';
import { PRESETS as CALC } from '../server/services/calc-presets';
import { KPI_PRESETS, CHART_PRESETS, RANGES } from '../server/services/boards-presets';
import { TEMPLATES as AGENTS } from '../server/services/agent-templates';
import { TEMPLATES as CANVAS, buildTemplate } from '../server/services/canvas-templates';
import * as LEGAL from '../server/services/legal-texts';
import { DEFAULT_LEGAL } from '../server/services/cloud-legal';
import { hqTemplate } from '../server/services/hq-template';
import { HQ_MAILS } from '../server/services/hq-template-mails';
import { translateHtml } from '../server/i18n/public-en';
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

  it('translate the site and funnel templates but keep their page paths and links', () => {
    setDateLocale('en');
    const en = templates();
    const german = texts(en.map((t) => ({ ...t, pages: t.pages.map((p) => ({ ...p, slug: '' })) }))).filter((x) => /\p{L}{3}/u.test(x) && (looksGerman(x) || /[äöüß]/i.test(x)));
    expect([...new Set(german)].slice(0, 15)).toEqual([]);
    expect(en.map((t) => t.pages.map((p) => p.slug))).toEqual(SITES.map((t) => t.pages.map((p) => p.slug)));
    expect(JSON.stringify(en)).toContain('page:termin');
    expect(JSON.stringify(SITES).match(/page:[a-z-]+/g)).toEqual(JSON.stringify(en).match(/page:[a-z-]+/g));
  });

  it('translate community and course page pieces', () => {
    setDateLocale('en');
    expect(translateHtml('<p><strong>Heute erledigt ✓</strong> – bis morgen!</p>')).toContain('Done today');
    expect(translateHtml('<script>x("Von vorn")</script>')).toContain('From the start');
  });

  it('translate agent and canvas templates', () => {
    setDateLocale('en');
    let n = 0;
    const found = texts(localize({ AGENTS, canvas: CANVAS.map((t) => buildTemplate(t.key, () => `i${n++}`, { x: 0, y: 0 })) }));
    const german = found.filter((s) => /\p{L}{3}/u.test(s) && (looksGerman(s) || /[äöüß]/i.test(s)));
    expect([...new Set(german)].slice(0, 15)).toEqual([]);
  });

  it('write the legal documents and the HQ template in English', () => {
    setDateLocale('en');
    const p = { ...LEGAL.BLANK_PROFILE, form: 'gmbh' as const, dispute: 'willing' as const };
    const all = [LEGAL.impressum(p), LEGAL.datenschutz(p, LEGAL.EMPTY_FACTS), LEGAL.avv(p, {}, LEGAL.EMPTY_FACTS), LEGAL.vvt(p, LEGAL.EMPTY_FACTS), LEGAL.widerruf(p, 'service')];
    const found = texts(localize({ DEFAULT_LEGAL, hq: hqTemplate(), HQ_MAILS }, (k, v) => ['id', 'type', 'key'].includes(k) || /^[a-z0-9_:.\-/{}]+$/.test(v)));
    const german = [...found, ...texts(all)].filter((s) => /\p{L}{3}/u.test(s) && (looksGerman(s) || /[äöüß]/i.test(s)));
    expect([...new Set(german)].slice(0, 15)).toEqual([]);
    expect(all[0]!.kind).toBe('impressum');
    expect(hqTemplate().snapshot.products[0]!.currency).toBe('USD');
  });
});
