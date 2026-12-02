import { CONFIG } from "../config";
import type { FireEvent } from "./aim";
import { type Ball, stepBall } from "./ballistics";
import type { Character } from "./character";
import type { Terrain } from "./terrain";
import { WEAPONS, type ShotId, type Weapon } from "./weapons";

const P = CONFIG.projectile, C = CONFIG.character;

export type ImpactKind = "terrain" | "character" | "water" | "out" | "timeout" | "fuse";
export interface Impact {
  kind: ImpactKind;
  x: number;
  y: number;
  /** Character that was hit (kind === "character"). */
  targetId?: string;
}

/**
 * A shell in flight. Stepped with the SAME stepBall() + 2 px segment march as the Phase 4 preview, at the same fixed
 * step, so against terrain the real flight ends exactly where the preview said it would.
 * Phase 5 only detects impacts; what an impact DOES (explosion, damage, craters) is Phase 6/7.
 */
export class Projectile {
  readonly ball: Ball;
  age = 0;
  alive = true;
  impact: Impact | null = null;
  /** Recent positions for the trail (render only). */
  trail: { x: number; y: number }[] = [];
  /** Shooter becomes hittable once the shell has left their body box (or after the grace period). */
  shooterClear = false;
  readonly weaponId: ShotId;
  /** Bounces so far (bouncing weapons only). */
  bounces = 0;
  constructor(readonly id: number, readonly shooterId: string, e: FireEvent) {
    this.weaponId = e.weapon ?? "shell";
    this.ball = { x: e.x, y: e.y, vx: e.vx, vy: e.vy };
  }
  get x() { return this.ball.x; }
  get y() { return this.ball.y; }
  /** Wind fraction/accel are NOT stored: the caller passes the current turn's wind each step. */
  static fromFire(id: number, e: FireEvent) { return new Projectile(id, e.shooterId, e); }
}

/** Is the point inside the character's hit box (body box + hitRadius)? Feet-position model: rows [y-height, y]. */
export function pointHitsCharacter(c: Character, px: number, py: number): boolean {
  const r = P.hitRadius;
  return px >= c.x - C.wallHalfWidth - r && px <= c.x + C.wallHalfWidth + r && py >= c.y - C.height - r && py <= c.y + r;
}

/** Characters that can be hit: alive and not submerged (drowned). */
const targetable = (c: Character) => c.alive && !c.submerged;

/**
 * Advance one fixed step. `wind` = horizontal acceleration in px/s^2 (windAccel(windForTurn(...))).
 * Returns the impact if the projectile ended this step (it is then `alive = false`), else null.
 * Check order per 2 px sample matches the preview (terrain first), then characters; first sample along the path wins.
 */
export function stepProjectile(p: Projectile, t: Terrain, chars: readonly Character[], wind: number, dt: number = P.fixedDt): Impact | null {
  if (!p.alive) return null;
  const WP: Weapon = WEAPONS[p.weaponId];
  const px = p.ball.x, py = p.ball.y;
  stepBall(p.ball, dt, wind, WP.windInfluence, WP.drag * t.dragScale, WP.gravityScale * t.gravityScale);
  p.age += dt;
  const { x, y } = p.ball;
  const W = CONFIG.world.width, waterLevel = t.waterLevel;

  const n = Math.max(1, Math.ceil(Math.hypot(x - px, y - py) / 2));
  let fx = px, fy = py; // last sample known to be free of terrain (where a bouncing shell is put back to)
  for (let i = 1; i <= n; i++) {
    const sx = px + ((x - px) * i) / n, sy = py + ((y - py) * i) / n;
    if (t.isSolid(sx, sy)) {
      if (!WP.bounce || sy >= waterLevel) return end(p, { kind: sy >= waterLevel ? "water" : "terrain", x: sx, y: sy });
      bounce(p, t, sx, sy, fx, fy, WP.bounce);
      p.trail.push({ x: p.ball.x, y: p.ball.y });
      if (p.trail.length > P.trailLength) p.trail.shift();
      return p.age >= WP.bounce.fuse ? end(p, { kind: "fuse", x: p.ball.x, y: p.ball.y }) : null;
    }
    fx = sx; fy = sy;
    for (const c of chars) {
      if (!targetable(c)) continue;
      if (c.id === p.shooterId) {
        if (!p.shooterClear) {
          if (pointHitsCharacter(c, sx, sy)) continue; // still inside own body: ignore
          p.shooterClear = true; // left the body: from now on the shooter can be hit
        }
        if (p.age < P.shooterGrace) continue;
      }
      if (pointHitsCharacter(c, sx, sy)) return end(p, { kind: "character", x: sx, y: sy, targetId: c.id });
    }
  }
  if (y >= waterLevel) {
    const k = (waterLevel - py) / (y - py || 1);
    return end(p, { kind: "water", x: px + (x - px) * k, y: waterLevel });
  }
  if (x < 0 || x > W) return end(p, { kind: "out", x: x < 0 ? 0 : W, y });
  if (WP.bounce ? p.age >= WP.bounce.fuse : p.age >= WP.lifetime) return end(p, WP.bounce ? { kind: "fuse", x, y } : { kind: "timeout", x, y });
  p.trail.push({ x, y });
  if (p.trail.length > P.trailLength) p.trail.shift();
  return null;
}

/**
 * Reflect a bouncing shell off the terrain. The surface normal points away from the solid pixels around the contact (7x7 box, deterministic);
 * the shell goes back to the last free sample, velocity loses `restitution` on the normal and some tangential speed, and nearly-stopped shells rest.
 */
function bounce(p: Projectile, t: Terrain, sx: number, sy: number, fx: number, fy: number, B: { restitution: number; restSpeed: number }): void {
  let nx = 0, ny = 0;
  const cx = Math.round(sx), cy = Math.round(sy);
  for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) if (t.isSolid(cx + dx, cy + dy)) { nx -= dx; ny -= dy; }
  let len = Math.hypot(nx, ny);
  if (len < 1e-6) { nx = -p.ball.vx; ny = -p.ball.vy; len = Math.hypot(nx, ny) || 1; } // isolated pixel: bounce straight back
  nx /= len; ny /= len;
  const b = p.ball, vn = b.vx * nx + b.vy * ny;
  if (vn < 0) { // moving into the surface
    const tx = b.vx - vn * nx, ty = b.vy - vn * ny; // tangential part keeps most of its speed (friction)
    b.vx = tx * 0.8 - B.restitution * vn * nx;
    b.vy = ty * 0.8 - B.restitution * vn * ny;
  }
  if (Math.hypot(b.vx, b.vy) < B.restSpeed) { b.vx = 0; b.vy = 0; }
  b.x = fx; b.y = fy;
  p.bounces++;
}

function end(p: Projectile, i: Impact): Impact {
  p.alive = false;
  p.impact = i;
  p.ball.x = i.x;
  p.ball.y = i.y;
  return i;
}
