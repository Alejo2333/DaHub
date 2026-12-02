import { CONFIG } from "../config";
import type { Terrain } from "./terrain";

/**
 * Shared projectile math. The Phase 4 preview uses it now; Phase 5 real projectiles MUST call the same
 * stepBall() with the same fixed step so the preview matches the actual flight exactly.
 */
export interface Ball {
  x: number;
  y: number;
  vx: number;
  vy: number;
}

/**
 * Semi-implicit Euler: velocity first, then position. Gravity + wind + quadratic air drag (a = -k |v| v).
 * Drag makes long shots realistic: the shell slows down, the descent is steeper than the climb, and range falls off at high power.
 * `wind` is a horizontal acceleration in px/s^2 (+ = blows right), already scaled by the turn's wind strength;
 * the weapon's `windInfluence` is applied here so preview and real projectile can't disagree.
 */
export function stepBall(b: Ball, dt: number = CONFIG.projectile.fixedDt, wind = 0, influence: number = CONFIG.projectile.windInfluence, drag: number = CONFIG.projectile.drag, gravityScale = 1): void {
  if (drag > 0) {
    const k = Math.min(1, drag * Math.hypot(b.vx, b.vy) * dt);
    b.vx -= b.vx * k;
    b.vy -= b.vy * k;
  }
  b.vx += wind * influence * dt;
  b.vy += CONFIG.projectile.gravity * gravityScale * dt;
  b.x += b.vx * dt;
  b.y += b.vy * dt;
}

/** First solid pixel along a segment, sampled every <=2 px so fast shots can't tunnel through thin terrain. */
export function marchHit(t: Terrain, x0: number, y0: number, x1: number, y1: number): { x: number; y: number } | null {
  const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / 2));
  for (let i = 1; i <= n; i++) {
    const px = x0 + ((x1 - x0) * i) / n;
    const py = y0 + ((y1 - y0) * i) / n;
    if (t.isSolid(px, py)) return { x: px, y: py };
  }
  return null;
}

export type TrajectoryEnd = "terrain" | "water" | "out" | "timeout";
/** Wind as a constant or as a function of flight time (storm gusts). */
export type WindFn = number | ((age: number) => number);
const windAtAge = (w: WindFn, age: number) => (typeof w === "number" ? w : w(age));
export interface Trajectory {
  points: { x: number; y: number }[];
  end: TrajectoryEnd;
  /** Where it ended (impact / splash / leaving the world); null on timeout. */
  hit: { x: number; y: number } | null;
}

export function simulateTrajectory(
  t: Terrain,
  x: number,
  y: number,
  vx: number,
  vy: number,
  maxTime: number = CONFIG.preview.maxTime,
  wind: WindFn = 0,
  influence: number = CONFIG.projectile.windInfluence,
  drag: number = CONFIG.projectile.drag,
  gravityScale = 1,
  waterLevel: number = t.waterLevel ?? CONFIG.world.waterLevel,
): Trajectory {
  const dt = CONFIG.projectile.fixedDt, b: Ball = { x, y, vx, vy }, points = [{ x, y }];
  const W = CONFIG.world.width;
  for (let i = 0; i < maxTime / dt; i++) {
    const px = b.x, py = b.y;
    stepBall(b, dt, windAtAge(wind, i * dt), influence, drag * (t.dragScale ?? 1), gravityScale * (t.gravityScale ?? 1));
    const hit = marchHit(t, px, py, b.x, b.y);
    if (hit) {
      points.push(hit);
      return { points, end: hit.y >= waterLevel ? "water" : "terrain", hit };
    }
    if (b.y >= waterLevel) {
      const k = (waterLevel - py) / (b.y - py || 1);
      const p = { x: px + (b.x - px) * k, y: waterLevel };
      points.push(p);
      return { points, end: "water", hit: p };
    }
    if (b.x < 0 || b.x > W) {
      const p = { x: b.x < 0 ? 0 : W, y: b.y };
      points.push(p);
      return { points, end: "out", hit: p };
    }
    points.push({ x: b.x, y: b.y });
  }
  return { points, end: "timeout", hit: null };
}
