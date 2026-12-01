import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestApp } from './helpers.js';
import { renderReport, templateHtml } from '../server/modules/land-comps.js';

/** A stand-in for the two GitHub repositories (made-up parcels; nothing here is real data). */
const files = new Map<string, string>();
const blobs = new Map<string, string>();
const seen: { url: string; auth: string }[] = [];
let n = 0;
let tree: { path: string; sha: string }[] = [];
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const sha = (text: string) => `s${text.length}-${[...text].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7)}`;
const github = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
  const url = new URL(String(input));
  seen.push({ url: url.pathname, auth: String((init.headers as Record<string, string>)?.authorization ?? '') });
  const [, , owner, repo, ...rest] = url.pathname.split('/');
  const path = rest.join('/');
  const body = init.body ? JSON.parse(String(init.body)) : undefined;
  if (path.startsWith('contents/')) {
    // The template repository's only branch is not called like the data repository's.
    const ref = url.searchParams.get('ref');
    if (ref && ref !== (repo === 'code' ? 'web-app' : 'main')) return reply(404, {});
    const key = `${owner}/${repo}:${decodeURIComponent(path.slice(9))}`;
    const text = files.get(key);
    if (text === undefined) return reply(404, {});
    blobs.set(sha(text), text);
    // Like GitHub: large files come without content and are read as a blob.
    return reply(200, { sha: sha(text), content: text.length > 2000 ? '' : Buffer.from(text).toString('base64') });
  }
  if (path.startsWith('git/blobs/')) return reply(200, { content: Buffer.from(blobs.get(path.slice(10))!).toString('base64') });
  if (path === 'git/blobs') {
    const id = `b${++n}`;
    blobs.set(id, Buffer.from(body.content, 'base64').toString('utf8'));
    return reply(201, { sha: id });
  }
  if (path.startsWith('git/ref/')) return reply(200, { object: { sha: 'head' } });
  if (path === 'git/commits/head') return reply(200, { tree: { sha: 'base' } });
  if (path === 'git/trees') return ((tree = body.tree), reply(201, { sha: 'tree' }));
  if (path === 'git/commits') return reply(201, { sha: 'new' });
  if (path.startsWith('git/refs/')) {
    for (const f of tree) files.set(`${owner}/${repo}:${f.path}`, blobs.get(f.sha)!);
    return reply(200, {});
  }
  return reply(404, {});
}) as typeof fetch;

const TEMPLATE = `window.__LI_TPL = ${JSON.stringify('<!doctype html><html><head><title>APN __APN__ __COUNTY__</title></head><body><script id="payload" type="application/json">__DATA__</script></body></html>')};`;
const data = (k: string) => `ada/comps:parcels/${k}/${'data.json'}`;
const KEY = 'LI-1';

let t: Awaited<ReturnType<typeof startTestApp>>;
beforeAll(async () => {
  t = await startTestApp();
  await t.setup();
  t.app.services.landCompsFetch = github;
  files.set('ada/code:lib/report_template.js', TEMPLATE);
  files.set('ada/comps:index.json', JSON.stringify([{ parcelKey: KEY, owner: 'Test Owner', apn: '000-111.22', county: 'Sample County', state: 'TX', acres: '10', version: 1 }]));
  files.set(data(KEY), JSON.stringify({ subject: { owner: 'Test Owner', apn: '000-111.22', county: 'Sample County' }, filler: 'x'.repeat(3000), note: '</script><script>alert(1)</script>' }));
  files.set(`ada/comps:parcels/${KEY}/work.json`, JSON.stringify({ version: 1, notes: { nOffer: 'first' }, savedBy: 'Bo' }));
});
afterAll(async () => {
  await t.close();
});

const connect = { repo: 'ada/comps', code_repo: 'ada/code', branch: 'main', token: 'ghp_test_token_1234' };

describe('Land Comps', () => {
  it('is connected by an admin; the token is stored sealed and never sent back', async () => {
    expect((await t.api.get('/api/land-comps')).status).toBe(409);
    expect((await t.api.put('/api/land-comps/config', { ...connect, repo: 'no slash' })).status).toBe(400);
    const r = await t.api.put('/api/land-comps/config', connect);
    expect(r.data).toMatchObject({ configured: true, repo: 'ada/comps', token_hint: '…1234' });
    expect(JSON.stringify(r.data)).not.toContain('ghp_test');
    expect(t.app.db.get<{ token_enc: string }>('SELECT token_enc FROM land_comps_config')!.token_enc).not.toContain('ghp_test');
    // The two repositories mixed up (the data one twice): refused with the reason, nothing changed.
    const mixed = await t.api.put('/api/land-comps/config', { ...connect, code_repo: 'ada/comps' });
    expect(mixed.status).toBe(400);
    expect(mixed.data.error).toMatch(/report_template/);
    expect((await t.api.get('/api/land-comps/config')).data.code_repo).toBe('ada/code');
    // Another repository needs the token again: a stored one is not sent somewhere new.
    expect((await t.api.put('/api/land-comps/config', { ...connect, repo: 'eve/other', token: '' })).status).toBe(400);
  });

  it('says what is wrong instead of showing no parcels', async () => {
    const wrong = await t.api.put('/api/land-comps/config', { ...connect, code_repo: 'ada/comps' });
    expect(wrong.status).toBe(400);
    expect(wrong.data.error).toContain('ada/comps: lib/report_template.js');
    expect((await t.api.put('/api/land-comps/config', { ...connect, repo: 'ada/missing' })).data.error).toContain('index.json');
    expect((await t.api.get('/api/land-comps/config')).data.code_repo).toBe('ada/code');
    const list = files.get('ada/comps:index.json')!;
    files.delete('ada/comps:index.json');
    const gone = await t.api.get('/api/land-comps');
    expect(gone.status).toBe(502);
    expect(gone.data.error).toContain('index.json');
    files.set('ada/comps:index.json', list);
  });

  it('lists parcels and links the opportunities that carry the parcel number', async () => {
    expect((await t.api.get('/api/land-comps')).data.parcels.map((p: any) => p.owner)).toEqual(['Test Owner']);
    expect(seen.at(-1)!.auth).toBe('Bearer ghp_test_token_1234');
    const pipeline = (await t.api.get('/api/pipelines')).data[0];
    const apn = (await t.api.post('/api/properties', { object: 'opportunity', label: 'APN', type: 'text' })).data;
    const opp = (await t.api.post('/api/opportunities', { pipeline_id: pipeline.id, name: 'North lot', contact: { first_name: 'Cy', email: 'cy@example.test' } })).data;
    await t.api.put(`/api/opportunities/${opp.id}/properties`, { properties: { [apn.key]: '000 111 22' } });
    const info = (await t.api.get(`/api/land-comps/${KEY}`)).data;
    expect(info.opportunities.map((o: any) => o.name)).toEqual(['North lot']);
    expect((await t.api.get('/api/land-comps/LI-unknown')).status).toBe(404);
    expect((await t.api.get('/api/land-comps/..')).status).toBeGreaterThanOrEqual(400);
  });

  it('renders the report sandboxed, with the saved notes and escaped data', async () => {
    const r = await t.api.get(`/api/land-comps/${KEY}/report`);
    expect(r.status).toBe(200);
    const csp = r.headers.get('content-security-policy')!;
    expect(csp).toContain('sandbox allow-scripts');
    expect(csp).not.toContain('allow-same-origin');
    const html = String(r.data);
    expect(html).toContain('APN 000-111.22 Sample County');
    expect(html).toContain('"nOffer":"first"');
    expect(html).toContain('landcomps:ask');
    expect(html).not.toContain('</script><script>alert(1)');
  });

  it('saves notes as one commit and refuses to overwrite newer work', async () => {
    const work = { notes: { nOffer: 'second' }, subject: { owner: 'Test Owner', apn: '000-111.22' } };
    const ok = (await t.api.post(`/api/land-comps/${KEY}/work`, { baseVersion: 1, work })).data;
    expect(ok).toMatchObject({ ok: true, version: 2 });
    expect(JSON.parse(files.get(`ada/comps:parcels/${KEY}/work.json`)!)).toMatchObject({ version: 2, parcelKey: KEY, notes: { nOffer: 'second' } });
    expect(JSON.parse(files.get('ada/comps:index.json')!)[0]).toMatchObject({ version: 2, county: '' });
    const stale = (await t.api.post(`/api/land-comps/${KEY}/work`, { baseVersion: 1, work })).data;
    expect(stale).toMatchObject({ ok: false, conflict: true, serverVersion: 2 });
    expect((await t.api.get(`/api/land-comps/${KEY}/work`)).data).toMatchObject({ ok: true, work: { version: 2 } });
    expect((await t.api.post(`/api/land-comps/${KEY}/work`, { baseVersion: 1, force: true, work })).data).toMatchObject({ ok: true, version: 3 });
  });

  it('keeps other sub-accounts out and disconnects', async () => {
    const other = (await t.api.post('/api/locations', { name: 'Other' })).data;
    const mine = (await t.api.get('/api/me')).data.locations[0].id;
    t.api.setLocation(other.id);
    expect((await t.api.get('/api/land-comps')).status).toBe(409);
    t.api.setLocation(mine);
    const gone = await t.api.del('/api/land-comps/config');
    expect(gone.data.configured).toBe(false);
    expect((await t.api.get('/api/land-comps')).status).toBe(409);
  });

  it('reads the template without running it', () => {
    expect(templateHtml(TEMPLATE)).toContain('__DATA__');
    expect(() => templateHtml('process.exit(1)')).toThrow();
    expect(renderReport('<html><head></head><body>__APN__</body></html>', { subject: { apn: '<b>' } }, null)).toContain('&lt;b&gt;');
  });
});

describe('the save hand-off of the sandboxed report', () => {
  it('passes only save and pull to the page around it and answers the report like a server', async () => {
    const script = /<script>([\s\S]*?)<\/script>/.exec(renderReport('<html><head></head><body></body></html>', {}, null))![1]!;
    const sent: any[] = [];
    const passed: string[] = [];
    let listener: (e: unknown) => void = () => {};
    const parent = { postMessage: (m: unknown) => sent.push(m) };
    const window = { parent, fetch: async (u: string) => (passed.push(u), 'network'), addEventListener: (_: string, f: typeof listener) => (listener = f) };
    new Function('window', script)(window);

    expect(await window.fetch('https://example.test/tile')).toBe('network');
    const saving = (window.fetch as any)('/api/save', { method: 'POST', body: JSON.stringify({ baseVersion: 1 }) });
    (window.fetch as any)('/api/pull?parcelKey=x');
    expect(sent.map((m) => [m.action, m.body])).toEqual([['save', { baseVersion: 1 }], ['pull', null]]);
    // A message from anywhere else is ignored.
    listener({ source: {}, data: { type: 'landcomps:reply', id: sent[0].id, status: 500, body: {} } });
    listener({ source: parent, data: { type: 'landcomps:reply', id: sent[0].id, status: 200, body: { ok: true, version: 2 } } });
    const answer = await saving;
    expect(answer.status).toBe(200);
    expect(await answer.json()).toEqual({ ok: true, version: 2 });
    expect(passed).toEqual(['https://example.test/tile']);
  });
});

describe('who is saving', () => {
  it('answers the name question with the signed-in person, without a pop-up', () => {
    const html = renderReport('<html><head></head><body></body></html>', {}, null, 'Ada </script> Byron');
    const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)][1]![1]!;
    const asked: string[] = [];
    const window: any = { prompt: (q: string) => (asked.push(q), 'typed') };
    new Function('window', script)(window);
    expect(window.localStorage.getItem('landcomps:name')).toBe('Ada </script> Byron');
    expect(window.prompt('Your name, so the team can see who saved this:')).toBe('Ada </script> Byron');
    expect(window.prompt('Something else?')).toBe('typed');
    expect(asked).toEqual(['Something else?']);
  });
});
