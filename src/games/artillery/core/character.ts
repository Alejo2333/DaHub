import { CONFIG } from "../config";
import { lerp, mulberry32 } from "./rng";
import type { Terrain } from "./terrain";
import { CLASSES, type ClassId } from "./classes";
import { startingAmmo, type WeaponId } from "./weapons";

const C = CONFIG.character;

export interface CharacterInput {
  left: boolean;
  right: boolean;
  /** Held W (jetpack thrust). */
  up?: boolean;
  /** True on the step a jump is requested (edge-triggered by the caller). */
  jump: boolean;
}
export const NO_INPUT: CharacterInput = { left: false, right: false, jump: false };

/**
 * A character. (x, y) is the FEET position: the body occupies rows [y-height, y-1], so when grounded,
 * `y` is the row index of the first solid pixel beneath the feet. Pure data; simulated by stepCharacter().
 */
export class Character {
  vy = 0;
  facing: 1 | -1 = 1;
  grounded = false;
  moving = false;
  walkPhase = 0; // accumulates horizontal distance, drives the walk animation
  submerged = false;
  submergedTime = 0;
  /** Phase 10: speed (px/s) of the hardest landing since the Match last looked; the Match turns it into fall damage and clears it. */
  landSpeed = 0;
  /** Max horizontal travel per turn in px. Configurable per character. */
  moveAllowance = CONFIG.character.moveAllowanceMeters * CONFIG.world.pixelsPerMeter;
  /**
   * Horizontal travel left THIS turn, in px. Only ever decreases during a turn; 0 means "not your turn / used up".
   * Set by beginTurn(), zeroed by endTurn(). Characters start with 0 so nothing can move outside a turn.
   */
  moveLeft = 0;
  /** Horizontal velocity from explosions (px/s). Unmetered: it NEVER touches moveLeft. Decays by friction/drag. */
  kvx = 0;
  /** True between beginTurn() and endTurn(). Nothing (move, jump, aim, fire) is accepted outside a turn. */
  turnActive = false;
  /** One shot per turn: set by fire(); locks all actions until the next beginTurn(). */
  hasFired = false;
  /** Aim angle in degrees RELATIVE to facing (0 ahead .. 90 up .. 180 behind). Kept between turns. */
  aimAngle: number = CONFIG.aim.defaultAngle;
  /** Shot power, 0..100 %. Kept between turns. */
  power: number = CONFIG.aim.defaultPower;
  /** Phase 8: selected weapon and remaining ammo per weapon (-1 = unlimited). Both persist between turns. */
  weapon: WeaponId = "shell";
  ammo: Record<WeaponId, number> = startingAmmo();
  /** Health points. Phase 7: damage comes from explosions; drowning kills outright. */
  maxHp: number = CONFIG.match.startHealth;
  hp: number = CONFIG.match.startHealth;
  /** Operative class (passive + ultimate). Set it with setClass() so the passives apply. */
  cls: ClassId = "operator";
  /** Team index (team modes) or -1 (free-for-all). */
  team = -1;
  /** Ultimate charge 0..100 and whether the next shot is the ultimate. */
  ultCharge = 0;
  ultArmed = false;
  /** Movement tools: uses left, jetpack state, active grapple, backflip window. */
  jetUses = 0;
  grappleUses = 0;
  jetArmed = false;
  jetFuel = 0;
  grapple: { x: number; y: number; t: number } | null = null;
  jumpT = 99;
  flipUsed = false;
  /** Backflip in progress: backward drift direction (metered like walking), 0 = none. */
  flipDir = 0;
  /** Was jump pressed last step (a backflip needs a fresh second tap). */
  jumpWasHeld = false;
  /** Cosmetics + utility kit index. */
  look: Look = { helmet: 0, color: 0, grave: 0, kit: 2, line: 0 };
  /** EMP: turns left during which this character is jammed (no aim guide, half movement). */
  jammed = 0;
  /** Dead characters stay on the map as gravestones (physics still runs) but can't act, be hit or be pushed. */
  alive = true;
  /** At rest: on the ground, not sliding, not falling (or out of play). A turn manager can wait for this before the next turn. */
  get settled(): boolean {
    return this.submerged || (this.grounded && this.vy === 0 && this.kvx === 0);
  }
  /** Whether this character may currently act (move, jump, aim, fire). */
  get canAct(): boolean {
    return this.alive && this.turnActive && !this.hasFired;
  }
  constructor(
    readonly id: string,
    public name: string,
    public color: string,
    public x: number,
    public y: number,
    readonly spawnX = x,
    readonly spawnY = y,
  ) {}
}

export interface Look { helmet: number; color: number; grave: number; kit: number; line: number }
export const isLook = (x: unknown): x is Look => {
  if (typeof x !== "object" || x === null) return false;
  const o = x as Record<string, unknown>, ok = (k: string, n: number) => Number.isInteger(o[k]) && (o[k] as number) >= 0 && (o[k] as number) < n;
  return ok("helmet", 6) && ok("color", 8) && ok("grave", 4) && ok("kit", 3) && ok("line", 6);
};

/** Give the character its loadout's utility uses. */
export function applyKit(c: Character): void {
  const k = CONFIG.kits[c.look.kit] ?? CONFIG.kits[2];
  c.jetUses = k.jet; c.grappleUses = k.grapple;
}

/** Apply a class: movement allowance, bonus ammo. */
export function setClass(c: Character, cls: ClassId): void {
  const d = CLASSES[cls];
  c.cls = cls;
  c.moveAllowance = d.moveMeters * CONFIG.world.pixelsPerMeter;
  c.ammo = startingAmmo();
  if (d.bonusAmmo) { c.ammo.heavy++; c.ammo.grenade++; }
}

/** Same team (team modes only)? A character is never its own ally here. */
export const allies = (a: Character, b: Character) => a !== b && a.team >= 0 && a.team === b.team;

/* ---------- collision queries (all pixel-based, against Terrain.isSolid) ---------- */

/** Any solid pixel under the feet columns on `row`. */
function feetSolid(t: Terrain, x: number, row: number): boolean {
  for (let dx = -C.feetHalfWidth; dx <= C.feetHalfWidth; dx += 2) if (t.isSolid(x + dx, row)) return true;
  return false;
}

/**
 * Wall/ceiling check over the body rectangle. With `ignoreBottom`, the lowest `climb` rows are skipped
 * so slopes up to ~45deg are walkable (the feet checks handle those via lifting).
 */
function wallBlocked(t: Terrain, x: number, y: number, ignoreBottom: boolean): boolean {
  const fy = Math.floor(y);
  const top = fy - C.height;
  const bottom = fy - 1 - (ignoreBottom ? C.climb : 0);
  const row = (py: number) => {
    for (let dx = -C.wallHalfWidth; dx <= C.wallHalfWidth; dx += 2) if (t.isSolid(x + dx, py)) return true;
    return false;
  };
  for (let py = top; py < bottom; py += 2) if (row(py)) return true;
  return row(bottom);
}

const embedded = (t: Terrain, c: Character) => wallBlocked(t, c.x, c.y, true) || feetSolid(t, c.x, Math.floor(c.y) - 1);

/**
 * Slide a character sideways (nearest free spot, smallest shift first) when a wall overlaps the upper body but the feet are
 * fine. Craters make this happen: you land on a ledge pixel with a steep wall inside your half-width. Without it the
 * character would pop up, fall, re-land and jitter forever. This is a physics correction, not walking: never metered.
 */
function nudgeOut(t: Terrain, c: Character): boolean {
  for (let d = 1; d <= C.wallHalfWidth + 3; d++) {
    for (const s of [1, -1]) {
      const nx = c.x + s * d;
      if (!wallBlocked(t, nx, c.y, true) && !feetSolid(t, nx, Math.floor(c.y) - 1)) { c.x = nx; return true; }
    }
  }
  return false;
}

/** Push a buried/squeezed character free after terrain changes (Phase 6): sideways out of walls, upward out of ground. */
function unstick(t: Terrain, c: Character) {
  for (let n = 0; n < C.maxUnstick && embedded(t, c); n++) {
    if (!feetSolid(t, c.x, Math.floor(c.y) - 1) && nudgeOut(t, c)) return;
    c.y -= 1;
  }
}

/* ---------- movement ---------- */

/** One <=1px horizontal step. Returns false if blocked. All horizontal travel goes through here. */
function stepX(t: Terrain, c: Character, s: number): boolean {
  const nx = c.x + s;
  if (!c.grounded) {
    if (wallBlocked(t, nx, c.y, false)) return false;
    c.x = nx;
    return true;
  }
  if (wallBlocked(t, nx, c.y, true)) return false;
  let ny = Math.floor(c.y);
  for (let lift = 0; lift < C.climb && feetSolid(t, nx, ny - 1); lift++) ny -= 1; // walk up slopes
  if (feetSolid(t, nx, ny - 1) || wallBlocked(t, nx, ny, true)) return false;
  c.x = nx;
  c.y = ny;
  // glue to the ground going downhill; otherwise we've walked off a ledge and will fall
  let sy = ny;
  for (let d = 0; d < C.snapDown && !feetSolid(t, nx, sy); d++) sy += 1;
  if (feetSolid(t, nx, sy)) c.y = sy;
  else c.grounded = false;
  return true;
}

/**
 * Metered horizontal movement. Every px of walking OR air drift is charged against `moveLeft` here, in both
 * directions (turning around never refunds), and only for steps that actually moved. Blocked steps cost nothing.
 * Falling (moveY) and jumping never touch the meter, and never add to it.
 */
function moveX(t: Terrain, c: Character, dx: number) {
  let rem = dx;
  while (Math.abs(rem) > 1e-6 && c.moveLeft > 1e-6) {
    const s = Math.sign(rem) * Math.min(1, Math.abs(rem), c.moveLeft);
    rem -= s;
    if (!stepX(t, c, s)) break;
    c.moveLeft = Math.max(0, c.moveLeft - Math.abs(s));
  }
  if (c.moveLeft < 1e-6) c.moveLeft = 0;
}

/**
 * Unmetered horizontal travel from knockback. Uses the same collision as walking (stepX) but deliberately NOT moveX,
 * so explosions never consume (or refund) the 2 m movement allowance. Hitting a wall kills the horizontal push.
 */
function knockX(t: Terrain, c: Character, dx: number) {
  let rem = dx;
  while (Math.abs(rem) > 1e-6) {
    const s = Math.sign(rem) * Math.min(1, Math.abs(rem));
    rem -= s;
    if (!stepX(t, c, s)) { c.kvx = 0; return; }
  }
}

/** Add an explosion push. Horizontal part goes to `kvx` (slides/flies, unmetered); vertical part is an instant velocity change. */
export function applyKnockback(c: Character, vx: number, vy: number): void {
  const m = CONFIG.explosion.maxKnockSpeed;
  c.kvx = Math.max(-m, Math.min(m, c.kvx + vx));
  if (vy < 0) { c.vy = Math.max(-m, vy); c.grounded = false; } // leaves the ground this step
  else if (!c.grounded) c.vy = Math.min(m, c.vy + vy); // being pushed down only matters in the air
}

/** Start this character's turn: refill the movement allowance (the ONLY way it ever increases). */
export function beginTurn(c: Character): void {
  c.turnActive = true;
  c.hasFired = false;
  c.moveLeft = c.moveAllowance;
}
/** End the turn: no further movement is possible until the next beginTurn(). */
export function endTurn(c: Character): void {
  c.turnActive = false;
  c.moveLeft = 0;
  c.jetArmed = false;
  c.grapple = null;
}

/** Unmetered horizontal travel (jetpack / grapple): same collision as walking. Returns false when blocked. */
function freeX(t: Terrain, c: Character, dx: number): boolean {
  let rem = dx;
  while (Math.abs(rem) > 1e-6) {
    const s = Math.sign(rem) * Math.min(1, Math.abs(rem));
    rem -= s;
    if (!stepX(t, c, s)) return false;
  }
  return true;
}

/** Record a landing; only hard ones matter (see CONFIG.character.fallSafeSpeed). */
function land(c: Character) {
  if (c.vy > C.fallSafeSpeed) c.landSpeed = Math.max(c.landSpeed, c.vy);
}

/** HP lost for a landing at `speed` px/s (0 when it is safe). Pure: the Match applies it. */
export function fallDamage(speed: number, scale = 1): number {
  if (speed <= C.fallSafeSpeed) return 0;
  return Math.min(C.maxFallDamage, Math.max(1, Math.ceil((speed - C.fallSafeSpeed) * C.fallDamagePerSpeed * scale)));
}

function moveY(t: Terrain, c: Character, dy: number) {
  let rem = dy;
  while (Math.abs(rem) > 1e-6) {
    const s = Math.sign(rem) * Math.min(1, Math.abs(rem));
    rem -= s;
    if (s > 0) {
      const ny = c.y + s;
      if (feetSolid(t, c.x, Math.floor(ny))) { // landed
        c.y = Math.floor(ny);
        land(c);
        c.vy = 0;
        c.grounded = true;
        return;
      }
      c.y = ny;
    } else {
      if (wallBlocked(t, c.x, c.y + s, false)) { // head bump
        c.vy = 0;
        return;
      }
      c.y += s;
    }
  }
}

/** Advance one fixed timestep. Deterministic: same inputs => same result on every client. */
export function stepCharacter(t: Terrain, c: Character, input: CharacterInput, dt: number = C.fixedDt): void {
  if (c.submerged) {
    c.submergedTime += dt;
    return;
  }
  unstick(t, c);
  c.grounded = c.vy >= 0 && feetSolid(t, c.x, Math.floor(c.y));

  // Explosion push: unmetered slide/flight, with friction on the ground and drag in the air.
  if (c.kvx !== 0) {
    knockX(t, c, c.kvx * dt);
    c.kvx -= c.kvx * Math.min(1, (c.grounded ? CONFIG.explosion.groundFriction : CONFIG.explosion.airDrag) * dt);
    if (Math.abs(c.kvx) < CONFIG.explosion.stopSpeed) c.kvx = 0;
  }

  // Outside your turn (or after firing) all input is ignored; physics (falling, sliding to rest) still runs.
  if (!c.canAct) input = NO_INPUT;
  const U = CONFIG.util, G = C.gravity * t.gravityScale;
  c.jumpT += dt;

  if (input.jump && c.grounded) {
    c.vy = -C.jumpSpeed;
    c.grounded = false;
    c.jumpT = 0;
    c.flipUsed = false;
  } else if (input.jump && !c.jumpWasHeld && !c.grounded && c.jumpT < U.flipWindow && !c.flipUsed && !c.jetArmed) { // double-tap: backflip
    c.flipUsed = true;
    c.vy = -U.flipVy;
    c.flipDir = -c.facing;
  }
  c.jumpWasHeld = input.jump;
  if (c.flipDir && !c.grounded) moveX(t, c, c.flipDir * U.flipVx * dt); // metered: a flip can't beat the 2 m allowance
  else if (c.grounded) c.flipDir = 0;

  // Grapple: zip toward the hook point (unmetered).
  if (c.grapple) {
    const g = c.grapple, ox = c.x, oy = c.y - C.height * 0.6, dx = g.x - ox, dy = g.y - oy, d = Math.hypot(dx, dy);
    g.t += dt;
    if (d < 18 || g.t > U.grappleTime) { c.grapple = null; c.vy *= 0.3; }
    else {
      const step = U.grappleSpeed * dt, ux = dx / d, uy = dy / d;
      const movedX = freeX(t, c, ux * step);
      c.grounded = false;
      c.vy = uy * U.grappleSpeed;
      moveY(t, c, c.vy * dt);
      if (!movedX && Math.abs(c.vy) < 1) c.grapple = null;
      c.landSpeed = 0; // a controlled zip never counts as a fall
      if (c.y - C.height / 2 > t.waterLevel) c.submerged = true;
      return;
    }
  }

  // Jetpack: thrust while W is held, fuel-limited, free air control.
  if (c.jetArmed && input.up && c.jetFuel > 0) {
    c.jetFuel = Math.max(0, c.jetFuel - dt);
    c.vy = Math.max(-U.jetMaxUp, c.vy - U.jetThrust * dt);
    c.grounded = false;
    const dir = (input.right ? 1 : 0) - (input.left ? 1 : 0);
    if (dir) { c.facing = dir as 1 | -1; freeX(t, c, dir * U.jetSide * dt); }
    moveY(t, c, c.vy * dt);
    if (c.jetFuel <= 0) c.jetArmed = false;
    if (c.y - C.height / 2 > t.waterLevel) c.submerged = true;
    return;
  }

  const dir = (input.right ? 1 : 0) - (input.left ? 1 : 0);
  c.moving = dir !== 0 && c.moveLeft > 0;
  if (dir) {
    c.facing = dir as 1 | -1; // turning is free; only travel is metered
    const before = c.x;
    moveX(t, c, dir * C.walkSpeed * (c.grounded ? 1 : C.airControl) * dt);
    c.walkPhase += Math.abs(c.x - before);
  }

  if (c.grounded) { land(c); c.vy = 0; }
  else {
    c.vy = Math.min(C.maxFallSpeed, c.vy + G * dt);
    moveY(t, c, c.vy * dt);
  }

  // Hazard stub: once the body's center is under the water line the character is out of play (Phase 7 adds damage).
  if (c.y - C.height / 2 > t.waterLevel) c.submerged = true;
}

export function respawn(c: Character) {
  c.x = c.spawnX;
  c.y = c.spawnY;
  c.vy = 0;
  c.landSpeed = 0;
  c.kvx = 0;
  c.grounded = false;
  c.submerged = false;
  c.submergedTime = 0;
  c.hp = c.maxHp;
  c.alive = true;
  setClass(c, c.cls);
  c.weapon = "shell";
}

/* ---------- spawning ---------- */

const NAMES = ["Red", "Blue", "Green", "Gold", "Pink", "Teal"];
const COLORS = ["#e5484d", "#3e7bfa", "#3fb950", "#e8b931", "#e86bb5", "#2bb5a8"];

/** Randomly spread characters across the ground and floating platforms (deterministic per seed). */
export function spawnCharacters(t: Terrain, seed: number, count: number = C.sandboxCount): Character[] {
  const rng = mulberry32(seed ^ 0x51ed270b);
  const W = CONFIG.world.width;
  if (count <= 0) return [];

  const shuffle = <T,>(items: T[]): T[] => {
    for (let i = items.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [items[i], items[j]] = [items[j], items[i]];
    }
    return items;
  };
  const zones = Array.from({ length: count }, (_, i) => {
    const width = (W * 0.8) / count;
    const margin = width * 0.4; // keep adjacent regions far enough apart for safe spawns
    return { min: W * 0.1 + i * width + margin, max: W * 0.1 + (i + 1) * width - margin };
  });
  const sites = zones.map((zone) => {
    const ground: { x: number; y: number }[] = [];
    const platforms: { x: number; y: number }[] = [];
    for (let x = Math.ceil(zone.min); x <= zone.max; x += 16) {
      // Only ever the TOPMOST surface (never inside caves or buildings); it is "elevated" when there is open air beneath it.
      const top = t.surfaceY(x);
      if (top <= C.height + 4 || top >= t.waterLevel - 80) continue;
      if (!t.isSolid(x - C.feetHalfWidth, top) || !t.isSolid(x + C.feetHalfWidth, top)) continue; // too narrow to stand on
      let y = top;
      while (y < t.height && t.isSolid(x, y)) y++;
      const solidRun = y - top;
      let gap = 0;
      while (y < t.waterLevel && !t.isSolid(x, y)) { y++; gap++; }
      if (gap >= 60 && solidRun < 60) platforms.push({ x, y: top });
      else ground.push({ x, y: top });
    }
    return { ground, platforms };
  });

  const availablePlatforms = sites.map((site, i) => site.platforms.length ? i : -1).filter((i) => i >= 0);
  const platformCount = count === 1
    ? (rng() < 0.5 ? 1 : 0)
    : 1 + Math.floor(rng() * Math.min(Math.floor(count / 2), availablePlatforms.length));
  const selected: { x: number; y: number }[] = [];
  const usedZones = new Set<number>();
  const minSpawnGap = Math.min(280, ((W * 0.8) / count) * 0.8);
  const addSites = (zoneIndexes: number[], elevated: boolean, target: number) => {
    for (const minHeightGap of [55, 0]) {
      for (const zoneIndex of shuffle(zoneIndexes.slice())) {
        if (target <= 0) break;
        const candidates = shuffle(sites[zoneIndex][elevated ? "platforms" : "ground"].slice());
        const site = candidates.find((candidate) =>
          selected.every((other) =>
            Math.abs(candidate.x - other.x) >= minSpawnGap &&
            Math.abs(candidate.y - other.y) >= minHeightGap,
          ),
        );
        if (!site) continue;
        selected.push(site);
        usedZones.add(zoneIndex);
        target--;
      }
      if (target <= 0) break;
    }
  };

  const platformZones = shuffle(availablePlatforms).slice(0, platformCount);
  addSites(platformZones, true, platformCount);
  const groundZones = shuffle(sites.map((_, i) => i).filter((i) => !usedZones.has(i)));
  addSites(groundZones, false, count - selected.length);
  if (selected.length < count) {
    addSites(shuffle(sites.map((_, i) => i).filter((i) => !usedZones.has(i))), true, count - selected.length);
    addSites(shuffle(sites.map((_, i) => i).filter((i) => !usedZones.has(i))), false, count - selected.length);
  }
  // Last resort (a zone fell in a river / lake): any standable spot on the map, as far as possible from everyone else.
  if (selected.length < count) {
    const all: { x: number; y: number }[] = [];
    for (let x = Math.ceil(W * 0.06); x <= W * 0.94; x += 12) {
      const top = t.surfaceY(x);
      if (top > C.height + 4 && top < t.waterLevel - 80 && t.isSolid(x - C.feetHalfWidth, top) && t.isSolid(x + C.feetHalfWidth, top)) all.push({ x, y: top });
    }
    while (selected.length < count && all.length) {
      let best = all[0], bd = -1;
      for (const s of all) { const d = Math.min(...selected.map((o) => Math.abs(o.x - s.x)), Infinity); if (d > bd) { bd = d; best = s; } }
      selected.push(best);
      all.splice(all.indexOf(best), 1);
    }
  }

  return shuffle(selected).map((site, i) =>
    new Character(`c${i}`, NAMES[i % NAMES.length], COLORS[i % COLORS.length], site.x, site.y),
  );
}
