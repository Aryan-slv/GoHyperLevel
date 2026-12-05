/**
 * What the app itself wrote into conversations in German (call entries, confirmations, reminders, surveys), shown in
 * English. Translated when shown; the stored rows stay as they are. Customer messages, own texts and transcriptions are
 * never touched.
 */
import { englishCustomers } from '../core/time.js';
import { translateHtml, translateText } from './public-en.js';

const SUBJECTS: Record<string, string> = {
  'Verpasster Anruf': 'Missed call', 'Anruf läuft': 'Call in progress', 'Besetzt': 'Busy', 'Nicht erreicht': 'No answer', 'Anruf fehlgeschlagen': 'Call failed',
  'Anruf abgebrochen': 'Call canceled', 'Eingehender Anruf': 'Incoming call', 'Ausgehender Anruf': 'Outgoing call',
};
const TAILS: Record<string, string> = {
  ' (außerhalb der Geschäftszeiten)': ' (outside business hours)', ': du hast nicht abgenommen': ': you did not answer', ': keine Antwort': ': no answer', ': besetzt': ': busy',
  ' fehlgeschlagen': ' failed', ' abgebrochen': ' canceled', ' · aufgezeichnet': ' · recorded', ' – dein Telefon klingelt zuerst': ' – your phone rings first',
};
const HEADS: Record<string, string> = { 'Verpasster Anruf': 'Missed call', Anruf: 'Call', Verbinde: 'Connecting', Voicemail: 'Voicemail' };
const BODY = new RegExp(`^(Verpasster Anruf|Anruf|Verbinde|Voicemail) (von|an) ([^\\n]{1,80}?)(${Object.keys(TAILS).map((t) => t.replace(/[()]/g, '\\$&')).join('|')})?$`);

export function callSubject(s: string): string {
  const timed = /^(Eingehender|Ausgehender) Anruf( \([\d:]+\))$/.exec(s);
  return timed ? `${timed[1] === 'Eingehender' ? 'Incoming' : 'Outgoing'} call${timed[2]}` : (SUBJECTS[s] ?? s);
}

export const callBody = (s: string) =>
  s.replace(BODY, (_all, head: string, dir: string, who: string, tail?: string) => `${HEADS[head]} ${dir === 'von' ? 'from' : 'to'} ${who === 'unbekannter Number' ? 'unknown number' : who}${tail ? TAILS[tail] : ''}`);

// the senders that fill a message from the app's own template; typed replies, campaigns and workflows are the user's words
const APP_SOURCES: Record<string, string> = {
  Terminbestätigung: 'Appointment confirmation', Terminerinnerung: 'Appointment reminder', Bewertungsanfrage: 'Review request', 'Webinar-Bestätigung': 'Webinar confirmation',
  'Zufriedenheit (CSAT)': 'Satisfaction (CSAT)', Rechnung: 'Invoice', Angebot: 'Quote',
};
const WEEKDAYS: Record<string, string> = { Mo: 'Mon', Di: 'Tue', Mi: 'Wed', Do: 'Thu', Fr: 'Fri', Sa: 'Sat', So: 'Sun' };
const appText = (s: string) => (/<\w+[^>]*>/.test(s) ? translateHtml(s) : translateText(s)).replace(/\b(Mo|Di|Mi|Do|Fr|Sa|So)\., (?=\d)/g, (_all, d: string) => `${WEEKDAYS[d]}, `);

export function shownMessage<T extends Record<string, any>>(m: T): T {
  if (!englishCustomers()) return m;
  if (m.channel === 'call') return { ...m, subject: callSubject(String(m.subject ?? '')), body: callBody(String(m.body ?? '')), source: m.source === 'Telefon' ? 'Phone' : m.source };
  const source = m.direction === 'in' ? undefined : APP_SOURCES[m.source];
  return source ? { ...m, subject: appText(String(m.subject ?? '')), body: appText(String(m.body ?? '')), source } : m;
}

const flat = (s: unknown) => String(s ?? '').replace(/\s+/g, ' ').trim();

/** The preview line of the conversation list: a cut of the last message's text or subject, so it is cut again from the English one. */
export function shownPreview<T extends Record<string, any>>(v: T, last?: Record<string, any>): T {
  if (!englishCustomers() || !v.last_message) return v;
  const preview = flat(v.last_message);
  const shown = last && shownMessage(last);
  const part = shown && shown !== last ? (['body', 'subject'] as const).find((k) => flat(last[k]).startsWith(preview)) : undefined;
  return { ...v, last_message: part ? flat(shown![part]).slice(0, 140) : callSubject(String(v.last_message)) };
}
