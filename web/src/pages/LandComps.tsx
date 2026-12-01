import { useEffect, useRef, useState } from 'react';
import { api, currentLocation, dt } from '../api';
import { serverText, useT } from '../i18n';
import { useSession } from '../session';
import { act, confirmAsk, Empty, Field, Input, Link, Modal, navigate, PageHead, pressable, Spinner, useLoad } from '../ui';

/**
 * Land Comps (docs/land-comps.md): the parcels of the team's private repository, their comp reports and saved notes. The
 * report runs in a sandboxed frame; its "save" and "reload their version" calls come here as messages.
 */

interface Parcel {
  parcelKey: string;
  owner?: string;
  apn?: string;
  county?: string;
  state?: string;
  acres?: string;
  version?: number;
  savedBy?: string;
  savedAt?: string;
}
interface Config {
  configured: boolean;
  local: boolean;
  repo: string;
  code_repo: string;
  branch: string;
  token_hint: string;
}

const COLUMNS: [keyof Parcel, string][] = [['owner', 'Eigentümer'], ['acres', 'Acres'], ['county', 'County'], ['state', 'Bundesstaat'], ['apn', 'APN'], ['version', 'Version'], ['savedBy', 'Zuletzt gespeichert von'], ['savedAt', 'Wann']];

function Connect({ config, onClose, onSaved }: { config: Config; onClose: () => void; onSaved: () => void }) {
  const t = useT('panels');
  const [f, setF] = useState({ repo: config.repo, code_repo: config.code_repo, branch: config.branch || 'main', token: '' });
  const set = (k: keyof typeof f) => (v: string) => setF({ ...f, [k]: v });
  return (
    <Modal
      title={t('Land Comps verbinden')}
      onClose={onClose}
      footer={
        <>
          {config.token_hint && (
            <button className="btn danger" onClick={async () => confirmAsk(t('Verbindung trennen? Die Daten im Repository bleiben.')) && (await act(() => api.del('/api/land-comps/config'))) && onSaved()}>
              {t('Trennen')}
            </button>
          )}
          <button className="btn" disabled={!f.repo || !f.code_repo || (!f.token && !config.token_hint)} onClick={async () => (await act(() => api.put('/api/land-comps/config', f), t('Gespeichert'))) && onSaved()}>
            {t('Speichern')}
          </button>
        </>
      }
    >
      <p className="muted small">{t('Die Grundstücke bleiben in deinem privaten GitHub-Repository. Nur dieses Unterkonto sieht sie. Der Token wird verschlüsselt gespeichert.')}</p>
      <Field label={t('Daten-Repository (Besitzer/Name)')}>
        <Input value={f.repo} onChange={set('repo')} placeholder="owner/land-comp" />
      </Field>
      <Field label={t('Vorlagen-Repository (Besitzer/Name)')} hint={t('Enthält lib/report_template.js')}>
        <Input value={f.code_repo} onChange={set('code_repo')} placeholder="owner/land-comp-code" />
      </Field>
      <Field label={t('Branch')}>
        <Input value={f.branch} onChange={set('branch')} />
      </Field>
      <Field label={t('GitHub-Token')} hint={config.token_hint ? t('Gespeichert ({hint}) – leer lassen, um ihn zu behalten.', { hint: config.token_hint }) : t('Fine-grained Token für beide Repositorys, Berechtigung „Contents: read and write“.')}>
        <input type="password" autoComplete="off" value={f.token} onChange={(e) => set('token')(e.target.value)} />
      </Field>
    </Modal>
  );
}

function ParcelList({ config, onConnect }: { config: Config; onConnect: () => void }) {
  const t = useT('panels');
  const admin = useSession().user?.role === 'admin';
  const list = useLoad(() => api.get<{ parcels: Parcel[] }>('/api/land-comps'), []);
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<{ key: keyof Parcel; down: boolean }>({ key: 'savedAt', down: true });
  const needle = q.trim().toLowerCase();
  const shown = (list.data?.parcels ?? [])
    .filter((p) => !needle || COLUMNS.some(([k]) => String(p[k] ?? '').toLowerCase().includes(needle)))
    .sort((a, b) => String(a[sort.key] ?? '').localeCompare(String(b[sort.key] ?? ''), undefined, { numeric: true }) * (sort.down ? -1 : 1));
  return (
    <>
      <PageHead title="Land Comps" sub={list.data ? t('{n} Grundstücke', { n: list.data.parcels.length }) : undefined}>
        {admin && !config.local && (
          <button className="btn secondary" onClick={onConnect}>
            {t('Verbindung')}
          </button>
        )}
      </PageHead>
      <div style={{ maxWidth: 360, marginBottom: 10 }}>
        <Input value={q} onChange={setQ} placeholder={t('Suchen: Eigentümer, APN, County …')} aria-label={t('Grundstücke durchsuchen')} />
      </div>
      {list.error ? (
        <p role="alert" style={{ color: 'var(--red)' }}>
          {list.error}
        </p>
      ) : !list.data ? (
        <Spinner />
      ) : !shown.length ? (
        <Empty>{t('Keine Grundstücke.')}</Empty>
      ) : (
        <div className="table-wrap">
          <table className="t">
            <thead>
              <tr>
                {COLUMNS.map(([key, label]) => (
                  <th key={key} aria-sort={sort.key === key ? (sort.down ? 'descending' : 'ascending') : undefined}>
                    <button type="button" className="btn small ghost" onClick={() => setSort({ key, down: sort.key === key ? !sort.down : false })}>
                      {t(label)} {sort.key === key ? (sort.down ? '↓' : '↑') : ''}
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {shown.map((p) => (
                <tr key={p.parcelKey} className="click" {...pressable(() => navigate(`land-comps/${encodeURIComponent(p.parcelKey)}`))}>
                  {COLUMNS.map(([key]) => (
                    <td key={key}>{key === 'savedAt' ? (p.savedAt ? dt(p.savedAt) : '–') : String(p[key] ?? '–')}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

function ParcelReport({ id }: { id: string }) {
  const t = useT('panels');
  const path = `/api/land-comps/${encodeURIComponent(id)}`;
  const info = useLoad(() => api.get<{ parcel: Parcel; opportunities: { id: string; name: string; pipeline_id: string }[] }>(path), [id]);
  const frame = useRef<HTMLIFrameElement>(null);
  // The report asks to save or to reload a colleague's version; only messages from our own frame, only for this parcel.
  useEffect(() => {
    const onMessage = async (e: MessageEvent) => {
      const source = frame.current?.contentWindow;
      const m = e.data;
      if (!source || e.source !== source || m?.type !== 'landcomps:ask') return;
      let status = 200;
      let body: unknown;
      try {
        body = m.action === 'save' ? await api.post(`${path}/work`, m.body) : await api.get(`${path}/work`);
      } catch (err) {
        status = 400;
        body = { ok: false, error: serverText((err as Error).message) };
      }
      source.postMessage({ type: 'landcomps:reply', id: m.id, status, body }, '*');
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [path]);
  const p = info.data?.parcel;
  return (
    <>
      <PageHead title={p?.owner || id} sub={p ? [p.apn && `APN ${p.apn}`, p.county, p.state, p.acres && t('{n} Acres', { n: p.acres })].filter(Boolean).join(' · ') : undefined}>
        <button className="btn secondary" onClick={() => navigate('land-comps')}>
          {t('← Alle Grundstücke')}
        </button>
      </PageHead>
      {info.error && (
        <p role="alert" style={{ color: 'var(--red)' }}>
          {info.error}
        </p>
      )}
      {!!info.data?.opportunities.length && (
        <p className="small">
          {t('Opportunities mit dieser APN:')}{' '}
          {info.data.opportunities.map((o) => (
            <span key={o.id} style={{ marginRight: 10 }}>
              <Link to={`/app/opportunities?pipeline=${o.pipeline_id}&deal=${o.id}`}>{o.name}</Link>
            </span>
          ))}
        </p>
      )}
      <iframe
        ref={frame}
        title={t('Vergleichsbericht')}
        src={`${path}/report?locationId=${encodeURIComponent(currentLocation())}`}
        sandbox="allow-scripts allow-modals allow-popups allow-popups-to-escape-sandbox allow-downloads"
        style={{ width: '100%', height: 'calc(100dvh - 190px)', border: '1px solid var(--line)', borderRadius: 10, background: '#fff' }}
      />
    </>
  );
}

export function LandComps({ id }: { id?: string }) {
  const t = useT('panels');
  const config = useLoad(() => api.get<Config>('/api/land-comps/config'), []);
  const [connect, setConnect] = useState(false);
  const [version, setVersion] = useState(0);
  const admin = useSession().user?.role === 'admin';
  if (config.error) return <p role="alert">{config.error}</p>;
  if (!config.data) return <Spinner />;
  const saved = () => (setConnect(false), setVersion(version + 1), config.reload());
  return (
    <>
      {!config.data.configured ? (
        <>
          <PageHead title="Land Comps" />
          <Empty
            action={
              admin ? (
                <button className="btn" onClick={() => setConnect(true)}>
                  {t('Land Comps verbinden')}
                </button>
              ) : undefined
            }
          >
            {admin ? t('Noch nicht verbunden. Du brauchst die beiden Repositorys und einen GitHub-Token.') : t('Noch nicht verbunden. Ein Admin kann das einrichten.')}
          </Empty>
        </>
      ) : id ? (
        <ParcelReport id={decodeURIComponent(id)} />
      ) : (
        <ParcelList key={version} config={config.data} onConnect={() => setConnect(true)} />
      )}
      {connect && <Connect config={config.data} onClose={() => setConnect(false)} onSaved={saved} />}
    </>
  );
}
