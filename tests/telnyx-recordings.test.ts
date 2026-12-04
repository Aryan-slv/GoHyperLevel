import { generateKeyPairSync, sign } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestApp } from './helpers.js';

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const PUB_SPKI_B64 = publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('base64');

const FAKE_KEY = 'KEY_test_telnyx_1234567890123456';
const APP_ID = 'conn_app_rec_test';
const CONN_ID = 'conn_cred_rec_test';
const OVP_ID = 'ovp_rec_test';
const OWN_NUM = '+15550000010';
const FAKE_WAV = Buffer.from('RIFF____WAVEfmt data_fake_wav_bytes_for_testing_1234567890');
const FAKE_OPUS = Buffer.from('WEBM_OPUS_24K_STEREO_BYTES_0123456789abcdef');

let t: Awaited<ReturnType<typeof startTestApp>>;
let loc = '';
const requests: { method: string; url: string }[] = [];
let expiredOnce = true;
let deleteShouldFail = false;

const fakeTelnyx = (async (input: any, init: any = {}) => {
  const url = String(input);
  const method = init.method ?? 'GET';
  requests.push({ method, url });

  if (url.includes('expired.telnyx.com/rec1.wav')) {
    if (expiredOnce) {
      expiredOnce = false;
      return new Response('Expired', { status: 410 });
    }
    return new Response(FAKE_WAV, { status: 200 });
  }
  if (url.includes('fresh.telnyx.com/')) {
    return new Response(FAKE_WAV, { status: 200 });
  }
  if (url.endsWith('/v2/recordings/rec_phase8_1') && method === 'GET') {
    return new Response(
      JSON.stringify({ data: { id: 'rec_phase8_1', download_urls: { wav: 'https://fresh.telnyx.com/rec1-fresh.wav' } } }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  }
  if (url.includes('/v2/recordings?') && method === 'GET') {
    return new Response(
      JSON.stringify({
        data: [
          {
            id: 'rec_repaired_1',
            status: 'completed',
            duration_millis: 15000,
            channels: 'dual',
            download_urls: { wav: 'https://fresh.telnyx.com/repaired.wav' },
          },
        ],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  }
  if (url.includes('/v2/recordings/') && method === 'DELETE') {
    if (deleteShouldFail) return new Response('Server error', { status: 500 });
    return new Response(JSON.stringify({ data: { result: 'ok' } }), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  if (url.endsWith('/v2/calls') && method === 'POST') {
    return new Response(
      JSON.stringify({ data: { call_control_id: 'v3:p8_cust_1', call_session_id: 'sess-p8-1' } }),
      { status: 201, headers: { 'content-type': 'application/json' } },
    );
  }
  return new Response(JSON.stringify({ data: { result: 'ok' } }), { status: 200, headers: { 'content-type': 'application/json' } });
}) as unknown as typeof fetch;

const ffmpegCalls: string[][] = [];
const fakeFfmpeg = async (args: string[]) => {
  ffmpegCalls.push(args);
  if (args[0] === '-version') return { code: 0, stdout: 'ffmpeg version 9.0', stderr: '' };
  const out = args[args.length - 1];
  writeFileSync(out, FAKE_OPUS);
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
    record_announce: true,
  });
});

afterAll(async () => {
  await t.close();
});

describe('Phase 8: Telnyx recording download, Opus compression, Range playback, retention & repair', () => {
  it('downloads recording (refreshing expired URL), compresses to 24k Opus WebM, serves Range, and deletes in both places with retry', async () => {
    const nowIso = new Date().toISOString();
    const callId = 'call_p8_1';
    t.app.db.run(
      `INSERT INTO calls (id, location_id, sid, direction, from_number, to_number, status, answered, duration, consent_announced, started_at, ended_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      callId,
      loc,
      'telnyx:sess-p8-rec',
      'in',
      '+15550000201',
      OWN_NUM,
      'completed',
      1,
      45,
      0,
      nowIso,
      nowIso,
      nowIso,
    );

    // 1. Webhook call.recording.saved -> refreshes expired 410 URL -> compresses to WebM
    const hookRes = await postHook({
      id: 'p8-rec-saved-1',
      event_type: 'call.recording.saved',
      payload: {
        call_control_id: 'v3:p8_leg_1',
        call_session_id: 'sess-p8-rec',
        recording_id: 'rec_phase8_1',
        channels: 'dual',
        duration_millis: 45000,
        recording_urls: { wav: 'https://expired.telnyx.com/rec1.wav' },
      },
    });
    expect(hookRes.status).toBe(200);
    await (t.app.services as any).telnyxRecordingDrain?.();

    const row = t.app.db.get<any>('SELECT * FROM calls WHERE id = ?', callId)!;
    expect(row.recording_sid).toBe('rec_phase8_1');
    expect(row.recording_format).toBe('webm');
    expect(row.recording_local_verified).toBe(1);
    expect(row.recording_file).toBe(`${loc}/${callId}.webm`);
    expect(row.recording_bytes).toBe(FAKE_OPUS.length);
    expect(ffmpegCalls.some((a) => a.includes('libopus') && a.includes('24k') && a.includes('voip'))).toBe(true);

    // Settings reports ffmpeg_installed and disk usage
    const settingsRes = await t.api.get<any>('/api/telephony/settings');
    expect(settingsRes.data.ffmpeg_installed).toBe(true);
    expect(settingsRes.data.recording_disk_bytes).toBeGreaterThanOrEqual(FAKE_OPUS.length);

    // 2. Local playback with Range support (200 & 206)
    const fullRes = await t.api.get(`/api/calls/${callId}/recording`);
    expect(fullRes.status).toBe(200);

    const rangeRes = await t.api.raw(`/api/calls/${callId}/recording`, {
      headers: { cookie: t.api.cookie, 'x-location-id': t.api.location, range: 'bytes=0-9' },
    });
    expect(rangeRes.status).toBe(206);
    expect(rangeRes.headers.get('content-range')).toBe(`bytes 0-9/${FAKE_OPUS.length}`);
    expect(Buffer.from(await rangeRes.arrayBuffer()).toString()).toBe(FAKE_OPUS.subarray(0, 10).toString());

    // 3. Delete recording -> removes local file, queues Telnyx retry on 500, then succeeds on sweep
    deleteShouldFail = true;
    const delRes = await t.api.del(`/api/calls/${callId}/recording`);
    expect(delRes.status).toBe(200);
    const afterDel = t.app.db.get<any>('SELECT * FROM calls WHERE id = ?', callId)!;
    expect(afterDel.recording_sid).toBeNull();
    expect(afterDel.recording_file).toBe('');
    expect(t.app.db.get('SELECT * FROM telnyx_recording_deletions WHERE recording_id = ?', 'rec_phase8_1')).toBeTruthy();

    deleteShouldFail = false;
    t.app.db.run("UPDATE telnyx_recording_deletions SET next_retry_at = '2000-01-01T00:00:00.000Z'");
    await (t.app.services as any).telnyxRecordingSweep?.();
    expect(t.app.db.get('SELECT * FROM telnyx_recording_deletions WHERE recording_id = ?', 'rec_phase8_1')).toBeUndefined();
  });

  it('enforces all three lifetime settings and repairs missing recordings on sweep', async () => {
    const oldIso = new Date(Date.now() - 40 * 86_400_000).toISOString();
    const recentIso = new Date(Date.now() - 10 * 60_000).toISOString();

    await t.api.put('/api/telephony/settings', {
      telnyx_delete_after_days: 30,
      retention_audio_only_days: 0,
      retention_recordings_days: 0,
    });

    // A: Telnyx copy cleanup after 30 days (local kept)
    const dir = `${t.app.config.dataDir}/call-recordings/${loc}`;
    mkdirSync(dir, { recursive: true });
    t.app.db.run(
      `INSERT INTO calls (id, location_id, sid, direction, from_number, to_number, status, answered, recording_sid, recording_file, recording_format, recording_bytes, recording_local_verified, transcription, started_at, ended_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      'call_ret_telnyx',
      loc,
      'telnyx:sess-ret-1',
      'in',
      '+15550000202',
      OWN_NUM,
      'completed',
      1,
      'rec_ret_1',
      `${loc}/call_ret_telnyx.webm`,
      'webm',
      FAKE_OPUS.length,
      1,
      'Keep transcript',
      oldIso,
      oldIso,
      oldIso,
    );
    writeFileSync(`${dir}/call_ret_telnyx.webm`, FAKE_OPUS);
    await (t.app.services as any).telnyxRecordingSweep?.();
    const afterTelnyxSweep = t.app.db.get<any>('SELECT * FROM calls WHERE id = ?', 'call_ret_telnyx')!;
    expect(afterTelnyxSweep.telnyx_recording_deleted_at).toBeTruthy();
    expect(existsSync(`${dir}/call_ret_telnyx.webm`)).toBe(true);

    // B: Audio-only retention deletes audio but keeps transcript
    await t.api.put('/api/telephony/settings', { retention_audio_only_days: 30 });
    await (t.app.services as any).telnyxRecordingSweep?.();
    const afterAudioOnly = t.app.db.get<any>('SELECT * FROM calls WHERE id = ?', 'call_ret_telnyx')!;
    expect(afterAudioOnly.recording_file).toBe('');
    expect(afterAudioOnly.transcription).toBe('Keep transcript');
    expect(existsSync(`${dir}/call_ret_telnyx.webm`)).toBe(false);

    // C: Full retention deletes audio AND transcript
    t.app.db.run(
      `INSERT INTO calls (id, location_id, sid, direction, from_number, to_number, status, answered, recording_sid, recording_file, recording_format, recording_bytes, recording_local_verified, transcription, started_at, ended_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      'call_ret_full',
      loc,
      'telnyx:sess-ret-2',
      'out',
      OWN_NUM,
      '+15550000203',
      'completed',
      1,
      'rec_ret_2',
      `${loc}/call_ret_full.webm`,
      'webm',
      FAKE_OPUS.length,
      1,
      'Erase transcript too',
      oldIso,
      oldIso,
      oldIso,
    );
    writeFileSync(`${dir}/call_ret_full.webm`, FAKE_OPUS);
    await t.api.put('/api/telephony/settings', { retention_audio_only_days: 0, retention_recordings_days: 30 });
    await (t.app.services as any).telnyxRecordingSweep?.();
    const afterFull = t.app.db.get<any>('SELECT * FROM calls WHERE id = ?', 'call_ret_full')!;
    expect(afterFull.recording_file).toBe('');
    expect(afterFull.transcription).toBe('');

    // D: Missing recording repair via GET /v2/recordings
    t.app.db.run(
      `INSERT INTO calls (id, location_id, sid, direction, from_number, to_number, status, answered, started_at, ended_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      'call_repair_1',
      loc,
      'telnyx:sess-repair-1',
      'in',
      '+15550000204',
      OWN_NUM,
      'completed',
      1,
      recentIso,
      recentIso,
      recentIso,
    );
    await (t.app.services as any).telnyxRecordingSweep?.();
    await (t.app.services as any).telnyxRecordingDrain?.();
    const repaired = t.app.db.get<any>('SELECT * FROM calls WHERE id = ?', 'call_repair_1')!;
    expect(repaired.recording_sid).toBe('rec_repaired_1');
    expect(repaired.recording_format).toBe('webm');
    expect(repaired.recording_local_verified).toBe(1);
  });
});
