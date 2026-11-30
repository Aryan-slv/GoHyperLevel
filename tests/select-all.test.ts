import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BATCH, inBatches } from '../web/src/bulk';
import { startTestApp } from './helpers.js';

/** "Select all matching": the ids behind a list filter, and sending them to the bulk routes in batches. */

let t: Awaited<ReturnType<typeof startTestApp>>;
beforeAll(async () => {
  t = await startTestApp();
  await t.setup();
  for (let i = 0; i < 4; i++) await t.api.post('/api/contacts', { first_name: `P${i}`, email: `p${i}@example.com`, tags: i < 3 ? ['pick'] : [] });
});
afterAll(() => t?.close());

describe('select all matching', () => {
  it('returns every id of the filter, not one page', async () => {
    expect((await t.api.get('/api/contacts?only=ids&limit=1')).data.ids).toHaveLength(4);
    expect((await t.api.get('/api/contacts?only=ids&tag=pick&limit=1')).data.ids).toHaveLength(3);
    expect((await t.api.get('/api/contacts?only=ids&q=p3')).data.ids).toHaveLength(1);
  });

  it('does the same for deals, with their contacts', async () => {
    const pipe = (await t.api.post('/api/pipelines', { name: 'P', stages: ['A'] })).data;
    const contact = (await t.api.get('/api/contacts?q=p1')).data.contacts[0];
    for (let i = 0; i < 3; i++) await t.api.post('/api/opportunities', { contact_id: contact.id, pipeline_id: pipe.id, name: `d${i}` });
    const r = (await t.api.get(`/api/opportunities?only=ids&pipeline_id=${pipe.id}`)).data;
    expect(r.ids).toHaveLength(3);
    expect(r.contact_ids).toEqual([contact.id]);
  });

  it('sends batches in order and stops when asked', async () => {
    const ids = Array.from({ length: BATCH * 2 + 1 }, (_, i) => String(i));
    const sizes: number[] = [];
    await inBatches(ids, async (p) => sizes.push(p.length), () => undefined, () => false);
    expect(sizes).toEqual([BATCH, BATCH, 1]);
    sizes.length = 0;
    await inBatches(ids, async (p) => sizes.push(p.length), () => undefined, () => sizes.length === 1);
    expect(sizes).toEqual([BATCH]);
  });
});
