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
    const strength = 1 - dist / p.blastRadius;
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
