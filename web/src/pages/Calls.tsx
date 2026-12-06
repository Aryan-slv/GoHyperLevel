import { useT } from '../i18n';
import { useEffect, useState } from 'react';
import { Icon, type IconName } from '../icons';
import { api, currentLocation, dt, name } from '../api';
import { useSession } from '../session';
import { Badge, Check, CodeBox, Empty, Field, Input, Link, PageHead, Select, Spinner, Stat, Tabs, Textarea, act, confirmAsk, navigate, toast, useLoad } from '../ui';
import { lazyPages } from '../lazy';
import { CallActions, CallMeta } from './CallsNotes';
import { PhoneDialButton, phoneDial, usePhone } from './Phone';
import { AiCallButton } from './VoiceAi';
import { TicketFromCall } from './Tickets';
import { SignupLink } from '../referrals';
import { MoreFields } from '../areas/fields';
import { SortableGrid } from '../sortable/Sortable';

const { CallsFlows } = lazyPages(() => import('./CallsFlows'), 'CallsFlows');
const { CallsNumbers } = lazyPages(() => import('./CallsNumbers'), 'CallsNumbers');
const { CallsDialer } = lazyPages(() => import('./CallsDialer'), 'CallsDialer');
const { CallsIntel } = lazyPages(() => import('./CallsIntel'), 'CallsIntel');
const { CallScripts } = lazyPages(() => import('./CallScripts'), 'CallScripts');

/** Telephony over Twilio: call log page, click-to-call button, call entries in threads, settings. */

type Tone = 'gray' | 'green' | 'red' | 'blue' | 'yellow';
export const CALL_STATUS: Record<string, [string, Tone]> = {
  initiated: ['connecting', 'blue'],
  ringing: ['ringing', 'blue'],
  'in-progress': ['in progress', 'blue'],
  completed: ['answered', 'green'],
  missed: ['missed', 'red'],
  voicemail: ['Voicemail', 'yellow'],
  busy: ['busy', 'gray'],
  'no-answer': ['not reached', 'gray'],
  failed: ['failed', 'red'],
  canceled: ['canceled', 'gray'],
};

export const mmss = (sec: number) => {
  const s = Math.max(0, Math.round(sec || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

export function callIcon(c: { direction: string; status: string }): IconName {
  if (c.status === 'voicemail') return 'voicemail';
  if (c.status === 'missed') return 'callMissed';
  return c.direction === 'in' ? 'callIn' : 'callOut';
}

/** Whether click-to-call is set up (one request per sub-account and page load). */
const statusCache = new Map<string, Promise<any>>();
function useCallStatus() {
  const loc = currentLocation();
  const [st, setSt] = useState<any>(null);
  useEffect(() => {
    if (!statusCache.has(loc)) statusCache.set(loc, api.get('/api/calls/status').catch(() => null));
    let live = true;
    void statusCache.get(loc)!.then((v) => live && setSt(v));
    return () => {
      live = false;
    };
  }, [loc]);
  return st;
}
export const resetCallStatus = () => statusCache.clear();

/**
 * Call button: with the browser phone on, the call runs in the browser; otherwise click-to-call
 * (your phone rings first, then Twilio connects the contact). Hidden until telephony is set up.
 */
export function CallButton({ contactId, phone, label = 'Anrufen', onStarted }: { contactId: string; phone?: string; label?: string; onStarted?: () => void }) {
  const t = useT('panels');
  const st = useCallStatus();
  const browser = usePhone().status === 'ready';
  const [busy, setBusy] = useState(false);
  if ((!st?.ready && !browser) || !phone) return null;
  return (
    <button
      className="btn small secondary"
      disabled={busy}
      title={browser ? `${phone} im Browser anrufen` : `Erst klingelt dein Telefon, dann wird ${phone} verbunden`}
      onClick={async () => {
        if (browser && (await phoneDial(phone, { contactId }))) return onStarted?.();
        setBusy(true);
        const r = await act(() => api.post('/api/calls', { contact_id: contactId }));
        setBusy(false);
        if (r) {
          toast(t('Dein Telefon klingelt gleich – nimm ab, dann wird verbunden.'));
          onStarted?.();
        }
      }}
    >
      <Icon name="phone" size={14} /> {busy ? t('Wählt…') : label}
    </button>
  );
}

/** Extra content for a call entry in a conversation: recording player (fetched once per state). */
const callCache = new Map<string, Promise<any>>();
export function CallInfo({ m }: { m: any }) {
  const [call, setCall] = useState<any>(null);
  const key = `${m.provider_id}:${m.status}:${m.body?.length ?? 0}`;
  const mayHaveRecording = m.status === 'voicemail' || m.status === 'completed';
  useEffect(() => {
    if (!mayHaveRecording || !m.provider_id) return;
    if (!callCache.has(key)) callCache.set(key, api.get(`/api/calls/${encodeURIComponent(m.provider_id)}`).catch(() => null));
    let live = true;
    void callCache.get(key)!.then((c) => live && setCall(c));
    return () => {
      live = false;
    };
  }, [key]);
  if (!call?.has_recording) return null;
  return <Recording call={call} />;
}

export function Recording({ call }: { call: any }) {
  if (call.recording_format === 'processing') return <span className="muted small">Processing recording…</span>;
  return (
    <>
      <audio className="call-audio" controls preload="metadata" src={`${call.recording}?locationId=${encodeURIComponent(currentLocation())}`} />
      {(call.recording_duration ?? 0) > 0 && <span className="muted small"> {mmss(call.recording_duration)}</span>}
    </>
  );
}

const TABS: [string, string][] = [
  ['all', 'All'],
  ['missed', 'Missed'],
  ['voicemail', 'Voicemail'],
  ['out', 'Outgoing'],
];

/** Pages behind "Calls": the log, the telephone menu builder, numbers, the power dialer and conversation analysis. */
const TOP: [string, string, boolean][] = [
  ['log', 'Call list', false],
  ['dialer', 'Power dialer', false],
  ['intel', 'Conversations', false],
  ['scripts', 'Scripts', true],
  ['ivr', 'Phone menu', true],
  ['numbers', 'Numbers', true],
];

export function Calls({ tab, item }: { tab?: string; item?: string }) {
  const t = useT('panels');
  const session = useSession();
  const canSettings = session.user.role === 'admin' || !session.user.permissions || session.user.permissions.includes('settings');
  const tops = TOP.filter(([, , settings]) => canSettings || !settings);
  const cur = tops.some(([k]) => k === tab) ? tab! : 'log';
  return (
    <>
      <PageHead title={t('Anrufe')} sub="Incoming and outgoing calls — missed calls, phone menus, numbers, power dialer and conversation analysis">
        <PhoneDialButton />
        {canSettings && (
          <Link to="settings/telephony" className="btn secondary">
            {t('Einstellungen')}
          </Link>
        )}
      </PageHead>
      <div style={{ margin: '0 0 12px' }} data-tour="calls-tabs">
        <Tabs tabs={tops.map(([k, l]) => [k, l])} value={cur} onChange={(k) => navigate(k === 'log' ? 'calls' : `calls/${k}`)} />
      </div>
      {cur === 'log' && <CallLog />}
      {cur === 'ivr' && <CallsFlows />}
      {cur === 'numbers' && <CallsNumbers />}
      {cur === 'dialer' && <CallsDialer />}
      {cur === 'intel' && <CallsIntel open={item} />}
      {cur === 'scripts' && <CallScripts />}
    </>
  );
}

function CallLog() {
  const session = useSession();
  const [tab, setTab] = useState('all');
  const [q, setQ] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [page, setPage] = useState(0);
  const pageSize = 50;
  const status = useLoad(() => api.get('/api/calls/status').catch(() => null), []);
  const params = new URLSearchParams({
    limit: String(pageSize),
    offset: String(page * pageSize),
    ...(q ? { q } : {}),
    ...(fromDate ? { from: fromDate } : {}),
    ...(toDate ? { to: toDate } : {}),
    ...(tab === 'missed' ? { status: 'missed,voicemail', direction: 'in' } : tab === 'voicemail' ? { status: 'voicemail' } : tab === 'out' ? { direction: 'out' } : {}),
  });
  const list = useLoad(() => api.get(`/api/calls?${params}`), [tab, q, fromDate, toDate, page]);
  useEffect(() => {
    const t = setInterval(() => void list.reload(), 20000);
    return () => clearInterval(t);
  }, [tab, q, fromDate, toDate, page]);
  const canSettings = session.user.role === 'admin' || !session.user.permissions || session.user.permissions.includes('settings');
  const st = list.data?.stats;
  const totalRows = Number(list.data?.total ?? list.data?.calls?.length ?? 0);
  const totalPages = Math.max(1, Math.ceil(totalRows / pageSize));
  return (
    <>
      {status.data && !status.data.ready && (
        <div className="card call-setup" data-tour="calls-setup">
          <strong>
            <Icon name="phone" /> Telephony ({status.data.carrier === 'telnyx' ? 'Telnyx' : 'Twilio'}) is not set up yet.
          </strong>{' '}
          Missing: {status.data.missing.join(', ')}. {canSettings ? <Link to="settings/telephony">Set up now</Link> : 'Please ask your agency admin.'}
        </div>
      )}
      {st && (
        <SortableGrid id="calls-stats" className="stats" data-tour="calls-stats">
          <Stat label="Total calls" value={st.total_calls ?? st.total} sub="All-time calls logged" />
          <Stat label="Recordings saved" value={st.total_recordings ?? 0} sub="All-time recordings stored" />
        </SortableGrid>
      )}
      <div className="row" style={{ alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
        <Tabs tabs={TABS} value={tab} onChange={(v) => { setTab(v); setPage(0); }} />
        <div className="row" style={{ gap: 6, alignItems: 'center', marginLeft: 'auto', flexWrap: 'wrap' }}>
          <input type="date" className="input" value={fromDate} onChange={(e) => { setFromDate(e.target.value); setPage(0); }} aria-label="From date" title="From date" style={{ width: 'auto' }} />
          <span className="muted small">to</span>
          <input type="date" className="input" value={toDate} onChange={(e) => { setToDate(e.target.value); setPage(0); }} aria-label="To date" title="To date" style={{ width: 'auto' }} />
          {(fromDate || toDate) && (
            <button type="button" className="btn small secondary" onClick={() => { setFromDate(''); setToDate(''); setPage(0); }}>
              Clear
            </button>
          )}
          <div style={{ width: 220 }} data-tour="calls-search">
            <Input value={q} onChange={(v) => { setQ(v); setPage(0); }} placeholder="Number, name, transcript…" />
          </div>
        </div>
      </div>
      {!list.data ? (
        <Spinner />
      ) : list.data.calls.length ? (
        <>
        <div className="table-wrap" data-tour="calls-list">
          <table className="t calls">
            <thead>
              <tr>
                <th></th>
                <th>Contact</th>
                <th>Status</th>
                <th>Duration</th>
                <th>When</th>
                <th>Voicemail / recording</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {list.data.calls.map((c: any) => {
                const [label, tone] = CALL_STATUS[c.status] ?? [c.status, 'gray'];
                const number = c.direction === 'in' ? c.from_number : c.to_number;
                return (
                  <tr key={c.id} className={c.missed ? 'missed' : ''}>
                    <td title={c.direction === 'in' ? 'incoming' : 'outgoing'}>
                      <Icon name={callIcon(c)} />
                    </td>
                    <td>
                      {c.contact_id ? <Link to={`contacts/${c.contact_id}`}>{c.contact_name || name(c)}</Link> : <span className="muted">Unknown</span>}
                      <div className="muted small">{number || 'Number withheld'}</div>
                      <CallMeta c={c} />
                    </td>
                    <td>
                      <Badge tone={tone}>{label}</Badge>
                      {String(c.reason).startsWith('ai') && (
                        <>
                          {' '}
                          <Badge tone="purple">AI</Badge>
                        </>
                      )}
                      {c.missed && c.reason === 'closed' && <div className="muted small">outside business hours</div>}
                      {c.error && <div className="muted small">{c.error}</div>}
                    </td>
                    <td>{c.answered ? mmss(c.duration) : c.status === 'voicemail' ? mmss(c.recording_duration) : '–'}</td>
                    <td className="muted">{dt(c.started_at)}</td>
                    <td style={{ minWidth: 240 }}>
                      {c.has_recording && <Recording call={c} />}
                      {c.transcription && <div className="small call-transcript">“{c.transcription}”</div>}
                      {String(c.reason).startsWith('ai') && <AiCallButton callId={c.id} />}
                    </td>
                    <td>
                      <div className="actions" style={{ flexWrap: 'nowrap', justifyContent: 'flex-end' }}>
                        {c.contact_id && <CallButton contactId={c.contact_id} phone={c.contact_phone || number} label="Call back" onStarted={list.reload} />}
                        {c.contact_id && <TicketFromCall call={c} />}
                        <CallActions c={c} onChanged={list.reload} />
                        {c.has_recording && (
                          <button
                            className="icon-btn"
                            title="Delete recording (locally and at carrier)"
                            aria-label="Delete recording"
                            onClick={async () => confirmAsk('Permanently delete this recording (both locally and at your carrier)?') && (await act(() => api.del(`/api/calls/${c.id}/recording`), 'Recording deleted')) && list.reload()}
                          >
                            <Icon name="trash" size={14} />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {totalRows > pageSize && (
          <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', marginTop: 10 }}>
            <span className="muted small">
              Showing {page * pageSize + 1}–{Math.min((page + 1) * pageSize, totalRows)} of {totalRows} calls
            </span>
            <div className="actions">
              <button className="btn small secondary" disabled={page === 0} onClick={() => setPage((p) => Math.max(0, p - 1))}>
                Previous
              </button>
              <span className="muted small">
                Page {page + 1} of {totalPages}
              </span>
              <button className="btn small secondary" disabled={page + 1 >= totalPages} onClick={() => setPage((p) => p + 1)}>
                Next
              </button>
            </div>
          </div>
        )}
        </>
      ) : (
        <Empty>{tab === 'all' && !q ? 'No calls yet. Calls to your configured number and clicks on “Call” on a contact appear here.' : 'No calls in this view.'}</Empty>
      )}
    </>
  );
}

// --- settings ------------------------------------------------------------------------

const DAYS: [string, string][] = [
  ['mon', 'Monday'],
  ['tue', 'Tuesday'],
  ['wed', 'Wednesday'],
  ['thu', 'Thursday'],
  ['fri', 'Friday'],
  ['sat', 'Saturday'],
  ['sun', 'Sunday'],
];

export function TelephonySettings() {
  const t = useT('panels');
  const session = useSession();
  const data = useLoad(() => api.get('/api/telephony/settings'), []);
  const [s, setS] = useState<any>();
  const [nums, setNums] = useState<any[] | null>(null);
  const [checkRes, setCheckRes] = useState<{ ok: boolean; items: { ok: boolean; area: string; message: string }[] } | null>(null);
  const [busy, setBusy] = useState('');
  useEffect(() => {
    if (data.data) {
      setS({
        ...data.data,
        numbers: (data.data.numbers ?? []).join(', '),
        telnyx_numbers: (data.data.telnyx_numbers ?? []).join(', '),
        forward_to: (data.data.forward_to ?? []).join(', '),
      });
    }
  }, [data.data]);
  if (!s) return <Spinner />;
  const set = (p: any) => setS({ ...s, ...p });
  const setDay = (k: string, p: any) => set({ hours: { ...s.hours, [k]: { ...s.hours[k], ...p } } });
  const tz = session.locations.find((l) => l.id === session.locationId)?.timezone ?? 'Europe/Berlin';
  const save = async () => {
    const {
      carrier,
      account_sid,
      auth_token,
      numbers,
      telnyx_api_key,
      telnyx_public_key,
      telnyx_app_id,
      telnyx_connection_id,
      telnyx_outbound_profile_id,
      messaging_profile_id,
      telnyx_numbers,
      forward_to,
      ring_timeout,
      hours_mode,
      hours,
      greeting,
      voicemail,
      max_length,
      transcribe,
      record_inbound,
      record_outbound,
      record_announce,
      record_announce_text,
      retention_recordings_days,
      retention_voicemail_days,
      telnyx_delete_after_days,
      retention_audio_only_days,
      notify_missed,
      notify_voicemail,
    } = s;
    const r = await act(
      () =>
        api.put('/api/telephony/settings', {
          carrier,
          account_sid,
          auth_token,
          numbers,
          telnyx_api_key,
          telnyx_public_key,
          telnyx_app_id,
          telnyx_connection_id,
          telnyx_outbound_profile_id,
          messaging_profile_id,
          telnyx_numbers,
          forward_to,
          ring_timeout,
          hours_mode,
          hours,
          greeting,
          voicemail,
          max_length,
          transcribe,
          record_inbound,
          record_outbound,
          record_announce,
          record_announce_text,
          retention_recordings_days,
          retention_voicemail_days,
          telnyx_delete_after_days,
          retention_audio_only_days,
          notify_missed,
          notify_voicemail,
        }),
      t('Gespeichert'),
    );
    if (r) {
      data.setData(r);
      resetCallStatus();
      window.dispatchEvent(new CustomEvent('pghl:telephony-saved'));
    }
    return r;
  };
  const loadNumbers = async () => {
    setBusy('numbers');
    const r = await act(() => api.get<any[]>('/api/telephony/numbers'));
    setBusy('');
    if (r) setNums(r);
  };
  const d = data.data;
  return (
    <div className="row" style={{ alignItems: 'flex-start' }}>
      <div className="card" style={{ flex: '1 1 380px' }} data-tour="tel-twilio">
        <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
          <h2>
            <Icon name="phone" size={18} />{' '}{s.carrier === 'telnyx' ? 'Telnyx Telephony' : <>{t('Twilio-Zugang')}{' '}<SignupLink id="twilio" /></>}
          </h2>
          {d.ready ? <Badge tone="green">{t('Bereit')}</Badge> : <Badge tone="yellow">{t('Es fehlt:')}{' '}{d.missing.join(', ')}</Badge>}
        </div>
        <Field label="Carrier">
          <Select
            value={s.carrier}
            onChange={(v) => {
              set({ carrier: v });
              setCheckRes(null);
            }}
            options={[
              ['twilio', 'Twilio'],
              ['telnyx', 'Telnyx (Call Control)'],
            ]}
          />
        </Field>
        {s.carrier !== d.carrier && (
          <p className="voice-warn small">
            Switching carrier keeps the other carrier&apos;s settings. Numbers, menus, and caller IDs belong to one carrier. Save to apply.
          </p>
        )}
        {s.carrier === 'telnyx' ? (
          <>
            <p className="muted small">
              Configure Telnyx Call Control (Voice API Application + Credential Connection with Park Outbound Calls enabled).
            </p>
            {d.telnyx_sms_keys_available && (
              <div className="actions" style={{ marginBottom: 10 }}>
                <button
                  className="btn small secondary"
                  disabled={busy === 'sms-keys'}
                  onClick={async () => {
                    setBusy('sms-keys');
                    const r = await act(() => api.post('/api/telephony/telnyx/use-sms-keys'), 'Copied keys from Telnyx SMS settings');
                    setBusy('');
                    if (r) {
                      data.setData(r);
                      resetCallStatus();
                    }
                  }}
                >
                  Copy API key &amp; public key from Telnyx SMS settings
                </button>
              </div>
            )}
            <Field label="Telnyx API Key" hint="Stored encrypted and never shown again.">
              <Input type="password" value={s.telnyx_api_key} onChange={(v) => set({ telnyx_api_key: v })} placeholder="KEY…" autoComplete="new-password" />
            </Field>
            <Field label="Telnyx Public Key" hint="Ed25519 webhook verification key (Telnyx Portal → Account → Keys & Credentials → Public Key).">
              <Input value={s.telnyx_public_key} onChange={(v) => set({ telnyx_public_key: v })} placeholder="Base64 public key…" autoComplete="off" />
            </Field>
            <div className="grid2">
              <Field label="Voice API Application ID">
                <Input value={s.telnyx_app_id} onChange={(v) => set({ telnyx_app_id: v })} placeholder="Application ID…" autoComplete="off" />
              </Field>
              <Field label="Credential Connection ID">
                <Input value={s.telnyx_connection_id} onChange={(v) => set({ telnyx_connection_id: v })} placeholder="Connection ID…" autoComplete="off" />
              </Field>
              <Field label="Outbound Voice Profile ID">
                <Input value={s.telnyx_outbound_profile_id} onChange={(v) => set({ telnyx_outbound_profile_id: v })} placeholder="Profile ID…" autoComplete="off" />
              </Field>
              <Field label="Messaging Profile ID" hint="Shared with Telnyx SMS settings.">
                <Input value={s.messaging_profile_id} onChange={(v) => set({ messaging_profile_id: v })} placeholder="UUID (optional)…" autoComplete="off" />
              </Field>
            </div>
            <Field label="Telnyx Number(s)" hint="Comma-separated E.164 numbers assigned to your Voice API Application; the first is used as default caller ID.">
              <Input value={s.telnyx_numbers} onChange={(v) => set({ telnyx_numbers: v })} placeholder="+1252…" />
            </Field>
            <div className="actions">
              <button
                className="btn small secondary"
                disabled={busy === 'check'}
                onClick={async () => {
                  setBusy('check');
                  const saved = await save();
                  if (!saved) {
                    setBusy('');
                    return;
                  }
                  const r = await act(() => api.post<{ ok: boolean; items: { ok: boolean; area: string; message: string }[] }>('/api/telephony/telnyx/check'));
                  setBusy('');
                  if (r) setCheckRes(r);
                }}
              >
                <Icon name="refresh" size={14} /> Check connection
              </button>
              <button
                className="btn small secondary"
                disabled={busy === 'apply'}
                onClick={async () => {
                  setBusy('apply');
                  const saved = await save();
                  if (!saved) {
                    setBusy('');
                    return;
                  }
                  const plan = await act(() => api.post<{ applied: boolean; changes: { summary: string }[] }>('/api/telephony/telnyx/apply', { confirm: false }));
                  setBusy('');
                  if (!plan) return;
                  if (!plan.changes.length) {
                    toast('Telnyx Voice API Application and Credential Connection already match.');
                    return;
                  }
                  if (!confirmAsk(`Apply these changes to Telnyx?\n\n${plan.changes.map((c) => `• ${c.summary}`).join('\n')}`)) return;
                  setBusy('apply');
                  const done = await act(() => api.post('/api/telephony/telnyx/apply', { confirm: true }), 'Telnyx settings applied');
                  setBusy('');
                  if (done) {
                    const r = await act(() => api.post<{ ok: boolean; items: { ok: boolean; area: string; message: string }[] }>('/api/telephony/telnyx/check'));
                    if (r) setCheckRes(r);
                  }
                }}
              >
                Apply settings to Telnyx
              </button>
            </div>
            {checkRes && (
              <div style={{ marginTop: 10 }}>
                {checkRes.items.map((item, idx) => (
                  <div key={idx} className="small" style={{ display: 'flex', gap: 8, alignItems: 'baseline', marginBottom: 4 }}>
                    <Badge tone={item.ok ? 'green' : 'yellow'}>{item.ok ? 'OK' : 'Fix'}</Badge>
                    <span>
                      <strong>{item.area}:</strong> {item.message}
                    </span>
                  </div>
                ))}
              </div>
            )}
            <MoreFields id="telnyx-webhooks" label="Webhook URLs">
              {d.https_warning && (
                <p className="voice-warn small">
                  Your public base URL is not HTTPS. Telnyx requires an HTTPS webhook URL in production (use a Cloudflare tunnel for local testing).
                </p>
              )}
              <Field label="Voice API App &amp; Credential Connection Webhook URL (POST, API v2)">
                <CodeBox text={d.telnyx_webhooks?.call_control ?? ''} />
              </Field>
              {d.telnyx_webhooks?.sms && (
                <Field label="Messaging Profile Webhook URL (POST, API v2)">
                  <CodeBox text={d.telnyx_webhooks.sms} />
                </Field>
              )}
            </MoreFields>
          </>
        ) : (
          <>
            <p className="muted small">
              {t('Account SID und Auth Token stehen in der Twilio-Konsole auf der Startseite (deutsche Nummern brauchen einen Adressnachweis).')}
              {d.uses_sms_credentials && ' Leer gelassen, nutzt die Telefonie die Twilio-Daten aus „E-Mail & SMS“.'}
            </p>
            <Field label="Account SID">
              <Input value={s.account_sid} onChange={(v) => set({ account_sid: v })} placeholder={d.uses_sms_credentials ? t('aus den SMS-Einstellungen') : 'AC…'} autoComplete="off" />
            </Field>
            <Field label="Auth Token" hint={t('Wird verschlüsselt gespeichert und nie wieder angezeigt.')}>
              <Input type="password" value={s.auth_token} onChange={(v) => set({ auth_token: v })} placeholder={d.uses_sms_credentials ? t('aus den SMS-Einstellungen') : ''} autoComplete="new-password" />
            </Field>
            <Field label={t('Twilio-Nummer(n)')} hint={d.effective_numbers.length && !s.numbers ? `Aus den SMS-Einstellungen: ${d.effective_numbers.join(', ')}` : t('Mehrere mit Komma trennen; die erste ist Absender bei Klick-Anrufen.')}>
              <Input value={s.numbers} onChange={(v) => set({ numbers: v })} placeholder="+4930…" />
            </Field>
            <div className="actions">
              <button className="btn small secondary" disabled={busy === 'numbers'} onClick={loadNumbers}>
                <Icon name="refresh" size={14} />{' '}{t('Nummern von Twilio laden')}
              </button>
            </div>
            {nums && (
              <table className="t" style={{ marginTop: 10 }}>
                <tbody>
                  {nums.map((n) => (
                    <tr key={n.sid}>
                      <td>
                        <strong>{n.phone_number}</strong>
                        <div className="muted small">{n.friendly_name}</div>
                      </td>
                      <td style={{ textAlign: 'right' }}>
                        {n.connected ? (
                          <Badge tone="green">verbunden</Badge>
                        ) : (
                          <button
                            className="btn small"
                            onClick={async () => {
                              if (n.voice_url && !confirmAsk(`Diese Nummer zeigt bisher auf ${n.voice_url}. Auf HyperLevel umstellen?`)) return;
                              const r = await act(() => api.post(`/api/telephony/numbers/${n.sid}/connect`), t('Webhooks eingetragen'));
                              if (r) {
                                data.setData(r.settings);
                                resetCallStatus();
                                void loadNumbers();
                              }
                            }}
                          >
                            {t('Verbinden')}
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                  {!nums.length && (
                    <tr>
                      <td className="muted">{t('Keine Nummern in diesem Twilio-Konto.')}</td>
                    </tr>
                  )}
                </tbody>
              </table>
            )}
            <MoreFields id="tel-webhooks" label={t('Webhook-Adressen')}>
              <p className="muted small">{t('„Verbinden“ trägt diese Adressen bei der Nummer ein. Von Hand: Twilio → Phone Numbers → Number → Voice Configuration.')}</p>
              <Field label="A call comes in (Webhook, POST)">
                <CodeBox text={d.webhooks.voice} />
              </Field>
              <Field label="Call status changes (POST)">
                <CodeBox text={d.webhooks.status} />
              </Field>
            </MoreFields>
          </>
        )}
      </div>

      <div className="card" style={{ flex: '1 1 380px' }} data-tour="tel-incoming">
        <h2>
          <Icon name="callIn" size={18} />{' '}{t('Eingehende Anrufe')}
        </h2>
        <div className="grid2">
          <Field label={t('Weiterleiten an (dein Handy)')} hint={t('Mehrere Nummern klingeln gleichzeitig.')}>
            <Input value={s.forward_to} onChange={(v) => set({ forward_to: v })} placeholder="+49151…" />
          </Field>
          <Field label={t('Klingeldauer (Sekunden)')} hint={t('Kürzer als deine Handy-Mailbox, sonst nimmt die ab.')}>
            <Input type="number" value={s.ring_timeout} onChange={(v) => set({ ring_timeout: Number(v) })} min={5} max={60} />
          </Field>
        </div>
        <Field label={t('Erreichbarkeit')}>
          <Select
            value={s.hours_mode}
            onChange={(v) => set({ hours_mode: v })}
            options={[
              ['hours', 'Zu Geschäftszeiten weiterleiten, sonst Voicemail'],
              ['always', 'Immer weiterleiten'],
              ['never', 'Nie weiterleiten – immer Voicemail'],
            ]}
          />
        </Field>
        {s.hours_mode === 'hours' && (
          <div className="hours">
            <div className="muted small" style={{ marginBottom: 6 }}>
              {t('Zeitzone:')}{' '}{tz}
            </div>
            {DAYS.map(([k, l]) => (
              <div key={k} className="hours-row">
                <Check checked={!!s.hours[k]?.open} onChange={(v) => setDay(k, { open: v })} label={l} />
                <Input type="time" value={s.hours[k]?.from} onChange={(v) => setDay(k, { from: v })} disabled={!s.hours[k]?.open} aria-label={`${l} ${t('von')}`} />
                <span className="muted">{t('bis')}</span>
                <Input type="time" value={s.hours[k]?.to} onChange={(v) => setDay(k, { to: v })} disabled={!s.hours[k]?.open} aria-label={`${l} ${t('bis')}`} />
              </div>
            ))}
          </div>
        )}
        <hr />
        <h2 data-tour="tel-voicemail">
          <Icon name="voicemail" size={18} />{' '}{t('Ansage & Voicemail')}
        </h2>
        <Field label={t('Ansage, wenn niemand abnimmt')} hint={t('Platzhalter: {{location.name}}. Wird mit deutscher Computerstimme vorgelesen.')}>
          <Textarea
            value={s.greeting === d.default_greeting && t.locale === 'en' ? t('Hallo, Sie haben {{location.name}} erreicht. Gerade ist leider niemand erreichbar. Bitte hinterlassen Sie nach dem Signalton Ihren Namen und Ihre Nummer – wir rufen zurück.') : s.greeting}
            onChange={(v) => set({ greeting: v })}
            rows={3}
            placeholder={t.locale === 'en' ? t('Hallo, Sie haben {{location.name}} erreicht. Gerade ist leider niemand erreichbar. Bitte hinterlassen Sie nach dem Signalton Ihren Namen und Ihre Nummer – wir rufen zurück.') : d.default_greeting}
          />
        </Field>
        <Check checked={s.voicemail} onChange={(v) => set({ voicemail: v })} label={t('Nach der Ansage eine Voicemail aufnehmen')} />
        {s.voicemail && (
          <MoreFields id="tel-voicemail" values={[s.transcribe]}>
            <Field label={t('Höchstlänge (Sekunden)')}>
              <Input type="number" value={s.max_length} onChange={(v) => set({ max_length: Number(v) })} min={10} max={600} />
            </Field>
            <Check checked={s.transcribe} onChange={(v) => set({ transcribe: v })} label={t('Voicemails automatisch transkribieren und zusammenfassen (mit dem Sprachanbieter der Gesprächsauswertung)')} />
          </MoreFields>
        )}
        <Check checked={s.notify_voicemail} onChange={(v) => set({ notify_voicemail: v })} label={t('Team per E-Mail über neue Voicemails informieren')} />
        <Check checked={s.notify_missed} onChange={(v) => set({ notify_missed: v })} label={t('Team auch über verpasste Anrufe ohne Voicemail informieren')} />
        <hr />
        <h2>
          <Icon name="callOut" size={18} />{' '}{t('Aufzeichnung')}
        </h2>
        <p className="muted small">{t('Gespräche nur aufzeichnen, wenn alle Beteiligten zugestimmt haben (§ 201 StGB, DSGVO). Aufnahmen bleiben bei Twilio und lassen sich in der Anrufliste löschen.')}</p>
        <Check checked={s.record_outbound} onChange={(v) => set({ record_outbound: v })} label={t('Klick-Anrufe aufzeichnen')} />
        <Check checked={s.record_inbound} onChange={(v) => set({ record_inbound: v })} label={t('Angenommene eingehende Anrufe aufzeichnen')} />
        {(s.record_inbound || s.record_outbound) && (
          <div data-tour="tel-notice">
            <Check checked={s.record_announce} onChange={(v) => set({ record_announce: v })} label={t('Vor der Aufzeichnung ansagen, dass das Gespräch aufgezeichnet wird (empfohlen)')} />
            {s.record_announce ? (
              <Field label={t('Wortlaut des Hinweises')} hint={t('Wird allen Beteiligten vorgelesen, bevor verbunden wird – bei eingehenden Anrufen dem Anrufer, bei ausgehenden der angerufenen Person. Leer: die Standardansage.')}>
                <Textarea value={s.record_announce_text} onChange={(v) => set({ record_announce_text: v })} rows={3} maxLength={500} placeholder={d.default_record_notice} />
              </Field>
            ) : (
              <p className="voice-warn small">{t('Ohne Hinweis dürfen Gespräche nur aufgezeichnet werden, wenn alle Beteiligten vorher zugestimmt haben (§ 201 StGB). Bei Anrufen aus dem Browser-Telefon und beim Power-Dialer gilt dasselbe.')}</p>
            )}
          </div>
        )}
        <MoreFields id="tel-retention" label={t('Automatisch löschen')} values={[s.retention_recordings_days, s.retention_voicemail_days, s.telnyx_delete_after_days, s.retention_audio_only_days]}>
        {d.ffmpeg_installed === false && (
          <p className="voice-warn small" style={{ marginBottom: 8 }}>
            ffmpeg is not installed on this server — recordings are stored uncompressed as WAV until ffmpeg is available.
          </p>
        )}
        <div className="muted small" style={{ marginBottom: 8 }}>
          Local recording disk usage: {((Number(d.recording_disk_bytes ?? 0)) / (1024 * 1024)).toFixed(2)} MB (stored under <code>data/call-recordings/</code>; back up separately from DB snapshots).
        </div>
        <div className="grid2">
          <Field label={t('Aufnahmen löschen nach (Tagen)')} hint={t('0 = nicht automatisch. Die Aufnahme wird auch bei Twilio gelöscht.')}>
            <Input type="number" min={0} max={3650} value={s.retention_recordings_days} onChange={(v) => set({ retention_recordings_days: Number(v) })} />
          </Field>
          <Field label={t('Voicemails löschen nach (Tagen)')} hint={t('0 = nicht automatisch.')}>
            <Input type="number" min={0} max={3650} value={s.retention_voicemail_days} onChange={(v) => set({ retention_voicemail_days: Number(v) })} />
          </Field>
          <Field label="Delete Telnyx copy after (days)" hint="0 = keep at Telnyx. Deletes remote Telnyx copy only after local copy is verified.">
            <Input type="number" min={0} max={3650} value={s.telnyx_delete_after_days ?? 30} onChange={(v) => set({ telnyx_delete_after_days: Number(v) })} />
          </Field>
          <Field label="Delete audio only after (days)" hint="0 = keep. Deletes audio file & Telnyx copy while keeping the transcript.">
            <Input type="number" min={0} max={3650} value={s.retention_audio_only_days ?? 0} onChange={(v) => set({ retention_audio_only_days: Number(v) })} />
          </Field>
        </div>
        </MoreFields>
      </div>

      <div className="card" style={{ flex: '1 1 100%' }}>
        <div className="actions">
          <button className="btn" onClick={save}>
            {t('Speichern')}
          </button>
          <button
            className="btn secondary"
            disabled={!d.ready || busy === 'test'}
            title={d.ready ? t('Ruft deine Weiterleitungsnummer an') : t('Erst alles eintragen und speichern')}
            onClick={async () => {
              setBusy('test');
              const r = await act(() => api.post('/api/telephony/test-call'));
              setBusy('');
              if (r) toast(t('Testanruf gestartet – dein Handy klingelt gleich.'));
            }}
          >
            <Icon name="phone" size={14} />{' '}{t('Testanruf an mein Handy')}
          </button>
          <span className="muted small">{t('Tipp: Workflow-Vorlage „Verpasster Anruf: SMS zurück + Rückruf-Aufgabe“ unter Automationen.')}</span>
        </div>
      </div>
    </div>
  );
}
