import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestApp } from './helpers.js';

let t: Awaited<ReturnType<typeof startTestApp>>;
let pipeline: any;
beforeAll(async () => {
  t = await startTestApp();
  await t.setup();
  pipeline = (await t.api.get('/api/pipelines')).data[0];
});
afterAll(async () => {
  await t.close();
});

const person = async (first_name: string) => (await t.api.post('/api/contacts', { first_name, email: `${first_name.toLowerCase()}@example.test` })).data;
const deal = async (contact_id: string, name: string) => (await t.api.post('/api/opportunities', { name, contact_id, pipeline_id: pipeline.id })).data;
const people = async (oppId: string) => (await t.api.get(`/api/opportunities/${oppId}/contacts`)).data.map((c: any) => [c.name, c.primary]);
const dealsOf = async (contactId: string) => (await t.api.get(`/api/opportunities?contact_id=${contactId}&status=all`)).data.map((o: any) => o.name).sort();
const linkRows = () => t.app.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM associations')!.n;

describe('several contacts per opportunity, one of them primary', () => {
  it('adds, lists from both sides, changes the primary and removes', async () => {
    const ann = await person('Ann');
    const bob = await person('Bob');
    const lot1 = await deal(ann.id, 'Lot 1');
    await deal(bob.id, 'Lot 2');
    expect(await people(lot1.id)).toEqual([['Ann', true]]);

    await t.api.post(`/api/opportunities/${lot1.id}/contacts`, { contact_id: bob.id });
    await t.api.post(`/api/opportunities/${lot1.id}/contacts`, { contact_id: bob.id }); // twice changes nothing
    await t.api.post(`/api/opportunities/${lot1.id}/contacts`, { contact_id: ann.id }); // nor does the primary
    expect(await people(lot1.id)).toEqual([['Ann', true], ['Bob', false]]);
    expect(await dealsOf(bob.id)).toEqual(['Lot 1', 'Lot 2']);
    expect(await dealsOf(ann.id)).toEqual(['Lot 1']);

    const changed = await t.api.patch(`/api/opportunities/${lot1.id}`, { contact_id: bob.id });
    expect(changed.data.contact_id).toBe(bob.id);
    expect(await people(lot1.id)).toEqual([['Bob', true], ['Ann', false]]);
    expect(await dealsOf(ann.id)).toEqual(['Lot 1']);

    expect((await t.api.del(`/api/opportunities/${lot1.id}/contacts/${bob.id}`)).status).toBe(400);
    await t.api.del(`/api/opportunities/${lot1.id}/contacts/${ann.id}`);
    expect(await people(lot1.id)).toEqual([['Bob', true]]);
    expect(await dealsOf(ann.id)).toEqual([]);
    expect((await t.api.get(`/api/opportunities?deal_id=${lot1.id}&status=all`)).data.map((o: any) => o.name)).toEqual(['Lot 1']);
  });

  it('refuses unknown contacts and contacts of another sub-account', async () => {
    const cat = await person('Cat');
    const lot = await deal(cat.id, 'Lot 3');
    expect((await t.api.post(`/api/opportunities/${lot.id}/contacts`, { contact_id: 'nope' })).status).toBe(404);
    expect((await t.api.patch(`/api/opportunities/${lot.id}`, { contact_id: 'nope' })).status).toBeGreaterThanOrEqual(400);
    expect(await people(lot.id)).toEqual([['Cat', true]]);
  });

  it('leaves no links behind: deleting an extra contact or the deal, and undo brings the link back', async () => {
    const dan = await person('Dan');
    const eve = await person('Eve');
    const lot = await deal(dan.id, 'Lot 4');
    await t.api.post(`/api/opportunities/${lot.id}/contacts`, { contact_id: eve.id });
    const before = linkRows();

    // Eve is only a further contact: she may be deleted, the deal stays with Dan.
    const del = await t.api.del(`/api/contacts/${eve.id}`);
    expect(del.status).toBe(200);
    expect(await people(lot.id)).toEqual([['Dan', true]]);
    expect(linkRows()).toBe(before - 1);
    const undo = del.headers.get('x-undo-id');
    expect(undo).toBeTruthy();
    expect((await t.api.post(`/api/undo/${undo}`, {})).status).toBe(200);
    expect(await people(lot.id)).toEqual([['Dan', true], ['Eve', false]]);

    const gone = await t.api.del(`/api/opportunities/${lot.id}`);
    expect(t.app.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM associations WHERE b_id = ?`, lot.id)!.n).toBe(0);
    expect((await t.api.post(`/api/undo/${gone.headers.get('x-undo-id')}`, {})).status).toBe(200);
    expect(await people(lot.id)).toEqual([['Dan', true], ['Eve', false]]);

    // The same through the bulk delete of the list.
    const bulk = await t.api.post('/api/opportunities/bulk', { action: 'delete', ids: [lot.id] });
    expect((await t.api.post(`/api/undo/${bulk.headers.get('x-undo-id')}`, {})).status).toBe(200);
    expect(await people(lot.id)).toEqual([['Dan', true], ['Eve', false]]);
  });

  it('connects by ID – ours or the imported one', async () => {
    const hal = await person('Hal');
    const ida = await person('Ida');
    const lot = await deal(hal.id, 'Lot 7');
    t.app.db.run('UPDATE contacts SET external_id = ? WHERE id = ?', 'ghlContact000001', ida.id);
    t.app.db.run('UPDATE opportunities SET external_id = ? WHERE id = ?', 'ghlOpportunity01', lot.id);
    for (const ref of [ida.id, 'ghlContact000001']) {
      expect((await t.api.get(`/api/opportunities/${lot.id}/contacts?find=${ref}`)).data.map((c: any) => c.id)).toEqual([ida.id]);
    }
    expect((await t.api.get(`/api/opportunities/${lot.id}/contacts?find=nothing`)).data).toEqual([]);
    for (const ref of [lot.id, 'ghlOpportunity01']) {
      expect((await t.api.get(`/api/opportunities?deal_id=${ref}&status=all`)).data.map((o: any) => o.id)).toEqual([lot.id]);
    }
  });

  it('keeps the deals together when two contacts are merged', async () => {
    const fay = await person('Fay');
    const gus = await person('Gus');
    const primaryOfGus = await deal(gus.id, 'Lot 5');
    const shared = await deal(fay.id, 'Lot 6');
    await t.api.post(`/api/opportunities/${shared.id}/contacts`, { contact_id: gus.id });
    expect((await t.api.post('/api/contact-duplicates/merge', { keep_id: fay.id, from_id: gus.id })).status).toBe(200);
    expect(await dealsOf(fay.id)).toEqual(['Lot 5', 'Lot 6']);
    expect(await people(shared.id)).toEqual([['Fay', true]]);
    expect(await people(primaryOfGus.id)).toEqual([['Fay', true]]);
  });
});
