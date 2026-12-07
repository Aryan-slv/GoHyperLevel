import { useEffect, useState } from 'react';
import { Icon } from '../icons';
import { api, dt } from '../api';
import { useSession } from '../session';
import { PermissionPicker } from './PermissionPicker';
import { AiSettings } from './AiAssistant';
import { MetaSettings } from './MetaChannels';
import { MoreChannelSettings } from './ChannelSettings';
import { EMAIL_PROVIDER_OPTIONS, ProviderPanel, SMS_PROVIDER_OPTIONS, isApiProvider } from './ChannelProviders';
import { IosAppCard } from '../ios/IosAppCard';
import { PushSettings } from './PushSettings';
import { AppDevices } from './MobileApp';
import { StripeSettings } from './Stripe';
import { Slot } from '../slots';
import { TelephonySettings } from './Calls';
import { BrowserPhoneSettings } from './Phone';
import { VoiceAiSettings } from './VoiceAi';
import { GoogleReviewSettings } from './GoogleReviews';
import { GoogleBusinessSettings } from './GoogleBusiness';
import { CalendarConnections } from './OAuthConnect';
import { SignInMethods } from './SignInMethods';
import { Badge, Check, CodeBox, Empty, Field, Input, Link, Modal, PageHead, Select, Spinner, Textarea, act, confirmAsk, navigate, toast, useLoad } from '../ui';
import { LearnLink } from '../tour/learn';
import { SubscriptionSettings } from './SaasBilling';
import { InvoiceSettings } from './InvoiceSettings';
import { useAppInfo } from '../demo';
import { HelpdeskSettings } from './HelpdeskSettings';
import { RestHooksPanel } from './RestHooks';
import { HubSpotImport } from './HubSpotImport';
import { AiTools } from './AiTools';
import { AiConnections } from './AiConnections';
import { SignupLink } from '../referrals';
import { TagSettings } from './TagMeta';
import { QrButton } from '../QrCode';
import { MailboxSettings, MailboxTransportPanel } from './Mailboxes';
import { Appearance } from '../theme/Appearance';
import { PageSuspense, lazyPages } from '../lazy';
import { UmzugPointer } from './UmzugPointer';
import { fmtDateTime, tr, useT } from '../i18n';
import { LanguageField } from '../i18n/LanguageMenu';
import { MoreFields, ProOnly, SimpleOnly } from '../areas/fields';
import { SettingsTabs } from '../areas/SettingsTabs';
import { SetupChecklist } from '../areas/SetupChecklist';
import { FieldCleanup } from './FieldCleanup';

const { VoiceSettingsPage } = lazyPages(() => import('./Voice'), 'VoiceSettingsPage');
const { UmzugAssistent } = lazyPages(() => import('./UmzugAssistent'), 'UmzugAssistent');
const { UmzugZustellung } = lazyPages(() => import('./UmzugZustellung'), 'UmzugZustellung');
const { TeamInboxSettings } = lazyPages(() => import('./TeamInboxSettings'), 'TeamInboxSettings');
const { CogneeSettings } = lazyPages(() => import('./CogneeSettings'), 'CogneeSettings');
const { ConsentSettings } = lazyPages(() => import('./Consent'), 'ConsentSettings');
const { CloudAccount } = lazyPages(() => import('./Cloud'), 'CloudAccount');
const { CustomValuesSettings } = lazyPages(() => import('./CustomValues'), 'CustomValuesSettings');

function useLocationSettings() {
  const loc = useLoad(() => api.get('/api/location'), []);
  const save = async (patch: any) => {
    const r = await act(() => api.patch('/api/location', patch), tr('settings')('Gespeichert'));
    if (r) loc.setData(r);
  };
  return { loc, save };
}

function Company() {
  const t = useT('settings');
  const { loc, save } = useLocationSettings();
  const session = useSession();
  const [l, setL] = useState<any>();
  useEffect(() => setL(loc.data), [loc.data]);
  if (!l) return <Spinner />;
  return (
    <div className="card" style={{ maxWidth: 720 }} data-tour="settings-company">
      <div className="grid2">
        <Field label={t('Firmenname')}>
          <Input value={l.name} onChange={(v) => setL({ ...l, name: v })} />
        </Field>
        <Field label={t('Zeitzone')}>
          <TimezonePicker value={l.timezone} onChange={(v) => setL({ ...l, timezone: v })} />
        </Field>
        <Field label={t('E-Mail (bekommt Team-Benachrichtigungen)')}>
          <Input value={l.email} onChange={(v) => setL({ ...l, email: v })} />
        </Field>
        <Field label={t('Telefon')}>
          <Input value={l.phone} onChange={(v) => setL({ ...l, phone: v })} />
        </Field>
      </div>
      <Field label={t('Adresse (Impressum, Rechnungen, E-Mail-Fuß)')}>
        <Textarea value={l.address} onChange={(v) => setL({ ...l, address: v })} rows={3} />
      </Field>
      <MoreFields id="settings-company" values={[l.website, l.logo_url]}>
        <div className="grid2">
          <Field label={t('Webseite')}>
            <Input value={l.website} onChange={(v) => setL({ ...l, website: v })} />
          </Field>
          <Field label={t('Logo-URL')}>
            <Input value={l.logo_url} onChange={(v) => setL({ ...l, logo_url: v })} />
          </Field>
        </div>
      </MoreFields>
      <button className="btn" onClick={() => save({ name: l.name, timezone: l.timezone, email: l.email, phone: l.phone, website: l.website, logo_url: l.logo_url, address: l.address }).then(session.reload)}>
        {t('Speichern')}
      </button>
    </div>
  );
}

function EmailSms() {
  const t = useT('settings');
  const { loc, save } = useLocationSettings();
  const [s, setS] = useState<any>();
  const [to, setTo] = useState('');
  const inbound = useLoad(() => api.get('/api/settings/inbound'), []);
  useEffect(() => setS(loc.data?.settings), [loc.data]);
  if (!s) return <Spinner />;
  const e = s.email ?? { provider: 'log' };
  const m = s.sms ?? { provider: 'log' };
  const setE = (p: any) => setS({ ...s, email: { ...e, ...p } });
  const setM = (p: any) => setS({ ...s, sms: { ...m, ...p } });
  return (
    <div className="row" style={{ alignItems: 'flex-start' }}>
      <div className="card" style={{ flex: '1 1 380px' }} data-tour="settings-email">
        <h2><Icon name="email" size={18} /> {t('E-Mail-Versand')}</h2>
        <Field label={t('Anbieter')}>
          <Select value={e.provider} onChange={(v) => setE({ provider: v })} options={[['log', t('Nur speichern (Test, kein Versand)')], ['smtp', t('SMTP (eigenes Postfach)')], ['mailbox', t('Verbundenes Postfach (Gmail / Outlook)')], ...EMAIL_PROVIDER_OPTIONS]} />
        </Field>
        {e.provider === 'smtp' && (
          <>
            <p className="muted small">{t('Kostenlos mit deinem vorhandenen Postfach: Hostinger-Mail (smtp.hostinger.com:465), Gmail (smtp.gmail.com:587 + App-Passwort), Brevo-Gratis (300/Tag)…')}</p>
            <div className="grid2">
              <Field label={t('SMTP-Server')}>
                <Input value={e.host} onChange={(v) => setE({ host: v })} placeholder="smtp.hostinger.com" />
              </Field>
              <Field label={t('Absender-E-Mail')}>
                <Input value={e.fromEmail} onChange={(v) => setE({ fromEmail: v })} placeholder={t('= Benutzer')} />
              </Field>
              <Field label={t('Benutzer')}>
                <Input value={e.user} onChange={(v) => setE({ user: v })} autoComplete="off" />
              </Field>
              <Field label={t('Passwort')}>
                <Input type="password" value={e.pass} onChange={(v) => setE({ pass: v })} autoComplete="new-password" />
              </Field>
            </div>
            <MoreFields id="settings-smtp" values={[e.port, e.fromName, e.replyTo]}>
              <div className="grid2">
                <Field label={t('Port')} hint={t('leer = 587')}>
                  <Input value={e.port} onChange={(v) => setE({ port: v })} placeholder="465" />
                </Field>
                <Field label={t('Absendername')}>
                  <Input value={e.fromName} onChange={(v) => setE({ fromName: v })} />
                </Field>
              </div>
              <Field label={t('Antwort an (optional)')}>
                <Input value={e.replyTo} onChange={(v) => setE({ replyTo: v })} />
              </Field>
            </MoreFields>
          </>
        )}
        {e.provider === 'mailbox' && <MailboxTransportPanel value={e.mailbox_id ?? ''} onChange={(v) => setE({ mailbox_id: v })} />}
        {isApiProvider('mail', e.provider) && <ProviderPanel kind="mail" provider={e.provider} onSaved={(p) => setE(p)} />}
        <MoreFields id="settings-email-tracking" label={t('Öffnungen und Klicks messen')} values={[e.tracking === false, e.track_opens === false, e.track_business_opens === false]}>
          <Check checked={e.tracking !== false} onChange={(v) => setE({ tracking: v })} label={t('Öffnungen und Klicks messen (Zählpixel + Weiterleitungslinks)')} />
          {e.tracking !== false && (
            <>
              <Check checked={e.track_opens !== false} onChange={(v) => setE({ track_opens: v })} label={t('Öffnungen messen (Zählpixel einfügen)')} />
              {e.track_opens !== false && (
                <Check checked={e.track_business_opens !== false} onChange={(v) => setE({ track_business_opens: v })} label={t('Öffnungen bei Geschäftsmails messen')} />
              )}
              <p className="muted small">{t('Ohne Zählpixel bleiben Klicks messbar. Geschäftsmails: Rechnungen, Angebote, Mahnungen, Termin- und SEPA-Mails; Bot- und Proxy-Aufrufe zählen nie.')}</p>
            </>
          )}
        </MoreFields>
      </div>
      <div className="card" style={{ flex: '1 1 380px' }} data-tour="settings-sms">
        <h2><Icon name="sms" size={18} /> {t('SMS-Versand')}</h2>
        <Field label={t('Anbieter')}>
          <Select
            value={m.provider}
            onChange={(v) => setM({ provider: v })}
            options={[
              ['log', t('Nur speichern (Test, kein Versand)')],
              ['http', t('HTTP-Gateway (z. B. eigenes Android-Handy, gratis)')],
              ['twilio', t('Twilio (bezahlt pro SMS)')],
              ...SMS_PROVIDER_OPTIONS,
            ]}
          />
        </Field>
        {m.provider === 'http' && (
          <>
            <p className="muted small">
              {t('Gratis-Variante: App „SMS Gateway for Android“ (sms-gate.app) auf einem alten Handy – URL z. B. https://api.sms-gate.app/3rdparty/v1/message mit Benutzer/Passwort aus der App.')}
            </p>
            <Field label={t('URL')}>
              <Input value={m.url} onChange={(v) => setM({ url: v })} />
            </Field>
            <div className="grid2">
              <Field label={t('Benutzer (Basic Auth)')}>
                <Input value={m.user} onChange={(v) => setM({ user: v })} />
              </Field>
              <Field label={t('Passwort')}>
                <Input type="password" value={m.pass} onChange={(v) => setM({ pass: v })} />
              </Field>
            </div>
            <MoreFields id="settings-sms-http" values={[m.bodyTemplate]}>
              <Field label={t('JSON-Body ({{to}}, {{body}})')}>
                <Input className="mono" value={m.bodyTemplate} onChange={(v) => setM({ bodyTemplate: v })} placeholder='{"phoneNumbers":["{{to}}"],"message":"{{body}}"}' />
              </Field>
            </MoreFields>
          </>
        )}
        {m.provider === 'twilio' && (
          <>
            <SignupLink id="twilio" />
            <Field label={t('Account SID')}>
              <Input value={m.accountSid} onChange={(v) => setM({ accountSid: v })} />
            </Field>
            <Field label={t('Auth Token')}>
              <Input type="password" value={m.authToken} onChange={(v) => setM({ authToken: v })} />
            </Field>
            <Field label={t('Absender-Number')}>
              <Input value={m.from} onChange={(v) => setM({ from: v })} placeholder="+49…" />
            </Field>
          </>
        )}
        {isApiProvider('sms', m.provider) && <ProviderPanel kind="sms" provider={m.provider} onSaved={(p) => setM(p)} />}
      </div>
      <div className="card" style={{ flex: '1 1 100%' }}>
        <div className="row" style={{ alignItems: 'flex-end' }}>
          <button className="btn" onClick={() => save({ settings: { email: s.email, sms: s.sms } })}>
            {t('Speichern')}
          </button>
          <div style={{ width: 240 }}>
            <Input value={to} onChange={setTo} placeholder={t('Test an E-Mail oder +49…')} aria-label={t('Test an E-Mail oder +49…')} />
          </div>
          <button className="btn secondary" disabled={!to} onClick={() => act(() => api.post('/api/settings/test-message', { to, channel: to.includes('@') ? 'email' : 'sms' })).then((r) => r && toast(r.status === 'logged' ? t('Nur gespeichert – Anbieter „Nur speichern“ aktiv') : t('Test gesendet ✓')))}>
            {t('Test senden')}
          </button>
        </div>
        <hr />
        <h2 data-tour="settings-inbound">{t('Eingehende Nachrichten')}</h2>
        <p className="muted">{t('Für Antworten per SMS-Gateway oder Mail-Weiterleitung (z. B. Cloudflare, ImprovMX) – sie landen in den Konversationen.')}</p>
        {inbound.data && (
          <MoreFields id="settings-inbound" label={t('Adressen anzeigen')}>
            <Field label={t('SMS-Webhook')}>
              <CodeBox text={inbound.data.sms} />
            </Field>
            <Field label={t('E-Mail-Webhook (JSON: from, subject, text)')}>
              <CodeBox text={inbound.data.email} />
            </Field>
          </MoreFields>
        )}
      </div>
    </div>
  );
}

function ReviewSettings() {
  const t = useT('settings');
  const { loc, save } = useLocationSettings();
  const [s, setS] = useState<any>();
  useEffect(() => setS(loc.data?.settings?.reviews ?? {}), [loc.data]);
  if (!s) return <Spinner />;
  return (
    <div className="card" style={{ maxWidth: 720 }} data-tour="review-settings">
      <Field label={t('Öffentliches Bewertungsprofil')} hint={t('Google: Unternehmensprofil → „Nach Rezensionen fragen“ → Link kopieren')}>
        <Input value={s.public_url} onChange={(v) => setS({ ...s, public_url: v })} placeholder="https://g.page/r/…/review" />
      </Field>
      {s.public_url && (
        <p style={{ marginTop: -4 }}>
          <QrButton url={s.public_url} title={t('Bewertungslink')} label={t('QR-Code zum Bewertungslink')} />
        </p>
      )}
      <Field label={t('Ab wie vielen Sternen weiterleiten?')}>
        <Select value={String(s.threshold ?? 4)} onChange={(v) => setS({ ...s, threshold: Number(v) })} options={['3', '4', '5']} />
      </Field>
      <MoreFields id="settings-reviews" label={t('Text der Anfrage')} values={[s.subject, s.message]}>
        <Field label={t('Betreff')}>
          <Input value={s.subject} onChange={(v) => setS({ ...s, subject: v })} placeholder={t('Wie war es bei {{location.name}}?')} />
        </Field>
        <Field label={t('Nachricht ({{review.url}} = Bewertungslink)')}>
          <Textarea value={s.message} onChange={(v) => setS({ ...s, message: v })} rows={6} placeholder={t('Hallo {{contact.first_name|du}}, …{{review.url}}')} />
        </Field>
      </MoreFields>
      <button className="btn" onClick={() => save({ settings: { reviews: s } })}>
        {t('Speichern')}
      </button>
    </div>
  );
}

function LiveChat() {
  const t = useT('settings');
  const { loc, save } = useLocationSettings();
  const info = useLoad(() => api.get<any>('/api/livechat'), []);
  const [s, setS] = useState<any>();
  useEffect(() => setS(loc.data?.settings?.chat ?? {}), [loc.data]);
  if (!s || !info.data) return <Spinner />;
  const d = info.data;
  return (
    <div className="card" style={{ maxWidth: 720 }} data-tour="settings-chat">
      <Check checked={s.enabled ?? false} onChange={(v) => setS({ ...s, enabled: v })} label={t('Live-Chat auf Websites anbieten')} />
      <Field label={t('Titel')}>
        <Input value={s.title ?? d.title} onChange={(v) => setS({ ...s, title: v })} />
      </Field>
      <Field label={t('Begrüßung')}>
        <Input value={s.greeting ?? d.greeting} onChange={(v) => setS({ ...s, greeting: v })} />
      </Field>
      <MoreFields id="settings-chat" values={[s.color, s.ask_email !== undefined && s.ask_email !== d.ask_email]}>
        <Field label={t('Farbe')}>
          <input type="color" value={s.color ?? d.color} onChange={(e) => setS({ ...s, color: e.target.value })} aria-label={t('Farbe')} />
        </Field>
        <Check checked={s.ask_email ?? d.ask_email} onChange={(v) => setS({ ...s, ask_email: v })} label={t('Vor der ersten Nachricht nach Name und E-Mail fragen')} />
      </MoreFields>
      <p>
        <button className="btn" onClick={() => save({ settings: { chat: s } })}>
          {t('Speichern')}
        </button>
      </p>
      <Field tour="settings-chat-embed" label={t('Einbau-Code für jede Website (vor </body>)')} hint={t('Bei eigenen Funnels reicht der Haken „Live-Chat anzeigen“ in den Funnel-Einstellungen. Nachrichten landen in Konversationen.')}>
        <CodeBox text={d.embed} />
      </Field>
    </div>
  );
}

function CustomFields() {
  const t = useT('settings');
  const list = useLoad(() => api.get<any[]>('/api/custom-fields'), []);
  const [f, setF] = useState({ label: '', type: 'text', options: '' });
  return (
    <div className="row" style={{ alignItems: 'flex-start' }}>
      <div className="card" style={{ flex: '2 1 420px' }} data-tour="settings-fields">
        <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
          <h2 style={{ margin: 0 }}>{t('Eigene Felder')}</h2>
          <Link to="properties">{t('Alle Eigenschaften (Firmen, Deals, Objekte, Gruppen) →')}</Link>
        </div>
        <div className="row">
          <div className="grow">
            <Input value={f.label} onChange={(v) => setF({ ...f, label: v })} placeholder={t('z. B. Budget')} aria-label={t('Name des Felds')} />
          </div>
          <div style={{ width: 150 }}>
            <Select value={f.type} onChange={(v) => setF({ ...f, type: v })} aria={t('Feldtyp')} options={[['text', t('Text')], ['textarea', t('Mehrzeilig')], ['number', t('Zahl')], ['date', t('Datum')], ['select', t('Auswahl')], ['checkbox', t('Checkbox')], ['url', t('URL')]]} />
          </div>
          <button className="btn" aria-label={t('Feld anlegen')} disabled={!f.label} onClick={() => act(() => api.post('/api/custom-fields', { ...f, options: f.options.split(',').map((o) => o.trim()).filter(Boolean) })).then(() => (setF({ label: '', type: 'text', options: '' }), list.reload()))}>
            +
          </button>
        </div>
        {f.type === 'select' && <Input value={f.options} onChange={(v) => setF({ ...f, options: v })} placeholder={t('Optionen, durch Komma getrennt')} aria-label={t('Optionen, durch Komma getrennt')} />}
        <table className="t" style={{ marginTop: 10 }}>
          <tbody>
            {(list.data ?? []).map((x) => (
              <tr key={x.id}>
                <td>{x.label}</td>
                <td className="mono">{`{{contact.custom.${x.key}}}`}</td>
                <td>{x.type}</td>
                <td>
                  <button className="icon-btn" onClick={() => confirmAsk(t('Feld löschen? Werte bleiben am Kontakt gespeichert.')) && act(() => api.del(`/api/custom-fields/${x.id}`)).then(list.reload)} aria-label={t('Löschen')}>
                    ✕
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <FieldCleanup onDone={() => void list.reload()} />
      </div>
      <TagSettings />
    </div>
  );
}

function Team() {
  const t = useT('settings');
  const session = useSession();
  const users = useLoad(() => api.get<any[]>('/api/users'), []);
  const [edit, setEdit] = useState<any>(null);
  const save = async () => {
    const r = await act(() => (edit.id ? api.patch(`/api/users/${edit.id}`, edit) : api.post('/api/users', edit)), t('Gespeichert'));
    if (r) {
      setEdit(null);
      users.reload();
    }
  };
  return (
    <>
      <p>
        <button className="btn" data-tour="team-new" onClick={() => setEdit({ email: '', name: '', password: '', role: 'member', locations: [session.locationId] })}>
          + {t('Benutzer')}
        </button>
      </p>
      <div className="table-wrap" data-tour="team-list">
        <table className="t">
          <tbody>
            {(users.data ?? []).map((u) => (
              <tr key={u.id}>
                <td>
                  <strong>{u.name}</strong>
                  <div className="muted small">{u.email}</div>
                </td>
                <td>
                  <Badge tone={u.role === 'admin' ? 'purple' : 'gray'}>{u.role === 'admin' ? t('Admin') : t('Mitarbeiter')}</Badge> {u.totp_enabled && <Badge tone="green">2FA</Badge>}
                </td>
                <td className="muted small">{u.role === 'admin' ? t('alle Sub-Accounts') : session.locations.filter((l) => u.locations.includes(l.id)).map((l) => l.name).join(', ')}</td>
                <td className="actions">
                  <button className="btn small secondary" onClick={() => setEdit({ ...u, password: '' })}>
                    {t('Bearbeiten')}
                  </button>
                  {u.totp_enabled && u.id !== session.user.id && (
                    <button className="btn small ghost" title={t('Falls das Handy weg ist')} onClick={() => confirmAsk(t('2FA für {name} zurücksetzen?', { name: u.name })) && act(() => api.post(`/api/users/${u.id}/2fa/reset`), t('2FA zurückgesetzt')).then(users.reload)}>
                      {t('2FA zurücksetzen')}
                    </button>
                  )}
                  {u.id !== session.user.id && (
                    <button className="btn small ghost" onClick={() => confirmAsk(t('Benutzer löschen?')) && act(() => api.del(`/api/users/${u.id}`)).then(users.reload)}>
                      {t('Löschen')}
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {edit && (
        <Modal title={edit.id ? t('Benutzer bearbeiten') : t('Neuer Benutzer')} onClose={() => setEdit(null)} footer={<button className="btn" onClick={save}>{t('Speichern')}</button>}>
          {!edit.id && (
            <Field label={t('E-Mail')}>
              <Input value={edit.email} onChange={(v) => setEdit({ ...edit, email: v })} />
            </Field>
          )}
          <Field label={t('Name')}>
            <Input value={edit.name} onChange={(v) => setEdit({ ...edit, name: v })} />
          </Field>
          <Field label={edit.id ? t('Neues Passwort (leer = unverändert)') : t('Passwort')}>
            <Input type="password" value={edit.password} onChange={(v) => setEdit({ ...edit, password: v })} autoComplete="new-password" />
          </Field>
          <Field label={t('Rolle')} tour="team-role">
            <Select value={edit.role} onChange={(v) => setEdit({ ...edit, role: v })} options={[['member', t('Mitarbeiter')], ['admin', t('Admin (alles)')]]} />
          </Field>
          {edit.role === 'member' && (
            <Field label={t('Zugriff auf')}>
              {session.locations.map((l) => (
                <Check key={l.id} checked={edit.locations.includes(l.id)} onChange={(v) => setEdit({ ...edit, locations: v ? [...edit.locations, l.id] : edit.locations.filter((x: string) => x !== l.id) })} label={l.name} />
              ))}
            </Field>
          )}
          {edit.role === 'member' && (
            <MoreFields id="settings-team-areas" label={t('Bereiche einschränken')} values={[edit.permissions]}>
              <Field label={t('Bereiche')} tour="team-areas">
                <PermissionPicker value={edit.permissions ?? null} onChange={(v) => setEdit({ ...edit, permissions: v })} />
              </Field>
            </MoreFields>
          )}
        </Modal>
      )}
    </>
  );
}

function Locations() {
  const t = useT('settings');
  const session = useSession();
  const [n, setN] = useState('');
  return (
    <div className="card" style={{ maxWidth: 640 }} data-tour="settings-locations">
      <p className="muted">{t('Sub-Accounts sind getrennte Firmen/Kunden mit eigenen Kontakten, Kalendern und Einstellungen – wie in GHL. Unbegrenzt, kostenlos.')}</p>
      {session.locations.map((l) => (
        <div key={l.id} className="row" style={{ justifyContent: 'space-between', padding: '6px 0', borderBottom: '1px solid var(--line)' }}>
          <span>
            {l.name} {l.id === session.locationId && <Badge tone="blue">{t('aktiv')}</Badge>}
          </span>
          <span className="actions">
            {l.id !== session.locationId && (
              <button className="btn small secondary" onClick={() => session.switchLocation(l.id)}>
                {t('Wechseln')}
              </button>
            )}
            {session.locations.length > 1 && (
              <button className="btn small ghost" onClick={async () => confirmAsk(t('„{name}“ mit ALLEN Daten löschen?', { name: l.name })) && (await act(() => api.del(`/api/locations/${l.id}`))) && session.reload()}>
                {t('Löschen')}
              </button>
            )}
          </span>
        </div>
      ))}
      <Backups />
      <div className="row" style={{ marginTop: 12 }}>
        <div className="grow">
          <Input value={n} onChange={setN} placeholder={t('Neuer Sub-Account')} aria-label={t('Neuer Sub-Account')} />
        </div>
        <button className="btn" disabled={!n} onClick={() => act(() => api.post('/api/locations', { name: n }), t('Angelegt')).then(() => (setN(''), session.reload()))}>
          {t('Anlegen')}
        </button>
      </div>
    </div>
  );
}

function BackupSchedule({ everyDays, keep, onSaved }: { everyDays: number; keep: number; onSaved: () => void }) {
  const t = useT('settings');
  const [every, setEvery] = useState(String(everyDays));
  const [n, setN] = useState(String(keep));
  return (
    <div className="row" style={{ gap: 10, alignItems: 'flex-end', marginBottom: 10, flexWrap: 'wrap' }}>
      <Field label={t('Wie oft automatisch sichern')}>
        <Select value={every} onChange={setEvery} options={[['0', t('Nie (nur von Hand)')], ['1', t('Täglich')], ['3', t('Alle 3 Tage')], ['7', t('Wöchentlich')]]} />
      </Field>
      <Field label={t('Wie viele behalten')}>
        <Input type="number" value={n} onChange={setN} />
      </Field>
      <button className="btn small" onClick={() => void act(() => api.put('/api/admin/backup-schedule', { every_days: Number(every), keep: Number(n) }), t('Gespeichert')).then(onSaved)}>
        {t('Speichern')}
      </button>
      <p className="muted small" style={{ flexBasis: '100%', margin: 0 }}>{t('Eine kleinere Anzahl löscht ältere Backups erst beim nächsten Backup.')}</p>
    </div>
  );
}

function Backups() {
  const t = useT('settings');
  const list = useLoad(() => api.get('/api/admin/backups'), []);
  return (
    <div style={{ marginTop: 16 }} data-tour="backups">
      <h3>{t('Backups')}</h3>
      <p className="muted small">
        {t('Uploads (Bilder) liegen zusätzlich im Datenordner.')}
      </p>
      {list.data && <BackupSchedule key={`${list.data.every_days}-${list.data.keep}`} everyDays={list.data.every_days} keep={list.data.keep} onSaved={list.reload} />}
      <div className="actions">
        <a className="btn secondary small" href="/api/admin/backup">
          ⬇ {t('Jetzt herunterladen')}
        </a>
        <button className="btn secondary small" onClick={() => act(() => api.post('/api/admin/backups'), t('Backup erstellt')).then(list.reload)}>
          {t('Backup auf dem Server anlegen')}
        </button>
      </div>
      {(list.data?.backups ?? []).length > 0 && (
        <p className="muted small">{t('Belegter Platz: {n} GB', { n: (list.data.backups.reduce((sum: number, b: any) => sum + b.size, 0) / 1024 ** 3).toFixed(1) })}</p>
      )}
      {(list.data?.backups ?? []).map((b: any) => (
        <div key={b.name} className="row small" style={{ justifyContent: 'space-between', padding: '4px 0', borderBottom: '1px solid var(--line)' }}>
          <span>
            {fmtDateTime(b.at)} · {(b.size / 1024 / 1024).toFixed(1)} MB
          </span>
          <span className="row" style={{ gap: 12 }}>
            <a href={`/api/admin/backups/${b.name}`}>{t('herunterladen')}</a>
            <button
              className="btn small ghost"
              onClick={() => {
                if (confirmAsk(t('Backup vom {date} endgültig löschen?', { date: fmtDateTime(b.at) }))) void act(() => api.del(`/api/admin/backups/${b.name}`), t('Gelöscht')).then(list.reload);
              }}
            >
              {t('Löschen')}
            </button>
          </span>
        </div>
      ))}
    </div>
  );
}

function ApiAndHooks() {
  const t = useT('settings');
  const keys = useLoad(() => api.get<any[]>('/api/api-keys'), []);
  const people = useLoad(() => api.get<{ id: string; name: string; email: string }[]>('/api/location-users'), []);
  const hooks = useLoad(() => api.get<any[]>('/api/webhooks'), []);
  const [newKey, setNewKey] = useState('');
  const [keyUser, setKeyUser] = useState('');
  const [keyRead, setKeyRead] = useState(false);
  const [url, setUrl] = useState('');
  return (
    <div className="row" style={{ alignItems: 'flex-start' }}>
      <div className="card" style={{ flex: '1 1 380px' }} data-tour="settings-apikeys">
        <h2>{t('API-Schlüssel')}</h2>
        <p className="muted small">
          {t('Für Zapier/Make/n8n oder eigene Skripte:')} {/* i18n-ignore (an HTTP header) */}
          <code>Authorization: Bearer pghl_…</code> {t('gegen')} <code>/api/contacts</code>, <code>/api/opportunities</code> {t('usw.')}
        </p>
        <p className="muted small">{t('Für KI-Agenten: Schlüssel an einen Team-Nutzer binden – dann darf der Agent nur die Bereiche dieses Nutzers, und das Protokoll zeigt seinen Namen.')}</p>
        <div className="row">
          <select value={keyUser} onChange={(e) => setKeyUser(e.target.value)} aria-label={t('Rechte des Schlüssels')}>
            <option value="">{t('Ganzer Sub-Account')}</option>
            {(people.data ?? []).map((u) => (
              <option key={u.id} value={u.id}>{t('wie {name}', { name: u.name })}</option>
            ))}
          </select>
          <Check checked={keyRead} onChange={setKeyRead} label={t('nur lesen')} />
          <button className="btn" onClick={async () => { const r = await act(() => api.post('/api/api-keys', { name: prompt(t('Name des Schlüssels'), t('Integration')) ?? 'API', user_id: keyUser || undefined, scope: keyRead ? 'read' : 'write' })); if (r) { setNewKey(r.key); keys.reload(); } }}>
            + {t('Schlüssel')}
          </button>
        </div>
        {newKey && (
          <div style={{ marginTop: 10 }}>
            <p>{t('Nur jetzt sichtbar – kopieren:')}</p>
            <CodeBox text={newKey} />
          </div>
        )}
        {(keys.data ?? []).map((k) => (
          <div key={k.id} className="row" style={{ justifyContent: 'space-between', padding: '6px 0', borderBottom: '1px solid var(--line)' }}>
            <span>
              {k.name} <span className="mono muted">{k.prefix}…</span>
              <div className="muted small">
                {k.user_name ? t('Rechte wie {name}', { name: k.user_name }) : t('ganzer Sub-Account')}{k.scope === 'read' ? ` · ${t('nur lesen')}` : ''} · {t('zuletzt: {date}', { date: dt(k.last_used_at) })}
              </div>
            </span>
            <button className="btn small ghost" onClick={() => confirmAsk(t('Schlüssel widerrufen?')) && act(() => api.del(`/api/api-keys/${k.id}`)).then(keys.reload)}>
              {t('Widerrufen')}
            </button>
          </div>
        ))}
      </div>
      <div className="card" style={{ flex: '1 1 380px' }} data-tour="settings-webhooks">
        <h2>{t('Ausgehende Webhooks')}</h2>
        <p className="muted small">
          {t('Jedes Ereignis (contact.created, form.submitted, appointment.booked …) als JSON-POST an deine Adresse.')}
          <ProOnly> {t('Signatur: Header x-pghl-signature = sha256(secret + body).')}</ProOnly>
        </p>
        <div className="row">
          <div className="grow">
            <Input value={url} onChange={setUrl} placeholder="https://…" aria-label={t('Webhook-URL')} />
          </div>
          <button className="btn" aria-label={t('Webhook anlegen')} disabled={!url} onClick={() => act(() => api.post('/api/webhooks', { url })).then(() => (setUrl(''), hooks.reload()))}>
            +
          </button>
        </div>
        {(hooks.data ?? []).map((h) => (
          <div key={h.id} style={{ padding: '6px 0', borderBottom: '1px solid var(--line)' }}>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <span className="mono">{h.url}</span>
              <button className="btn small ghost" onClick={() => act(() => api.del(`/api/webhooks/${h.id}`)).then(hooks.reload)}>
                {t('Entfernen')}
              </button>
            </div>
            <div className="muted small">
              {t('Secret:')} <span className="mono">{h.secret}</span> · {h.last_status ?? t('noch nicht aufgerufen')}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function GhlImport() {
  const t = useT('settings');
  const [token, setToken] = useState('');
  const [savedTokenHint, setSavedTokenHint] = useState('');
  const [hasSavedToken, setHasSavedToken] = useState(false);
  const [probe, setProbe] = useState<any>();
  const [ghlLoc, setGhlLoc] = useState('');
  const [manualLoc, setManualLoc] = useState('');
  const [savedCompanyId, setSavedCompanyId] = useState('');
  const [job, setJob] = useState<any>();
  const [limitContacts, setLimitContacts] = useState('');
  const [limitOpps, setLimitOpps] = useState('');
  const [limitNotes, setLimitNotes] = useState('');
  const [mode, setMode] = useState<'new_only' | 'new_and_changed' | 'refresh_all'>('new_only');
  const [preview, setPreview] = useState<any>(null);
  const [previewOpen, setPreviewOpen] = useState(false);

  const loadConfig = async () => {
    const cfg = await api.get<any>('/api/import/ghl/config').catch(() => null);
    if (!cfg) return;
    setHasSavedToken(!!cfg.hasToken);
    setSavedTokenHint(cfg.tokenHint ?? '');
    if (cfg.ghl_location_id) setManualLoc((cur) => cur || cfg.ghl_location_id);
    if (cfg.company_id) setSavedCompanyId(cfg.company_id);
    if (cfg.job) setJob(cfg.job);
  };

  useEffect(() => {
    void loadConfig();
  }, []);

  useEffect(() => {
    if (!job || job.status !== 'running') return;
    const timer = setInterval(async () => {
      const next = await api.get(`/api/import/jobs/${job.id}`).catch(() => null);
      if (next) setJob(next);
    }, 1500);
    return () => clearInterval(timer);
  }, [job?.id, job?.status]);

  const [parts, setParts] = useState<string[]>(['contacts', 'opportunities', 'calendars']);
  // Fields and tags always come along; pipelines go with opportunities, appointments with calendars.
  const apiParts = ['custom_fields', 'tags', ...parts, ...(parts.includes('opportunities') ? ['pipelines'] : []), ...(parts.includes('calendars') ? ['appointments'] : [])];
  const locId = ghlLoc || manualLoc;
  const companyId = probe?.locations.find((l: any) => l.id === locId)?.companyId || savedCompanyId;
  const canAuth = !!token || hasSavedToken;
  const canStart = !!locId && canAuth && job?.status !== 'running';
  const pct = job?.progress?.total ? Math.min(100, Math.round(((job.progress.done ?? 0) / job.progress.total) * 100)) : null;

  const buildLimits = () => {
    const out: Record<string, number> = {};
    if (limitContacts.trim()) out.contacts = Number(limitContacts.trim());
    if (limitOpps.trim()) out.opportunities = Number(limitOpps.trim());
    if (limitNotes.trim()) out.notes = Number(limitNotes.trim());
    return Object.keys(out).length ? out : undefined;
  };

  const startImport = async (resume: boolean) => {
    const started = await act(() =>
      api
        .post('/api/import/ghl', {
          token: token || undefined,
          ghl_location_id: locId,
          company_id: companyId || undefined,
          resume,
          parts: apiParts,
          limits: buildLimits(),
          mode,
        })
        .then((r) => api.get(`/api/import/jobs/${r.id}`)),
    );
    if (started) {
      setJob(started);
      await loadConfig();
    }
  };

  const pauseImport = async () => {
    const res = await act(() => api.post('/api/import/ghl/pause', {}));
    if (res) setJob((cur: any) => (cur ? { ...cur, pauseRequested: true } : cur));
  };

  const openPreview = async () => {
    const res = await act(() =>
      api.post('/api/import/ghl/preview', {
        token: token || undefined,
        ghl_location_id: locId,
        company_id: companyId || undefined,
        parts: apiParts,
      }),
    );
    if (res) {
      setPreview(res);
      setPreviewOpen(true);
    }
  };

  const saveCreds = async () => {
    const res = await act(() => api.put('/api/import/ghl/config', { token: token || undefined, ghl_location_id: locId || undefined, company_id: companyId || undefined }), t('Gespeichert'));
    if (res) {
      setHasSavedToken(!!res.hasToken);
      setSavedTokenHint(res.tokenHint ?? '');
      if (token) setToken('');
    }
  };

  return (
    <div className="card" style={{ maxWidth: 760 }} data-tour="settings-import">
      <h2>{t('Von GoHighLevel umziehen')}</h2>
      <p className="muted">
        {t('Holt Kontakte (mit Tags & eigenen Feldern), Pipelines, Opportunities, Kalender und Termine aus GHL in den aktuellen Sub-Account. Zugangsdaten werden verschlüsselt gespeichert und Importe lassen sich jederzeit fortsetzen.')}
      </p>
      <ol className="muted small">
        <li>{t('In GHL im Sub-Account (nicht Agentur): Einstellungen → Private Integrationen → „Neue Integration“.')}</li>
        {/* i18n-ignore (scope names) */}
        <li>{t('Scopes anhaken:')} contacts.readonly, locations.readonly, locations/customFields.readonly, locations/tags.readonly, opportunities.readonly, calendars.readonly, calendars/events.readonly.</li>
        <li>{t('Token (pit-…) hier einfügen.')}</li>
      </ol>
      <Field label={t('GHL Private Integration Token')} hint={hasSavedToken ? t('Gespeicherter Token: {hint} (leer lassen zum Weiterverwenden)', { hint: savedTokenHint }) : undefined}>
        <Input type="password" value={token} onChange={setToken} placeholder={hasSavedToken ? t('Gespeichert (neuen Token eingeben zum Ersetzen)') : 'pit-…'} autoComplete="off" />
      </Field>
      <Field label={t('GHL Location-ID (aus der GHL-URL: /location/<ID>/…)')}>
        {/* i18n-ignore (sample id) */}
        <Input value={manualLoc} onChange={setManualLoc} placeholder="ve9EPM428h8vShlRW1KT" />
      </Field>
      <Field label={t('Was soll importiert werden?')} hint={t('Eigene Felder und Tags kommen immer mit. Notizen brauchen eine Abfrage je Kontakt und dauern lange.')}>
        <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap' }}>
          {([['contacts', t('Kontakte')], ['opportunities', t('Opportunities mit Pipelines')], ['calendars', t('Kalender und Termine')], ['notes', t('Notizen')]] as [string, string][]).map(([k, label]) => (
            <Check key={k} label={label} checked={parts.includes(k)} onChange={(on) => setParts(on ? [...parts, k] : parts.filter((x) => x !== k))} />
          ))}
        </div>
      </Field>
      <Field label={t('Import mode')} hint={mode === 'new_only' ? t('Skips records already here; limit counts only newly created records.') : mode === 'new_and_changed' ? t('Skips unchanged records (matching GHL update date). Overwrites local edits on changed records.') : t('Re-imports and overwrites every record with GHL values.')}>
        <Select
          value={mode}
          onChange={(v) => setMode(v as 'new_only' | 'new_and_changed' | 'refresh_all')}
          options={[
            ['new_only', t('New only (recommended)')],
            ['new_and_changed', t('New + changed')],
            ['refresh_all', t('Refresh all')],
          ]}
        />
      </Field>
      <Field label={t('Limits per run (optional)')} hint={t('Leave blank to import all records. Resume imports the next batch.')}>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10 }}>
          {parts.includes('contacts') && (
            <div>
              <div className="small muted" style={{ marginBottom: 4 }}>{t('Contacts limit')}</div>
              <Input type="number" value={limitContacts} onChange={setLimitContacts} placeholder={t('All')} />
            </div>
          )}
          {parts.includes('opportunities') && (
            <div>
              <div className="small muted" style={{ marginBottom: 4 }}>{t('Opportunities limit')}</div>
              <Input type="number" value={limitOpps} onChange={setLimitOpps} placeholder={t('All')} />
            </div>
          )}
          {parts.includes('notes') && (
            <div>
              <div className="small muted" style={{ marginBottom: 4 }}>{t('Notes limit (contacts)')}</div>
              <Input type="number" value={limitNotes} onChange={setLimitNotes} placeholder={t('All')} />
            </div>
          )}
        </div>
      </Field>
      {!canStart && job?.status !== 'running' && <p className="muted small">{t('Zum Starten Token und Location-ID eintragen.')}</p>}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
        <button
          className="btn secondary"
          disabled={!canAuth}
          onClick={async () => {
            const r = await act(() => api.post('/api/import/ghl/probe', { token: token || undefined, ghl_location_id: manualLoc || undefined }));
            if (r) {
              setProbe(r);
              await loadConfig();
            }
          }}
        >
          {t('Verbindung prüfen')}
        </button>
        <button className="btn secondary" disabled={!locId || !canAuth} onClick={openPreview}>
          {t('Preview import')}
        </button>
        <button className="btn secondary" disabled={!token && !locId} onClick={saveCreds}>
          {t('Token & Location speichern')}
        </button>
        {canStart && (
          <button className="btn" onClick={() => startImport(true)}>
            {job?.status === 'paused' || job?.status === 'failed' ? t('Import fortsetzen') : t('Import starten')}
          </button>
        )}
        {job?.status === 'running' && (
          <button className="btn secondary" disabled={!!job.pauseRequested} onClick={pauseImport}>
            {job.pauseRequested ? t('Pausing…') : t('Pause import')}
          </button>
        )}
        {canStart && (job?.status === 'paused' || job?.status === 'failed' || job?.status === 'done') && (
          <button className="btn secondary" onClick={() => startImport(false)}>
            {t('Von vorn starten')}
          </button>
        )}
      </div>
      {probe && (
        <div style={{ marginTop: 14 }}>
          {probe.locations.length > 0 && (
            <Field label={t('GHL-Sub-Account')}>
              <Select value={ghlLoc} onChange={setGhlLoc} placeholder={t('wählen…')} options={probe.locations.map((l: any) => [l.id, `${l.name} (${l.id})`])} />
            </Field>
          )}
          <table className="t">
            <tbody>
              {Object.entries(probe.scopes).map(([k, v]) => (
                <tr key={k}>
                  <td>{k}</td>
                  <td>{v === true ? <Badge tone="green">OK</Badge> : <span className="small" style={{ color: 'var(--red)' }}>{String(v)}</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {Object.values(probe.scopes).some((v) => v !== true) && <p className="muted small">{t('Fehlende Scopes → in GHL beim Token ergänzen oder einen Sub-Account-Token nehmen. Fehlende Teile werden übersprungen.')}</p>}
        </div>
      )}
      {job && (
        <div className="card" style={{ background: 'var(--bg)', marginTop: 14 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
            <strong>
              {job.status === 'running'
                ? `${job.pauseRequested ? t('Pausing…') : t('Läuft…')} (${job.progress.part}${job.progress.total ? `: ${job.progress.done.toLocaleString()} / ${job.progress.total.toLocaleString()}` : job.progress.done ? `: ${job.progress.done.toLocaleString()}` : ''})`
                : job.status === 'paused'
                  ? job.progress?.stopped === 'limit'
                    ? t('Stopped at limit ({part}: {done}{total}). Resume imports the next batch.', {
                        part: job.progress.part || t('gespeichert'),
                        done: Number(job.progress.done ?? 0).toLocaleString(),
                        total: job.progress.total ? ` / ${Number(job.progress.total).toLocaleString()}` : '',
                      })
                    : t('Pausiert ({part}{count}) – bereit zum Fortsetzen', { part: job.progress.part || t('gespeichert'), count: job.progress.done ? `: ${job.progress.done.toLocaleString()}` : '' })
                  : job.status === 'done'
                    ? t('Fertig ✅')
                    : t('Fehler: {error}', { error: job.error })}
            </strong>
            {pct !== null && <span className="muted small">{pct}%</span>}
          </div>
          {pct !== null && (
            <div style={{ height: 8, background: 'var(--border)', borderRadius: 4, overflow: 'hidden', marginBottom: 10 }}>
              <div style={{ width: `${pct}%`, height: '100%', background: job.status === 'failed' ? 'var(--red)' : 'var(--accent)', transition: 'width 0.3s ease' }} />
            </div>
          )}
          {job.progress?.counts && Object.keys(job.progress.counts).length > 0 && (
            <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginBottom: 8 }} className="small muted">
              {job.progress.mode && (
                <span>
                  <strong>{t('Mode')}:</strong>{' '}
                  {job.progress.mode === 'new_only' ? t('New only') : job.progress.mode === 'new_and_changed' ? t('New + changed') : t('Refresh all')}
                </span>
              )}
              {Object.entries(job.progress.counts).map(([k, v]) => {
                const st = job.progress.partStats?.[k];
                return (
                  <span key={k}>
                    <strong>{k}:</strong> {Number(v).toLocaleString()}
                    {st ? ` (${st.created} ${t('new')}, ${st.updated} ${t('updated')}, ${st.unchanged} ${t('skipped')})` : ''}
                  </span>
                );
              })}
            </div>
          )}
          <pre className="mono" style={{ whiteSpace: 'pre-wrap', maxHeight: 240, overflow: 'auto' }}>{(job.progress.log ?? []).join('\n')}</pre>
          {job.status === 'done' && (
            <button className="btn small" onClick={() => navigate('contacts')}>
              {t('Zu den Kontakten')}
            </button>
          )}
        </div>
      )}
      {previewOpen && preview && (
        <Modal
          wide
          title={t('GoHighLevel import preview')}
          onClose={() => setPreviewOpen(false)}
          footer={
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <button className="btn secondary" onClick={() => setPreviewOpen(false)}>
                {t('Cancel')}
              </button>
              <button
                className="btn"
                disabled={!canStart}
                onClick={async () => {
                  setPreviewOpen(false);
                  await startImport(true);
                }}
              >
                {job?.status === 'paused' || job?.status === 'failed' ? t('Import fortsetzen') : t('Import starten')}
              </button>
            </div>
          }
        >
          <p className="muted small" style={{ marginTop: 0 }}>
            {t('Estimated duration: ~{seconds}s. Nothing has been written to the database yet.', { seconds: preview.estimatedSeconds })}
          </p>
          {preview.warnings?.length > 0 && (
            <div className="card" style={{ background: 'var(--bg)', marginBottom: 12, borderColor: 'var(--amber, #d97706)' }}>
              {preview.warnings.map((w: string, i: number) => (
                <div key={i} className="small">
                  ⚠️ {w}
                </div>
              ))}
            </div>
          )}
          <h4>{t('Records to import')}</h4>
          <table className="t" style={{ marginBottom: 14 }}>
            <thead>
              <tr>
                <th>{t('Part')}</th>
                <th>{t('In GHL')}</th>
                <th>{t('Already here')}</th>
                <th>{t('To import')}</th>
                <th>{t('Notes')}</th>
              </tr>
            </thead>
            <tbody>
              {(preview.counts ?? []).map((c: any) => (
                <tr key={c.part}>
                  <td><strong>{c.part}</strong></td>
                  <td>{c.ghlTotal !== null ? Number(c.ghlTotal).toLocaleString() : '—'}</td>
                  <td>{Number(c.existing ?? 0).toLocaleString()}</td>
                  <td>{c.toImport !== null ? Number(c.toImport).toLocaleString() : '—'}</td>
                  <td className="small muted">{c.error ? <span style={{ color: 'var(--red)' }}>{c.error}</span> : c.note ?? ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <h4>{t('Limits for this run')}</h4>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10, marginBottom: 14 }}>
            {parts.includes('contacts') && (
              <div>
                <div className="small muted" style={{ marginBottom: 4 }}>{t('Contacts limit')}</div>
                <Input type="number" value={limitContacts} onChange={setLimitContacts} placeholder={t('All')} />
              </div>
            )}
            {parts.includes('opportunities') && (
              <div>
                <div className="small muted" style={{ marginBottom: 4 }}>{t('Opportunities limit')}</div>
                <Input type="number" value={limitOpps} onChange={setLimitOpps} placeholder={t('All')} />
              </div>
            )}
            {parts.includes('notes') && (
              <div>
                <div className="small muted" style={{ marginBottom: 4 }}>{t('Notes limit (contacts)')}</div>
                <Input type="number" value={limitNotes} onChange={setLimitNotes} placeholder={t('All')} />
              </div>
            )}
          </div>
          <h4>{t('Custom fields template ({count})', { count: (preview.fields ?? []).length })}</h4>
          <div style={{ maxHeight: 240, overflow: 'auto', marginBottom: 14 }}>
            <table className="t">
              <thead>
                <tr>
                  <th>{t('Object')}</th>
                  <th>{t('Folder')}</th>
                  <th>{t('GHL field')}</th>
                  <th>{t('GHL type')}</th>
                  <th>{t('Mapped type')}</th>
                  <th>{t('Target key')}</th>
                  <th>{t('Status')}</th>
                </tr>
              </thead>
              <tbody>
                {(preview.fields ?? []).map((f: any) => (
                  <tr key={`${f.object}:${f.id}`}>
                    <td>{f.object}</td>
                    <td className="small muted">{f.folderName || '—'}</td>
                    <td>{f.name}</td>
                    <td className="small mono">{f.ghlType}</td>
                    <td className="small mono">{f.type}</td>
                    <td className="small mono">{f.key}</td>
                    <td>
                      <Badge tone={f.status === 'new' ? 'green' : f.status === 'updated' ? 'blue' : 'gray'}>{f.status}</Badge>
                    </td>
                  </tr>
                ))}
                {(preview.fields ?? []).length === 0 && (
                  <tr>
                    <td colSpan={7} className="muted small">{t('No custom fields returned')}</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <h4>{t('Standard field mappings')}</h4>
          <div style={{ maxHeight: 180, overflow: 'auto' }}>
            <table className="t">
              <thead>
                <tr>
                  <th>{t('Object')}</th>
                  <th>{t('GHL field')}</th>
                  <th>{t('Target field')}</th>
                </tr>
              </thead>
              <tbody>
                {(preview.standardFields ?? []).map((sf: any) => (
                  <tr key={`${sf.targetObject}:${sf.ghlField}`}>
                    <td>{sf.targetObject}</td>
                    <td className="mono small">{sf.ghlField}</td>
                    <td className="mono small">{sf.targetField}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Modal>
      )}
    </div>
  );
}

function Devices() {
  const t = useT('settings');
  const list = useLoad(() => api.get<any[]>('/api/me/sessions'), []);
  const label = (ua: string) => {
    if (!ua) return t('Unbekanntes Gerät');
    const os = /iPhone|iPad/.test(ua) ? 'iPhone/iPad' : /Android/.test(ua) ? 'Android' : /Mac OS/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : t('Gerät');
    const br = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : t('Browser');
    return t('{browser} auf {os}', { browser: br, os });
  };
  if (!list.data) return <Spinner />;
  return (
    <>
      <h2 data-tour="account-devices">{t('Angemeldete Geräte')}</h2>
      {list.data.map((s) => (
        <div key={s.id} className="row" style={{ justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
          <div>
            {label(s.user_agent)} {s.current && <Badge tone="green">{t('dieses Gerät')}</Badge>}
            <div className="muted small">
              {t('seit {date}', { date: dt(s.created_at) })}
              {s.ip ? ` · ${s.ip}` : ''}
            </div>
          </div>
          {!s.current && (
            <button className="btn small ghost" onClick={async () => (await act(() => api.del(`/api/me/sessions/${s.id}`), t('Abgemeldet'))) && list.reload()}>
              {t('Abmelden')}
            </button>
          )}
        </div>
      ))}
      {list.data.length > 1 && (
        <button className="btn small secondary" onClick={async () => (await act(() => api.post('/api/me/sessions/revoke-others'), t('Andere Geräte abgemeldet'))) && list.reload()}>
          {t('Alle anderen abmelden')}
        </button>
      )}
    </>
  );
}

export function TwoFactor({ onChange }: { onChange?: () => void } = {}) {
  const t = useT('settings');
  const st = useLoad(() => api.get<any>('/api/me/2fa'), []);
  const [setup, setSetup] = useState<any>(null);
  const [code, setCode] = useState('');
  const [pw, setPw] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  if (!st.data) return <Spinner />;
  return (
    <>
      <h2 data-tour="account-2fa">
        {t('Zwei-Faktor-Login')} {st.data.enabled ? <Badge tone="green">{t('aktiv')}</Badge> : <Badge>{t('aus')}</Badge>}
      </h2>
      {codes && (
        <div className="card" style={{ background: 'var(--bg)' }}>
          <strong>{t('Backup-Codes – jetzt sicher aufbewahren!')}</strong>
          <p className="muted small">{t('Jeder Code funktioniert einmal, falls dein Handy weg ist.')}</p>
          <CodeBox text={codes.join('  ')} />
        </div>
      )}
      {!st.data.enabled && !setup && (
        <>
          <p className="muted">{t('Schützt dein Konto mit einem Code aus einer App (Google Authenticator, Authy, 1Password …).')}</p>
          <button className="btn" onClick={async () => setSetup(await act(() => api.post('/api/me/2fa/setup')))}>
            {t('2FA einrichten')}
          </button>
        </>
      )}
      {!st.data.enabled && setup && (
        <>
          <p>{t('1. QR-Code mit der Authenticator-App scannen:')}</p>
          <img src={setup.qr} alt={t('QR-Code')} width={180} height={180} style={{ background: '#fff', borderRadius: 8 }} />
          <p className="muted small">
            {t('Oder manuell eingeben:')} <code>{setup.secret}</code>
          </p>
          <Field label={t('2. Angezeigten 6-stelligen Code eingeben')}>
            <Input value={code} onChange={setCode} inputMode="numeric" autoComplete="one-time-code" />
          </Field>
          <button
            className="btn"
            onClick={async () => {
              const r = await act(() => api.post('/api/me/2fa/enable', { code }), t('2FA ist aktiv'));
              if (r) {
                setCodes(r.backup_codes);
                setSetup(null);
                setCode('');
                st.reload();
                onChange?.();
              }
            }}
          >
            {t('Aktivieren')}
          </button>
        </>
      )}
      {st.data.enabled && (
        <>
          <p className="muted small">{t.plural(st.data.backup_left, { one: '{n} Backup-Code übrig.', other: '{n} Backup-Codes übrig.' })}</p>
          <Field label={t('Aktueller Code (zum Ändern)')}>
            <Input value={code} onChange={setCode} inputMode="numeric" />
          </Field>
          <Field label={t('Passwort (nur zum Ausschalten)')}>
            <Input type="password" value={pw} onChange={setPw} autoComplete="current-password" />
          </Field>
          <div className="actions">
            <button
              className="btn secondary"
              onClick={async () => {
                const r = await act(() => api.post('/api/me/2fa/backup-codes', { code }));
                if (r) (setCodes(r.backup_codes), setCode(''), st.reload());
              }}
            >
              {t('Neue Backup-Codes')}
            </button>
            <button
              className="btn danger"
              onClick={async () => {
                if (!confirmAsk(t('Zwei-Faktor-Login wirklich ausschalten?'))) return;
                const r = await act(() => api.post('/api/me/2fa/disable', { code, password: pw }), t('2FA ausgeschaltet'));
                if (r) (setCode(''), setPw(''), setCodes(null), st.reload());
              }}
            >
              {t('Ausschalten')}
            </button>
          </div>
        </>
      )}
    </>
  );
}

function Account() {
  const t = useT('settings');
  const [p, setP] = useState({ current: '', next: '' });
  return (
    <>
    <div className="card" style={{ maxWidth: 480 }}>
      <LanguageField />
    </div>
    <div className="card" style={{ maxWidth: 900 }} data-tour="calendar-connections">
      <CalendarConnections />
    </div>
    <div className="card" style={{ maxWidth: 480 }} data-tour="account-password">
      <h2>{t('Passwort ändern')}</h2>
      <Field label={t('Aktuelles Passwort')}>
        <Input type="password" value={p.current} onChange={(v) => setP({ ...p, current: v })} autoComplete="current-password" />
      </Field>
      <Field label={t('Neues Passwort')}>
        <Input type="password" value={p.next} onChange={(v) => setP({ ...p, next: v })} autoComplete="new-password" />
      </Field>
      <button className="btn" onClick={() => act(() => api.post('/api/me/password', p), t('Passwort geändert')).then(() => setP({ current: '', next: '' }))}>
        {t('Ändern')}
      </button>
      <hr />
      <SignInMethods />
      <hr />
      <TwoFactor />
      <hr />
      <Devices />
      <hr />
      <MoreFields id="settings-account-apps" label={t('Handy-App und Push-Nachrichten')}>
        <AppDevices />
        <hr />
        <IosAppCard />
        <hr />
        <PushSettings />
      </MoreFields>
    </div>
    </>
  );
}

const ZONE_HINT: Record<string, string> = { Kolkata: 'India', Dubai: 'UAE', Karachi: 'Pakistan', Dhaka: 'Bangladesh', Riyadh: 'Saudi Arabia', Doha: 'Qatar', Colombo: 'Sri Lanka', Kathmandu: 'Nepal', New_York: 'US Eastern', Chicago: 'US Central', Denver: 'US Mountain', Phoenix: 'US Arizona', Los_Angeles: 'US Pacific', Anchorage: 'US Alaska', Honolulu: 'US Hawaii', Toronto: 'Canada Eastern', Vancouver: 'Canada Pacific' };

/** Two steps: region (Asia, America, Europe …), then the city/zone inside it. */
function TimezonePicker({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const zones = Intl.supportedValuesOf('timeZone');
  const regions = [...new Set(zones.map((z) => z.split('/')[0]))];
  const [region, setRegion] = useState(value.split('/')[0]);
  useEffect(() => setRegion(value.split('/')[0]), [value]);
  const inRegion = zones.filter((z) => z.split('/')[0] === region);
  const name = (z: string) => { const c = z.slice(region.length + 1); return `${c.replace(/_/g, ' ')}${ZONE_HINT[c.split('/').pop()!] ? ` (${ZONE_HINT[c.split('/').pop()!]})` : ''}`; };
  return (
    <>
    <div style={{ display: 'flex', gap: 8 }}>
      <Select value={region} onChange={(r) => { setRegion(r); }} options={regions} aria="Region" />
      <Select value={inRegion.includes(value) ? value : ''} onChange={onChange} placeholder="Select…" options={inRegion.map((z): [string, string] => [z, name(z)])} aria="Time zone" />
    </div>
    {region === 'America' && (
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
        {([['America/New_York', 'Eastern'], ['America/Chicago', 'Central'], ['America/Denver', 'Mountain'], ['America/Phoenix', 'Arizona'], ['America/Los_Angeles', 'Pacific'], ['America/Anchorage', 'Alaska']] as const).map(([z, n]) => (
          <button key={z} type="button" className={`btn small ${value === z ? '' : 'secondary'}`} onClick={() => onChange(z)}>{n}</button>
        ))}
      </div>
    )}
    </>
  );
}

export function Settings({ tab: rawTab = 'company' }: { tab?: string }) {
  const t = useT('settings');
  const session = useSession();
  const admin = session.user.role === 'admin';
  // Hosted cloud mode: "Abo & Rechnung" becomes the cloud account (plan, team, data, deletion); settings/cloud is its address.
  const cloud = !!useAppInfo()?.cloud?.enabled;
  const tab = cloud && rawTab === 'cloud' ? 'subscription' : rawTab;
  const tabs: [string, string][] = [
    ['company', t('Firma')],
    ['messaging', t('E-Mail & SMS')],
    ['deliverability', t('E-Mail-Zustellung')],
    ['channels', t('Kanäle')],
    ['more-channels', t('Weitere Kanäle')],
    ['telephony', t('Telefonie')],
    ['billing', t('Rechnungen')],
    ['stripe', t('Stripe & Zahlungen')],
    ['reviews', t('Bewertungen')],
    ['chat', t('Live-Chat')],
    ['ai', t('KI-Assistent')],
    ['ai-tools', t('KI-Werkzeuge')],
    ['helpdesk', t('Service')],
    ['inbox', t('Team-Posteingang')],
    ['fields', t('Felder & Tags')],
    ['custom-values', t('Custom Values')],
    ['consent', t('Einwilligung & Recht')],
    ['api', t('API & Webhooks')],
    ['ai-providers', t('KI-Anbieter (BYOK)')],
    ['voice', t('Stimme')],
    ['memory', t('Gedächtnis')],
    ['import', t('Import')],
    ['umzug', t('Umzug')],
    ...(admin ? ([['team', t('Team')], ['locations', t('Sub-Accounts')]] as [string, string][]) : []),
    ...(session.saas?.plan ? ([['subscription', cloud ? t('Cloud-Konto') : t('Abo & Rechnung')]] as [string, string][]) : []),
    ['appearance', t('Darstellung')],
    ['account', t('Mein Konto')],
  ];
  return (
    <>
      <PageHead title={t('Einstellungen')}>
        <LearnLink label="learn" />
      </PageHead>
      <SettingsTabs tabs={tabs} value={tab} onChange={(t) => navigate(`settings/${t}`)} />
      {tab === 'company' && (
        <>
          <SimpleOnly>
            <SetupChecklist />
          </SimpleOnly>
          <Company />
        </>
      )}
      {tab === 'messaging' && (
        <>
          <EmailSms />
          <UmzugPointer kind="deliverability" />
          <MailboxSettings />
        </>
      )}
      {tab === 'channels' && (
        <>
          <MetaSettings />
          <Slot name="channels.meta" />
        </>
      )}
      {tab === 'more-channels' && <MoreChannelSettings />}
      {tab === 'telephony' && (
        <>
          <TelephonySettings />
          <Slot name="telephony.settings" />
          <BrowserPhoneSettings />
          <VoiceAiSettings />
          <Slot name="voiceai.panel" />
        </>
      )}
      {tab === 'billing' && <InvoiceSettings />}
      {tab === 'stripe' && (
        <>
          <StripeSettings />
          <Slot name="settings.payments" />
        </>
      )}
      {tab === 'reviews' && (
        <>
          <ReviewSettings />
          <GoogleBusinessSettings />
          <GoogleReviewSettings />
        </>
      )}
      {tab === 'chat' && <LiveChat />}
      {tab === 'ai' && <AiSettings />}
      {tab === 'ai-tools' && <AiTools />}
      {tab === 'helpdesk' && <HelpdeskSettings />}
      {tab === 'inbox' && <TeamInboxSettings />}
      {tab === 'fields' && <CustomFields />}
      {tab === 'custom-values' && (
        <PageSuspense>
          <CustomValuesSettings />
        </PageSuspense>
      )}
      {tab === 'consent' && (
        <PageSuspense>
          <ConsentSettings />
        </PageSuspense>
      )}
      {tab === 'api' && (
        <>
          <ApiAndHooks />
          <RestHooksPanel />
        </>
      )}
      {tab === 'import' && (
        <>
          <UmzugPointer kind="umzug" />
          <HubSpotImport />
          <GhlImport />
        </>
      )}
      {tab === 'umzug' && (
        <PageSuspense>
          <UmzugAssistent embedded />
        </PageSuspense>
      )}
      {tab === 'deliverability' && (
        <PageSuspense>
          <UmzugZustellung embedded />
        </PageSuspense>
      )}
      {tab === 'team' && admin && (
        <>
          <Team />
          <Slot name="settings.team" />
        </>
      )}
      {tab === 'locations' && admin && <Locations />}
      {tab === 'subscription' &&
        (cloud ? (
          <PageSuspense>
            <CloudAccount fallback={<SubscriptionSettings />} />
          </PageSuspense>
        ) : (
          <SubscriptionSettings />
        ))}
      {tab === 'appearance' && <Appearance />}
      {tab === 'account' && <Account />}
      {tab === 'ai-providers' && <AiConnections />}
      {tab === 'voice' && <VoiceSettingsPage />}
      {tab === 'memory' && (
        <PageSuspense>
          <CogneeSettings />
        </PageSuspense>
      )}
      {!tabs.some(([k]) => k === tab) && <Empty>{t('Unbekannter Bereich.')}</Empty>}
    </>
  );
}
