import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestApp } from './helpers.js';

const FAKE_KEY = 'KEY_test_telnyx_1234567890123456';
const FAKE_PUB = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';
const APP_ID = '3107417504876594899';
const CONN_ID = '3107268261356504228';
const OVP_ID = '3105097113093015232';
const MP_ID = '4001a23a-6822-457d-b28c-388d377604a3';
const TELNYX_NUM = '+15550000002';
const FORWARD_NUM = '+15550000001';

let t: Awaited<ReturnType<typeof startTestApp>>;
let loc = '';
const requests: { method: string; path: string; body: any }[] = [];
let mockState = {
  appWebhook: 'https://wrong.example.com/hook',
  appVer: '1',
  connWebhook: '',
  connVer: '1',
  sipPref: 'from_anyone',
  parking: false,
  connOvp: '',
  numConn: CONN_ID,
  numMp: '',
};

const fakeTelnyx = (async (input: any, init: any = {}) => {
  const url = String(input);
  const path = url.replace('https://api.telnyx.com/v2', '');
  const method = init.method ?? 'GET';
  const body = init.body ? JSON.parse(String(init.body)) : undefined;
  requests.push({ method, path, body });
  const json = (d: unknown, status = 200) => new Response(JSON.stringify(d), { status, headers: { 'content-type': 'application/json' } });

  if (path === '/public_key') return json({ data: { public: FAKE_PUB } });
  if (path === `/call_control_applications/${APP_ID}` && method === 'GET') {
    return json({ data: { id: APP_ID, active: true, webhook_event_url: mockState.appWebhook, webhook_api_version: mockState.appVer } });
  }
  if (path === `/call_control_applications/${APP_ID}` && method === 'PATCH') {
    if (body.webhook_event_url !== undefined) mockState.appWebhook = body.webhook_event_url;
    if (body.webhook_api_version !== undefined) mockState.appVer = body.webhook_api_version;
    return json({ data: { id: APP_ID } });
  }
  if (path === `/credential_connections/${CONN_ID}` && method === 'GET') {
    return json({
      data: {
        id: CONN_ID,
        active: true,
        webhook_event_url: mockState.connWebhook,
        webhook_api_version: mockState.connVer,
        sip_uri_calling_preference: mockState.sipPref,
        outbound: { call_parking_enabled: mockState.parking, outbound_voice_profile_id: mockState.connOvp },
      },
    });
  }
  if (path === `/credential_connections/${CONN_ID}` && method === 'PATCH') {
    if (body.webhook_event_url !== undefined) mockState.connWebhook = body.webhook_event_url;
    if (body.webhook_api_version !== undefined) mockState.connVer = body.webhook_api_version;
    if (body.sip_uri_calling_preference !== undefined) mockState.sipPref = body.sip_uri_calling_preference;
    if (body.outbound) {
      mockState.parking = !!body.outbound.call_parking_enabled;
      mockState.connOvp = body.outbound.outbound_voice_profile_id ?? mockState.connOvp;
    }
    return json({ data: { id: CONN_ID } });
  }
  if (path === `/outbound_voice_profiles/${OVP_ID}`) {
    return json({
      data: {
        id: OVP_ID,
        enabled: true,
        whitelisted_destinations: ['US', 'CA'],
        daily_spend_limit_enabled: true,
        daily_spend_limit: '10.00',
        call_recording: { call_recording_type: 'none' },
      },
    });
  }
  if (path.startsWith('/phone_numbers?')) {
    return json({ data: [{ id: 'num_1', phone_number: TELNYX_NUM, connection_id: mockState.numConn }] });
  }
  if (path === '/phone_numbers/num_1/messaging') {
    return json({ data: { phone_number: TELNYX_NUM, messaging_profile_id: mockState.numMp } });
  }
  if (path === '/calls' && method === 'POST') {
    return json({ data: { call_control_id: 'v3:test_ccid_123' } }, 201);
  }
  return json({ errors: [{ detail: `Unhandled ${method} ${path}` }] }, 404);
}) as unknown as typeof fetch;

beforeAll(async () => {
  t = await startTestApp();
  await t.setup();
  loc = t.api.location;
  (t.app.services as any).telnyxFetch = fakeTelnyx;
});
afterAll(async () => {
  await t.close();
});

describe('Phase 1: Telnyx telephony settings', () => {
  it('switches carriers while preserving Twilio settings, validates fields, and shares messaging_profile_id with SMS', async () => {
    const tw = await t.api.put('/api/telephony/settings', {
      carrier: 'twilio',
      account_sid: `AC${'1'.repeat(32)}`,
      numbers: '+15550000099',
      forward_to: FORWARD_NUM,
    });
    expect(tw.status).toBe(200);
    expect(tw.data.carrier).toBe('twilio');

    // Bad API key rejected
    const badKey = await t.api.put('/api/telephony/settings', { carrier: 'telnyx', telnyx_api_key: 'not-a-key' });
    expect(badKey.status).toBe(400);

    // Switch to Telnyx
    const tx = await t.api.put('/api/telephony/settings', {
      carrier: 'telnyx',
      telnyx_api_key: FAKE_KEY,
      telnyx_public_key: FAKE_PUB,
      telnyx_app_id: APP_ID,
      telnyx_connection_id: CONN_ID,
      telnyx_outbound_profile_id: OVP_ID,
      messaging_profile_id: MP_ID,
      telnyx_numbers: TELNYX_NUM,
      forward_to: FORWARD_NUM,
    });
    expect(tx.status).toBe(200);
    expect(tx.data).toMatchObject({
      carrier: 'telnyx',
      telnyx_api_key: '••••••',
      telnyx_api_key_set: true,
      telnyx_app_id: APP_ID,
      telnyx_connection_id: CONN_ID,
      telnyx_outbound_profile_id: OVP_ID,
      messaging_profile_id: MP_ID,
      ready: true,
      missing: [],
    });
    // Twilio settings are still preserved underneath
    expect(tx.data.account_sid).toBe(`AC${'1'.repeat(32)}`);
    expect(tx.data.numbers).toEqual(['+15550000099']);

    // messaging_profile_id is stored on sms:telnyx, not duplicated in telephony_settings.data
    const rawRow = t.app.db.get<{ data: string }>('SELECT data FROM telephony_settings WHERE location_id = ?', loc)!;
    expect(JSON.parse(rawRow.data).messaging_profile_id).toBeUndefined();
  });

  it('checks connection (read-only), plans/applies settings on confirm, and places a Telnyx test call', async () => {
    requests.length = 0;
    const chk1 = await t.api.post('/api/telephony/telnyx/check');
    expect(chk1.status).toBe(200);
    expect(chk1.data.ok).toBe(false);
    const msgs = chk1.data.items.map((i: any) => `${i.area}: ${i.message}`).join('\n');
    expect(msgs).toContain('Voice API Application');
    expect(msgs).toContain('Credential Connection');
    expect(msgs).toContain('assign it to the Voice API Application instead');
    expect(msgs).toContain('will not receive SMS');

    // Dry-run apply returns changes without patching
    const plan = await t.api.post('/api/telephony/telnyx/apply', { confirm: false });
    expect(plan.status).toBe(200);
    expect(plan.data.applied).toBe(false);
    expect(plan.data.changes.length).toBeGreaterThanOrEqual(4);
    expect(requests.some((r) => r.method === 'PATCH')).toBe(false);

    // Confirmed apply patches application and connection
    const applied = await t.api.post('/api/telephony/telnyx/apply', { confirm: true });
    expect(applied.status).toBe(200);
    expect(applied.data.applied).toBe(true);
    expect(requests.some((r) => r.method === 'PATCH' && r.path.includes('/call_control_applications/'))).toBe(true);
    expect(requests.some((r) => r.method === 'PATCH' && r.path.includes('/credential_connections/'))).toBe(true);

    // Simulate number fixed in portal -> check passes
    mockState.numConn = APP_ID;
    mockState.numMp = MP_ID;
    const chk2 = await t.api.post('/api/telephony/telnyx/check');
    expect(chk2.status).toBe(200);
    expect(chk2.data.ok).toBe(true);

    // Test call rings first forward number
    requests.length = 0;
    const tc = await t.api.post('/api/telephony/test-call');
    expect(tc.status).toBe(200);
    expect(tc.data).toMatchObject({ ok: true, call_control_id: 'v3:test_ccid_123' });
    const callReq = requests.find((r) => r.method === 'POST' && r.path === '/calls');
    expect(callReq?.body).toMatchObject({ connection_id: APP_ID, to: FORWARD_NUM, from: TELNYX_NUM });
  });
});
