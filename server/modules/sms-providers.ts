import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { App, LocationRow, Module } from '../core/app.js';
import { HttpError, bad, notFound, str, text, type Ctx } from '../core/http.js';
import { id, normalizePhone, now } from '../core/util.js';
import { applyDelivery, channelFetch, deleteAccount, firstSeen, getAccount, header, noteError, noteWebhook, publicUrl, safeEqual, saveAccount, secretsSet, type ChannelAccount } from '../services/channel-kit.js';
import { receiveMessage } from '../services/messaging.js';
import { safeFetch } from '../services/net.js';
import { SMS_PROVIDERS, TELNYX_MMS_HARD_BYTES, isSmsProvider, parseBird, parsePlivo, parseSeven, parseTelnyx, parseVonage, sendSms, testSms, verifyBird, verifyPlivo, verifySeven, verifyTelnyx, verifyVonageJwt, type InboundMedia, type SmsProvider, type SmsWebhook } from '../services/sms-providers.js';

/**
 * SMS APIs besides Twilio, chosen per sub-account (Einstellungen → E-Mail & SMS → Anbieter):
 * seven.io, Bird, Vonage, Plivo. The provider plugs into deliverSms via app.services.smsTransports;
 * one webhook address per provider takes delivery reports (zugestellt/fehlgeschlagen) and inbound
 * SMS (→ Konversationen, STOP → „Nicht stören“). Signatures are checked where the provider signs.
 */

const chan = (p: SmsProvider) => `sms:${p}`;
const MMS_HOST_RE = /(?:^|\.)(telnyx\.com|amazonaws\.com|cloudfront\.net)$/i;

function mmsExt(contentType?: string, url?: string): string {
  const ct = String(contentType ?? '').toLowerCase();
  if (ct.includes('png')) return 'png';
  if (ct.includes('gif')) return 'gif';
  if (ct.includes('webp')) return 'webp';
  if (ct.includes('jpeg') || ct.includes('jpg')) return 'jpg';
  if (ct.includes('pdf')) return 'pdf';
  if (ct.includes('mp4')) return 'mp4';
  const m = String(url ?? '').match(/\.([a-z0-9]{2,5})(?:[?#]|$)/i);
  return m ? m[1].toLowerCase() : 'bin';
}

async function downloadInboundMms(
  app: App,
  loc: string,
  msgId: string,
  contactId: string,
  media: InboundMedia[],
  apiKey?: string,
) {
  const fetcher = app.services.smsFetch ?? ((u: string, init: any) => safeFetch(u, init));
  const dir = join(app.config.dataDir, 'mms-media', loc);
  mkdirSync(dir, { recursive: true });
  for (let i = 0; i < media.length; i++) {
    const m = media[i];
    try {
      const host = new URL(m.url).hostname;
      if (!MMS_HOST_RE.test(host)) continue;
      const headers: Record<string, string> = {};
      if (apiKey && /(?:^|\.)telnyx\.com$/i.test(host)) headers.authorization = `Bearer ${apiKey}`;
      const res = await fetcher(m.url, { headers, timeoutMs: 15_000, maxBytes: TELNYX_MMS_HARD_BYTES } as any);
      if (!res.ok) continue;
      const buf = Buffer.from(await res.arrayBuffer());
      if (!buf.length || buf.length > TELNYX_MMS_HARD_BYTES) continue;
      const mid = id();
      const ct = res.headers.get('content-type') || m.contentType || 'application/octet-stream';
      const file = `${msgId}-${i}.${mmsExt(ct, m.url)}`;
      const filePath = join(dir, file);
      writeFileSync(filePath, buf);
      app.db.insert('sms_media', {
        id: mid,
        location_id: loc,
        message_id: msgId,
        contact_id: contactId,
        content_type: ct,
        file_path: filePath,
        bytes: buf.length,
        created_at: now(),
      });
    } catch {
      /* media download best-effort */
    }
  }
}

export function smsConfigured(p: SmsProvider, a: ChannelAccount | undefined): a is ChannelAccount {
  if (!a?.enabled) return false;
  const spec = SMS_PROVIDERS[p];
  return spec.secrets.every((f) => f.optional || !!a.secrets[f.key]) && spec.config.every((f) => f.optional || !!a.config[f.key]);
}

export const smsProvidersModule: Module = {
  name: 'sms-providers',
  migrations: [
    [
      '001-mms-media',
      `
      CREATE TABLE sms_media (
        id TEXT PRIMARY KEY,
        location_id TEXT NOT NULL REFERENCES locations(id) ON DELETE CASCADE,
        message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
        contact_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
        content_type TEXT NOT NULL DEFAULT 'application/octet-stream',
        file_path TEXT NOT NULL,
        bytes INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );
      CREATE INDEX sms_media_msg ON sms_media(message_id);
      CREATE TABLE sms_reply_routes (
        location_id TEXT NOT NULL REFERENCES locations(id) ON DELETE CASCADE,
        phone TEXT NOT NULL,
        from_number TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (location_id, phone)
      );
      `,
    ],
  ],
  register(app) {
    const { db, router } = app;
    const fetcher = () => channelFetch(app);
    let mmsTail = Promise.resolve();
    (app.services as any).smsMediaDrain = () => mmsTail;
    const providerOf = (ctx: Ctx): SmsProvider => {
      if (!isSmsProvider(ctx.params.provider)) throw notFound('Unbekannter Anbieter');
      return ctx.params.provider;
    };
    const path = (p: SmsProvider, loc: string, a: ChannelAccount) => `/hooks/sms/${p}/${loc}/${a.hook_key}`;

    const out = (p: SmsProvider, loc: string, a: ChannelAccount | undefined) => {
      const spec = SMS_PROVIDERS[p];
      return {
        provider: p,
        label: spec.label,
        configured: smsConfigured(p, a),
        config: Object.fromEntries(spec.config.map((f) => [f.key, a?.config[f.key] ?? ''])),
        secrets_set: secretsSet(a, spec.secrets.map((f) => f.key)),
        fields: { secrets: spec.secrets.map(({ pattern: _p, ...f }) => f), config: spec.config.map(({ pattern: _p, ...f }) => f) },
        webhook_url: a ? `${app.baseUrl()}${path(p, loc, a)}` : '',
        signed: spec.signed,
        last_webhook_at: a?.last_webhook_at ?? null,
        last_error: a?.last_error ?? null,
      };
    };
    const settingsOf = (loc: string) => app.location(loc)?.settings ?? {};
    const writeSmsSettings = (loc: string, patch: Record<string, any>) => {
      const s = settingsOf(loc);
      db.run('UPDATE locations SET settings = ? WHERE id = ?', JSON.stringify({ ...s, sms: { ...(s.sms ?? {}), ...patch } }), loc);
    };

    // --- settings ----------------------------------------------------------------------------
    router.get('/api/settings/channels/sms', 'location', (ctx) => ({
      active: String(settingsOf(ctx.locationId).sms?.provider ?? 'log'),
      providers: Object.fromEntries((Object.keys(SMS_PROVIDERS) as SmsProvider[]).map((p) => [p, out(p, ctx.locationId, getAccount(app, ctx.locationId, chan(p)))])),
    }));

    router.put('/api/settings/channels/sms/:provider', 'location', (ctx) => {
      const p = providerOf(ctx);
      const spec = SMS_PROVIDERS[p];
      const b = ctx.body ?? {};
      const secrets: Record<string, string | null> = {};
      for (const f of spec.secrets) {
        if (b[f.key] === null) secrets[f.key] = null;
        else if (b[f.key] !== undefined && b[f.key] !== '' && b[f.key] !== '••••••') {
          const v = str(b[f.key], f.label, { max: 300 }).replace(/\s+/g, '');
          if (f.pattern && !f.pattern.test(v)) throw bad(`${f.label} sieht ungültig aus`);
          secrets[f.key] = v;
        }
      }
      const config: Record<string, any> = {};
      for (const f of spec.config) {
        if (b[f.key] === undefined) continue;
        const v = str(b[f.key], f.label, { max: 100 });
        if (v && f.pattern && !f.pattern.test(v)) throw bad(`${f.label} sieht ungültig aus${f.hint ? ` (z. B. ${f.hint})` : ''}`);
        config[f.key] = v;
      }
      const a = saveAccount(app, ctx.locationId, chan(p), { config, secrets, regenerateKey: !!b.regenerate_webhook });
      if (b.activate) {
        if (!smsConfigured(p, a)) throw bad(`${spec.label}: bitte alle Pflichtfelder ausfüllen`);
        writeSmsSettings(ctx.locationId, { provider: p });
      }
      return out(p, ctx.locationId, a);
    });

    router.delete('/api/settings/channels/sms/:provider', 'location', (ctx) => {
      const p = providerOf(ctx);
      deleteAccount(app, ctx.locationId, chan(p));
      if (settingsOf(ctx.locationId).sms?.provider === p) writeSmsSettings(ctx.locationId, { provider: 'log' });
      return { ok: true };
    });

    router.post('/api/settings/channels/sms/:provider/test', 'location', async (ctx) => {
      const p = providerOf(ctx);
      const a = getAccount(app, ctx.locationId, chan(p));
      if (!smsConfigured(p, a)) throw bad(`${SMS_PROVIDERS[p].label} ist noch nicht vollständig eingerichtet`);
      try {
        const info = await testSms(p, { secrets: a.secrets, config: a.config }, fetcher());
        noteError(app, ctx.locationId, chan(p), null);
        return { ok: true, info };
      } catch (e) {
        throw new HttpError(502, (e as Error).message);
      }
    });

    // --- sending: plugs into deliverSms -----------------------------------------------------------
    const transport = (p: SmsProvider) => async (loc: LocationRow, to: string, body: string) => {
      const a = getAccount(app, loc.id, chan(p));
      if (!smsConfigured(p, a)) throw new Error(`${SMS_PROVIDERS[p].label} ist nicht eingerichtet (Einstellungen → E-Mail & SMS)`);
      const route =
        p === 'telnyx'
          ? db.get<{ from_number: string }>('SELECT from_number FROM sms_reply_routes WHERE location_id = ? AND phone = ?', loc.id, normalizePhone(to))
          : undefined;
      const r = await sendSms(p, { secrets: a.secrets, config: a.config }, to, body, fetcher(), `${app.baseUrl()}${path(p, loc.id, a)}`, {
        ...(route?.from_number ? { from: route.from_number } : {}),
      });
      return { status: 'sent' as const, providerId: r.providerId || undefined };
    };
    app.services.smsTransports = { ...(app.services.smsTransports ?? {}), ...Object.fromEntries((Object.keys(SMS_PROVIDERS) as SmsProvider[]).map((p) => [p, transport(p)])) };

    router.get('/api/sms/media/:id', 'location', (ctx) => {
      const row = db.get<{ location_id: string; content_type: string; file_path: string }>('SELECT * FROM sms_media WHERE id = ? AND location_id = ?', ctx.params.id, ctx.locationId);
      if (!row || !existsSync(row.file_path)) throw notFound('Media not found');
      const buf = readFileSync(row.file_path);
      return {
        __raw: true,
        status: 200,
        headers: { 'content-type': row.content_type, 'content-length': String(buf.length), 'cache-control': 'private, max-age=3600' },
        body: buf,
      };
    });

    app.services.messageRows = [
      ...(app.services.messageRows ?? []),
      (ctx: any, _conversationId: string, rows: any[]) => {
        if (!Array.isArray(rows) || !rows.length) return rows;
        const ids = rows.map((r: any) => r.id).filter(Boolean);
        if (!ids.length) return rows;
        const ph = ids.map(() => '?').join(',');
        const media = db.all<{ id: string; message_id: string; content_type: string; bytes: number }>(
          `SELECT id, message_id, content_type, bytes FROM sms_media WHERE location_id = ? AND message_id IN (${ph})`,
          ctx.locationId,
          ...ids,
        );
        const byMsg = new Map<string, { url: string; contentType: string; bytes: number }[]>();
        for (const m of media) {
          const list = byMsg.get(m.message_id) ?? [];
          list.push({ url: `/api/sms/media/${m.id}`, contentType: m.content_type, bytes: m.bytes });
          byMsg.set(m.message_id, list);
        }
        for (const r of rows) {
          const list = byMsg.get(r.id);
          if (list?.length) r.attachments = [...(r.attachments ?? []), ...list];
        }
        return rows;
      },
    ];

    // --- webhooks: delivery reports + inbound SMS ---------------------------------------------------
    router.post('/hooks/sms/:provider/:loc/:key', 'public', (ctx) => {
      if (!isSmsProvider(ctx.params.provider)) throw notFound();
      const p: SmsProvider = ctx.params.provider;
      const a = getAccount(app, ctx.params.loc, chan(p));
      if (!a || !safeEqual(ctx.params.key, a.hook_key)) throw notFound();
      const loc = a.location_id;
      const url = publicUrl(app, ctx.url.pathname, ctx.url.search);
      const h = (n: string) => header(ctx.req.headers, n);
      let w: SmsWebhook = { events: [], inbound: [] };
      switch (p) {
        case 'seven':
          if (a.secrets.signing_secret && !verifySeven({ timestamp: h('x-timestamp'), nonce: h('x-nonce'), method: ctx.method, url, body: ctx.rawBody, signature: h('x-signature') }, a.secrets.signing_secret)) throw new HttpError(401, 'Signatur ungültig');
          w = parseSeven(ctx.body);
          break;
        case 'bird':
          if (a.secrets.signing_key && !verifyBird(h('messagebird-request-timestamp'), url, ctx.rawBody, h('messagebird-signature'), a.secrets.signing_key)) throw new HttpError(401, 'Signatur ungültig');
          w = parseBird(ctx.body);
          break;
        case 'vonage':
          if (a.secrets.signature_secret && !verifyVonageJwt(h('authorization'), a.secrets.signature_secret, ctx.rawBody)) throw new HttpError(401, 'Signatur ungültig');
          w = parseVonage(ctx.body);
          break;
        case 'plivo':
          if (!verifyPlivo(url, h('x-plivo-signature-v2-nonce'), h('x-plivo-signature-v2'), a.secrets.auth_token)) throw new HttpError(401, 'Signatur ungültig');
          w = parsePlivo(ctx.body);
          break;
        case 'telnyx':
          if (!verifyTelnyx(h('telnyx-timestamp'), ctx.rawBody, h('telnyx-signature-ed25519'), a.secrets.public_key)) throw new HttpError(401, 'Signatur ungültig');
          w = parseTelnyx(ctx.body);
          break;
      }
      noteWebhook(app, loc, chan(p));
      let events = 0;
      let inbound = 0;
      for (const e of w.events) {
        if (e.eventId && !firstSeen(app, loc, chan(p), `ev:${e.eventId}`)) continue;
        events += applyDelivery(app, loc, 'sms', e);
      }
      for (const m of w.inbound) {
        if (m.id && !firstSeen(app, loc, chan(p), `in:${m.id}`)) continue;
        const bodyText = m.text || (m.media?.length ? `[MMS: ${m.media.length} attachment(s)]` : '(empty)');
        const msg = receiveMessage(app, loc, {
          channel: 'sms',
          from: m.from,
          body: bodyText,
          to: m.to,
          ...(m.autoresponseType ? { autoresponseType: m.autoresponseType } : {}),
        });
        if (p === 'telnyx' && m.to) {
          const toNorm = normalizePhone(m.to);
          if (toNorm) {
            db.run(
              'INSERT INTO sms_reply_routes (location_id, phone, from_number, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(location_id, phone) DO UPDATE SET from_number = excluded.from_number, updated_at = excluded.updated_at',
              loc,
              normalizePhone(m.from),
              toNorm,
              now(),
            );
          }
        }
        if (p === 'telnyx' && m.media?.length) {
          mmsTail = mmsTail.then(() => downloadInboundMms(app, loc, msg.id, msg.contact_id, m.media!, a.secrets.api_key));
        }
        inbound++;
      }
      // Plivo's message URL may expect XML; an empty <Response/> sends no auto-reply.
      if (p === 'plivo') return text('<Response></Response>', 'text/xml');
      return { ok: true, events, inbound };
    });

    app.services.catalogExtra = [
      ...(app.services.catalogExtra ?? []),
      {
        entry: {
          key: 'sms_providers',
          name: 'SMS-Anbieter (seven.io, Bird, Vonage, Plivo)',
          category: 'Kommunikation',
          icon: 'sms',
          scope: 'location',
          setup: { location: 'settings/messaging' },
          description: 'SMS über europäische und weltweite Anbieter statt Twilio – mit Zustellberichten und eingehenden SMS.',
          credentials: 'API-Zugang des Anbieters und Absender unter Einstellungen → E-Mail & SMS; Webhook-Adresse beim Anbieter eintragen.',
          docs: 'docs/channels.md#sms-providers',
        },
        location: (_ctx: Ctx, loc: string) => probe(app, loc),
      },
    ];
  },
};

function probe(app: App, loc: string) {
  const p = app.location(loc)?.settings.sms?.provider;
  if (!isSmsProvider(p)) return { status: 'info' as const, detail: p === 'twilio' ? 'Twilio aktiv' : p === 'http' ? 'HTTP-Gateway aktiv' : 'Kein API-Anbieter gewählt' };
  const a = getAccount(app, loc, chan(p));
  if (!smsConfigured(p, a)) return { status: 'partial' as const, detail: `${SMS_PROVIDERS[p].label} unvollständig` };
  if (a.last_error) return { status: 'partial' as const, detail: `${SMS_PROVIDERS[p].label}: ${a.last_error.slice(0, 80)}` };
  return { status: 'ok' as const, detail: SMS_PROVIDERS[p].label };
}
