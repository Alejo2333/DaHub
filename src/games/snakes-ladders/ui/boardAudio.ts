import { getVol } from "../../../utils/sound";

/** Board-game sounds synthesised on the fly: dice rattling in a cup, pawn taps, a ladder climb, a snake hiss. */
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
  const t = c.currentTime + delay, src = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain();
  src.buffer = noise; f.type = type; f.frequency.setValueAtTime(freq, t); f.Q.value = q;
  if (sweep) f.frequency.exponentialRampToValueAtTime(sweep, t + dur);
  g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(gain * v, t + 0.005); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  src.connect(f).connect(g).connect(c.destination); src.start(t, Math.random() * 0.5); src.stop(t + dur + 0.02);
}
function tone(delay: number, freq: number, dur: number, gain: number, type: OscillatorType = "sine", slide?: number) {
  const c = ac(), v = getVol();
  if (!c || v <= 0) return;
  const t = c.currentTime + delay, o = c.createOscillator(), g = c.createGain();
  o.type = type; o.frequency.setValueAtTime(freq, t);
  if (slide) o.frequency.exponentialRampToValueAtTime(slide, t + dur);
  g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(gain * v, t + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(c.destination); o.start(t); o.stop(t + dur + 0.02);
}
export const boardSfx = {
  /** Dice shaken and thrown: irregular hard clicks that slow down. */
  dice() { let t = 0; for (let i = 0; i < 14; i++) { t += 0.025 + i * 0.006 + Math.random() * 0.02; burst(t, 0.03, 2200 + Math.random() * 1800, 3, 0.4 - i * 0.02); } tone(t, 140, 0.08, 0.2); },
  hop(k: number) { tone(0, 520 + k * 40, 0.07, 0.12, "triangle"); burst(0, 0.03, 1800, 2, 0.15); },
  ladder() { [0, 1, 2, 3, 4, 5, 6].forEach((k) => tone(k * 0.13, 392 * Math.pow(2, k / 7), 0.16, 0.12, "triangle")); },
  snake() { burst(0, 1.1, 5000, 1.5, 0.35, "highpass", 2500); tone(0.05, 600, 1, 0.1, "sawtooth", 90); },
  bump() { tone(0, 180, 0.2, 0.3, "square", 80); burst(0, 0.15, 600, 1, 0.3); },
  turn() { tone(0, 880, 0.15, 0.12, "triangle"); tone(0.08, 1320, 0.2, 0.1, "triangle"); },
  six() { tone(0, 660, 0.1, 0.12, "square"); tone(0.1, 880, 0.15, 0.12, "square"); },
  win() { [523, 659, 784, 1047, 1319].forEach((f, i) => tone(i * 0.12, f, 0.4, 0.13, "triangle")); },
};
