import { afterAll, expect, test } from 'vitest';
import { buildOpenApi, renderDocsHtml } from '../server/services/openapi.js';
import { englishDocsPage, englishSpec } from '../server/i18n/api-docs-en.js';

const german = /[äöüÄÖÜß]|\b(und|oder|der|die|das|ein|eine|mit|ohne|nicht|nur|leer|brutto|alternativ|für|Pflicht|Beispiel|Anmeldung|Schlüssel|Termin|Rechnung|Aufgabe|gewonnen|unbegrenzt|positiv)\b/;

test('the English API reference has no German left', () => {
  const spec = englishSpec(buildOpenApi('http://x'));
  const text = englishDocsPage(renderDocsHtml(spec, 'Acme')).replace(/<style[\s\S]*?<\/style>/, '').replace(/<[^>]+>/g, '\n');
  expect(text.split('\n').filter((l) => german.test(l))).toEqual([]);
  expect(JSON.stringify(spec, null, 1).split('\n').filter((l) => german.test(l))).toEqual([]);
});
