import { getVol } from "../../../utils/sound";
import type { FxEvent } from "../core/sim";
import { G } from "../core/world";

/** Procedural sound: everything is synthesised from noise and oscillators, so there are no audio files to ship. */
export class Audio {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private noiseBuf: AudioBuffer | null = null;
  private wind: GainNode | null = null;
  private rain: GainNode | null = null;
  private crickets: GainNode | null = null;

  private ensure() {
    if (this.ctx) return this.ctx;
    try {
      const ctx = new AudioContext();
      this.ctx = ctx;
      this.master = ctx.createGain();
      this.master.connect(ctx.destination);
      const len = ctx.sampleRate * 2, buf = ctx.createBuffer(1, len, ctx.sampleRate), d = buf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
      this.noiseBuf = buf;
      this.wind = this.loop(320, 0.6, "lowpass");
      this.rain = this.loop(2800, 0.9, "highpass");
      this.crickets = this.cricketLoop();
      return ctx;
    } catch { return null; }
  }
  resume() { void this.ensure()?.resume(); }

  private loop(freq: number, q: number, type: BiquadFilterType) {
    const ctx = this.ctx!, src = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
    src.buffer = this.noiseBuf; src.loop = true; f.type = type; f.frequency.value = freq; f.Q.value = q; g.gain.value = 0;
    src.connect(f); f.connect(g); g.connect(this.master!); src.start();
    return g;
  }
  private cricketLoop() {
    const ctx = this.ctx!, o = ctx.createOscillator(), lfo = ctx.createOscillator(), lg = ctx.createGain(), g = ctx.createGain();
    o.frequency.value = 4300; lfo.frequency.value = 18; lfo.type = "square"; lg.gain.value = 0.5;
    const am = ctx.createGain(); am.gain.value = 0.5;
    lfo.connect(lg); lg.connect(am.gain); o.connect(am); am.connect(g); g.gain.value = 0; g.connect(this.master!);
    o.start(); lfo.start();
    return g;
  }

  /** Ambient beds: wind always, rain by intensity, crickets at night. */
  ambience(rain: number, night: number, sleeping: boolean) {
    const ctx = this.ctx;
    if (!ctx || !this.master) return;
    const v = getVol();
    this.master.gain.setTargetAtTime(v * (sleeping ? 0.4 : 1), ctx.currentTime, 0.2);
    this.wind!.gain.setTargetAtTime(0.05 + rain * 0.05, ctx.currentTime, 1);
    this.rain!.gain.setTargetAtTime(rain * 0.1, ctx.currentTime, 1);
    this.crickets!.gain.setTargetAtTime(night * (1 - rain) * 0.006, ctx.currentTime, 2);
  }

  private burst(dur: number, freq: number, type: BiquadFilterType, gain: number, q = 1, delay = 0, sweepTo?: number) {
    const ctx = this.ctx!, t = ctx.currentTime + delay;
    const src = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
    src.buffer = this.noiseBuf; src.playbackRate.value = 0.8 + Math.random() * 0.4;
    f.type = type; f.frequency.setValueAtTime(freq, t); f.Q.value = q;
    if (sweepTo) f.frequency.exponentialRampToValueAtTime(sweepTo, t + dur);
    g.gain.setValueAtTime(gain, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f); f.connect(g); g.connect(this.master!);
    src.start(t, Math.random()); src.stop(t + dur + 0.05);
  }
  private tone(freq: number, dur: number, type: OscillatorType, gain: number, slideTo?: number, delay = 0) {
    const ctx = this.ctx!, t = ctx.currentTime + delay, o = ctx.createOscillator(), g = ctx.createGain();
    o.type = type; o.frequency.setValueAtTime(freq, t);
    if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
    g.gain.setValueAtTime(gain, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g); g.connect(this.master!); o.start(t); o.stop(t + dur + 0.05);
  }
  /** A wet, moaning groan: a buzzy low voice through a wobbling vowel filter. */
  private groan(vol: number) {
    const ctx = this.ctx!, t = ctx.currentTime, dur = 0.9 + Math.random() * 0.9;
    const o = ctx.createOscillator(), f = ctx.createBiquadFilter(), g = ctx.createGain(), vib = ctx.createOscillator(), vg = ctx.createGain();
    o.type = "sawtooth";
    const base = 70 + Math.random() * 60;
    o.frequency.setValueAtTime(base, t); o.frequency.linearRampToValueAtTime(base * (0.7 + Math.random() * 0.2), t + dur);
    vib.frequency.value = 5 + Math.random() * 4; vg.gain.value = 6; vib.connect(vg); vg.connect(o.frequency);
    f.type = "bandpass"; f.Q.value = 4; f.frequency.setValueAtTime(500 + Math.random() * 300, t); f.frequency.linearRampToValueAtTime(320, t + dur);
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + 0.15); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(f); f.connect(g); g.connect(this.master!);
    o.start(t); vib.start(t); o.stop(t + dur + 0.05); vib.stop(t + dur + 0.05);
    this.burst(dur * 0.8, 900, "bandpass", vol * 0.25, 2);
  }

  play(events: FxEvent[], px: number, pz: number) {
    if (!events.length || !this.ensure() || getVol() <= 0) return;
    const near = (x: number, z: number, r: number) => Math.max(0, 1 - Math.hypot(x - px, z - pz) / r);
    for (const e of events) {
      switch (e.t) {
        case "step": {
          const soft = e.surface === G.GRASS || e.surface === G.DIRT || e.surface === G.CARPET;
          this.burst(0.08, soft ? 600 : 1400, soft ? "lowpass" : "bandpass", e.run ? 0.12 : 0.06, soft ? 0.7 : 1.5);
          break;
        }
        case "swing": this.burst(0.22, e.heavy ? 500 : 900, "bandpass", 0.12, 2, 0, e.heavy ? 1600 : 2600); break;
        case "miss": break;
        case "hit":
          this.tone(e.kill ? 70 : 95, 0.18, "sine", 0.35, 40);
          this.burst(e.kill ? 0.3 : 0.15, e.kill ? 700 : 1200, "lowpass", e.kill ? 0.35 : 0.25);
          break;
        case "shot":
          this.burst(0.5, 1800, "lowpass", 0.9, 0.5, 0, 200);
          this.tone(60, 0.4, "sine", 0.6, 30);
          break;
        case "empty": this.tone(1800, 0.03, "square", 0.08); break;
        case "reload": this.burst(0.05, 2500, "bandpass", 0.15, 3); this.burst(0.06, 2000, "bandpass", 0.18, 3, 1.3); break;
        case "hurt": this.burst(0.25, 500, "bandpass", 0.3, 2, 0, 250); this.tone(220, 0.25, "sawtooth", 0.06, 140); break;
        case "groan": { const v = near(e.x, e.z, 22); if (v > 0) this.groan(0.12 * v * v); break; }
        case "door":
          this.tone(e.open ? 300 : 420, 0.35, "triangle", 0.03, e.open ? 520 : 180);
          if (!e.open) this.tone(80, 0.15, "sine", 0.3, 50, 0.25);
          break;
        case "bang": { const v = near(e.x, e.z, 26); if (v > 0) { this.tone(65, 0.25, "sine", 0.5 * v, 45); this.burst(0.18, 400, "lowpass", 0.35 * v); } break; }
        case "break": { const v = near(e.x, e.z, 30); this.burst(0.6, 1500, "lowpass", 0.5 * Math.max(v, 0.3), 0.7, 0, 200); break; }
        case "shove": this.burst(0.12, 400, "lowpass", 0.15); break;
        case "eat": for (let k = 0; k < 3; k++) this.burst(0.06, 2500, "bandpass", 0.08, 2, k * 0.18); break;
      }
    }
  }

  dispose() { void this.ctx?.close(); this.ctx = null; }
}
