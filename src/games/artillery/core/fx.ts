import { CONFIG } from "../config";
import { mulberry32 } from "./rng";

/**
 * Phase 10: cosmetic effects (debris, smoke, sparks, screen shake). Pure TypeScript with its own seeded rng, no DOM, so it is
 * unit-testable. NOTHING here ever feeds back into the simulation: the host never creates one, each client makes its own.
 */
export type ParticleKind = "debris" | "smoke" | "spark";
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

const F = CONFIG.fx;

export class Fx {
  particles: Particle[] = [];
  /** 0..1; shake strength is trauma squared, so small hits barely register and big ones kick. */
  trauma = 0;
  private rng: () => number;
  private smokeClock = 0;

  constructor(seed = 1) { this.rng = mulberry32(seed); }

  private add(p: Omit<Particle, "age" | "rot">): void {
    if (this.particles.length >= F.maxParticles) this.particles.shift(); // oldest goes first
    this.particles.push({ ...p, age: 0, rot: this.rng() * Math.PI * 2 });
  }
  private between(a: number, b: number) { return a + (b - a) * this.rng(); }

  /** A blast that removed terrain (`craterRadius` > 0) or hit a character: debris, smoke, sparks and a kick of shake. */
  explosion(x: number, y: number, craterRadius: number, blastRadius: number): void {
    this.trauma = Math.min(1, this.trauma + blastRadius * F.shakePerBlast);
    for (let i = 0, n = Math.round(craterRadius * F.debrisPerCrater); i < n; i++) {
      const a = this.between(Math.PI * 1.05, Math.PI * 1.95), s = this.between(120, 120 + craterRadius * 7); // mostly upward fan
      this.add({
        kind: "debris", x: x + this.between(-craterRadius, craterRadius) * 0.5, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s,
        life: this.between(0.9, 1.8), size: this.between(2, 5.5), color: F.debrisColors[Math.floor(this.rng() * F.debrisColors.length)],
        gravity: 900, drag: 0.15, spin: this.between(-9, 9),
      });
    }
    for (let i = 0, n = Math.round(craterRadius * F.smokePerCrater); i < n; i++) {
      const a = this.between(0, Math.PI * 2), s = this.between(10, 60);
      this.add({
        kind: "smoke", x: x + Math.cos(a) * craterRadius * 0.4, y: y + Math.sin(a) * craterRadius * 0.3, vx: Math.cos(a) * s, vy: Math.sin(a) * s - 25,
        life: this.between(1.2, 2.4), size: this.between(10, 20) + craterRadius * 0.12, color: "#555", gravity: -30, drag: 1.2, spin: 0,
      });
    }
    for (let i = 0; i < 10; i++) {
      const a = this.between(0, Math.PI * 2), s = this.between(180, 420);
      this.add({ kind: "spark", x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s - 80, life: this.between(0.3, 0.7), size: this.between(1.5, 2.5), color: "#ffd66b", gravity: 700, drag: 0.8, spin: 0 });
    }
  }

  /** A character got hurt: a few red sparks, a little shake. */
  hit(x: number, y: number, amount: number): void {
    this.trauma = Math.min(1, this.trauma + Math.min(0.35, amount / 200));
    for (let i = 0, n = Math.min(14, 3 + Math.round(amount / 6)); i < n; i++) {
      const a = this.between(0, Math.PI * 2), s = this.between(60, 220);
      this.add({ kind: "spark", x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s - 60, life: this.between(0.3, 0.6), size: this.between(1.5, 3), color: "#ff6b6b", gravity: 600, drag: 1, spin: 0 });
    }
  }

  /** Water impact: droplets. */
  splash(x: number, y: number): void {
    for (let i = 0; i < 16; i++) {
      const a = this.between(Math.PI * 1.15, Math.PI * 1.85), s = this.between(120, 340);
      this.add({ kind: "spark", x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, life: this.between(0.5, 0.9), size: this.between(1.5, 3), color: "#9fd8ff", gravity: 900, drag: 0.3, spin: 0 });
    }
  }

  /** Call every frame for each flying shell: puffs of smoke at a fixed rate. */
  trail(x: number, y: number, dt: number): void {
    this.smokeClock += dt;
    while (this.smokeClock >= F.shellSmokeEvery) {
      this.smokeClock -= F.shellSmokeEvery;
      this.add({ kind: "smoke", x, y, vx: this.between(-12, 12), vy: this.between(-12, 4), life: this.between(0.5, 0.9), size: this.between(3, 6), color: "#bbb", gravity: -10, drag: 1.5, spin: 0 });
    }
  }

  update(dt: number): void {
    this.trauma = Math.max(0, this.trauma - F.shakeDecay * dt);
    for (const p of this.particles) {
      p.age += dt;
      const damp = Math.max(0, 1 - p.drag * dt);
      p.vx *= damp; p.vy = p.vy * damp + p.gravity * dt;
      p.x += p.vx * dt; p.y += p.vy * dt; p.rot += p.spin * dt;
    }
    this.particles = this.particles.filter((p) => p.age < p.life);
  }

  /** Screen-space camera offset in px at time `t` (seconds). Zero when calm. */
  shake(t: number): { x: number; y: number } {
    const k = this.trauma * this.trauma * F.shakeMax;
    return k < 0.01 ? { x: 0, y: 0 } : { x: Math.sin(t * 61.3) * k, y: Math.cos(t * 47.9) * k };
  }

  clear(): void { this.particles.length = 0; this.trauma = 0; }
}
