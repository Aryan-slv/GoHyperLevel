import { useEffect, useState } from 'react';
import { api, ago, d as dateOnly } from '../api';
import { getLocale, useT } from '../i18n';
import { Icon } from '../icons';
import { ScreenshotPicker } from '../pages/Feedback';
import { Badge, Check, Empty, Field, Link, Modal, PageHead, Select, Spinner, Textarea, act, confirmAsk, navigate, useLoad, useRoute } from '../ui';
import { PluginFrame } from './PluginFrame';
import { NAMES, PluginIcon, refreshPlugins } from './shared';
import { ConsentModal, RISK, ScopeList, type ScopeInfo } from './scopes';
import { ProMark } from './badges';
import { BoardShelf } from '../boards/Shelf';

/** The Marktplatz: discover plugins (categories, search), look at them live with sample data, install per sub-account with a consent screen. */

interface Card {
  id: string;
  name: string;
  icon: string;
  description: string;
  category: string;
  category_label: string;
  version: string;
  scopes: ScopeInfo[];
  risk: 'low' | 'medium' | 'high';
  has_ui: boolean;
  has_actions: boolean;
  has_jobs: boolean;
  installs: number;
  rating: number | null;
  reviews: number;
  votes: number;
  screenshots: string[];
  installed: boolean;
  installed_scope: 'private' | 'location' | null;
  enabled: boolean;
  update_available: boolean;
  killed: boolean;
  in_core: boolean;
  core_version: string;
  published_at: string | null;
  owner?: { user: string; location: string };
}
interface Entries {
  page: { title: string } | null;
  panels: { id: string; on: string; title: string }[];
  widgets: { id: string; title: string }[];
  actions: { id: string; label: string }[];
  jobs: { id: string; label: string }[];
}
interface Detail extends Card {
  entries: Entries;
  changelog: { version: string; changelog: string; at: string }[];
  update: { from: string; to: string; changelog: { version: string; changelog: string; at: string }[]; new_scopes: { key: string; label: string; risk: string }[] } | null;
  my_review: { rating: number; body: string } | null;
  can_review: boolean;
}
interface Catalogue {
  plugins: Card[];
  categories: { key: string; label: string; count: number }[];
  can_install: boolean;
}
interface Review {
  id: string;
  rating: number;
  body: string;
  mine: boolean;
  author: string;
  updated_at: string;
}

export function Stars({ value, count }: { value: number | null; count?: number }) {
  const t = useT('panels');
  if (value === null) return <span className="muted small">{t('noch keine Bewertung')}</span>;
  const fmt = value.toLocaleString(getLocale() === 'en' ? 'en-US' : 'de-DE');
  return (
    <span className="wk-stars" aria-label={t('{value} von 5 Sternen', { value })}>
      <span aria-hidden>{'★'.repeat(Math.round(value))}{'☆'.repeat(5 - Math.round(value))}</span> <span className="muted small">{fmt}{count !== undefined ? ` (${count})` : ''}</span>
    </span>
  );
}

export function MarktplatzPage() {
  const route = useRoute();
  return route[1] ? <MarktDetail id={route[1]} /> : <MarktList />;
}

function MarktList() {
  const t = useT('panels');
  const [q, setQ] = useState('');
  const [cat, setCat] = useState('');
  const [sort, setSort] = useState('popular');
  const [query, setQuery] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setQuery(q), 250);
    return () => clearTimeout(timer);
  }, [q]);
  const l = useLoad(() => api.get<Catalogue>(`/api/marktplatz?${new URLSearchParams({ q: query, category: cat, sort })}`), [query, cat, sort]);
  const d = l.data;
  return (
    <>
      <PageHead title={t(NAMES.marktplatz)} sub={t('Plugins aus der Agentur und der Community – prüfe sie live mit Beispieldaten und installiere sie für deinen Sub-Account.')}>
        <Link to="werkstatt" className="btn secondary">
          <Icon name="hammer" size={14} /> {t(NAMES.werkstatt)}
        </Link>
      </PageHead>
      <div className="mk-bar" data-tour="mk-search">
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('Plugins suchen …')} aria-label={t('Plugins suchen')} />
        <Select
          value={sort}
          onChange={setSort}
          options={[
            ['popular', t('Beliebteste')],
            ['rating', t('Beste Bewertung')],
            ['new', t('Neueste')],
          ]}
        />
      </div>
      <div className="chips" data-tour="mk-categories" style={{ marginBottom: 14 }}>
        <button className={`chip${cat === '' ? ' on' : ''}`} onClick={() => setCat('')}>
          {t('Alle')}
        </button>
        {(d?.categories ?? []).map((c) => (
          <button key={c.key} className={`chip${cat === c.key ? ' on' : ''}`} onClick={() => setCat(c.key)} disabled={!c.count && cat !== c.key}>
            {c.label} <b>{c.count}</b>
          </button>
        ))}
      </div>
      <BoardShelf />
      {l.loading && !d ? (
        <Spinner />
      ) : !d?.plugins.length ? (
        <Empty tour="mk-empty">
          {query || cat
            ? t('Nichts gefunden.')
            : t('Im {marktplatz} ist noch nichts veröffentlicht. Admins veröffentlichen Plugins aus der {werkstatt}, sobald sie geprüft sind.', {
                marktplatz: t(NAMES.marktplatz),
                werkstatt: t(NAMES.werkstatt),
              })}
        </Empty>
      ) : (
        <div className="mk-grid" data-tour="mk-grid">
          {d.plugins.map((p) => (
            <MarktCard key={p.id} p={p} />
          ))}
        </div>
      )}
    </>
  );
}

function MarktCard({ p }: { p: Card }) {
  const t = useT('panels');
  return (
    <Link to={`marktplatz/${p.id}`} className="card mk-card" tour="mk-card">
      {p.screenshots[0] && <img className="mk-shot" src={p.screenshots[0]} alt="" loading="lazy" />}
      <div className="row" style={{ flexWrap: 'nowrap', gap: 10 }}>
        <span className="wk-ico">
          <PluginIcon name={p.icon} size={20} />
        </span>
        <div className="grow">
          <strong>{p.name}</strong>
          <div className="muted small">{p.category_label}</div>
        </div>
      </div>
      <p className="mk-desc">{p.description}</p>
      <div className="mk-meta">
        <Stars value={p.rating} count={p.reviews} />
        <span className="muted small">{p.installs === 1 ? t('1 Installation') : t('{n} Installationen', { n: p.installs })}</span>
      </div>
      <div className="wk-badges">
        {p.installed && <Badge tone="green">{t('installiert')}</Badge>}
        {p.update_available && <Badge tone="yellow">{t('Update')}</Badge>}
        {p.in_core && <Badge tone="purple">{t(NAMES.inCore)}</Badge>}
        {p.killed && <Badge tone="red">{t('abgeschaltet')}</Badge>}
        <Badge tone={RISK[p.risk]?.tone ?? 'gray'}>{t('Risiko {level}', { level: t(RISK[p.risk]?.label ?? p.risk) })}</Badge>
      </div>
    </Link>
  );
}

// --- detail -----------------------------------------------------------------------------------------------------------------

function MarktDetail({ id }: { id: string }) {
  const t = useT('panels');
  const r = useLoad(() => api.get<Detail>(`/api/marktplatz/${id}`), [id]);
  const reviews = useLoad(() => api.get<Review[]>(`/api/marktplatz/${id}/reviews`).catch(() => [] as Review[]), [id]);
  const mgmt = useLoad(() => api.get<{ can_manage: boolean }>(`/api/plugins/${id}`).catch(() => null), [id]);
  const me = useLoad(() => api.get<{ admin: boolean }>('/api/werkstatt/me'), []);
  const cat = useLoad(() => api.get<Catalogue>('/api/marktplatz'), []);
  const [modal, setModal] = useState<'install' | 'update' | 'shot' | null>(null);
  const [tab, setTab] = useState('');
  const p = r.data;
  if (r.loading && !p) return <Spinner />;
  if (!p) return <Empty action={<Link to="marktplatz">{t('Zum {name}', { name: t(NAMES.marktplatz) })}</Link>}>{r.error || t('Plugin nicht gefunden.')}</Empty>;
  const admin = !!me.data?.admin;
  const manage = !!mgmt.data?.can_manage || admin;
  const entries = [
    ...(p.entries.page ? [{ key: 'page', label: p.entries.page.title }] : []),
    ...p.entries.widgets.map((w) => ({ key: `widget:${w.id}`, label: `Widget: ${w.title}` })),
    ...p.entries.panels.map((x) => ({ key: `panel:${x.id}`, label: `Panel: ${x.title}` })),
  ];
  const entry = entries.find((e) => e.key === tab)?.key ?? entries[0]?.key;
  const reload = () => {
    void r.reload();
    void reviews.reload();
    void refreshPlugins();
  };
  return (
    <div className="mk-detail">
      <p>
        <Link to="marktplatz">← {t(NAMES.marktplatz)}</Link>
      </p>
      <div className="mk-head">
        <span className="wk-ico big">
          <PluginIcon name={p.icon} size={30} />
        </span>
        <div className="grow">
          <h1 style={{ margin: 0 }}>{p.name}</h1>
          <div className="muted">
            {p.category_label} · {t('Version {v}', { v: p.version })}
            {p.published_at ? ` · ${t('veröffentlicht {date}', { date: dateOnly(p.published_at) })}` : ''}
          </div>
          <div className="mk-meta">
            <Stars value={p.rating} count={p.reviews} />
            <span className="muted small">{p.installs === 1 ? t('1 Installation') : t('{n} Installationen', { n: p.installs })}</span>
            {p.votes > 0 && <span className="muted small">{t('{n} Stimmen aus der Wunschliste', { n: p.votes })}</span>}
          </div>
        </div>
        <div className="actions" data-tour="mk-install">
          {p.in_core ? (
            <Badge tone="purple">{t('{label} (ab {v})', { label: t(NAMES.inCore), v: p.core_version })}</Badge>
          ) : p.installed ? (
            <>
              <Badge tone="green">{p.installed_scope === 'private' ? t('nur für dich installiert') : t('im Sub-Account installiert')}</Badge>
              {p.update_available && (
                <button className="btn" onClick={() => setModal('update')}>
                  {t('Update auf {v}', { v: p.update?.to ?? '' })}
                </button>
              )}
              <Link to={`werkstatt/plugins/${p.id}`} className="btn secondary">
                {t('Verwalten')}
              </Link>
            </>
          ) : (
            !p.killed && (
              <button className="btn" onClick={() => setModal('install')}>
                <Icon name="download" size={14} /> {t('Installieren')}
              </button>
            )
          )}
        </div>
      </div>
      {p.killed && <div className="card notice-card">{t('Dieses Plugin wurde wegen vieler Fehler abgeschaltet und lässt sich nicht installieren.')}</div>}
      <p style={{ whiteSpace: 'pre-wrap' }}>{p.description}</p>

      {(p.screenshots.length > 0 || manage) && (
        <div className="mk-shots" data-tour="mk-shots">
          {p.screenshots.map((s) => (
            <figure key={s}>
              <img src={s} alt={t('Bildschirmfoto von {name}', { name: p.name })} loading="lazy" />
              {manage && (
                <button className="icon-btn" aria-label={t('Bild entfernen')} onClick={() => confirmAsk(t('Bild entfernen?')) && act(() => api.del(s)).then((x) => x && reload())}>
                  ✕
                </button>
              )}
            </figure>
          ))}
          {manage && (
            <div className="mk-shot-add">
              <button className="btn secondary small" onClick={() => setModal('shot')}>
                <Icon name="imageUp" size={13} /> {t('Bild hinzufügen')}
              </button>
              {admin && (
                <button className="btn secondary small" onClick={() => act(() => api.post(`/api/marktplatz/${p.id}/screenshots/auto`), t('Bild aufgenommen')).then((x) => x && reload())}>
                  {t('Automatisch aufnehmen')}
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {entry && (
        <div className="card" data-tour="mk-preview">
          <div className="row" style={{ alignItems: 'center' }}>
            <h3 style={{ margin: 0 }} className="grow">
              {t('Live-Vorschau mit Beispieldaten')}
            </h3>
            {entries.length > 1 && <Select value={entry} onChange={setTab} options={entries.map((e) => [e.key, e.label] as [string, string])} />}
          </div>
          <p className="muted small">{t('Das Plugin läuft hier in seiner Sandbox, hat aber keinen Zugriff auf deine Daten – alles unten sind erfundene Beispiele.')}</p>
          <PluginFrame key={`${p.id}:${entry}`} pluginId={p.id} entry={entry} demo height={entry === 'page' ? 340 : undefined} title={p.name} />
        </div>
      )}

      <div className="grid2">
        <div className="card">
          <h3>{t('Berechtigungen')}</h3>
          <ScopeList scopes={p.scopes} />
        </div>
        <div className="card">
          <h3>{t('Was ist drin')}</h3>
          <ul className="wk-entries">
            {p.entries.page && <li>{t('Seite im Menü: {title}', { title: p.entries.page.title })}</li>}
            {p.entries.panels.map((x) => (
              <li key={x.id}>
                {x.on === 'contact' ? t('Panel auf der Kontakt-Seite: {title}', { title: x.title }) : t('Panel auf der Deal-Seite: {title}', { title: x.title })}
              </li>
            ))}
            {p.entries.widgets.map((x) => (
              <li key={x.id}>{t('Dashboard-Widget: {title}', { title: x.title })}</li>
            ))}
            {p.entries.actions.map((x) => (
              <li key={x.id}>{t('Automations-Schritt: {label}', { label: x.label })}</li>
            ))}
            {p.entries.jobs.map((x) => (
              <li key={x.id}>{t('Geplanter Job: {label}', { label: x.label })}</li>
            ))}
          </ul>
          {p.changelog.length > 0 && (
            <>
              <h4>{t('Änderungen')}</h4>
              <ul className="wk-entries" data-tour="mk-changelog">
                {p.changelog.map((c) => (
                  <li key={c.version}>
                    <strong>{c.version}</strong> {c.changelog || '–'} <span className="muted small">{dateOnly(c.at)}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      </div>

      <ReviewsCard p={p} reviews={reviews.data ?? []} admin={admin} onChange={reload} />
      {admin && <AdminCard p={p} onChange={reload} />}

      {modal === 'install' && <InstallModal p={p} canLocation={!!cat.data?.can_install} onClose={() => setModal(null)} onDone={() => (setModal(null), reload())} />}
      {modal === 'update' && p.update && <UpdateModal p={p} onClose={() => setModal(null)} onDone={() => (setModal(null), reload())} />}
      {modal === 'shot' && <ShotModal id={p.id} onClose={() => setModal(null)} onDone={() => (setModal(null), reload())} />}
    </div>
  );
}

function InstallModal({ p, canLocation, onClose, onDone }: { p: Detail; canLocation: boolean; onClose: () => void; onDone: () => void }) {
  const t = useT('panels');
  const [scope, setScope] = useState(canLocation ? 'location' : 'private');
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    const r = await act(() => api.post(`/api/marktplatz/${p.id}/install`, { scope, consent: p.scopes.map((s) => s.key) }), t('„{name}“ ist installiert', { name: p.name }));
    setBusy(false);
    if (r) onDone();
  };
  return (
    <ConsentModal title={t('„{name}“ installieren', { name: p.name })} scopes={p.scopes} confirm={t('Installieren')} busy={busy} onConfirm={go} onClose={onClose}>
      <Field label={t('Installieren für')} tour="mk-install-scope">
        <Select
          value={scope}
          onChange={setScope}
          options={[
            ...(canLocation ? ([['location', t('den ganzen Sub-Account')] as [string, string]] as [string, string][]) : []),
            ['private', t('nur mich')],
          ]}
        />
      </Field>
      {!canLocation && <p className="muted small">{t('Für den ganzen Sub-Account brauchst du das Recht „Einstellungen“.')}</p>}
    </ConsentModal>
  );
}

function UpdateModal({ p, onClose, onDone }: { p: Detail; onClose: () => void; onDone: () => void }) {
  const t = useT('panels');
  const u = p.update!;
  const added = u.new_scopes.length > 0;
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    const r = await act(() => api.post(`/api/marktplatz/${p.id}/update`, { consent: p.scopes.map((s) => s.key) }), t('Auf Version {v} aktualisiert', { v: u.to }));
    setBusy(false);
    if (r) onDone();
  };
  const changes = (
    <>
      <h4>
        {t('Neu in {to} (bisher {from})', { to: u.to, from: u.from })}
      </h4>
      <ul className="wk-entries">
        {u.changelog.map((c) => (
          <li key={c.version}>
            <strong>{c.version}</strong> {c.changelog || '–'}
          </li>
        ))}
      </ul>
    </>
  );
  if (added)
    return (
      <ConsentModal title={t('Update auf {v}', { v: u.to })} intro={t('Die neue Version fragt zusätzliche Berechtigungen an:')} scopes={p.scopes.filter((s) => u.new_scopes.some((n) => n.key === s.key))} confirm={t('Aktualisieren')} busy={busy} onConfirm={go} onClose={onClose}>
        {changes}
      </ConsentModal>
    );
  return (
    <Modal
      title={t('Update auf {v}', { v: u.to })}
      onClose={onClose}
      footer={
        <>
          <button className="btn secondary" onClick={onClose}>
            {t('Abbrechen')}
          </button>
          <button className="btn" disabled={busy} onClick={go}>
            {t('Aktualisieren')}
          </button>
        </>
      }
    >
      <p className="muted">{t('Keine neuen Berechtigungen – es gilt, was du schon bestätigt hast.')}</p>
      {changes}
    </Modal>
  );
}

function ShotModal({ id, onClose, onDone }: { id: string; onClose: () => void; onDone: () => void }) {
  const t = useT('panels');
  const [img, setImg] = useState('');
  return (
    <Modal
      title={t('Bild hinzufügen')}
      onClose={onClose}
      footer={
        <>
          <button className="btn secondary" onClick={onClose}>
            {t('Abbrechen')}
          </button>
          <button className="btn" disabled={!img} onClick={async () => (await act(() => api.post(`/api/marktplatz/${id}/screenshots`, { image: img }), t('Bild gespeichert'))) && onDone()}>
            {t('Speichern')}
          </button>
        </>
      }
    >
      <p className="muted small">{t('Ein Bildschirmfoto des Plugins in Aktion – höchstens vier eigene Bilder. Keine echten Kundendaten zeigen.')}</p>
      <ScreenshotPicker value={img} onChange={setImg} />
    </Modal>
  );
}

/** „Testen und bewerten“ on the plugin's own page: the rating (and the note) is what the admin sees before publishing. */
export function RatingCard({ pluginId }: { pluginId: string }) {
  const t = useT('panels');
  const l = useLoad(() => api.get<Review[]>(`/api/marktplatz/${pluginId}/reviews`).catch(() => [] as Review[]), [pluginId]);
  const mine = (l.data ?? []).find((r) => r.mine);
  const [rating, setRating] = useState(0);
  const [text, setText] = useState('');
  useEffect(() => {
    setRating(mine?.rating ?? 0);
    setText(mine?.body ?? '');
  }, [mine?.id, mine?.rating, mine?.body]);
  return (
    <div className="card" data-tour="wk-rating">
      <h3>{t('Testen und bewerten')}</h3>
      <p className="muted small">{t('Probiere das Plugin aus und sag, wie nützlich es ist. Die Bewertung hilft dir bei der Entscheidung, ob es für mehr Menschen freigegeben wird.')}</p>
      <div className="mk-review-form">
        <PickStars value={rating} onChange={setRating} />
        <Textarea value={text} onChange={setText} rows={2} placeholder={t('Was funktioniert, was fehlt? (optional)')} />
        <div className="actions">
          <button className="btn small" disabled={!rating} onClick={async () => (await act(() => api.put(`/api/marktplatz/${pluginId}/reviews`, { rating, body: text }), t('Bewertung gespeichert'))) && void l.reload()}>
            {mine ? t('Bewertung ändern') : t('Bewerten')}
          </button>
        </div>
      </div>
      {(l.data ?? []).length > 0 && (
        <p className="muted small">
          {(l.data ?? []).length === 1 ? t('1 Bewertung') : t('{n} Bewertungen', { n: (l.data ?? []).length })}, {t('Durchschnitt')} <Stars value={Math.round(((l.data ?? []).reduce((a, r) => a + r.rating, 0) / (l.data ?? []).length) * 10) / 10} />
        </p>
      )}
    </div>
  );
}

function PickStars({ value, onChange }: { value: number; onChange: (n: number) => void }) {
  const t = useT('panels');
  return (
    <span className="wk-stars pick" role="radiogroup" aria-label={t('Bewertung')}>
      {[1, 2, 3, 4, 5].map((n) => (
        <button key={n} type="button" role="radio" aria-checked={value === n} className={n <= value ? 'on' : ''} onClick={() => onChange(n)} aria-label={n === 1 ? t('1 Stern') : t('{n} Sterne', { n })}>
          ★
        </button>
      ))}
    </span>
  );
}

function ReviewsCard({ p, reviews, admin, onChange }: { p: Detail; reviews: Review[]; admin: boolean; onChange: () => void }) {
  const t = useT('panels');
  const [rating, setRating] = useState(p.my_review?.rating ?? 0);
  const [text, setText] = useState(p.my_review?.body ?? '');
  return (
    <div className="card" data-tour="mk-reviews">
      <h3>{t('Bewertungen')}</h3>
      {p.can_review ? (
        <div className="mk-review-form">
          <PickStars value={rating} onChange={setRating} />
          <Textarea value={text} onChange={setText} rows={2} placeholder={t('Wie nützlich ist das Plugin für dich? (optional)')} />
          <div className="actions">
            <button className="btn small" disabled={!rating} onClick={async () => (await act(() => api.put(`/api/marktplatz/${p.id}/reviews`, { rating, body: text }), t('Bewertung gespeichert'))) && onChange()}>
              {p.my_review ? t('Bewertung ändern') : t('Bewerten')}
            </button>
            {p.my_review && (
              <button className="btn ghost small" onClick={async () => (await act(() => api.del(`/api/marktplatz/${p.id}/reviews`), t('Bewertung gelöscht'))) && (setRating(0), setText(''), onChange())}>
                {t('Löschen')}
              </button>
            )}
          </div>
        </div>
      ) : (
        <p className="muted small">{t('Bewerten kann, wer das Plugin installiert hat.')}</p>
      )}
      {reviews.length === 0 ? (
        <p className="muted">{t('Noch keine Bewertungen.')}</p>
      ) : (
        <ul className="mk-reviews">
          {reviews.map((x) => (
            <li key={x.id}>
              <Stars value={x.rating} /> <span className="muted small">{x.author || t('Jemand')} · {ago(x.updated_at)}</span>
              {admin && !x.mine && (
                <button className="btn ghost small" onClick={() => confirmAsk(t('Bewertung löschen?')) && act(() => api.del(`/api/marktplatz/${p.id}/reviews?review=${x.id}`)).then((r) => r && onChange())}>
                  {t('Löschen')}
                </button>
              )}
              {x.body && <p>{x.body}</p>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// --- curation (admins) ------------------------------------------------------------------------------------------------------------

export interface ReviewRow {
  id: string;
  version: string;
  verdict: 'pass' | 'warn' | 'fail';
  summary: string;
  checks: { id: string; label: string; ok: boolean; note: string; source: 'ai' | 'auto' }[];
  model: string;
  kind?: 'review' | 'second_opinion';
  effort?: { label: string; note: string } | null;
  cost_usd: number;
  by: string;
  created_at: string;
}
const VERDICT = { pass: { label: 'Bestanden', tone: 'green' as const }, warn: { label: 'Mit Hinweisen', tone: 'yellow' as const }, fail: { label: 'Durchgefallen', tone: 'red' as const } };

export function ReviewView({ r, compact }: { r: ReviewRow; compact?: boolean }) {
  const t = useT('panels');
  const list = (cs: ReviewRow['checks']) => (
    <ul className="mk-checks">
      {cs.map((c) => (
        <li key={c.id} className={c.ok ? 'ok' : 'bad'}>
          <span aria-hidden>{c.ok ? '✓' : '✗'}</span>
          <span>
            <strong>{c.label}</strong>
            <br />
            <span className="muted small">{c.note}{c.source === 'auto' ? ` (${t('automatisch geprüft')})` : ''}</span>
          </span>
        </li>
      ))}
    </ul>
  );
  if (compact)
    return (
      <div className="mk-secreview" data-tour="mk-checklist">
        <p>
          <Badge tone={VERDICT[r.verdict].tone}>{t(VERDICT[r.verdict].label)}</Badge>{' '}
          <span className="muted small">{r.model}{r.effort?.label ? ` · ${t('Denkstufe {label}', { label: r.effort.label })}` : ''}</span>
        </p>
        <p className="small">{r.summary}</p>
        {r.checks.some((c) => !c.ok) && list(r.checks.filter((c) => !c.ok))}
        <details>
          <summary className="small">{t('Alle {n} Punkte der Checkliste', { n: r.checks.length })}</summary>
          {list(r.checks)}
        </details>
      </div>
    );
  return (
    <div className="mk-secreview" data-tour="mk-checklist">
      <p>
        <Badge tone={VERDICT[r.verdict].tone}>{t(VERDICT[r.verdict].label)}</Badge>{' '}
        <span className="muted small">{t('Version {v}', { v: r.version })} · {ago(r.created_at)}{r.model ? ` · ${r.model}` : ''}{r.effort?.label ? ` · ${t('Denkstufe {label}', { label: r.effort.label })}` : ''}</span>
      </p>
      <p>{r.summary}</p>
      <ul className="mk-checks">
        {r.checks.map((c) => (
          <li key={c.id} className={c.ok ? 'ok' : 'bad'}>
            <span aria-hidden>{c.ok ? '✓' : '✗'}</span>
            <span>
              <strong>{c.label}</strong>
              <br />
              <span className="muted small">{c.note}{c.source === 'auto' ? ` (${t('automatisch geprüft')})` : ''}</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function AdminCard({ p, onChange }: { p: Detail; onChange: () => void }) {
  const t = useT('panels');
  const l = useLoad(() => api.get<ReviewRow[]>(`/api/marktplatz/${p.id}/security-reviews`), [p.id]);
  return (
    <div className="card">
      <h3>{t('Für Admins')}</h3>
      {p.owner && (
        <p className="muted small">
          {t('Gebaut von {user} ({location}).', { user: p.owner.user, location: p.owner.location })}
        </p>
      )}
      {l.data?.[0] ? <ReviewView r={l.data[0]} /> : <p className="muted">{t('Keine Sicherheitsprüfung gespeichert.')}</p>}
      <div className="actions">
        <button className="btn danger small" onClick={() => confirmAsk(t('„{name}“ aus dem {marktplatz} nehmen? Bestehende Installationen laufen weiter.', { name: p.name, marktplatz: t(NAMES.marktplatz) })) && act(() => api.post(`/api/marktplatz/${p.id}/unpublish`), t('Aus dem Marktplatz genommen')).then((x) => x && (onChange(), navigate('marktplatz')))}>
          {t('Aus dem {marktplatz} nehmen', { marktplatz: t(NAMES.marktplatz) })}
        </button>
      </div>
    </div>
  );
}

interface PublishCheck {
  version: { id: string; version: string } | null;
  review: ReviewRow | null;
  second_opinion: ReviewRow | null;
  comparison: { agree: boolean; differing: string[] } | null;
  second_state: { pro: boolean; available: boolean; reason: string; required: boolean; model: string; done: boolean } | null;
  license: { pro: boolean };
}

/**
 * Publishing: an AI security review with a checklist first, then (Pro) the second opinion of another top model, then
 * the admin's own approval. A failed review blocks, one with hints needs an explicit "ich habe sie gelesen". Both verdicts
 * show side by side, with what differs.
 */
export function PublishModal({ plugin, onClose, onDone }: { plugin: { id: string; name: string; version: string }; onClose: () => void; onDone: () => void }) {
  const t = useT('panels');
  const [review, setReview] = useState<ReviewRow>();
  const [check, setCheck] = useState<PublishCheck>();
  const [busy, setBusy] = useState(false);
  const [approve, setApprove] = useState(false);
  const [warned, setWarned] = useState(false);
  const load = async () => setCheck(await api.get<PublishCheck>(`/api/marktplatz/${plugin.id}/publish-check`).catch(() => undefined));
  useEffect(() => void load(), [plugin.id]);
  const run = async () => {
    setBusy(true);
    const r = await act(() => api.post<ReviewRow>(`/api/marktplatz/${plugin.id}/security-review`, {}));
    setBusy(false);
    if (r) {
      setReview(r);
      setApprove(false);
      setWarned(false);
      void load();
    }
  };
  const second = async () => {
    setBusy(true);
    const r = await act(() => api.post<PublishCheck>(`/api/marktplatz/${plugin.id}/second-opinion`, {}));
    setBusy(false);
    if (r) {
      setCheck(r);
      setWarned(false);
    }
  };
  const so = check?.second_opinion ?? null;
  const st = check?.second_state ?? null;
  const worst = review?.verdict === 'fail' || so?.verdict === 'fail' ? 'fail' : review?.verdict === 'warn' || so?.verdict === 'warn' ? 'warn' : 'pass';
  const missingSecond = !!st && st.required && st.available && !so;
  const publish = async () => {
    if (!review) return;
    setBusy(true);
    const r = await act(() => api.post(`/api/marktplatz/${plugin.id}/publish`, { review_id: review.id, approve: true, accept_warnings: worst === 'warn' ? warned : undefined }), t('„{name}“ ist im {marktplatz}', { name: plugin.name, marktplatz: t(NAMES.marktplatz) }));
    setBusy(false);
    if (r) onDone();
  };
  return (
    <Modal
      title={t('„{name}“ im {marktplatz} veröffentlichen', { name: plugin.name, marktplatz: t(NAMES.marktplatz) })}
      wide
      onClose={onClose}
      footer={
        <>
          <button className="btn secondary" onClick={onClose}>
            {t('Abbrechen')}
          </button>
          {review && (
            <button className="btn secondary" disabled={busy} onClick={run}>
              {t('Prüfung wiederholen')}
            </button>
          )}
          {review ? (
            <button className="btn" data-tour="mk-publish-ok" disabled={busy || worst === 'fail' || !approve || (worst === 'warn' && !warned) || missingSecond} onClick={publish}>
              <Icon name="store" size={14} /> {t('Veröffentlichen')}
            </button>
          ) : (
            <button className="btn" disabled={busy} onClick={run}>
              <Icon name="shieldOk" size={14} /> {busy ? t('Die KI prüft …') : t('Sicherheitsprüfung starten')}
            </button>
          )}
        </>
      }
    >
      {!review ? (
        <>
          <p>
            {t('Bevor ein Plugin für alle sichtbar wird, prüft eine KI es anhand einer Checkliste (Datenabfluss, verbotene Zugriffe, zu viele Berechtigungen, Robustheit). Dazu kommen automatische Prüfungen des Programms – die können das Urteil nur verschlechtern. Danach entscheidest du.')}
          </p>
          <p className="muted small">{t('Geprüft wird Version {v}. Die Prüfung kostet etwas KI-Budget und läuft nur mit einem Spitzenmodell.', { v: plugin.version })}</p>
          <p className="muted small">
            {t('Zweitmeinung eines anderen Spitzenmodells')} <ProMark />: {st?.pro === false ? t('dafür fehlt die Pro-Lizenz.') : st?.available ? t('bereit ({model}) – du holst sie nach der ersten Prüfung ein.', { model: st.model }) : st?.reason || t('wird nach der ersten Prüfung angeboten.')}
          </p>
        </>
      ) : (
        <>
          <div className={so ? 'wk-review-cmp' : ''}>
            <div>
              {so && <h4>{t('Sicherheitsprüfung')}</h4>}
              <ReviewView r={review} compact={!!so} />
            </div>
            {so && (
              <div>
                <h4>
                  {t('Zweitmeinung')} <ProMark />
                </h4>
                <ReviewView r={so} compact />
              </div>
            )}
          </div>
          {check?.comparison && (
            <p className={check.comparison.agree ? 'muted small' : 'small'}>
              {check.comparison.agree
                ? t('Beide Prüfungen kommen zum selben Ergebnis.')
                : check.comparison.differing.length
                  ? t('Die Prüfungen sehen etwas unterschiedlich: abweichend bei {items}.', { items: check.comparison.differing.join(', ') })
                  : t('Die Prüfungen sehen etwas unterschiedlich: unterschiedliches Urteil.')}
            </p>
          )}
          {st && !so && (
            <div className="card wk-gate ok" data-tour="mk-second-opinion">
              <strong>
                {t('Zweitmeinung')} <ProMark /> {st.required && st.available ? `– ${t('vor dem Veröffentlichen nötig')}` : ''}
              </strong>
              <span className="small">{st.available ? t('Dieselbe Checkliste, unabhängig beantwortet von {model} – einem anderen Modell als dem, das das Plugin geschrieben und zuerst geprüft hat.', { model: st.model }) : st.reason}</span>
              {st.available && (
                <div className="actions">
                  <button className="btn secondary small" disabled={busy} onClick={second}>
                    {busy ? t('Das zweite Modell prüft …') : t('Zweitmeinung einholen')}
                  </button>
                </div>
              )}
            </div>
          )}
          {worst === 'fail' ? (
            <div className="card notice-card">{t('Durchgefallen – so wird nichts veröffentlicht. Lass das Plugin ändern und prüfe erneut.')}</div>
          ) : (
            <>
              {worst === 'warn' && <Check checked={warned} onChange={setWarned} label={t('Ich habe die Hinweise gelesen und nehme sie in Kauf.')} />}
              <Check checked={approve} onChange={setApprove} label={t('Ich gebe das Plugin für den {marktplatz} frei. Es ist danach für alle Sub-Accounts sichtbar und installierbar.', { marktplatz: t(NAMES.marktplatz) })} />
            </>
          )}
        </>
      )}
    </Modal>
  );
}
