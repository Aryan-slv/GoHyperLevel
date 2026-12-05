/**
 * Call entries in conversations that were saved in German (before telephony wrote English). Translated when shown; the
 * stored rows stay as they are. Only the app's own fixed wording is matched – a transcription is never touched.
 */
import { englishCustomers } from '../core/time.js';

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

export function shownMessage<T extends Record<string, any>>(m: T): T {
  if (!englishCustomers() || m.channel !== 'call') return m;
  return { ...m, subject: callSubject(String(m.subject ?? '')), body: callBody(String(m.body ?? '')), source: m.source === 'Telefon' ? 'Phone' : m.source };
}

/** The preview line of the conversation list. */
export const shownPreview = <T extends Record<string, any>>(v: T): T => (englishCustomers() && v.last_message ? { ...v, last_message: callSubject(String(v.last_message)) } : v);
