import { CONFIG } from "../config";
import { stepBall } from "./ballistics";
import { Character } from "./character";
import type { MatchEvent, MatchPhase, MatchSnapshot } from "./match";
import { Projectile } from "./projectile";
import { WEAPONS } from "./weapons";
import { Terrain } from "./terrain";
import { windAccel, windForTurn } from "./wind";

/**
 * Client-side mirror of the host's Match. Never simulates gameplay: it copies each published snapshot, carves the same craters
 * into its own terrain (so only craters travel over the network, not bitmaps) and smooths what it draws.
 * Exposes the same shape the renderer reads from a local Match (terrain, chars, projectiles, wind, ...).
 */
export class MatchView {
  readonly terrain: Terrain;
  chars: Character[] = [];
  projectiles: Projectile[] = [];
  phase: MatchPhase = "turn";
  turn = 0;
  currentId: string | null = null;
  timeLeft = 0;
  winnerId: string | null = null;
  private targets = new Map<string, { x: number; y: number }>();
  private craterCount = 0;
  private lastEvent = -1;

  constructor(readonly seed: number) {
    this.terrain = Terrain.generate(seed);
  }

  get wind(): number { return windForTurn(this.seed, Math.max(0, this.turn)); }
  get current(): Character | null { return this.chars.find((c) => c.id === this.currentId) ?? null; }

  /**
   * Take a snapshot. Returns the events that are new since the previous call (none on the very first snapshot, so joining mid-match
   * doesn't replay history). `snap` skips position smoothing (first snapshot / tests).
   */
  apply(s: MatchSnapshot, snap = false): MatchEvent[] {
    for (let i = this.craterCount; i < s.craters.length; i++) this.terrain.carveCircle(s.craters[i][0], s.craters[i][1], s.craters[i][2]);
    this.craterCount = Math.max(this.craterCount, s.craters.length);

    this.phase = s.phase; this.turn = s.turn; this.currentId = s.currentId; this.timeLeft = s.timeLeft; this.winnerId = s.winnerId;

    const first = this.chars.length === 0;
    for (const cs of s.chars) {
      let c = this.chars.find((k) => k.id === cs.id);
      if (!c) { c = new Character(cs.id, cs.name, cs.color, cs.x, cs.y); this.chars.push(c); }
      const far = Math.hypot(c.x - cs.x, c.y - cs.y) > 120;
      this.targets.set(c.id, { x: cs.x, y: cs.y });
      if (snap || first || far) { c.x = cs.x; c.y = cs.y; }
      c.name = cs.name; c.color = cs.color; c.vy = cs.vy; c.kvx = cs.kvx; c.facing = cs.facing; c.grounded = cs.grounded; c.moving = cs.moving;
      c.walkPhase = cs.walkPhase; c.submerged = cs.submerged; c.hp = cs.hp; c.maxHp = cs.maxHp; c.alive = cs.alive; c.moveLeft = cs.moveLeft;
      c.moveAllowance = cs.moveAllowance; c.aimAngle = cs.aimAngle; c.power = cs.power; c.hasFired = cs.hasFired; c.turnActive = cs.turnActive; c.weapon = cs.weapon; c.ammo = { ...cs.ammo };
    }

    const live = new Set(s.shells.map((p) => p.id));
    for (const p of this.projectiles) if (!live.has(p.id)) p.alive = false;
    for (const sh of s.shells) {
      let p = this.projectiles.find((k) => k.id === sh.id);
      if (!p) { p = new Projectile(sh.id, sh.shooterId, { shooterId: sh.shooterId, x: sh.x, y: sh.y, vx: sh.vx, vy: sh.vy, angle: 0, power: 0, weapon: sh.weapon }); this.projectiles.push(p); }
      p.ball.x = sh.x; p.ball.y = sh.y; p.ball.vx = sh.vx; p.ball.vy = sh.vy;
    }

    const fresh = first && this.lastEvent < 0 ? [] : s.events.filter((e) => e.n > this.lastEvent);
    for (const e of s.events) this.lastEvent = Math.max(this.lastEvent, e.n);
    return fresh;
  }

  /** Per-frame smoothing: glide characters toward the latest snapshot and fly shells on between snapshots (visual only). */
  update(dt: number): void {
    const k = 1 - Math.exp(-30 * dt);
    for (const c of this.chars) {
      const t = this.targets.get(c.id);
      if (!t) continue;
      c.x += (t.x - c.x) * k;
      c.y += (t.y - c.y) * k;
    }
    const wind = windAccel(this.wind);
    for (const p of this.projectiles) {
      if (p.alive) {
        stepBall(p.ball, dt, wind, WEAPONS[p.weaponId].windInfluence);
        p.trail.push({ x: p.ball.x, y: p.ball.y });
        if (p.trail.length > CONFIG.projectile.trailLength) p.trail.shift();
      } else p.trail.shift();
    }
    this.projectiles = this.projectiles.filter((p) => p.alive || p.trail.length > 0);
  }
}
