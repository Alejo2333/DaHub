import { CONFIG } from "../config";
import { mulberry32 } from "./rng";

/**
 * Cosmetic effects (fireballs, debris, smoke columns, sparks, splashes, comic impact words, flashes, flybys, tracers, screen shake).
 * Pure TypeScript with its own seeded rng, no DOM, so it is unit-testable. NOTHING here ever feeds back into the simulation:
 * the host never creates one, each client makes its own.
 */
export type ParticleKind = "debris" | "smoke" | "spark" | "fire" | "drop" | "ember" | "gas";
export interface Particle {
  kind: ParticleKind;
  x: number; y: number; vx: number; vy: number;
  age: number; life: number;
  size: number;
  color: string;
  /** px/s^2 downward (smoke rises: negative). */
  gravity: number;
  /** 1/s velocity damping. */
  drag: number;
  spin: number; rot: number;
}
export interface Word { text: string; x: number; y: number; age: number; life: number; color: string; size: number; tilt: number }
export interface Ring { x: number; y: number; r: number; age: number; life: number; color: string; width: number }
export interface Flyby { x: number; y: number; dir: number; age: number; life: number }
export interface Tracer { x: number; y: number; x2: number; y2: number; age: number }
export interface Bolt { pts: { x: number; y: number }[]; age: number }

const F = CONFIG.fx;
const BIG_WORDS = ["BOOM!", "KA-BLAM!", "WHAM!", "KRAKOOM!", "BLAM!"], SMALL_WORDS = ["POW!", "BAM!", "THUD!", "POP!"];

export class Fx {
  particles: Particle[] = [];
  words: Word[] = [];
  rings: Ring[] = [];
  flybys: Flyby[] = [];
  tracers: Tracer[] = [];
  bolts: Bolt[] = [];
  /** 0..1 white-out flash of the whole screen. */
  flash = 0;
  /** 0..1; shake strength is trauma squared, so small hits barely register and big ones kick. */
  trauma = 0;
  debrisColors: readonly string[] = F.debrisColors;
  private rng: () => number;
  private smokeClock = 0;

  constructor(seed = 1) { this.rng = mulberry32(seed); }

  private add(p: Omit<Particle, "age" | "rot">): void {
    if (this.particles.length >= F.maxParticles) this.particles.shift(); // oldest goes first
    this.particles.push({ ...p, age: 0, rot: this.rng() * Math.PI * 2 });
  }
  private between(a: number, b: number) { return a + (b - a) * this.rng(); }
  private pick<T>(xs: readonly T[]): T { return xs[Math.floor(this.rng() * xs.length)]; }
  word(text: string, x: number, y: number, color = "#ffe14d", size = 26): void {
    this.words.push({ text, x, y, age: 0, life: 1.1, color, size, tilt: this.between(-0.25, 0.25) });
  }

  /** A blast: flash, fireball, shockwave, debris in the terrain's colours, a lingering smoke column, embers and a comic word. */
  explosion(x: number, y: number, craterRadius: number, blastRadius: number): void {
    const big = blastRadius >= 110;
    this.trauma = Math.min(1, this.trauma + blastRadius * F.shakePerBlast);
    this.flash = Math.min(0.85, this.flash + blastRadius / 260);
    this.rings.push({ x, y, r: blastRadius * 1.1, age: 0, life: 0.45, color: "255,255,255", width: 6 });
    this.rings.push({ x, y, r: blastRadius * 0.7, age: 0, life: 0.3, color: "255,200,90", width: 10 });
    const fire = Math.round(10 + blastRadius * 0.18);
    for (let i = 0; i < fire; i++) {
      const a = this.between(0, Math.PI * 2), s = this.between(30, 90 + blastRadius * 1.2);
      this.add({ kind: "fire", x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s * 0.8 - 40, life: this.between(0.35, 0.8), size: this.between(8, 14) + blastRadius * 0.12, color: this.pick(["#fff3b0", "#ffd25a", "#ff9a2e", "#ff6a1a"]), gravity: -120, drag: 3.2, spin: 0 });
    }
    for (let i = 0, n = Math.round(craterRadius * F.debrisPerCrater * 1.6); i < n; i++) {
      const a = this.between(Math.PI * 1.05, Math.PI * 1.95), s = this.between(160, 200 + craterRadius * 8); // mostly upward fan
      this.add({
        kind: "debris", x: x + this.between(-craterRadius, craterRadius) * 0.5, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s,
        life: this.between(1.2, 2.4), size: this.between(2, 6.5), color: this.pick(this.debrisColors), gravity: 900, drag: 0.15, spin: this.between(-12, 12),
      });
    }
    // smoke: a fast puff plus a slow dark column that lingers
    for (let i = 0, n = Math.round(6 + craterRadius * F.smokePerCrater * 1.6); i < n; i++) {
      const a = this.between(0, Math.PI * 2), s = this.between(10, 70);
      this.add({
        kind: "smoke", x: x + Math.cos(a) * craterRadius * 0.4, y: y + Math.sin(a) * craterRadius * 0.3, vx: Math.cos(a) * s, vy: Math.sin(a) * s - 30,
        life: this.between(1.4, 2.6), size: this.between(12, 22) + craterRadius * 0.15, color: this.pick(["#4a4a4a", "#5a5550", "#6b6560"]), gravity: -40, drag: 1.2, spin: 0,
      });
    }
    for (let i = 0; i < (big ? 10 : 5); i++)
      this.add({ kind: "smoke", x: x + this.between(-12, 12), y: y - i * 6, vx: this.between(-8, 8), vy: this.between(-40, -20), life: this.between(3.5, 5.5), size: this.between(14, 24), color: "#3d3a38", gravity: -6, drag: 0.4, spin: 0 });
    for (let i = 0; i < 18; i++) {
      const a = this.between(0, Math.PI * 2), s = this.between(200, 520);
      this.add({ kind: "spark", x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s - 100, life: this.between(0.4, 0.9), size: this.between(1.5, 2.8), color: "#ffd66b", gravity: 700, drag: 0.8, spin: 0 });
    }
    for (let i = 0; i < 8; i++) this.add({ kind: "ember", x: x + this.between(-20, 20), y, vx: this.between(-60, 60), vy: this.between(-160, -60), life: this.between(1.2, 2.2), size: this.between(1.2, 2.2), color: "#ff8a3d", gravity: 60, drag: 0.9, spin: this.between(2, 6) });
    if (blastRadius >= 60) this.word(big ? this.pick(BIG_WORDS) : this.pick(SMALL_WORDS), x, y - craterRadius - 20, big ? "#ffe14d" : "#ffffff", big ? 34 : 24);
  }

  /** A character got hurt: a few red sparks, a little shake. */
  hit(x: number, y: number, amount: number): void {
    this.trauma = Math.min(1, this.trauma + Math.min(0.35, amount / 200));
    for (let i = 0, n = Math.min(16, 3 + Math.round(amount / 5)); i < n; i++) {
      const a = this.between(0, Math.PI * 2), s = this.between(60, 240);
      this.add({ kind: "spark", x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s - 60, life: this.between(0.3, 0.6), size: this.between(1.5, 3), color: "#ff6b6b", gravity: 600, drag: 1, spin: 0 });
    }
  }

  /** Liquid impact: a tall column of droplets and a foam ring. */
  splash(x: number, y: number, size = 1, color = "#9fd8ff"): void {
    for (let i = 0; i < 28 * size; i++) {
      const a = this.between(Math.PI * 1.3, Math.PI * 1.7), s = this.between(200, 520) * Math.sqrt(size);
      this.add({ kind: "drop", x: x + this.between(-8, 8), y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, life: this.between(0.7, 1.3), size: this.between(1.8, 3.6), color, gravity: 900, drag: 0.3, spin: 0 });
    }
    this.rings.push({ x, y, r: 50 * size, age: 0, life: 0.8, color: "220,245,255", width: 3 });
  }

  muzzle(x: number, y: number, dir: number): void {
    this.flash = Math.min(0.3, this.flash + 0.08);
    this.trauma = Math.min(1, this.trauma + 0.12);
    for (let i = 0; i < 8; i++) this.add({ kind: "fire", x, y, vx: dir * this.between(80, 260), vy: this.between(-60, 30), life: this.between(0.08, 0.2), size: this.between(4, 8), color: "#ffd25a", gravity: 0, drag: 6, spin: 0 });
    for (let i = 0; i < 7; i++) this.add({ kind: "smoke", x, y, vx: dir * this.between(20, 90), vy: this.between(-40, -5), life: this.between(0.8, 1.6), size: this.between(6, 12), color: "#9a958e", gravity: -20, drag: 1.4, spin: 0 });
  }

  /** Coloured marker smoke (flare). */
  flare(x: number, y: number): void {
    for (let i = 0; i < 26; i++) this.add({ kind: "smoke", x: x + this.between(-6, 6), y: y - i * 3, vx: this.between(-15, 15), vy: this.between(-70, -30), life: this.between(2, 3.5), size: this.between(8, 16), color: "#e8463c", gravity: -10, drag: 0.6, spin: 0 });
  }

  emp(x: number, y: number, r: number): void {
    this.flash = Math.min(0.6, this.flash + 0.4);
    this.rings.push({ x, y, r, age: 0, life: 0.7, color: "120,210,255", width: 8 }, { x, y, r: r * 0.6, age: 0, life: 0.5, color: "200,240,255", width: 4 });
    for (let k = 0; k < 7; k++) {
      const a = this.between(0, Math.PI * 2), pts = [{ x, y }];
      let px = x, py = y;
      for (let i = 0; i < 6; i++) { px += Math.cos(a) * r / 6 + this.between(-14, 14); py += Math.sin(a) * r / 6 + this.between(-14, 14); pts.push({ x: px, y: py }); }
      this.bolts.push({ pts, age: 0 });
    }
  }

  tracer(x: number, y: number, x2: number, y2: number): void {
    this.tracers.push({ x, y, x2, y2, age: 0 });
    this.muzzle(x, y, Math.sign(x2 - x) || 1);
  }

  /** Lightning bolt from the sky down to (x, y). */
  lightning(x: number, y: number): void {
    this.flash = 1;
    this.trauma = Math.min(1, this.trauma + 0.5);
    for (let k = 0; k < 2; k++) {
      const pts = [{ x: x + this.between(-60, 60), y: Math.max(-50, y - 700) }];
      for (let i = 1; i <= 12; i++) pts.push({ x: x + this.between(-30, 30) * (1 - i / 12), y: pts[0].y + ((y - pts[0].y) * i) / 12 });
      this.bolts.push({ pts, age: -0.1 * k });
    }
  }

  flyby(x: number, dir: number, y = 120): void { this.flybys.push({ x: x - dir * 900, y, dir, age: 0, life: 3.2 }); }

  /** Continuous effects for burning / poisoned areas; call every frame. */
  zone(kind: "fire" | "gas", x: number, y: number, r: number, dt: number): void {
    const n = kind === "fire" ? r * dt * 0.5 : r * dt * 0.12;
    for (let i = 0; i < n || (i === 0 && this.rng() < n); i++) {
      const a = this.between(0, Math.PI * 2), d = Math.sqrt(this.rng()) * r;
      if (kind === "fire") this.add({ kind: "fire", x: x + Math.cos(a) * d, y: y + Math.abs(Math.sin(a)) * d * 0.4, vx: this.between(-10, 10), vy: this.between(-90, -40), life: this.between(0.3, 0.7), size: this.between(5, 10), color: this.pick(["#ffd25a", "#ff9a2e", "#ff6a1a"]), gravity: -60, drag: 1.5, spin: 0 });
      else this.add({ kind: "gas", x: x + Math.cos(a) * d, y: y + Math.sin(a) * d * 0.6, vx: this.between(-12, 12), vy: this.between(-10, 6), life: this.between(1.6, 2.6), size: this.between(18, 30), color: this.pick(["#8bd13b", "#a6e04f", "#6fae2a"]), gravity: -4, drag: 0.6, spin: 0 });
    }
  }

  /** Call every frame for each flying shell: puffs of smoke at a fixed rate. */
  trail(x: number, y: number, dt: number, color = "#bbb"): void {
    this.smokeClock += dt;
    while (this.smokeClock >= F.shellSmokeEvery) {
      this.smokeClock -= F.shellSmokeEvery;
      this.add({ kind: "smoke", x, y, vx: this.between(-12, 12), vy: this.between(-12, 4), life: this.between(0.5, 1.0), size: this.between(3, 7), color, gravity: -10, drag: 1.5, spin: 0 });
    }
  }

  update(dt: number): void {
    this.trauma = Math.max(0, this.trauma - F.shakeDecay * dt);
    this.flash = Math.max(0, this.flash - dt * 3.5);
    for (const p of this.particles) {
      p.age += dt;
      const damp = Math.max(0, 1 - p.drag * dt);
      p.vx *= damp; p.vy = p.vy * damp + p.gravity * dt;
      p.x += p.vx * dt; p.y += p.vy * dt; p.rot += p.spin * dt;
    }
    this.particles = this.particles.filter((p) => p.age < p.life);
    for (const w of this.words) w.age += dt;
    this.words = this.words.filter((w) => w.age < w.life);
    for (const r of this.rings) r.age += dt;
    this.rings = this.rings.filter((r) => r.age < r.life);
    for (const f of this.flybys) { f.age += dt; f.x += f.dir * 600 * dt; }
    this.flybys = this.flybys.filter((f) => f.age < f.life);
    for (const t of this.tracers) t.age += dt;
    this.tracers = this.tracers.filter((t) => t.age < 0.25);
    for (const b of this.bolts) b.age += dt;
    this.bolts = this.bolts.filter((b) => b.age < 0.35);
  }

  /** Screen-space camera offset in px at time `t` (seconds). Zero when calm. */
  shake(t: number): { x: number; y: number } {
    const k = this.trauma * this.trauma * F.shakeMax;
    return k < 0.01 ? { x: 0, y: 0 } : { x: Math.sin(t * 61.3) * k, y: Math.cos(t * 47.9) * k };
  }

  clear(): void { this.particles.length = 0; this.words.length = 0; this.rings.length = 0; this.flybys.length = 0; this.tracers.length = 0; this.bolts.length = 0; this.trauma = 0; this.flash = 0; }
}
