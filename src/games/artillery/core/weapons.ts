import { CONFIG } from "../config";
import type { Character } from "./character";
import type { ExplosionParams } from "./explosion";

export type WeaponId = "shell" | "heavy" | "mini" | "grenade";
export const WEAPON_ORDER: readonly WeaponId[] = ["shell", "heavy", "mini", "grenade"];
export const isWeaponId = (x: unknown): x is WeaponId => typeof x === "string" && (WEAPON_ORDER as readonly string[]).includes(x);

export interface Weapon {
  id: WeaponId;
  name: string;
  /** Starting ammo per character; -1 = unlimited. */
  ammo: number;
  /** Multiplies launch speed (power 100 % = maxSpeed * speedScale). */
  speedScale: number;
  /** How strongly wind pushes this shell (stepBall). */
  windInfluence: number;
  /** Seconds before an unexploded shell is removed (non-bouncing weapons). */
  lifetime: number;
  explosion: ExplosionParams;
  /** Damage at the blast centre (scaled by Explosion.affected[].strength). */
  maxDamage: number;
  radius: number;
  color: string;
  /** Bouncing weapons (grenade): bounce off terrain instead of exploding, explode after `fuse` s or on touching a character. */
  bounce?: { restitution: number; fuse: number; restSpeed: number };
}

const P = CONFIG.projectile, E = CONFIG.explosion;
const make = (id: Exclude<WeaponId, "shell">): Weapon => {
  const w = CONFIG.weapons[id];
  const bounce = "restitution" in w ? { restitution: w.restitution, fuse: w.fuse, restSpeed: w.restSpeed } : undefined;
  return {
    id, name: w.name, ammo: w.ammo, speedScale: w.speedScale, windInfluence: w.windInfluence, lifetime: P.lifetime,
    explosion: { craterRadius: w.craterRadius, blastRadius: w.blastRadius, knockbackSpeed: w.knockbackSpeed, lift: w.lift },
    maxDamage: w.maxDamage, radius: w.radius, color: w.color, bounce,
  };
};

export const WEAPONS: Record<WeaponId, Weapon> = {
  shell: {
    id: "shell", name: "Shell", ammo: -1, speedScale: 1, windInfluence: P.windInfluence, lifetime: P.lifetime,
    explosion: { craterRadius: E.craterRadius, blastRadius: E.blastRadius, knockbackSpeed: E.knockbackSpeed, lift: E.lift },
    maxDamage: CONFIG.match.maxDamage, radius: P.radius, color: "#2b2b3a",
  },
  heavy: make("heavy"),
  mini: make("mini"),
  grenade: make("grenade"),
};

export const startingAmmo = (): Record<WeaponId, number> => ({ shell: WEAPONS.shell.ammo, heavy: WEAPONS.heavy.ammo, mini: WEAPONS.mini.ammo, grenade: WEAPONS.grenade.ammo });
export const hasAmmo = (c: Character, id: WeaponId) => c.ammo[id] !== 0;

/** Pick a weapon for this turn's shot. Only while the character may act, only if ammo is left. */
export function selectWeapon(c: Character, id: WeaponId): boolean {
  if (!c.canAct || !hasAmmo(c, id)) return false;
  c.weapon = id;
  return true;
}
/** Next weapon with ammo left (wraps). */
export function nextWeapon(c: Character): WeaponId {
  const i = WEAPON_ORDER.indexOf(c.weapon);
  for (let k = 1; k <= WEAPON_ORDER.length; k++) { const w = WEAPON_ORDER[(i + k) % WEAPON_ORDER.length]; if (hasAmmo(c, w)) return w; }
  return c.weapon;
}
