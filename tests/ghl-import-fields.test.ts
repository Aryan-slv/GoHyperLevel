import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GhlClient, importFromGhl } from '../server/services/ghl-import.js';
import { startTestApp } from './helpers.js';

/** GoHighLevel import: field folders, opportunity field values, currency and notes – against a stand-in for the GHL API. */

const fake = (async (input: URL) => {
  const path = input.pathname;
  const body = path.endsWith('/customFields')
    ? {
        customFields: [
          { id: 'f1', name: 'Lot Acreage', fieldKey: 'opportunity.lot_acreage', dataType: 'NUMERICAL', model: 'opportunity', parentId: 'dirProp' },
          { id: 'f2', name: 'Access', fieldKey: 'opportunity.access', dataType: 'MULTIPLE_OPTIONS', model: 'opportunity', parentId: 'dirProp', picklistOptions: ['Road', 'Water'] },
          { id: 'f3', name: 'Next call', fieldKey: 'contact.next_call', dataType: 'TEXT', model: 'contact', parentId: 'dirContact' },
          { id: 'f4', name: 'Junk', fieldKey: 'contact.junk', dataType: 'TEXT', model: 'contact', parentId: 'dirIgnore' },
        ],
      }
    : path.includes('/customFields/')
      ? { customField: { name: { dirProp: '1 - Property Info', dirContact: 'General Info', dirIgnore: 'Ignore: Testing' }[path.split('/').pop()!] } }
      : path === '/opportunities/pipelines'
        ? { pipelines: [{ id: 'p1', name: 'Cold', stages: [{ id: 's1', name: 'Cold' }] }] }
        : path === '/opportunities/search'
          ? { opportunities: [{ id: 'o1', name: 'Lot 1', pipelineId: 'p1', pipelineStageId: 's1', contactId: 'c1', monetaryValue: 500, contact: { name: 'Ada', email: 'ada@example.com' }, customFields: [{ id: 'f1', fieldValueNumber: 12.5 }, { id: 'f2', fieldValueArray: ['Road'] }] }] }
          : path.endsWith('/notes')
            ? { notes: [{ id: 'n1', body: '<p>Called &amp; left a message</p>', dateAdded: '2026-01-02T03:04:05.000Z' }] }
            : {};
  return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
}) as unknown as typeof fetch;

let t: Awaited<ReturnType<typeof startTestApp>>;
let loc = '';
beforeAll(async () => {
  t = await startTestApp();
  await t.setup();
  loc = t.app.db.get<{ id: string }>('SELECT id FROM locations')!.id;
});
afterAll(() => t?.close());

describe('GoHighLevel import', () => {
  it('brings folders, opportunity values and notes; a second run adds nothing twice', async () => {
    const run = () => importFromGhl(t.app, loc, new GhlClient('x', fake, 0), 'ghl', ['custom_fields', 'pipelines', 'opportunities', 'notes']);
    await run();
    await run();
    const db = t.app.db;
    expect(db.all('SELECT label FROM property_groups ORDER BY label').map((r) => r.label)).toEqual(['1 - Property Info', 'General Info']);
    expect(db.all('SELECT key FROM custom_fields').map((r) => r.key)).toEqual(['next_call']);
    const deal = db.get('SELECT id, currency, contact_id FROM opportunities')!;
    expect(deal.currency).toBe('USD');
    expect(JSON.parse(db.get('SELECT props FROM record_props WHERE record_id = ?', deal.id)!.props)).toEqual({ lot_acreage: 12.5, access: ['Road'] });
    expect(db.all('SELECT body, contact_id FROM notes')).toEqual([{ body: 'Called & left a message', contact_id: deal.contact_id }]);
    const props = (await t.api.get(`/api/opportunities/${deal.id}/properties`)).data;
    expect(props.definitions.map((d: any) => d.group_key)).toEqual(['ghl_dirprop', 'ghl_dirprop']);
    // Without saved credentials, opening a contact fetches nothing.
    expect((await t.api.post(`/api/contacts/${deal.contact_id}/ghl-notes`, {})).data).toEqual({ added: 0 });
  });
});
