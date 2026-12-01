import { CONFIG } from "../config";
import type { Character } from "./character";
import { WEAPONS, type WeaponId } from "./weapons";

const A = CONFIG.aim, P = CONFIG.projectile;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const rad = (d: number) => (d * Math.PI) / 180;

export interface AimInput {
  angleUp: boolean;
  angleDown: boolean;
  powerUp: boolean;
  powerDown: boolean;
  /** Fine adjustment (slower). */
  fine: boolean;
}
export const NO_AIM_INPUT: AimInput = { angleUp: false, angleDown: false, powerUp: false, powerDown: false, fine: false };

/** What a shot looks like to the rest of the game. Phase 5 turns this into a projectile; Phase 12 sends it over the network. */
export interface FireEvent {
  shooterId: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** World angle in degrees: 0 = right, 90 = up, 180 = left. */
  angle: number;
  power: number;
  weapon?: WeaponId;
}

/** Relative aim angle -> world angle (0 = right, 90 = up, 180 = left). Facing left mirrors it. */
export const worldAngleDeg = (c: Character) => (c.facing > 0 ? c.aimAngle : 180 - c.aimAngle);

/** Body point the aim originates from (used for mouse aiming). */
export const aimOrigin = (c: Character) => ({ x: c.x, y: c.y - CONFIG.character.height * 0.6 });

/** Where the shot leaves the character. */
export function muzzlePosition(c: Character) {
  const o = aimOrigin(c), a = rad(worldAngleDeg(c));
  return { x: o.x + Math.cos(a) * A.muzzleOffset, y: o.y - Math.sin(a) * A.muzzleOffset };
}

export function launchVelocity(c: Character) {
  const speed = (c.power / 100) * P.maxSpeed * WEAPONS[c.weapon].speedScale, a = rad(worldAngleDeg(c));
  return { vx: Math.cos(a) * speed, vy: -Math.sin(a) * speed };
}

/** Held-key aiming. Ignored unless the character may act. */
export function stepAim(c: Character, input: AimInput, dt: number): void {
  if (!c.canAct) return;
  const k = input.fine ? A.fineScale : 1;
  const da = (input.angleUp ? 1 : 0) - (input.angleDown ? 1 : 0);
  const dp = (input.powerUp ? 1 : 0) - (input.powerDown ? 1 : 0);
  if (da) c.aimAngle = clamp(c.aimAngle + da * A.angleRate * k * dt, 0, 180);
  if (dp) c.power = clamp(c.power + dp * A.powerRate * k * dt, 0, 100);
}

/**
 * Mouse aiming: face the cursor, point at it (upper half-plane only), and set power from the distance.
 * Returns false if the character may not act.
 */
export function aimAtPoint(c: Character, wx: number, wy: number): boolean {
  if (!c.canAct) return false;
  const o = aimOrigin(c), dx = wx - o.x, dy = wy - o.y;
  if (Math.abs(dx) >= 2) c.facing = dx > 0 ? 1 : -1; // turning is free
  let world = (Math.atan2(-dy, dx) * 180) / Math.PI; // -180..180
  if (world < 0) world = dx >= 0 ? 0 : 180; // cursor below the horizon: clamp to flat
  c.aimAngle = clamp(c.facing > 0 ? world : 180 - world, 0, 180);
  c.power = clamp((Math.hypot(dx, dy) / A.mouseMaxDrag) * 100, 0, 100);
  return true;
}

/** Take the shot. One per turn; locks the character (no more moving/aiming) until the next beginTurn(). */
export function fire(c: Character): FireEvent | null {
  if (!c.canAct || c.power < A.minFirePower || c.ammo[c.weapon] === 0) return null;
  const m = muzzlePosition(c), v = launchVelocity(c);
  c.hasFired = true;
  c.moveLeft = 0;
  if (c.ammo[c.weapon] > 0) c.ammo[c.weapon]--;
  return { shooterId: c.id, x: m.x, y: m.y, vx: v.vx, vy: v.vy, angle: worldAngleDeg(c), power: c.power, weapon: c.weapon };
}
