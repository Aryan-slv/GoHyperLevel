/**
 * English for screens that have no t() translations yet: swaps German text on screen by exact match against auto-en.dict.ts
 * ({0}, {1} stand for the parts that vary). Screens move to the normal catalogs by deleting their lines there.
 * ponytail: exact matches only – a user's own text that equals an entry is shown translated too (nothing is saved).
 */
import { getLocale } from './index';

const ATTRS = ['placeholder', 'title', 'aria-label', 'label'];
/** Never touched: what people type or wrote themselves. */
const SKIP = 'textarea, [contenteditable="true"], script, style, pre, code, .note-body, .bubble';

export function makeTranslator(dict: Record<string, string>) {
  const exact = new Map<string, string>();
  const patterns: [RegExp, string][] = [];
  for (const [de, en] of Object.entries(dict)) {
    if (!de.includes('{0}')) exact.set(de, en);
    else patterns.push([new RegExp(`^${de.split(/\{\d\}/).map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('(.*?)')}$`), en]);
  }
  const translate = (raw: string): string | undefined => {
    const text = raw.replace(/\s+/g, ' ').trim();
    if (!text) return;
    let out = exact.get(text);
    if (out === undefined)
      for (const [re, en] of patterns) {
        const m = re.exec(text);
        if (m) {
          // A part that has a translation of its own ("Default model: {0}" with a German capability) gets it too.
          out = en.replace(/\{(\d)\}/g, (_, i) => {
            const part = m[Number(i) + 1] ?? '';
            return translate(part) ?? part;
          });
          break;
        }
      }
    // Lists the app joins itself ("a · b", "Label: $5; Label: $3"): each piece that is a known text on its own.
    // ponytail: exact pieces only, no patterns – a pattern on a fragment would hit too much.
    if (out === undefined && / · |; /.test(text)) {
      const joined = text.split(/( · |; |: |\. )/);
      const pieces = joined.map((p) => exact.get(p) ?? p);
      if (pieces.some((p, i) => p !== joined[i])) out = pieces.join('');
    }
    // Keep the spaces around it: neighbouring pieces of a sentence rely on them.
    return out === undefined ? undefined : `${/^\s/.test(raw) ? ' ' : ''}${out}${/\s$/.test(raw) ? ' ' : ''}`;
  };
  return translate;
}

export async function startAutoEnglish() {
  const { DICT } = await import('./auto-en.dict');
  const translate = makeTranslator(DICT);
  const fix = (node: Node) => {
    if (getLocale() !== 'en') return;
    if (node.nodeType === Node.TEXT_NODE) {
      if (node.parentElement?.closest(SKIP)) return;
      const out = translate(node.nodeValue ?? '');
      if (out !== undefined && out !== node.nodeValue) node.nodeValue = out;
      return;
    }
    if (!(node instanceof Element)) return;
    for (const a of ATTRS) {
      const v = node.getAttribute(a);
      const out = v ? translate(v) : undefined;
      if (out !== undefined && out !== v) node.setAttribute(a, out);
    }
    for (const child of node.childNodes) fix(child);
  };
  new MutationObserver((changes) => {
    for (const c of changes) {
      if (c.type === 'childList') c.addedNodes.forEach(fix);
      else if (c.type === 'characterData') fix(c.target);
      else if (c.target instanceof Element) {
        const v = c.target.getAttribute(c.attributeName!);
        const out = v ? translate(v) : undefined;
        if (getLocale() === 'en' && out !== undefined && out !== v) c.target.setAttribute(c.attributeName!, out);
      }
    }
  }).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });
  fix(document.body);
}
