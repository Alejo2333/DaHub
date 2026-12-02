import { CONFIG } from "../config";
import type { Character } from "./character";
import type { ExplosionParams } from "./explosion";

/** Weapons a player can pick from the weapon bar. */
export type WeaponId = "shell" | "heavy" | "mini" | "grenade";
export const WEAPON_ORDER: readonly WeaponId[] = ["shell", "heavy", "mini", "grenade"];
export const isWeaponId = (x: unknown): x is WeaponId => typeof x === "string" && (WEAPON_ORDER as readonly string[]).includes(x);

/** Projectiles that only ultimates fire (or that strikes drop from the sky). */
export type UltShotId = keyof typeof CONFIG.ultShots;
export const ULT_SHOTS = Object.keys(CONFIG.ultShots) as UltShotId[];
/** Anything that can be in the air. */
export type ShotId = WeaponId | UltShotId;
export const isShotId = (x: unknown): x is ShotId => isWeaponId(x) || (typeof x === "string" && (ULT_SHOTS as string[]).includes(x));

export interface Weapon {
  id: ShotId;
  name: string;
  /** Starting ammo per character; -1 = unlimited; 0 for ultimate-only shots. */
  ammo: number;
  /** Multiplies launch speed (power 100 % = maxSpeed * speedScale). */
  speedScale: number;
  /** How strongly wind pushes this shell (stepBall). */
  windInfluence: number;
  /** Quadratic air drag coefficient (stepBall). */
  drag: number;
  /** 1 = normal gravity, 0 = powered flight (drone). */
  gravityScale: number;
  /** Seconds before an unexploded shell is removed (non-bouncing weapons). */
  lifetime: number;
  explosion: ExplosionParams;
  /** Damage at the blast centre (scaled by blast strength). */
  maxDamage: number;
  radius: number;
  color: string;
  /** px/s the shooter is pushed back when firing. */
  recoil: number;
  /** Bouncing weapons (grenade): bounce off terrain instead of exploding, explode after `fuse` s or on touching a character. */
  bounce?: { restitution: number; fuse: number; restSpeed: number };
  /** What the AI assumes a hit is worth (ultimates whose real effect is a strike, a zone or a jam). */
  ai?: { blast: number; damage: number };
}

const P = CONFIG.projectile, E = CONFIG.explosion;
const make = (id: Exclude<WeaponId, "shell">): Weapon => {
  const w = CONFIG.weapons[id];
  const bounce = "restitution" in w ? { restitution: w.restitution, fuse: w.fuse, restSpeed: w.restSpeed } : undefined;
  return {
    id, name: w.name, ammo: w.ammo, speedScale: w.speedScale, windInfluence: w.windInfluence, drag: P.drag, gravityScale: 1, lifetime: P.lifetime,
    explosion: { craterRadius: w.craterRadius, blastRadius: w.blastRadius, knockbackSpeed: w.knockbackSpeed, lift: w.lift },
    maxDamage: w.maxDamage, radius: w.radius, color: w.color, recoil: "recoil" in w ? w.recoil : 0, bounce,
  };
};
const makeUlt = (id: UltShotId): Weapon => {
  const w = CONFIG.ultShots[id] as (typeof CONFIG.ultShots)[UltShotId] & { drag?: number; gravityScale?: number; lifetime?: number };
  return {
    id, name: w.name, ammo: 0, speedScale: w.speedScale, windInfluence: w.windInfluence, drag: w.drag ?? P.drag, gravityScale: w.gravityScale ?? 1,
    lifetime: w.lifetime ?? P.lifetime,
    explosion: { craterRadius: w.craterRadius, blastRadius: w.blastRadius, knockbackSpeed: w.knockbackSpeed, lift: w.lift },
    maxDamage: w.maxDamage, radius: w.radius, color: w.color, recoil: 0, ai: w.ai,
  };
};

export const WEAPONS: Record<ShotId, Weapon> = {
  shell: {
    id: "shell", name: "Shell", ammo: -1, speedScale: 1, windInfluence: P.windInfluence, drag: P.drag, gravityScale: 1, lifetime: P.lifetime,
    explosion: { craterRadius: E.craterRadius, blastRadius: E.blastRadius, knockbackSpeed: E.knockbackSpeed, lift: E.lift },
    maxDamage: CONFIG.match.maxDamage, radius: P.radius, color: "#2b2b3a", recoil: 0,
  },
  heavy: make("heavy"),
  mini: make("mini"),
  grenade: make("grenade"),
  ...(Object.fromEntries(ULT_SHOTS.map((id) => [id, makeUlt(id)])) as Record<UltShotId, Weapon>),
};

export const startingAmmo = (): Record<WeaponId, number> => ({ shell: WEAPONS.shell.ammo, heavy: WEAPONS.heavy.ammo, mini: WEAPONS.mini.ammo, grenade: WEAPONS.grenade.ammo });
export const hasAmmo = (c: Character, id: WeaponId) => c.ammo[id] !== 0;

/** Pick a weapon for this turn's shot. Only while the character may act, only if ammo is left. Disarms a readied ultimate. */
export function selectWeapon(c: Character, id: WeaponId): boolean {
  if (!c.canAct || !hasAmmo(c, id)) return false;
  c.weapon = id;
  c.ultArmed = false;
  return true;
}
/** Next weapon with ammo left (wraps). */
export function nextWeapon(c: Character): WeaponId {
  const i = WEAPON_ORDER.indexOf(c.weapon);
  for (let k = 1; k <= WEAPON_ORDER.length; k++) { const w = WEAPON_ORDER[(i + k) % WEAPON_ORDER.length]; if (hasAmmo(c, w)) return w; }
  return c.weapon;
}
