import { describe, expect, it } from 'vitest';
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
