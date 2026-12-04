/**
 * Telnyx Voice API (Call Control) client, connection checker, and portal settings applier.
 * Pure functions + fetch injection so unit tests run without network access.
 */

export const TELNYX_PUBLIC_KEY_RE = /^[A-Za-z0-9+/]{42,44}={0,2}$/;
export const TELNYX_ID_RE = /^[\w-]{6,100}$/;

export interface TelnyxRequestOpts {
  fetch?: typeof fetch;
  commandId?: string;
  timeoutMs?: number;
}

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
  const res = await fetchImpl(`https://api.telnyx.com/v2${path}`, {
    method,
    headers: {
      authorization: `Bearer ${apiKey}`,
      ...(payload !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    ...(payload !== undefined ? { body: JSON.stringify(payload) } : {}),
    signal: AbortSignal.timeout(opts.timeoutMs ?? 15_000),
  });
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
    throw new Error(`Telnyx: ${msg}`);
  }
  return json as T;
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
