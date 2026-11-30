import { useMemo, useState } from 'react';
import { api, dt } from '../api';
import { useT } from '../i18n';
import { Badge, Empty, pressable, Select, Spinner, Stat, useLoad } from '../ui';
import { Link } from '../ui';
import { euros, fmtDuration, fmtSession, percent } from './WebinarKit';
import type { TabProps } from './WebinarTabs';
import { SortableGrid } from '../sortable/Sortable';

/** Tab "Auswertung": numbers per webinar and session, the drop-off curve, polls, registrations and questions. */

/** The curve of how many attendees were in the room at each point of the video, as plain SVG (theme colours, no library). */
export function DropoffChart({ points, duration }: { points: { at_s: number; viewers: number; share: number }[]; duration: number }) {
  const t = useT('panels');
  const W = 640;
  const H = 190;
  const pad = { l: 40, r: 12, t: 12, b: 28 };
  const x = (s: number) => pad.l + (duration ? (s / duration) * (W - pad.l - pad.r) : 0);
  const y = (share: number) => pad.t + (1 - share) * (H - pad.t - pad.b);
  const line = points.map((p, i) => `${i ? 'L' : 'M'}${x(p.at_s).toFixed(1)} ${y(p.share).toFixed(1)}`).join(' ');
  const area = points.length ? `${line} L${x(points[points.length - 1].at_s).toFixed(1)} ${y(0)} L${x(points[0].at_s).toFixed(1)} ${y(0)} Z` : '';
  const ticks = [0, 0.25, 0.5, 0.75, 1];
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="wb-chart" role="img" aria-label={t('Zuschauer im Raum über die Länge des Videos')}>
      {ticks.map((tick) => (
        <g key={tick}>
          <line x1={pad.l} x2={W - pad.r} y1={y(tick)} y2={y(tick)} className="grid" />
          <text x={pad.l - 6} y={y(tick) + 4} textAnchor="end" className="tick">
            {Math.round(tick * 100)} %
          </text>
        </g>
      ))}
      {[0, 0.25, 0.5, 0.75, 1].map((tick) => (
        <text key={tick} x={x(duration * tick)} y={H - 8} textAnchor={tick === 0 ? 'start' : tick === 1 ? 'end' : 'middle'} className="tick">
          {fmtDuration(duration * tick)}
        </text>
      ))}
      <path d={area} className="area" />
      <path d={line} className="line" />
      {points.map((p) => (
        <circle key={p.at_s} cx={x(p.at_s)} cy={y(p.share)} r={3} className="dot">
          <title>{t('{time}: {viewers} Personen ({pct} %)', { time: fmtDuration(p.at_s), viewers: p.viewers, pct: Math.round(p.share * 100) })}</title>
        </circle>
      ))}
    </svg>
  );
}

export function StatsTab({ form, w }: TabProps) {
  const t = useT('panels');
  const stats = useLoad(() => api.get(`/api/webinars/${w.id}/stats`), [w.id]);
  const [session, setSession] = useState('');
  const [filter, setFilter] = useState('');
  const regs = useLoad(() => api.get(`/api/webinars/${w.id}/registrations?limit=200${session ? `&session=${encodeURIComponent(session)}` : ''}${filter === 'yes' ? '&attended=1' : filter === 'no' ? '&attended=0' : ''}`), [w.id, session, filter]);
  const questions = useLoad(() => api.get<any[]>(`/api/webinars/${w.id}/questions`), [w.id]);
  const tz = w.tz || 'Europe/Berlin';
  const s = stats.data;
  const totals = s?.totals;
  const sessionOptions = useMemo(() => (s?.sessions ?? []).map((x: any) => [x.start, x.start === 'ondemand' ? t('Sofort gestartet (alle)') : fmtSession(x.start, tz)] as [string, string]), [s, tz]);
  if (stats.loading && !s) return <Spinner />;
  if (!s) return <Empty>{t('Die Auswertung konnte nicht geladen werden.')}</Empty>;
  return (
    <div data-tour="webinar-stats">
      <SortableGrid id="webinar.stats" className="stats">
        <Stat label={t('Anmeldungen')} value={totals.registrations} sub={totals.cancelled ? t('{n} abgesagt', { n: totals.cancelled }) : undefined} />
        <Stat label={t('Teilgenommen')} value={totals.attended} sub={t('Show-up-Rate {rate}', { rate: percent(totals.show_up_rate) })} />
        <Stat label={t('Ø Sehdauer')} value={fmtDuration(totals.avg_watch_s)} sub={t('{pct} % des Videos', { pct: totals.avg_watch_pct })} />
        <Stat label={t('Klicks aufs Angebot')} value={totals.cta_clicks} sub={t('{n} Personen', { n: totals.cta_unique })} />
        <Stat label={t('Käufe')} value={totals.purchases} sub={t('Abschlussquote {rate}', { rate: percent(totals.conversion_rate) })} />
        <Stat label={t('Umsatz')} value={euros(totals.revenue_cents)} />
        <Stat label={t('Aufzeichnung')} value={totals.replay_views} sub={t('Aufrufe')} />
        <Stat label={t('Fragen')} value={totals.questions} />
      </SortableGrid>

      <div className="card" style={{ marginBottom: 14 }}>
        <h3>{t('Wie lange bleiben die Zuschauer?')}</h3>
        <p className="muted small">{t('Anteil der Teilnehmenden, die an dieser Stelle des Videos im Raum waren. Späte Einsteiger zählen ab ihrem Einstieg.')}</p>
        {totals.attended ? <DropoffChart points={s.dropoff} duration={form.duration_s || w.duration_s} /> : <p className="muted">{t('Noch niemand war im Raum.')}</p>}
      </div>

      <h3>{t('Termine')}</h3>
      {s.sessions.length ? (
        <div className="table-wrap" style={{ marginBottom: 14 }}>
          <table className="t">
            <thead>
              <tr>
                <th>{t('Termin')}</th>
                <th className="num">{t('Anmeldungen')}</th>
                <th className="num">{t('Teilgenommen')}</th>
                <th className="num">{t('Show-up')}</th>
                <th className="num">{t('Ø Sehdauer')}</th>
                <th className="num">{t('Klicks')}</th>
                <th className="num">{t('Käufe')}</th>
                <th className="num">{t('Umsatz')}</th>
              </tr>
            </thead>
            <tbody>
              {s.sessions.map((x: any) => (
                <tr key={x.start} className="click" {...pressable(() => setSession(x.start === session ? '' : x.start))}>
                  <td>
                    {x.start === 'ondemand' ? t('Sofort gestartet') : fmtSession(x.start, tz)} {x.kind === 'jit' && <Badge tone="blue">{t('Just in time')}</Badge>} {x.seats > 0 && x.registrations >= x.seats && <Badge tone="yellow">{t('ausgebucht')}</Badge>}
                  </td>
                  <td className="num">
                    {x.registrations}
                    {x.seats > 0 ? ` / ${x.seats}` : ''}
                  </td>
                  <td className="num">{x.attended}</td>
                  <td className="num">{percent(x.show_up_rate)}</td>
                  <td className="num">{fmtDuration(x.avg_watch_s)}</td>
                  <td className="num">{x.cta_clicks}</td>
                  <td className="num">{x.purchases}</td>
                  <td className="num">{euros(x.revenue_cents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <Empty>{t('Noch keine Anmeldungen.')}</Empty>
      )}

      {s.polls.length > 0 && (
        <div className="card" style={{ marginBottom: 14 }}>
          <h3>{t('Umfragen')}</h3>
          {s.polls.map((p: any) => (
            <div key={p.id} className="wb-pollres">
              <b>{p.question}</b> <span className="muted small">{t('{n} Antworten', { n: p.total })}</span>
              {p.options.map((o: any) => (
                <div key={o.label} className="wb-bar">
                  <span className="fill" style={{ width: `${p.total ? Math.round((o.count / p.total) * 100) : 0}%` }} />
                  <span className="lbl">
                    {o.label} – {o.count}
                  </span>
                </div>
              ))}
            </div>
          ))}
        </div>
      )}

      <h3>{t('Angemeldete')}</h3>
      <div className="actions" style={{ marginBottom: 10 }}>
        <Select value={session} onChange={setSession} placeholder={t('Alle Termine')} options={sessionOptions} />
        <Select value={filter} onChange={setFilter} placeholder={t('Alle')} options={[['yes', t('Nur Teilnehmende')], ['no', t('Nur Nicht-Erschienene')]]} />
        <span className="muted small">{regs.data ? t('{n} Einträge', { n: regs.data.total }) : ''}</span>
      </div>
      {regs.data?.registrations.length ? (
        <div className="table-wrap" style={{ marginBottom: 14 }}>
          <table className="t">
            <thead>
              <tr>
                <th>{t('Kontakt')}</th>
                <th>{t('Termin')}</th>
                <th>{t('Status')}</th>
                <th className="num">{t('Gesehen')}</th>
                <th>{t('Angebot')}</th>
                <th>{t('Aufzeichnung')}</th>
              </tr>
            </thead>
            <tbody>
              {regs.data.registrations.map((r: any) => (
                <tr key={r.id}>
                  <td>
                    <Link to={`contacts/${r.contact_id}`}>{r.name}</Link>
                    <div className="muted small">{r.email}</div>
                  </td>
                  <td>{r.session_kind === 'ondemand' ? t('Sofort, {dt}', { dt: dt(r.session_start) }) : fmtSession(r.session_start, tz)}</td>
                  <td>{r.status === 'cancelled' ? <Badge tone="red">{t('abgesagt')}</Badge> : r.attended ? <Badge tone="green">{t('dabei')}</Badge> : new Date(r.session_start) > new Date() ? <Badge>{t('angemeldet')}</Badge> : <Badge tone="yellow">{t('nicht erschienen')}</Badge>}</td>
                  <td className="num">{r.attended ? `${r.watch_pct} % (${fmtDuration(r.watched_s)})` : '–'}</td>
                  <td>{r.purchased ? <Badge tone="green">{t('gekauft {amount}', { amount: euros(r.purchase_cents) })}</Badge> : r.cta_clicked ? <Badge tone="blue">{t('angeklickt')}</Badge> : '–'}</td>
                  <td>{r.replay_watched ? '✓' : '–'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="muted">{t('Keine Einträge.')}</p>
      )}

      <h3>{t('Fragen an das Team')}</h3>
      {(questions.data ?? []).length ? (
        <div className="card">
          {(questions.data ?? []).map((q: any) => (
            <div key={q.id} className="wb-q">
              <div>
                <b>{q.name}</b> <span className="muted small">{dt(q.created_at)}{q.offset_s !== null ? ` · ${t('bei {time}', { time: fmtDuration(q.offset_s) })}` : ''}</span>
              </div>
              <div>{q.body}</div>
              {q.conversation_id && <Link to={`conversations/${q.conversation_id}`}>{t('In Konversationen beantworten →')}</Link>}
            </div>
          ))}
        </div>
      ) : (
        <p className="muted">{t('Noch keine Fragen. Sie landen auch in Konversationen.')}</p>
      )}
    </div>
  );
}
