/**
 * The built-in templates are written in German. On an English install their texts are swapped when they are handed out
 * (gallery, starters, forms, recipes), so a template used from there is English from the start. Nothing is stored here.
 */
import { englishCustomers } from '../core/time.js';
import { translateText } from './public-en.js';
import { TEMPLATES_EN } from './templates-en.js';

const cache = new Map<string, string>();

let upper: Map<string, string> | undefined;
/** A heading the design sets in capitals ("NEU EINGETROFFEN") finds the text it was made from. */
const fromCapitals = (key: string): string | undefined => {
  upper ??= new Map(Object.keys(TEMPLATES_EN).map((k) => [k.toUpperCase(), k]));
  const k = upper.get(key);
  return k ? TEMPLATES_EN[k]!.toUpperCase() : undefined;
};

/** One line or part: whole-text match first, then without a list marker ("✓ ", "- ", "1. "), then the shared customer-page dictionary. */
const lookup = (key: string): string | undefined => TEMPLATES_EN[key] ?? fromCapitals(key);
const piece = (raw: string): string => {
  const core = raw.trim();
  if (!core) return raw;
  const key = core.replace(/\s+/g, ' ');
  let en = lookup(key);
  if (en === undefined) {
    const m = /^(✓ |☐ |• |- \[[ x]\] |- |> |#{1,6} |\d+\.? +)(.+)$/.exec(key);
    const rest = m && lookup(m[2]!);
    const quoted = /^„(.+)“$/.exec(key) ?? /^\*\*(.+)\*\*$/.exec(key);
    const inner = quoted && lookup(quoted[1]!);
    en = rest ? m[1] + rest : inner ? (key.startsWith('**') ? `**${inner}**` : `“${inner}”`) : translateText(key);
  }
  return en === key ? raw : raw.replace(core, () => en!);
};

/** A markdown table row: every cell on its own, the bars stay. */
const row = (line: string) => (/^\s*\|.*\|\s*$/.test(line) && !/^[\s|:-]+$/.test(line) ? line.split('|').map((c) => (c.trim() ? piece(c) : c)).join('|') : null);

const links = (line: string) => line.replace(/\[([^\]]+)\]\(/g, (all, label: string) => `[${piece(label)}](`);

const text = (s: string): string => {
  let out = cache.get(s);
  if (out === undefined) {
    // lines one by one; inside a line, tags stay as they are and the parts between them are translated (unless the whole line is known)
    const one = (line: string) => (lookup(line.trim().replace(/\s+/g, ' ')) !== undefined ? piece(line) : line.split(/(<[^>]*>)/).map((part) => (part.startsWith('<') ? part : row(part) ?? links(piece(part)))).join(''));
    out = s.split('\n').map(one).join('\n');
    if (cache.size < 20_000) cache.set(s, out);
  }
  return out;
};

const walk = (v: any): any => {
  if (typeof v === 'string') return text(v);
  if (Array.isArray(v)) return v.map(walk);
  if (v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype) return Object.fromEntries(Object.entries(v).map(([k, x]) => [TEMPLATES_EN[k] ?? k, walk(x)])); // keys too: a score table is keyed by the answer's text
  return v;
};

/** The value with its texts in English on an English install; anything else (German installs, functions, numbers) as it is. */
export const localize = <T>(v: T): T => (englishCustomers() ? walk(v) : v);
