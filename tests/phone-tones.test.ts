import { describe, expect, it } from 'vitest';
import { wantedTone } from '../web/src/pages/phone-tones.js';

describe('browser phone ringing sounds', () => {
  const call = (direction: string, state: string) => ({ provider: 'telnyx', incoming: null, call: { direction, state } });
  it('rings for an incoming call and plays ringback until an outgoing call is answered', () => {
    expect(wantedTone({ provider: 'telnyx', incoming: { number: '1' }, call: null })).toBe('ring');
    expect(wantedTone(call('out', 'connecting'))).toBe('ringback');
    expect(wantedTone(call('out', 'ringing'))).toBe('ringback');
    expect(wantedTone(call('out', 'open'))).toBeNull();
    expect(wantedTone(call('in', 'connecting'))).toBeNull();
    expect(wantedTone({ provider: 'telnyx', incoming: null, call: null })).toBeNull();
    expect(wantedTone({ provider: 'twilio', incoming: { number: '1' }, call: null })).toBeNull();
  });
});
