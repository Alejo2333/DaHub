import { getVol } from "../../../utils/sound";

/** Card-table sounds synthesised from filtered noise: a riffle shuffle, cards slapped down, cards slid off the deck. */
let ctx: AudioContext | null = null;
let noise: AudioBuffer | null = null;
function ac() {
  try {
    if (!ctx) {
      ctx = new AudioContext();
      const len = ctx.sampleRate, b = ctx.createBuffer(1, len, ctx.sampleRate), d = b.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
      noise = b;
    }
    if (ctx.state === "suspended") void ctx.resume();
    return ctx;
  } catch { return null; }
}

function burst(delay: number, dur: number, freq: number, q: number, gain: number, type: BiquadFilterType = "bandpass", sweep?: number) {
  const c = ac(), v = getVol();
  if (!c || !noise || v <= 0) return;
  const t = c.currentTime + delay;
  const src = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain();
  src.buffer = noise; src.playbackRate.value = 0.9 + Math.random() * 0.2;
  f.type = type; f.frequency.setValueAtTime(freq, t); f.Q.value = q;
  if (sweep) f.frequency.exponentialRampToValueAtTime(sweep, t + dur);
  g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(gain * v, t + 0.004); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  src.connect(f).connect(g).connect(c.destination);
  src.start(t, Math.random() * 0.5); src.stop(t + dur + 0.02);
}
function tone(delay: number, freq: number, dur: number, gain: number, type: OscillatorType = "sine") {
  const c = ac(), v = getVol();
  if (!c || v <= 0) return;
  const t = c.currentTime + delay, o = c.createOscillator(), g = c.createGain();
  o.type = type; o.frequency.value = freq;
  g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(gain * v, t + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(c.destination); o.start(t); o.stop(t + dur + 0.02);
}

export const cardSfx = {
  /** A card slapped onto the pile: a sharp crack with a papery tail. */
  slap(hard = false) { burst(0, 0.05, 2400, 0.8, hard ? 0.9 : 0.55, "highpass"); burst(0.004, 0.12, 900, 1.2, hard ? 0.5 : 0.3); if (hard) tone(0, 110, 0.12, 0.35); },
  /** A card slid off the deck. */
  slide(n = 1) { for (let k = 0; k < Math.min(n, 6); k++) burst(k * 0.09, 0.16, 3200, 0.7, 0.25, "bandpass", 1600); },
  /** Riffle shuffle and bridge: dozens of tiny clicks, then a soft whoosh. */
  shuffle() {
    for (let k = 0; k < 2; k++) for (let i = 0; i < 26; i++) burst(k * 0.75 + i * 0.022 + Math.random() * 0.006, 0.02, 3000 + Math.random() * 2500, 2, 0.3);
    burst(1.55, 0.35, 1800, 0.6, 0.25, "bandpass", 600);
  },
  /** Dealing: a flick per card. */
  deal(n: number) { for (let i = 0; i < Math.min(n, 28); i++) burst(1.9 + i * 0.07, 0.07, 2800, 1, 0.22, "bandpass", 1400); },
  turn() { tone(0, 880, 0.18, 0.12, "triangle"); tone(0.09, 1320, 0.22, 0.1, "triangle"); },
  call() { tone(0, 660, 0.12, 0.15, "square"); tone(0.1, 990, 0.2, 0.13, "square"); },
  bad() { tone(0, 220, 0.25, 0.2, "sawtooth"); tone(0.08, 160, 0.3, 0.18, "sawtooth"); },
  swoosh() { burst(0, 0.35, 600, 0.8, 0.35, "bandpass", 3000); },
  win() { [523, 659, 784, 1047].forEach((f, i) => tone(i * 0.11, f, 0.35, 0.14, "triangle")); },
};
