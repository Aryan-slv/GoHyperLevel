/**
 * Ringing sounds for the Telnyx browser phone (the Twilio SDK brings its own, the Telnyx one is silent without sound
 * files). Generated with Web Audio, so there is nothing to download.
 * ponytail: plays on the default speaker, not the one picked in the phone's device settings.
 */
export type Tone = 'ring' | 'ringback' | null;

export function wantedTone(s: { provider: string; incoming: unknown; call: { direction: string; state: string } | null }): Tone {
  if (s.provider !== 'telnyx') return null;
  if (s.incoming) return 'ring';
  return s.call?.direction === 'out' && (s.call.state === 'connecting' || s.call.state === 'ringing') ? 'ringback' : null;
}

/** [start, length] in seconds within one cycle, the two frequencies, and the cycle length. */
export const TONES = {
  ring: { bursts: [[0, 0.4], [0.6, 0.4]], freqs: [800, 1000], every: 3, volume: 0.18 },
  // The North American ringback: 440 + 480 Hz, 2 s on, 4 s off.
  ringback: { bursts: [[0, 2]], freqs: [440, 480], every: 6, volume: 0.08 },
} as const;

export function playCycle(ctx: BaseAudioContext, out: AudioNode, tone: Exclude<Tone, null>) {
  const t = TONES[tone];
  for (const [start, length] of t.bursts) {
    const gain = ctx.createGain();
    const from = ctx.currentTime + start;
    gain.gain.setValueAtTime(0, from);
    gain.gain.linearRampToValueAtTime(t.volume, from + 0.02);
    gain.gain.setValueAtTime(t.volume, from + length - 0.02);
    gain.gain.linearRampToValueAtTime(0, from + length);
    gain.connect(out);
    for (const f of t.freqs) {
      const osc = ctx.createOscillator();
      osc.frequency.value = f;
      osc.connect(gain);
      osc.start(from);
      osc.stop(from + length);
    }
  }
}

let ctx: AudioContext | undefined;
let bus: GainNode | undefined;
let timer: ReturnType<typeof setInterval> | undefined;
let playing: Tone = null;

function audio(): AudioContext | undefined {
  if (!ctx && typeof AudioContext !== 'undefined') ctx = new AudioContext();
  if (ctx?.state === 'suspended') void ctx.resume().catch(() => undefined);
  return ctx;
}

// Browsers only allow sound after the person has clicked or typed on the page once.
if (typeof window !== 'undefined') for (const e of ['pointerdown', 'keydown']) window.addEventListener(e, () => void audio(), { capture: true, passive: true });

export function setTone(tone: Tone) {
  if (tone === playing) return;
  playing = tone;
  clearInterval(timer);
  bus?.disconnect(); // silences bursts already scheduled
  bus = undefined;
  const c = tone && audio();
  if (!tone || !c) return;
  const out = (bus = c.createGain());
  out.connect(c.destination);
  playCycle(c, out, tone);
  timer = setInterval(() => playCycle(c, out, tone), TONES[tone].every * 1000);
}
