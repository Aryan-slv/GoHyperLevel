import { afterAll, beforeAll, expect, it } from 'vitest';
import { startTestApp } from './helpers.js';

let t: Awaited<ReturnType<typeof startTestApp>>;
beforeAll(async () => {
  t = await startTestApp();
  await t.setup();
});
afterAll(() => t?.close());

it('an admin deletes one backup; other names are refused', async () => {
  const name = (await t.api.post('/api/admin/backups', {})).data.name;
  expect((await t.api.del('/api/admin/backups/..%2Fpghl.db')).status).toBe(404);
  expect((await t.api.del(`/api/admin/backups/${name}`)).status).toBe(200);
  expect((await t.api.get('/api/admin/backups')).data.backups.map((b: any) => b.name)).not.toContain(name);
});

it('saves a schedule, refuses nonsense, and keeps only that many', async () => {
  expect((await t.api.put('/api/admin/backup-schedule', { every_days: 2, keep: 1 })).status).toBe(400);
  expect((await t.api.put('/api/admin/backup-schedule', { every_days: 0, keep: 0 })).status).toBe(400);
  expect((await t.api.put('/api/admin/backup-schedule', { every_days: 0, keep: 1 })).status).toBe(200);
  await t.api.post('/api/admin/backups', {});
  await t.api.post('/api/admin/backups', {});
  const r = (await t.api.get('/api/admin/backups')).data;
  expect([r.enabled, r.every_days, r.keep, r.backups.length]).toEqual([false, 0, 1, 1]);
});
