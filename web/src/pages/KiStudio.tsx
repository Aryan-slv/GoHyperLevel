import { useEffect, useMemo, useRef, useState } from 'react';
import { ago, api } from '../api';
import { useT } from '../i18n';
import { Icon } from '../icons';
import { Badge, Check, Copy, Empty, Field, Input, Modal, PageHead, Select, Spinner, Tabs, Textarea, act, confirmAsk, navigate, toast, useLoad } from '../ui';
import { ACTIVE, ByokNotice, ResultPreview, STATUS_LABEL, STATUS_TONE, connsFor, costText, modelsFor, uploadInput, type Capability, type GenJob, type GenMeta } from './GenMediaKit';

/**
 * KI-Studio (Marketing): images, videos, music, text-to-speech and transcription with the
 * sub-account's own provider keys (BYOK) – any model of fal.ai, kie.ai, Replicate, OpenAI, Gemini,
 * Stability, ElevenLabs, Runway, Luma, or any other service via an HTTP template ("Eigene Anbieter").
 */

type Tab = 'bild' | 'video' | 'audio' | 'sprache' | 'anbieter';
const TAB_CAP: Record<Exclude<Tab, 'anbieter' | 'sprache'>, Capability> = { bild: 'image', video: 'video', audio: 'audio_music' };
const PLACEHOLDER: Record<Capability, string> = {
  image: 'z. B. Produktfoto einer Kaffeetasse auf Holztisch, Morgenlicht, geringe Schärfentiefe',
  video: 'z. B. Langsame Kamerafahrt über ein Café am Morgen, Dampf steigt aus der Tasse, warmes Licht',
  audio_music: 'z. B. Fröhliche Akustik-Gitarre, 100 BPM, für ein Werbevideo, ohne Gesang',
  audio_tts: 'Der Text, der gesprochen werden soll …',
  stt: 'Optional: Fachbegriffe oder Namen, die vorkommen',
};

export function KiStudio({ tab: initial }: { tab?: string }) {
  const t = useT('panels');
  const [tab, setTab] = useState<Tab>((['bild', 'video', 'audio', 'sprache', 'anbieter'].includes(initial ?? '') ? initial : 'bild') as Tab);
  const [speech, setSpeech] = useState<'audio_tts' | 'stt'>('audio_tts');
  const meta = useLoad(() => api.get<GenMeta>('/api/genmedia/meta'), []);
  const cap: Capability | null = tab === 'anbieter' ? null : tab === 'sprache' ? speech : TAB_CAP[tab];
  const go = (next: string) => {
    setTab(next as Tab);
    navigate(`ki-studio/${next}`);
  };
  return (
    <div className="gm-page">
      <PageHead title="KI-Studio" sub={t('Bilder, Videos, Musik und Sprache – mit deinem eigenen KI-Anbieter und jedem Modell, das er anbietet.')} />
      <Tabs
        value={tab}
        onChange={go}
        tabs={[
          ['bild', t('Bild')],
          ['video', t('Video')],
          ['audio', 'Audio'],
          ['sprache', t('Sprache')],
          ['anbieter', t('Eigene Anbieter')],
        ]}
      />
      {meta.loading && !meta.data ? (
        <Spinner />
      ) : tab === 'anbieter' ? (
        <Templates meta={meta.data} onChange={meta.reload} />
      ) : (
        <>
          {tab === 'sprache' && (
            <div className="actions" style={{ marginBottom: 12 }} data-tour="gm-speech-mode">
              <button type="button" className={`chip${speech === 'audio_tts' ? ' on' : ''}`} onClick={() => setSpeech('audio_tts')}>
                <Icon name="audio" size={14} /> {t('Text in Sprache')}
              </button>
              <button type="button" className={`chip${speech === 'stt' ? ' on' : ''}`} onClick={() => setSpeech('stt')}>
                <Icon name="text" size={14} /> {t('Sprache in Text')}
              </button>
            </div>
          )}
          <Studio key={cap} cap={cap!} meta={meta.data} />
        </>
      )}
    </div>
  );
}

function Studio({ cap, meta }: { cap: Capability; meta: GenMeta | undefined }) {
  const t = useT('panels');
  const jobs = useLoad(() => api.get<GenJob[]>(`/api/genmedia/jobs?capability=${cap}&limit=40`), [cap]);
  const [prefill, setPrefill] = useState<GenJob | null>(null);
  // Refresh while something is running.
  const active = (jobs.data ?? []).some((j) => ACTIVE.includes(j.status));
  useEffect(() => {
    if (!active) return;
    const timer = setTimeout(() => void jobs.reload(), 3000);
    return () => clearTimeout(timer);
  }, [active, jobs.data]);
  const conns = connsFor(meta, cap);
  return (
    <div className="gm-layout">
      <div className="card gm-form" data-tour="gm-form">
        {conns.length ? <Generator cap={cap} meta={meta!} prefill={prefill} onStarted={(j) => jobs.setData([j, ...(jobs.data ?? [])])} /> : <ByokNotice message={meta?.message} />}
      </div>
      <div className="gm-gallery" data-tour="gm-gallery">
        {jobs.loading && !jobs.data ? (
          <Spinner />
        ) : !(jobs.data ?? []).length ? (
          <Empty>{t('Noch nichts erzeugt. Links beschreiben, was du brauchst – das Ergebnis erscheint hier und bleibt gespeichert.')}</Empty>
        ) : (
          <div className="gm-grid">
            {(jobs.data ?? []).map((j) => (
              <JobCard key={j.id} job={j} onChange={jobs.reload} onPrefill={() => setPrefill({ ...j })} onAdd={(nj) => jobs.setData([nj, ...(jobs.data ?? [])])} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function Generator({ cap, meta, prefill, onStarted }: { cap: Capability; meta: GenMeta; prefill: GenJob | null; onStarted: (j: GenJob) => void }) {
  const t = useT('panels');
  const conns = connsFor(meta, cap);
  const [connId, setConnId] = useState(conns[0]?.id ?? '');
  const conn = conns.find((c) => c.id === connId) ?? conns[0];
  const [f, setF] = useState<Record<string, any>>({ aspect_ratio: cap === 'video' ? '16:9' : cap === 'image' ? '1:1' : '' });
  const [ref, setRef] = useState<{ file: string; name: string; url: string; mime: string } | null>(null);
  const [kieTask, setKieTask] = useState(false);
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const set = (p: Record<string, any>) => setF((x) => ({ ...x, ...p }));
  const listId = useRef(`gm-m-${Math.random().toString(36).slice(2)}`).current;
  const voiceList = useRef(`gm-v-${Math.random().toString(36).slice(2)}`).current;
  const models = modelsFor(meta, conn, cap);
  const voices = useLoad(() => (cap === 'audio_tts' && conn ? api.get<{ voices: { id: string; name: string; preview?: string }[] }>(`/api/genmedia/voices?connection_id=${encodeURIComponent(conn.id)}`).catch(() => ({ voices: [] })) : Promise.resolve({ voices: [] })), [cap, conn?.id]);
  const templates = meta.templates.filter((x) => x.capability === cap);
  const isKie = conn?.provider === 'kie';
  const isCustom = conn && !meta.providers.some((p) => p.id === conn.provider && p.id !== 'custom_http');

  useEffect(() => {
    if (!prefill) return;
    const i = prefill.input ?? {};
    if (conns.some((c) => c.id === prefill.connection_id)) setConnId(prefill.connection_id);
    setF({ model: prefill.model, prompt: i.prompt, negative_prompt: i.negative_prompt, aspect_ratio: i.aspect_ratio, duration: i.duration ?? '', seed: i.seed ?? '', voice: i.voice, language: i.language, params: i.params ? JSON.stringify(i.params, null, 2) : '', template_id: i.template_id ?? '' });
    toast(t('Einstellungen übernommen – anpassen und neu generieren'));
  }, [prefill, t]);

  const pick = async (file: File) => {
    setUploading(true);
    const u = await uploadInput(file);
    setUploading(false);
    if (u) setRef(u);
  };
  const submit = async () => {
    let params: any;
    if (String(f.params ?? '').trim()) {
      try {
        params = JSON.parse(f.params);
      } catch {
        return void act(() => Promise.reject(new Error(t('Erweiterte Parameter: kein gültiges JSON'))));
      }
    }
    let kie_task: any;
    if (isKie && kieTask) {
      try {
        kie_task = { endpoint: f.kie_endpoint, body: f.kie_body ? JSON.parse(f.kie_body) : {}, poll_path: f.kie_poll || undefined };
      } catch {
        return void act(() => Promise.reject(new Error(t('Kie-Task: Body ist kein gültiges JSON'))));
      }
    }
    const refKey = cap === 'stt' ? 'audio_file' : 'image_file';
    const body = {
      capability: cap,
      connection_id: conn?.id,
      model: f.model || undefined,
      prompt: f.prompt,
      negative_prompt: f.negative_prompt || undefined,
      aspect_ratio: f.aspect_ratio || undefined,
      duration: f.duration || undefined,
      seed: f.seed === '' || f.seed === undefined ? undefined : Number(f.seed),
      voice: f.voice || undefined,
      language: f.language || undefined,
      params,
      kie_task,
      template_id: isCustom ? f.template_id || undefined : undefined,
      ...(ref ? { [refKey]: ref.file } : {}),
    };
    setBusy(true);
    const j = await act(() => api.post<GenJob>('/api/genmedia/jobs', body), t('Auftrag gestartet'));
    setBusy(false);
    if (j) onStarted(j);
  };
  const needsPrompt = cap !== 'stt' && !kieTask;
  return (
    <>
      <div className="grid2">
        <Field label={t('Anbieter')} tour="gm-connection">
          <Select value={conn?.id ?? ''} onChange={(v) => (setConnId(v), set({ model: '' }))} options={conns.map((c) => [c.id, `${c.label} (${c.provider})`])} />
        </Field>
        <Field label={t('Modell')} tour="gm-model" hint={t('Vorschlag oder jede Modell-ID des Anbieters')}>
          <input list={listId} value={f.model ?? ''} onChange={(e) => set({ model: e.target.value })} placeholder={models[0]?.id ?? conn?.model ?? t('Modell-ID')} />
          <datalist id={listId}>
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </datalist>
        </Field>
      </div>
      {isCustom && (
        <Field label={t('HTTP-Vorlage')} tour="gm-template" hint={templates.length ? undefined : t('Noch keine Vorlage – unter „Eigene Anbieter“ anlegen')}>
          <Select value={f.template_id ?? ''} onChange={(v) => set({ template_id: v })} placeholder={t('Neueste Vorlage')} options={templates.map((x) => [x.id, x.name])} />
        </Field>
      )}
      {isKie && <Check checked={kieTask} onChange={setKieTask} label={t('Kie-Task: eigenen Endpunkt mit JSON aufrufen')} tour="gm-kie-task" />}
      {isKie && kieTask && (
        <>
          <Field label={t('Endpunkt')} hint={t('z. B. /api/v1/veo/generate oder /api/v1/jobs/createTask')}>
            <Input value={f.kie_endpoint} onChange={(v) => set({ kie_endpoint: v })} placeholder="/api/v1/jobs/createTask" />
          </Field>
          <Field label={t('JSON-Body')} hint={t('callBackUrl setzt HyperLevel selbst')}>
            <Textarea className="mono" rows={5} value={f.kie_body} onChange={(v) => set({ kie_body: v })} placeholder={'{\n  "model": "google/nano-banana",\n  "input": { "prompt": "…" }\n}'} />
          </Field>
          <Field label={t('Abfrage-Pfad (optional)')} hint={t('Standard: /api/v1/jobs/recordInfo bzw. …/record-info')}>
            <Input value={f.kie_poll} onChange={(v) => set({ kie_poll: v })} />
          </Field>
        </>
      )}
      {cap === 'stt' ? (
        <Field label={t('Aufnahme (Audio oder Video, max. 25 MB)')} tour="gm-audio">
          <div className="gm-ref">
            {ref ? (
              <>
                <audio src={ref.url} controls preload="none" />
                <button type="button" className="btn small ghost" onClick={() => setRef(null)}>
                  {t('Entfernen')}
                </button>
              </>
            ) : (
              <label className="btn secondary small">
                {uploading ? t('Lädt hoch…') : t('Datei wählen')}
                <input type="file" hidden accept="audio/*,video/mp4,video/webm,video/quicktime" onChange={(e) => e.target.files?.[0] && pick(e.target.files[0])} />
              </label>
            )}
          </div>
        </Field>
      ) : null}
      {!kieTask && (
        <Field label={cap === 'audio_tts' ? t('Text') : cap === 'stt' ? t('Hinweis (optional)') : t('Beschreibung (Prompt)')} tour="gm-prompt">
          <Textarea value={f.prompt} onChange={(v) => set({ prompt: v })} rows={cap === 'audio_tts' ? 6 : 4} placeholder={t(PLACEHOLDER[cap])} />
        </Field>
      )}
      {(cap === 'image' || cap === 'video') && !kieTask && (
        <>
          <Field label={t('Negativ-Prompt (optional)')}>
            <Input value={f.negative_prompt} onChange={(v) => set({ negative_prompt: v })} placeholder={t('z. B. Text, Wasserzeichen, unscharf')} />
          </Field>
          <div className="grid3">
            <Field label={t('Seitenverhältnis')} tour="gm-aspect">
              <Select value={f.aspect_ratio ?? ''} onChange={(v) => set({ aspect_ratio: v })} options={[['', t('Standard')], ...meta.aspects.map((a) => [a, a] as [string, string])]} />
            </Field>
            {cap === 'video' ? (
              <Field label={t('Dauer (s)')} tour="gm-duration">
                <Input type="number" min={1} max={60} value={f.duration} onChange={(v) => set({ duration: v })} placeholder="5" />
              </Field>
            ) : (
              <div />
            )}
            <Field label="Seed">
              <Input type="number" min={0} value={f.seed} onChange={(v) => set({ seed: v })} placeholder={t('zufällig')} />
            </Field>
          </div>
          <Field label={cap === 'video' ? t('Startbild (Bild zu Video)') : t('Referenzbild (Bild bearbeiten)')} tour="gm-reference">
            <div className="gm-ref">
              {ref ? (
                <>
                  <img src={ref.url} alt="" />
                  <button type="button" className="btn small ghost" onClick={() => setRef(null)}>
                    {t('Entfernen')}
                  </button>
                </>
              ) : (
                <label className="btn secondary small">
                  {uploading ? t('Lädt hoch…') : t('Bild wählen')}
                  <input type="file" hidden accept="image/png,image/jpeg,image/webp" onChange={(e) => e.target.files?.[0] && pick(e.target.files[0])} />
                </label>
              )}
              {models.some((m) => m.ref) && <span className="muted small">{t('Modelle mit Referenz:')} {models.filter((m) => m.ref).map((m) => m.id).join(', ')}</span>}
            </div>
          </Field>
        </>
      )}
      {cap === 'audio_music' && (
        <Field label={t('Dauer (Sekunden, optional)')} tour="gm-duration">
          <Input type="number" min={1} max={600} value={f.duration} onChange={(v) => set({ duration: v })} placeholder="30" />
        </Field>
      )}
      {cap === 'audio_tts' && (
        <div className="grid2">
          <Field label={t('Stimme')} tour="gm-voice" hint={t('Liste oder eigene Voice-ID')}>
            <input list={voiceList} value={f.voice ?? ''} onChange={(e) => set({ voice: e.target.value })} placeholder={voices.data?.voices[0]?.id ?? t('Standardstimme')} />
            <datalist id={voiceList}>
              {(voices.data?.voices ?? []).map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                </option>
              ))}
            </datalist>
          </Field>
          <Field label={t('Sprache (optional)')}>
            <Input value={f.language} onChange={(v) => set({ language: v })} placeholder="de" />
          </Field>
        </div>
      )}
      {cap === 'stt' && (
        <Field label={t('Sprache (optional)')}>
          <Input value={f.language} onChange={(v) => set({ language: v })} placeholder="de" />
        </Field>
      )}
      <details className="gm-advanced" data-tour="gm-params">
        <summary>{t('Erweiterte Parameter (JSON)')}</summary>
        <Textarea className="mono" rows={5} value={f.params} onChange={(v) => set({ params: v })} placeholder={'{\n  "num_inference_steps": 28,\n  "guidance_scale": 3.5\n}'} />
        <small className="muted">{t('Werden 1:1 an den Anbieter übergeben und überschreiben die Felder oben – so geht jede Option, die das Modell kennt.')}</small>
      </details>
      <div className="actions" style={{ marginTop: 14 }}>
        <button className="btn" disabled={busy || uploading || (needsPrompt && !String(f.prompt ?? '').trim()) || (cap === 'stt' && !ref)} onClick={submit} data-tour="gm-generate">
          <Icon name="sparkles" size={15} /> {cap === 'stt' ? t('Transkribieren') : t('Generieren')}
        </button>
        <span className="muted small">{t('Kosten laufen über dein Konto beim Anbieter.')}</span>
      </div>
    </>
  );
}

function JobCard({ job: initial, onChange, onPrefill, onAdd }: { job: GenJob; onChange: () => void; onPrefill: () => void; onAdd: (j: GenJob) => void }) {
  const t = useT('panels');
  const job = initial;
  const [social, setSocial] = useState(false);
  const running = ACTIVE.includes(job.status);
  const media = job.capability === 'image' || job.capability === 'video';
  const rerun = async (variation: boolean) => {
    const j = await act(() => api.post<GenJob>(`/api/genmedia/jobs/${job.id}/rerun`, { variation }), variation ? t('Variation gestartet') : t('Neu gestartet'));
    if (j) onAdd(j);
  };
  const library = async () => {
    const r = await act(() => api.post<{ uploads: { url: string }[] }>(`/api/genmedia/jobs/${job.id}/library`, {}), t('In der Mediathek gespeichert'));
    if (r) onChange();
    return r;
  };
  const insert = async () => {
    const r = await library();
    const url = r?.uploads[0]?.url;
    if (!url) return;
    await navigator.clipboard?.writeText(url).catch(() => {});
    toast(t('Link kopiert – im E-Mail- oder Funnel-Editor unter „Bild“ einfügen oder aus den Uploads wählen'));
  };
  return (
    <div className={`card gm-card s-${job.status}`} data-tour="gm-card">
      <div className="gm-media">
        {job.status === 'succeeded' && job.results.length ? (
          job.results.slice(0, 4).map((r) => <ResultPreview key={r.url} r={r} alt={job.prompt} />)
        ) : job.status === 'succeeded' && job.text !== null ? (
          <div className="gm-text">{job.text}</div>
        ) : running ? (
          <div className="gm-wait">
            <span className="gm-dot" /> {STATUS_LABEL[job.status]}
            {job.progress ? ` · ${job.progress} %` : ''}
          </div>
        ) : (
          <div className="gm-wait err">{job.error || STATUS_LABEL[job.status]}</div>
        )}
      </div>
      <div className="gm-meta">
        <div className="actions" style={{ justifyContent: 'space-between' }}>
          <Badge tone={STATUS_TONE[job.status]}>{STATUS_LABEL[job.status]}</Badge>
          <span className="muted small">{ago(job.created_at)}</span>
        </div>
        <p className="gm-prompt" title={job.prompt}>
          {job.prompt || <span className="muted">{job.capability_label}</span>}
        </p>
        <p className="muted small" style={{ margin: 0 }}>
          {job.provider_label} · <span className="mono">{job.model || 'Standard'}</span>
          {costText(job.cost) ? ` · ${costText(job.cost)}` : ''}
        </p>
        {job.target_result && <p className="muted small" style={{ margin: '4px 0 0' }}>{job.target_result}</p>}
        <div className="actions gm-actions" data-tour="gm-card-actions">
          {job.status === 'succeeded' && job.results[0] && (
            <a className="btn small secondary" href={job.results[0].download_url} title={t('Herunterladen')}>
              <Icon name="download" size={13} /> Download
            </a>
          )}
          {job.status === 'succeeded' && job.results.length > 0 && (
            <button type="button" className="btn small secondary" onClick={library} disabled={job.results.every((r) => r.upload_id)}>
              <Icon name="library" size={13} /> {job.results.every((r) => r.upload_id) ? t('In Mediathek ✓') : t('In Mediathek')}
            </button>
          )}
          {job.status === 'succeeded' && media && (
            <button type="button" className="btn small secondary" onClick={() => setSocial(true)}>
              <Icon name="social" size={13} /> {t('Social-Post')}
            </button>
          )}
          {job.status === 'succeeded' && job.capability === 'image' && (
            <button type="button" className="btn small secondary" onClick={insert} title={t('In Mediathek speichern und Link kopieren')}>
              <Icon name="email" size={13} /> {t('In E-Mail/Funnel')}
            </button>
          )}
          {job.status === 'succeeded' && job.text !== null && <Copy text={job.text} label={t('Text kopieren')} />}
          {!running && job.capability !== 'stt' && (
            <button type="button" className="btn small ghost" onClick={() => rerun(false)} title={t('Mit gleichen Einstellungen neu erzeugen')}>
              <Icon name="refresh" size={13} /> {t('Neu')}
            </button>
          )}
          {!running && media && (
            <button type="button" className="btn small ghost" onClick={() => rerun(true)} title={t('Gleicher Prompt, neuer Seed')}>
              <Icon name="shapes" size={13} /> Variation
            </button>
          )}
          {!running && (
            <button type="button" className="btn small ghost" onClick={onPrefill} title={t('Einstellungen ins Formular übernehmen')}>
              <Icon name="edit" size={13} />
            </button>
          )}
          {running ? (
            <button type="button" className="btn small ghost" onClick={async () => (await act(() => api.post(`/api/genmedia/jobs/${job.id}/cancel`, {}), t('Abgebrochen'))) && onChange()}>
              {t('Abbrechen')}
            </button>
          ) : (
            <button type="button" className="btn small ghost" aria-label={t('Löschen')} onClick={async () => confirmAsk(t('Ergebnis löschen? Kopien in der Mediathek bleiben erhalten.')) && (await act(() => api.del(`/api/genmedia/jobs/${job.id}`))) && onChange()}>
              <Icon name="trash" size={13} />
            </button>
          )}
        </div>
      </div>
      {social && <SocialModal job={job} onClose={() => setSocial(false)} onDone={onChange} />}
    </div>
  );
}

function SocialModal({ job, onClose, onDone }: { job: GenJob; onClose: () => void; onDone: () => void }) {
  const t = useT('panels');
  const s = useLoad(() => api.get<any>('/api/social'), []);
  const video = job.capability === 'video';
  const channels = (s.data?.channels ?? []).filter((c: any) => (video ? c.video : c.supported) && !c.disabled);
  const [sel, setSel] = useState<string[]>([]);
  const [text, setText] = useState(job.prompt.slice(0, 280));
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    const r = await act(() => api.post(`/api/genmedia/jobs/${job.id}/social`, { integration_ids: sel, content: text, type: 'draft' }), t('Als Entwurf im Social Planner angelegt'));
    setBusy(false);
    if (r) {
      onDone();
      onClose();
    }
  };
  return (
    <Modal
      title={t('Für Social-Post verwenden')}
      onClose={onClose}
      footer={
        <button className="btn" disabled={busy || !sel.length || !text.trim()} onClick={submit}>
          {t('Als Entwurf anlegen')}
        </button>
      }
    >
      {s.loading && !s.data ? (
        <Spinner />
      ) : !s.data?.configured ? (
        <p className="muted">{t('Der Social Planner ist noch nicht verbunden (Agentur → Integrationen).')}</p>
      ) : (
        <>
          <Field label={t('Kanäle')}>
            <div className="social-pick">
              {channels.map((c: any) => {
                const on = sel.includes(c.id);
                return (
                  <button key={c.id} type="button" className={`chip${on ? ' on' : ''}`} onClick={() => setSel(on ? sel.filter((x) => x !== c.id) : [...sel, c.id])}>
                    {c.name}
                  </button>
                );
              })}
              {!channels.length && <span className="muted small">{t('Keine passenden Kanäle verbunden.')}</span>}
            </div>
          </Field>
          <Field label={t('Text')}>
            <Textarea value={text} onChange={setText} rows={5} />
          </Field>
          <p className="muted small">{video ? t('Das Video wird in der Mediathek gespeichert und als Entwurf eingeplant – freigeben im Social Planner.') : t('Das Bild wird in der Mediathek gespeichert und als Entwurf eingeplant – freigeben im Social Planner.')}</p>
        </>
      )}
    </Modal>
  );
}

// --- custom HTTP templates ------------------------------------------------------------------------

const EXAMPLE = {
  name: 'Beispiel: Bild-API mit Auftrag + Abfrage',
  capability: 'image',
  config: {
    url: 'https://api.example.com/v1/generate',
    method: 'POST',
    headers: {},
    body: '{\n  "model": "{{model}}",\n  "input": {\n    "prompt": "{{prompt}}",\n    "aspect_ratio": "{{aspect_ratio}}",\n    "seed": "{{seed}}"\n  }\n}',
    result_path: 'output[*]',
    poll: { url: 'https://api.example.com/v1/tasks/{{response.id}}', method: 'GET', done_path: 'status', done_values: ['succeeded', 'completed'], fail_path: 'status', fail_values: ['failed'], error_path: 'error', interval_s: 5 },
  },
};

function Templates({ meta, onChange }: { meta: GenMeta | undefined; onChange: () => void }) {
  const t = useT('panels');
  const list = useLoad(() => api.get<any[]>('/api/genmedia/templates'), []);
  const [edit, setEdit] = useState<any | null>(null);
  const custom = (meta?.connections ?? []).filter((c) => !meta?.providers.some((p) => p.id === c.provider && p.id !== 'custom_http'));
  return (
    <div className="gm-templates" data-tour="gm-templates">
      <div className="card">
        <h2>{t('Jeder andere Anbieter – ohne Code')}</h2>
        <p className="muted" style={{ marginTop: 0 }}>
          {t('Eine HTTP-Vorlage beschreibt, wie HyperLevel einen Dienst aufruft: Adresse, Kopfzeilen und ein JSON-Body mit Platzhaltern wie {{prompt}}, {{aspect_ratio}}, {{image_url}} oder {{params.x}}, wo die Datei-URL in der Antwort steht und – bei asynchronen Diensten – wie der Status abgefragt wird. Den Schlüssel trägst du als Verbindung „Eigener Anbieter (HTTP)“ unter Einstellungen → KI-Anbieter (BYOK) ein.')}
        </p>
        {!custom.length && <p className="muted small">{t('Noch keine Verbindung vom Typ „Eigener Anbieter“ – Vorlagen kannst du trotzdem schon anlegen.')}</p>}
        <div className="actions">
          <button className="btn" onClick={() => setEdit({ name: '', capability: 'image', config: { method: 'POST', headers: {} } })} data-tour="gm-template-new">
            {t('+ Vorlage')}
          </button>
          <button className="btn secondary" onClick={() => setEdit(JSON.parse(JSON.stringify(EXAMPLE)))}>
            {t('Beispiel öffnen')}
          </button>
        </div>
      </div>
      {list.loading && !list.data ? (
        <Spinner />
      ) : (list.data ?? []).length ? (
        <div className="table-wrap" style={{ marginTop: 14 }}>
          <table className="t">
            <thead>
              <tr>
                <th>{t('Name')}</th>
                <th>{t('Art')}</th>
                <th>{t('Adresse')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {(list.data ?? []).map((x) => (
                <tr key={x.id}>
                  <td>{x.name}</td>
                  <td>{meta?.capabilities?.find((c) => c.id === x.capability)?.label ?? x.capability}</td>
                  <td className="mono small">{x.config.url}</td>
                  <td style={{ textAlign: 'right' }}>
                    <button className="btn small secondary" onClick={() => setEdit(x)}>
                      {t('Bearbeiten')}
                    </button>{' '}
                    <button className="btn small ghost" aria-label={t('Löschen')} onClick={async () => confirmAsk(t('Vorlage „{name}“ löschen?', { name: x.name })) && (await act(() => api.del(`/api/genmedia/templates/${x.id}`))) && (list.reload(), onChange())}>
                      <Icon name="trash" size={13} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {edit && (
        <TemplateEditor
          tpl={edit}
          onClose={() => setEdit(null)}
          onSaved={() => {
            setEdit(null);
            list.reload();
            onChange();
          }}
        />
      )}
    </div>
  );
}

function TemplateEditor({ tpl, onClose, onSaved }: { tpl: any; onClose: () => void; onSaved: () => void }) {
  const t = useT('panels');
  const [item, setItem] = useState<any>(() => ({ ...tpl, config: { ...tpl.config, headers_text: JSON.stringify(tpl.config.headers ?? {}, null, 2), poll: tpl.config.poll ? { ...tpl.config.poll, done_values: (tpl.config.poll.done_values ?? []).join(', '), fail_values: (tpl.config.poll.fail_values ?? []).join(', ') } : null } }));
  const c = item.config;
  const setC = (p: any) => setItem({ ...item, config: { ...c, ...p } });
  const setP = (p: any) => setC({ poll: { ...(c.poll ?? {}), ...p } });
  const caps: [string, string][] = [['image', t('Bild')], ['video', t('Video')], ['audio_tts', t('Text in Sprache')], ['audio_music', t('Musik & Sound')], ['stt', t('Sprache in Text')]];
  const save = async () => {
    let headers: any = {};
    try {
      headers = c.headers_text?.trim() ? JSON.parse(c.headers_text) : {};
    } catch {
      return void act(() => Promise.reject(new Error(t('Kopfzeilen: kein gültiges JSON'))));
    }
    const { headers_text: _h, ...rest } = c;
    const config = { ...rest, headers, poll: c.poll?.url ? c.poll : undefined };
    const body = { name: item.name, capability: item.capability, config };
    const r = await act(() => (item.id ? api.put(`/api/genmedia/templates/${item.id}`, body) : api.post('/api/genmedia/templates', body)), t('Vorlage gespeichert'));
    if (r) onSaved();
  };
  const polling = useMemo(() => !!c.poll, [c.poll]);
  return (
    <Modal title={item.id ? t('Vorlage bearbeiten') : t('Neue HTTP-Vorlage')} onClose={onClose} wide footer={<button className="btn" onClick={save}>{t('Speichern')}</button>}>
      <div className="grid2">
        <Field label={t('Name')}>
          <Input value={item.name} onChange={(v) => setItem({ ...item, name: v })} placeholder={t('z. B. ComfyUI im Büro')} />
        </Field>
        <Field label={t('Art')}>
          <Select value={item.capability} onChange={(v) => setItem({ ...item, capability: v })} options={caps} />
        </Field>
      </div>
      <div className="grid2">
        <Field label={t('Adresse')} hint={t('https://… oder /pfad (ab Basis-Adresse der Verbindung); {{api_key}} erlaubt')}>
          <Input value={c.url} onChange={(v) => setC({ url: v })} placeholder="https://api.example.com/v1/generate" />
        </Field>
        <Field label={t('Methode')}>
          <Select value={c.method ?? 'POST'} onChange={(v) => setC({ method: v })} options={['POST', 'GET', 'PUT']} />
        </Field>
      </div>
      <Field label={t('Kopfzeilen (JSON)')} hint={t('Der Schlüssel kommt aus der Verbindung; hier nur Zusätzliches')}>
        <Textarea className="mono" rows={3} value={c.headers_text} onChange={(v) => setC({ headers_text: v })} />
      </Field>
      <Field label={t('JSON-Body')} hint={t('Platzhalter: {{prompt}} {{negative_prompt}} {{aspect_ratio}} {{duration}} {{seed}} {{voice}} {{language}} {{model}} {{image_url}} {{audio_url}} {{params.feld}}')}>
        <Textarea className="mono" rows={7} value={c.body} onChange={(v) => setC({ body: v })} placeholder={'{ "prompt": "{{prompt}}" }'} />
      </Field>
      <div className="grid3">
        <Field label={t('Ergebnis-Pfad')} hint={t('z. B. images[0].url oder output[*]')}>
          <Input value={c.result_path} onChange={(v) => setC({ result_path: v })} />
        </Field>
        <Field label={t('Ergebnis ist')}>
          <Select value={c.result_type ?? 'url'} onChange={(v) => setC({ result_type: v })} options={[['url', t('eine URL')], ['base64', t('Base64-Daten')]]} />
        </Field>
        <Field label={t('Text-Pfad (Transkription)')}>
          <Input value={c.text_path} onChange={(v) => setC({ text_path: v })} placeholder="text" />
        </Field>
      </div>
      <Check checked={polling} onChange={(v) => setC({ poll: v ? { method: 'GET', interval_s: 5, done_values: 'succeeded' } : null })} label={t('Asynchron: Status abfragen, bis das Ergebnis fertig ist')} />
      {c.poll && (
        <div className="gm-poll">
          <Field label={t('Abfrage-Adresse')} hint={t('mit Werten aus der ersten Antwort, z. B. https://api.example.com/v1/tasks/{{response.id}}')}>
            <Input value={c.poll.url} onChange={(v) => setP({ url: v })} />
          </Field>
          <div className="grid3">
            <Field label={t('Status-Pfad')}>
              <Input value={c.poll.done_path} onChange={(v) => setP({ done_path: v })} placeholder="status" />
            </Field>
            <Field label={t('Fertig, wenn …')} hint={t('Werte mit Komma')}>
              <Input value={c.poll.done_values} onChange={(v) => setP({ done_values: v })} placeholder="succeeded, completed" />
            </Field>
            <Field label={t('Intervall (s)')}>
              <Input type="number" min={2} max={120} value={c.poll.interval_s} onChange={(v) => setP({ interval_s: Number(v) })} />
            </Field>
            <Field label={t('Fehler-Pfad')}>
              <Input value={c.poll.fail_path} onChange={(v) => setP({ fail_path: v })} placeholder="status" />
            </Field>
            <Field label={t('Fehler, wenn …')}>
              <Input value={c.poll.fail_values} onChange={(v) => setP({ fail_values: v })} placeholder="failed" />
            </Field>
            <Field label={t('Fehlermeldung-Pfad')}>
              <Input value={c.poll.error_path} onChange={(v) => setP({ error_path: v })} placeholder="error" />
            </Field>
          </div>
          <Field label={t('Ergebnis-Pfad in der Abfrage (optional)')}>
            <Input value={c.poll.result_path} onChange={(v) => setP({ result_path: v })} placeholder={t('wie oben')} />
          </Field>
        </div>
      )}
    </Modal>
  );
}
