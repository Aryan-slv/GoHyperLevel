import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { GhlClient, importFromGhl, type ImportCursor, type ImportProgress } from '../server/services/ghl-import.js';
import { startTestApp } from './helpers.js';

/** GoHighLevel import: Phase 0 & 1 tests (limits, exact cursor, short last page, pause & resume, 409 when idle). */

const ALL_CONTACTS = Array.from({ length: 250 }, (_, i) => ({
  id: `ghl_c_${String(i + 1).padStart(3, '0')}`,
  firstName: `User${i + 1}`,
  lastName: 'Test',
  email: `user${i + 1}@example.com`,
}));

function makeFakeGhl(opts: { total?: number; onContactsPage?: (pageIdx: number, limit: number) => Promise<void> | void } = {}) {
  const contacts = ALL_CONTACTS.slice(0, opts.total ?? ALL_CONTACTS.length);
  const requests: { path: string; limit?: number; startAfterId?: string }[] = [];
  const fetchImpl = (async (input: URL | string) => {
    const url = typeof input === 'string' ? new URL(input) : input;
    const path = url.pathname;
    let body: any = {};
    if (path.endsWith('/customFields')) body = { customFields: [] };
    else if (path.endsWith('/tags')) body = { tags: [] };
    else if (path === '/contacts/') {
      const limit = Number(url.searchParams.get('limit') || 100);
      const startAfterId = url.searchParams.get('startAfterId') || undefined;
      requests.push({ path, limit, startAfterId });
      const startIdx = startAfterId ? contacts.findIndex((c) => c.id === startAfterId) + 1 : 0;
      await opts.onContactsPage?.(requests.length - 1, limit);
      const slice = contacts.slice(startIdx, startIdx + limit);
      const last = slice[slice.length - 1];
      body = {
        contacts: slice,
        meta: {
          total: contacts.length,
          startAfterId: last ? last.id : undefined,
          startAfter: last ? startIdx + slice.length : undefined,
        },
      };
    }
    return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
  return { fetchImpl, requests };
}

let t: Awaited<ReturnType<typeof startTestApp>>;
let loc = '';

beforeAll(async () => {
  t = await startTestApp();
  await t.setup();
  loc = t.app.db.get<{ id: string }>('SELECT id FROM locations')!.id;
});

afterAll(() => t?.close());

beforeEach(() => {
  t.app.db.run('DELETE FROM contacts WHERE location_id = ?', loc);
  t.app.db.run('DELETE FROM ghl_import_state WHERE location_id = ?', loc);
  t.app.db.run('DELETE FROM ghl_import_seen WHERE location_id = ?', loc);
  delete (t.app.services as Record<string, any>).ghlFetch;
});

describe('GoHighLevel import limits & pause', () => {
  it('imports in batches of 120 (100+20, 100+20, 10) with exact cursor and no duplicates', async () => {
    const fake = makeFakeGhl();
    const client = new GhlClient('pit-test', fake.fetchImpl, 0);
    let savedCursor: ImportCursor = {};

    // Run 1: limit 120 -> requests 100 + 20, stops at limit, not marked completed.
    const p1: ImportProgress = { part: 'start', done: 0, log: [], counts: {} };
    await importFromGhl(t.app, loc, client, 'ghl-loc', ['contacts'], p1, {
      mode: 'refresh_all',
      limits: { contacts: 120 },
      onSave: (c) => {
        savedCursor = c;
      },
    });
    expect(p1.stopped).toBe('limit');
    expect(p1.done).toBe(120);
    expect(savedCursor.completedParts).not.toContain('contacts');
    expect(savedCursor.contacts?.startAfterId).toBe('ghl_c_120');
    expect(fake.requests.map((r) => r.limit)).toEqual([100, 20]);
    expect(t.app.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM contacts WHERE location_id = ?', loc)!.n).toBe(120);

    // Run 2: resume with limit 120 -> 100 + 20 -> 240 total.
    fake.requests.length = 0;
    const p2: ImportProgress = { part: 'start', done: p1.done, total: p1.total, log: [], counts: { ...p1.counts } };
    await importFromGhl(t.app, loc, client, 'ghl-loc', ['contacts'], p2, {
      mode: 'refresh_all',
      cursor: savedCursor,
      limits: { contacts: 120 },
      onSave: (c) => {
        savedCursor = c;
      },
    });
    expect(p2.stopped).toBe('limit');
    expect(p2.done).toBe(240);
    expect(savedCursor.completedParts).not.toContain('contacts');
    expect(savedCursor.contacts?.startAfterId).toBe('ghl_c_240');
    expect(fake.requests.map((r) => r.limit)).toEqual([100, 20]);
    expect(t.app.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM contacts WHERE location_id = ?', loc)!.n).toBe(240);

    // Run 3: resume with limit 120 -> fetches remaining 10 and completes.
    fake.requests.length = 0;
    const p3: ImportProgress = { part: 'start', done: p2.done, total: p2.total, log: [], counts: { ...p2.counts } };
    await importFromGhl(t.app, loc, client, 'ghl-loc', ['contacts'], p3, {
      mode: 'refresh_all',
      cursor: savedCursor,
      limits: { contacts: 120 },
      onSave: (c) => {
        savedCursor = c;
      },
    });
    expect(p3.stopped).toBeUndefined();
    expect(p3.part).toBe('done');
    expect(p3.done).toBe(250);
    expect(savedCursor.completedParts).toContain('contacts');
    expect(t.app.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM contacts WHERE location_id = ?', loc)!.n).toBe(250);
  });

  it('does not mark a part completed on a short page (< 100) caused by limit', async () => {
    const fake = makeFakeGhl({ total: 120 });
    const client = new GhlClient('pit-test', fake.fetchImpl, 0);
    let savedCursor: ImportCursor = {};
    const p: ImportProgress = { part: 'start', done: 0, log: [], counts: {} };
    await importFromGhl(t.app, loc, client, 'ghl-loc', ['contacts'], p, {
      limits: { contacts: 50 },
      onSave: (c) => {
        savedCursor = c;
      },
    });
    expect(p.stopped).toBe('limit');
    expect(p.done).toBe(50);
    expect(savedCursor.completedParts).not.toContain('contacts');
  });

  it('a part that hits its limit does not block the next parts', async () => {
    const fake = makeFakeGhl({ total: 120 });
    const client = new GhlClient('pit-test', fake.fetchImpl, 0);
    const p: ImportProgress = { part: 'start', done: 0, log: [], counts: {} };
    await importFromGhl(t.app, loc, client, 'ghl-loc', ['contacts', 'notes'], p, { limits: { contacts: 10, notes: 5 } });
    expect(p.stopped).toBe('limit');
    expect(p.log.join('\n')).toContain('Stopped at limit (contacts)');
    expect(p.log.join('\n')).toContain('Stopped at limit (notes)');
  });

  it('returns 409 on pause when idle, and pauses/resumes a running job via API', async () => {
    const idlePause = await t.api.post('/api/import/ghl/pause', {});
    expect(idlePause.status).toBe(409);

    const invalidLimit = await t.api.post('/api/import/ghl', {
      token: 'pit-test',
      ghl_location_id: 'ghl-loc',
      parts: ['contacts'],
      limits: { contacts: 0 },
    });
    expect(invalidLimit.status).toBe(400);

    let pauseGateResolve: (() => void) | null = null;
    const pauseGate = new Promise<void>((r) => {
      pauseGateResolve = r;
    });
    let page1SeenResolve: (() => void) | null = null;
    const page1Seen = new Promise<void>((r) => {
      page1SeenResolve = r;
    });

    const fake = makeFakeGhl({
      onContactsPage: async (pageIdx) => {
        if (pageIdx === 1) {
          page1SeenResolve?.();
          await pauseGate;
        }
      },
    });
    (t.app.services as Record<string, any>).ghlFetch = fake.fetchImpl;

    const startRes = await t.api.post('/api/import/ghl', {
      token: 'pit-test',
      ghl_location_id: 'ghl-loc',
      parts: ['contacts'],
      resume: false,
    });
    expect(startRes.status).toBe(200);
    const jobId = startRes.data.id;

    await page1Seen;
    const pauseRes = await t.api.post('/api/import/ghl/pause', {});
    expect(pauseRes.status).toBe(200);
    expect(pauseRes.data.pauseRequested).toBe(true);
    pauseGateResolve?.();

    let job: any;
    for (let i = 0; i < 40; i++) {
      job = (await t.api.get(`/api/import/jobs/${jobId}`)).data;
      if (job.status !== 'running') break;
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(job.status).toBe('paused');
    expect(job.progress.stopped).toBe('paused');
    const pausedCount = t.app.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM contacts WHERE location_id = ?', loc)!.n;
    expect(pausedCount).toBeGreaterThanOrEqual(100);
    expect(pausedCount).toBeLessThan(250);

    // Resume to completion.
    const resumeRes = await t.api.post('/api/import/ghl', {
      ghl_location_id: 'ghl-loc',
      parts: ['contacts'],
      resume: true,
    });
    expect(resumeRes.status).toBe(200);
    let doneJob: any;
    for (let i = 0; i < 40; i++) {
      doneJob = (await t.api.get(`/api/import/jobs/${resumeRes.data.id}`)).data;
      if (doneJob.status !== 'running') break;
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(doneJob.status).toBe('done');
    expect(t.app.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM contacts WHERE location_id = ?', loc)!.n).toBe(250);
  });

  it('previews counts and field templates without writing to the database', async () => {
    const fakeFetch = (async (input: URL | string) => {
      const url = typeof input === 'string' ? new URL(input) : input;
      const path = url.pathname;
      let body: any = {};
      if (path.endsWith('/customFields')) {
        body = {
          customFields: [
            { id: 'f1', name: 'Next Call', fieldKey: 'contact.next_call', dataType: 'TEXT', model: 'contact', parentId: 'dir1' },
            { id: 'f2', name: 'Junk', fieldKey: 'contact.junk', dataType: 'TEXT', model: 'contact', parentId: 'dirIgn' },
            { id: 'f3', name: 'Acreage', fieldKey: 'opportunity.acreage', dataType: 'NUMERICAL', model: 'opportunity', parentId: 'dir1' },
          ],
        };
      } else if (path.includes('/customFields/')) {
        const fid = path.split('/').pop();
        body = { customField: { name: fid === 'dirIgn' ? 'Ignore: Temp' : 'General' } };
      } else if (path.endsWith('/tags')) body = { tags: [{ name: 'VIP' }, { name: 'Lead' }] };
      else if (path === '/contacts/') body = { contacts: [ALL_CONTACTS[0]], meta: { total: 250 } };
      else if (path === '/opportunities/pipelines') body = { pipelines: [{ id: 'p1', name: 'Sales', stages: [{ id: 's1', name: 'New' }] }] };
      else if (path === '/opportunities/search') body = { opportunities: [{ id: 'o1' }], meta: { total: 42 } };
      else if (path === '/calendars/') body = { calendars: [{ id: 'cal1', name: 'Intro' }, { id: 'cal2', name: 'Demo' }] };
      return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof fetch;

    (t.app.services as Record<string, any>).ghlFetch = fakeFetch;

    const beforeContacts = t.app.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM contacts WHERE location_id = ?', loc)!.n;
    const beforeFields = t.app.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM custom_fields WHERE location_id = ?', loc)!.n;
    const beforePipelines = t.app.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM pipelines WHERE location_id = ?', loc)!.n;

    const res = await t.api.post('/api/import/ghl/preview', {
      token: 'pit-test',
      ghl_location_id: 'ghl-loc',
      parts: ['custom_fields', 'tags', 'contacts', 'pipelines', 'opportunities', 'calendars', 'appointments', 'notes'],
    });
    expect(res.status).toBe(200);
    const data = res.data;

    const byPart = Object.fromEntries((data.counts as any[]).map((c) => [c.part, c]));
    expect(byPart.custom_fields).toMatchObject({ ghlTotal: 2, existing: 0, toImport: 2 });
    expect(byPart.tags).toMatchObject({ ghlTotal: 2, toImport: 2 });
    expect(byPart.contacts).toMatchObject({ ghlTotal: 250, existing: 0, toImport: 250 });
    expect(byPart.pipelines).toMatchObject({ ghlTotal: 1, existing: 0, toImport: 1 });
    expect(byPart.opportunities).toMatchObject({ ghlTotal: 42, existing: 0, toImport: 42 });
    expect(byPart.calendars).toMatchObject({ ghlTotal: 2, existing: 0, toImport: 2 });
    expect(byPart.appointments).toMatchObject({ estimatedRequests: 2 });
    expect(byPart.notes).toMatchObject({ estimatedRequests: 250 });

    const fieldById = Object.fromEntries((data.fields as any[]).map((f) => [f.id, f]));
    expect(fieldById.f1).toMatchObject({ object: 'contact', key: 'next_call', status: 'new', folderName: 'General' });
    expect(fieldById.f2).toMatchObject({ object: 'contact', key: 'junk', status: 'skipped', folderName: 'Ignore: Temp' });
    expect(fieldById.f3).toMatchObject({ object: 'opportunity', key: 'acreage', type: 'number', status: 'new' });
    expect((data.standardFields as any[]).some((s) => s.ghlField === 'firstName' && s.targetField === 'first_name')).toBe(true);

    // Preview must not write any rows.
    expect(t.app.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM contacts WHERE location_id = ?', loc)!.n).toBe(beforeContacts);
    expect(t.app.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM custom_fields WHERE location_id = ?', loc)!.n).toBe(beforeFields);
    expect(t.app.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM pipelines WHERE location_id = ?', loc)!.n).toBe(beforePipelines);
  });

  it('new_only skips existing records and counts only newly created records toward the limit', async () => {
    // Seed 100 existing contacts (ghl_c_001..100) with custom local first_name.
    const fake100 = makeFakeGhl({ total: 100 });
    await importFromGhl(t.app, loc, new GhlClient('pit-test', fake100.fetchImpl, 0), 'ghl-loc', ['contacts'], { part: 'start', done: 0, log: [], counts: {} }, { mode: 'refresh_all' });
    t.app.db.run("UPDATE contacts SET first_name = 'LocalEdit' WHERE location_id = ? AND external_id = 'ghl_c_001'", loc);

    // Now GHL has 110 contacts; run new_only with limit=5.
    const fake110 = makeFakeGhl({ total: 110 });
    let savedCursor: ImportCursor = {};
    const p1: ImportProgress = { part: 'start', done: 0, log: [], counts: {} };
    await importFromGhl(t.app, loc, new GhlClient('pit-test', fake110.fetchImpl, 0), 'ghl-loc', ['contacts'], p1, {
      mode: 'new_only',
      limits: { contacts: 5 },
      onSave: (c) => {
        savedCursor = c;
      },
    });
    expect(p1.stopped).toBe('limit');
    expect(p1.done).toBe(105);
    expect(p1.partStats?.contacts).toEqual({ created: 5, updated: 0, unchanged: 100 });
    expect(savedCursor.contacts?.startAfterId).toBe('ghl_c_105');
    // Local edit must be preserved in new_only.
    expect(t.app.db.get<{ first_name: string }>("SELECT first_name FROM contacts WHERE location_id = ? AND external_id = 'ghl_c_001'", loc)!.first_name).toBe('LocalEdit');
    expect(t.app.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM contacts WHERE location_id = ?', loc)!.n).toBe(105);

    // Resume with limit=5 -> imports the remaining 5 and completes.
    const p2: ImportProgress = { part: 'start', done: p1.done, total: p1.total, log: [], counts: { ...p1.counts } };
    await importFromGhl(t.app, loc, new GhlClient('pit-test', fake110.fetchImpl, 0), 'ghl-loc', ['contacts'], p2, {
      mode: 'new_only',
      cursor: savedCursor,
      limits: { contacts: 5 },
      onSave: (c) => {
        savedCursor = c;
      },
    });
    expect(p2.stopped).toBeUndefined();
    expect(p2.part).toBe('done');
    expect(p2.partStats?.contacts).toEqual({ created: 5, updated: 0, unchanged: 0 });
    expect(t.app.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM contacts WHERE location_id = ?', loc)!.n).toBe(110);
  });

  it('new_and_changed skips unchanged dateUpdated and writes only new or changed records', async () => {
    let rows = [
      { id: 'c1', firstName: 'Alice', lastName: 'One', email: 'a@example.com', dateUpdated: '2026-01-01T00:00:00Z' },
      { id: 'c2', firstName: 'Bob', lastName: 'Two', email: 'b@example.com', dateUpdated: '2026-01-01T00:00:00Z' },
    ];
    const fetchImpl = (async () =>
      new Response(JSON.stringify({ contacts: rows, meta: { total: rows.length } }), {
        headers: { 'content-type': 'application/json' },
      })) as unknown as typeof fetch;

    await importFromGhl(t.app, loc, new GhlClient('pit-test', fetchImpl, 0), 'ghl-loc', ['contacts'], { part: 'start', done: 0, log: [], counts: {} }, { mode: 'new_and_changed' });
    // Local edit on c1 (will NOT be overwritten because c1's dateUpdated stays the same).
    t.app.db.run("UPDATE contacts SET first_name = 'AliceLocal' WHERE location_id = ? AND external_id = 'c1'", loc);

    // c1 unchanged, c2 updated, c3 new.
    rows = [
      { id: 'c1', firstName: 'Alice', lastName: 'One', email: 'a@example.com', dateUpdated: '2026-01-01T00:00:00Z' },
      { id: 'c2', firstName: 'Bobby', lastName: 'Two', email: 'b@example.com', dateUpdated: '2026-02-01T00:00:00Z' },
      { id: 'c3', firstName: 'Cara', lastName: 'Three', email: 'c@example.com', dateUpdated: '2026-02-01T00:00:00Z' },
    ];
    const p2: ImportProgress = { part: 'start', done: 0, log: [], counts: {} };
    await importFromGhl(t.app, loc, new GhlClient('pit-test', fetchImpl, 0), 'ghl-loc', ['contacts'], p2, { mode: 'new_and_changed' });

    expect(p2.partStats?.contacts).toEqual({ created: 1, updated: 1, unchanged: 1 });
    expect(t.app.db.get<{ first_name: string }>("SELECT first_name FROM contacts WHERE location_id = ? AND external_id = 'c1'", loc)!.first_name).toBe('AliceLocal');
    expect(t.app.db.get<{ first_name: string }>("SELECT first_name FROM contacts WHERE location_id = ? AND external_id = 'c2'", loc)!.first_name).toBe('Bobby');
    expect(t.app.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM contacts WHERE location_id = ?', loc)!.n).toBe(3);
  });

  it('links an unlinked local contact with a matching email instead of duplicating it, and rejects invalid mode', async () => {
    t.app.db.insert('contacts', {
      id: 'local_1',
      location_id: loc,
      first_name: 'Existing',
      last_name: 'Local',
      email: 'match@example.com',
      phone: '',
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });
    const fetchImpl = (async () =>
      new Response(
        JSON.stringify({
          contacts: [{ id: 'ghl_match', firstName: 'GHL', lastName: 'Name', email: 'MATCH@example.com', dateUpdated: '2026-01-01T00:00:00Z' }],
          meta: { total: 1 },
        }),
        { headers: { 'content-type': 'application/json' } },
      )) as unknown as typeof fetch;

    const p: ImportProgress = { part: 'start', done: 0, log: [], counts: {} };
    await importFromGhl(t.app, loc, new GhlClient('pit-test', fetchImpl, 0), 'ghl-loc', ['contacts'], p, { mode: 'new_only' });
    expect(p.partStats?.contacts).toEqual({ created: 0, updated: 0, unchanged: 1 });
    expect(t.app.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM contacts WHERE location_id = ?', loc)!.n).toBe(1);
    expect(t.app.db.get<{ external_id: string }>('SELECT external_id FROM contacts WHERE id = ?', 'local_1')!.external_id).toBe('ghl_match');

    const badMode = await t.api.post('/api/import/ghl', { token: 'pit-test', ghl_location_id: 'ghl-loc', mode: 'bogus' });
    expect(badMode.status).toBe(400);
  });
});
