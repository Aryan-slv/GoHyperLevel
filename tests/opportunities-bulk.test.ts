import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestApp } from './helpers.js';

let t: Awaited<ReturnType<typeof startTestApp>>;
let pipeline: any;
let me = '';
let oppA = '';
let oppB = '';

beforeAll(async () => {
  t = await startTestApp();
  await t.setup();
  pipeline = (await t.api.post('/api/pipelines', { name: 'Sales', stages: ['Lead', 'Qualified', 'Won'] })).data;
  me = (await t.api.get('/api/location-users')).data[0].id;

  const c1 = (await t.api.post('/api/contacts', { first_name: 'Alice', email: 'alice@example.com' })).data;
  const c2 = (await t.api.post('/api/contacts', { first_name: 'Bob', email: 'bob@example.com' })).data;
  oppA = (await t.api.post('/api/opportunities', { contact_id: c1.id, pipeline_id: pipeline.id, name: 'Deal A', value: 1500 })).data.id;
  oppB = (await t.api.post('/api/opportunities', { contact_id: c2.id, pipeline_id: pipeline.id, name: 'Deal B', value: 2500 })).data.id;
});

afterAll(() => t?.close());

describe('POST /api/opportunities/bulk (owner assignment)', () => {
  it('assigns assigned_to to multiple opportunities and preserves board totals', async () => {
    const r = await t.api.post('/api/opportunities/bulk', {
      ids: [oppA, oppB],
      action: 'owner',
      assigned_to: me,
    });
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    expect(r.data).toEqual({ count: 2, skipped: 0 });

    const rowA = t.app.db.get<{ assigned_to: string | null }>('SELECT assigned_to FROM opportunities WHERE id = ?', oppA);
    const rowB = t.app.db.get<{ assigned_to: string | null }>('SELECT assigned_to FROM opportunities WHERE id = ?', oppB);
    expect(rowA).toEqual({ assigned_to: me });
    expect(rowB).toEqual({ assigned_to: me });

    const board = await t.api.get(`/api/opportunities?board=1&per_stage=50&pipeline_id=${pipeline.id}&status=open`);
    expect(board.status).toBe(200);
    expect(board.data.totals).toEqual([{ stage_id: pipeline.stages[0].id, currency: 'EUR', n: 2, value: 4000 }]);
    expect(board.data.opportunities.map((o: any) => o.assigned_to)).toEqual([me, me]);
  });

  it('clears assigned_to with null and supports user_id alias', async () => {
    const clear = await t.api.post('/api/opportunities/bulk', {
      ids: [oppA, oppB],
      action: 'owner',
      assigned_to: null,
    });
    expect(clear.status).toBe(200);
    expect(clear.data.count).toBe(2);
    expect(t.app.db.get('SELECT assigned_to FROM opportunities WHERE id = ?', oppA)).toEqual({ assigned_to: null });

    const viaAlias = await t.api.post('/api/opportunities/bulk', {
      ids: [oppA],
      action: 'owner',
      user_id: me,
    });
    expect(viaAlias.status).toBe(200);
    expect(viaAlias.data.count).toBe(1);
    expect(t.app.db.get('SELECT assigned_to FROM opportunities WHERE id = ?', oppA)).toEqual({ assigned_to: me });
  });

  it('rejects invalid or non-member user IDs without modifying opportunities', async () => {
    const before = t.app.db.get('SELECT assigned_to FROM opportunities WHERE id = ?', oppB);
    const r = await t.api.post('/api/opportunities/bulk', {
      ids: [oppB],
      action: 'owner',
      assigned_to: 'non-existent-user',
    });
    expect(r.status).toBe(400);
    expect(t.app.db.get('SELECT assigned_to FROM opportunities WHERE id = ?', oppB)).toEqual(before);
  });
});
