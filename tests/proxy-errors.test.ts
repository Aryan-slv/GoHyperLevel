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

describe('errors of outside services behind Cloudflare', () => {
  it('keep their reason: 424 instead of the 502 that Cloudflare would replace with its own page', async () => {
    t.app.services.landCompsFetch = (async () => new Response('{}', { status: 500 })) as typeof fetch;
    // A connection check whose outside service fails; Cloudflare adds `cf-ray` to every request it passes on.
    const check = (headers: Record<string, string>) =>
      t.api.raw('/api/land-comps/config', {
        method: 'PUT',
        headers: { 'content-type': 'application/json', 'x-pghl': '1', cookie: t.api.cookie, 'x-location-id': t.api.location, ...headers },
        body: JSON.stringify({ repo: 'ada/comps', code_repo: 'ada/code', branch: '', token: 'ghp_test_token_1234' }),
      });
    const direct = await check({});
    const proxied = await check({ 'cf-ray': 'test' });
    expect(direct.status).toBe(502);
    expect(proxied.status).toBe(424);
    expect(await proxied.json()).toEqual(await direct.json());
  });
});
