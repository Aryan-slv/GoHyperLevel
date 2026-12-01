import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestApp } from './helpers.js';

let t: Awaited<ReturnType<typeof startTestApp>>;
beforeAll(async () => {
  t = await startTestApp();
  await t.setup();
});
afterAll(async () => {
  await t.close();
});

describe('delete many properties and groups', () => {
  it('removes the chosen fields, their deal values and the chosen groups only', async () => {
    const group = (await t.api.post('/api/property-groups', { object: 'opportunity', label: 'Land' })).data;
    const make = async (object: string, label: string, group_key = '') => (await t.api.post('/api/properties', { object, label, type: 'text', group_key })).data;
    const a = await make('opportunity', 'Acre', group.key);
    const b = await make('opportunity', 'County', group.key);
    const keep = await make('opportunity', 'Parcel', group.key);
    const c = await make('contact', 'Nickname');

    const pipeline = (await t.api.get('/api/pipelines')).data[0];
    const contact = (await t.api.post('/api/contacts', { first_name: 'Ann', email: 'ann@example.test' })).data;
    const opp = (await t.api.post('/api/opportunities', { name: 'Lot 1', contact_id: contact.id, pipeline_id: pipeline.id })).data;
    await t.api.put(`/api/opportunities/${opp.id}/properties`, { properties: { [a.key]: '5', [keep.key]: 'P-1' } });
    const stored = () => t.app.db.get<{ props: string }>('SELECT props FROM record_props WHERE record_id = ?', opp.id)?.props;
    expect(JSON.parse(stored()!)).toEqual({ [a.key]: '5', [keep.key]: 'P-1' });

    expect((await t.api.post('/api/properties/bulk-delete', {})).status).toBe(400);
    const r = await t.api.post('/api/properties/bulk-delete', { ids: [a.id, b.id, c.id, 'unknown'], group_ids: [group.id] });
    expect(r.data).toEqual({ fields: 3, groups: 1 });

    expect(JSON.parse(stored()!)).toEqual({ [keep.key]: 'P-1' });
    const meta = (await t.api.get('/api/properties')).data;
    expect(meta.properties.map((p: any) => [p.id, p.group_key])).toEqual([[keep.id, '']]);
    expect(meta.groups).toEqual([]);
  });
});
