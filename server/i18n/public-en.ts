/**
 * English for what customers see (PGHL_CONTENT_LANG=en): server-rendered public pages and the texts the app itself writes
 * into e-mails and SMS. German stays the source: pieces are swapped by exact match (or a `{v0}` frame) against
 * public-en.dict.ts and the error texts. ponytail: a text someone wrote that equals a system text is translated too.
 */
import { englishCustomers } from '../core/time.js';
import { ERRORS_EN } from './errors-en.js';
import { PUBLIC_EN as BASE } from './public-en.dict.js';
import { PAGES_EN } from './public-en.pages.js';
import { makeTranslator } from './translate.js';

// the older entries win where both have a text
const PUBLIC_EN: Record<string, string> = { ...PAGES_EN, ...BASE };
// mixed: a calendar or company name someone typed in German must not keep the whole sentence German
const frames = makeTranslator(PUBLIC_EN, { mixed: true });
// of the error texts only whole ones: their loose `{v0}` frames would rewrite amounts and names on a customer's page
const translate = (s: string) => {
  if (!/\p{L}{2}/u.test(s)) return s;
  const en = frames(s);
  return en === s ? (ERRORS_EN[s] ?? s) : en;
};

/** 05.12.2026 → 12/05/2026: the dates the pages write the German way. */
const usDates = (s: string) => s.replace(/\b(\d{2})\.(\d{2})\.(\d{4})\b/g, '$2/$1/$3');

/** One piece of text, outer white space kept. */
const piece = (raw: string) => {
  const s = usDates(raw);
  const core = s.trim();
  if (!core) return s;
  const en = translate(core.replace(/\s+/g, ' '));
  return en === core.replace(/\s+/g, ' ') ? s : s.replace(core, () => en);
};

/** A sentence the app says or shows by itself: English on an English install. */
export const spoken = (s: string) => (englishCustomers() ? translateText(s) : s);

/** Plain text (subject, body, SMS), line by line. A line "Label: https://…" keeps its link. */
export const translateText = (text: string): string =>
  text
    .split('\n')
    .map((line) => {
      const whole = piece(line);
      if (whole !== line) return whole;
      const m = /^(\s*[^:]{2,60}): (.+)$/.exec(line);
      if (!m) return line;
      const label = piece(m[1]!);
      return label === m[1] ? line : `${label}: ${m[2]}`;
    })
    .join('\n');

const ATTRS = /\b(placeholder|title|aria-label|alt|data-confirm)="([^"]*)"/g;
/** Texts inside a page's script (button states, error messages, HTML it builds): known literals and the text between tags. */
const scriptTexts = (code: string) =>
  code
    .replace(/'de-DE'/g, "'en-US'")
    // only text without quotes or code characters, so a comparison like a > b < c is never touched
    .replace(/>([^<>'"`{}();=+]+)</g, (_, s: string) => `>${piece(s).replace(/'/g, '’')}<`)
    .replace(/(['"])((?:\\.|(?!\1)[^\\\n])*)\1/g, (all, q: string, s: string) => {
    const en = PUBLIC_EN[s];
    return en === undefined ? all : `${q}${en.replace(/\\/g, '\\\\').replaceAll(q, `\\${q}`)}${q}`;
  });

const attrs = (tag: string) => tag.replace(ATTRS, (_, a: string, v: string) => `${a}="${piece(v)}"`);

export function translateHtml(html: string): string {
  return html
    .replace(/<html lang="de"/i, '<html lang="en"')
    .split(/(<script\b[\s\S]*?<\/script>|<style\b[\s\S]*?<\/style>|<textarea\b[\s\S]*?<\/textarea>|<[^>]*>)/i)
    .map((part, i) => {
      if (i % 2 === 0) return piece(part);
      if (/^<script\b/i.test(part)) return scriptTexts(part);
      if (/^<style\b/i.test(part)) return part;
      // a textarea keeps its content; only its opening tag (placeholder) is translated
      if (/^<textarea\b/i.test(part)) return part.replace(/^<[^>]*>/, attrs);
      return attrs(part);
    })
    .join('');
}
