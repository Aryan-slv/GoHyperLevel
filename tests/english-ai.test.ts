import { afterEach, describe, expect, it } from 'vitest';
import { setDateLocale, withReplyLanguage } from '../server/core/time';
import { translateHtml, translateText } from '../server/i18n/public-en';
import { builtInMail, SYSTEM_MAILS } from '../server/modules/system-mails';
import { calendarDefaults } from '../server/modules/calendars';
import { FOLLOWUP_EN, NOSHOW_EN, RENTAL_EN, SMS_REMINDER_EN } from '../server/i18n/calendar-defaults-en';
import { rangeText } from '../server/services/rentals-model';
import { shownMessage, shownPreview } from '../server/i18n/calls-en';
import { BASE_INSTRUCTIONS } from '../server/services/ai-context';
import { buildBody } from '../server/services/anthropic';
import { say } from '../server/services/twilio';
import { defaultVoiceSettings, sayWith, withVoiceDefaults } from '../server/services/voice-ai';
// @ts-expect-error – plain .mjs script without type declarations
import { looksGerman } from '../scripts/german-words.mjs';

describe('AI replies on an English install', () => {
  afterEach(() => setDateLocale('de'));

  it('tells every model to answer in English, and leaves a German install alone', () => {
    const req = { model: 'm', maxTokens: 10, system: [{ text: 'Du bist ein Assistent.' }], messages: [] } as any;
    expect(withReplyLanguage('x')).toBe('x');
    expect(JSON.stringify(buildBody(req).system)).not.toContain('in English');
    setDateLocale('en');
    expect(withReplyLanguage('x')).toContain('in English');
    expect(withReplyLanguage('Antworte auf Deutsch.')).toContain('Everything you tell them');
    expect(withReplyLanguage('Antworte auf Deutsch.')).toContain('Antworte auf Englisch.');
    expect(JSON.stringify(buildBody(req).system)).toContain('in English');
  });

  it('speaks English on calls, also with settings saved in German', () => {
    expect(say('Wir haben keine Nachricht erhalten. Auf Wiederhören.')).toContain('de-DE');
    setDateLocale('en');
    const saved = withVoiceDefaults({ ...defaultVoiceSettings(), greeting: 'Guten Tag, Sie sprechen mit dem digitalen Assistenten von {{location.name}}. Wie kann ich Ihnen helfen?', voice: 'Polly.Vicki-Neural', language: 'de-DE' });
    expect(saved).toMatchObject({ voice: 'Polly.Joanna-Neural', language: 'en-US' });
    expect(looksGerman(saved.greeting + saved.goodbye)).toBe(false);
    for (const xml of [say('Wir haben keine Nachricht erhalten. Auf Wiederhören.'), sayWith('Hallo Sam, hier spricht der KI-Assistent von Acme. Ich rufe wegen Ihres Termins an – haben Sie kurz Zeit?', 'Polly.Daniel-Neural')]) {
      expect(xml).toContain('en-US');
      expect(looksGerman(xml.replace(/<[^>]+>/g, ' '))).toBe(false);
    }
  });

  it('translates team notifications', () => {
    for (const s of ['Chat-Übergabe: Jane', 'Der KI-Assistent hat ein Gespräch im Website-Chat an euch übergeben.\nGrund: price\n\nLetzte Nachricht:\nHi', 'Angebot angenommen: AN-1', 'Jane hat „Offer“ angenommen und unterschrieben ($5.00).', 'Neue Anfrage: Contact', 'Antwort überfällig: Jane', 'Neue Google-Bewertung: 2★ von Jane', 'Termin abgesagt: Intro', 'Intro wurde vom Kontakt abgesagt.'])
      expect(looksGerman(translateText(s)), translateText(s)).toBe(false);
  });

  it('has English built-in account mails that keep every placeholder', () => {
    setDateLocale('en');
    for (const key of Object.keys(SYSTEM_MAILS)) {
      const m = builtInMail(key);
      expect(looksGerman(`${m.label}\n${m.subject}\n${m.body}`)).toBe(false);
      const tags = (s: string) => [...new Set(s.match(/\{\{[^}]+\}\}/g))].sort();
      expect(tags(m.subject + m.body)).toEqual(tags(SYSTEM_MAILS[key]!.subject + SYSTEM_MAILS[key]!.body));
    }
  });

  it('turns the prompts that order German into English ones', () => {
    setDateLocale('en');
    for (const text of [withReplyLanguage(BASE_INSTRUCTIONS), JSON.stringify(buildBody({ model: 'm', maxTokens: 10, system: [{ text: BASE_INSTRUCTIONS }], messages: [] } as any).system)]) {
      expect(text).toContain('Antworte auf Englisch');
      expect(text).not.toContain('Antworte auf Deutsch');
    }
  });

  it('shows call entries saved in German in English, and leaves transcriptions alone', () => {
    setDateLocale('en');
    const call = (subject: string, body: string) => shownMessage({ channel: 'call', subject, body, source: 'Telefon' });
    expect(call('Nicht erreicht', 'Anruf an +12025550123: keine Antwort')).toMatchObject({ subject: 'No answer', body: 'Call to +12025550123: no answer', source: 'Phone' });
    expect(call('Eingehender Anruf (1:05)', 'Anruf von +12025550123 · aufgezeichnet')).toMatchObject({ subject: 'Incoming call (1:05)', body: 'Call from +12025550123 · recorded' });
    expect(call('Verpasster Anruf', 'Verpasster Anruf von +12025550123 (außerhalb der Geschäftszeiten)').body).toBe('Missed call from +12025550123 (outside business hours)');
    expect(call('Voicemail (0:16)', 'Hallo, ich rufe wegen des Grundstücks an.').body).toBe('Hallo, ich rufe wegen des Grundstücks an.');
  });

  it('shows the app’s own German messages and previews in English, never a customer’s or a typed one', () => {
    setDateLocale('en');
    const m = { channel: 'email', direction: 'out', source: 'Terminbestätigung', subject: 'Termin bestätigt: Intro', body: 'Hallo Jane,\n\ndein Termin „Intro“ am Di., 03.11.2026, 03:30 (Europe/Berlin) ist bestätigt.\n\nBis bald!' };
    const shown = shownMessage(m);
    expect(shown.body).toContain('on Tue, 11/03/2026');
    expect(shownMessage({ ...m, body: 'Termin: Dienstag, 1. Dezember 2026 um 06:10 MEZ' }).body).toBe('Appointment: Tuesday, December 1, 2026 at 06:10 CET');
    expect(looksGerman(`${shown.subject}\n${shown.body}\n${shown.source}`), shown.body).toBe(false);
    for (const own of [{ ...m, source: 'manuell' }, { ...m, direction: 'in' }]) expect(shownMessage(own)).toBe(own);
    const preview = m.body.replace(/\s+/g, ' ').slice(0, 40);
    expect(shownPreview({ last_message: preview }, [m]).last_message.startsWith('Hello Jane')).toBe(true);
    expect(shownPreview({ last_message: preview }, [{ ...m, source: 'manuell' }]).last_message).toBe(preview);
  });
});

describe('new calendars on an English install', () => {
  afterEach(() => setDateLocale('de'));

  it('start with English texts, and a German install keeps its own', () => {
    expect(calendarDefaults().confirmation_subject).toContain('Termin bestätigt');
    setDateLocale('en');
    const texts = [calendarDefaults().confirmation_subject, calendarDefaults().confirmation_body, calendarDefaults().reminder_subject, calendarDefaults().reminder_body, SMS_REMINDER_EN, ...Object.values(FOLLOWUP_EN), ...Object.values(NOSHOW_EN), ...Object.values(RENTAL_EN), rangeText('night', { from: '2026-03-01', to: '2026-03-04', units: 3 })];
    expect(texts.filter((t) => looksGerman(t))).toEqual([]);
    expect(texts.at(-1)).toBe('03/01/2026 – 03/04/2026 · 3 nights');
  });
});

describe('public pages on an English install', () => {
  afterEach(() => setDateLocale('de'));

  it('shows the not-found, payment and support texts in English', () => {
    const page = '<h1>Nicht gefunden</h1><p>Dieses Dokument gibt es nicht.</p><button>Jetzt bezahlen</button><p>Neue Frage oder ein Problem? Schreib uns jederzeit.</p>';
    expect(translateHtml(page)).toBe(page);
    setDateLocale('en');
    const en = translateHtml(page);
    expect(en).toContain('This document does not exist.');
    expect(looksGerman(en.replace(/<[^>]+>/g, ' '))).toBe(false);
  });
});
