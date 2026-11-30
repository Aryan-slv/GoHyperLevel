import { useEffect, useRef, type ReactNode } from 'react';
import { useT } from '../i18n';
import { Badge, Modal } from '../ui';

/** Shared pieces of the ads manager pages: types, labels and a modal that gives focus back when it closes. */

type T = ReturnType<typeof useT>;
export type Platform = 'meta' | 'google';
export const PLATFORM_LABEL: Record<Platform, string> = { meta: 'Meta', google: 'Google' };
export const getPlatformFull = (t: T): Record<Platform, string> => ({ meta: t('Meta (Facebook & Instagram)'), google: t('Google Ads') });

export const getGoals = (t: T): [string, string, string][] => [
  ['leads', t('Leads gewinnen'), t('Kontaktanfragen: Sofortformular bei Meta, Suchanzeigen bei Google')],
  ['traffic', t('Website-Besucher'), t('Menschen auf eine Seite bringen (Funnel, Website)')],
  ['conversions', t('Conversions'), t('Verkäufe oder Anmeldungen – braucht Pixel bzw. Conversion-Erfassung')],
  ['reach', t('Reichweite'), t('Möglichst viele Menschen erreichen (nur Meta)')],
];

export const getCtas = (t: T): [string, string][] => [
  ['LEARN_MORE', t('Mehr dazu')],
  ['SIGN_UP', t('Registrieren')],
  ['CONTACT_US', t('Kontakt')],
  ['GET_QUOTE', t('Angebot einholen')],
  ['APPLY_NOW', t('Jetzt bewerben')],
  ['DOWNLOAD', t('Herunterladen')],
  ['SUBSCRIBE', t('Abonnieren')],
  ['BOOK_TRAVEL', t('Jetzt buchen')],
  ['SHOP_NOW', t('Jetzt kaufen')],
  ['ORDER_NOW', t('Jetzt bestellen')],
  ['GET_OFFER', t('Angebot sichern')],
];

export const getStatus = (t: T): Record<string, [string, 'gray' | 'green' | 'red' | 'blue' | 'yellow' | 'purple']> => ({
  draft: [t('Entwurf'), 'gray'],
  publishing: [t('Wird angelegt …'), 'blue'],
  paused: [t('Pausiert'), 'yellow'],
  active: [t('Aktiv'), 'green'],
  error: [t('Fehler'), 'red'],
  ended: [t('Beendet'), 'gray'],
  deleted: [t('Gelöscht'), 'gray'],
  other: [t('Unbekannt'), 'gray'],
});

export function StatusBadge({ status }: { status: string }) {
  const t = useT('panels');
  const map = getStatus(t);
  const [label, tone] = map[status] ?? map.other;
  return <Badge tone={tone}>{label}</Badge>;
}

export function PlatformBadge({ platform }: { platform: string }) {
  return <Badge tone={platform === 'meta' ? 'blue' : 'purple'}>{PLATFORM_LABEL[platform as Platform] ?? platform}</Badge>;
}

export interface Spec {
  platform: Platform;
  kind: string;
  name: string;
  goal: string;
  budget: { type: 'daily' | 'lifetime'; amount_cents: number };
  schedule: { start?: string; end?: string };
  audience: {
    countries?: string[];
    locations?: { type: string; key: string; name: string; country?: string; radius?: number }[];
    age_min?: number;
    age_max?: number;
    genders?: string[];
    interests?: { id: string; name: string }[];
    audience_ids?: string[];
    exclude_audience_ids?: string[];
    keywords?: { text: string; match: string }[];
    negative_keywords?: string[];
    languages?: string[];
  };
  creative: {
    media?: { upload_id: string; role?: string }[];
    primary_text?: string;
    headline?: string;
    description?: string;
    cta?: string;
    link?: { funnel_id?: string; page_id?: string; url?: string };
    utm?: boolean;
    headlines?: string[];
    long_headlines?: string[];
    descriptions?: string[];
    business_name?: string;
    path1?: string;
    path2?: string;
  };
  lead_form_id?: string;
  conversion_event?: string;
  dsa?: { beneficiary?: string; payor?: string };
}

export const emptySpec = (platform: Platform = 'meta'): Spec => ({
  platform,
  kind: platform === 'meta' ? 'lead_form' : 'search',
  name: '',
  goal: 'leads',
  budget: { type: 'daily', amount_cents: 2000 },
  schedule: {},
  audience: platform === 'meta' ? { countries: ['DE'], age_min: 18, age_max: 65 } : { languages: ['de'] },
  creative: { utm: true, cta: platform === 'meta' ? 'LEARN_MORE' : undefined },
});

export interface Review {
  platform: Platform;
  account: string;
  status_after: 'paused';
  headline: string;
  rows: { label: string; value: string }[];
  preview: { primary_text?: string; headline?: string; description?: string; cta?: string; link?: string; example_link?: string; media: string[]; headlines?: string[]; descriptions?: string[] };
  errors: string[];
  warnings: string[];
  ready: boolean;
  hash: string;
  note: string;
}

/**
 * A modal that gives focus back to what opened it when it closes (✕, Esc or after the action) – keyboard users land
 * where they were. The ✕ in the corner and Esc come from the shared Modal.
 */
export function AdsModal({ title, onClose, children, wide, footer }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean; footer?: ReactNode }) {
  const opener = useRef<HTMLElement | null>(null);
  if (opener.current === null && typeof document !== 'undefined') opener.current = document.activeElement as HTMLElement | null;
  useEffect(() => {
    const el = opener.current;
    return () => {
      // After the modal is gone, the opener (or the page) gets the focus back.
      setTimeout(() => (el && document.contains(el) ? el.focus?.() : undefined), 0);
    };
  }, []);
  return (
    <Modal title={title} onClose={onClose} wide={wide} footer={footer}>
      {children}
    </Modal>
  );
}

/** €-input: shows euros, hands out cents. */
export const toCents = (v: string) => {
  const n = Number(String(v).replace(',', '.'));
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) : 0;
};
export const fromCents = (c: number | undefined | null) => (c ? String(Math.round(c) / 100).replace('.', ',') : '');
