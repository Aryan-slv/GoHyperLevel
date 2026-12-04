import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync, openSync, readSync, closeSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import type { App } from '../core/app.js';
import { HttpError } from '../core/http.js';
import { id, now } from '../core/util.js';
import { runTool } from './course-media.js';
import { telnyxDeleteRecording, telnyxGetRecording, telnyxListRecordings } from './telnyx-voice.js';

const MAX_RECORDING_BYTES = 250 * 1024 * 1024;
let cachedFfmpeg: { ok: boolean; at: number } | undefined;

export function recordingRoot(app: App): string {
  return join(app.config.dataDir, 'call-recordings');
}

export function recordingAbsPath(app: App, relPath: string): string | null {
  if (!relPath) return null;
  const root = resolve(recordingRoot(app));
  const full = resolve(root, relPath);
  if (!full.startsWith(root + sep)) return null;
  return full;
}

export function recordingDiskUsage(app: App, locationId: string): number {
  const dir = join(recordingRoot(app), locationId);
  if (!existsSync(dir)) return 0;
  let total = 0;
  for (const name of readdirSync(dir)) {
    try {
      const st = statSync(join(dir, name));
      if (st.isFile()) total += st.size;
    } catch {
      /* ignore */
    }
  }
  return total;
}

export async function isFfmpegInstalled(app: App): Promise<boolean> {
  const custom = (app.services as any).telnyxFfmpeg as ((args: string[]) => Promise<{ code: number; stdout?: string; stderr?: string }>) | undefined;
  if (custom) {
    const r = await custom(['-version']).catch(() => ({ code: 1 }));
    return r.code === 0;
  }
  if (cachedFfmpeg && Date.now() - cachedFfmpeg.at < 60_000) return cachedFfmpeg.ok;
  const r = await runTool('ffmpeg', ['-version'], { timeoutMs: 5000 }).catch(() => ({ code: 1 }));
  cachedFfmpeg = { ok: r.code === 0, at: Date.now() };
  return cachedFfmpeg.ok;
}

function runFfmpeg(app: App, args: string[], timeoutMs = 600_000) {
  const custom = (app.services as any).telnyxFfmpeg as ((args: string[]) => Promise<{ code: number; stdout?: string; stderr?: string }>) | undefined;
  if (custom) return custom(args);
  return runTool('ffmpeg', args, { timeoutMs });
}

export function isAllowedRecordingUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'https:') return false;
    const h = u.hostname.toLowerCase();
    return h === 'telnyx.com' || h.endsWith('.telnyx.com') || h.endsWith('.amazonaws.com');
  } catch {
    return false;
  }
}

async function downloadRecordingBuffer(app: App, url: string, apiKey: string): Promise<{ ok: boolean; status: number; buf?: Buffer; error?: string }> {
  const customFetch = (app.services as any).telnyxFetch as typeof fetch | undefined;
  if (!customFetch && !isAllowedRecordingUrl(url)) {
    return { ok: false, status: 400, error: 'Untrusted recording download host' };
  }
  const fetchImpl = customFetch ?? fetch;
  const headers: Record<string, string> = {};
  try {
    const u = new URL(url);
    if (u.hostname.toLowerCase().endsWith('telnyx.com') && apiKey) {
      headers.authorization = `Bearer ${apiKey}`;
    }
  } catch {
    /* ignore */
  }
  const res = await fetchImpl(url, { headers, signal: AbortSignal.timeout(60_000) });
  if (!res.ok) return { ok: false, status: res.status, error: `HTTP ${res.status}` };
  const len = Number(res.headers.get('content-length') ?? 0);
  if (len > MAX_RECORDING_BYTES) return { ok: false, status: 413, error: 'Recording exceeds 250 MB limit' };
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > MAX_RECORDING_BYTES) return { ok: false, status: 413, error: 'Recording exceeds 250 MB limit' };
  return { ok: true, status: res.status, buf };
}

export async function processTelnyxRecordingJob(
  app: App,
  callId: string,
  opts: {
    getTelnyxCfg: (locId: string) => { apiKey: string };
    syncMessage: (call: Record<string, any>) => void;
  },
): Promise<boolean> {
  const call = app.db.get<Record<string, any>>('SELECT * FROM calls WHERE id = ?', callId);
  if (!call?.recording_sid) return false;
  if (call.recording_local_verified && call.recording_file && recordingAbsPath(app, call.recording_file) && existsSync(recordingAbsPath(app, call.recording_file)!)) {
    return true;
  }

  const cfg = opts.getTelnyxCfg(call.location_id);
  const fetchImpl = (app.services as any).telnyxFetch as typeof fetch | undefined;
  let url = String(call.recording_url ?? '');
  let dl = url ? await downloadRecordingBuffer(app, url, cfg.apiKey) : { ok: false, status: 410, error: 'Missing URL' };

  // Expired or missing URL -> fetch a fresh one from Telnyx GET /v2/recordings/{id}.
  if (!dl.ok && (dl.status === 403 || dl.status === 404 || dl.status === 410 || !url) && cfg.apiKey) {
    const fresh = await telnyxGetRecording(cfg.apiKey, call.recording_sid, { fetch: fetchImpl }).catch(() => null);
    const freshUrl = String(fresh?.download_urls?.wav || fresh?.download_urls?.mp3 || '');
    if (freshUrl) {
      url = freshUrl;
      app.db.run('UPDATE calls SET recording_url = ?, updated_at = ? WHERE id = ?', freshUrl, now(), call.id);
      dl = await downloadRecordingBuffer(app, freshUrl, cfg.apiKey);
    }
  }

  if (!dl.ok || !dl.buf?.length) {
    app.db.run('UPDATE calls SET recording_format = ?, recording_error = ?, updated_at = ? WHERE id = ?', 'failed', dl.error || 'Download failed', now(), call.id);
    return false;
  }

  const locDir = join(recordingRoot(app), call.location_id);
  mkdirSync(locDir, { recursive: true });
  const tmpWav = join(locDir, `${call.id}.tmp.wav`);
  writeFileSync(tmpWav, dl.buf);

  try {
    await (app.services as any).telnyxBeforeCompress?.(call, tmpWav);
  } catch {
    /* transcription failure must not block audio storage */
  }

  const channels = Number(call.recording_channels) >= 2 ? 2 : 1;
  let relFile = `${call.location_id}/${call.id}.wav`;
  let format = 'wav';

  if (await isFfmpegInstalled(app)) {
    const outWebm = join(locDir, `${call.id}.webm`);
    const r = await runFfmpeg(app, ['-y', '-i', tmpWav, '-c:a', 'libopus', '-b:a', '24k', '-ac', String(channels), '-application', 'voip', outWebm]);
    if (r.code === 0 && existsSync(outWebm) && statSync(outWebm).size > 0) {
      relFile = `${call.location_id}/${call.id}.webm`;
      format = 'webm';
      rmSync(tmpWav, { force: true });
    } else {
      const finalWav = join(locDir, `${call.id}.wav`);
      renameSync(tmpWav, finalWav);
    }
  } else {
    const finalWav = join(locDir, `${call.id}.wav`);
    renameSync(tmpWav, finalWav);
  }

  const abs = recordingAbsPath(app, relFile)!;
  const bytes = existsSync(abs) ? statSync(abs).size : 0;
  app.db.run(
    'UPDATE calls SET recording_file = ?, recording_format = ?, recording_bytes = ?, recording_local_verified = 1, recording_error = ?, updated_at = ? WHERE id = ?',
    relFile,
    format,
    bytes,
    '',
    now(),
    call.id,
  );
  const updated = app.db.get<Record<string, any>>('SELECT * FROM calls WHERE id = ?', call.id);
  if (updated) {
    opts.syncMessage(updated);
    app.events.emit(call.location_id, 'call.recorded', {
      contactId: updated.contact_id ?? undefined,
      callId: updated.id,
      voicemail: updated.status === 'voicemail',
      direction: updated.direction,
      duration: updated.recording_duration ?? 0,
      channels: updated.recording_channels ?? channels,
    });
  }
  return true;
}

export async function deleteLocalAndRemoteRecording(
  app: App,
  call: Record<string, any>,
  opts: { apiKey: string; keepTranscript?: boolean; syncMessage?: (c: Record<string, any>) => void },
) {
  const abs = recordingAbsPath(app, String(call.recording_file ?? ''));
  if (abs) rmSync(abs, { force: true });

  if (call.recording_sid && !call.telnyx_recording_deleted_at && String(call.sid ?? '').startsWith('telnyx:') && opts.apiKey) {
    const fetchImpl = (app.services as any).telnyxFetch as typeof fetch | undefined;
    try {
      await telnyxDeleteRecording(opts.apiKey, call.recording_sid, { fetch: fetchImpl });
    } catch (e) {
      const msg = String((e as Error).message ?? '');
      if (!msg.includes('404')) {
        app.db.insert('telnyx_recording_deletions', {
          id: id(),
          location_id: call.location_id,
          recording_id: call.recording_sid,
          attempts: 1,
          last_error: msg.slice(0, 300),
          next_retry_at: new Date(Date.now() + 60_000).toISOString(),
          created_at: now(),
        });
      }
    }
  }

  app.db.run(
    `UPDATE calls SET recording_sid = NULL, recording_url = NULL, recording_file = '', recording_format = '', recording_bytes = 0, recording_local_verified = 0, telnyx_recording_deleted_at = COALESCE(telnyx_recording_deleted_at, ?), recording_error = ''${opts.keepTranscript ? '' : ", transcription = ''"}, updated_at = ? WHERE id = ?`,
    now(),
    now(),
    call.id,
  );
  const updated = app.db.get<Record<string, any>>('SELECT * FROM calls WHERE id = ?', call.id);
  if (updated) opts.syncMessage?.(updated);
}

export function serveLocalRecording(app: App, call: Record<string, any>, rangeHeader: string) {
  const abs = recordingAbsPath(app, String(call.recording_file ?? ''));
  if (!abs || !existsSync(abs)) {
    if (call.recording_format === 'processing') {
      return { status: 202, processing: true, message: 'Recording is still processing.' };
    }
    throw new HttpError(404, 'Recording not found');
  }
  const size = statSync(abs).size;
  const contentType = String(call.recording_format) === 'webm' || abs.endsWith('.webm') ? 'audio/webm' : 'audio/wav';
  const ext = contentType === 'audio/webm' ? 'webm' : 'wav';
  const filename = `call-${String(call.started_at ?? '').slice(0, 10) || call.id}.${ext}`;

  const m = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
  if (m && (m[1] || m[2])) {
    const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
    const end = m[1] && m[2] ? Math.min(size - 1, Number(m[2])) : size - 1;
    if (start >= size || start > end || start < 0) {
      return {
        __raw: true,
        status: 416,
        headers: { 'content-range': `bytes */${size}` },
        body: Buffer.alloc(0),
      };
    }
    const len = end - start + 1;
    const buf = Buffer.alloc(len);
    const fd = openSync(abs, 'r');
    try {
      readSync(fd, buf, 0, len, start);
    } finally {
      closeSync(fd);
    }
    return {
      __raw: true,
      status: 206,
      headers: {
        'content-type': contentType,
        'content-length': String(len),
        'content-range': `bytes ${start}-${end}/${size}`,
        'accept-ranges': 'bytes',
        'cache-control': 'private, max-age=3600',
        'content-disposition': `inline; filename="${filename}"`,
      },
      body: buf,
    };
  }

  const buf = Buffer.alloc(size);
  const fd = openSync(abs, 'r');
  try {
    readSync(fd, buf, 0, size, 0);
  } finally {
    closeSync(fd);
  }
  return {
    __raw: true,
    status: 200,
    headers: {
      'content-type': contentType,
      'content-length': String(size),
      'accept-ranges': 'bytes',
      'cache-control': 'private, max-age=3600',
      'content-disposition': `inline; filename="${filename}"`,
    },
    body: buf,
  };
}

export async function runTelnyxRecordingSweep(
  app: App,
  opts: {
    getSettings: (locId: string) => {
      apiKey: string;
      recordInbound: boolean;
      recordOutbound: boolean;
      telnyxDeleteAfterDays: number;
      retentionAudioOnlyDays: number;
      retentionRecordingsDays: number;
      retentionVoicemailDays: number;
    };
    enqueueJob: (callId: string) => void;
    syncMessage: (call: Record<string, any>) => void;
  },
) {
  const at = now();
  const fetchImpl = (app.services as any).telnyxFetch as typeof fetch | undefined;

  // 1. Retry pending Telnyx recording deletions.
  const pendingDels = app.db.all<{ id: string; location_id: string; recording_id: string; attempts: number }>(
    'SELECT id, location_id, recording_id, attempts FROM telnyx_recording_deletions WHERE next_retry_at <= ? LIMIT 25',
    at,
  );
  for (const d of pendingDels) {
    const cfg = opts.getSettings(d.location_id);
    if (!cfg.apiKey) continue;
    try {
      await telnyxDeleteRecording(cfg.apiKey, d.recording_id, { fetch: fetchImpl });
      app.db.run('DELETE FROM telnyx_recording_deletions WHERE id = ?', d.id);
    } catch (e) {
      const msg = String((e as Error).message ?? '');
      if (msg.includes('404')) {
        app.db.run('DELETE FROM telnyx_recording_deletions WHERE id = ?', d.id);
      } else {
        const delayMs = Math.min(3600_000, 60_000 * 2 ** Math.min(6, d.attempts));
        app.db.run(
          'UPDATE telnyx_recording_deletions SET attempts = attempts + 1, last_error = ?, next_retry_at = ? WHERE id = ?',
          msg.slice(0, 300),
          new Date(Date.now() + delayMs).toISOString(),
          d.id,
        );
      }
    }
  }

  // 2. Per-location retention & missing recording repair.
  const locs = app.db.all<{ id: string }>('SELECT id FROM locations');
  for (const { id: locId } of locs) {
    const cfg = opts.getSettings(locId);

    if (cfg.telnyxDeleteAfterDays > 0 && cfg.apiKey) {
      const cutoff = new Date(Date.now() - cfg.telnyxDeleteAfterDays * 86_400_000).toISOString();
      const rows = app.db.all<Record<string, any>>(
        "SELECT * FROM calls WHERE location_id = ? AND sid LIKE 'telnyx:%' AND recording_local_verified = 1 AND telnyx_recording_deleted_at IS NULL AND recording_sid IS NOT NULL AND started_at < ? LIMIT 25",
        locId,
        cutoff,
      );
      for (const c of rows) {
        try {
          await telnyxDeleteRecording(cfg.apiKey, c.recording_sid, { fetch: fetchImpl });
          app.db.run('UPDATE calls SET telnyx_recording_deleted_at = ?, updated_at = ? WHERE id = ?', now(), now(), c.id);
        } catch (e) {
          if (String((e as Error).message ?? '').includes('404')) {
            app.db.run('UPDATE calls SET telnyx_recording_deleted_at = ?, updated_at = ? WHERE id = ?', now(), now(), c.id);
          }
        }
      }
    }

    if (cfg.retentionAudioOnlyDays > 0) {
      const cutoff = new Date(Date.now() - cfg.retentionAudioOnlyDays * 86_400_000).toISOString();
      const rows = app.db.all<Record<string, any>>(
        "SELECT * FROM calls WHERE location_id = ? AND status != 'voicemail' AND (recording_file != '' OR recording_sid IS NOT NULL) AND started_at < ? LIMIT 25",
        locId,
        cutoff,
      );
      for (const c of rows) {
        await deleteLocalAndRemoteRecording(app, c, { apiKey: cfg.apiKey, keepTranscript: true, syncMessage: opts.syncMessage });
      }
    }

    if (cfg.retentionRecordingsDays > 0) {
      const cutoff = new Date(Date.now() - cfg.retentionRecordingsDays * 86_400_000).toISOString();
      const rows = app.db.all<Record<string, any>>(
        "SELECT * FROM calls WHERE location_id = ? AND status != 'voicemail' AND (recording_file != '' OR recording_sid IS NOT NULL OR transcription != '') AND started_at < ? LIMIT 25",
        locId,
        cutoff,
      );
      for (const c of rows) {
        await deleteLocalAndRemoteRecording(app, c, { apiKey: cfg.apiKey, keepTranscript: false, syncMessage: opts.syncMessage });
      }
    }

    if (cfg.retentionVoicemailDays > 0) {
      const cutoff = new Date(Date.now() - cfg.retentionVoicemailDays * 86_400_000).toISOString();
      const rows = app.db.all<Record<string, any>>(
        "SELECT * FROM calls WHERE location_id = ? AND status = 'voicemail' AND (recording_file != '' OR recording_sid IS NOT NULL OR transcription != '') AND started_at < ? LIMIT 25",
        locId,
        cutoff,
      );
      for (const c of rows) {
        await deleteLocalAndRemoteRecording(app, c, { apiKey: cfg.apiKey, keepTranscript: false, syncMessage: opts.syncMessage });
      }
    }

    // 3. Repair missing recordings on answered, recorded Telnyx calls.
    if (cfg.apiKey && (cfg.recordInbound || cfg.recordOutbound)) {
      const minAge = new Date(Date.now() - 2 * 60_000).toISOString();
      const maxAge = new Date(Date.now() - 24 * 3600_000).toISOString();
      const missing = app.db.all<Record<string, any>>(
        "SELECT * FROM calls WHERE location_id = ? AND sid LIKE 'telnyx:%' AND answered = 1 AND ended_at IS NOT NULL AND recording_sid IS NULL AND ended_at < ? AND ended_at > ? LIMIT 10",
        locId,
        minAge,
        maxAge,
      );
      for (const c of missing) {
        const shouldRecord = c.direction === 'in' ? cfg.recordInbound : cfg.recordOutbound && c.reason !== 'notice_failed';
        if (!shouldRecord) continue;
        const sessionId = String(c.sid).replace(/^telnyx:/, '');
        if (!sessionId) continue;
        const recs = await telnyxListRecordings(cfg.apiKey, { callSessionId: sessionId }, { fetch: fetchImpl }).catch(() => []);
        const rec = recs.find((r) => r?.id && (r.status === 'completed' || r.download_urls?.wav || r.download_urls?.mp3));
        if (rec) {
          const recUrl = String(rec.download_urls?.wav || rec.download_urls?.mp3 || '');
          const dur = Math.round(Number(rec.duration_millis ?? 0) / 1000);
          const ch = rec.channels === 'dual' ? 2 : 1;
          app.db.run(
            'UPDATE calls SET recording_sid = ?, recording_url = ?, recording_duration = ?, recording_channels = ?, recording_format = ?, updated_at = ? WHERE id = ? AND recording_sid IS NULL',
            String(rec.id),
            recUrl,
            dur,
            ch,
            'processing',
            now(),
            c.id,
          );
          opts.enqueueJob(c.id);
        }
      }
    }
  }
}

