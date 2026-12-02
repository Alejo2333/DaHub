import { CONFIG } from "../config";
import { applyKnockback, type Character } from "./character";
import type { Impact } from "./projectile";
import type { Rect, Terrain } from "./terrain";

const E = CONFIG.explosion, H = CONFIG.character.height;

export interface ExplosionParams {
  craterRadius: number;
  blastRadius: number;
  knockbackSpeed: number;
  lift: number;
}
/** Defaults for the Phase 5 shell; Phase 8 weapons pass their own. */
export const DEFAULT_EXPLOSION: ExplosionParams = { craterRadius: E.craterRadius, blastRadius: E.blastRadius, knockbackSpeed: E.knockbackSpeed, lift: E.lift };

export interface Affected {
  id: string;
  /** Distance from the blast centre to the character's body centre, px. */
  dist: number;
  /** 0..1 push strength (1 at the centre, 0 at blastRadius). Phase 7 turns this into damage. */
  strength: number;
}
export interface Explosion {
  x: number;
  y: number;
  craterRadius: number;
  blastRadius: number;
  /** Rect the renderer must refresh (null if the blast removed no terrain). */
  dirty: Rect | null;
  affected: Affected[];
}

/**
 * Cover: fraction of a blast that reaches (bx, by) from (x, y). Solid terrain on the line between them soaks it up
 * (each solid px counts; harder materials count more), so hiding behind a hill or a wall really protects you.
 * Pixels within `skip` of the centre are ignored (the crater removes them / the AI can't know the crater yet).
 */
export function coverFactor(t: Terrain, x: number, y: number, bx: number, by: number, skip = 0): number {
  const d = Math.hypot(bx - x, by - y), n = Math.ceil(d / 2);
  let solid = 0;
  for (let i = 1; i < n; i++) {
    const k = i / n;
    if (k * d <= skip) continue;
    const m = t.materialAt(x + (bx - x) * k, y + (by - y) * k);
    if (m) solid += m === 1 ? 2 : 3.5;
  }
  return 1 - Math.min(E.maxCover, solid / E.coverPx);
}

/** 0..1 blast strength at distance `dist` (linear falloff) times cover. */
export function blastStrength(t: Terrain, x: number, y: number, bx: number, by: number, radius: number, skip = 0): number {
  const dist = Math.hypot(bx - x, by - y);
  if (dist >= radius) return 0;
  return (1 - dist / radius) * coverFactor(t, x, y, bx, by, skip);
}

/**
 * Blow something up at (x, y): carve a crater, then push every character in range away from the centre.
 * Deterministic; call it in the same order on every client. Pushes are unmetered (see Character.kvx) and no damage is dealt yet.
 * Characters keep their position; terrain removed under them simply makes the normal physics drop them.
 */
export function explode(t: Terrain, chars: readonly Character[], x: number, y: number, p: ExplosionParams = DEFAULT_EXPLOSION): Explosion {
  const dirty = t.carveCircle(x, y, p.craterRadius);
  const affected: Affected[] = [];
  for (const c of chars) {
    if (c.submerged || !c.alive) continue;
    const dx = c.x - x, dy = c.y - H / 2 - y, dist = Math.hypot(dx, dy);
    if (dist >= p.blastRadius) continue;
    const strength = (1 - dist / p.blastRadius) * coverFactor(t, x, y, c.x, c.y - H / 2);
    if (strength <= 0) continue;
    // Direction away from the blast; dead centre pushes straight up.
    const ux = dist > 1e-6 ? dx / dist : 0, uy = dist > 1e-6 ? dy / dist : -1;
    applyKnockback(c, ux * strength * p.knockbackSpeed, uy * strength * p.knockbackSpeed - strength * p.lift);
    affected.push({ id: c.id, dist, strength });
  }
  return { x, y, craterRadius: p.craterRadius, blastRadius: p.blastRadius, dirty, affected };
}

/** Which impacts explode: ground, direct hits and grenade fuses. Water splashes, leaving the map and timeouts do not. */
export const impactExplodes = (i: Impact) => i.kind === "terrain" || i.kind === "character" || i.kind === "fuse";

/** Convenience: explode an impact if it should. */
export function explodeImpact(t: Terrain, chars: readonly Character[], i: Impact, p?: ExplosionParams): Explosion | null {
  return impactExplodes(i) ? explode(t, chars, i.x, i.y, p) : null;
}
