import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestApp } from './helpers.js';

/** Board paging (GET /api/opportunities?board=1) and the indexes behind imports and the duplicate banner. */

let t: Awaited<ReturnType<typeof startTestApp>>;
let pipe: any;
beforeAll(async () => {
  t = await startTestApp();
  await t.setup();
  pipe = (await t.api.post('/api/pipelines', { name: 'Board', stages: ['A', 'B'] })).data;
  const c = (await t.api.post('/api/contacts', { first_name: 'Ada', last_name: 'Byron', email: 'ada@example.com', phone: '+49 151 2345678' })).data;
  for (let i = 0; i < 5; i++) await t.api.post('/api/opportunities', { contact_id: c.id, pipeline_id: pipe.id, name: `a${i}`, value: 10, currency: 'USD' });
  await t.api.post('/api/opportunities', { contact_id: c.id, pipeline_id: pipe.id, stage_id: pipe.stages[1].id, name: 'b0', value: 7, currency: 'USD' });
});
afterAll(() => t?.close());

describe('board', () => {
  it('pages each stage and counts all deals; "more" raises one stage', async () => {
    const url = `/api/opportunities?board=1&per_stage=2&pipeline_id=${pipe.id}&status=open`;
    const r = (await t.api.get(url)).data;
    expect(r.opportunities.length).toBe(3);
    const total = (stage: number) => r.totals.find((x: any) => x.stage_id === pipe.stages[stage].id);
    expect(total(0)).toMatchObject({ n: 5, value: 50, currency: 'USD' });
    expect(total(1)).toMatchObject({ n: 1, value: 7 });
    const more = (await t.api.get(`${url}&more=${pipe.stages[0].id}:4`)).data;
    expect(more.opportunities.length).toBe(5);
    expect((await t.api.get(`${url}&q=b0`)).data.totals).toHaveLength(1);
  });
});

describe('duplicate banner', () => {
  it('finds candidates by e-mail case, phone spelling and last name', async () => {
    const mk = async (body: any) => (await t.api.post('/api/contacts', body)).data;
    const me = await mk({ first_name: 'Grace', last_name: 'Hopper', email: 'grace@example.com', phone: '+1 555 7654321' });
    const twin = await mk({ first_name: 'Grace', last_name: 'Hopper', email: 'other@example.com' });
    t.app.db.run('UPDATE contacts SET phone = ? WHERE id = ?', '(1555) 765-4321', twin.id);
    const found = (await t.api.get(`/api/contact-duplicates/for?contact_id=${me.id}`)).data as any[];
    expect(found.map((x) => x.id)).toContain(twin.id);
  });
});

describe('indexes', () => {
  const plan = (sql: string) => t.app.db.all(`EXPLAIN QUERY PLAN ${sql}`).map((r: any) => r.detail).join(' | ');
  it('import lookups and duplicate rules use their index', () => {
    expect(plan(`SELECT id FROM opportunities WHERE location_id = 'l' AND external_id = 'x'`)).toContain('ix_opps_external');
    expect(plan(`SELECT id FROM contacts WHERE location_id = 'l' AND external_id = 'x'`)).toContain('ix_contacts_external');
    expect(plan(`SELECT id FROM appointments WHERE location_id = 'l' AND external_id = 'x'`)).toContain('ix_appts_external');
    expect(plan(`SELECT c.id FROM contacts c WHERE c.location_id = 'l' AND lower(c.last_name) = lower('x')`)).toContain('ix_contacts_lower_last');
    expect(plan(`SELECT c.id FROM contacts c WHERE c.location_id = 'l' AND substr(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(c.phone, ' ', ''), '-', ''), '/', ''), '(', ''), ')', ''), -7) = '1'`)).toContain('ix_contacts_phone_tail');
  });
});
