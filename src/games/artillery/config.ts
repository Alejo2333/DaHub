/** Central game configuration. Tunables live here, never inline in game code. */
export const CONFIG = {
  world: {
    width: 3200,
    height: 1000,
    /** Scale for gameplay distances (movement allowance is in meters). 2 m = 80 px. */
    pixelsPerMeter: 40,
    /** Y of the water surface (hazard; drowning is added in Phase 7). */
    waterLevel: 910,
  },
  terrain: {
    /** Highest / lowest ground surface y (smaller y = higher). */
    minSurfaceY: 380,
    maxSurfaceY: 640,
    /** Land slopes down into water within this many px of the left/right edge (island shape). */
    edgeMargin: 260,
    platforms: { min: 5, max: 8, minRx: 85, maxRx: 140, minRy: 16, maxRy: 24 },
  },
  character: {
    height: 36, // collision/body height in px (~0.9 m)
    wallHalfWidth: 6, // body half-width used for wall/ceiling checks
    feetHalfWidth: 4, // narrower than the body so characters can stand on ledges
    walkSpeed: 90, // px/s
    airControl: 0.6, // fraction of walkSpeed while airborne
    jumpSpeed: 480, // px/s (~82 px peak with gravity below)
    gravity: 1400, // px/s^2
    maxFallSpeed: 900,
    climb: 8, // max step-up per 1px of horizontal travel (~45deg slopes)
    snapDown: 8, // max step-down that keeps the character glued to the ground
    maxUnstick: 60, // max px a buried character is pushed up
    fixedDt: 1 / 60, // simulation timestep
    moveAllowanceMeters: 2, // horizontal distance a character may travel per turn (configurable; 1 m = pixelsPerMeter px)
    sandboxCount: 4, // characters spawned in the Phase 2 sandbox
    fallSafeSpeed: 560, // px/s landing speed up to which a fall is harmless (a normal jump lands at ~480; ~110 px of free fall = 560)
    fallDamagePerSpeed: 0.12, // HP per px/s above fallSafeSpeed (terminal 900 px/s => 41 HP)
    maxFallDamage: 50,
    respawnDelay: 1.5, // s after drowning before the sandbox respawns a character
  },
  aim: {
    defaultAngle: 45, // degrees RELATIVE to facing: 0 = straight ahead, 90 = up, 180 = straight behind
    defaultPower: 50, // percent
    angleRate: 60, // deg/s while a key is held
    powerRate: 35, // %/s while a key is held
    fineScale: 0.25, // Shift = slower, precise adjustment
    minFirePower: 5, // below this a shot is refused
    mouseMaxDrag: 260, // world px from the character at which mouse aiming reaches 100% power
    muzzleOffset: 14, // px from the body center to where the shot starts
  },
  projectile: {
    gravity: 900, // px/s^2 (shared by preview and, from Phase 5, real projectiles)
    maxSpeed: 1600, // px/s at 100% power; gives standard shells cross-map reach
    fixedDt: 1 / 60, // projectile/preview integration step (identical on purpose, see core/ballistics.ts)
    windInfluence: 1, // how strongly wind pushes this projectile (per-weapon later); 0 = unaffected
    drag: 0.00011, // quadratic air drag k (a = -k |v| v, px^-1): long shots lose speed and fall steeper, like real shells
    lifetime: 8, // s before a projectile that hit nothing is removed (must be >= preview.maxTime)
    radius: 3, // px, drawn size
    hitRadius: 2, // px, extra reach added to the character body box for hit tests
    shooterGrace: 0.25, // s during which the shooter's own body can't be hit (muzzle starts inside it)
    trailLength: 40, // trail points kept for rendering
  },
  wind: {
    /** Wind drifts like a weather front: smooth value noise across turns (one knot every `frontTurns`) plus a small gust. */
    frontTurns: 4,
    gust: 0.22,
    maxAccel: 300, // px/s^2 at 100% wind (gravity is 900); sign = direction (+ blows right)
    steps: 100, // wind is quantised to 1/steps of max so it displays/serialises cleanly
    calmChance: 0.1, // chance a turn has (almost) no wind
  },
  explosion: {
    craterRadius: 45, // px of terrain removed (per-weapon later)
    blastRadius: 100, // px within which characters are pushed (measured to the body centre); push falls off linearly to 0 at the edge
    knockbackSpeed: 520, // px/s of horizontal/outward push at the centre of the blast
    lift: 200, // px/s of extra upward toss at the centre, so a blast always pops you off the ground
    maxKnockSpeed: 700, // px/s clamp on the sum of pushes
    groundFriction: 9, // 1/s: horizontal knock speed decays this fast while on the ground (slide ~ v/friction px)
    airDrag: 0.25, // 1/s: ... and this fast in the air
    stopSpeed: 10, // px/s: below this the slide stops
    coverPx: 60, // weighted solid px between blast and body that give maximum cover
    maxCover: 0.75, // at most this much of a blast is stopped by cover
    fxDuration: 1.1, // s the explosion graphic lasts
    cameraHold: 1.2, // s the camera stays on the blast before returning to the active character
  },
  match: {
    startHealth: 100,
    maxDamage: 60, // damage at the very centre of a blast (strength 1); scales linearly with Explosion.affected[].strength, min 1 inside the radius
    turnSeconds: 30, // per-turn timer; it stops when the shot is fired
    settleHold: 0.5, // s everything must stay at rest (no shell, all characters settled) before the turn is considered resolved
    resolveTimeout: 10, // s after which a turn is force-resolved even if something is still sliding/flying
    turnGap: 1.0, // s pause between turns (camera glides to the next character)
    botThinkSeconds: 1.2, // (unused since Phase 9: see CONFIG.ai.thinkSeconds)
    soloBots: 1, // bots added when a match starts with only one human
    eventLog: 24, // recent events kept in each published snapshot
    snapshotHz: 20, // host publish rate while things move
    idleSnapshotHz: 8, // ... while someone is just aiming / standing
  },
  /** Phase 8 weapons. `shell` is the default cannon: its numbers come from `projectile`, `explosion` and `match` above. ammo -1 = unlimited. */
  weapons: {
    heavy: { name: "Heavy", ammo: 2, recoil: 140, speedScale: 0.9, windInfluence: 1.2, craterRadius: 80, blastRadius: 150, knockbackSpeed: 650, lift: 240, maxDamage: 90, radius: 5, color: "#b04a2f" },
    mini: { name: "Mini", ammo: -1, speedScale: 1.15, windInfluence: 0.6, craterRadius: 22, blastRadius: 55, knockbackSpeed: 380, lift: 140, maxDamage: 30, radius: 2, color: "#f0d24a" },
    grenade: { name: "Grenade", ammo: 3, speedScale: 0.8, windInfluence: 0.3, craterRadius: 55, blastRadius: 120, knockbackSpeed: 560, lift: 220, maxDamage: 70, radius: 4, color: "#4d8f3a", restitution: 0.55, fuse: 3, restSpeed: 25 },
  },
  /**
   * Ultimate projectiles (not selectable; fired when a class's ultimate is armed). `effect` says what the impact does besides the blast.
   * gravityScale 0 = flies straight (drone); drag defaults to projectile.drag.
   */
  ultShots: {
    drone: { name: "Drone", speedScale: 0.55, windInfluence: 0, gravityScale: 0, drag: 0, lifetime: 5, craterRadius: 52, blastRadius: 115, knockbackSpeed: 600, lift: 230, maxDamage: 75, radius: 5, color: "#38414a", ai: { blast: 115, damage: 75 } },
    flare: { name: "Smoke flare", speedScale: 0.85, windInfluence: 1.4, craterRadius: 0, blastRadius: 0, knockbackSpeed: 0, lift: 0, maxDamage: 0, radius: 3, color: "#ff4d4d", ai: { blast: 170, damage: 80 } },
    napalm: { name: "Napalm", speedScale: 0.85, windInfluence: 0.8, craterRadius: 30, blastRadius: 75, knockbackSpeed: 300, lift: 120, maxDamage: 25, radius: 4, color: "#ff7a1a", ai: { blast: 110, damage: 45 } },
    toxin: { name: "Toxin", speedScale: 0.85, windInfluence: 0.8, craterRadius: 10, blastRadius: 50, knockbackSpeed: 150, lift: 60, maxDamage: 10, radius: 4, color: "#8bd13b", ai: { blast: 130, damage: 35 } },
    emp: { name: "EMP", speedScale: 0.95, windInfluence: 0.6, craterRadius: 0, blastRadius: 0, knockbackSpeed: 0, lift: 0, maxDamage: 0, radius: 4, color: "#53c7ff", ai: { blast: 220, damage: 30 } },
    strike: { name: "Artillery", speedScale: 1, windInfluence: 0, drag: 0, craterRadius: 72, blastRadius: 135, knockbackSpeed: 640, lift: 240, maxDamage: 70, radius: 5, color: "#3b3b2e", ai: { blast: 135, damage: 70 } },
    rocket: { name: "Rocket", speedScale: 1, windInfluence: 0.1, gravityScale: 0.15, drag: 0, craterRadius: 40, blastRadius: 80, knockbackSpeed: 420, lift: 160, maxDamage: 32, radius: 3, color: "#c9c9c9", ai: { blast: 80, damage: 32 } },
  },
  /** Ultimates: charge 0..100. */
  ult: {
    chargePerTurn: 22, // at the start of each of your turns
    chargePerDamage: 0.9, // per HP you deal to enemies
    chargePerHurt: 0.4, // per HP you take
    fireZone: { radius: 100, turns: 6, damage: 12 },
    gasZone: { radius: 125, turns: 6, damage: 10, drift: 45 }, // drift px per turn at full wind
    empRadius: 230, empDamage: 10, empDrain: 50,
    gunship: { rockets: 7, spread: 180, delay: 1.1, every: 0.16, speed: 1150 },
    artillery: { shells: 3, scatter: 28, delay: 1.2, every: 0.45, speed: 950 },
    turret: { hp: 45, turns: 3, range: 950, damage: 18 },
    cover: { width: 14, height: 70, gap: 34 },
  },
  /** Map props: mines, oil barrels, supply crates. */
  props: {
    mine: { craterRadius: 30, blastRadius: 78, knockbackSpeed: 460, lift: 210, maxDamage: 38, trigger: 24, fuse: 1.2 },
    barrel: { craterRadius: 36, blastRadius: 90, knockbackSpeed: 480, lift: 220, maxDamage: 32, fire: { radius: 60, turns: 3 } },
    crate: { fall: 80, heal: 35, ult: 40 },
    mines: [4, 7], barrels: [3, 6], spawnClear: 120,
  },
  drops: { chance: 0.65 },
  /** Movement tools (utilities never end the turn). */
  util: { jetFuel: 1.5, jetThrust: 2300, jetMaxUp: 430, jetSide: 160, grappleRange: 520, grappleSpeed: 650, grappleTime: 1.4, flipWindow: 0.35, flipVy: 540, flipVx: 220 },
  kits: [{ jet: 2, grapple: 0 }, { jet: 0, grapple: 3 }, { jet: 1, grapple: 2 }],
  suddenDeath: { rise: 25 },
  weather: { rainDrag: 1.35, gustAmp: 0.65, gustFreq: 2.3, fogPreview: 0.5, lightning: { craterRadius: 26, blastRadius: 72, knockbackSpeed: 420, lift: 200, maxDamage: 25 } },
  /** Phase 9 AI. It dry-runs real shots (see core/ai.ts), so these knobs only shape search effort, greed and human-like error. */
  ai: {
    defaultLevel: "normal",
    thinkSeconds: 1.6, // s from the start of the turn until the bot fires; it aims (and picks a weapon) at half of this so it is visible
    minValue: 0, // best shot must be worth more than this, otherwise the bot passes
    killBonus: 25, // extra value for a shot predicted to kill
    suicidePenalty: 80, // extra penalty for a shot predicted to kill the shooter
    ammoThrift: 0.85, // limited-ammo weapons (heavy, grenade) are scored x this, so they are used when clearly better
    shaping: 6, // max value for landing near an enemy without damaging it (gives the coarse search a gradient)
    shapingRange: 500, // px over which the shaping fades out
    search: { angleMin: 5, angleMax: 85, coarseAngle: 10, powerMin: 15, coarsePower: 10, refineTop: 4, refinePasses: 3 },
    ultBonus: 1.25, // ultimate shots are scored x this so bots spend a ready ultimate
    levels: {
      easy: { angleError: 7, powerError: 9, selfWeight: 0.3, pickTop: 4, weapons: ["shell", "mini"] },
      normal: { angleError: 2.5, powerError: 4, selfWeight: 1, pickTop: 2, weapons: ["shell", "heavy", "mini", "grenade"] },
      hard: { angleError: 0.6, powerError: 1.2, selfWeight: 1.5, pickTop: 1, weapons: ["shell", "heavy", "mini", "grenade"] },
    },
  },
  /** Phase 10 cosmetic effects (core/fx.ts). Never affects the simulation. */
  fx: {
    maxParticles: 1400,
    shakeMax: 20, // screen px at full trauma
    shakeDecay: 1.8, // trauma/s
    shakePerBlast: 1 / 220, // trauma added per px of blast radius
    debrisPerCrater: 0.35, // debris particles per px of crater radius
    smokePerCrater: 0.22,
    shellSmokeEvery: 0.025, // s between smoke puffs behind a flying shell
    debrisColors: ["#6b4a2b", "#7d5a36", "#8b6a43", "#4f6b2f", "#5a5a5a"],
  },
  preview: {
    maxTime: 6, // s of flight simulated for the preview line
    dotSpacing: 14, // px between preview dots
    visibleFraction: 0.32, // show only the opening of a shot so players must judge the landing themselves
  },
  camera: {
    minZoom: 0.4, // clamped up so the view never shows void outside the world
    maxZoom: 3,
    smoothing: 8, // higher = snappier follow
    panSpeed: 700, // px/s (screen) for keyboard panning
    zoomStep: 1.12,
  },
} as const;

export type Config = typeof CONFIG;
