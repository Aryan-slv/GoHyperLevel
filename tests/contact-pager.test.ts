import { afterAll, beforeAll, expect, it } from 'vitest';
import { startTestApp } from './helpers.js';

let t: Awaited<ReturnType<typeof startTestApp>>;
beforeAll(async () => {
  t = await startTestApp();
  await t.setup();
  for (const n of ['Cara', 'Abe', 'Bo']) await t.api.post('/api/contacts', { first_name: n, email: `${n}@example.com` });
});
afterAll(() => t?.close());

it('only=ids keeps the list order (previous/next on the contact page)', async () => {
  for (const qs of ['', 'sort=name', 'sort=name&dir=desc']) {
    const list = (await t.api.get(`/api/contacts?${qs}`)).data.contacts.map((c: any) => c.id);
    expect((await t.api.get(`/api/contacts?${qs}&only=ids`)).data.ids).toEqual(list);
  }
});

it('per-channel DND and workflow runs of a contact', async () => {
  const id = (await t.api.get('/api/contacts')).data.contacts[0].id;
  expect((await t.api.put(`/api/contacts/${id}/dnd`, { channel: 'phone', on: true })).data.channels).toEqual(['phone']);
  expect((await t.api.get(`/api/contacts/${id}/dnd`)).data.channels).toEqual(['phone']);
  expect((await t.api.put(`/api/contacts/${id}/dnd`, { channel: 'phone', on: false })).data.channels).toEqual([]);
  expect((await t.api.put(`/api/contacts/${id}/dnd`, { channel: 'pigeon', on: true })).status).toBe(400);
  expect((await t.api.get(`/api/contacts/${id}/workflow-runs`)).data).toEqual([]);
});
