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

const fakeTelnyx = (async (input: any, init: any = {}) => {
  const url = String(input);
  const path = url.replace('https://api.telnyx.com/v2', '');
  const method = init.method ?? 'GET';
  const body = init.body ? JSON.parse(String(init.body)) : undefined;
  commands.push({ method, path, body });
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
