import { api, dt } from '../api';
import { useT } from '../i18n';
import { Check, Select, act, useLoad } from '../ui';

/** Pieces of the contact page's left panel (GoHighLevel layout: owner, DND tab, workflows). */

export function ContactOwner({ contactId, value, onSaved }: { contactId: string; value: string | null; onSaved: () => void }) {
  const t = useT('contacts');
  const users = useLoad(() => api.get<{ id: string; name: string }[]>('/api/location-users').catch(() => []), []);
  return (
    <Select
      value={value ?? ''}
      aria={t('Zuständig')}
      options={[['', t('Niemand zugewiesen')], ...(users.data ?? []).map((u): [string, string] => [u.id, u.name])]}
      onChange={(v) => void act(() => api.post('/api/contacts/bulk-owner', { ids: [contactId], assigned_to: v || null }), t('Gespeichert')).then(onSaved)}
    />
  );
}

export function ContactDnd({ contactId, all, onAll }: { contactId: string; all: boolean; onAll: (v: boolean) => void }) {
  const t = useT('contacts');
  const { data, setData } = useLoad(() => api.get<{ channels: string[] }>(`/api/contacts/${contactId}/dnd`), [contactId]);
  const set = async (channel: string, on: boolean) => {
    const r = await act(() => api.put(`/api/contacts/${contactId}/dnd`, { channel, on }), t('Gespeichert'));
    if (r) setData(r as { channels: string[] });
  };
  const channels: [string, string][] = [['email', t('E-Mail')], ['sms', t('Textnachrichten')], ['phone', t('Anrufe & Mailbox')], ['whatsapp', 'WhatsApp'], ['messenger', 'Messenger'], ['instagram', 'Instagram']];
  return (
    <>
      <Check checked={all} onChange={onAll} label={t('Alle Kanäle sperren')} />
      <p className="muted small" style={{ textAlign: 'center' }}>{t('oder einzeln')}</p>
      {channels.map(([k, label]) => (
        <Check key={k} checked={all || !!data?.channels.includes(k)} onChange={(v) => !all && void set(k, v)} label={label} />
      ))}
    </>
  );
}

export function ContactWorkflowRuns({ contactId, tick }: { contactId: string; tick: number }) {
  const t = useT('contacts');
  const runs = useLoad(() => api.get<{ id: string; status: string; created_at: string; name: string }[]>(`/api/contacts/${contactId}/workflow-runs`).catch(() => []), [contactId, tick]);
  const list = (title: string, active: boolean) => {
    const rows = (runs.data ?? []).filter((r) => ['active', 'waiting', 'running'].includes(r.status) === active);
    return (
      <div style={{ marginBottom: 10 }}>
        <div className="muted small">{title}</div>
        {rows.length ? rows.map((r) => <div key={r.id}>{r.name} <span className="muted small">{dt(r.created_at)}</span></div>) : <div className="muted">–</div>}
      </div>
    );
  };
  return (
    <>
      {list(t('Aktive Workflows'), true)}
      {list(t('Frühere Workflows'), false)}
    </>
  );
}
