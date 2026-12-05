import { spoken } from '../i18n/public-en.js';
/**
 * Telnyx Voice API (Call Control) client, connection checker, and portal settings applier.
 * Pure functions + fetch injection so unit tests run without network access.
 */

export const TELNYX_PUBLIC_KEY_RE = /^[A-Za-z0-9+/]{42,64}={0,2}$/;
export const TELNYX_ID_RE = /^[\w-]{6,100}$/;

export interface TelnyxRequestOpts {
  fetch?: typeof fetch;
  commandId?: string;
  timeoutMs?: number;
}

export class TelnyxError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
  ) {
    super(message);
  }
}
/** The command failed only because the leg is over already (Telnyx 90018): for ending a call that is success. */
export const telnyxCallIsOver = (e: unknown) => e instanceof TelnyxError && e.code === '90018';

export async function telnyxRequest<T = any>(
  apiKey: string,
  method: string,
  path: string,
  body?: unknown,
  opts: TelnyxRequestOpts = {},
): Promise<T> {
  if (!apiKey) throw new Error('Telnyx: API Key is not configured');
  const fetchImpl = opts.fetch ?? fetch;
  const payload =
    body && typeof body === 'object' && !Array.isArray(body) && opts.commandId
      ? { ...(body as Record<string, unknown>), command_id: opts.commandId }
      : body;
  // Only commands on an existing call carry a command_id Telnyx de-duplicates, so only they are safe to repeat.
  // Dialing (POST /calls) is never repeated: a second attempt would ring the person again.
  const attempts = opts.commandId && path.includes('/actions/') ? 3 : 1;
  const send = () =>
    fetchImpl(`https://api.telnyx.com/v2${path}`, {
      method,
      headers: {
        authorization: `Bearer ${apiKey}`,
        ...(payload !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      ...(payload !== undefined ? { body: JSON.stringify(payload) } : {}),
      signal: AbortSignal.timeout(opts.timeoutMs ?? (attempts > 1 ? 6_000 : 15_000)),
    });
  let res!: Response;
  for (let n = 1; ; n++) {
    try {
      res = await send();
      if (res.status < 500 || n >= attempts) break;
    } catch (e) {
      if (n >= attempts) throw e;
    }
    await new Promise((done) => setTimeout(done, 250 * n));
  }
  const raw = await res.text();
  let json: any = null;
  try {
    json = raw ? JSON.parse(raw) : null;
  } catch {
    /* non-JSON */
  }
  if (!res.ok) {
    const first = Array.isArray(json?.errors) ? json.errors[0] : null;
    const msg = first?.detail || first?.title || json?.message || raw.slice(0, 200) || `HTTP ${res.status}`;
    throw new TelnyxError(`Telnyx: ${msg}`, res.status, String(first?.code ?? ''));
  }
  return json as T;
}

/** Is this leg still alive at Telnyx? `unknown` when Telnyx cannot say (ended calls are queryable for 10 minutes). */
export async function telnyxLegState(apiKey: string, callControlId: string, opts: TelnyxRequestOpts = {}): Promise<'alive' | 'ended' | 'unknown' | 'gone'> {
  try {
    const r = await telnyxRequest(apiKey, 'GET', `/calls/${encodeURIComponent(callControlId)}`, undefined, opts);
    const alive = r?.data?.is_alive;
    return alive === true ? 'alive' : alive === false ? 'ended' : 'unknown';
  } catch (e) {
    return e instanceof TelnyxError && (e.status === 404 || e.status === 422) ? 'gone' : 'unknown';
  }
}

export interface TelnyxConfigInput {
  apiKey: string;
  publicKey: string;
  appId: string;
  connectionId: string;
  outboundProfileId: string;
  messagingProfileId: string;
  numbers: string[];
  webhookUrl: string;
}

export interface TelnyxCheckItem {
  ok: boolean;
  area: string;
  message: string;
}

export interface TelnyxCheckResult {
  ok: boolean;
  items: TelnyxCheckItem[];
}

export async function checkTelnyxConnection(
  cfg: TelnyxConfigInput,
  fetchImpl?: typeof fetch,
): Promise<TelnyxCheckResult> {
  const items: TelnyxCheckItem[] = [];
  const push = (ok: boolean, area: string, message: string) => items.push({ ok, area, message });

  if (!cfg.apiKey) {
    push(false, 'API Key', 'Telnyx API Key is missing');
    return { ok: false, items };
  }

  try {
    const pk = await telnyxRequest(cfg.apiKey, 'GET', '/public_key', undefined, { fetch: fetchImpl });
    const accountPub = String(pk?.data?.public ?? '').trim();
    if (!cfg.publicKey) {
      push(false, 'Public Key', 'Telnyx Public Key is missing');
    } else if (accountPub && cfg.publicKey !== accountPub) {
      push(false, 'Public Key', 'Stored Public Key does not match this Telnyx account');
    } else {
      push(true, 'API & Public Key', 'API key valid and Public Key matches account');
    }
  } catch (e) {
    push(false, 'API Key', (e as Error).message);
    return { ok: false, items };
  }

  if (!cfg.appId) {
    push(false, 'Voice API Application', 'Voice API Application ID is missing');
  } else {
    try {
      const appRes = await telnyxRequest(cfg.apiKey, 'GET', `/call_control_applications/${encodeURIComponent(cfg.appId)}`, undefined, { fetch: fetchImpl });
      const d = appRes?.data ?? {};
      if (!d.active) push(false, 'Voice API Application', 'Voice API Application is inactive');
      if (d.webhook_event_url !== cfg.webhookUrl) {
        push(false, 'Voice API Application', `Webhook URL is "${d.webhook_event_url || 'empty'}" instead of "${cfg.webhookUrl}"`);
      }
      if (String(d.webhook_api_version ?? '') !== '2') {
        push(false, 'Voice API Application', `Webhook API version is "${d.webhook_api_version || 'unset'}" instead of "2"`);
      }
      if (d.active && d.webhook_event_url === cfg.webhookUrl && String(d.webhook_api_version ?? '') === '2') {
        push(true, 'Voice API Application', `Active and pointing to ${cfg.webhookUrl}`);
      }
    } catch (e) {
      push(false, 'Voice API Application', (e as Error).message);
    }
  }

  if (!cfg.connectionId) {
    push(false, 'Credential Connection', 'Credential Connection ID is missing');
  } else {
    try {
      const connRes = await telnyxRequest(cfg.apiKey, 'GET', `/credential_connections/${encodeURIComponent(cfg.connectionId)}`, undefined, { fetch: fetchImpl });
      const d = connRes?.data ?? {};
      const errs: string[] = [];
      if (!d.active) errs.push('connection is inactive');
      if (d.webhook_event_url !== cfg.webhookUrl) errs.push(`webhook_event_url is "${d.webhook_event_url || 'empty'}"`);
      if (String(d.webhook_api_version ?? '') !== '2') errs.push(`webhook_api_version is "${d.webhook_api_version || 'unset'}" (expected "2")`);
      if (d.sip_uri_calling_preference !== 'internal') errs.push(`sip_uri_calling_preference is "${d.sip_uri_calling_preference || 'unset'}" (expected "internal")`);
      if (!d.outbound?.call_parking_enabled) errs.push('Park Outbound Calls (call_parking_enabled) is off');
      if (cfg.outboundProfileId && d.outbound?.outbound_voice_profile_id !== cfg.outboundProfileId) {
        errs.push(`outbound_voice_profile_id is "${d.outbound?.outbound_voice_profile_id || 'unset'}"`);
      }
      if (errs.length) push(false, 'Credential Connection', errs.join('; '));
      else push(true, 'Credential Connection', 'Active, internal SIP only, call parking enabled, webhook v2 set');
    } catch (e) {
      push(false, 'Credential Connection', (e as Error).message);
    }
  }

  if (!cfg.outboundProfileId) {
    push(false, 'Outbound Voice Profile', 'Outbound Voice Profile ID is missing');
  } else {
    try {
      const ovpRes = await telnyxRequest(cfg.apiKey, 'GET', `/outbound_voice_profiles/${encodeURIComponent(cfg.outboundProfileId)}`, undefined, { fetch: fetchImpl });
      const d = ovpRes?.data ?? {};
      const errs: string[] = [];
      if (!d.enabled) errs.push('profile is disabled');
      const dests: string[] = Array.isArray(d.whitelisted_destinations) ? d.whitelisted_destinations : [];
      if (!dests.includes('US')) errs.push('US is missing from whitelisted_destinations');
      if (!d.daily_spend_limit_enabled || !d.daily_spend_limit) errs.push('daily spend limit is not enabled');
      if (d.call_recording?.call_recording_type && d.call_recording.call_recording_type !== 'none') {
        errs.push(`outbound auto-recording is "${d.call_recording.call_recording_type}" (must be "none" so calls are not recorded without notice)`);
      }
      if (errs.length) push(false, 'Outbound Voice Profile', errs.join('; '));
      else push(true, 'Outbound Voice Profile', `Enabled, US allowed, daily spend limit $${d.daily_spend_limit}, auto-record off`);
    } catch (e) {
      push(false, 'Outbound Voice Profile', (e as Error).message);
    }
  }

  try {
    const numsRes = await telnyxRequest(cfg.apiKey, 'GET', '/phone_numbers?page[size]=100', undefined, { fetch: fetchImpl });
    const allNums: any[] = Array.isArray(numsRes?.data) ? numsRes.data : [];
    const onCred = cfg.connectionId ? allNums.filter((n) => String(n.connection_id ?? '') === cfg.connectionId) : [];
    for (const n of onCred) {
      push(false, 'Phone Numbers', `${n.phone_number} is assigned to the Credential Connection — assign it to the Voice API Application instead`);
    }
    if (!cfg.numbers.length) {
      push(false, 'Phone Numbers', 'No Telnyx phone number configured in settings');
    } else {
      for (const num of cfg.numbers) {
        const found = allNums.find((n) => n.phone_number === num);
        if (!found) {
          push(false, `Number ${num}`, 'Not found on this Telnyx account');
          continue;
        }
        if (cfg.appId && String(found.connection_id ?? '') !== cfg.appId) {
          push(false, `Number ${num}`, `Assigned to connection "${found.connection_id || 'none'}" instead of Voice API Application "${cfg.appId}"`);
        } else {
          push(true, `Number ${num}`, 'Assigned to Voice API Application');
        }
        try {
          const msgRes = await telnyxRequest(cfg.apiKey, 'GET', `/phone_numbers/${encodeURIComponent(found.id)}/messaging`, undefined, { fetch: fetchImpl });
          const mp = String(msgRes?.data?.messaging_profile_id ?? '');
          if (!mp) {
            push(false, `SMS (${num})`, 'messaging_profile_id is empty — this number will not receive SMS');
          } else if (cfg.messagingProfileId && mp !== cfg.messagingProfileId) {
            push(false, `SMS (${num})`, `messaging_profile_id is "${mp}" instead of "${cfg.messagingProfileId}" — this number will not receive SMS`);
          } else {
            push(true, `SMS (${num})`, `Messaging profile ${mp} connected`);
          }
        } catch (e) {
          push(false, `SMS (${num})`, (e as Error).message);
        }
      }
    }
  } catch (e) {
    push(false, 'Phone Numbers', (e as Error).message);
  }

  return { ok: items.every((i) => i.ok), items };
}

export interface TelnyxApplyChange {
  target: 'application' | 'connection';
  field: string;
  from: string;
  to: string;
  summary: string;
}

export async function planTelnyxApply(
  cfg: TelnyxConfigInput,
  fetchImpl?: typeof fetch,
): Promise<{
  changes: TelnyxApplyChange[];
  appPatch: Record<string, unknown>;
  connPatch: Record<string, unknown>;
}> {
  if (!cfg.apiKey) throw new Error('Telnyx: API Key is missing');
  if (!cfg.appId) throw new Error('Telnyx: Voice API Application ID is missing');
  if (!cfg.connectionId) throw new Error('Telnyx: Credential Connection ID is missing');

  const changes: TelnyxApplyChange[] = [];
  const appPatch: Record<string, unknown> = {};
  const connPatch: Record<string, unknown> = {};

  const appRes = await telnyxRequest(cfg.apiKey, 'GET', `/call_control_applications/${encodeURIComponent(cfg.appId)}`, undefined, { fetch: fetchImpl });
  const app = appRes?.data ?? {};
  if (app.webhook_event_url !== cfg.webhookUrl) {
    appPatch.webhook_event_url = cfg.webhookUrl;
    changes.push({ target: 'application', field: 'webhook_event_url', from: String(app.webhook_event_url ?? ''), to: cfg.webhookUrl, summary: `Voice API App webhook_event_url → ${cfg.webhookUrl}` });
  }
  if (String(app.webhook_api_version ?? '') !== '2') {
    appPatch.webhook_api_version = '2';
    changes.push({ target: 'application', field: 'webhook_api_version', from: String(app.webhook_api_version ?? ''), to: '2', summary: 'Voice API App webhook_api_version → "2"' });
  }

  const connRes = await telnyxRequest(cfg.apiKey, 'GET', `/credential_connections/${encodeURIComponent(cfg.connectionId)}`, undefined, { fetch: fetchImpl });
  const conn = connRes?.data ?? {};
  if (conn.webhook_event_url !== cfg.webhookUrl) {
    connPatch.webhook_event_url = cfg.webhookUrl;
    changes.push({ target: 'connection', field: 'webhook_event_url', from: String(conn.webhook_event_url ?? ''), to: cfg.webhookUrl, summary: `Credential Connection webhook_event_url → ${cfg.webhookUrl}` });
  }
  if (String(conn.webhook_api_version ?? '') !== '2') {
    connPatch.webhook_api_version = '2';
    changes.push({ target: 'connection', field: 'webhook_api_version', from: String(conn.webhook_api_version ?? ''), to: '2', summary: 'Credential Connection webhook_api_version → "2"' });
  }
  if (conn.sip_uri_calling_preference !== 'internal') {
    connPatch.sip_uri_calling_preference = 'internal';
    changes.push({ target: 'connection', field: 'sip_uri_calling_preference', from: String(conn.sip_uri_calling_preference ?? ''), to: 'internal', summary: 'Credential Connection SIP URI calling → internal' });
  }
  const outboundPatch: Record<string, unknown> = { ...(conn.outbound ?? {}) };
  let outboundDirty = false;
  if (!conn.outbound?.call_parking_enabled) {
    outboundPatch.call_parking_enabled = true;
    outboundDirty = true;
    changes.push({ target: 'connection', field: 'outbound.call_parking_enabled', from: String(!!conn.outbound?.call_parking_enabled), to: 'true', summary: 'Credential Connection Park Outbound Calls → true' });
  }
  if (cfg.outboundProfileId && conn.outbound?.outbound_voice_profile_id !== cfg.outboundProfileId) {
    outboundPatch.outbound_voice_profile_id = cfg.outboundProfileId;
    outboundDirty = true;
    changes.push({ target: 'connection', field: 'outbound.outbound_voice_profile_id', from: String(conn.outbound?.outbound_voice_profile_id ?? ''), to: cfg.outboundProfileId, summary: `Credential Connection Outbound Voice Profile → ${cfg.outboundProfileId}` });
  }
  if (outboundDirty) connPatch.outbound = outboundPatch;

  return { changes, appPatch, connPatch };
}

export async function applyTelnyxSettings(
  cfg: TelnyxConfigInput,
  fetchImpl?: typeof fetch,
): Promise<{ applied: boolean; changes: TelnyxApplyChange[] }> {
  const { changes, appPatch, connPatch } = await planTelnyxApply(cfg, fetchImpl);
  if (Object.keys(appPatch).length) {
    await telnyxRequest(cfg.apiKey, 'PATCH', `/call_control_applications/${encodeURIComponent(cfg.appId)}`, appPatch, { fetch: fetchImpl });
  }
  if (Object.keys(connPatch).length) {
    await telnyxRequest(cfg.apiKey, 'PATCH', `/credential_connections/${encodeURIComponent(cfg.connectionId)}`, connPatch, { fetch: fetchImpl });
  }
  return { applied: changes.length > 0, changes };
}

// --- Phase 2: Call Control commands, client_state, and status mapping ---------------------

export const DEFAULT_TELNYX_VOICE = 'AWS.Polly.Joanna-Neural';
export const DEFAULT_TELNYX_LANGUAGE = 'en-US';

export function encodeClientState(data: Record<string, unknown>): string {
  return Buffer.from(JSON.stringify(data), 'utf8').toString('base64');
}

export function decodeClientState<T = Record<string, unknown>>(raw: unknown): T | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    return JSON.parse(Buffer.from(raw, 'base64').toString('utf8')) as T;
  } catch {
    return null;
  }
}

export function mapTelnyxHangupStatus(
  hangupCause: unknown,
  sipCause: unknown,
  wasAnswered: boolean,
  direction: 'in' | 'out',
): string {
  if (wasAnswered) return 'completed';
  const cause = String(hangupCause ?? '').toLowerCase();
  const sip = String(sipCause ?? '').trim();
  if (cause === 'user_busy' || cause === 'call_rejected' || sip === '486' || sip === '603') return 'busy';
  // A ring timeout also reports SIP 487; that is "no answer", not a cancelled call.
  if (cause === 'originator_cancel' || (sip === '487' && cause !== 'timeout')) return direction === 'in' ? 'missed' : 'canceled';
  if (cause === 'no_answer' || cause === 'timeout' || sip === '408' || sip === '480') return direction === 'in' ? 'missed' : 'no-answer';
  if (cause === 'normal_clearing') return direction === 'in' ? 'missed' : 'no-answer';
  return 'failed';
}

export function telnyxDial(
  apiKey: string,
  params: {
    connection_id: string;
    to: string;
    from: string;
    timeout_secs?: number;
    answering_machine_detection?: 'disabled' | 'detect' | 'detect_beep' | 'detect_words' | 'greeting_end';
    client_state?: string;
    custom_headers?: { name: string; value: string }[];
  },
  opts: TelnyxRequestOpts = {},
) {
  return telnyxRequest(apiKey, 'POST', '/calls', { timeout_secs: 30, ...params }, opts);
}

export function telnyxAnswer(apiKey: string, callControlId: string, clientState?: string, opts: TelnyxRequestOpts = {}) {
  return telnyxRequest(
    apiKey,
    'POST',
    `/calls/${encodeURIComponent(callControlId)}/actions/answer`,
    clientState ? { client_state: clientState } : {},
    opts,
  );
}

export function telnyxReject(apiKey: string, callControlId: string, cause: 'USER_BUSY' | 'CALL_REJECTED' = 'USER_BUSY', opts: TelnyxRequestOpts = {}) {
  return telnyxRequest(
    apiKey,
    'POST',
    `/calls/${encodeURIComponent(callControlId)}/actions/reject`,
    { cause },
    opts,
  );
}

export function telnyxTranscriptionStart(
  apiKey: string,
  callControlId: string,
  params: { language?: string; transcription_tracks?: 'inbound' | 'outbound' | 'both' } = {},
  opts: TelnyxRequestOpts = {},
) {
  return telnyxRequest(
    apiKey,
    'POST',
    `/calls/${encodeURIComponent(callControlId)}/actions/transcription_start`,
    { language: 'en', transcription_tracks: 'inbound', ...params },
    opts,
  );
}

export function telnyxHangup(apiKey: string, callControlId: string, opts: TelnyxRequestOpts = {}) {
  return telnyxRequest(apiKey, 'POST', `/calls/${encodeURIComponent(callControlId)}/actions/hangup`, {}, opts);
}

export function telnyxBridge(apiKey: string, callControlId: string, targetCallControlId: string, clientState?: string, opts: TelnyxRequestOpts = {}) {
  return telnyxRequest(
    apiKey,
    'POST',
    `/calls/${encodeURIComponent(callControlId)}/actions/bridge`,
    { call_control_id: targetCallControlId, ...(clientState ? { client_state: clientState } : {}) },
    opts,
  );
}

export function telnyxSpeak(
  apiKey: string,
  callControlId: string,
  payload: string,
  speakOpts: { voice?: string; language?: string; clientState?: string } = {},
  opts: TelnyxRequestOpts = {},
) {
  return telnyxRequest(
    apiKey,
    'POST',
    `/calls/${encodeURIComponent(callControlId)}/actions/speak`,
    {
      payload: spoken(payload),
      voice: speakOpts.voice || DEFAULT_TELNYX_VOICE,
      language: speakOpts.language || DEFAULT_TELNYX_LANGUAGE,
      ...(speakOpts.clientState ? { client_state: speakOpts.clientState } : {}),
    },
    opts,
  );
}

export function telnyxRecordStart(
  apiKey: string,
  callControlId: string,
  recOpts: { format?: 'wav' | 'mp3'; channels?: 'dual' | 'single'; play_beep?: boolean; max_length?: number; trim?: 'trim-silence' } = {},
  opts: TelnyxRequestOpts = {},
) {
  return telnyxRequest(
    apiKey,
    'POST',
    `/calls/${encodeURIComponent(callControlId)}/actions/record_start`,
    {
      format: recOpts.format ?? 'wav',
      channels: recOpts.channels ?? 'dual',
      ...(recOpts.play_beep !== undefined ? { play_beep: recOpts.play_beep } : {}),
      ...(recOpts.max_length !== undefined ? { max_length: recOpts.max_length } : {}),
      ...(recOpts.trim ? { trim: recOpts.trim } : {}),
    },
    opts,
  );
}

export function telnyxGatherUsingSpeak(
  apiKey: string,
  callControlId: string,
  payload: string,
  gatherOpts: { valid_digits?: string; minimum_digits?: number; maximum_digits?: number; timeout_secs?: number; voice?: string; language?: string; clientState?: string } = {},
  opts: TelnyxRequestOpts = {},
) {
  return telnyxRequest(
    apiKey,
    'POST',
    `/calls/${encodeURIComponent(callControlId)}/actions/gather_using_speak`,
    {
      payload,
      voice: gatherOpts.voice || DEFAULT_TELNYX_VOICE,
      language: gatherOpts.language || DEFAULT_TELNYX_LANGUAGE,
      valid_digits: gatherOpts.valid_digits ?? '1',
      minimum_digits: gatherOpts.minimum_digits ?? 1,
      maximum_digits: gatherOpts.maximum_digits ?? 1,
      timeout_secs: gatherOpts.timeout_secs ?? 10,
      ...(gatherOpts.clientState ? { client_state: gatherOpts.clientState } : {}),
    },
    opts,
  );
}

export async function telnyxCreateCredential(
  apiKey: string,
  params: { connection_id: string; name: string; tag?: string; expires_at?: string },
  opts: TelnyxRequestOpts = {},
): Promise<{ id: string; sip_username: string; expires_at: string }> {
  const res = await telnyxRequest(apiKey, 'POST', '/telephony_credentials', params, opts);
  const d = res?.data ?? {};
  if (!d.id || !d.sip_username) throw new Error('Telnyx: failed to create telephony credential');
  return { id: String(d.id), sip_username: String(d.sip_username), expires_at: String(d.expires_at ?? params.expires_at ?? '') };
}

export async function telnyxMintToken(apiKey: string, credentialId: string, opts: TelnyxRequestOpts = {}): Promise<string> {
  if (!apiKey) throw new Error('Telnyx: API Key is not configured');
  const fetchImpl = opts.fetch ?? fetch;
  const res = await fetchImpl(`https://api.telnyx.com/v2/telephony_credentials/${encodeURIComponent(credentialId)}/token`, {
    method: 'POST',
    headers: { authorization: `Bearer ${apiKey}` },
    signal: AbortSignal.timeout(opts.timeoutMs ?? 15_000),
  });
  const text = (await res.text()).trim();
  if (!res.ok) throw new Error(`Telnyx: token mint failed (HTTP ${res.status}): ${text.slice(0, 160)}`);
  return text;
}

export function telnyxDeleteCredential(apiKey: string, credentialId: string, opts: TelnyxRequestOpts = {}) {
  return telnyxRequest(apiKey, 'DELETE', `/telephony_credentials/${encodeURIComponent(credentialId)}`, undefined, opts);
}

export async function telnyxGetRecording(apiKey: string, recordingId: string, opts: TelnyxRequestOpts = {}) {
  const res = await telnyxRequest(apiKey, 'GET', `/recordings/${encodeURIComponent(recordingId)}`, undefined, opts);
  return res?.data ?? null;
}

export async function telnyxListRecordings(
  apiKey: string,
  filter: { callSessionId?: string; callControlId?: string },
  opts: TelnyxRequestOpts = {},
): Promise<any[]> {
  const qs = new URLSearchParams();
  if (filter.callSessionId) qs.set('filter[call_session_id]', filter.callSessionId);
  if (filter.callControlId) qs.set('filter[call_control_id]', filter.callControlId);
  const res = await telnyxRequest(apiKey, 'GET', `/recordings?${qs.toString()}`, undefined, opts);
  return Array.isArray(res?.data) ? res.data : [];
}

export function telnyxDeleteRecording(apiKey: string, recordingId: string, opts: TelnyxRequestOpts = {}) {
  return telnyxRequest(apiKey, 'DELETE', `/recordings/${encodeURIComponent(recordingId)}`, undefined, opts);
}

export function telnyxTransfer(
  apiKey: string,
  callControlId: string,
  params: { to: string; from?: string; timeout_secs?: number; client_state?: string },
  opts: TelnyxRequestOpts = {},
) {
  return telnyxRequest(apiKey, 'POST', `/calls/${encodeURIComponent(callControlId)}/actions/transfer`, params, opts);
}

export function telnyxPlaybackStart(
  apiKey: string,
  callControlId: string,
  params: { audio_url: string; overlay?: boolean; client_state?: string },
  opts: TelnyxRequestOpts = {},
) {
  return telnyxRequest(apiKey, 'POST', `/calls/${encodeURIComponent(callControlId)}/actions/playback_start`, params, opts);
}

export interface TelnyxSegment {
  start: number;
  end: number;
  text: string;
}

/** Transcribe one audio track with timestamps (`verbose_json`) so Agent and Contact tracks can be interleaved. */
export async function telnyxTranscribeSegments(
  apiKey: string,
  audio: Buffer,
  filename: string,
  mime: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ text: string; segments: TelnyxSegment[] }> {
  const form = new FormData();
  form.append('model', 'openai/whisper-large-v3-turbo');
  form.append('response_format', 'verbose_json');
  form.append('file', new Blob([new Uint8Array(audio)], { type: mime }), filename);
  const res = await fetchImpl('https://api.telnyx.com/v2/ai/audio/transcriptions', {
    method: 'POST',
    headers: { authorization: `Bearer ${apiKey}` },
    body: form,
    signal: AbortSignal.timeout(120_000),
  });
  const raw = await res.text();
  if (!res.ok) throw new Error(`Telnyx STT HTTP ${res.status}: ${raw.slice(0, 200)}`);
  const j = JSON.parse(raw);
  const text = String(j?.text ?? '').trim();
  const rawSegs = Array.isArray(j?.segments) ? j.segments : [];
  const segments: TelnyxSegment[] = rawSegs
    .map((s: any) => ({ start: Number(s?.start) || 0, end: Number(s?.end) || 0, text: String(s?.text ?? '').trim() }))
    .filter((s: TelnyxSegment) => s.text.length > 0);
  return { text, segments };
}

/** Interleave Agent (local) and Contact (remote) transcript segments chronologically with speaker labels. */
export function mergeSpeakerTranscripts(
  agent: { text: string; segments: TelnyxSegment[] },
  contact: { text: string; segments: TelnyxSegment[] },
  labels: { agent: string; contact: string } = { agent: 'Agent', contact: 'Caller' },
): string {
  const tagged = [
    ...(agent.segments.length ? agent.segments : agent.text ? [{ start: 0, end: 0, text: agent.text }] : []).map((s) => ({ ...s, who: labels.agent })),
    ...(contact.segments.length ? contact.segments : contact.text ? [{ start: 0, end: 0, text: contact.text }] : []).map((s) => ({ ...s, who: labels.contact })),
  ].sort((a, b) => a.start - b.start);
  if (!tagged.length) return '';
  const merged: { who: string; text: string }[] = [];
  for (const s of tagged) {
    const prev = merged[merged.length - 1];
    if (prev && prev.who === s.who) prev.text = `${prev.text} ${s.text}`.trim();
    else merged.push({ who: s.who, text: s.text });
  }
  return merged.map((m) => `${m.who}: ${m.text}`).join('\n');
}
