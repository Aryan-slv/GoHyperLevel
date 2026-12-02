import type { App, Module } from '../core/app.js';
import type { Ctx } from '../core/http.js';
import { CATALOG, CATEGORIES, aggregate, localizeCatalogEntry, type CatalogEntry, type ProbeResult } from '../services/integrations-catalog.js';
import { callRoute } from '../services/route-call.js';
import { postizConfig } from './social.js';

/**
 * Integrations catalogue with live status. Every probe reads an existing status endpoint
 * in-process (same rights as the viewer) – nothing calls an external API. A module that is not
 * installed shows "nicht verfügbar"; agency settings show "Agentur" for client logins.
 */

export type Probe = (ctx: Ctx, loc: string) => Promise<ProbeResult> | ProbeResult;
const ok = (detail: string): ProbeResult => ({ status: 'ok', detail });
const partial = (detail: string): ProbeResult => ({ status: 'partial', detail });
const missing = (detail: string): ProbeResult => ({ status: 'missing', detail });
const info = (detail: string): ProbeResult => ({ status: 'info', detail });
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const isEn = (ctx: Ctx) => String(ctx.req?.headers?.['x-pghl-lang'] ?? '') === 'en';
const t = (ctx: Ctx, de: string, en: string) => (isEn(ctx) ? en : de);

function probes(app: App) {
  const get = (ctx: Ctx, path: string, loc?: string) => callRoute(app, ctx, 'GET', path, {}, { locationId: loc });
  const hooks = (loc: string, source?: string) =>
    Number(app.db.get(`SELECT COUNT(*) n FROM rest_hooks WHERE location_id = ? AND status = 'active'${source ? ' AND source = ?' : ''}`, loc, ...(source ? [source] : []))?.n ?? 0);
  const viaApp = (source: string, name: string): Probe => (ctx, loc) => {
    const n = hooks(loc, source);
    const en = isEn(ctx);
    return n
      ? ok(en ? `${plural(n, 'active trigger', 'active triggers')} via ${name}` : `${plural(n, 'aktiver Auslöser', 'aktive Auslöser')} über ${name}`)
      : info(en ? `Ready – connect ${name} with an API key` : `Bereit – ${name} mit einem API-Schlüssel verbinden`);
  };

  const location: Record<string, Probe> = {
    stripe: async (ctx, loc) => {
      const r = await get(ctx, '/api/stripe', loc);
      const en = isEn(ctx);
      if (!r.connected) return missing(en ? 'No Stripe key' : 'Kein Stripe-Schlüssel');
      const who = `${r.account?.name || (en ? 'connected' : 'verbunden')} · ${r.live ? 'Live' : en ? 'Test mode' : 'Testmodus'}`;
      return r.webhook_set ? ok(who) : partial(`${who} · ${en ? 'Webhook secret missing' : 'Webhook-Secret fehlt'}`);
    },
    twilio: async (ctx, loc) => {
      const r = await get(ctx, '/api/telephony/settings', loc);
      const en = isEn(ctx);
      if (r.ready) return ok(`${en ? 'Number' : 'Nummer'} ${r.effective_numbers?.[0] ?? ''}`.trim());
      const started = r.account_sid || r.auth_token_set || r.uses_sms_credentials;
      return started ? partial(`${en ? 'Missing' : 'Fehlt'}: ${(r.missing ?? []).join(', ')}`) : missing(en ? 'No Twilio credentials' : 'Keine Twilio-Zugangsdaten');
    },
    meta: async (ctx, loc) => {
      const r = await get(ctx, '/api/settings/meta', loc);
      const en = isEn(ctx);
      const names: Record<string, string> = { whatsapp: 'WhatsApp', messenger: 'Messenger', instagram: 'Instagram' };
      const on = Object.keys(names).filter((k) => r[k]?.configured);
      if (on.length) return r.app_secret_set ? ok(on.map((k) => names[k]).join(', ')) : partial(`${on.map((k) => names[k]).join(', ')} · ${en ? 'App secret missing (webhooks)' : 'App-Secret fehlt (Webhooks)'}`);
      return r.app_secret_set ? partial(en ? 'App secret present – no channel yet' : 'App-Secret da – noch kein Kanal') : missing(en ? 'No channel connected' : 'Kein Kanal verbunden');
    },
    email: async (ctx, loc) => {
      const l = await get(ctx, '/api/location', loc);
      const p = String(l.settings?.email?.provider ?? 'log');
      const en = isEn(ctx);
      return p && p !== 'log' ? ok(`${en ? 'Sending via' : 'Versand über'} ${p.toUpperCase()}`) : missing(en ? 'Log only – emails are not sent' : 'Nur Protokoll – E-Mails gehen nicht raus');
    },
    google_microsoft: async (ctx) => {
      const p = await get(ctx, '/api/oauth/providers');
      const en = isEn(ctx);
      const apps = [p.google && 'Google', p.microsoft && 'Microsoft'].filter(Boolean) as string[];
      if (!apps.length) return missing(en ? 'OAuth app missing (agency)' : 'OAuth-App fehlt (Agentur)');
      const conns = await get(ctx, '/api/me/calendar-connections').catch(() => null);
      const list = Array.isArray(conns) ? conns : (conns?.connections ?? []);
      return list.length
        ? ok(en ? `${plural(list.length, 'calendar', 'calendars')} connected (${apps.join(', ')})` : `${plural(list.length, 'Kalender', 'Kalender')} verbunden (${apps.join(', ')})`)
        : partial(en ? `${apps.join(', ')} ready – no calendar connected yet` : `${apps.join(', ')} bereit – noch kein Kalender verbunden`);
    },
    google_business: async (ctx, loc) => {
      const r = await get(ctx, '/api/google-reviews/business', loc);
      const en = isEn(ctx);
      if (r.ready) return ok(r.location_title || (en ? 'connected' : 'verbunden'));
      if (r.connected) return partial(r.needs_reconnect ? (en ? 'Reconnect' : 'Neu verbinden') : (en ? 'Choose location' : 'Standort wählen'));
      return missing(r.configured ? (en ? 'Not connected yet' : 'Noch nicht verbunden') : (en ? 'OAuth app missing (agency)' : 'OAuth-App fehlt (Agentur)'));
    },
    anthropic: async (ctx, loc) => {
      const r = await get(ctx, '/api/ai/settings', loc);
      const en = isEn(ctx);
      if (!r.key_set && r.key_source !== 'server') return missing(en ? 'No Anthropic key' : 'Kein Anthropic-Schlüssel');
      const src = r.key_set ? `${en ? 'Key' : 'Schlüssel'} ${r.key_hint ?? ''}`.trim() : en ? 'Server key' : 'Server-Schlüssel';
      return r.settings?.enabled ? ok(`${src} · ${en ? 'Assistant on' : 'Assistent an'}`) : partial(`${src} · ${en ? 'Assistant off' : 'Assistent aus'}`);
    },
    mcp: async (ctx, loc) => {
      const keys = await get(ctx, '/api/api-keys', loc);
      const en = isEn(ctx);
      return keys.length ? ok(en ? plural(keys.length, 'API key', 'API keys') : plural(keys.length, 'API-Schlüssel', 'API-Schlüssel')) : info(en ? 'Ready – create a key' : 'Bereit – Schlüssel anlegen');
    },
    ads: async (ctx, loc) => {
      const list: any[] = await get(ctx, '/api/ads/accounts', loc);
      const on = list.filter((a) => a.connected).map((a) => (a.platform === 'meta' ? 'Meta Ads' : 'Google Ads'));
      return on.length ? ok(on.join(', ')) : missing(t(ctx, 'Kein Werbekonto verbunden', 'No ad account connected'));
    },
    zapier: viaApp('zapier', 'Zapier'),
    make: viaApp('make', 'Make'),
    n8n: viaApp('n8n', 'n8n'),
    rest_hooks: (ctx, loc) => {
      const n = hooks(loc);
      const en = isEn(ctx);
      const off = Number(app.db.get(`SELECT COUNT(*) n FROM rest_hooks WHERE location_id = ? AND status = 'disabled'`, loc)?.n ?? 0);
      const failed = Number(app.db.get(`SELECT COUNT(*) n FROM rest_hook_deliveries WHERE location_id = ? AND status IN ('failed','gone') AND created_at >= ?`, loc, new Date(Date.now() - 7 * 864e5).toISOString())?.n ?? 0);
      const base = en ? plural(n, 'active subscription', 'active subscriptions') : plural(n, 'aktives Abo', 'aktive Abos');
      if (off || failed) return partial(`${base}${off ? `, ${off} ${en ? 'disabled' : 'deaktiviert'}` : ''}${failed ? `, ${failed} ${en ? 'failed deliveries (7 days)' : 'Fehlzustellungen (7 Tage)'}` : ''}`);
      return n ? ok(base) : info(en ? 'Ready – /api/hooks' : 'Bereit – /api/hooks');
    },
    inbound_webhooks: (ctx, loc) => {
      const n = Number(app.db.get(`SELECT COUNT(*) n FROM inbound_webhooks i JOIN workflows w ON w.id = i.workflow_id WHERE i.location_id = ? AND json_extract(w.trigger, '$.type') = 'webhook.received'`, loc)?.n ?? 0);
      const en = isEn(ctx);
      return n ? ok(en ? plural(n, 'workflow', 'workflows') : plural(n, 'Workflow', 'Workflows')) : info(en ? 'Ready – “Webhook received” trigger' : 'Bereit – Auslöser „Webhook empfangen“');
    },
    hubspot: (ctx, loc) => {
      const s = app.services.hubspotStatus?.(loc);
      const en = isEn(ctx);
      if (!s) return info(en ? 'Ready' : 'Bereit');
      return s.connected ? ok(`Portal ${s.portal_id}${s.last_import_at ? (en ? ' · imported' : ' · importiert') : ''}`) : info(en ? 'Ready – enter Private App token' : 'Bereit – Private-App-Token eintragen');
    },
    ghl: (ctx) => info(t(ctx, 'Bereit', 'Ready')),
  };

  const agency: Record<string, Probe> = {
    email: async (ctx) => {
      const list: any[] = await get(ctx, '/api/agency/mail-accounts');
      const en = isEn(ctx);
      return list.length ? ok(en ? plural(list.length, 'IMAP mailbox', 'IMAP mailboxes') : plural(list.length, 'IMAP-Postfach', 'IMAP-Postfächer')) : missing(en ? 'No IMAP mailbox' : 'Kein IMAP-Postfach');
    },
    google_microsoft: async (ctx) => {
      const r = await get(ctx, '/api/agency/oauth');
      const en = isEn(ctx);
      const on = [r.google?.client_id && r.google?.secret_set && 'Google', r.microsoft?.client_id && r.microsoft?.secret_set && 'Microsoft'].filter(Boolean) as string[];
      return on.length ? ok(`${en ? 'OAuth app' : 'OAuth-App'}: ${on.join(', ')}`) : missing(en ? 'No OAuth app configured' : 'Keine OAuth-App eingetragen');
    },
    mcp: async (ctx) => {
      const keys: any[] = await get(ctx, '/api/agency/api-keys');
      const en = isEn(ctx);
      return keys.length ? ok(en ? plural(keys.length, 'agency key', 'agency keys') : plural(keys.length, 'Agentur-Schlüssel', 'Agentur-Schlüssel')) : info(en ? 'Ready – create an agency key' : 'Bereit – Agentur-Schlüssel anlegen');
    },
    norman: async (ctx) => {
      const keys: any[] = await get(ctx, '/api/agency/api-keys');
      const en = isEn(ctx);
      let links = 0;
      try {
        links = Number(app.db.get(`SELECT COUNT(*) n FROM invoice_links WHERE provider = 'norman'`)?.n ?? 0);
      } catch {
        /* invoice links module missing */
      }
      if (links) return ok(en ? `${plural(links, 'invoice', 'invoices')} linked` : `${plural(links, 'Rechnung', 'Rechnungen')} verknüpft`);
      return keys.length ? partial(en ? 'Key present – no invoice linked yet' : 'Schlüssel da – noch keine Rechnung verknüpft') : missing(en ? 'No agency key for Norman' : 'Kein Agentur-Schlüssel für Norman');
    },
    todoist: async (ctx) => {
      const r = await get(ctx, '/api/agency/todoist');
      const en = isEn(ctx);
      if (!r.token_set) return missing(en ? 'No Todoist token' : 'Kein Todoist-Token');
      return r.enabled ? ok(r.account?.name ? `${en ? 'Account' : 'Konto'} ${r.account.name}` : en ? 'Sync on' : 'Abgleich an') : partial(en ? 'Token present – sync off' : 'Token da – Abgleich aus');
    },
    postiz: (ctx) => (postizConfig(app) ? ok(t(ctx, 'Postiz verbunden', 'Postiz connected')) : missing(t(ctx, 'Keine Postiz-Adresse/-Schlüssel', 'No Postiz URL/key'))),
    supabase: async (ctx) => {
      const r = await get(ctx, '/api/agency/supabase');
      const en = isEn(ctx);
      if (!r.key_set || !r.url) return missing(en ? 'No Supabase credentials' : 'Keine Supabase-Zugangsdaten');
      if (r.state?.error) return partial(`${en ? 'Error' : 'Fehler'}: ${String(r.state.error).slice(0, 80)}`);
      return r.enabled ? ok(en ? 'Mirror running' : 'Spiegel läuft') : partial(en ? 'Disabled' : 'Ausgeschaltet');
    },
  };
  return { location, agency };
}

async function run(p: Probe | undefined, ctx: Ctx, loc: string): Promise<ProbeResult | undefined> {
  if (!p) return undefined;
  try {
    return await p(ctx, loc);
  } catch (e) {
    const status = (e as { status?: number }).status;
    if (status === 404) return { status: 'unavailable', detail: t(ctx, 'Modul nicht installiert', 'Module not installed') };
    if (status === 403) return info(t(ctx, 'Wird von der Agentur eingerichtet', 'Set up by the agency'));
    return { status: 'unavailable', detail: (e as Error).message.slice(0, 120) };
  }
}

const out = (e: CatalogEntry, r: ProbeResult, en: boolean) => ({ ...localizeCatalogEntry(e, en), ...r });

/** Other modules add entries with their own probes: app.services.catalogExtra = [...(…), { entry, agency?, location? }]. */
export interface CatalogExtra {
  entry: CatalogEntry;
  agency?: Probe;
  location?: Probe;
}

export const integrationsCatalogModule: Module = {
  name: 'integrations-catalog',
  register(app) {
    const p = probes(app);
    const entries = (): CatalogEntry[] => {
      const extras: CatalogExtra[] = app.services.catalogExtra ?? [];
      for (const x of extras) {
        if (x.agency) p.agency[x.entry.key] = x.agency;
        if (x.location) p.location[x.entry.key] = x.location;
      }
      return [...CATALOG, ...extras.map((x) => x.entry)];
    };

    app.router.get('/api/integrations/catalog', 'location', async (ctx) => {
      const isAdmin = ctx.user?.role === 'admin';
      const en = isEn(ctx);
      const items = [];
      for (const e of entries()) {
        const r = (await run(p.location[e.key], ctx, ctx.locationId)) ?? (isAdmin ? await run(p.agency[e.key], ctx, ctx.locationId) : undefined) ?? info(en ? 'Set up by the agency' : 'Wird von der Agentur eingerichtet');
        items.push(out(e, r, en));
      }
      return { scope: 'location', categories: CATEGORIES, items };
    });

    app.router.get('/api/agency/integrations/catalog', 'admin', async (ctx) => {
      const locs = app.db.all('SELECT id FROM locations ORDER BY name').map((l) => String(l.id));
      const en = isEn(ctx);
      const items = [];
      for (const e of entries()) {
        const own = await run(p.agency[e.key], ctx, '');
        const perLocation = e.scope !== 'agency' && e.key !== 'google_microsoft' && p.location[e.key];
        let agg: ProbeResult | undefined;
        if (perLocation) {
          const results: ProbeResult[] = [];
          for (const l of locs) results.push((await run(p.location[e.key], ctx, l))!);
          agg = aggregate(results, en);
        }
        const r = own && agg ? { status: own.status === 'ok' || agg.status === 'ok' ? 'ok' : own.status, detail: `${own.detail} · ${agg.detail}` } : (own ?? agg ?? info(en ? 'Ready' : 'Bereit'));
        items.push(out(e, r as ProbeResult, en));
      }
      return { scope: 'agency', categories: CATEGORIES, locations: locs.length, items };
    });
  },
};

