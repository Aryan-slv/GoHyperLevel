/** How Telnyx calls end: decline, hang-up, answering, lost events and failed commands. */
import { generateKeyPairSync, sign } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { mapTelnyxHangupStatus } from '../server/services/telnyx-voice.js';
import { startTestApp } from './helpers.js';

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const PUB = publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('base64');
const APP_ID = 'conn_app_test';
const OWN = '+15550000002';
const FORWARD = '+15550000001';
const SIP = 'gencredTestUser';

let t: Awaited<ReturnType<typeof startTestApp>>;
let loc = '';
let userId = '';
let n = 0;
const commands: { method: string; path: string; body: any }[] = [];
/** Per test: answer a command differently (return undefined for the normal answer). */
let override: (method: string, path: string) => Response | undefined = () => undefined;

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const fakeTelnyx = (async (input: any, init: any = {}) => {
  const path = String(input).replace('https://api.telnyx.com/v2', '');
  const method = init.method ?? 'GET';
  commands.push({ method, path, body: init.body ? JSON.parse(String(init.body)) : undefined });
  const special = override(method, path);
  if (special) return special;
  if (path === '/calls' && method === 'POST') {
    n++;
    return json(201, { data: { call_control_id: `v3:leg_${n}`, call_session_id: `sess_leg_${n}` } });
  }
  return json(200, { data: { result: 'ok' } });
}) as unknown as typeof fetch;

const drain = () => (t.app.services as any).telnyxDrain();
async function event(type: string, payload: Record<string, unknown>) {
  const raw = JSON.stringify({ data: { id: `ev-${++n}`, event_type: type, payload } });
  const ts = String(Math.floor(Date.now() / 1000));
  const r = await t.api.raw(`/hooks/telnyx/call-control/${loc}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'telnyx-timestamp': ts, 'telnyx-signature-ed25519': sign(null, Buffer.from(`${ts}|${raw}`), privateKey).toString('base64') },
    body: raw,
  });
  await drain();
  expect(r.status).toBe(200);
}

/** A caller rings in; the browser and the forward number ring. */
async function ringIn() {
  const ccid = `v3:caller_${++n}`;
  commands.length = 0;
  await event('call.initiated', { call_control_id: ccid, call_session_id: `sess_${ccid}`, connection_id: APP_ID, direction: 'incoming', from: '+15552220000', to: OWN });
  const call = t.app.db.get('SELECT * FROM calls WHERE sid = ?', `telnyx:sess_${ccid}`)!;
  const leg = (role: string) => t.app.db.get('SELECT * FROM telnyx_call_legs WHERE call_id = ? AND role = ?', call.id, role)!;
  const dials = commands.filter((c) => c.path === '/calls');
  const state = (role: string) => dials.find((d) => (role === 'forward' ? d.body.to === FORWARD : d.body.to.startsWith('sip:')))!.body.client_state;
  return { ccid, call, leg, state };
}
const row = (id: string) => t.app.db.get('SELECT * FROM calls WHERE id = ?', id)!;
const sent = (ccid: string) => commands.filter((c) => c.path.startsWith(`/calls/${encodeURIComponent(ccid)}/actions/`)).map((c) => c.path.split('/').pop());

beforeAll(async () => {
  t = await startTestApp();
  await t.setup();
  loc = t.api.location;
  (t.app.services as any).telnyxFetch = fakeTelnyx;
  await t.api.put('/api/telephony/settings', {
    carrier: 'telnyx',
    default_country: '+1',
    telnyx_api_key: 'KEY_test_telnyx_1234567890123456',
    telnyx_public_key: PUB,
    telnyx_app_id: APP_ID,
    telnyx_connection_id: 'conn_cred_test',
    telnyx_outbound_profile_id: 'ovp_test_123',
    telnyx_numbers: OWN,
    forward_to: FORWARD,
    hours_mode: 'always',
  });
  userId = t.app.db.get('SELECT id FROM users LIMIT 1')!.id;
  const at = new Date().toISOString();
  t.app.db.run('INSERT OR REPLACE INTO phone_settings (location_id, data, updated_at) VALUES (?, ?, ?)', loc, JSON.stringify({ enabled: true, incoming: 'parallel' }), at);
  t.app.db.run(
    'INSERT INTO telnyx_credentials (id, location_id, user_id, device_id, credential_id, sip_username, expires_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    'cred1', loc, userId, 'web-default', 'tc1', SIP, new Date(Date.now() + 3600_000).toISOString(), at, at,
  );
  (t.app.services as any).telnyxBrowserTargets = () => [{ sipUri: `sip:${SIP}@sip.telnyx.com`, userId }];
});
afterAll(async () => {
  await t.close();
});
beforeEach(() => {
  override = () => undefined;
});

describe('ending Telnyx calls', () => {
  it('answering in the browser never hangs up or rejects the caller', async () => {
    const c = await ringIn();
    commands.length = 0;
    await event('call.answered', { call_control_id: c.leg('agent').call_control_id, client_state: c.state('agent') });
    expect(sent(c.ccid)).toEqual(['answer']);
    expect(sent(c.leg('forward').call_control_id)).toEqual(['hangup']);
    expect(row(c.call.id)).toMatchObject({ answered: 1, ended_at: null });
  });

  it('Decline turns the caller away with "busy" and stops every phone', async () => {
    const c = await ringIn();
    const agent = c.leg('agent').call_control_id;
    commands.length = 0;
    const r = await t.api.post('/api/phone/telnyx/decline', { call_id: c.call.id });
    expect(r.data).toMatchObject({ result: 'declined' });
    expect(sent(c.ccid)).toEqual(['reject']);
    expect(sent(agent)).toEqual(['hangup']);
    expect(sent(c.leg('forward').call_control_id)).toEqual(['hangup']);
    expect(row(c.call.id)).toMatchObject({ status: 'busy', reason: 'declined' });
    // The events that follow change nothing and start no voicemail.
    commands.length = 0;
    await event('call.hangup', { call_control_id: agent, hangup_cause: 'normal_clearing' });
    await event('call.hangup', { call_control_id: c.ccid, hangup_cause: 'user_busy' });
    expect(commands).toEqual([]);
  });

  it('hanging up from the CRM before the call is answered rejects the caller instead of hanging up', async () => {
    const c = await ringIn();
    commands.length = 0;
    expect((await t.api.post('/api/phone/telnyx/hangup', { call_id: c.call.id })).status).toBe(200);
    expect(sent(c.ccid)).toEqual(['reject']);
  });

  it('takes an unanswered caller to voicemail before Telnyx drops them', async () => {
    const c = await ringIn();
    commands.length = 0;
    await (t.app.services as any).telnyxRingLimitNow(loc, c.call.id);
    expect(sent(c.ccid)).toEqual(['answer']);
    expect(sent(c.leg('agent').call_control_id)).toEqual(['hangup']);
    expect(sent(c.leg('forward').call_control_id)).toEqual(['hangup']);
    expect(row(c.call.id)).toMatchObject({ route_kind: 'voicemail', ended_at: null });
    // A second timer, or one after the call was answered, does nothing.
    commands.length = 0;
    await (t.app.services as any).telnyxRingLimitNow(loc, c.call.id);
    expect(commands).toEqual([]);
  });

  it('a forward mobile that does not press 1 sends the caller on to voicemail', async () => {
    const c = await ringIn();
    const forward = c.leg('forward').call_control_id;
    await event('call.hangup', { call_control_id: c.leg('agent').call_control_id, hangup_cause: 'normal_clearing' });
    await event('call.answered', { call_control_id: forward, client_state: c.state('forward') });
    const gather = commands.find((x) => x.path.endsWith('/actions/gather_using_speak'))!;
    await event('call.gather.ended', { call_control_id: forward, client_state: gather.body.client_state, digits: '' });
    commands.length = 0;
    await event('call.hangup', { call_control_id: forward, hangup_cause: 'normal_clearing' });
    expect(sent(c.ccid)).toEqual(['answer']);
    expect(row(c.call.id).route_kind).toBe('voicemail');
  });

  it('a hang-up Telnyx does not confirm keeps the call open and is tried again', async () => {
    const c = await ringIn();
    override = (_m, path) => (path.endsWith('/actions/reject') ? json(500, { errors: [{ detail: 'boom' }] }) : undefined);
    commands.length = 0;
    expect((await t.api.post('/api/phone/telnyx/hangup', { call_id: c.call.id })).status).toBe(502);
    expect(sent(c.ccid)).toEqual(['reject', 'reject', 'reject']);
    expect(row(c.call.id).ended_at).toBeNull();
    override = () => undefined;
    await (t.app.services as any).telnyxWatchdog();
    expect(row(c.call.id).ended_at).toBeTruthy();
  });

  it('"call has already ended" counts as ended', async () => {
    const c = await ringIn();
    override = (_m, path) => (path.includes('/actions/') ? json(422, { errors: [{ code: '90018', title: 'Call has already ended' }] }) : undefined);
    expect((await t.api.post('/api/phone/telnyx/hangup', { call_id: c.call.id })).status).toBe(200);
    expect(row(c.call.id).ended_at).toBeTruthy();
  });

  it('a hang-up event that fails to process is repeated, not lost', async () => {
    const c = await ringIn();
    t.app.db.raw.exec(`CREATE TEMP TRIGGER boom BEFORE UPDATE OF ended_at ON calls BEGIN SELECT RAISE(ABORT, 'boom'); END`);
    await event('call.hangup', { call_control_id: c.ccid, hangup_cause: 'originator_cancel' });
    t.app.db.raw.exec('DROP TRIGGER boom');
    expect(row(c.call.id).ended_at).toBeNull();
    t.app.db.run(`UPDATE telnyx_webhook_events SET received_at = ? WHERE processed_at IS NULL`, new Date(Date.now() - 60_000).toISOString());
    (t.app.services as any).telnyxRetryEvents();
    await drain();
    expect(row(c.call.id)).toMatchObject({ status: 'missed' });
    expect(row(c.call.id).ended_at).toBeTruthy();
  });

  it('the watchdog closes a call whose hang-up never arrived, without dialing', async () => {
    const c = await ringIn();
    t.app.db.run('UPDATE calls SET started_at = ? WHERE id = ?', new Date(Date.now() - 120_000).toISOString(), c.call.id);
    override = (method) => (method === 'GET' ? json(200, { data: { is_alive: false } }) : undefined);
    commands.length = 0;
    await (t.app.services as any).telnyxWatchdog();
    expect(row(c.call.id).ended_at).toBeTruthy();
    expect(commands.some((x) => x.path === '/calls' && x.method === 'POST')).toBe(false);
    const line = await t.api.get(`/api/phone/telnyx/timeline/${c.call.id}`);
    expect(line.data.timeline.some((l: any) => l.what === 'command watchdog')).toBe(true);
    expect(line.data.timeline.some((l: any) => l.what === 'call.initiated')).toBe(true);
  });

  it('a refused dial ends the waiting browser call at once and is never repeated', async () => {
    const intent = await t.api.post('/api/phone/telnyx/intent', { to: '+15552229999' });
    expect(intent.status).toBe(200);
    override = (method, path) => (method === 'POST' && path === '/calls' ? json(500, { errors: [{ detail: 'down' }] }) : undefined);
    commands.length = 0;
    await event('call.initiated', { call_control_id: 'v3:parked_x', call_session_id: 'sess_parked_x', direction: 'outgoing', state: 'parked', sip_user: SIP, to: '+15552229999' });
    expect(commands.filter((x) => x.path === '/calls')).toHaveLength(1);
    expect(sent('v3:parked_x')).toEqual(['hangup']);
    expect(t.app.db.get('SELECT * FROM calls WHERE sid = ?', 'telnyx:sess_parked_x')).toMatchObject({ status: 'failed', reason: 'dial_failed' });
    const state = await t.api.get(`/api/phone/telnyx/state?intent_id=${intent.data.intent_id}`);
    expect(state.data).toMatchObject({ ended: true, reason: 'dial_failed' });
  });

  it('tells the browser when Telnyx never reported an approved call', async () => {
    const intent = await t.api.post('/api/phone/telnyx/intent', { to: '+15552228888' });
    t.app.db.run('UPDATE telnyx_call_intents SET expires_at = ? WHERE id = ?', new Date(Date.now() - 1000).toISOString(), intent.data.intent_id);
    const state = await t.api.get(`/api/phone/telnyx/state?intent_id=${intent.data.intent_id}`);
    expect(state.data).toMatchObject({ ended: true, reason: 'no_server_event' });
  });

  it('an outgoing call that rings out is "no answer", not "canceled"', () => {
    expect(mapTelnyxHangupStatus('timeout', '487', false, 'out')).toBe('no-answer');
    expect(mapTelnyxHangupStatus('originator_cancel', '487', false, 'out')).toBe('canceled');
  });
});
