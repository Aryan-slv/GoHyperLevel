import type { App, Module } from '../core/app.js';
import { parseJson } from '../core/db.js';
import { HttpError, bad, notFound, str } from '../core/http.js';
import { render } from '../core/template.js';
import { id, normalizePhone, now } from '../core/util.js';
import { getContact, upsertContact } from '../services/contacts.js';
import { verifyTelnyx } from '../services/sms-providers.js';
import { processTelnyxRecordingJob, runTelnyxRecordingSweep } from '../services/telnyx-recordings.js';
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
import { E164, isOpen } from '../services/twilio.js';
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

      // Check business hours & run inbound attribution hooks (DNI / tracking numbers)
      const loc = app.location(locationId);
      const open = isOpen(cfg.s.hours_mode, cfg.s.hours, loc?.timezone || 'America/New_York');
      if (loc) {
        for (const fn of (app.services.callInbound ?? []) as ((i: any) => void)[]) {
          try {
            fn({ loc, call: callRow, cfg, open, params: p });
          } catch {
            /* best effort */
          }
        }
      }

      // Route: direct to voicemail
      if (routeKind === 'voicemail') {
        await startTelnyxVoicemail(app, locationId, callRow, ccid, 'voicemail', telnyxFetch());
        return;
      }

      // Route: IVR or ring group / queue
      const customHandler = (app.services as any).telnyxRouteHandlers?.[routeKind];
      if (customHandler) {
        const handled = await customHandler({ locationId, call: callRow, ccid, routeId, cfg, open, fetchImpl: telnyxFetch() });
        if (handled) return;
      }

      if (routeKind === 'default') {
        const aiHandled = await (app.services as any).telnyxVoiceAgent?.({
          stage: 'inbound',
          loc: app.location(locationId),
          call: callRow,
          ccid,
          open,
          fetchImpl: telnyxFetch(),
        });
        if (aiHandled) return;
      }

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

    // Outgoing parked browser call -> consume one-time intent and dial contact.
    if (dir === 'outgoing' && p.state === 'parked') {
      const sipUser = String(p.sip_user ?? '').trim();
      const dest = normalizePhone(String(p.to ?? ''), cfg.defaultCountry);
      const existingConsumed = db.get<{ id: string }>('SELECT id FROM telnyx_call_intents WHERE consumed_by = ?', ccid);
      if (existingConsumed) return; // Retried call.initiated for an already-consumed intent

      const intent = sipUser && dest
        ? db.get<{ id: string; user_id: string; caller_id: string; contact_id: string | null; dialer_item_id: string | null }>(
            `SELECT id, user_id, caller_id, contact_id, dialer_item_id
             FROM telnyx_call_intents
             WHERE location_id = ? AND sip_username = ? AND destination = ? AND consumed_at IS NULL AND expires_at > ?
             ORDER BY created_at DESC LIMIT 1`,
            locationId,
            sipUser,
            dest,
            at,
          )
        : undefined;
      const consumed = intent
        ? db.run('UPDATE telnyx_call_intents SET consumed_at = ?, consumed_by = ? WHERE id = ? AND consumed_at IS NULL', at, ccid, intent.id).changes
        : 0;

      if (!intent || consumed !== 1) {
        if (cfg.telnyx.apiKey) await telnyxHangup(cfg.telnyx.apiKey, ccid, { fetch: telnyxFetch(), commandId: `${ccid}:no-intent` }).catch(() => undefined);
        return;
      }

      const contact = intent.contact_id ? getContact(app, locationId, intent.contact_id) : upsertContact(app, locationId, { phone: dest }, { source: 'Phone' }).contact;
      const callId = id();
      const sid = `telnyx:${sessionId || ccid}`;
      db.insert('calls', {
        id: callId,
        location_id: locationId,
        contact_id: contact?.id ?? null,
        sid,
        direction: 'out',
        from_number: intent.caller_id,
        to_number: dest,
        status: 'initiated',
        user_id: intent.user_id,
        dialer_item_id: intent.dialer_item_id ?? null,
        consent_announced: 0,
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
        role: 'agent',
        state: 'parked',
        target: sipUser,
        cancelled_by_us: 0,
        created_at: at,
        updated_at: at,
      });
      const callRow = db.get<Record<string, any>>('SELECT * FROM calls WHERE id = ?', callId);
      if (callRow) syncMessage(app, callRow);

      if (cfg.telnyx.apiKey && cfg.telnyx.appId) {
        const dialRes = await telnyxDial(
          cfg.telnyx.apiKey,
          {
            connection_id: cfg.telnyx.appId,
            to: dest,
            from: intent.caller_id,
            timeout_secs: Math.max(5, Math.min(60, cfg.s.ring_timeout || 30)),
            client_state: encodeClientState({ kind: 'out_customer', callId, parkedCcid: ccid }),
          },
          { fetch: telnyxFetch(), commandId: `${ccid}:dial-out` },
        ).catch(() => null);
        const custCcid = String(dialRes?.data?.call_control_id ?? '');
        if (custCcid) {
          db.insert('telnyx_call_legs', {
            id: id(),
            call_id: callId,
            location_id: locationId,
            call_control_id: custCcid,
            call_session_id: String(dialRes?.data?.call_session_id ?? ''),
            role: 'customer',
            state: 'ringing',
            target: dest,
            cancelled_by_us: 0,
            created_at: at,
            updated_at: at,
          });
        }
      }
      return;
    }

    // Linked child leg (if not already inserted)
    db.insert('telnyx_call_legs', {
      id: id(),
      call_id: tag?.callId ? String(tag.callId) : null,
      location_id: locationId,
      call_control_id: ccid,
      call_session_id: sessionId,
      role: String(tag?.role ?? 'customer'),
      state: 'initiated',
      target: String(p.to ?? ''),
      cancelled_by_us: 0,
      created_at: at,
      updated_at: at,
    });
    return;
  }

  if (type === 'call.answered') {
    if (tag?.kind && String(tag.kind).startsWith('ivr_')) {
      await (app.services as any).telnyxIvrEvent?.(type, locationId, ccid, p, tag, telnyxFetch());
      return;
    }
    if (tag?.kind === 'vai_answer') {
      await (app.services as any).telnyxVoiceAiEvent?.(type, locationId, ccid, p, tag, telnyxFetch());
      return;
    }
    if (tag?.kind === 'vai_outbound') return;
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

    if (tag?.kind === 'out_customer' && tag.callId && tag.parkedCcid) {
      db.run('UPDATE calls SET answered = 1, answered_at = ?, status = ?, updated_at = ? WHERE id = ? AND ended_at IS NULL', at, 'in-progress', at, String(tag.callId));
      if (cfg.s.record_outbound && cfg.s.record_announce) {
        const notice = cfg.s.record_announce_text.trim() || DEFAULT_TELNYX_NOTICE;
        await telnyxSpeak(
          cfg.telnyx.apiKey,
          ccid,
          notice,
          { clientState: encodeClientState({ kind: 'out_notice', callId: tag.callId, parkedCcid: tag.parkedCcid }) },
          { fetch: telnyxFetch(), commandId: `${ccid}:out-notice` },
        ).catch(() => undefined);
      } else {
        await telnyxBridge(cfg.telnyx.apiKey, ccid, String(tag.parkedCcid), encodeClientState({ kind: 'out_bridged', callId: tag.callId }), {
          fetch: telnyxFetch(),
          commandId: `${ccid}:out-bridge`,
        }).catch(() => undefined);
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

    if (tag?.kind === 'warm_transfer' && tag.transferId && tag.customerCcid && cfg.telnyx.apiKey) {
      const prompt = `Incoming call transfer from ${String(tag.who ?? 'a caller')}.${tag.note ? ` ${String(tag.note)}.` : ''} Press 1 to accept.`;
      await telnyxGatherUsingSpeak(
        cfg.telnyx.apiKey,
        ccid,
        prompt,
        { clientState: encodeClientState({ kind: 'warm_transfer_confirm', transferId: tag.transferId, callId: tag.callId, customerCcid: tag.customerCcid }) },
        { fetch: telnyxFetch(), commandId: `${ccid}:warm-gather` },
      ).catch(() => undefined);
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
    if (tag?.kind && String(tag.kind).startsWith('ivr_')) {
      await (app.services as any).telnyxIvrEvent?.(type, locationId, ccid, p, tag, telnyxFetch());
      return;
    }
    if (tag?.kind === 'warm_transfer_confirm' && tag.transferId && tag.customerCcid && cfg.telnyx.apiKey) {
      if (String(p.digits ?? '') === '1') {
        db.run("UPDATE call_transfers SET status = 'accepted', updated_at = ? WHERE id = ?", at, String(tag.transferId));
        await telnyxBridge(cfg.telnyx.apiKey, ccid, String(tag.customerCcid), encodeClientState({ kind: 'in_bridged', callId: tag.callId }), {
          fetch: telnyxFetch(),
          commandId: `${ccid}:warm-bridge`,
        }).catch(() => undefined);
      } else {
        db.run("UPDATE call_transfers SET status = 'failed', error = 'Colleague declined', updated_at = ? WHERE id = ?", at, String(tag.transferId));
        await telnyxHangup(cfg.telnyx.apiKey, ccid, { fetch: telnyxFetch(), commandId: `${ccid}:warm-decline` }).catch(() => undefined);
      }
      return;
    }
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

  if (type === 'call.playback.ended') {
    if (tag?.kind && String(tag.kind).startsWith('ivr_')) {
      await (app.services as any).telnyxIvrEvent?.(type, locationId, ccid, p, tag, telnyxFetch());
      return;
    }
    if (tag?.kind === 'hangup_after_play' && cfg.telnyx.apiKey) {
      await telnyxHangup(cfg.telnyx.apiKey, ccid, { fetch: telnyxFetch(), commandId: `${ccid}:play-hangup` }).catch(() => undefined);
    }
    return;
  }

  if (type === 'call.speak.ended') {
    if (tag?.kind && String(tag.kind).startsWith('ivr_')) {
      await (app.services as any).telnyxIvrEvent?.(type, locationId, ccid, p, tag, telnyxFetch());
      return;
    }
    if (tag?.kind === 'vai_speak') {
      await (app.services as any).telnyxVoiceAiEvent?.(type, locationId, ccid, p, tag, telnyxFetch());
      return;
    }
    if (leg?.state === 'ended') return;
    if (tag?.kind === 'test_call_speak' && cfg.telnyx.apiKey) {
      await telnyxHangup(cfg.telnyx.apiKey, ccid, { fetch: telnyxFetch(), commandId: `${ccid}:test-hangup` }).catch(() => undefined);
    } else if (tag?.kind === 'out_notice' && tag.parkedCcid && cfg.telnyx.apiKey) {
      if (String(p.status ?? '') === 'completed') {
        db.run('UPDATE calls SET consent_announced = 1, updated_at = ? WHERE id = ?', at, String(tag.callId));
      } else {
        db.run('UPDATE calls SET reason = ?, consent_announced = 0, updated_at = ? WHERE id = ?', 'notice_failed', at, String(tag.callId));
      }
      await telnyxBridge(cfg.telnyx.apiKey, ccid, String(tag.parkedCcid), encodeClientState({ kind: 'out_bridged', callId: tag.callId }), {
        fetch: telnyxFetch(),
        commandId: `${ccid}:out-bridge`,
      }).catch(() => undefined);
    } else if (tag?.kind === 'in_notice' && tag.winnerCcid && cfg.telnyx.apiKey) {
      if (String(p.status ?? '') === 'completed') {
        db.run('UPDATE calls SET consent_announced = 1, updated_at = ? WHERE id = ?', at, String(tag.callId));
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
        } else if (call.direction === 'out' && cfg.s.record_outbound && call.reason !== 'notice_failed' && cfg.telnyx.apiKey && leg.role === 'customer') {
          await telnyxRecordStart(cfg.telnyx.apiKey, ccid, { format: 'wav', channels: 'dual' }, { fetch: telnyxFetch(), commandId: `${call.id}:rec-out` }).catch(() => undefined);
        }
      }
    }
    return;
  }

  if (type === 'call.recording.saved') {
    const recId = String(p.recording_id ?? '');
    if (!recId) return;
    const recSessionId = String(p.call_session_id ?? '');
    let call = recSessionId
      ? db.get<Record<string, any>>('SELECT * FROM calls WHERE location_id = ? AND sid = ?', locationId, `telnyx:${recSessionId}`)
      : undefined;
    if (!call && leg?.call_id) {
      call = db.get<Record<string, any>>('SELECT * FROM calls WHERE id = ?', leg.call_id);
    }
    if (!call) return;

    const wavUrl = String(p.recording_urls?.wav || p.recording_urls?.mp3 || '');
    const durMs = Number(p.duration_millis ?? 0);
    const recStart = p.recording_started_at ? Date.parse(String(p.recording_started_at)) : 0;
    const recEnd = p.recording_ended_at ? Date.parse(String(p.recording_ended_at)) : 0;
    const durSecs = durMs > 0 ? Math.max(1, Math.round(durMs / 1000)) : recStart && recEnd > recStart ? Math.max(1, Math.round((recEnd - recStart) / 1000)) : call.duration || 0;
    const channels = p.channels === 'dual' ? 2 : 1;

    db.run(
      `UPDATE calls
       SET recording_sid = ?, recording_url = ?, recording_duration = ?, recording_channels = ?, recording_format = CASE WHEN recording_local_verified = 1 THEN recording_format ELSE 'processing' END, updated_at = ?
       WHERE id = ? AND (recording_sid IS NULL OR recording_sid = ?)`,
      recId,
      wavUrl,
      durSecs,
      channels,
      at,
      call.id,
      recId,
    );
    (app.services as any).telnyxEnqueueRecording?.(call.id);
    return;
  }

  if (type === 'call.transcription') {
    await (app.services as any).telnyxVoiceAiEvent?.(type, locationId, ccid, p, tag ?? {}, telnyxFetch());
    return;
  }

  if (type === 'call.machine.detection.ended') {
    if (tag?.kind === 'vai_outbound') {
      await (app.services as any).telnyxVoiceOutboundEvent?.(type, locationId, ccid, p, tag, telnyxFetch());
    }
    return;
  }

  if (type === 'call.hangup') {
    if (tag?.kind === 'vai_outbound') {
      await (app.services as any).telnyxVoiceOutboundEvent?.(type, locationId, ccid, p, tag, telnyxFetch());
    }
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

    // An unanswered agent/forward leg ended: only fall back to voicemail on INBOUND calls.
    if (call.direction === 'in' && !call.answered && (leg.role === 'agent' || leg.role === 'forward')) {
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
    [
      '002-telnyx-intents',
      `
      CREATE TABLE telnyx_call_intents (
        id TEXT PRIMARY KEY,
        location_id TEXT NOT NULL REFERENCES locations(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        sip_username TEXT NOT NULL,
        destination TEXT NOT NULL,
        caller_id TEXT NOT NULL,
        contact_id TEXT REFERENCES contacts(id) ON DELETE SET NULL,
        dialer_item_id TEXT,
        expires_at TEXT NOT NULL,
        consumed_at TEXT,
        consumed_by TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX telnyx_intents_lookup ON telnyx_call_intents(location_id, sip_username, destination, consumed_at);
      `,
    ],
    [
      '003-telnyx-recordings',
      `
      ALTER TABLE calls ADD COLUMN recording_file TEXT NOT NULL DEFAULT '';
      ALTER TABLE calls ADD COLUMN recording_format TEXT NOT NULL DEFAULT '';
      ALTER TABLE calls ADD COLUMN recording_bytes INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE calls ADD COLUMN recording_local_verified INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE calls ADD COLUMN telnyx_recording_deleted_at TEXT;
      ALTER TABLE calls ADD COLUMN recording_error TEXT NOT NULL DEFAULT '';
      CREATE TABLE telnyx_recording_deletions (
        id TEXT PRIMARY KEY,
        location_id TEXT NOT NULL REFERENCES locations(id) ON DELETE CASCADE,
        recording_id TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        last_error TEXT NOT NULL DEFAULT '',
        next_retry_at TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX telnyx_rec_del_retry ON telnyx_recording_deletions(next_retry_at);
      `,
    ],
  ],
  register(app) {
    const { db, router } = app;
    let tail = Promise.resolve();
    (app.services as any).telnyxDrain = () => tail;

    router.post('/api/phone/telnyx/intent', 'location', (ctx) => {
      if (!ctx.user) throw new HttpError(403, 'Sign in to place calls');
      const cfg = telephonyConfig(app, ctx.locationId);
      if (cfg.carrier !== 'telnyx' || !cfg.ready) throw bad('Telnyx telephony is not ready');

      const b = ctx.body ?? {};
      const to = normalizePhone(str(b.to, 'Phone number', { required: true, max: 40 }), cfg.defaultCountry);
      if (!E164.test(to)) throw bad('Invalid destination phone number');
      if (isOwnNumber(app, ctx.locationId, to)) throw bad('Cannot call your own number');

      const contactId = b.contact_id ? str(b.contact_id, 'Contact ID', { max: 60 }) : '';
      const contact = contactId
        ? getContact(app, ctx.locationId, contactId)
        : db.get<Record<string, any>>('SELECT * FROM contacts WHERE location_id = ? AND phone = ? LIMIT 1', ctx.locationId, to);
      if (contact?.dnd) throw bad('Contact has Do Not Disturb enabled');
      if (contact) {
        const consentStatus = app.services.consent?.status?.(ctx.locationId, contact.id) as { phone?: { status?: string } } | undefined;
        if (consentStatus?.phone?.status === 'revoked') throw bad('Contact has not consented to phone calls');
      }

      const reqCaller = b.caller_id ? normalizePhone(String(b.caller_id), cfg.defaultCountry) : '';
      const callerId = reqCaller && cfg.numbers.includes(reqCaller) ? reqCaller : cfg.numbers[0];
      if (!callerId) throw bad('No Telnyx caller ID configured');

      const deviceId = str(b.device_id || 'web-default', 'Device ID', { max: 80 }).replace(/[^\w-]/g, '_') || 'web-default';
      const cred = db.get<{ sip_username: string }>(
        'SELECT sip_username FROM telnyx_credentials WHERE location_id = ? AND user_id = ? AND device_id = ? AND expires_at > ?',
        ctx.locationId,
        ctx.user.id,
        deviceId,
        now(),
      );
      if (!cred?.sip_username) throw bad('Browser phone credential not registered — refresh the phone');

      const at = now();
      // One open intent per credential: cancel any older unconsumed intent.
      db.run('UPDATE telnyx_call_intents SET consumed_at = ?, consumed_by = ? WHERE location_id = ? AND sip_username = ? AND consumed_at IS NULL', at, 'superseded', ctx.locationId, cred.sip_username);

      const intentId = id();
      db.insert('telnyx_call_intents', {
        id: intentId,
        location_id: ctx.locationId,
        user_id: ctx.user.id,
        sip_username: cred.sip_username,
        destination: to,
        caller_id: callerId,
        contact_id: contact?.id ?? null,
        dialer_item_id: b.dialer_item ? str(b.dialer_item, 'Dialer item', { max: 60 }) : null,
        expires_at: new Date(Date.now() + 45_000).toISOString(),
        created_at: at,
      });
      return { intent_id: intentId, to, caller_id: callerId, contact_id: contact?.id ?? null };
    });

    router.delete('/api/phone/telnyx/intent/:id', 'location', (ctx) => {
      if (!ctx.user) throw new HttpError(403, 'Unauthorized');
      db.run('UPDATE telnyx_call_intents SET consumed_at = ?, consumed_by = ? WHERE id = ? AND location_id = ? AND user_id = ? AND consumed_at IS NULL', now(), 'canceled', ctx.params.id, ctx.locationId, ctx.user.id);
      return { ok: true };
    });

    router.post('/api/phone/telnyx/hangup', 'location', async (ctx) => {
      if (!ctx.user) throw new HttpError(403, 'Unauthorized');
      const cfg = telephonyConfig(app, ctx.locationId);
      const b = ctx.body ?? {};
      const callId = b.call_id ? str(b.call_id, 'Call ID', { max: 80 }) : '';
      const intentId = b.intent_id ? str(b.intent_id, 'Intent ID', { max: 80 }) : '';
      if (intentId) {
        db.run('UPDATE telnyx_call_intents SET consumed_at = ?, consumed_by = ? WHERE id = ? AND location_id = ? AND user_id = ? AND consumed_at IS NULL', now(), 'canceled', intentId, ctx.locationId, ctx.user.id);
      }

      let call = callId
        ? db.get<Record<string, any>>('SELECT * FROM calls WHERE id = ? AND location_id = ?', callId, ctx.locationId)
        : undefined;
      if (!call && intentId) {
        const intent = db.get<{ consumed_by: string | null }>('SELECT consumed_by FROM telnyx_call_intents WHERE id = ? AND location_id = ?', intentId, ctx.locationId);
        if (intent?.consumed_by) {
          const leg = db.get<{ call_id: string | null }>('SELECT call_id FROM telnyx_call_legs WHERE call_control_id = ? AND location_id = ?', intent.consumed_by, ctx.locationId);
          if (leg?.call_id) call = db.get<Record<string, any>>('SELECT * FROM calls WHERE id = ? AND location_id = ?', leg.call_id, ctx.locationId);
        }
      }
      if (!call) {
        call = db.get<Record<string, any>>(
          "SELECT * FROM calls WHERE location_id = ? AND user_id = ? AND sid LIKE 'telnyx:%' AND ended_at IS NULL ORDER BY started_at DESC LIMIT 1",
          ctx.locationId,
          ctx.user.id,
        );
      }
      if (call && !call.ended_at) {
        const fetchImpl = ((app.services as any).telnyxFetch as typeof fetch | undefined) ?? fetch;
        await cancelOtherLegs(app, call.id, '', cfg.telnyx.apiKey, fetchImpl);
        finalizeCall(app, call, call.answered ? 'completed' : 'canceled', { duration: durationSecs(call, {}) });
      }
      return { ok: true };
    });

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

    let recQueue = Promise.resolve();
    const enqueueRecording = (callId: string) => {
      recQueue = recQueue
        .then(async () => {
          await processTelnyxRecordingJob(app, callId, {
            getTelnyxCfg: (locId) => ({ apiKey: telephonyConfig(app, locId).telnyx.apiKey }),
            syncMessage: (c) => syncMessage(app, c),
          });
        })
        .catch((e) => console.warn('[telnyx-recordings] job error:', (e as Error).message));
    };
    const sweepNow = () =>
      runTelnyxRecordingSweep(app, {
        getSettings: (locId) => {
          const cfg = telephonyConfig(app, locId);
          return {
            apiKey: cfg.telnyx.apiKey,
            recordInbound: cfg.s.record_inbound,
            recordOutbound: cfg.s.record_outbound,
            telnyxDeleteAfterDays: cfg.s.telnyx_delete_after_days,
            retentionAudioOnlyDays: cfg.s.retention_audio_only_days,
            retentionRecordingsDays: cfg.s.retention_recordings_days,
            retentionVoicemailDays: cfg.s.retention_voicemail_days,
          };
        },
        enqueueJob: enqueueRecording,
        syncMessage: (c) => syncMessage(app, c),
      });

    (app.services as any).telnyxStartVoicemail = (locId: string, call: Record<string, any>, ccid: string, reason: string, fetchImpl: typeof fetch) =>
      startTelnyxVoicemail(app, locId, call, ccid, reason, fetchImpl);
    (app.services as any).telnyxEnqueueRecording = enqueueRecording;
    (app.services as any).telnyxRecordingDrain = () => recQueue;
    (app.services as any).telnyxRecordingSweep = sweepNow;

    let lastRecSweep = 0;
    app.onTick(() => {
      if (Date.now() - lastRecSweep < 10 * 60_000) return;
      lastRecSweep = Date.now();
      void sweepNow().catch((e) => console.warn('[telnyx-recordings] sweep error:', (e as Error).message));
    });
  },
};
