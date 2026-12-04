import type { App, Module } from '../core/app.js';
import { HttpError, bad, notFound } from '../core/http.js';
import { id, normalizePhone, now } from '../core/util.js';
import { upsertContact } from '../services/contacts.js';
import { verifyTelnyx } from '../services/sms-providers.js';
import {
  decodeClientState,
  encodeClientState,
  mapTelnyxHangupStatus,
  telnyxHangup,
  telnyxSpeak,
} from '../services/telnyx-voice.js';
import { finalizeCall, syncMessage, telephonyConfig } from './telephony.js';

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
    // Retried event or out-of-order hangup already arrived -> never create/dial twice.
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
      const from = normalizePhone(String(p.from ?? ''), cfg.defaultCountry);
      const to = normalizePhone(String(p.to ?? ''), cfg.defaultCountry);
      const isOwn = !!from && cfg.numbers.includes(from);
      const contact = from && !isOwn ? upsertContact(app, locationId, { phone: from }, { source: 'Phone' }).contact : undefined;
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
      const callRow = db.get<Record<string, any>>('SELECT * FROM calls WHERE id = ?', callId);
      if (callRow) syncMessage(app, callRow);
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

  if (type === 'call.speak.ended') {
    if (leg?.state === 'ended') return;
    if (tag?.kind === 'test_call_speak' && cfg.telnyx.apiKey) {
      await telnyxHangup(cfg.telnyx.apiKey, ccid, { fetch: telnyxFetch(), commandId: `${ccid}:test-hangup` }).catch(() => undefined);
    }
    return;
  }

  if (type === 'call.bridged') {
    if (leg?.state === 'ended') return;
    if (leg) db.run('UPDATE telnyx_call_legs SET state = ?, updated_at = ? WHERE id = ?', 'bridged', at, leg.id);
    if (leg?.call_id) {
      const call = db.get<Record<string, any>>('SELECT * FROM calls WHERE id = ?', leg.call_id);
      if (call && !call.ended_at && !call.answered) {
        db.run('UPDATE calls SET answered = 1, answered_at = ?, status = ?, updated_at = ? WHERE id = ? AND ended_at IS NULL', at, 'in-progress', at, call.id);
      }
    }
    return;
  }

  if (type === 'call.hangup') {
    if (!leg) {
      // Out-of-order hangup before call.initiated: record ended leg so late call.initiated does nothing.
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

    const others = db.all<LegRow>('SELECT * FROM telnyx_call_legs WHERE call_id = ? AND id != ? AND state != ?', call.id, leg.id, 'ended');
    for (const o of others) {
      db.run('UPDATE telnyx_call_legs SET cancelled_by_us = 1, state = ?, updated_at = ? WHERE id = ?', 'ended', at, o.id);
      if (cfg.telnyx.apiKey) {
        await telnyxHangup(cfg.telnyx.apiKey, o.call_control_id, { fetch: telnyxFetch(), commandId: `${o.call_control_id}:hangup` }).catch(() => undefined);
      }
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
