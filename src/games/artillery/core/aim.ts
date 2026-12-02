import { CONFIG } from "../config";
import type { Character } from "./character";
import { CLASSES } from "./classes";
import type { Terrain } from "./terrain";
import { WEAPONS, type ShotId } from "./weapons";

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
  weapon?: ShotId;
  /** Set when this shot is the shooter's ultimate. */
  ult?: boolean;
}

/** Relative aim angle -> world angle (0 = right, 90 = up, 180 = left). Facing left mirrors it. */
export const worldAngleDeg = (c: Character) => (c.facing > 0 ? c.aimAngle : 180 - c.aimAngle);

/** Body point the aim originates from (used for mouse aiming). */
export const aimOrigin = (c: Character) => ({ x: c.x, y: c.y - CONFIG.character.height * 0.6 });

/**
 * Where the shot leaves the character: `muzzleOffset` px along the aim from the chest, but never inside terrain.
 * With a terrain, it stops at the last clear pixel, so hugging a wall or aiming into the ground never spawns the shell inside rock.
 */
export function muzzlePosition(c: Character, t?: Pick<Terrain, "isSolid">) {
  const o = aimOrigin(c), a = rad(worldAngleDeg(c)), ux = Math.cos(a), uy = -Math.sin(a);
  if (!t) return { x: o.x + ux * A.muzzleOffset, y: o.y + uy * A.muzzleOffset };
  let d = 0;
  while (d < A.muzzleOffset && !t.isSolid(o.x + ux * (d + 1), o.y + uy * (d + 1))) d++;
  return { x: o.x + ux * d, y: o.y + uy * d };
}

/** What the character would fire right now: the armed ultimate's projectile or the selected weapon. */
export const shotOf = (c: Character): ShotId => (c.ultArmed && CLASSES[c.cls].shot) || c.weapon;

export function launchVelocity(c: Character) {
  const speed = (c.power / 100) * P.maxSpeed * WEAPONS[shotOf(c)].speedScale, a = rad(worldAngleDeg(c));
  return { vx: Math.cos(a) * speed, vy: -Math.sin(a) * speed };
}

/** Held-key aiming. Ignored unless the character may act. */
export function stepAim(c: Character, input: AimInput, dt: number): void {
  if (!c.canAct) return;
  const k = input.fine ? A.fineScale : 1;
  const da = (input.angleUp ? 1 : 0) - (input.angleDown ? 1 : 0);
  const dp = (input.powerUp ? 1 : 0) - (input.powerDown ? 1 : 0);
  if (da) c.aimAngle = clamp(c.aimAngle + da * A.angleRate * k * dt, -90, 90);
  if (dp) c.power = clamp(c.power + dp * A.powerRate * k * dt, 0, 100);
}

/**
 * Set the relative aim angle (-90 = straight down, 90 = straight up, in front of the soldier). Together with facing
 * (Left / Right turn for free) this covers the full circle. An angle that points behind turns the soldier around.
 */
export function setAim(c: Character, rel: number): void {
  if (rel > 90 || rel < -90) { c.facing = c.facing > 0 ? -1 : 1; rel = (rel > 0 ? 180 : -180) - rel; }
  c.aimAngle = clamp(rel, -90, 90);
}

/** Direct power (hold-to-charge). */
export function setPower(c: Character, p: number): boolean {
  if (!c.canAct || !Number.isFinite(p)) return false;
  c.power = clamp(p, 0, 100);
  return true;
}

/**
 * Mouse aiming: face the cursor, point at it (any direction: a full circle), and set power from the distance.
 * Returns false if the character may not act.
 */
export function aimAtPoint(c: Character, wx: number, wy: number): boolean {
  if (!c.canAct) return false;
  const o = aimOrigin(c), dx = wx - o.x, dy = wy - o.y;
  if (Math.abs(dx) >= 2) c.facing = dx > 0 ? 1 : -1; // turning is free
  const world = (Math.atan2(-dy, dx) * 180) / Math.PI; // -180..180
  let rel = c.facing > 0 ? world : 180 - world;
  if (rel > 180) rel -= 360;
  setAim(c, rel);
  c.power = clamp((Math.hypot(dx, dy) / A.mouseMaxDrag) * 100, 0, 100);
  return true;
}

/** Take the shot. One per turn; locks the character (no more moving/aiming) until the next beginTurn(). */
export function fire(c: Character, t?: Pick<Terrain, "isSolid">): FireEvent | null {
  if (!c.canAct || c.power < A.minFirePower) return null;
  const ult = c.ultArmed && c.ultCharge >= 100 && !!CLASSES[c.cls].shot;
  if (!ult && c.ammo[c.weapon] === 0) return null;
  const shot = ult ? CLASSES[c.cls].shot! : c.weapon;
  const m = muzzlePosition(c, t), v = launchVelocity(c);
  c.hasFired = true;
  c.moveLeft = 0;
  if (ult) { c.ultCharge = 0; c.ultArmed = false; }
  else if (c.ammo[c.weapon] > 0) c.ammo[c.weapon]--;
  return { shooterId: c.id, x: m.x, y: m.y, vx: v.vx, vy: v.vy, angle: worldAngleDeg(c), power: c.power, weapon: shot, ult };
}
