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

describe('a contact with opportunities cannot be deleted', () => {
  it('refuses the single delete, skips it in bulk, allows it once the deal is gone', async () => {
    const make = async (first_name: string) => (await t.api.post('/api/contacts', { first_name, email: `${first_name}@example.test` })).data;
    const withDeal = await make('ann');
    const free = await make('bob');
    const pipeline = (await t.api.get('/api/pipelines')).data[0];
    const opp = (await t.api.post('/api/opportunities', { name: 'Lot 1', contact_id: withDeal.id, pipeline_id: pipeline.id })).data;

    const refused = await t.api.del(`/api/contacts/${withDeal.id}`);
    expect(refused.status).toBe(409);
    const bulk = await t.api.post('/api/contacts/bulk', { action: 'delete', ids: [withDeal.id, free.id] });
    expect(bulk.data).toEqual({ count: 1, kept: 1 });
    expect((await t.api.get(`/api/contacts/${withDeal.id}`)).status).toBe(200);
    expect((await t.api.get(`/api/contacts/${free.id}`)).status).toBe(404);

    await t.api.del(`/api/opportunities/${opp.id}`);
    expect((await t.api.del(`/api/contacts/${withDeal.id}`)).status).toBe(200);
  });
});
