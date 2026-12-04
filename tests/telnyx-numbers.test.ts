import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isOwnNumber } from '../server/modules/telephony.js';
import { startTestApp } from './helpers.js';

const FAKE_KEY = 'KEY_test_telnyx_1234567890123456';
const FAKE_PUB = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';
const APP_ID = 'app_test_1';
const CONN_ID = 'conn_test_1';
const OVP_ID = 'ovp_test_1';
const MP_ID = '4001a23a-6822-457d-b28c-388d377604a3';

let t: Awaited<ReturnType<typeof startTestApp>>;
let loc = '';
const patches: { path: string; body: any }[] = [];
const state = { n1Conn: 'other_conn', n1Mp: '', n2Conn: APP_ID, n2Mp: MP_ID };

const fakeTelnyx = (async (input: any, init: any = {}) => {
  const path = String(input).replace('https://api.telnyx.com/v2', '');
  const method = init.method ?? 'GET';
  const body = init.body ? JSON.parse(String(init.body)) : undefined;
  const json = (d: unknown, status = 200) => new Response(JSON.stringify(d), { status, headers: { 'content-type': 'application/json' } });

  if (path.startsWith('/phone_numbers?')) {
    return json({
      data: [
        { id: 'num_1', phone_number: '+15550000011', connection_id: state.n1Conn, status: 'active' },
        { id: 'num_2', phone_number: '+15550000012', connection_id: state.n2Conn, status: 'active' },
      ],
    });
  }
  if (path === '/phone_numbers/num_1' && method === 'GET') return json({ data: { id: 'num_1', phone_number: '+15550000011', connection_id: state.n1Conn } });
  if (path === '/phone_numbers/num_1/messaging' && method === 'GET') return json({ data: { phone_number: '+15550000011', messaging_profile_id: state.n1Mp } });
  if (path === '/phone_numbers/num_2/messaging' && method === 'GET') return json({ data: { phone_number: '+15550000012', messaging_profile_id: state.n2Mp } });
  if (method === 'PATCH') {
    patches.push({ path, body });
    if (path === '/phone_numbers/num_1') state.n1Conn = body.connection_id;
    if (path === '/phone_numbers/num_1/messaging') state.n1Mp = body.messaging_profile_id;
    return json({ data: { id: 'num_1' } });
  }
  return json({ data: {} });
}) as unknown as typeof fetch;

beforeAll(async () => {
  t = await startTestApp();
  await t.setup();
  loc = t.api.location;
  (t.app.services as any).telnyxFetch = fakeTelnyx;
  await t.api.put('/api/telephony/settings', {
    carrier: 'telnyx',
    telnyx_api_key: FAKE_KEY,
    telnyx_public_key: FAKE_PUB,
    telnyx_app_id: APP_ID,
    telnyx_connection_id: CONN_ID,
    telnyx_outbound_profile_id: OVP_ID,
    messaging_profile_id: MP_ID,
    telnyx_numbers: '+15550000012',
    forward_to: '+15550000001',
  });
});

afterAll(async () => {
  await t.close();
});

describe('Phase 4: Telnyx numbers & Release 1 routes', () => {
  it('lists account numbers with separate voice/sms status, connects with confirmation, imports as own number, and limits Release 1 routes', async () => {
    const reg1 = await t.api.get('/api/telephony/registry');
    expect(reg1.status).toBe(200);
    expect(reg1.data.carrier).toBe('telnyx');
    expect(reg1.data.route_kinds.map((k: any) => k.key)).toEqual(['default', 'voicemail', 'forward', 'user']);

    const list = await t.api.get('/api/telephony/telnyx/numbers');
    expect(list.status).toBe(200);
    expect(list.data).toHaveLength(2);
    expect(list.data[0]).toMatchObject({ phone_number: '+15550000011', voice_connected: false, sms_connected: false, imported: false });
    expect(list.data[1]).toMatchObject({ phone_number: '+15550000012', voice_connected: true, sms_connected: true, imported: true });

    // Dry-run connect
    const dry = await t.api.post('/api/telephony/telnyx/numbers/num_1/connect', { confirm: false });
    expect(dry.data.applied).toBe(false);
    expect(dry.data.changes).toEqual([`Voice connection → ${APP_ID}`, `Messaging profile → ${MP_ID}`]);
    expect(patches).toHaveLength(0);

    // Confirmed connect
    const conn = await t.api.post('/api/telephony/telnyx/numbers/num_1/connect', { confirm: true });
    expect(conn.data.applied).toBe(true);
    expect(patches).toHaveLength(2);

    // Import into phone_numbers & configured telnyx_numbers -> isOwnNumber true
    const imp = await t.api.post('/api/telephony/telnyx/numbers/import', {
      numbers: [{ id: 'num_1', phone_number: '+15550000011', label: 'Sales US', kind: 'main', route_kind: 'voicemail' }],
    });
    expect(imp.status).toBe(200);
    expect(imp.data.imported).toEqual(['+15550000011']);
    expect(isOwnNumber(t.app, loc, '+15550000011')).toBe(true);
  });
});
