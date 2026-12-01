import { useEffect, useState } from 'react';
import { api, euro } from '../api';
import { useT } from '../i18n';
import { act, Badge, confirmAsk, Copy, Input, Link, useLoad } from '../ui';

/**
 * Contacts and opportunities, seen from both sides: a deal has one primary contact and any number of further ones; a contact
 * has any number of deals. `DealContacts` sits in the deal dialog, `ContactDeals` on the contact page.
 */

interface Person {
  contact_id: string;
  primary: boolean;
  name: string;
  email: string;
  phone: string;
  external_id: string;
}

/** Looks like a record ID (ours or an imported one), not like a name or an e-mail address. */
const isId = (s: string) => /^[A-Za-z0-9_-]{12,64}$/.test(s);

/** An ID with its copy button; the second line is the ID the record had in GoHighLevel, if it was imported. */
function Ids({ label, id, external }: { label: string; id: string; external?: string | null }) {
  const t = useT('deals');
  const rows: [string, string][] = [[label, id], ...(external ? [[t('GoHighLevel-ID'), external] as [string, string]] : [])];
  return (
    <>
      {rows.map(([name, value]) => (
        <div key={name} className="row small muted" style={{ alignItems: 'center', gap: 6, marginTop: 2 }}>
          <span>{name}:</span>
          <code style={{ userSelect: 'all' }}>{value}</code>
          <Copy text={value} />
        </div>
      ))}
    </>
  );
}

function useSearch<T>(q: string, load: (q: string) => Promise<T[]>) {
  const [found, setFound] = useState<T[]>([]);
  useEffect(() => {
    if (q.trim().length < 2) return setFound([]);
    let live = true;
    const timer = setTimeout(() => load(q.trim()).then((r) => live && setFound(r)).catch(() => live && setFound([])), 200);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [q]);
  return found;
}

export function DealContacts({ dealId, externalId, onPrimary }: { dealId: string; externalId?: string | null; onPrimary: (contactId: string) => void }) {
  const t = useT('deals');
  const list = useLoad(() => api.get<Person[]>(`/api/opportunities/${dealId}/contacts`), [dealId]);
  const [q, setQ] = useState('');
  // By name or e-mail – or by pasting a contact ID.
  const found = useSearch(q, async (s) => {
    const byId = isId(s) ? await api.get<any[]>(`/api/opportunities/${dealId}/contacts?find=${encodeURIComponent(s)}`) : [];
    const hits = byId.length ? byId : (await api.get<{ contacts: any[] }>(`/api/contacts?q=${encodeURIComponent(s)}&limit=8`)).contacts;
    return hits.filter((c) => c?.id);
  });
  const linked = new Set((list.data ?? []).map((p) => p.contact_id));
  const label = (c: any) => [c.first_name, c.last_name].filter(Boolean).join(' ') || c.email || c.phone || '–';

  return (
    <div style={{ marginBottom: 14 }} data-tour="deal-contacts">
      <Ids label={t('Opportunity-ID')} id={dealId} external={externalId} />
      <strong>{t('Kontakte')}</strong>
      {list.error && <p className="small" role="alert" style={{ color: 'var(--red)' }}>{list.error}</p>}
      {(list.data ?? []).map((p) => (
        <div key={p.contact_id} className="row" style={{ alignItems: 'center', padding: '4px 0', borderBottom: '1px solid var(--line)' }}>
          <div className="grow">
            <Link to={`contacts/${p.contact_id}`}>{p.name || p.email || '–'}</Link> {p.primary && <Badge tone="blue">{t('Hauptkontakt')}</Badge>}
            <div className="muted small">{[p.email, p.phone].filter(Boolean).join(' · ')}</div>
            <Ids label={t('Kontakt-ID')} id={p.contact_id} external={p.external_id} />
          </div>
          {!p.primary && (
            <>
              <button
                type="button"
                className="btn small secondary"
                onClick={async () => (await act(() => api.patch(`/api/opportunities/${dealId}`, { contact_id: p.contact_id }), t('Gespeichert'))) && (onPrimary(p.contact_id), list.reload())}
              >
                {t('Zum Hauptkontakt machen')}
              </button>
              <button
                type="button"
                className="btn small ghost"
                onClick={async () => confirmAsk(t('„{name}“ von dieser Opportunity entfernen?', { name: p.name })) && (await act(() => api.del(`/api/opportunities/${dealId}/contacts/${p.contact_id}`))) && list.reload()}
              >
                {t('Entfernen')}
              </button>
            </>
          )}
        </div>
      ))}
      <div style={{ marginTop: 8 }}>
        <Input value={q} onChange={setQ} placeholder={t('Kontakt hinzufügen: Name, E-Mail oder ID…')} aria-label={t('Kontakt hinzufügen: Name, E-Mail oder ID…')} />
        {q.trim() === dealId || (externalId && q.trim() === externalId) ? (
          <p className="small muted" role="status">{t('Das ist die Opportunity-ID. Hier gehört eine Kontakt-ID, ein Name oder eine E-Mail hin.')}</p>
        ) : (
          isId(q.trim()) && !found.length && <p className="small muted" role="status">{t('Kein Kontakt mit dieser ID.')}</p>
        )}
        {found
          .filter((c) => !linked.has(c.id))
          .map((c) => (
            <div key={c.id}>
              <button
                type="button"
                className="btn small ghost"
                onClick={async () => (await act(() => api.post(`/api/opportunities/${dealId}/contacts`, { contact_id: c.id }), t('Hinzugefügt'))) && (setQ(''), list.reload())}
              >
                + {label(c)} <span className="muted">{c.email}</span>
              </button>
            </div>
          ))}
      </div>
    </div>
  );
}

const STATUS: Record<string, string> = { open: 'Offen', won: 'Gewonnen', lost: 'Verloren', abandoned: 'Aufgegeben' };

export function ContactDeals({ contactId, externalId, pipelines }: { contactId: string; externalId?: string | null; pipelines: any[] }) {
  const t = useT('deals');
  const opps = useLoad(() => api.get<any[]>(`/api/opportunities?contact_id=${contactId}&status=all`), [contactId]);
  const [linking, setLinking] = useState(false);
  const [q, setQ] = useState('');
  // By name – or by pasting an opportunity ID.
  const found = useSearch(q, async (s) => {
    const byId = isId(s) ? await api.get<{ id: string; name: string }[]>(`/api/opportunities?deal_id=${encodeURIComponent(s)}&status=all`) : [];
    const hits = byId.length ? byId : await api.get<{ id: string; name: string }[]>(`/api/associations/search?type=opportunity&limit=8&q=${encodeURIComponent(s)}`);
    return hits.filter((o) => o?.id);
  });
  const linked = new Set((opps.data ?? []).map((o) => o.id));
  const done = () => (setQ(''), setLinking(false), opps.reload());

  return (
    <div className="card" data-tour="contact-deals">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h2>{t('Opportunities')}</h2>
        <span className="actions">
          <button type="button" className="btn small secondary" aria-expanded={linking} onClick={() => setLinking(!linking)}>
            {t('Vorhandene verknüpfen')}
          </button>
          {pipelines[0] && (
            <button type="button" className="btn small secondary" aria-label={t('Opportunity anlegen')} onClick={() => act(() => api.post('/api/opportunities', { pipeline_id: pipelines[0].id, contact_id: contactId }), t('Angelegt')).then(done)}>
              +
            </button>
          )}
        </span>
      </div>
      <div style={{ marginBottom: 8 }}>
        <Ids label={t('Kontakt-ID')} id={contactId} external={externalId} />
      </div>
      {linking && (
        <div style={{ marginBottom: 10 }}>
          <Input value={q} onChange={setQ} autoFocus placeholder={t('Name oder Opportunity-ID…')} aria-label={t('Name oder Opportunity-ID…')} />
          {q.trim() === contactId || (externalId && q.trim() === externalId) ? (
            <p className="small muted" role="status">{t('Das ist die Kontakt-ID. Hier gehört eine Opportunity-ID oder ein Name hin.')}</p>
          ) : (
            isId(q.trim()) && !found.length && <p className="small muted" role="status">{t('Keine Opportunity mit dieser ID.')}</p>
          )}
          {found
            .filter((o) => !linked.has(o.id))
            .map((o) => (
              <div key={o.id}>
                <button type="button" className="btn small ghost" onClick={async () => (await act(() => api.post(`/api/opportunities/${o.id}/contacts`, { contact_id: contactId }), t('Hinzugefügt'))) && done()}>
                  + {o.name}
                </button>
              </div>
            ))}
        </div>
      )}
      {(opps.data ?? []).map((o) => {
        const p = pipelines.find((x) => x.id === o.pipeline_id);
        const primary = o.contact_id === contactId;
        return (
          <div key={o.id} style={{ marginBottom: 10 }}>
            <Link to={`/app/opportunities?pipeline=${o.pipeline_id}&deal=${o.id}`}>{o.name}</Link>{' '}
            <Badge tone={o.status === 'won' ? 'green' : o.status === 'lost' ? 'red' : 'blue'}>{STATUS[o.status] ? t(STATUS[o.status]) : o.status}</Badge>{' '}
            <Badge tone={primary ? 'purple' : 'gray'}>{primary ? t('Hauptkontakt') : t('Weiterer Kontakt')}</Badge>
            <div className="muted small">
              {p?.name} · {p?.stages.find((s: any) => s.id === o.stage_id)?.name} · {euro(o.value)}
            </div>
            <Ids label={t('Opportunity-ID')} id={o.id} external={o.external_id} />
            {!primary && (
              <div className="muted small">
                {t('Hauptkontakt:')} <Link to={`contacts/${o.contact_id}`}>{[o.first_name, o.last_name].filter(Boolean).join(' ') || o.email || '–'}</Link>
                <button type="button" className="btn small ghost" onClick={async () => (await act(() => api.patch(`/api/opportunities/${o.id}`, { contact_id: contactId }), t('Gespeichert'))) && opps.reload()}>
                  {t('Zum Hauptkontakt machen')}
                </button>
                <button
                  type="button"
                  className="btn small ghost"
                  onClick={async () => confirmAsk(t('„{name}“ vom Kontakt lösen?', { name: o.name })) && (await act(() => api.del(`/api/opportunities/${o.id}/contacts/${contactId}`))) && opps.reload()}
                >
                  {t('Entfernen')}
                </button>
              </div>
            )}
          </div>
        );
      })}
      {opps.data && !opps.data.length && <p className="muted">{t('Keine.')}</p>}
    </div>
  );
}
