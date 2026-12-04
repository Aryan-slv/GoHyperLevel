import type { App, Module } from '../core/app.js';
import { parseJson } from '../core/db.js';
import { HttpError, bad, notFound } from '../core/http.js';
import { render } from '../core/template.js';
import { id, normalizePhone, now } from '../core/util.js';
import { upsertContact } from '../services/contacts.js';
import { verifyTelnyx } from '../services/sms-providers.js';
import {
  decodeClientState,
  encodeClientState,
  mapTelnyxHangupStatus,
  telnyxAnswer,
  telnyxBridge,
  telnyxDial,
  telnyxGatherUsingSpeak,
  telnyxHangup,
  telnyxRecordStart,
  telnyxReject,
  telnyxSpeak,
} from '../services/telnyx-voice.js';
import { isOpen } from '../services/twilio.js';
import { finalizeCall, isOwnNumber, syncMessage, telephonyConfig } from './telephony.js';

export const DEFAULT_TELNYX_GREETING =
  'Hello, you have reached {{location.name}}. No one is available right now. Please leave your name and number after the tone and we will call you back.';
export const DEFAULT_TELNYX_NOTICE = 'This call is being recorded for quality assurance.';

interface LegRow {
  id: string;
  call_id: string | null;
  location_id: string;
  call_control_id: string;
  call_session_id: string;
  role: string;
  state: string;
  target: string;
  cancelled_by_us: number;
  created_at: string;
  updated_at: string;
}

const ANON_RE = /^(anonymous|private|restricted|withheld|unknown|unavailable|blocked)$/i;

function cleanInboundFrom(raw: unknown, defaultCountry: string): string {
  const s = String(raw ?? '').trim();
  if (!s || ANON_RE.test(s)) return '';
  const n = normalizePhone(s, defaultCountry);
  return /^\+\d{6,15}$/.test(n) ? n : '';
}

function durationSecs(call: Record<string, any>, p: Record<string, any>): number {
  if (!call.answered) return 0;
  if (p.start_time && p.end_time && call.answered_at) {
    const a = Date.parse(call.answered_at);
    const b = Date.parse(String(p.end_time));
    if (Number.isFinite(a) && Number.isFinite(b) && b >= a) return Math.round((b - a) / 1000);
  }
  if (call.answered_at) {
    const a = Date.parse(call.answered_at);
    if (Number.isFinite(a)) return Math.max(0, Math.round((Date.now() - a) / 1000));
  }
  return Math.max(0, Number(call.duration) || 0);
}

async function cancelOtherLegs(app: App, callId: string, exceptLegId: string, apiKey: string, fetchImpl: typeof fetch) {
  const at = now();
  const others = app.db.all<LegRow>('SELECT * FROM telnyx_call_legs WHERE call_id = ? AND id != ? AND state != ?', callId, exceptLegId, 'ended');
  for (const o of others) {
    app.db.run('UPDATE telnyx_call_legs SET cancelled_by_us = 1, state = ?, updated_at = ? WHERE id = ?', 'ended', at, o.id);
    if (apiKey) {
      await telnyxHangup(apiKey, o.call_control_id, { fetch: fetchImpl, commandId: `${o.call_control_id}:cancel` }).catch(() => undefined);
    }
  }
}

async function startTelnyxVoicemail(
  app: App,
  locationId: string,
  call: Record<string, any>,
  customerCcid: string,
  reason: string,
  fetchImpl: typeof fetch,
) {
  const cfg = telephonyConfig(app, locationId);
  const at = now();
  if (!cfg.s.voicemail) {
    if (cfg.telnyx.apiKey) {
      await telnyxReject(cfg.telnyx.apiKey, customerCcid, 'USER_BUSY', { fetch: fetchImpl, commandId: `${customerCcid}:reject-missed` }).catch(() =>
        telnyxHangup(cfg.telnyx.apiKey, customerCcid, { fetch: fetchImpl, commandId: `${customerCcid}:hangup-missed` }).catch(() => undefined),
      );
    }
    finalizeCall(app, call, 'missed', { reason });
    return;
  }
  app.db.run('UPDATE calls SET route_kind = ?, reason = ?, updated_at = ? WHERE id = ? AND ended_at IS NULL', 'voicemail', reason, at, call.id);
  if (cfg.telnyx.apiKey) {
    await telnyxAnswer(cfg.telnyx.apiKey, customerCcid, encodeClientState({ kind: 'in_vm_answer', callId: call.id }), {
      fetch: fetchImpl,
      commandId: `${customerCcid}:vm-answer`,
    }).catch(() => undefined);
  }
}

async function claimInboundWinner(
  app: App,
  locationId: string,
  callId: string,
  winnerLeg: LegRow,
  userId: string | null,
  fetchImpl: typeof fetch,
) {
  const at = now();
  const claimed = app.db.run(
    'UPDATE calls SET answered = 1, answered_at = ?, status = ?, user_id = COALESCE(user_id, ?), updated_at = ? WHERE id = ? AND answered = 0 AND ended_at IS NULL',
    at,
    'in-progress',
    userId,
    at,
    callId,
  ).changes;
  const cfg = telephonyConfig(app, locationId);
  if (!claimed) {
    app.db.run('UPDATE telnyx_call_legs SET cancelled_by_us = 1, state = ?, updated_at = ? WHERE id = ?', 'ended', at, winnerLeg.id);
    if (cfg.telnyx.apiKey) {
      await telnyxHangup(cfg.telnyx.apiKey, winnerLeg.call_control_id, { fetch: fetchImpl, commandId: `${winnerLeg.call_control_id}:loser` }).catch(() => undefined);
    }
    return;
  }
  const customerLeg = app.db.get<LegRow>('SELECT * FROM telnyx_call_legs WHERE call_id = ? AND role = ?', callId, 'customer');
  await cancelOtherLegs(app, callId, winnerLeg.id, cfg.telnyx.apiKey, fetchImpl);
  // Ensure customer leg isn't cancelled
  if (customerLeg && cfg.telnyx.apiKey) {
    app.db.run('UPDATE telnyx_call_legs SET cancelled_by_us = 0, state = ?, updated_at = ? WHERE id = ?', 'ringing', at, customerLeg.id);
    await telnyxAnswer(
      cfg.telnyx.apiKey,
      customerLeg.call_control_id,
      encodeClientState({ kind: 'in_caller_answer', callId, winnerCcid: winnerLeg.call_control_id }),
      { fetch: fetchImpl, commandId: `${customerLeg.call_control_id}:answer` },
    ).catch(() => undefined);
  }
}

export async function processTelnyxEvent(app: App, locationId: string, ev: any): Promise<void> {
  const { db } = app;
  const type = String(ev?.event_type ?? '');
  const p = (ev?.payload ?? {}) as Record<string, any>;
  const ccid = String(p.call_control_id ?? '');
  if (!ccid) return;

  const cfg = telephonyConfig(app, locationId);
  const telnyxFetch = (): typeof fetch => (app.services as any).telnyxFetch ?? fetch;
  const tag = decodeClientState<Record<string, any>>(p.client_state);
  const leg = db.get<LegRow>('SELECT * FROM telnyx_call_legs WHERE call_control_id = ?', ccid);
  const at = now();

  if (type === 'call.initiated') {
    if (leg) return;

    const dir = String(p.direction ?? '');
    const connId = String(p.connection_id ?? '');
    const sessionId = String(p.call_session_id ?? '');

    if (tag?.kind === 'test_call') {
      db.insert('telnyx_call_legs', {
        id: id(),
        call_id: null,
        location_id: locationId,
        call_control_id: ccid,
        call_session_id: sessionId,
        role: 'test',
        state: 'initiated',
        target: String(p.to ?? ''),
        cancelled_by_us: 0,
        created_at: at,
        updated_at: at,
      });
      return;
    }

    // Incoming PSTN call on the Voice API Application (ignore Credential Connection incoming SIP legs).
    if (dir === 'incoming' && (!cfg.telnyx.appId || connId === cfg.telnyx.appId)) {
      const from = cleanInboundFrom(p.from, cfg.defaultCountry);
      const to = normalizePhone(String(p.to ?? ''), cfg.defaultCountry);
      const isOwn = !!from && isOwnNumber(app, locationId, from);
      const contact = from && !isOwn ? upsertContact(app, locationId, { phone: from }, { source: 'Phone' }).contact : undefined;
      const numRow = to
        ? db.get<{ route_kind: string; route_id: string }>(`SELECT route_kind, route_id FROM phone_numbers WHERE location_id = ? AND number = ? AND status = 'active'`, locationId, to)
        : undefined;
      const routeKind = numRow?.route_kind || 'default';
      const routeId = numRow?.route_id || '';

      const callId = id();
      const sid = `telnyx:${sessionId || ccid}`;
      db.insert('calls', {
        id: callId,
        location_id: locationId,
        contact_id: contact?.id ?? null,
        sid,
        direction: 'in',
        from_number: from,
        to_number: to,
        status: 'ringing',
        route_kind: routeKind,
        route_id: routeId,
        voicemail_box: routeKind === 'voicemail' ? routeId : '',
        answered: 0,
        duration: 0,
        started_at: at,
        updated_at: at,
      });
      db.insert('telnyx_call_legs', {
        id: id(),
        call_id: callId,
        location_id: locationId,
        call_control_id: ccid,
        call_session_id: sessionId,
        role: 'customer',
        state: 'ringing',
        target: to,
        cancelled_by_us: 0,
        created_at: at,
        updated_at: at,
      });
      const callRow = db.get<Record<string, any>>('SELECT * FROM calls WHERE id = ?', callId)!;
      syncMessage(app, callRow);

      // Route: direct to voicemail
      if (routeKind === 'voicemail') {
        await startTelnyxVoicemail(app, locationId, callRow, ccid, 'voicemail', telnyxFetch());
        return;
      }

      // Check business hours for default route
      const loc = app.location(locationId);
      const open = isOpen(cfg.s.hours_mode, cfg.s.hours, loc?.timezone || 'America/New_York');
      if (routeKind === 'default' && !open) {
        await startTelnyxVoicemail(app, locationId, callRow, ccid, 'closed', telnyxFetch());
        return;
      }

      // Build ring targets: browsers and/or forward numbers
      const phoneCfg = parseJson(db.get('SELECT data FROM phone_settings WHERE location_id = ?', locationId), ['data']);
      const phoneEnabled = !!phoneCfg?.data?.enabled;
      const incomingMode = String(phoneCfg?.data?.incoming ?? 'parallel');
      const browserTargetsProvider = (app.services as any).telnyxBrowserTargets as
        | ((locId: string, onlyUserId?: string) => { sipUri: string; userId: string }[])
        | undefined;

      const browserTargets =
        phoneEnabled && incomingMode !== 'off' && browserTargetsProvider
          ? browserTargetsProvider(locationId, routeKind === 'user' ? routeId : undefined)
          : [];
      const forwardTargets: string[] =
        routeKind === 'forward' && routeId
          ? [routeId]
          : routeKind === 'default' && incomingMode !== 'browser_only'
            ? cfg.forward
            : [];

      if (!browserTargets.length && !forwardTargets.length) {
        await startTelnyxVoicemail(app, locationId, callRow, ccid, 'no_targets', telnyxFetch());
        return;
      }

      const callerIdForForward = cfg.numbers[0] || to;
      const ringTimeout = Math.max(5, Math.min(60, cfg.s.ring_timeout || 25));

      for (const bt of browserTargets) {
        if (!cfg.telnyx.apiKey || !cfg.telnyx.appId) break;
        const dialRes = await telnyxDial(
          cfg.telnyx.apiKey,
          {
            connection_id: cfg.telnyx.appId,
            to: bt.sipUri,
            from: from || callerIdForForward,
            timeout_secs: ringTimeout,
            custom_headers: [{ name: 'X-Call-Id', value: callId }],
            client_state: encodeClientState({ kind: 'in_agent', callId, isForward: false, userId: bt.userId }),
          },
          { fetch: telnyxFetch(), commandId: `${callId}:dial:${bt.userId}` },
        ).catch(() => null);
        const legCcid = String(dialRes?.data?.call_control_id ?? '');
        if (legCcid) {
          db.insert('telnyx_call_legs', {
            id: id(),
            call_id: callId,
            location_id: locationId,
            call_control_id: legCcid,
            call_session_id: String(dialRes?.data?.call_session_id ?? ''),
            role: 'agent',
            state: 'ringing',
            target: bt.sipUri,
            cancelled_by_us: 0,
            created_at: at,
            updated_at: at,
          });
        }
      }

      for (const fwd of forwardTargets) {
        if (!cfg.telnyx.apiKey || !cfg.telnyx.appId) break;
        const dialRes = await telnyxDial(
          cfg.telnyx.apiKey,
          {
            connection_id: cfg.telnyx.appId,
            to: fwd,
            from: callerIdForForward,
            timeout_secs: ringTimeout,
            client_state: encodeClientState({ kind: 'in_agent', callId, isForward: true }),
          },
          { fetch: telnyxFetch(), commandId: `${callId}:dial:${fwd}` },
        ).catch(() => null);
        const legCcid = String(dialRes?.data?.call_control_id ?? '');
        if (legCcid) {
          db.insert('telnyx_call_legs', {
            id: id(),
            call_id: callId,
            location_id: locationId,
            call_control_id: legCcid,
            call_session_id: String(dialRes?.data?.call_session_id ?? ''),
            role: 'forward',
            state: 'ringing',
            target: fwd,
            cancelled_by_us: 0,
            created_at: at,
            updated_at: at,
          });
        }
      }
      return;
    }

    // Outgoing parked browser call or linked leg (Phase 7 consumes intent; record leg now).
    db.insert('telnyx_call_legs', {
      id: id(),
      call_id: tag?.callId ? String(tag.callId) : null,
      location_id: locationId,
      call_control_id: ccid,
      call_session_id: sessionId,
      role: String(tag?.role ?? (p.state === 'parked' ? 'agent' : 'customer')),
      state: p.state === 'parked' ? 'parked' : 'initiated',
      target: String(p.to ?? ''),
      cancelled_by_us: 0,
      created_at: at,
      updated_at: at,
    });
    return;
  }

  if (type === 'call.answered') {
    if (leg?.state === 'ended') return;
    if (leg) db.run('UPDATE telnyx_call_legs SET state = ?, updated_at = ? WHERE id = ?', 'answered', at, leg.id);

    if (tag?.kind === 'test_call' && cfg.telnyx.apiKey) {
      const locName = String(tag.locationName || app.location(locationId)?.name || 'your account');
      const numSpoken = (cfg.numbers[0] || '').split('').join(' ');
      await telnyxSpeak(
        cfg.telnyx.apiKey,
        ccid,
        `Hello! Telephony for ${locName} is set up. Calls to ${numSpoken || 'your number'} are reaching you.`,
        { clientState: encodeClientState({ kind: 'test_call_speak' }) },
        { fetch: telnyxFetch(), commandId: `${ccid}:test-speak` },
      ).catch(() => undefined);
      return;
    }

    if (tag?.kind === 'in_agent' && leg && tag.callId) {
      if (tag.isForward) {
        await telnyxGatherUsingSpeak(
          cfg.telnyx.apiKey,
          ccid,
          'Press 1 to accept this incoming call.',
          { valid_digits: '1', minimum_digits: 1, maximum_digits: 1, timeout_secs: 10, clientState: encodeClientState({ kind: 'in_forward_confirm', callId: tag.callId }) },
          { fetch: telnyxFetch(), commandId: `${ccid}:fwd-gather` },
        ).catch(() => undefined);
      } else {
        await claimInboundWinner(app, locationId, String(tag.callId), leg, tag.userId ? String(tag.userId) : null, telnyxFetch());
      }
      return;
    }

    if (tag?.kind === 'in_caller_answer' && tag.callId && tag.winnerCcid) {
      if (cfg.s.record_inbound && cfg.s.record_announce) {
        const notice = cfg.s.record_announce_text.trim() || DEFAULT_TELNYX_NOTICE;
        await telnyxSpeak(
          cfg.telnyx.apiKey,
          ccid,
          notice,
          { clientState: encodeClientState({ kind: 'in_notice', callId: tag.callId, winnerCcid: tag.winnerCcid }) },
          { fetch: telnyxFetch(), commandId: `${ccid}:in-notice` },
        ).catch(() => undefined);
      } else {
        await telnyxBridge(cfg.telnyx.apiKey, ccid, String(tag.winnerCcid), encodeClientState({ kind: 'in_bridged', callId: tag.callId }), {
          fetch: telnyxFetch(),
          commandId: `${ccid}:in-bridge`,
        }).catch(() => undefined);
      }
      return;
    }

    if (tag?.kind === 'in_vm_answer' && tag.callId) {
      const loc = app.location(locationId);
      const tpl = cfg.s.greeting.trim() || DEFAULT_TELNYX_GREETING;
      const greeting = render(tpl, { location: { name: loc?.name ?? '' } });
      await telnyxSpeak(
        cfg.telnyx.apiKey,
        ccid,
        greeting,
        { clientState: encodeClientState({ kind: 'in_vm_greet', callId: tag.callId }) },
        { fetch: telnyxFetch(), commandId: `${ccid}:vm-greet` },
      ).catch(() => undefined);
      return;
    }

    if (leg?.call_id) {
      const call = db.get<Record<string, any>>('SELECT * FROM calls WHERE id = ?', leg.call_id);
      if (call && !call.ended_at && !call.answered) {
        db.run('UPDATE calls SET answered = 1, answered_at = ?, status = ?, updated_at = ? WHERE id = ? AND ended_at IS NULL', at, 'in-progress', at, call.id);
        const updated = db.get<Record<string, any>>('SELECT * FROM calls WHERE id = ?', call.id);
        if (updated) syncMessage(app, updated);
      }
    }
    return;
  }

  if (type === 'call.gather.ended') {
    if (leg?.state === 'ended') return;
    if (tag?.kind === 'in_forward_confirm' && leg && tag.callId) {
      if (String(p.digits ?? '') === '1') {
        await claimInboundWinner(app, locationId, String(tag.callId), leg, null, telnyxFetch());
      } else {
        db.run('UPDATE telnyx_call_legs SET state = ?, updated_at = ? WHERE id = ?', 'ended', at, leg.id);
        await telnyxHangup(cfg.telnyx.apiKey, ccid, { fetch: telnyxFetch(), commandId: `${ccid}:fwd-decline` }).catch(() => undefined);
      }
    }
    return;
  }

  if (type === 'call.speak.ended') {
    if (leg?.state === 'ended') return;
    if (tag?.kind === 'test_call_speak' && cfg.telnyx.apiKey) {
      await telnyxHangup(cfg.telnyx.apiKey, ccid, { fetch: telnyxFetch(), commandId: `${ccid}:test-hangup` }).catch(() => undefined);
    } else if (tag?.kind === 'in_notice' && tag.winnerCcid && cfg.telnyx.apiKey) {
      if (String(p.status ?? '') === 'completed') {
        await telnyxBridge(cfg.telnyx.apiKey, ccid, String(tag.winnerCcid), encodeClientState({ kind: 'in_bridged', callId: tag.callId }), {
          fetch: telnyxFetch(),
          commandId: `${ccid}:in-bridge`,
        }).catch(() => undefined);
      }
    } else if (tag?.kind === 'in_vm_greet' && tag.callId && cfg.telnyx.apiKey) {
      db.run('UPDATE calls SET answered_at = COALESCE(answered_at, ?), updated_at = ? WHERE id = ?', at, at, String(tag.callId));
      await telnyxRecordStart(
        cfg.telnyx.apiKey,
        ccid,
        { format: 'wav', channels: 'dual', play_beep: true, max_length: cfg.s.max_length || 120 },
        { fetch: telnyxFetch(), commandId: `${ccid}:vm-rec` },
      ).catch(() => undefined);
    }
    return;
  }

  if (type === 'call.bridged') {
    if (leg?.state === 'ended') return;
    if (leg) db.run('UPDATE telnyx_call_legs SET state = ?, updated_at = ? WHERE id = ?', 'bridged', at, leg.id);
    if (leg?.call_id) {
      const call = db.get<Record<string, any>>('SELECT * FROM calls WHERE id = ?', leg.call_id);
      if (call && !call.ended_at) {
        if (!call.answered) {
          db.run('UPDATE calls SET answered = 1, answered_at = ?, status = ?, updated_at = ? WHERE id = ? AND ended_at IS NULL', at, 'in-progress', at, call.id);
        }
        if (call.direction === 'in' && cfg.s.record_inbound && cfg.telnyx.apiKey && leg.role === 'customer') {
          await telnyxRecordStart(cfg.telnyx.apiKey, ccid, { format: 'wav', channels: 'dual' }, { fetch: telnyxFetch(), commandId: `${call.id}:rec` }).catch(() => undefined);
        }
      }
    }
    return;
  }

  if (type === 'call.hangup') {
    if (!leg) {
      db.insert('telnyx_call_legs', {
        id: id(),
        call_id: tag?.callId ? String(tag.callId) : null,
        location_id: locationId,
        call_control_id: ccid,
        call_session_id: String(p.call_session_id ?? ''),
        role: String(tag?.role ?? 'customer'),
        state: 'ended',
        target: String(p.to ?? ''),
        cancelled_by_us: 0,
        created_at: at,
        updated_at: at,
      });
      return;
    }
    if (leg.state === 'ended') return;
    db.run('UPDATE telnyx_call_legs SET state = ?, updated_at = ? WHERE id = ?', 'ended', at, leg.id);

    if (leg.cancelled_by_us || !leg.call_id) return;
    const call = db.get<Record<string, any>>('SELECT * FROM calls WHERE id = ?', leg.call_id);
    if (!call || call.ended_at) return;

    // An unanswered agent/forward leg ended: only fall back to voicemail if NO other ringing agent legs remain.
    if (!call.answered && (leg.role === 'agent' || leg.role === 'forward')) {
      const remaining = db.get<{ c: number }>(
        `SELECT COUNT(*) AS c FROM telnyx_call_legs WHERE call_id = ? AND role IN ('agent', 'forward') AND state IN ('initiated', 'ringing', 'answered')`,
        call.id,
      )?.c ?? 0;
      if (remaining > 0) return;
      const customerLeg = db.get<LegRow>('SELECT * FROM telnyx_call_legs WHERE call_id = ? AND role = ? AND state != ?', call.id, 'customer', 'ended');
      if (customerLeg) {
        await startTelnyxVoicemail(app, locationId, call, customerLeg.call_control_id, 'no-answer', telnyxFetch());
      } else {
        finalizeCall(app, call, 'missed', { reason: 'no-answer' });
      }
      return;
    }

    await cancelOtherLegs(app, call.id, leg.id, cfg.telnyx.apiKey, telnyxFetch());

    if (call.direction === 'in' && call.route_kind === 'voicemail' && !call.answered) {
      finalizeCall(app, call, 'voicemail', { duration: durationSecs(call, p), reason: call.reason || 'voicemail' });
      if (call.contact_id) {
        db.insert('tasks', {
          id: id(),
          location_id: locationId,
          contact_id: call.contact_id,
          title: `Voicemail callback: ${call.from_number || 'Caller'}`,
          due_at: new Date(Date.now() + 3600_000).toISOString(),
          done: 0,
          created_at: at,
        });
      }
      return;
    }

    const status = mapTelnyxHangupStatus(p.hangup_cause, p.sip_hangup_cause, !!call.answered, call.direction === 'in' ? 'in' : 'out');
    finalizeCall(app, call, status, { duration: durationSecs(call, p) });
  }
}

export const telnyxVoiceModule: Module = {
  name: 'telnyx-voice',
  migrations: [
    [
      '001-telnyx-voice',
      `
      CREATE TABLE telnyx_call_legs (
        id TEXT PRIMARY KEY,
        call_id TEXT REFERENCES calls(id) ON DELETE CASCADE,
        location_id TEXT NOT NULL REFERENCES locations(id) ON DELETE CASCADE,
        call_control_id TEXT NOT NULL UNIQUE,
        call_session_id TEXT NOT NULL DEFAULT '',
        role TEXT NOT NULL,
        state TEXT NOT NULL DEFAULT 'initiated',
        target TEXT NOT NULL DEFAULT '',
        cancelled_by_us INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX telnyx_legs_call ON telnyx_call_legs(call_id, created_at);
      CREATE TABLE telnyx_webhook_events (
        id TEXT PRIMARY KEY,
        location_id TEXT NOT NULL,
        event_type TEXT NOT NULL,
        received_at TEXT NOT NULL
      );
      `,
    ],
  ],
  register(app) {
    const { db, router } = app;
    let tail = Promise.resolve();
    (app.services as any).telnyxDrain = () => tail;

    router.post('/hooks/telnyx/call-control/:loc', 'public', (ctx) => {
      const loc = app.location(ctx.params.loc);
      if (!loc) throw notFound('Location not found');

      const cfg = telephonyConfig(app, loc.id);
      const ts = ctx.req.headers['telnyx-timestamp'];
      const sig = ctx.req.headers['telnyx-signature-ed25519'];
      if (
        !verifyTelnyx(
          Array.isArray(ts) ? ts[0] : String(ts ?? ''),
          ctx.rawBody,
          Array.isArray(sig) ? sig[0] : String(sig ?? ''),
          cfg.telnyx.publicKey,
        )
      ) {
        throw new HttpError(401, 'Invalid Telnyx webhook signature');
      }

      const ev = ctx.body?.data;
      if (!ev?.id || !ev?.event_type) throw bad('Malformed Telnyx webhook payload');

      const inserted = db.run(
        'INSERT OR IGNORE INTO telnyx_webhook_events (id, location_id, event_type, received_at) VALUES (?, ?, ?, ?)',
        String(ev.id),
        loc.id,
        String(ev.event_type),
        now(),
      ).changes;
      if (!inserted) return { ok: true, duplicate: true };

      tail = tail.then(() => processTelnyxEvent(app, loc.id, ev)).catch((e) => console.warn('[telnyx-voice] event error:', (e as Error).message));
      return { ok: true };
    });
  },
};
