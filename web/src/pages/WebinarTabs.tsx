import { useMemo, useRef, useState } from 'react';
import { DEFAULT_SCHEDULE, upcomingSessions, type Schedule } from '../../../server/services/webinar-schedule';
import { MoreFields } from '../areas/fields';
import { webinarMoreValues } from '../areas/marketing-fields';
import { api, currentLocation } from '../api';
import { useT } from '../i18n';
import { useTags } from '../tags';
import { Check, CodeBox, Field, Input, Select, TagInput, Textarea, Badge, toast, toastError, useLoad } from '../ui';
import { Section, WEEKDAYS, fileDuration, fmtDuration, fmtSession, parseDuration, videoLabel, zones } from './WebinarKit';

/** The editor tabs Grunddaten, Termine and Anmeldung. They edit `form` (the webinar as the editor holds it) through `set(path, value)`. */

type T = ReturnType<typeof useT>;

export interface TabProps {
  form: any;
  set: (path: string, value: unknown) => void;
  w: any;
}

// --- Grunddaten ----------------------------------------------------------------------------------------

const getSources = (t: T): [string, string][] => [
  ['upload', t('Datei hochladen')],
  ['url', t('Link (MP4, WebM oder HLS)')],
  ['youtube', 'YouTube'],
  ['vimeo', 'Vimeo'],
  ['studio', t('Video-Studio')],
];

const kindOf = (v: any) => (v?.type === 'studio_clip' || v?.type === 'studio_upload' ? 'studio' : v?.type && v.type !== 'none' ? v.type : '');

function VideoPicker({ form, set, w, reload }: TabProps & { reload: () => void }) {
  const t = useT('panels');
  const [kind, setKind] = useState<string>(kindOf(form.video) || 'upload');
  const [progress, setProgress] = useState<number | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const assets = useLoad(() => api.get('/api/webinars/studio-assets').catch(() => ({ clips: [], uploads: [] })), []);
  const v = form.video ?? { type: 'none' };

  const upload = async (f: File) => {
    try {
      const secs = await fileDuration(f);
      setProgress(0);
      const start = await api.post(`/api/webinars/${w.id}/video/upload`, { name: f.name, size: f.size });
      for (let off = 0; off < f.size; off += start.chunk_size) {
        const r = await fetch(`/api/webinars/${w.id}/video/upload/${start.id}?offset=${off}`, { method: 'PUT', headers: { 'x-pghl': '1', 'x-location-id': currentLocation(), 'content-type': 'application/octet-stream' }, body: f.slice(off, off + start.chunk_size), credentials: 'same-origin' });
        if (!r.ok) throw new Error(((await r.json().catch(() => ({}))) as any).error || t('Fehler {status}', { status: r.status }));
        setProgress(Math.min(1, (off + start.chunk_size) / f.size));
      }
      if (secs && !form.duration_s) set('duration_s', secs);
      toast(t('Video hochgeladen'));
      reload();
    } catch (e) {
      toastError(e);
    } finally {
      setProgress(null);
      if (file.current) file.current.value = '';
    }
  };

  return (
    <div data-tour="webinar-video">
      <Field label={t('Videoquelle')} hint={t('Das Video läuft zum Termin ab – für alle Angemeldeten zur gleichen Zeit, niemand kann vorspulen.')}>
        <Select value={kind} onChange={(k) => (setKind(k), k !== kindOf(v) && set('video', { type: 'none' }))} options={getSources(t)} />
      </Field>
      {kind === 'upload' && (
        <Field label={t('Videodatei')} hint={t('MP4, MOV, WebM, MKV oder Ogg. Große Dateien werden in Teilen hochgeladen.')}>
          <div className="row" style={{ alignItems: 'center' }}>
            <input ref={file} type="file" accept="video/*,.mkv" disabled={progress !== null} onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />
            {progress !== null && <progress value={progress} max={1} style={{ width: 160 }} aria-label={t('Fortschritt')} />}
          </div>
          {v.type === 'upload' && <small className="muted">{t('Aktuell: {label}', { label: videoLabel(v) })}</small>}
        </Field>
      )}
      {kind === 'url' && (
        <Field label={t('Video-Link')} hint={t('Direkter https-Link auf eine MP4/WebM-Datei oder eine HLS-Playlist (.m3u8). Chrome und Firefox spielen HLS nur mit dem optionalen hls.js ab – siehe docs/webinars.md.')}>
          <Input value={v.type === 'url' ? v.url : ''} placeholder="https://…/webinar.mp4" onChange={(url) => set('video', { type: 'url', url })} />
        </Field>
      )}
      {(kind === 'youtube' || kind === 'vimeo') && (
        <Field label={kind === 'youtube' ? t('YouTube-Link oder Video-ID') : t('Vimeo-Link oder Video-ID')} hint={t('Eingebettete Videos starten bei der richtigen Sekunde, werden aber nicht nachgeregelt – für den genauen Ablauf ist eine Datei besser.')}>
          <Input value={v.type === kind ? (v.id ?? '') : ''} placeholder={kind === 'youtube' ? 'https://youtu.be/…' : 'https://vimeo.com/…'} onChange={(id) => set('video', { type: kind, id })} />
        </Field>
      )}
      {kind === 'studio' && (
        <Field label={t('Aus dem Video-Studio')} hint={t('Fertige Clips und Uploads dieses Sub-Accounts.')}>
          <Select
            value={v.type === 'studio_clip' ? `clip:${v.clip_id}` : v.type === 'studio_upload' ? `up:${v.upload_id}` : ''}
            placeholder={t('Video wählen …')}
            onChange={(x) => {
              const [kindPart, id] = x.split(':');
              const clip = (assets.data?.clips ?? []).find((c: any) => c.id === id);
              if (kindPart === 'clip') {
                set('video', { type: 'studio_clip', clip_id: id, title: clip?.title ?? '' });
                if (clip?.duration_s && !form.duration_s) set('duration_s', clip.duration_s);
              } else if (kindPart === 'up') set('video', { type: 'studio_upload', upload_id: id, name: (assets.data?.uploads ?? []).find((u: any) => u.id === id)?.name ?? '' });
            }}
            options={[
              ...(assets.data?.clips ?? []).map((c: any) => [`clip:${c.id}`, `Clip: ${c.title || c.id}`] as [string, string]),
              ...(assets.data?.uploads ?? []).map((u: any) => [`up:${u.id}`, `Upload: ${u.name}`] as [string, string]),
            ]}
          />
        </Field>
      )}
    </div>
  );
}

export function BasicsTab({ form, set, w, reload }: TabProps & { reload: () => void }) {
  const t = useT('panels');
  const [dur, setDur] = useState<string | null>(null);
  const shown = dur ?? (form.duration_s ? fmtDuration(form.duration_s) : '');
  return (
    <>
      <Section title={t('Das Webinar')}>
        <Field label={t('Titel *')} tour="webinar-title">
          <Input value={form.title} onChange={(v) => set('title', v)} maxLength={160} />
        </Field>
        <Field label={t('Beschreibung')} hint={t('Erscheint auf der Anmeldeseite. Leerzeilen trennen Absätze.')}>
          <Textarea value={form.description} onChange={(v) => set('description', v)} rows={5} />
        </Field>
        <Field label={t('Vortragende:r')}>
          <Input value={form.presenter_name} onChange={(v) => set('presenter_name', v)} placeholder={t('Erika Muster')} />
        </Field>
        <MoreFields id="webinar-basics" values={webinarMoreValues(form, DEFAULT_SCHEDULE).basics}>
          <Field label={t('Foto (Link)')} hint={t('https-Adresse eines Bildes, z. B. aus der Mediathek.')}>
            <Input value={form.presenter_photo} onChange={(v) => set('presenter_photo', v)} placeholder="https://…/foto.jpg" />
          </Field>
          <Field label={t('Adresse der Anmeldeseite')} hint={t('Nur Kleinbuchstaben, Ziffern und Bindestriche.')}>
            <div className="row" style={{ alignItems: 'center', flexWrap: 'nowrap' }}>
              <span className="muted small" style={{ whiteSpace: 'nowrap' }}>{location.origin}/w/</span>
              <Input value={form.slug} onChange={(v) => set('slug', v)} />
            </div>
          </Field>
        </MoreFields>
      </Section>
      <Section title={t('Video')} tour="webinar-source">
        <VideoPicker form={form} set={set} w={w} reload={reload} />
        <Field label={t('Dauer')} hint={t('Minuten oder mm:ss, z. B. 45 oder 45:30. Bei Dateien liest die Seite sie selbst aus.')}>
          <div data-tour="webinar-duration">
            <Input
              value={shown}
              placeholder="45:00"
              onChange={(v) => {
                setDur(v);
                const n = parseDuration(v);
                if (n !== null) set('duration_s', n);
                else if (v.trim() === '') set('duration_s', 0);
              }}
            />
          </div>
        </Field>
        {dur !== null && parseDuration(dur) === null && dur.trim() !== '' && <p className="wb-err">{t('Bitte als Minuten (45) oder mm:ss (45:30) angeben.')}</p>}
      </Section>
    </>
  );
}

// --- Termine -------------------------------------------------------------------------------------------

function WeekdayChips({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  const t = useT('panels');
  return (
    <div className="chips" role="group" aria-label={t('Wochentage')}>
      {WEEKDAYS.map(([k, l]) => (
        <button key={k} type="button" className={`chip${value.includes(k) ? ' on' : ''}`} aria-pressed={value.includes(k)} onClick={() => onChange(value.includes(k) ? value.filter((d) => d !== k) : [...value, k])}>
          {t(l)}
        </button>
      ))}
    </div>
  );
}

function ListEditor({ items, onChange, render, blank, add }: { items: string[]; onChange: (v: string[]) => void; render: (v: string, set: (x: string) => void) => React.ReactNode; blank: string; add: string }) {
  const t = useT('panels');
  return (
    <div className="wb-list">
      {items.map((it, i) => (
        <div className="wb-line" key={i}>
          {render(it, (x) => onChange(items.map((y, j) => (j === i ? x : y))))}
          <button type="button" className="icon-btn" aria-label={t('Entfernen')} onClick={() => onChange(items.filter((_, j) => j !== i))}>
            ✕
          </button>
        </div>
      ))}
      <button type="button" className="btn small secondary" onClick={() => onChange([...items, blank])}>
        {add}
      </button>
    </div>
  );
}

export function ScheduleTab({ form, set, w }: TabProps) {
  const t = useT('panels');
  const s: Schedule = form.schedule;
  const tz = s.tz || w.tz || 'Europe/Berlin';
  const all = useMemo(zones, []);
  const preview = useMemo(() => {
    try {
      return upcomingSessions(s, tz, new Date(), { limit: 8 });
    } catch {
      return [];
    }
  }, [s, tz]);
  const kindLabel: Record<string, string> = { fixed: t('fester Termin'), date: t('Einzeltermin'), jit: t('Just in time'), ondemand: t('sofort') };
  return (
    <>
      <div data-tour="webinar-schedule">
        <Section title={t('Feste Zeiten')} hint={t('Zum Beispiel jeden Montag und Donnerstag um 19:00 Uhr.')}>
          <Check checked={s.fixed.enabled} onChange={(v) => set('schedule.fixed.enabled', v)} label={t('Feste Wochentage und Uhrzeiten anbieten')} />
          {s.fixed.enabled && (
            <>
              <Field label={t('Wochentage')}>
                <WeekdayChips value={s.fixed.weekdays} onChange={(v) => set('schedule.fixed.weekdays', v)} />
              </Field>
              <Field label={t('Uhrzeiten')}>
                <ListEditor items={s.fixed.times} onChange={(v) => set('schedule.fixed.times', v)} blank="19:00" add={t('+ Uhrzeit')} render={(v, c) => <input type="time" value={v} onChange={(e) => c(e.target.value)} aria-label={t('Uhrzeit')} />} />
              </Field>
              <Field label={t('Wie weit im Voraus (Tage)')}>
                <Input type="number" min={1} max={90} value={s.horizon_days} onChange={(v) => set('schedule.horizon_days', Number(v) || 14)} />
              </Field>
            </>
          )}
        </Section>
        <Section title={t('Einzeltermine')} hint={t('Bestimmte Tage, zusätzlich oder statt fester Zeiten.')}>
          <ListEditor items={s.dates} onChange={(v) => set('schedule.dates', v)} blank={`${new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 10)}T19:00`} add={t('+ Termin')} render={(v, c) => <input type="datetime-local" value={v} onChange={(e) => c(e.target.value)} aria-label={t('Datum und Uhrzeit')} />} />
        </Section>
      </div>
      {/* Einfach-Modus: further kinds of dates, time zone, blackout days and seats behind one toggle */}
      <MoreFields id="webinar-schedule" label={t('Weitere Terminarten, Zeitzone & Plätze')} values={webinarMoreValues(form, DEFAULT_SCHEDULE).schedule}>
        <Section title={t('Zeitzone')} hint={t('In dieser Zeitzone gelten die Uhrzeiten unten. Besucher:innen sehen ihre Termine automatisch in ihrer eigenen Zeitzone.')}>
          <Field label={t('Zeitzone der Termine')}>
            <Select value={s.tz} onChange={(v) => set('schedule.tz', v)} placeholder={t('wie der Sub-Account ({tz})', { tz: w.tz ?? 'Europe/Berlin' })} options={all} />
          </Field>
        </Section>
        <Section title={t('Just in time')} hint={t('Der nächste Start ist immer in wenigen Minuten – zum Beispiel alle 15 Minuten zwischen 9 und 21 Uhr.')}>
          <Check checked={s.jit.enabled} onChange={(v) => set('schedule.jit.enabled', v)} label={t('Regelmäßige Starts anbieten')} />
          {s.jit.enabled && (
            <>
              <div className="grid3">
                <Field label={t('Alle … Minuten')}>
                  <Select value={String(s.jit.every_min)} onChange={(v) => set('schedule.jit.every_min', Number(v))} options={['5', '10', '15', '20', '30', '45', '60', '90', '120'].map((m) => [m, t('{m} Minuten', { m })] as [string, string])} />
                </Field>
                <Field label={t('Von')}>
                  <input type="time" value={s.jit.from} onChange={(e) => set('schedule.jit.from', e.target.value)} />
                </Field>
                <Field label={t('Bis')}>
                  <input type="time" value={s.jit.to === '24:00' ? '23:59' : s.jit.to} onChange={(e) => set('schedule.jit.to', e.target.value)} />
                </Field>
              </div>
              <Field label={t('An Wochentagen')}>
                <WeekdayChips value={s.jit.weekdays} onChange={(v) => set('schedule.jit.weekdays', v)} />
              </Field>
            </>
          )}
        </Section>
        <Section title={t('Sofort starten')} hint={t('Wer sich anmeldet, kommt direkt in den Raum – das Video beginnt für diese Person bei null.')}>
          <Check checked={s.ondemand.enabled} onChange={(v) => set('schedule.ondemand.enabled', v)} label={t('„Jetzt starten“ anbieten')} />
        </Section>
        <Section title={t('Sperrtage')} hint={t('An diesen Tagen gibt es keine Termine (Feiertage, Urlaub). Ein Zeitraum geht von … bis ….')}>
          <ListEditor
            items={s.blackout}
            onChange={(v) => set('schedule.blackout', v)}
            blank={new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10)}
            add={t('+ Sperrtag')}
            render={(v, c) => {
              const [a, z] = v.split('..');
              return (
                <span className="row" style={{ alignItems: 'center', gap: 6 }}>
                  <input type="date" value={a} onChange={(e) => c(z ? `${e.target.value}..${z}` : e.target.value)} aria-label={t('Von')} />
                  <span className="muted small">{t('bis')}</span>
                  <input type="date" value={z ?? ''} min={a} onChange={(e) => c(e.target.value ? `${a}..${e.target.value}` : a)} aria-label={t('Bis (optional)')} />
                </span>
              );
            }}
          />
        </Section>
        <Section title={t('Plätze und Einlass')}>
          <div className="grid2">
            <Field label={t('Plätze pro Termin')} hint={t('0 = unbegrenzt. Ist ein Termin voll, steht er auf der Anmeldeseite als ausgebucht.')}>
              <Input type="number" min={0} value={s.max_per_session} onChange={(v) => set('schedule.max_per_session', Math.max(0, Number(v) || 0))} />
            </Field>
            <Field label={t('Einlass nach dem Start')} hint={t('Wer später kommt, steigt an der aktuellen Stelle des Videos ein.')}>
              <Select
                value={String(s.late_join_min)}
                onChange={(v) => set('schedule.late_join_min', Number(v))}
                options={[
                  ['0', t('nur pünktlich')],
                  ['5', t('bis 5 Minuten nach Beginn')],
                  ['15', t('bis 15 Minuten nach Beginn')],
                  ['30', t('bis 30 Minuten nach Beginn')],
                  ['60', t('bis 60 Minuten nach Beginn')],
                  ['9999', t('bis zum Ende')],
                ]}
              />
            </Field>
          </div>
        </Section>
      </MoreFields>
      <Section title={t('Die nächsten Termine')} tour="webinar-sessions-preview" hint={t('So sehen Besucher:innen die Termine – hier in der Zeitzone {tz}.', { tz })}>
        {preview.length ? (
          <ul className="wb-sessions">
            {preview.map((p) => (
              <li key={p.start}>
                <b>{p.kind === 'ondemand' ? t('Jetzt starten') : fmtSession(p.start, tz)}</b> <Badge tone={p.kind === 'ondemand' ? 'purple' : p.kind === 'jit' ? 'blue' : 'gray'}>{kindLabel[p.kind]}</Badge>
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted">{t('Noch kein Termin eingerichtet.')}</p>
        )}
      </Section>
    </>
  );
}

// --- Anmeldung -----------------------------------------------------------------------------------------

export function RegistrationTab({ form, set, w }: TabProps) {
  const t = useT('panels');
  const r = form.settings.registration;
  const tags = useTags();
  const forms = useLoad(() => api.get<any[]>('/api/forms').catch(() => []), []);
  const tagMap = form.settings.tags;
  const TAGS: [string, string][] = [
    ['attended', t('Im Webinar erschienen')],
    ['missed', t('Webinar verpasst')],
    ['cta', t('Angebot angeklickt')],
    ['purchased', t('Nach dem Angebot gekauft')],
    ['replay', t('Aufzeichnung angesehen')],
  ];
  const more = webinarMoreValues(form, DEFAULT_SCHEDULE);
  return (
    <>
      <Section title={t('Anmeldeseite')} tour="webinar-registration" hint={t('Besucher:innen wählen einen Termin und tragen Name und E-Mail ein. Die Seite nennt das Webinar immer „automatisiert“.')}>
        <Field label={t('Einwilligung')} hint={t('Pflichtfeld. Beschreibe, wofür die Angaben gebraucht werden.')}>
          <Textarea value={r.consent_text} onChange={(v) => set('settings.registration.consent_text', v)} rows={3} />
        </Field>
        <Check checked={r.ask_phone} onChange={(v) => set('settings.registration.ask_phone', v)} label={t('Telefonnummer abfragen (für SMS-Erinnerungen)')} />
        {r.ask_phone && (
          <>
            <Check checked={r.phone_required} onChange={(v) => set('settings.registration.phone_required', v)} label={t('Telefonnummer ist Pflicht')} />
            <Field label={t('Text der SMS-Einwilligung')} hint={t('Erscheint nur, wenn eine Nummer eingetragen wird und mindestens eine Erinnerung per SMS eingestellt ist.')}>
              <Input value={r.sms_consent_text} onChange={(v) => set('settings.registration.sms_consent_text', v)} />
            </Field>
          </>
        )}
        <Field label={t('Dankestext nach der Anmeldung')}>
          <Textarea value={r.thanks_text} onChange={(v) => set('settings.registration.thanks_text', v)} rows={2} />
        </Field>
        <Check checked={r.notify_team} onChange={(v) => set('settings.registration.notify_team', v)} label={t('Team per E-Mail über jede Anmeldung informieren')} />
        <MoreFields id="webinar-registration" values={more.registration}>
          <Field label={t('Überschrift (optional)')} hint={t('Ersetzt den Titel als große Überschrift. „Live“ ist hier nicht erlaubt, weil das Webinar automatisiert ist.')}>
            <Input value={r.headline} onChange={(v) => set('settings.registration.headline', v)} />
          </Field>
          <Field label={t('Text des Buttons')}>
            <Input value={r.button_text} onChange={(v) => set('settings.registration.button_text', v)} />
          </Field>
          <Field label={t('Weiterleitung nach der Anmeldung (optional)')} hint={t('Ein https-Link, z. B. eine eigene Danke-Seite.')}>
            <Input value={r.redirect_url} placeholder="https://…" onChange={(v) => set('settings.registration.redirect_url', v)} />
          </Field>
        </MoreFields>
      </Section>
      <Section title={t('Tags')} hint={t('Tags landen am Kontakt und lösen Automationen aus („Tag hinzugefügt“).')}>
        <Field label={t('Bei der Anmeldung')}>
          <TagInput value={r.tags} onChange={(v) => set('settings.registration.tags', v)} suggestions={tags} />
        </Field>
        <MoreFields id="webinar-tags" label={t('Tags für Teilnahme, Angebot und Aufzeichnung')} values={more.tags}>
          {TAGS.map(([k, label]) => (
            <Field key={k} label={label}>
              <TagInput value={tagMap[k]} onChange={(v) => set(`settings.tags.${k}`, v)} suggestions={tags} />
            </Field>
          ))}
        </MoreFields>
      </Section>
      <Section title={t('Formulare, die anmelden')} hint={t('Wer eines dieser Formulare ausfüllt, wird automatisch für den nächsten freien Termin angemeldet – praktisch für Funnel-Seiten mit eigenem Formular.')}>
        {(forms.data ?? []).length ? (
          (forms.data ?? []).map((f: any) => (
            <Check key={f.id} checked={r.form_ids.includes(f.id)} onChange={(on) => set('settings.registration.form_ids', on ? [...r.form_ids, f.id] : r.form_ids.filter((x: string) => x !== f.id))} label={f.name} />
          ))
        ) : (
          <p className="muted">{t('Noch keine Formulare vorhanden.')}</p>
        )}
      </Section>
      <Section title={t('Einbinden')} hint={t('Die Anmeldeseite lässt sich direkt verlinken oder als Block „HTML“ in eine Funnel-Seite einbetten – sie passt ihre Höhe selbst an.')}>
        <Field label={t('Link')}>
          <CodeBox text={w.urls?.page ?? ''} />
        </Field>
        <Field label={t('Einbettungs-Code für eine Funnel-Seite')}>
          <CodeBox text={w.urls?.embed ?? ''} />
        </Field>
      </Section>
    </>
  );
}


