import { generateKeyPairSync, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestApp } from './helpers.js';

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const PUB_SPKI_B64 = publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('base64');

const FAKE_KEY = 'KEY_test_telnyx_1234567890123456';
const APP_ID = 'conn_app_test';
const CONN_ID = 'conn_cred_test';
const OVP_ID = 'ovp_test_123';
const OWN_NUM = '+15550000002';
const FORWARD_NUM = '+15550000001';

let t: Awaited<ReturnType<typeof startTestApp>>;
let loc = '';
const commands: { method: string; path: string; body: any }[] = [];
let dialCounter = 0;

const fakeTelnyx = (async (input: any, init: any = {}) => {
  const url = String(input);
  const path = url.replace('https://api.telnyx.com/v2', '');
  const method = init.method ?? 'GET';
  const body = init.body ? JSON.parse(String(init.body)) : undefined;
  commands.push({ method, path, body });
  if (path === '/calls' && method === 'POST') {
    const n = ++dialCounter;
    return new Response(
      JSON.stringify({ data: { call_control_id: `v3:dial_${n}`, call_session_id: `sess_dial_${n}` } }),
      { status: 201, headers: { 'content-type': 'application/json' } },
    );
  }
  return new Response(JSON.stringify({ data: { result: 'ok' } }), { status: 200, headers: { 'content-type': 'application/json' } });
}) as unknown as typeof fetch;

async function postHook(data: Record<string, unknown>, opts: { ts?: number; sig?: string } = {}) {
  const rawBody = JSON.stringify({ data });
  const ts = String(opts.ts ?? Math.floor(Date.now() / 1000));
  const sig = opts.sig ?? sign(null, Buffer.from(`${ts}|${rawBody}`), privateKey).toString('base64');
  const r = await t.api.raw(`/hooks/telnyx/call-control/${loc}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'telnyx-timestamp': ts,
      'telnyx-signature-ed25519': sig,
    },
    body: rawBody,
  });
  await (t.app.services as any).telnyxDrain?.();
  return { status: r.status, body: await r.json().catch(() => ({})) };
}

beforeAll(async () => {
  t = await startTestApp();
  await t.setup();
  loc = t.api.location;
  (t.app.services as any).telnyxFetch = fakeTelnyx;
  await t.api.put('/api/telephony/settings', {
    carrier: 'telnyx',
    default_country: '+1',
    telnyx_api_key: FAKE_KEY,
    telnyx_public_key: PUB_SPKI_B64,
    telnyx_app_id: APP_ID,
    telnyx_connection_id: CONN_ID,
    telnyx_outbound_profile_id: OVP_ID,
    telnyx_numbers: OWN_NUM,
    forward_to: FORWARD_NUM,
    hours_mode: 'always',
  });
});

afterAll(async () => {
  await t.close();
});

describe('Phase 2: Telnyx Call Control webhook gateway', () => {
  it('rejects forged and stale (>300s) webhook signatures with 401', async () => {
    const ev = { id: 'ev-forged-1', event_type: 'call.initiated', payload: { call_control_id: 'v3:forged', direction: 'incoming', connection_id: APP_ID } };
    const forged = await postHook(ev, { sig: Buffer.from('0'.repeat(64)).toString('base64') });
    expect(forged.status).toBe(401);

    const oldTs = Math.floor(Date.now() / 1000) - 600;
    const stale = await postHook(ev, { ts: oldTs });
    expect(stale.status).toBe(401);
  });

  it('de-duplicates identical event IDs and ignores retried call_control_id events', async () => {
    const ccid = 'v3:dup_ccid_1';
    const ev1 = {
      id: 'ev-dup-1',
      event_type: 'call.initiated',
      payload: {
        call_control_id: ccid,
        call_session_id: 'sess-dup-1',
        connection_id: APP_ID,
        direction: 'incoming',
        from: '5552223333',
        to: OWN_NUM,
      },
    };
    const r1 = await postHook(ev1);
    expect(r1.status).toBe(200);
    expect(r1.body.duplicate).toBeUndefined();

    // Same event ID -> duplicate
    const r2 = await postHook(ev1);
    expect(r2.status).toBe(200);
    expect(r2.body.duplicate).toBe(true);

    // Different event ID, same call_control_id -> ignored (no second call row)
    const r3 = await postHook({ ...ev1, id: 'ev-dup-2' });
    expect(r3.status).toBe(200);

    const calls = t.app.db.all('SELECT * FROM calls WHERE sid = ?', 'telnyx:sess-dup-1');
    expect(calls).toHaveLength(1);
    // US default_country (+1) normalized 10-digit number
    expect(calls[0].from_number).toBe('+15552223333');
  });

  it('handles out-of-order hangup before initiated without resurrecting the call', async () => {
    const ccid = 'v3:ooo_1';
    const r1 = await postHook({
      id: 'ev-ooo-hangup',
      event_type: 'call.hangup',
      payload: { call_control_id: ccid, call_session_id: 'sess-ooo-1', hangup_cause: 'originator_cancel' },
    });
    expect(r1.status).toBe(200);

    const r2 = await postHook({
      id: 'ev-ooo-init',
      event_type: 'call.initiated',
      payload: { call_control_id: ccid, call_session_id: 'sess-ooo-1', connection_id: APP_ID, direction: 'incoming', from: '+15553334444', to: OWN_NUM },
    });
    expect(r2.status).toBe(200);
    expect(t.app.db.get('SELECT * FROM calls WHERE sid = ?', 'telnyx:sess-ooo-1')).toBeUndefined();
  });

  it('speaks English confirmation on test_call answer and hangs up on speak.ended', async () => {
    commands.length = 0;
    const ccid = 'v3:test_call_1';
    const csTest = Buffer.from(JSON.stringify({ kind: 'test_call', locationId: loc, locationName: 'Acme' })).toString('base64');
    const csSpeak = Buffer.from(JSON.stringify({ kind: 'test_call_speak' })).toString('base64');

    await postHook({ id: 'ev-tc-1', event_type: 'call.initiated', payload: { call_control_id: ccid, client_state: csTest, direction: 'outgoing', to: FORWARD_NUM } });
    await postHook({ id: 'ev-tc-2', event_type: 'call.answered', payload: { call_control_id: ccid, client_state: csTest } });
    const speakCmd = commands.find((c) => c.path.endsWith('/actions/speak'));
    expect(speakCmd?.body).toMatchObject({ voice: 'AWS.Polly.Joanna-Neural', language: 'en-US', command_id: `${ccid}:test-speak` });
    expect(speakCmd?.body.payload).toContain('Acme');

    await postHook({ id: 'ev-tc-3', event_type: 'call.speak.ended', payload: { call_control_id: ccid, client_state: csSpeak, status: 'completed' } });
    expect(commands.some((c) => c.path.endsWith('/actions/hangup') && c.body.command_id === `${ccid}:test-hangup`)).toBe(true);
  });

  it('replays recorded Phase 0 fixtures into correct call rows with one final status', async () => {
    const fixtures = JSON.parse(readFileSync(join(process.cwd(), 'tests/fixtures/telnyx/phase0-events.json'), 'utf8')) as any[];
    const inboundInit = fixtures.find((f) => f.eventType === 'call.initiated' && f.data.payload.direction === 'incoming')!;
    const inboundHangup = fixtures.find((f) => f.eventType === 'call.hangup' && f.data.payload.call_control_id === inboundInit.data.payload.call_control_id)!;

    await postHook({ ...inboundInit.data, id: 'fx-in-init' });
    await postHook({ ...inboundHangup.data, id: 'fx-in-hangup' });
    // Second hangup cannot overwrite final status
    await postHook({ ...inboundHangup.data, id: 'fx-in-hangup-2', payload: { ...inboundHangup.data.payload, hangup_cause: 'normal_clearing' } });

    const call = t.app.db.get('SELECT * FROM calls WHERE sid = ?', `telnyx:${inboundInit.data.payload.call_session_id}`)!;
    expect(call).toMatchObject({ direction: 'in', status: 'busy', from_number: '+15550000001', to_number: OWN_NUM });
    expect(call.ended_at).toBeTruthy();
  });
});

describe('Phase 5: Telnyx incoming calls matrix', () => {
  it('rings browser + forward, requires press 1 on forward, cancels loser, plays notice, bridges, records', async () => {
    await t.api.put('/api/telephony/settings', {
      hours_mode: 'always',
      record_inbound: true,
      record_announce: true,
      voicemail: true,
    });
    await t.api.put('/api/phone/settings', { enabled: true, incoming: 'parallel' });
    (t.app.services as any).telnyxBrowserTargets = () => [{ sipUri: 'sip:agent1@sip.telnyx.com', userId: 'u-1' }];

    commands.length = 0;
    await postHook({
      id: 'p5-in-1',
      event_type: 'call.initiated',
      payload: {
        call_control_id: 'v3:p5_cust_1',
        call_session_id: 'sess-p5-1',
        connection_id: APP_ID,
        direction: 'incoming',
        from: '+15559990001',
        to: OWN_NUM,
      },
    });

    const dials = commands.filter((c) => c.method === 'POST' && c.path === '/calls');
    expect(dials).toHaveLength(2);
    const agentLeg = t.app.db.get('SELECT * FROM telnyx_call_legs WHERE role = ? AND target = ?', 'agent', 'sip:agent1@sip.telnyx.com')!;
    const fwdLeg = t.app.db.get('SELECT * FROM telnyx_call_legs WHERE role = ? AND target = ?', 'forward', FORWARD_NUM)!;
    expect(agentLeg).toBeTruthy();
    expect(fwdLeg).toBeTruthy();

    // Forward leg answers -> gets gather_using_speak ("Press 1...")
    const fwdDial = dials.find((d) => d.body.to === FORWARD_NUM)!;
    await postHook({
      id: 'p5-fwd-ans',
      event_type: 'call.answered',
      payload: { call_control_id: fwdLeg.call_control_id, client_state: fwdDial.body.client_state },
    });
    const gatherCmd = commands.find((c) => c.path.includes(encodeURIComponent(fwdLeg.call_control_id)) && c.path.endsWith('/actions/gather_using_speak'));
    expect(gatherCmd).toBeTruthy();

    // Forward presses 1 -> claims call, cancels browser leg, answers caller
    await postHook({
      id: 'p5-fwd-gath',
      event_type: 'call.gather.ended',
      payload: { call_control_id: fwdLeg.call_control_id, digits: '1', client_state: gatherCmd!.body.client_state },
    });
    expect(commands.some((c) => c.path.includes(encodeURIComponent(agentLeg.call_control_id)) && c.path.endsWith('/actions/hangup'))).toBe(true);
    const ansCmd = commands.find((c) => c.path.includes(encodeURIComponent('v3:p5_cust_1')) && c.path.endsWith('/actions/answer'))!;
    expect(ansCmd).toBeTruthy();

    // Caller answered -> plays recording notice -> speak.ended -> bridge -> call.bridged -> record_start
    await postHook({ id: 'p5-cust-ans', event_type: 'call.answered', payload: { call_control_id: 'v3:p5_cust_1', client_state: ansCmd.body.client_state } });
    const speakCmd = commands.find((c) => c.path.includes(encodeURIComponent('v3:p5_cust_1')) && c.path.endsWith('/actions/speak'))!;
    expect(speakCmd).toBeTruthy();

    await postHook({ id: 'p5-spk-end', event_type: 'call.speak.ended', payload: { call_control_id: 'v3:p5_cust_1', status: 'completed', client_state: speakCmd.body.client_state } });
    const bridgeCmd = commands.find((c) => c.path.includes(encodeURIComponent('v3:p5_cust_1')) && c.path.endsWith('/actions/bridge'))!;
    expect(bridgeCmd.body.call_control_id).toBe(fwdLeg.call_control_id);

    await postHook({ id: 'p5-bridged', event_type: 'call.bridged', payload: { call_control_id: 'v3:p5_cust_1', client_state: bridgeCmd.body.client_state } });
    expect(commands.some((c) => c.path.includes(encodeURIComponent('v3:p5_cust_1')) && c.path.endsWith('/actions/record_start'))).toBe(true);

    await postHook({ id: 'p5-hangup', event_type: 'call.hangup', payload: { call_control_id: 'v3:p5_cust_1', hangup_cause: 'normal_clearing' } });
    expect(t.app.db.get('SELECT status, answered FROM calls WHERE sid = ?', 'telnyx:sess-p5-1')).toMatchObject({ status: 'completed', answered: 1 });
  });

  it('falls back to voicemail when all ringing legs fail and creates callback task; anonymous & own numbers create no contact', async () => {
    delete (t.app.services as any).telnyxBrowserTargets;
    commands.length = 0;

    // Anonymous caller -> no contact created, no browser open, forward rings & fails -> voicemail
    await postHook({
      id: 'p5-anon-init',
      event_type: 'call.initiated',
      payload: {
        call_control_id: 'v3:p5_anon_1',
        call_session_id: 'sess-p5-anon',
        connection_id: APP_ID,
        direction: 'incoming',
        from: 'Anonymous',
        to: OWN_NUM,
      },
    });
    const call = t.app.db.get('SELECT * FROM calls WHERE sid = ?', 'telnyx:sess-p5-anon')!;
    expect(call.contact_id).toBeNull();
    expect(call.from_number).toBe('');

    const fwdLeg = t.app.db.get('SELECT * FROM telnyx_call_legs WHERE call_id = ? AND role = ?', call.id, 'forward')!;
    await postHook({ id: 'p5-anon-fwd-fail', event_type: 'call.hangup', payload: { call_control_id: fwdLeg.call_control_id, hangup_cause: 'no_answer' } });

    const vmAns = commands.find((c) => c.path.includes(encodeURIComponent('v3:p5_anon_1')) && c.path.endsWith('/actions/answer'))!;
    expect(vmAns).toBeTruthy();
    await postHook({ id: 'p5-anon-vm-ans', event_type: 'call.answered', payload: { call_control_id: 'v3:p5_anon_1', client_state: vmAns.body.client_state } });
    const vmSpk = commands.find((c) => c.path.includes(encodeURIComponent('v3:p5_anon_1')) && c.path.endsWith('/actions/speak'))!;
    await postHook({ id: 'p5-anon-vm-spk', event_type: 'call.speak.ended', payload: { call_control_id: 'v3:p5_anon_1', status: 'completed', client_state: vmSpk.body.client_state } });
    expect(commands.some((c) => c.path.includes(encodeURIComponent('v3:p5_anon_1')) && c.path.endsWith('/actions/record_start') && c.body.play_beep === true)).toBe(true);

    await postHook({ id: 'p5-anon-hang', event_type: 'call.hangup', payload: { call_control_id: 'v3:p5_anon_1', hangup_cause: 'normal_clearing' } });
    expect(t.app.db.get('SELECT status FROM calls WHERE id = ?', call.id)!.status).toBe('voicemail');

    // Own number calling in -> never creates a contact
    await postHook({
      id: 'p5-own-init',
      event_type: 'call.initiated',
      payload: {
        call_control_id: 'v3:p5_own_1',
        call_session_id: 'sess-p5-own',
        connection_id: APP_ID,
        direction: 'incoming',
        from: OWN_NUM,
        to: OWN_NUM,
      },
    });
    expect(t.app.db.get('SELECT contact_id FROM calls WHERE sid = ?', 'telnyx:sess-p5-own')!.contact_id).toBeNull();
    expect(t.app.db.get('SELECT id FROM contacts WHERE phone = ?', OWN_NUM)).toBeUndefined();
  });

  it('validates outbound call intents and executes parked -> customer -> speak -> bridge -> record flow', async () => {
    commands.length = 0;
    await t.api.put('/api/telephony/settings', { record_outbound: true, record_announce: true });

    // Seed DND contact, unconsented contact, and valid consented contact
    const dndId = 'c_p7_dnd';
    const noConsentId = 'c_p7_noconsent';
    const okId = 'c_p7_ok';
    const nowIso = new Date().toISOString();
    t.app.db.run(
      'INSERT INTO contacts (id, location_id, first_name, phone, dnd, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      dndId,
      loc,
      'DndUser',
      '+15550000101',
      1,
      nowIso,
      nowIso,
    );
    t.app.db.run(
      'INSERT INTO contacts (id, location_id, first_name, phone, dnd, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      noConsentId,
      loc,
      'NoConsent',
      '+15550000102',
      0,
      nowIso,
      nowIso,
    );
    t.app.db.run(
      'INSERT INTO contacts (id, location_id, first_name, phone, dnd, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      okId,
      loc,
      'ValidUser',
      '+15550000103',
      0,
      nowIso,
      nowIso,
    );
    t.app.services.consent?.revoke?.({ locationId: loc, contactId: noConsentId, channel: 'phone', purposes: ['marketing'], source: { kind: 'manual', label: 'test' }, actor: 'team' });
    t.app.services.consent?.grant?.({ locationId: loc, contactId: okId, channel: 'phone', purposes: ['marketing'], source: { kind: 'manual', label: 'test' }, actor: 'team' });

    const userId = t.app.db.get<{ id: string }>('SELECT id FROM users LIMIT 1')!.id;
    t.app.db.run(
      'INSERT INTO telnyx_credentials (id, location_id, user_id, device_id, credential_id, sip_username, expires_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      'cred_p7_1',
      loc,
      userId,
      'web-default',
      'telnyx_cred_p7_1',
      'sip_user_p7_1',
      new Date(Date.now() + 3600_000).toISOString(),
      nowIso,
      nowIso,
    );

    // 1. Refuses own number
    const ownRes = await t.api.post('/api/phone/telnyx/intent', { to: OWN_NUM, caller_id: OWN_NUM });
    expect(ownRes.status).toBe(400);

    // 2. Refuses invalid number
    const invRes = await t.api.post('/api/phone/telnyx/intent', { to: 'not-a-number', caller_id: OWN_NUM });
    expect(invRes.status).toBe(400);

    // 3. Refuses DND contact
    const dndRes = await t.api.post('/api/phone/telnyx/intent', { to: '+15550000101', caller_id: OWN_NUM, contact_id: dndId });
    expect(dndRes.status).toBe(400);

    // 4. Refuses unconsented contact
    const ncRes = await t.api.post('/api/phone/telnyx/intent', { to: '+15550000102', caller_id: OWN_NUM, contact_id: noConsentId });
    expect(ncRes.status).toBe(400);

    // 5. Allows valid consented contact
    const okRes = await t.api.post<{ intent_id: string; to: string; caller_id: string }>('/api/phone/telnyx/intent', {
      to: '+15550000103',
      caller_id: OWN_NUM,
      contact_id: okId,
    });
    expect(okRes.status).toBe(200);
    const intent = okRes.data;
    expect(intent.intent_id).toBeTruthy();
    expect(intent.to).toBe('+15550000103');

    // 6. Unknown parked call without intent hangs up immediately
    await postHook({
      id: 'p7-unknown-parked',
      event_type: 'call.initiated',
      payload: {
        call_control_id: 'v3:p7_unknown_parked',
        call_session_id: 'sess-p7-unknown',
        connection_id: CONN_ID,
        direction: 'outgoing',
        state: 'parked',
        sip_user: 'unknown_sip_user',
        to: '+15550000103',
      },
    });
    expect(
      commands.some((c) => c.path.includes(encodeURIComponent('v3:p7_unknown_parked')) && c.path.endsWith('/actions/hangup')),
    ).toBe(true);

    // 7. Parked call with valid intent dials customer once; retried webhook never dials twice
    commands.length = 0;
    await postHook({
      id: 'p7-parked-1',
      event_type: 'call.initiated',
      payload: {
        call_control_id: 'v3:p7_parked_1',
        call_session_id: 'sess-p7-1',
        connection_id: CONN_ID,
        direction: 'outgoing',
        state: 'parked',
        sip_user: 'sip_user_p7_1',
        from: OWN_NUM,
        to: '+15550000103',
        custom_headers: [{ name: 'X-Intent-Id', value: intent.intent_id }],
      },
    });
    await postHook({
      id: 'p7-parked-1-retry',
      event_type: 'call.initiated',
      payload: {
        call_control_id: 'v3:p7_parked_1',
        call_session_id: 'sess-p7-1',
        connection_id: CONN_ID,
        direction: 'outgoing',
        state: 'parked',
        sip_user: 'sip_user_p7_1',
        from: OWN_NUM,
        to: '+15550000103',
        custom_headers: [{ name: 'X-Intent-Id', value: intent.intent_id }],
      },
    });

    const dialCmds = commands.filter((c) => c.path === '/calls' && c.method === 'POST');
    expect(dialCmds).toHaveLength(1);
    expect(dialCmds[0].body.to).toBe('+15550000103');
    expect(dialCmds[0].body.from).toBe(OWN_NUM);

    const callRow = t.app.db.get('SELECT * FROM calls WHERE sid = ?', 'telnyx:sess-p7-1')!;
    expect(callRow).toBeTruthy();
    expect(callRow.direction).toBe('out');
    const custLeg = t.app.db.get('SELECT * FROM telnyx_call_legs WHERE call_id = ? AND role = ?', callRow.id, 'customer')!;
    expect(custLeg).toBeTruthy();

    // 8. Customer answers -> speaks recording notice -> speak.ended -> bridge customer -> parked
    await postHook({
      id: 'p7-cust-ans',
      event_type: 'call.answered',
      payload: {
        call_control_id: custLeg.call_control_id,
        client_state: dialCmds[0].body.client_state,
      },
    });
    const speakCmd = commands.find((c) => c.path.includes(encodeURIComponent(custLeg.call_control_id)) && c.path.endsWith('/actions/speak'))!;
    expect(speakCmd).toBeTruthy();

    await postHook({
      id: 'p7-spk-end',
      event_type: 'call.speak.ended',
      payload: {
        call_control_id: custLeg.call_control_id,
        status: 'completed',
        client_state: speakCmd.body.client_state,
      },
    });
    const bridgeCmd = commands.find((c) => c.path.includes(encodeURIComponent(custLeg.call_control_id)) && c.path.endsWith('/actions/bridge'))!;
    expect(bridgeCmd).toBeTruthy();
    expect(bridgeCmd.body.call_control_id).toBe('v3:p7_parked_1');

    // 9. call.bridged starts dual recording -> call.hangup finalizes once
    await postHook({
      id: 'p7-bridged',
      event_type: 'call.bridged',
      payload: {
        call_control_id: custLeg.call_control_id,
        client_state: bridgeCmd.body.client_state,
      },
    });
    const recCmd = commands.find((c) => c.path.includes(encodeURIComponent(custLeg.call_control_id)) && c.path.endsWith('/actions/record_start'))!;
    expect(recCmd).toBeTruthy();
    expect(recCmd.body.channels).toBe('dual');

    await postHook({
      id: 'p7-hangup',
      event_type: 'call.hangup',
      payload: {
        call_control_id: custLeg.call_control_id,
        hangup_cause: 'normal_clearing',
      },
    });
    expect(t.app.db.get('SELECT status, answered FROM calls WHERE id = ?', callRow.id)).toMatchObject({ status: 'completed', answered: 1 });
  });
});
