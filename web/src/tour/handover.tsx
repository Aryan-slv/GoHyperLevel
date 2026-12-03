import { useEffect, useState } from 'react';
import { api, d } from '../api';
import { Icon } from '../icons';
import { useSession } from '../session';
import { useAcademy } from './progress';
import { Badge, Link, Spinner } from '../ui';
import { useLocale } from '../i18n';

/**
 * „Übergabe-Status“: what is set up and what is still missing, who has access and what needs
 * attention – read from the existing status endpoints (which never return secrets), so a successor
 * sees at a glance what is left to do. Agency only.
 */

type State = 'ok' | 'missing' | 'off' | 'unknown';
interface Check {
  key: string;
  label: string;
  scope: 'location' | 'agency';
  /** Where to set it up. */
  to: string;
  /** Not having it is fine (optional feature) – shown grey instead of red. */
  optional?: boolean;
  load: () => Promise<{ state: State; detail: string }>;
}

const ok = (detail: string) => ({ state: 'ok' as const, detail });
const missing = (detail: string) => ({ state: 'missing' as const, detail });
const off = (detail: string) => ({ state: 'off' as const, detail });

const CHECK_LABELS_EN: Record<string, string> = {
  email: 'Email sending',
  sms: 'SMS sending',
  invoices: 'Invoice details (IBAN, tax ID)',
  channels: 'WhatsApp, Messenger, Instagram',
  telephony: 'Telephony (Twilio)',
  phone: 'Browser phone',
  ai: 'AI assistant',
  voice: 'AI phone agent',
  stripe: 'Stripe (online payment)',
  google: 'Google reviews / Business Profile',
  livechat: 'Website chat',
  social: 'Social Planner (Postiz)',
  helpdesk: 'Service (tickets, assignment, support mailbox)',
  hubspot: 'HubSpot migration',
  branding: 'White-label (name, logo, app domain)',
  domains: 'Custom domains',
  oauth: 'Google / Microsoft sign-in (OAuth)',
  mail: 'Mailbox sync (IMAP)',
  supabase: 'Supabase mirror',
  todoist: 'Todoist sync',
  saas: 'SaaS mode (agency Stripe)',
  backups: 'Daily backups',
  mcp: 'Agency API / MCP keys',
  mobile: 'Android app (phone paired)',
};

const EXACT_DETAIL_EN: Record<string, string> = {
  'Nur speichern – es geht keine E-Mail raus': 'Save only – no emails are sent',
  'Nur speichern': 'Save only',
  'HTTP-Gateway': 'HTTP gateway',
  'IBAN und Steuerangaben hinterlegt': 'IBAN and tax details configured',
  'IBAN fehlt': 'IBAN missing',
  'Steuernummer / USt-ID fehlt': 'Tax ID / VAT ID missing',
  'Nicht verbunden': 'Not connected',
  bereit: 'ready',
  'Nicht eingerichtet': 'Not set up',
  Aus: 'Off',
  an: 'on',
  'Aus oder kein Anthropic-Schlüssel': 'Off or no Anthropic key',
  'Telefonie nicht bereit': 'Telephony not ready',
  'Webhook-Signing-Secret fehlt – Zahlungen werden nicht verbucht': 'Webhook signing secret missing – payments will not be recorded',
  'Unternehmensprofil neu verbinden': 'Reconnect Business Profile',
  'Unternehmensprofil verbunden': 'Business Profile connected',
  'Postiz verbunden, aber keine Kanäle': 'Postiz connected, but no channels',
  'Postiz nicht verbunden': 'Postiz not connected',
  'Nicht eingerichtet (Zuweisung manuell, kein Support-Postfach)': 'Not set up (manual assignment, no support mailbox)',
  'Import läuft gerade': 'Import currently running',
  'Import unterbrochen – unter Einstellungen → Import fortsetzen': 'Import interrupted – resume under Settings → Import',
  'Verbunden, aber noch nicht importiert': 'Connected, but not imported yet',
  'Kein Umzug aus HubSpot': 'No migration from HubSpot',
  'Name und Logo der Agentur fehlen': 'Agency name and logo missing',
  'Keine eingetragen': 'None entered',
  'Keine OAuth-App': 'No OAuth app',
  'Kein Postfach': 'No mailbox',
  'Webhook-Signing-Secret fehlt': 'Webhook signing secret missing',
  'Nicht genutzt': 'Not used',
  'Automatische Backups sind aus (PGHL_BACKUPS=0)': 'Automatic backups are off (PGHL_BACKUPS=0)',
  'Noch kein Backup vorhanden': 'No backup yet',
  'Keiner angelegt': 'None created',
  'Die App ist noch nicht hochgeladen': 'The app has not been uploaded yet',
  'Konnte nicht geprüft werden': 'Could not be checked',
};

function trDetail(detail: string, en: boolean): string {
  if (!en) return detail;
  if (EXACT_DETAIL_EN[detail]) return EXACT_DETAIL_EN[detail];
  let m: RegExpExecArray | null;
  if ((m = /^Fehlt: (.+)$/.exec(detail))) return `Missing: ${m[1]}`;
  if ((m = /^Modus: (.+)$/.exec(detail))) return `Mode: ${m[1]}`;
  if ((m = /^(\d+) Kanäle$/.exec(detail))) return `${m[1]} channels`;
  if ((m = /^(\d+) offene Tickets ohne Zuständige$/.exec(detail))) return `${m[1]} open tickets without an owner`;
  if ((m = /^Importiert am (.+?)( · Token noch verbunden \(nach dem Umzug trennen\))?$/.exec(detail))) {
    return `Imported on ${m[1]}${m[2] ? ' · Token still connected (disconnect after migration)' : ''}`;
  }
  if ((m = /^(\d+) von (\d+) nicht aktiv: (.+)$/.exec(detail))) return `${m[1]} of ${m[2]} inactive: ${m[3]}`;
  if ((m = /^(\d+) aktiv$/.exec(detail))) return `${m[1]} active`;
  if ((m = /^Letztes Backup vom (.+)$/.exec(detail))) return `Last backup from ${m[1]}`;
  if ((m = /^Letztes Backup (.+)$/.exec(detail))) return `Last backup ${m[1]}`;
  if ((m = /^(\d+) Schlüssel \((.+)\)$/.exec(detail))) return `${m[1]} keys (${m[2]})`;
  if ((m = /^(\d+) Handys? gekoppelt(.*)$/.exec(detail))) return `${m[1]} ${m[1] === '1' ? 'phone' : 'phones'} paired${m[2]}`;
  if ((m = /^Noch kein Handy gekoppelt(.*)$/.exec(detail))) return `No phone paired yet${m[1]}`;
  return detail
    .replace('verbunden · Live', 'connected · Live')
    .replace('verbunden · Testmodus', 'connected · Test mode')
    .replace(' · Live', ' · Live')
    .replace(' · Testmodus', ' · Test mode')
    .replace(' (noch nicht aktiv)', ' (not active yet)')
    .replace('keine eigene Domain', 'no custom domain')
    .replace('automatische Zuweisung', 'auto-assignment')
    .replace('E-Mail → Ticket', 'Email → Ticket')
    .replace('Hilfe-Center öffentlich', 'Public Help Center');
}

const CHECKS: Check[] = [
  {
    key: 'email',
    label: 'E-Mail-Versand',
    scope: 'location',
    to: 'settings/messaging',
    load: async () => {
      const l = await api.get('/api/location');
      const e = l.settings?.email ?? {};
      return e.provider && e.provider !== 'log' ? ok(`SMTP ${e.host ?? ''}`.trim()) : missing('Nur speichern – es geht keine E-Mail raus');
    },
  },
  {
    key: 'sms',
    label: 'SMS-Versand',
    scope: 'location',
    to: 'settings/messaging',
    optional: true,
    load: async () => {
      const l = await api.get('/api/location');
      const p = l.settings?.sms?.provider;
      return p && p !== 'log' ? ok(p === 'twilio' ? 'Twilio' : 'HTTP-Gateway') : off('Nur speichern');
    },
  },
  {
    key: 'invoices',
    label: 'Rechnungsdaten (IBAN, Steuernummer)',
    scope: 'location',
    to: 'settings/billing',
    load: async () => {
      const l = await api.get('/api/location');
      const s = l.settings?.invoices ?? {};
      return s.iban && (s.tax_id || s.small_business) ? ok('IBAN und Steuerangaben hinterlegt') : missing(!s.iban ? 'IBAN fehlt' : 'Steuernummer / USt-ID fehlt');
    },
  },
  {
    key: 'channels',
    label: 'WhatsApp, Messenger, Instagram',
    scope: 'location',
    to: 'settings/channels',
    optional: true,
    load: async () => {
      const m = await api.get('/api/settings/meta');
      const on = [m.whatsapp?.configured && 'WhatsApp', m.messenger?.configured && 'Messenger', m.instagram?.configured && 'Instagram'].filter(Boolean);
      return on.length ? ok(on.join(', ')) : off('Nicht verbunden');
    },
  },
  {
    key: 'telephony',
    label: 'Telefonie (Twilio)',
    scope: 'location',
    to: 'settings/telephony',
    optional: true,
    load: async () => {
      const s = await api.get('/api/calls/status');
      return s.ready ? ok((s.numbers ?? []).join(', ') || 'bereit') : off(s.missing?.length ? `Fehlt: ${s.missing.join(', ')}` : 'Nicht eingerichtet');
    },
  },
  {
    key: 'phone',
    label: 'Browser-Telefon',
    scope: 'location',
    to: 'settings/telephony',
    optional: true,
    load: async () => {
      const s = await api.get('/api/phone/status');
      return s.enabled && s.ready ? ok('bereit') : off(s.enabled ? `Fehlt: ${(s.missing ?? []).join(', ')}` : 'Aus');
    },
  },
  {
    key: 'ai',
    label: 'KI-Assistent',
    scope: 'location',
    to: 'settings/ai',
    optional: true,
    load: async () => {
      const s = await api.get('/api/ai/status');
      return s.enabled ? ok(s.assistant_name || 'an') : off('Aus oder kein Anthropic-Schlüssel');
    },
  },
  {
    key: 'voice',
    label: 'KI-Telefonagent',
    scope: 'location',
    to: 'settings/telephony',
    optional: true,
    load: async () => {
      const s = await api.get('/api/voice-ai/settings');
      const mode = s.settings?.mode ?? 'off';
      return mode !== 'off' ? (s.ai_ready && s.telephony_ready ? ok(`Modus: ${mode}`) : missing(s.ai_problem || 'Telefonie nicht bereit')) : off('Aus');
    },
  },
  {
    key: 'stripe',
    label: 'Stripe (Online-Zahlung)',
    scope: 'location',
    to: 'settings/stripe',
    optional: true,
    load: async () => {
      const s = await api.get('/api/stripe');
      if (!s.connected) return off('Nicht verbunden');
      return s.webhook_set ? ok(`${s.account?.name ?? 'verbunden'}${s.live ? ' · Live' : ' · Testmodus'}`) : missing('Webhook-Signing-Secret fehlt – Zahlungen werden nicht verbucht');
    },
  },
  {
    key: 'google',
    label: 'Google-Bewertungen / Unternehmensprofil',
    scope: 'location',
    to: 'settings/reviews',
    optional: true,
    load: async () => {
      const [b, p] = await Promise.all([api.get('/api/google-reviews/business').catch(() => ({})), api.get('/api/google-reviews/settings').catch(() => ({}))]);
      if (b.connected) return b.needs_reconnect ? missing('Unternehmensprofil neu verbinden') : ok(b.location_title || 'Unternehmensprofil verbunden');
      return p.api_key_set && p.place_id ? ok(p.place_name || 'Places API') : off('Nicht verbunden');
    },
  },
  {
    key: 'livechat',
    label: 'Website-Chat',
    scope: 'location',
    to: 'settings/chat',
    optional: true,
    load: async () => {
      const s = await api.get('/api/livechat');
      return s.enabled ? ok('an') : off('Aus');
    },
  },
  {
    key: 'social',
    label: 'Social Planner (Postiz)',
    scope: 'location',
    to: 'social',
    optional: true,
    load: async () => {
      const s = await api.get('/api/social');
      return s.configured ? (s.channels?.length ? ok(`${s.channels.length} Kanäle`) : missing('Postiz verbunden, aber keine Kanäle')) : off('Postiz nicht verbunden');
    },
  },
  {
    key: 'helpdesk',
    label: 'Service (Tickets, Zuweisung, Support-Postfach)',
    scope: 'location',
    to: 'settings/helpdesk',
    optional: true,
    load: async () => {
      const [h, open] = await Promise.all([api.get('/api/helpdesk/settings'), api.get('/api/tickets?state=open&owner=none&limit=1').catch(() => ({ total: 0 }))]);
      const s = h.settings ?? {};
      const on = [
        s.assignment?.mode && s.assignment.mode !== 'manual' && 'automatische Zuweisung',
        s.email_to_ticket?.mode && s.email_to_ticket.mode !== 'off' && 'E-Mail → Ticket',
        s.help_center?.enabled && 'Hilfe-Center öffentlich',
      ].filter(Boolean);
      if (open.total) return missing(`${open.total} offene Tickets ohne Zuständige`);
      return on.length ? ok(on.join(', ')) : off('Nicht eingerichtet (Zuweisung manuell, kein Support-Postfach)');
    },
  },
  {
    key: 'hubspot',
    label: 'Umzug aus HubSpot',
    scope: 'location',
    to: 'settings/import',
    optional: true,
    load: async () => {
      const s = await api.get('/api/import/hubspot');
      const job = s.job;
      if (job?.status === 'running') return ok('Import läuft gerade');
      if (job && job.status !== 'done') return missing('Import unterbrochen – unter Einstellungen → Import fortsetzen');
      if (job) return ok(`Importiert am ${d(job.finished_at ?? job.updated_at)}${s.connection?.connected ? ' · Token noch verbunden (nach dem Umzug trennen)' : ''}`);
      return s.connection?.connected ? missing('Verbunden, aber noch nicht importiert') : off('Kein Umzug aus HubSpot');
    },
  },
  {
    key: 'branding',
    label: 'White-Label (Name, Logo, App-Domain)',
    scope: 'agency',
    to: 'agency/branding',
    load: async () => {
      const b = await api.get('/api/agency/branding');
      const dom = b.app_domain ? `${b.app_domain}${b.app_domain_status?.status === 'active' ? '' : ' (noch nicht aktiv)'}` : 'keine eigene Domain';
      return b.name && b.name !== 'HyperLevel' ? ok(`${b.name} · ${dom}`) : missing('Name und Logo der Agentur fehlen');
    },
  },
  {
    key: 'domains',
    label: 'Eigene Domains',
    scope: 'agency',
    to: 'agency/domains',
    optional: true,
    load: async () => {
      const s = await api.get('/api/agency/domains');
      const list: any[] = s.domains ?? [];
      if (!list.length) return off('Keine eingetragen');
      const bad = list.filter((x) => x.status !== 'active');
      return bad.length ? missing(`${bad.length} von ${list.length} nicht aktiv: ${bad.map((x) => x.domain).slice(0, 3).join(', ')}`) : ok(`${list.length} aktiv`);
    },
  },
  {
    key: 'oauth',
    label: 'Google-/Microsoft-Anmeldung (OAuth)',
    scope: 'agency',
    to: 'agency/integrations/setup',
    optional: true,
    load: async () => {
      const s = await api.get('/api/agency/oauth');
      const on = [s.google?.configured && 'Google', s.microsoft?.configured && 'Microsoft'].filter(Boolean);
      return on.length ? ok(on.join(', ')) : off('Keine OAuth-App');
    },
  },
  {
    key: 'mail',
    label: 'Postfach-Sync (IMAP)',
    scope: 'agency',
    to: 'agency/integrations/setup',
    optional: true,
    load: async () => {
      const list: any[] = await api.get('/api/agency/mail-accounts');
      const on = list.filter((m) => m.enabled);
      return on.length ? ok(on.map((m) => m.own_address || m.username).join(', ')) : off('Kein Postfach');
    },
  },
  {
    key: 'supabase',
    label: 'Supabase-Spiegel',
    scope: 'agency',
    to: 'agency/integrations/setup',
    optional: true,
    load: async () => {
      const s = await api.get('/api/agency/supabase');
      return s.enabled && s.key_set ? ok(s.url) : off('Aus');
    },
  },
  {
    key: 'todoist',
    label: 'Todoist-Abgleich',
    scope: 'agency',
    to: 'agency/integrations/setup',
    optional: true,
    load: async () => {
      const s = await api.get('/api/agency/todoist');
      return s.enabled && s.token_set ? ok(s.account?.name ?? 'an') : off('Aus');
    },
  },
  {
    key: 'saas',
    label: 'SaaS-Modus (Agentur-Stripe)',
    scope: 'agency',
    to: 'agency/saas',
    optional: true,
    load: async () => {
      const s = await api.get('/api/saas/settings');
      return s.connected ? (s.webhook_set ? ok(`${s.account?.name ?? 'verbunden'}${s.live ? ' · Live' : ' · Testmodus'}`) : missing('Webhook-Signing-Secret fehlt')) : off('Nicht genutzt');
    },
  },
  {
    key: 'backups',
    label: 'Tägliche Backups',
    scope: 'agency',
    to: 'settings/locations',
    load: async () => {
      const s = await api.get('/api/admin/backups');
      if (!s.enabled) return missing('Automatische Backups sind aus (PGHL_BACKUPS=0)');
      const latest = (s.backups ?? [])[0];
      if (!latest) return missing('Noch kein Backup vorhanden');
      const age = (Date.now() - new Date(latest.at).getTime()) / 864e5;
      return age > 2 ? missing(`Letztes Backup vom ${d(latest.at)}`) : ok(`Letztes Backup ${d(latest.at)}`);
    },
  },
  {
    key: 'mcp',
    label: 'Agentur-API / MCP-Schlüssel',
    scope: 'agency',
    to: 'agency/api',
    optional: true,
    load: async () => {
      const list: any[] = await api.get('/api/agency/api-keys');
      return list.length ? ok(`${list.length} Schlüssel (${list.map((k) => k.name).slice(0, 3).join(', ')})`) : off('Keiner angelegt');
    },
  },
  {
    key: 'mobile',
    label: 'Android-App (Handy gekoppelt)',
    scope: 'agency',
    to: 'settings/account',
    optional: true,
    load: async () => {
      const [release, devices] = await Promise.all([api.get('/api/mobile/app').catch(() => null), api.get('/api/mobile/devices').catch(() => [])]);
      if (!release) return off('Die App ist noch nicht hochgeladen');
      const list: any[] = Array.isArray(devices) ? devices : [];
      const version = release.version_name ? ` · App ${release.version_name}` : '';
      return list.length ? ok(`${list.length} ${list.length === 1 ? 'Handy' : 'Handys'} gekoppelt${version}`) : off(`Noch kein Handy gekoppelt${version}`);
    },
  },
];

type Result = { state: State; detail: string };
const ICON: Record<State, string> = { ok: '✓', missing: '!', off: '–', unknown: '?' };

export function Handover() {
  const en = useLocale() === 'en';
  const session = useSession();
  const sandbox = useAcademy()?.sandbox?.id;
  const [res, setRes] = useState<Record<string, Result>>({});
  const [users, setUsers] = useState<any[] | null>(null);
  const [projects, setProjects] = useState<any[] | null>(null);
  useEffect(() => {
    setRes({});
    for (const c of CHECKS)
      c.load()
        .catch(() => ({ state: 'unknown' as const, detail: 'Konnte nicht geprüft werden' }))
        .then((r) => setRes((cur) => ({ ...cur, [c.key]: r })));
    api.get<any[]>('/api/users').then(setUsers).catch(() => setUsers([]));
    api.get<any[]>('/api/agency/projects').then(setProjects).catch(() => setProjects([]));
  }, [session.locationId]);
  // The practice company's made-up tasks and messages are not real open items.
  const real = (projects ?? []).filter((p) => p.id !== sandbox);

  const admins = (users ?? []).filter((u) => u.role === 'admin');
  const no2fa = admins.filter((u) => !u.totp_enabled);
  const down = real.filter((p) => p.profile?.website && p.profile?.uptime?.last && !p.profile.uptime.last.ok);
  const overdue = real.reduce((s, p) => s + (p.stats?.overdue_tasks ?? 0), 0);
  const unread = real.reduce((s, p) => s + (p.stats?.unread ?? 0), 0);
  const required = CHECKS.filter((c) => !c.optional);
  const crit: { text: string; to: string }[] = [
    ...no2fa.map((u) => ({
      text: en ? `${u.name} (Admin) has no two-factor sign-in` : `${u.name} (Admin) hat keinen Zwei-Faktor-Login`,
      to: 'settings/account',
    })),
    ...required
      .filter((c) => res[c.key]?.state === 'missing')
      .map((c) => ({
        text: `${en ? (CHECK_LABELS_EN[c.key] ?? c.label) : c.label}: ${trDetail(res[c.key].detail, en)}`,
        to: c.to,
      })),
    ...CHECKS.filter((c) => c.optional && res[c.key]?.state === 'missing').map((c) => ({
      text: `${en ? (CHECK_LABELS_EN[c.key] ?? c.label) : c.label}: ${trDetail(res[c.key].detail, en)}`,
      to: c.to,
    })),
    ...down.map((p) => ({
      text: en ? `Website of “${p.name}” is unreachable` : `Website von „${p.name}“ ist nicht erreichbar`,
      to: 'agency/projects',
    })),
    ...(overdue
      ? [{ text: en ? `${overdue} overdue task${overdue === 1 ? '' : 's'} across all projects` : `${overdue} überfällige Aufgabe${overdue === 1 ? '' : 'n'} in allen Projekten`, to: 'agency/tasks' }]
      : []),
    ...(unread > 20
      ? [{ text: en ? `${unread} unread messages across all projects` : `${unread} ungelesene Nachrichten in allen Projekten`, to: 'agency/projects' }]
      : []),
  ];
  const loc = session.locations.find((l) => l.id === session.locationId)?.name ?? '';
  const done = CHECKS.filter((c) => res[c.key]?.state === 'ok').length;

  const Row = ({ c }: { c: Check }) => {
    const r = res[c.key];
    const st = r?.state ?? 'unknown';
    const tone = st === 'ok' ? 'ok' : st === 'missing' ? 'bad' : 'off';
    return (
      <li className={`ho-row ${tone}`}>
        <span className="ho-ico" aria-label={st}>{r ? ICON[st] : '…'}</span>
        <span className="grow">
          {en ? (CHECK_LABELS_EN[c.key] ?? c.label) : c.label}
          <small>{r ? trDetail(r.detail, en) : en ? 'checking…' : 'wird geprüft …'}</small>
        </span>
        <Link to={c.to} className="small">
          {st === 'ok' ? (en ? 'View' : 'Ansehen') : en ? 'Set up' : 'Einrichten'}
        </Link>
      </li>
    );
  };

  return (
    <div className="card handover" data-tour="academy-handover">
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'baseline' }}>
        <h2>
          <Icon name="shield" size={18} /> {en ? 'Handover status' : 'Übergabe-Status'}
        </h2>
        <span className="muted small">
          {en ? `${done} of ${CHECKS.length} items set up · Secrets are never shown` : `${done} von ${CHECKS.length} Punkten eingerichtet · Geheimnisse werden nie angezeigt`}
        </span>
      </div>
      <div className="ho-grid">
        <div>
          <h3>{en ? 'Open items' : 'Offene Punkte'}</h3>
          {users === null || projects === null ? (
            <Spinner />
          ) : crit.length ? (
            <ul className="ho-list">
              {crit.map((c, i) => (
                <li key={i} className="ho-row bad">
                  <span className="ho-ico">!</span>
                  <span className="grow">{c.text}</span>
                  <Link to={c.to} className="small">
                    {en ? 'Open' : 'Öffnen'}
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p className="tour-ok">
              <Icon name="ok" size={15} /> {en ? 'Nothing urgent open.' : 'Nichts Dringendes offen.'}
            </p>
          )}
          <h3 style={{ marginTop: 14 }}>{en ? 'Who has access?' : 'Wer hat Zugang?'}</h3>
          {users === null ? (
            <Spinner />
          ) : (
            <ul className="ho-list">
              {users.map((u) => (
                <li key={u.id} className="ho-row">
                  <span className="ho-ico">{u.role === 'admin' ? <Icon name="lock" size={14} /> : <Icon name="contact" size={14} />}</span>
                  <span className="grow">
                    {u.name} <span className="muted small">{u.email}</span>
                    <small>
                      {u.role === 'admin'
                        ? en ? 'Agency admin – sees everything' : 'Agentur-Admin – sieht alles'
                        : en
                          ? `Member · ${u.locations?.length ?? 0} sub-account(s) · ${u.permissions ? `${u.permissions.length} areas` : 'all areas'}`
                          : `Mitglied · ${u.locations?.length ?? 0} Sub-Account(s) · ${u.permissions ? `${u.permissions.length} Bereiche` : 'alle Bereiche'}`}
                    </small>
                  </span>
                  {u.totp_enabled ? <Badge tone="green">2FA</Badge> : <Badge tone={u.role === 'admin' ? 'red' : 'gray'}>{en ? 'no 2FA' : 'ohne 2FA'}</Badge>}
                </li>
              ))}
            </ul>
          )}
          <p className="muted small">
            {en ? (
              <>Manage access under <Link to="settings/team">Settings → Team</Link>, client logins under <Link to="agency/clients">Agency → Clients</Link>.</>
            ) : (
              <>Zugänge verwaltest du unter <Link to="settings/team">Einstellungen → Team</Link>, Kunden-Logins unter <Link to="agency/clients">Agentur → Kunden</Link>.</>
            )}
          </p>
        </div>
        <div>
          <h3>{en ? `This sub-account${loc ? `: ${loc}` : ''}` : `Dieser Sub-Account${loc ? `: ${loc}` : ''}`}</h3>
          <ul className="ho-list">
            {CHECKS.filter((c) => c.scope === 'location').map((c) => (
              <Row key={c.key} c={c} />
            ))}
          </ul>
        </div>
        <div>
          <h3>{en ? 'Agency & server' : 'Agentur & Server'}</h3>
          <ul className="ho-list">
            {CHECKS.filter((c) => c.scope === 'agency').map((c) => (
              <Row key={c.key} c={c} />
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
}
