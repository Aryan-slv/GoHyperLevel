import { afterEach, describe, expect, it } from 'vitest';
import { setDateLocale, withReplyLanguage } from '../server/core/time';
import { translateText } from '../server/i18n/public-en';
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
});
