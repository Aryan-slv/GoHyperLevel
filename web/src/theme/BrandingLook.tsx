import { useEffect, useState, type ReactNode } from 'react';
import {
  DENSITIES,
  DEPT_LEVELS,
  DEPT_PALETTES,
  FONT_SIZES,
  ICON_PACKS,
  LOCK_KEYS,
  LOCK_LABELS,
  MODES,
  MODULE_SECTIONS,
  PREF_KEYS,
  PROFILES,
  SIDEBAR_MODES,
  BACKDROPS,
  BORDERS,
  HEADER_STYLES,
  RADII,
  SHADOWS,
  SIDE_STYLES,
  STYLE_KEYS,
  SURFACES,
  TYPEFACES,
  hiddenForProfile,
  type LockKey,
  type Locks,
  type Prefs,
} from '../../../server/services/appearance-model';
import { api } from '../api';
import type { Branding } from '../session';
import { Check, Field, Input, Select, Spinner, act, useLoad } from '../ui';
import { THEME_LIST, themeById } from './themes';
import { isHex } from './color';
import { PRODUCT_ICON } from './brand-icon';
import { BACKDROP_LABEL, BORDER_LABEL, HEADER_LABEL, LOOK_PRESETS, RADIUS_LABEL, SHADOW_LABEL, SIDE_STYLE_LABEL, SURFACE_LABEL, TYPEFACE_LABEL } from './look-presets';
import { uploadBackdrop } from './LookStyle';
import { tr, useT } from '../i18n';

/**
 * Agentur → White-Label, the look part: logos (light/dark), the square mark for the narrow sidebar, favicon,
 * app name next to the logo – and the agency's default look for its logins with a lock per group
 * ("Nutzer dürfen … ändern"). For a client (locationId) every field falls back to the agency's value.
 */

type LogoKey = 'logo_url' | 'logo_dark_url' | 'mark_url' | 'mark_dark_url' | 'favicon_url';
const SLOTS: { key: LogoKey; title: string; hint: string; on: 'light' | 'dark'; accept: string }[] = [
  { key: 'logo_url', title: 'Logo', hint: 'Breites Logo für die Seitenleiste (PNG, SVG, WebP).', on: 'light', accept: 'image/png,image/svg+xml,image/webp,image/jpeg' },
  { key: 'logo_dark_url', title: 'Logo für dunkle Seitenleisten', hint: 'Zum Beispiel die weiße Version. Fehlt es, gilt das Logo oben.', on: 'dark', accept: 'image/png,image/svg+xml,image/webp,image/jpeg' },
  { key: 'mark_url', title: 'Zeichen (quadratisch)', hint: 'Für die schmale Seitenleiste mit nur Symbolen – am besten 128 × 128.', on: 'light', accept: 'image/png,image/svg+xml,image/webp,image/jpeg' },
  { key: 'mark_dark_url', title: 'Zeichen für dunkle Seitenleisten', hint: 'Fehlt es, gilt das Zeichen oben.', on: 'dark', accept: 'image/png,image/svg+xml,image/webp,image/jpeg' },
  { key: 'favicon_url', title: 'Favicon', hint: 'Symbol im Browser-Tab (PNG, SVG, WebP). Ohne Favicon dient das Zeichen.', on: 'light', accept: 'image/png,image/svg+xml,image/webp' },
];

const readAsDataUrl = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result));
    fr.onerror = () => reject(fr.error);
    fr.readAsDataURL(file);
  });

/** The logo slots of the branding form (uploads go through the checked logo endpoint: no scripts in SVG). */
export function LogoSet({ v, fb, set, client }: { v: Branding; fb: Partial<Branding>; set: (p: Partial<Branding>) => void; client: boolean }) {
  const t = useT('panels');
  const upload = async (file: File, key: LogoKey) => {
    const data = await readAsDataUrl(file);
    const res = await act(() => api.post('/api/agency/branding/logo', { name: file.name, data }));
    if (res) set({ [key]: res.url });
  };
  return (
    <div data-tour="branding-logos">
      <div className="ap-logo-grid">
        {SLOTS.map((s) => {
          const own = v[s.key];
          const shown = own || (client ? fb[s.key] : '') || '';
          const title = t(s.title);
          return (
            <div key={s.key} className="ap-logo-slot">
              <h3>{title}</h3>
              <div className={`ap-logo-stage ${s.on}`}>{shown ? <img src={shown} alt="" /> : <span className="small" style={{ opacity: 0.6 }}>{t('kein Bild')}</span>}</div>
              <input type="file" accept={s.accept} aria-label={t('{title} hochladen', { title })} onChange={(e) => e.target.files?.[0] && upload(e.target.files[0], s.key)} />
              <Input value={own} onChange={(x) => set({ [s.key]: x })} placeholder={t('oder Adresse https://…')} aria-label={t('{title}: Adresse', { title })} />
              <div className="muted small">
                {t(s.hint)}
                {client && !own && fb[s.key] ? ` (${t('Agentur-Bild')})` : ''}
              </div>
              {own && (
                <button className="btn small secondary" onClick={() => set({ [s.key]: '' })}>
                  {client ? t('Agentur-Bild verwenden') : t('Entfernen')}
                </button>
              )}
            </div>
          );
        })}
      </div>
      <Field label={t('Name neben dem Logo')} hint={t('Wird die App-Bezeichnung neben dem Logo angezeigt?')}>
        <Select
          value={v.show_name ?? ''}
          onChange={(x) => set({ show_name: x })}
          options={[
            ...(client ? [['', t('Wie die Agentur')] as [string, string]] : []),
            [client ? 'yes' : '', t('Anzeigen')],
            ['no', t('Nicht anzeigen (nur das Logo)')],
          ]}
        />
      </Field>
    </div>
  );
}

/** Live mock of the sidebar (full and narrow) with the logos and the name as they will appear. */
export function LogoPreview({ shown }: { shown: Branding }) {
  const t = useT('panels');
  const name = shown.name || 'HyperLevel';
  const wide = shown.logo_dark_url || shown.logo_url;
  const mark = shown.mark_dark_url || shown.mark_url;
  // No logo yet: the HyperLevel icon, as in the real sidebar (never an initial).
  const icon = <img src={PRODUCT_ICON} alt="" style={{ width: 24, height: 24, flex: 'none' }} />;
  return (
    <div className="row" style={{ alignItems: 'flex-start', gap: 12 }} data-tour="branding-live">
      <div className="ap-live" style={{ flex: '1 1 180px', gridTemplateColumns: '120px 1fr' }} aria-label={t('Vorschau der Seitenleiste')}>
        <div className="ap-live-side" style={{ alignItems: 'flex-start' }}>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center', fontWeight: 700, fontSize: 13, minWidth: 0 }}>
            {wide ? <img src={wide} alt="" style={{ height: 22, width: 'auto', maxWidth: 84, flex: 'none' }} /> : mark ? <img src={mark} alt="" style={{ width: 24, height: 24, flex: 'none' }} /> : icon}
            {shown.show_name !== 'no' && <span style={{ background: 'none', width: 'auto', height: 'auto', display: 'inline', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'inherit' }}>{name}</span>}
          </div>
          <i style={{ width: 80 }} />
          <i style={{ width: 64 }} />
          <i style={{ width: 72 }} />
        </div>
        <div className="ap-live-main">
          <b>Dashboard</b>
          <button className="btn small" type="button">
            {t('Aktion')}
          </button>
        </div>
      </div>
      <div className="ap-live" style={{ flex: '0 0 96px', gridTemplateColumns: '48px 1fr', height: 150 }} aria-label={t('Vorschau der schmalen Seitenleiste')}>
        <div className="ap-live-side">{mark || wide ? <img src={mark || wide} alt="" style={{ width: 28, height: 28, flex: 'none', objectFit: mark ? 'contain' : 'cover', objectPosition: 'left' }} /> : icon}<i style={{ width: 22 }} /><i style={{ width: 22 }} /><i style={{ width: 22 }} /></div>
        <div className="ap-live-main" />
      </div>
    </div>
  );
}

type Defaults = Partial<Prefs>;
interface Draft {
  defaults: Defaults;
  locks: Locks;
}

export function BrandingLook({ locationId }: { locationId?: string }) {
  const t = useT('panels');
  const tLook = useT('look');
  const url = locationId ? `/api/agency/locations/${locationId}/branding/look` : '/api/agency/branding/look';
  const look = useLoad<{ defaults: Defaults; locks: Locks; agency?: Draft }>(() => api.get(url), [url]);
  const [draft, setDraft] = useState<Draft | null>(null);
  useEffect(() => {
    if (look.data) setDraft({ defaults: { ...look.data.defaults }, locks: { ...look.data.locks } });
  }, [look.data]);
  if (!draft || !look.data) return <Spinner />;
  const client = !!locationId;
  const inherited = look.data.agency?.defaults ?? {};
  const setD = <K extends keyof Prefs>(k: K, v: Prefs[K] | undefined) => setDraft((d) => (d ? { ...d, defaults: { ...d.defaults, [k]: v } } : d));
  const unset = client ? t('wie Agentur') : t('nicht vorgegeben');
  const sel = <K extends 'theme' | 'mode' | 'dept' | 'dept_palette' | 'sidebar' | 'icons' | 'density' | 'font' | (typeof STYLE_KEYS)[number]>(k: K, options: [string, string][]) => (
    <Select value={(draft.defaults[k] as string) ?? ''} onChange={(x) => setD(k, (x || undefined) as Prefs[K] | undefined)} options={[['', `– ${unset}${client && inherited[k] ? `: ${options.find((o) => o[0] === inherited[k])?.[1] ?? ''}` : ''} –`], ...options]} />
  );
  const lockState = (k: LockKey): string => (draft.locks[k] === undefined ? '' : draft.locks[k] ? 'lock' : 'free');
  const lockControl = (k: LockKey) =>
    client ? (
      <Select value={lockState(k)} onChange={(x) => setDraft((d) => d && { ...d, locks: { ...d.locks, [k]: x === '' ? undefined : x === 'lock' } })} options={[['', t('Wie Agentur')], ['free', t('Nutzer dürfen ändern')], ['lock', t('Festgelegt')]]} />
    ) : (
      <Check checked={!draft.locks[k]} onChange={(v) => setDraft((d) => d && { ...d, locks: { ...d.locks, [k]: !v } })} label={t('Nutzer dürfen {group} ändern', { group: t(LOCK_LABELS[k]) })} />
    );
  const row = (k: LockKey, content: ReactNode) => (
    <div className="card" style={{ marginBottom: 10 }} key={k} data-tour={`look-${k}`}>
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
        <h3>{t(LOCK_LABELS[k])}</h3>
        <div style={{ minWidth: 220 }}>{lockControl(k)}</div>
      </div>
      {content}
    </div>
  );
  const accent = draft.defaults.accent;
  const hidden = new Set(draft.defaults.hidden ?? []);
  const save = async () => {
    const defaults = Object.fromEntries(PREF_KEYS.filter((k) => k !== 'asked').map((k) => [k, draft.defaults[k] === undefined ? null : draft.defaults[k]]));
    const locks = Object.fromEntries(LOCK_KEYS.map((k) => [k, draft.locks[k] === undefined ? (client ? null : false) : draft.locks[k]]));
    const r = await act(() => api.patch(url, { defaults, locks }), t('Darstellung gespeichert'));
    if (r) look.setData(r);
  };
  return (
    <div className="card" data-tour="branding-look" style={{ marginTop: 14 }}>
      <h2>{client ? t('Darstellung für diesen Kunden') : t('Standard-Darstellung der Logins')}</h2>
      <p className="muted small">
        {t('Was neue Nutzer sehen, bis sie selbst etwas wählen. Mit „festgelegt“ können Kunden-Logins diese Gruppe nicht ändern; Agentur-Admins sind nie gesperrt.')} {client ? t('Leere Felder gelten wie bei der Agentur.') : ''}
      </p>
      {row(
        'theme',
        <div className="grid2">
          <Field label="Theme">{sel('theme', THEME_LIST.map((th) => [th.id, th.name]))}</Field>
          <Field label={t('Hell / Dunkel')}>{sel('mode', MODES.map((m) => [m, m === 'light' ? t('Hell') : m === 'dark' ? t('Dunkel') : t('Wie das System')]))}</Field>
        </div>,
      )}
      {row(
        'accent',
        <Field label={t('Akzentfarbe')} hint={accent ? undefined : client ? t('Ohne Vorgabe gilt die Farbe der Agentur.') : t('Ohne Vorgabe gilt die Markenfarbe oben (Standard-Theme) bzw. die des gewählten Themes.')}>
          <div className="actions">
            <input type="color" value={isHex(accent) ? accent : themeById(draft.defaults.theme ?? inherited.theme ?? 'gohigh').light.accent} onChange={(e) => setD('accent', e.target.value)} aria-label={t('Standard-Akzentfarbe')} style={{ width: 54 }} />
            {accent && (
              <button className="btn small secondary" onClick={() => setD('accent', undefined)}>
                {t('Keine Vorgabe')}
              </button>
            )}
          </div>
        </Field>,
      )}
      {row(
        'dept',
        <div className="grid3">
          <Field label={t('Intensität')}>{sel('dept', DEPT_LEVELS.map((l) => [l, t(({ off: 'Aus', subtle: 'Dezent', clear: 'Klar', vibrant: 'Vibrant' } as Record<string, string>)[l]!)]) )}</Field>
          <Field label={t('Palette')}>{sel('dept_palette', DEPT_PALETTES.map((p) => [p, t(({ harmonic: 'Harmonisch', rainbow: 'Regenbogen', muted: 'Gedeckt' } as Record<string, string>)[p]!)]) )}</Field>
          <Field label={t('In Bereichsfarbe tönen')}>
            <Select value={draft.defaults.dept_tint === undefined ? '' : draft.defaults.dept_tint ? '1' : '0'} onChange={(x) => setD('dept_tint', x === '' ? undefined : x === '1')} options={[['', `– ${unset} –`], ['1', t('Ja')], ['0', t('Nein')]]} />
          </Field>
        </div>,
      )}
      {row('sidebar', <Field label={t('Seitenleiste')}>{sel('sidebar', SIDEBAR_MODES.map((m) => [m, m === 'full' ? t('Voll') : t('Nur Symbole')]))}</Field>)}
      {row('icons', <Field label={t('Icon-Pack')}>{sel('icons', ICON_PACKS.map((p) => [p, t(({ line: 'Linien', fine: 'Fein', bold: 'Kräftig', square: 'Eckig', duotone: 'Duotone', solid: 'Gefüllt' } as Record<string, string>)[p]!)]) )}</Field>)}
      {row(
        'density',
        <div className="grid2">
          <Field label={t('Dichte')}>{sel('density', DENSITIES.map((d) => [d, t(({ compact: 'Kompakt', normal: 'Normal', comfortable: 'Komfortabel' } as Record<string, string>)[d]!)]) )}</Field>
          <Field label={t('Schriftgröße')}>{sel('font', FONT_SIZES.map((f) => [f, t(({ small: 'Klein', normal: 'Normal', large: 'Groß', xlarge: 'Sehr groß' } as Record<string, string>)[f]!)]) )}</Field>
        </div>,
      )}
      {row(
        'style',
        <>
          <Field label={t('Voreinstellung')} hint={t('Füllt alle Felder darunter; danach einzeln anpassen.')}>
            <Select
              value={LOOK_PRESETS.find((pr) => STYLE_KEYS.every((k) => draft.defaults[k] === pr.style[k]))?.id ?? ''}
              onChange={(x) => {
                const pr = LOOK_PRESETS.find((y) => y.id === x);
                setDraft((d) => d && { ...d, defaults: { ...d.defaults, ...Object.fromEntries(STYLE_KEYS.map((k) => [k, pr ? pr.style[k] : undefined])) } });
              }}
              options={[['', `– ${unset} / ${t('eigene Mischung')} –`], ...LOOK_PRESETS.map((pr) => [pr.id, tLook(pr.name)] as [string, string])]}
            />
          </Field>
          <div className="grid3">
            <Field label={tLook('Fensterstil')}>{sel('surface', SURFACES.map((v) => [v, tLook(SURFACE_LABEL[v][0])]))}</Field>
            <Field label={tLook('Ecken')}>{sel('radius', RADII.map((v) => [v, tLook(RADIUS_LABEL[v])]))}</Field>
            <Field label={tLook('Schatten')}>{sel('shadow', SHADOWS.map((v) => [v, tLook(SHADOW_LABEL[v])]))}</Field>
            <Field label={tLook('Rahmen')}>{sel('border', BORDERS.map((v) => [v, tLook(BORDER_LABEL[v])]))}</Field>
            <Field label={tLook('Schriftart')}>{sel('typeface', TYPEFACES.map((v) => [v, tLook(TYPEFACE_LABEL[v])]))}</Field>
            <Field label={tLook('Seitenleiste')}>{sel('side_style', SIDE_STYLES.map((v) => [v, tLook(SIDE_STYLE_LABEL[v][0])]))}</Field>
            <Field label={tLook('Kopfzeile')}>{sel('header', HEADER_STYLES.map((v) => [v, tLook(HEADER_LABEL[v][0])]))}</Field>
            <Field label={tLook('Hintergrund')}>{sel('backdrop', BACKDROPS.map((v) => [v, tLook(BACKDROP_LABEL[v])]))}</Field>
          </div>
          <Field label={t('Eigenes Hintergrundbild')} hint={t('Gilt, wenn als Hintergrund „Eigenes Bild“ gewählt ist. Es wird so abgeschwächt, dass Schrift lesbar bleibt.')}>
            <div className="actions">
              {draft.defaults.backdrop_image && <span className="lk-thumb" style={{ backgroundImage: `url("${draft.defaults.backdrop_image}")` }} aria-hidden="true" />}
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp"
                aria-label={t('Hintergrundbild hochladen')}
                style={{ width: 'auto' }}
                onChange={async (e) => {
                  const f = e.target.files?.[0];
                  e.target.value = '';
                  const url = f && (await uploadBackdrop(f, tr('look')));
                  if (url) setDraft((d) => d && { ...d, defaults: { ...d.defaults, backdrop_image: url, backdrop: 'image' } });
                }}
              />
              {draft.defaults.backdrop_image && (
                <button className="btn small secondary" onClick={() => setD('backdrop_image', undefined)}>
                  {tLook('Bild entfernen')}
                </button>
              )}
            </div>
          </Field>
        </>,
      )}
      {row(
        'modules',
        <>
          <p className="muted small">{t('Ausgeblendete Bereiche verschwinden aus Menü, Suche, Strg K und Dashboard der Logins. Das ist nur eine Ansicht – die Berechtigungen (Einstellungen → Team) bleiben unverändert.')}</p>
          <Field label={t('Starter-Profil')}>
            <Select
              value={draft.defaults.profile ?? ''}
              onChange={(x) => setDraft((d) => d && { ...d, defaults: { ...d.defaults, profile: x || undefined, hidden: x ? hiddenForProfile(x) : undefined } })}
              options={[['', `– ${unset} –`], ...PROFILES.map((p) => [p.id, t(p.label)] as [string, string])]}
            />
          </Field>
          <details>
            <summary>{t('Einzeln wählen ({n} ausgeblendet)', { n: hidden.size })}</summary>
            {MODULE_SECTIONS.map((s) => (
              <div key={s.id} className="ap-mod-sec">
                <h3>{t(s.label)}</h3>
                <div className="ap-mods">
                  {s.modules.map(([id, label]) => (
                    <Check
                      key={id}
                      checked={!hidden.has(id)}
                      onChange={(v) => {
                        const next = new Set(hidden);
                        if (v) next.delete(id);
                        else next.add(id);
                        setDraft((d) => d && { ...d, defaults: { ...d.defaults, hidden: [...next], profile: undefined } });
                      }}
                      label={t(label)}
                    />
                  ))}
                </div>
              </div>
            ))}
          </details>
        </>,
      )}
      <p>
        <button className="btn" onClick={save} data-tour="branding-look-save">
          {t('Darstellung speichern')}
        </button>
      </p>
    </div>
  );
}
