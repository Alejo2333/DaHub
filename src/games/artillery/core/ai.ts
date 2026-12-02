import { CONFIG } from "../config";
import { aimOrigin, fire, type FireEvent } from "./aim";
import { allies, type Character } from "./character";
import { CLASSES } from "./classes";
import { blastStrength } from "./explosion";
import { Projectile, stepProjectile, type Impact } from "./projectile";
import type { Terrain } from "./terrain";
import { windAccel } from "./wind";
import { hasAmmo, WEAPON_ORDER, WEAPONS, type ShotId } from "./weapons";

/**
 * Phase 9: AI opponents. Pure TypeScript, no host imports, deterministic given (world, rng).
 *
 * The AI plays by the SAME rules as a human: it picks a weapon, aims (as a point, exactly like the mouse) and fires through the
 * normal Match commands. It never edits the world. To choose a shot it dry-runs the real flight (`fire()` on a throw-away copy of
 * the shooter + `stepProjectile`, which never mutates terrain or characters), so predictions are exact for every weapon
 * including the bouncing grenade. Difficulty only adds human-like error to the final angle/power and changes how greedy it is.
 */

export type AiLevel = "easy" | "normal" | "hard";
export const AI_LEVELS: readonly AiLevel[] = ["easy", "normal", "hard"];
export const isAiLevel = (x: unknown): x is AiLevel => typeof x === "string" && (AI_LEVELS as readonly string[]).includes(x);

/** What the AI may look at: the same things a human sees. */
export interface AiWorld {
  terrain: Terrain;
  chars: readonly Character[];
  /** Current turn's wind fraction (Match.wind). */
  wind: number;
}

export interface AiPlan {
  weapon: ShotId;
  /** The shot is the shooter's ultimate (arm it instead of selecting a weapon). */
  ult: boolean;
  /** Facing and aim angle relative to facing, exactly as stored on a Character (before error is applied). */
  facing: 1 | -1;
  angle: number;
  power: number;
  /** World point to hand to Match.aimPoint (reproduces facing, angle and power through aimAtPoint). */
  aim: { x: number; y: number };
  targetId: string | null;
  /** Predicted value of the shot (damage dealt - self damage + bonuses); mostly for tests/debug. */
  value: number;
}

const A = CONFIG.ai, H = CONFIG.character.height;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Throw-away copy of a character: fire() mutates ammo/aim state, and the real character must stay untouched. */
function clone(c: Character): Character {
  return Object.assign(Object.create(Object.getPrototypeOf(c)), c, { ammo: { ...c.ammo } }) as Character;
}

export interface ShotResult { impact: Impact | null; shot: FireEvent }

/** Dry-run one shot to its end with the real projectile code. Returns null if the shot would be refused (no ammo, power too low). */
export function simulateShot(w: AiWorld, me: Character, weapon: ShotId, facing: 1 | -1, angle: number, power: number): ShotResult | null {
  const k = clone(me), ult = CLASSES[me.cls].shot === weapon && !(WEAPON_ORDER as readonly string[]).includes(weapon);
  if (ult) { k.ultArmed = true; k.ultCharge = 100; } else { k.weapon = weapon as typeof k.weapon; k.ultArmed = false; }
  k.facing = facing; k.aimAngle = angle; k.power = power;
  const shot = fire(k, w.terrain);
  if (!shot) return null;
  const p = Projectile.fromFire(-1, shot), accel = windAccel(w.wind), dt = CONFIG.projectile.fixedDt;
  for (let i = 0; i < 12 / dt; i++) {
    const hit = stepProjectile(p, w.terrain, w.chars, accel, dt);
    if (hit) return { impact: hit, shot };
  }
  return { impact: null, shot };
}

/** Predicted outcome of an impact: value for the shooter. Explosion maths mirrors core/explosion.ts + Match damage. */
export function scoreImpact(w: AiWorld, me: Character, weapon: ShotId, impact: Impact | null, selfWeight: number): { value: number; target: string | null } {
  const W = WEAPONS[weapon];
  const R = W.ai?.blast ?? W.explosion.blastRadius, D = W.ai?.damage ?? W.maxDamage;
  let value = 0, best = 0, target: string | null = null;
  const explodes = !!impact && (impact.kind === "terrain" || impact.kind === "character" || impact.kind === "fuse");
  for (const c of w.chars) {
    if (!c.alive || c.submerged) continue;
    const bx = c.x, by = c.y - H / 2;
    if (impact && explodes) {
      const st = blastStrength(w.terrain, impact.x, impact.y, bx, by, R, W.explosion.craterRadius);
      if (st > 0) {
        const dmg = Math.min(c.hp, Math.max(1, Math.ceil(st * D * CLASSES[c.cls].damageTaken)));
        if (c === me || allies(me, c)) { value -= dmg * selfWeight + (dmg >= c.hp ? A.suicidePenalty * (c === me ? 1 : 0.5) : 0); continue; }
        value += dmg + (dmg >= c.hp ? A.killBonus : 0);
        if (dmg > best) { best = dmg; target = c.id; }
      }
    }
    // Shaping: a small pull towards the nearest enemy so the coarse search has a gradient to follow when nothing is hit yet.
    if (c !== me && !allies(me, c) && impact) {
      const d = Math.hypot(bx - impact.x, by - impact.y);
      value += A.shaping * Math.max(0, 1 - d / A.shapingRange);
    }
  }
  return { value, target };
}

/** Box-Muller normal(0,1) from the deterministic rng. */
const gauss = (rng: () => number) => Math.sqrt(-2 * Math.log(Math.max(1e-12, rng()))) * Math.cos(2 * Math.PI * rng());

interface Cand { weapon: ShotId; facing: 1 | -1; angle: number; power: number; value: number; target: string | null }

/**
 * Choose a shot for `me` (the active character). Returns null when no shot is worth taking (every option hurts the shooter more
 * than the enemies), in which case the Match passes the turn.
 */
export function planShot(w: AiWorld, me: Character, level: AiLevel, rng: () => number): AiPlan | null {
  const L = A.levels[level];
  const enemies = w.chars.filter((c) => c !== me && !allies(me, c) && c.alive && !c.submerged);
  if (enemies.length === 0) return null;
  const ultShot = CLASSES[me.cls].shot;
  const weapons: ShotId[] = WEAPON_ORDER.filter((id) => hasAmmo(me, id) && (L.weapons as readonly string[]).includes(id));
  if (ultShot && me.ultCharge >= 100 && level !== "easy") weapons.push(ultShot);
  if (weapons.length === 0) return null;

  const evalAt = (weapon: ShotId, facing: 1 | -1, angle: number, power: number): Cand | null => {
    const r = simulateShot(w, me, weapon, facing, angle, power);
    if (!r) return null;
    const s = scoreImpact(w, me, weapon, r.impact, L.selfWeight);
    // Limited-ammo weapons are kept for when they are clearly worth it.
    const thrift = weapon === ultShot && !(WEAPON_ORDER as readonly string[]).includes(weapon) ? A.ultBonus : WEAPONS[weapon].ammo > 0 ? A.ammoThrift : 1;
    return { weapon, facing, angle, power, value: s.value * thrift, target: s.target };
  };

  const all: Cand[] = [];
  for (const weapon of weapons) {
    const coarse: Cand[] = [];
    for (const facing of [1, -1] as const)
      for (let angle = A.search.angleMin; angle <= A.search.angleMax; angle += A.search.coarseAngle)
        for (let power = A.search.powerMin; power <= 100; power += A.search.coarsePower) {
          const c = evalAt(weapon, facing, angle, power);
          if (c) coarse.push(c);
        }
    coarse.sort((a, b) => b.value - a.value);
    // Refine the few best coarse cells in two passes (each halves the cell around the current best).
    for (const seed of coarse.slice(0, A.search.refineTop)) {
      let best = seed, da = A.search.coarseAngle, dp = A.search.coarsePower;
      for (let pass = 0; pass < A.search.refinePasses; pass++) {
        da /= 2; dp /= 2;
        const centre = best;
        for (let i = -2; i <= 2; i++) for (let j = -2; j <= 2; j++) {
          if (!i && !j) continue;
          const c = evalAt(weapon, centre.facing, clamp(centre.angle + i * da, 0, 180), clamp(centre.power + j * dp, A.search.powerMin, 100));
          if (c && c.value > best.value) best = c;
        }
      }
      all.push(best);
    }
  }
  if (all.length === 0) return null;
  all.sort((a, b) => b.value - a.value);

  // Softer levels sometimes settle for the 2nd..Nth best idea instead of the very best.
  const pickFrom = all.slice(0, Math.max(1, L.pickTop));
  const chosen = pickFrom[Math.min(pickFrom.length - 1, Math.floor(rng() * pickFrom.length))];
  if (chosen.value <= A.minValue) return null;

  // Human-like error on what is actually dialled in.
  const angle = clamp(chosen.angle + gauss(rng) * L.angleError, 0, 180);
  const power = clamp(chosen.power + gauss(rng) * L.powerError, CONFIG.aim.minFirePower + 1, 100);
  const world = chosen.facing > 0 ? angle : 180 - angle, a = (world * Math.PI) / 180;
  const o = aimOrigin(me), dist = (power / 100) * CONFIG.aim.mouseMaxDrag;
  return {
    weapon: chosen.weapon, ult: chosen.weapon === ultShot && !(WEAPON_ORDER as readonly string[]).includes(chosen.weapon), facing: chosen.facing, angle, power,
    aim: { x: o.x + Math.cos(a) * dist, y: o.y - Math.sin(a) * dist },
    targetId: chosen.target, value: chosen.value,
  };
}
