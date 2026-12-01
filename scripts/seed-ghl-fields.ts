/**
 * Import custom field groups & definitions from an XLSX, CSV or JSON file into HyperLevel:
 *
 *   npm run seed:ghl-fields -- "path/to/GHL Fields.xlsx" [locationId|--all] [--upsert]
 *
 * Reads workbook tabs ("Contacts" → contact, "Opportunities" → opportunity), turns each column
 * header into a property group (folder) and rows underneath into text custom fields, skipping
 * visual dividers and standard built-in fields.
 */
import { existsSync, readFileSync } from 'node:fs';
import { extname } from 'node:path';
import { createApp } from '../server/core/app.js';
import { loadConfig } from '../server/config.js';
import { MODULES } from '../server/modules/index.js';
import { importPropertyBundles, parsePropertyImportInput } from '../server/services/property-io.js';

const args = process.argv.slice(2);
const upsert = args.includes('--upsert');
const allLocs = args.includes('--all');
const positional = args.filter((a) => !a.startsWith('--'));
const filePath = positional[0];
const targetLoc = positional[1];

if (!filePath || !existsSync(filePath)) {
  console.error('Usage: npm run seed:ghl-fields -- <file.xlsx|file.csv|file.json> [locationId|--all] [--upsert]');
  process.exit(1);
}

const ext = extname(filePath).toLowerCase().replace('.', '');
const raw = readFileSync(filePath);
const bundles =
  ext === 'xlsx'
    ? parsePropertyImportInput({ format: 'xlsx', fileBase64: raw.toString('base64') })
    : parsePropertyImportInput({ format: ext === 'json' ? 'json' : ext === 'csv' ? 'csv' : 'auto', content: raw.toString('utf8') });

const instance = createApp({ ...loadConfig(), tickMs: 0 }, MODULES);
try {
  const locations = allLocs
    ? instance.app.db.all<{ id: string; name?: string }>('SELECT id, name FROM locations ORDER BY created_at')
    : [
        targetLoc
          ? instance.app.db.get<{ id: string; name?: string }>('SELECT id, name FROM locations WHERE id = ?', targetLoc)
          : instance.app.db.get<{ id: string; name?: string }>('SELECT id, name FROM locations ORDER BY created_at LIMIT 1'),
      ].filter((x): x is { id: string; name?: string } => !!x);

  if (!locations.length) {
    console.error('No matching location found in database.');
    process.exit(1);
  }

  for (const loc of locations) {
    const schema = instance.app.services.objectSchema;
    const summary = importPropertyBundles(instance.app.db, loc.id, schema.objects(loc.id), bundles, { mode: upsert ? 'upsert' : 'skip' });
    console.log(`Location ${loc.id}${loc.name ? ` (${loc.name})` : ''}:`, JSON.stringify(summary));
  }
} finally {
  instance.app.db.close();
}
