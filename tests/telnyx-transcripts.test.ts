import { generateKeyPairSync, sign } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestApp } from './helpers.js';

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const PUB_SPKI_B64 = publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('base64');

const FAKE_KEY = 'KEY_test_telnyx_1234567890123456';
const APP_ID = 'conn_app_stt_test';
const CONN_ID = 'conn_cred_stt_test';
const OVP_ID = 'ovp_stt_test';
const OWN_NUM = '+15550000020';

function makeStereoWav(seconds = 1, rate = 8000): Buffer {
  const samples = seconds * rate;
  const dataBytes = samples * 4; // 2 channels * 16-bit
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(2, 22); // stereo
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 4, 28);
  buf.writeUInt16LE(4, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < samples; i++) {
    buf.writeInt16LE(i % 2 === 0 ? 1200 : -1200, 44 + i * 4);
    buf.writeInt16LE(i % 2 === 0 ? 800 : -800, 44 + i * 4 + 2);
  }
  return buf;
}

const STEREO_WAV = makeStereoWav(1, 8000);
const FAKE_OPUS = Buffer.from('WEBM_OPUS_24K_STEREO_STT_TEST');

let t: Awaited<ReturnType<typeof startTestApp>>;
let loc = '';
const eventsOrder: string[] = [];
let sttTrack = 0;

const fakeTelnyx = (async (input: any, _init: any = {}) => {
  const url = String(input);
  if (url.includes('dl.telnyx.com/')) {
    return new Response(STEREO_WAV, { status: 200 });
  }
  if (url.endsWith('/v2/ai/audio/transcriptions')) {
    eventsOrder.push('stt');
    sttTrack++;
    const isFirst = sttTrack % 2 === 1;
    return new Response(
      JSON.stringify({
        text: isFirst ? 'Hello from caller' : 'Hi there from agent',
        segments: isFirst
          ? [{ start: 0.5, end: 2.1, text: 'Hello from caller' }]
          : [{ start: 2.5, end: 4.0, text: 'Hi there from agent' }],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  }
  return new Response(JSON.stringify({ data: { result: 'ok' } }), { status: 200, headers: { 'content-type': 'application/json' } });
}) as unknown as typeof fetch;

const fakeFfmpeg = async (args: string[]) => {
  if (args[0] === '-version') return { code: 0, stdout: 'ffmpeg version 9.0', stderr: '' };
  const out = args[args.length - 1];
  if (out.endsWith('.webm')) {
    eventsOrder.push('compress');
    writeFileSync(out, FAKE_OPUS);
  } else if (out.endsWith('.wav')) {
    eventsOrder.push('decode');
    writeFileSync(out, STEREO_WAV);
  }
  return { code: 0, stdout: '', stderr: '' };
};

async function postHook(data: Record<string, unknown>) {
  const rawBody = JSON.stringify({ data });
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = sign(null, Buffer.from(`${ts}|${rawBody}`), privateKey).toString('base64');
  const r = await t.api.raw(`/hooks/telnyx/call-control/${loc}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'telnyx-timestamp': ts, 'telnyx-signature-ed25519': sig },
    body: rawBody,
  });
  await (t.app.services as any).telnyxDrain?.();
  return r;
}

beforeAll(async () => {
  t = await startTestApp();
  await t.setup();
  loc = t.api.location;
  (t.app.services as any).telnyxFetch = fakeTelnyx;
  (t.app.services as any).telnyxFfmpeg = fakeFfmpeg;

  await t.api.put('/api/telephony/settings', {
    carrier: 'telnyx',
    default_country: '+1',
    telnyx_api_key: FAKE_KEY,
    telnyx_public_key: PUB_SPKI_B64,
    telnyx_app_id: APP_ID,
    telnyx_connection_id: CONN_ID,
    telnyx_outbound_profile_id: OVP_ID,
    telnyx_numbers: OWN_NUM,
    record_inbound: true,
    record_outbound: true,
    transcribe: true,
  });
  await t.api.put('/api/call-intel/settings', {
    auto_calls: true,
    min_seconds: 5,
    stt_connection_id: 'telnyx',
    language: 'en',
  });
});

afterAll(async () => {
  await t.close();
});

describe('Phase 9: Dual-channel Telnyx transcription, pre-compression hook, voicemail & Opus decode', () => {
  it('exposes Telnyx STT in call-intel settings and transcribes stereo WAV before compression with speaker timestamps', async () => {
    const settings = await t.api.get<any>('/api/call-intel/settings');
    expect(settings.data.stt_ready).toBe(true);
    expect(settings.data.stt_connections.some((c: any) => c.id === 'telnyx' && c.provider === 'telnyx')).toBe(true);

    const nowIso = new Date().toISOString();
    const callId = 'call_p9_1';
    t.app.db.run(
      `INSERT INTO calls (id, location_id, sid, direction, from_number, to_number, status, answered, duration, started_at, ended_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      callId,
      loc,
      'telnyx:sess-p9-1',
      'in',
      '+15550000301',
      OWN_NUM,
      'completed',
      1,
      30,
      nowIso,
      nowIso,
      nowIso,
    );

    eventsOrder.length = 0;
    sttTrack = 0;
    await postHook({
      id: 'p9-rec-1',
      event_type: 'call.recording.saved',
      payload: {
        call_control_id: 'v3:p9_leg_1',
        call_session_id: 'sess-p9-1',
        recording_id: 'rec_p9_1',
        channels: 'dual',
        duration_millis: 30000,
        recording_urls: { wav: 'https://dl.telnyx.com/p9.wav' },
      },
    });
    await (t.app.services as any).telnyxRecordingDrain?.();
    await t.app.services.callIntel?.idle();

    // STT ran BEFORE ffmpeg compression!
    expect(eventsOrder).toEqual(['stt', 'stt', 'compress']);

    const intel = t.app.db.get<any>('SELECT * FROM call_intel WHERE call_id = ?', callId)!;
    expect(intel.status).toBe('done');
    expect(intel.separated).toBe(1);
    const utterances = JSON.parse(intel.utterances);
    expect(utterances).toEqual([
      { speaker: 'customer', start: 0.5, end: 2.1, text: 'Hello from caller' },
      { speaker: 'agent', start: 2.5, end: 4, text: 'Hi there from agent' },
    ]);
    expect(intel.transcript).toContain('Speaker 1: Hello from caller');
    expect(intel.transcript).toContain('Speaker 2: Hi there from agent');

    const callRow = t.app.db.get<any>('SELECT * FROM calls WHERE id = ?', callId)!;
    expect(callRow.recording_format).toBe('webm');
    expect(callRow.transcription).toContain('Speaker 1: Hello from caller');

    // Re-transcribing later decodes the Opus .webm file via ffmpeg
    t.app.db.run('DELETE FROM call_intel WHERE call_id = ?', callId);
    eventsOrder.length = 0;
    sttTrack = 0;
    const reRes = await t.api.post<any>(`/api/call-intel/calls/${callId}/analyze`, {});
    expect(reRes.status).toBe(200);
    await t.app.services.callIntel?.idle();
    expect(eventsOrder).toEqual(['decode', 'stt', 'stt']);
    const reIntel = t.app.db.get<any>('SELECT * FROM call_intel WHERE call_id = ?', callId)!;
    expect(reIntel.status).toBe('done');
    expect(reIntel.separated).toBe(1);
  });

  it('transcribes Telnyx voicemails before compression when transcribe is enabled', async () => {
    const nowIso = new Date().toISOString();
    const vmId = 'call_p9_vm';
    t.app.db.run(
      `INSERT INTO calls (id, location_id, sid, direction, from_number, to_number, status, answered, duration, started_at, ended_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      vmId,
      loc,
      'telnyx:sess-p9-vm',
      'in',
      '+15550000302',
      OWN_NUM,
      'voicemail',
      0,
      12,
      nowIso,
      nowIso,
      nowIso,
    );

    eventsOrder.length = 0;
    sttTrack = 0;
    await postHook({
      id: 'p9-vm-rec-1',
      event_type: 'call.recording.saved',
      payload: {
        call_control_id: 'v3:p9_vm_leg',
        call_session_id: 'sess-p9-vm',
        recording_id: 'rec_p9_vm',
        channels: 'dual',
        duration_millis: 12000,
        recording_urls: { wav: 'https://dl.telnyx.com/p9-vm.wav' },
      },
    });
    await (t.app.services as any).telnyxRecordingDrain?.();

    expect(eventsOrder).toEqual(['stt', 'stt', 'compress']);
    const vmRow = t.app.db.get<any>('SELECT * FROM calls WHERE id = ?', vmId)!;
    expect(vmRow.recording_format).toBe('webm');
    expect(vmRow.transcription).toContain('Hello from caller');
  });
});
