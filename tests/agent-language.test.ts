import { describe, expect, it } from 'vitest';
import { activityText } from '../server/i18n/activities-en.js';
import { toolTitle } from '../server/i18n/agent-en.js';
import { systemPrompt } from '../server/services/agent-runtime.js';

const prompt = (lang?: string) =>
  systemPrompt({ brand: 'B', agent: { name: 'A', mode: 'ask', description: '', instructions: '' } as any, user: { name: 'U', role: 'admin' } as any, locationName: 'L', locationId: '1', today: '2026-01-01', automatic: false, lang, memory: [], knowledge: '' });

describe('the language the assistant replies in', () => {
  it('follows the app: English unless the person uses it in German', () => {
    expect(prompt('en')).toContain('Always reply in English');
    expect(prompt()).toContain('Always reply in English');
    expect(prompt('de')).toContain('Antworte auf Deutsch');
    expect(prompt('de')).not.toContain('Always reply in English');
  });
});

describe('what the assistant shows and reads in English', () => {
  it('has English instructions, tool titles and activity history', () => {
    expect(prompt('en')).toContain('# Safety rules');
    expect(prompt('en')).not.toContain('Sicherheitsregeln');
    expect(prompt('de')).toContain('Sicherheitsregeln');
    expect(toolTitle('Termine auflisten')).toBe('List appointments');
    expect(toolTitle('My own plugin tool')).toBe('My own plugin tool');
    expect(activityText('Kontakt angelegt (Formular: Lead-Qualifizierung)')).toBe('Contact created (Form: Lead-Qualifizierung)');
    expect(activityText('Formular „Lead-Qualifizierung“ ausgefüllt')).toBe('Form “Lead-Qualifizierung” submitted');
    // a name or note typed by someone stays as written, the frame around it is still translated
    expect(activityText('Tag „Kunde mit Hund“ hinzugefügt')).toBe('Tag “Kunde mit Hund” added');
    expect(activityText('Called, no answer')).toBe('Called, no answer');
    expect(activityText('Deal „North lot“ – Stufe: Gewonnen → Angebot · Ann')).toBe('Deal “North lot” – Stage: Won → Angebot · Ann');
    expect(activityText('Stadt: Berlin → Hamburg · Ann')).toBe('City: Berlin → Hamburg · Ann');
    expect(activityText('Telefon geändert · Ann')).toBe('Phone changed · Ann');
  });
});
