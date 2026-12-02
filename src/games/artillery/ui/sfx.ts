/**
 * Artillery sounds. Reuses the recordings shipped with Batas Militar (explosion, rocket launcher, laser, pistol) and synthesises
 * the rest (cannon thump, splash, rotor, incoming whistle, chimes). Follows the hub volume; panned / attenuated by distance to the camera.
 */
import { getVol } from "../../../utils/sound";

let ctx: AudioContext | null = null;
let master: GainNode | null = null;
let noise: AudioBuffer | null = null;
const buffers = new Map<string, AudioBuffer>();
let loading = false;
const FILES = import.meta.glob("../../batas-militar/sounds/*.{mp3,wav,ogg}", { eager: true, query: "?url", import: "default" }) as Record<string, string>;
const ALIASES: Record<string, string> = { explosion: "explosion", rocket: "gta-san-andreas-rocket-launcher-sound", laser: "laser-gun", pistol: "pistol-sound-effect_zejYI9w" };

function audio(): AudioContext | null {
  if (getVol() <= 0) return null;
  try {
    ctx ??= new AudioContext();
    if (ctx.state === "suspended") void ctx.resume();
  } catch { return null; }
  const c = ctx;
  if (!master) {
    master = c.createGain();
    const comp = c.createDynamicsCompressor();
    comp.threshold.value = -12; comp.ratio.value = 5;
    master.connect(comp).connect(c.destination);
  }
  master.gain.value = getVol() * 0.85;
  if (!noise) {
    noise = c.createBuffer(1, c.sampleRate, c.sampleRate);
    const d = noise.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  if (!loading) {
    loading = true;
    for (const [path, url] of Object.entries(FILES)) {
      const name = path.split("/").pop()!.replace(/\.\w+$/, "");
      fetch(url).then((r) => r.arrayBuffer()).then((b) => c.decodeAudioData(b)).then((buf) => buffers.set(name, buf)).catch(() => {});
    }
  }
  return c;
}

/** dx = world px from the camera centre, dist = distance. */
export interface Place { dx: number; dist: number }
const HERE: Place = { dx: 0, dist: 0 };

function voice(c: AudioContext, at: Place, gain: number) {
  const fall = Math.max(0.15, 1 - at.dist / 2400);
  const out = c.createGain(), pan = c.createStereoPanner();
  out.gain.value = gain * fall;
  pan.pan.value = Math.max(-1, Math.min(1, at.dx / 900));
  out.connect(pan).connect(master!);
  return out;
}
function file(name: string, at: Place, gain: number, rate = 1) {
  const buf = buffers.get(ALIASES[name] ?? name);
  if (!buf || !ctx) return false;
  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.playbackRate.value = rate * (0.94 + Math.random() * 0.12);
  src.connect(voice(ctx, at, gain));
  src.start();
  return true;
}
function burst(c: AudioContext, out: AudioNode, t: number, o: { type: BiquadFilterType; f: number; f2?: number; q?: number; dur: number; gain: number; attack?: number }) {
  const src = c.createBufferSource(); src.buffer = noise; src.loop = true;
  const flt = c.createBiquadFilter(); flt.type = o.type; flt.frequency.setValueAtTime(o.f, t); flt.Q.value = o.q ?? 0.8;
  if (o.f2) flt.frequency.exponentialRampToValueAtTime(o.f2, t + o.dur);
  const g = c.createGain();
  g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(o.gain, t + (o.attack ?? 0.003)); g.gain.exponentialRampToValueAtTime(0.0001, t + o.dur);
  src.connect(flt).connect(g).connect(out); src.start(t); src.stop(t + o.dur + 0.05);
}
function sweep(c: AudioContext, out: AudioNode, t: number, o: { type?: OscillatorType; f: number; f2: number; dur: number; gain: number; attack?: number }) {
  const osc = c.createOscillator(), g = c.createGain();
  osc.type = o.type ?? "sine";
  osc.frequency.setValueAtTime(o.f, t); osc.frequency.exponentialRampToValueAtTime(o.f2, t + o.dur);
  g.gain.setValueAtTime(o.attack ? 0.0001 : o.gain, t);
  if (o.attack) g.gain.exponentialRampToValueAtTime(o.gain, t + o.attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + o.dur);
  osc.connect(g).connect(out); osc.start(t); osc.stop(t + o.dur + 0.02);
}

export function cannon(weapon: string, at: Place = HERE) {
  const c = audio(); if (!c) return;
  if ((weapon === "drone" || weapon === "rocket") && file("rocket", at, 0.6, weapon === "drone" ? 1.3 : 1)) return;
  const t = c.currentTime, o = voice(c, at, weapon === "heavy" ? 1 : weapon === "mini" ? 0.5 : 0.8);
  if (weapon === "grenade" || weapon === "flare" || weapon === "toxin" || weapon === "napalm") { // thrown / launched canister
    burst(c, o, t, { type: "bandpass", f: 600, f2: 1800, q: 1, dur: 0.22, gain: 0.5, attack: 0.04 });
    sweep(c, o, t, { f: 180, f2: 90, dur: 0.12, gain: 0.5 });
    return;
  }
  sweep(c, o, t, { f: weapon === "mini" ? 160 : 85, f2: 30, dur: 0.6, gain: 1 });
  burst(c, o, t, { type: "lowpass", f: 4000, f2: 200, dur: 0.5, gain: 1 });
  burst(c, o, t, { type: "highpass", f: 2000, dur: 0.08, gain: 0.6 });
}

export function boom(size: number, at: Place = HERE) {
  const c = audio(); if (!c) return;
  if (file("explosion", at, Math.min(1.2, 0.45 + size / 160), size > 110 ? 0.85 : size < 60 ? 1.25 : 1)) return;
  const t = c.currentTime, o = voice(c, at, 1);
  sweep(c, o, t, { f: 70, f2: 22, dur: 1.1, gain: 1 });
  burst(c, o, t, { type: "lowpass", f: 3200, f2: 120, dur: 1.3, gain: 1 });
}

export function splash(at: Place = HERE) {
  const c = audio(); if (!c) return;
  const t = c.currentTime, o = voice(c, at, 0.7);
  burst(c, o, t, { type: "lowpass", f: 2500, f2: 300, dur: 0.6, gain: 0.9 });
  burst(c, o, t + 0.05, { type: "bandpass", f: 900, q: 2, dur: 0.4, gain: 0.4 });
  sweep(c, o, t, { f: 300, f2: 90, dur: 0.25, gain: 0.4 });
}

export function whistle(at: Place = HERE) {
  const c = audio(); if (!c) return;
  const t = c.currentTime, o = voice(c, at, 0.25);
  sweep(c, o, t, { type: "sine", f: 2200, f2: 500, dur: 1.1, gain: 0.5, attack: 0.1 });
}

export function rotor(at: Place = HERE) {
  const c = audio(); if (!c) return;
  const t = c.currentTime, o = voice(c, at, 0.6);
  for (let i = 0; i < 26; i++) burst(c, o, t + i * 0.085, { type: "lowpass", f: 400, dur: 0.07, gain: 0.5 * Math.sin((i / 26) * Math.PI) + 0.05 });
}

export function burstFire(at: Place = HERE) {
  const c = audio(); if (!c) return;
  for (let i = 0; i < 4; i++) setTimeout(() => { if (!file("pistol", at, 0.45, 1.3)) { const o = voice(c, at, 0.4); burst(c, o, c.currentTime, { type: "highpass", f: 1500, dur: 0.06, gain: 1 }); } }, i * 70);
}

export function emp(at: Place = HERE) {
  const c = audio(); if (!c) return;
  if (file("laser", at, 0.8, 0.6)) return;
  const t = c.currentTime, o = voice(c, at, 0.5);
  sweep(c, o, t, { type: "sawtooth", f: 1800, f2: 60, dur: 0.8, gain: 0.5 });
}

export function fireWhoosh(at: Place = HERE) {
  const c = audio(); if (!c) return;
  const t = c.currentTime, o = voice(c, at, 0.6);
  burst(c, o, t, { type: "lowpass", f: 900, f2: 300, dur: 1.2, gain: 0.8, attack: 0.15 });
}

export function build(at: Place = HERE) {
  const c = audio(); if (!c) return;
  const t = c.currentTime, o = voice(c, at, 0.5);
  for (let i = 0; i < 3; i++) { burst(c, o, t + i * 0.12, { type: "bandpass", f: 1400, q: 5, dur: 0.06, gain: 0.6 }); sweep(c, o, t + i * 0.12, { type: "triangle", f: 700, f2: 500, dur: 0.06, gain: 0.3 }); }
}

export function ultReady() {
  const c = audio(); if (!c) return;
  const t = c.currentTime, o = voice(c, HERE, 0.3);
  sweep(c, o, t, { type: "triangle", f: 660, f2: 660, dur: 0.12, gain: 0.5 });
  sweep(c, o, t + 0.1, { type: "triangle", f: 990, f2: 990, dur: 0.12, gain: 0.5 });
  sweep(c, o, t + 0.2, { type: "triangle", f: 1320, f2: 1320, dur: 0.25, gain: 0.5 });
}

export function yourTurn() {
  const c = audio(); if (!c) return;
  const t = c.currentTime, o = voice(c, HERE, 0.25);
  sweep(c, o, t, { type: "sine", f: 880, f2: 880, dur: 0.15, gain: 0.6 });
  sweep(c, o, t + 0.13, { type: "sine", f: 1175, f2: 1175, dur: 0.25, gain: 0.6 });
}

export function death(at: Place = HERE) {
  const c = audio(); if (!c) return;
  const t = c.currentTime, o = voice(c, at, 0.4);
  sweep(c, o, t, { type: "square", f: 440, f2: 110, dur: 0.6, gain: 0.25 });
}
