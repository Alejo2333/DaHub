import { CONFIG } from "../config";
import { type AiLevel, planShot, type AiPlan } from "./ai";
import { aimAtPoint, aimOrigin, fire, setPower, stepAim, worldAngleDeg, type FireEvent } from "./aim";
import { allies, applyKit, applyKnockback, beginTurn, Character, endTurn, fallDamage, NO_INPUT, setClass, spawnCharacters, stepCharacter, type Look } from "./character";
import { CLASSES, CLASS_IDS, type ClassId } from "./classes";
import { blastStrength, explode, explodeImpact, type ExplosionParams } from "./explosion";
import { CONCRETE, MAPS, type MapId } from "./maps";
import { crateKind, placeHazards, type Prop } from "./props";
import { MODES, type ModeDef, type ModeId } from "./modes";
import { Projectile, stepProjectile, type Impact, type ImpactKind } from "./projectile";
import { mulberry32 } from "./rng";
import { Terrain } from "./terrain";
import { gustAt, windAccel, windForTurn } from "./wind";
import { selectWeapon, WEAPONS, type ShotId, type WeaponId } from "./weapons";

const M = CONFIG.match, FIXED = CONFIG.character.fixedDt, U = CONFIG.ult, H = CONFIG.character.height;

/**
 * The authoritative match / turn manager. Pure TypeScript, no host imports, deterministic given (seed, players, options, inputs).
 *
 * Flow:  turn  --(fire | pass | timer | active character dies)-->  resolving  --(shells gone, strikes landed AND everyone settled
 *        for `settleHold`, or `resolveTimeout`)-->  between  --(`turnGap`)-->  next turn   ...   or  over  (last one / last squad standing).
 *
 * The HOST owns the one real Match and steps it at a fixed 60 Hz. Clients never simulate: they receive snapshot() and mirror it
 * with core/view.ts. The same class also runs locally for the hot-seat sandbox (ui mode "local").
 */

export type MatchPhase = "turn" | "resolving" | "between" | "over";

/** Held controls of the ACTIVE character. Jump / fire / pass / mouse-aim are one-shot calls instead (jump(), fire(), ...). */
export interface PlayerInput {
  left: boolean;
  right: boolean;
  angleUp: boolean;
  angleDown: boolean;
  powerUp: boolean;
  powerDown: boolean;
  fine: boolean;
  /** W held (jetpack thrust). */
  up: boolean;
}
export const IDLE: PlayerInput = { left: false, right: false, angleUp: false, angleDown: false, powerUp: false, powerDown: false, fine: false, up: false };

export interface MatchPlayer {
  /** Display name; omit to keep the colour name (Red, Blue, ...). */
  name?: string;
  /** Host player id that controls this character, or null for an AI opponent. */
  owner: string | null;
  /** AI difficulty (only meaningful when `owner` is null). Defaults to CONFIG.ai.defaultLevel. */
  level?: AiLevel;
  /** Operative class; omitted = Operator (bots get a random one from the host). */
  cls?: ClassId;
  /** Team index for team modes. */
  team?: number;
  /** Cosmetics + utility kit. */
  look?: Look;
  /** Soundboard taunts played automatically when this player gets a kill / dies (sound names). */
  taunt?: { kill?: string; death?: string };
}

export type WeatherId = "clear" | "rain" | "storm" | "fog";
export type TimeOfDay = "day" | "dusk" | "night";
export interface MatchOptions {
  mode?: ModeId; map?: MapId;
  /** Mines + oil barrels on the map. */
  hazards?: boolean;
  /** Supply crates parachute in between rounds. */
  drops?: boolean;
  /** Rounds before sudden death (0 = never). */
  suddenDeath?: number;
  weather?: WeatherId;
  time?: TimeOfDay;
  /** Prebuilt terrain (custom maps); replaces generation. */
  terrain?: Terrain;
}

export type DamageCause = "damage" | "drown" | "left" | "fall" | "fire" | "gas" | "turret";

/** Flat, JSON-safe one-shot happenings. `n` increases monotonically so clients can drop ones they have already seen. */
export interface MatchEvent {
  n: number;
  t: "turn" | "fire" | "explosion" | "splash" | "damage" | "death" | "pass" | "over" | "flare" | "emp" | "zone" | "tracer" | "ult" | "tide" | "gunship" | "turret" | "turretGone"
    | "drop" | "pickup" | "mineArm" | "propGone" | "util" | "suddenDeath" | "lightning" | "emote" | "sound";
  id?: string;
  x?: number;
  y?: number;
  x2?: number;
  y2?: number;
  /** explosion: crater radius / blast radius. */
  r?: number;
  blast?: number;
  kind?: ImpactKind | string;
  amount?: number;
  hp?: number;
  cause?: DamageCause;
  by?: string;
  turn?: number;
  /** fire: what was fired. */
  w?: ShotId;
  dir?: number;
  /** "bot" = the AI found no worthwhile shot and passed. */
  reason?: "timeout" | "manual" | "bot";
  winnerId?: string | null;
  winnerTeam?: number;
}

export interface Zone { id: number; kind: "fire" | "gas"; x: number; y: number; r: number; turns: number; owner: string }
export interface Turret { id: number; owner: string; x: number; y: number; hp: number; turns: number; facing: 1 | -1 }

/**
 * A character on the wire. To save bandwidth, fields that never change (name, colour, class, team, looks...) are only in full
 * snapshots, and fields at their default (0 / false / null) are left out. MatchView keeps the last known values.
 */
export interface CharSnap {
  id: string; owner: string | null; alive: boolean;
  name?: string; color?: string; maxHp?: number; moveAllowance?: number; cls?: ClassId; team?: number; look?: Look;
  x: number; y: number; vy?: number; kvx?: number; facing: 1 | -1; grounded?: boolean; moving?: boolean; walkPhase?: number;
  submerged?: boolean; hp: number;
  moveLeft?: number; aimAngle: number; power: number; hasFired?: boolean; turnActive?: boolean;
  weapon: WeaponId; ammo: Record<WeaponId, number>;
  ult?: number; ultArmed?: boolean; jammed?: number;
  jetUses?: number; grappleUses?: number; jetArmed?: boolean; jetFuel?: number; grapple?: { x: number; y: number; t: number } | null;
}
const STATIC_KEYS = ["name", "color", "maxHp", "moveAllowance", "cls", "team", "look"] as const;
export interface ShellSnap { id: number; shooterId: string; weapon: ShotId; x: number; y: number; vx: number; vy: number }
export interface MatchSnapshot {
  seed: number;
  mode: ModeId;
  map: MapId;
  phase: MatchPhase;
  turn: number;
  currentId: string | null;
  timeLeft: number;
  winnerId: string | null;
  winnerTeam: number;
  wind: number;
  windNext: number;
  waterLevel: number;
  chars: CharSnap[];
  shells: ShellSnap[];
  /**
   * Terrain changes ([0,x,y,r] carve / [1,x,y,w,h,mat] fill) from index `opsBase` on: clients replay them, never a bitmap.
   * Most snapshots carry only the recent ones; a full list (opsBase 0) goes out regularly for late joiners.
   */
  ops: number[][];
  opsBase: number;
  zones: Zone[];
  turrets: Turret[];
  props: Prop[];
  weather: WeatherId;
  time: TimeOfDay;
  sudden: boolean;
  gravityScale: number;
  dragScale: number;
  events: MatchEvent[];
}

export class Match {
  readonly terrain: Terrain;
  readonly chars: Character[];
  readonly owners = new Map<string, string | null>();
  readonly mode: ModeDef;
  readonly map: MapId;
  projectiles: Projectile[] = [];
  ops: number[][] = [];
  zones: Zone[] = [];
  turrets: Turret[] = [];
  props: Prop[] = [];
  readonly weather: WeatherId;
  readonly time: TimeOfDay;
  sudden = false;
  private readonly opts: MatchOptions;
  private readonly taunts = new Map<string, { kill?: string; death?: string }>();
  events: MatchEvent[] = [];
  phase: MatchPhase = "turn";
  turn = -1;
  timeLeft: number = M.turnSeconds;
  winnerId: string | null = null;
  winnerTeam = -1;
  /** Seconds spent in the current phase. */
  phaseTime = 0;
  /** Seconds since the match began (schedules air strikes). */
  clock = 0;
  private pending: { at: number; shot: FireEvent }[] = [];
  private settledTime = 0;
  private currentIdx = -1;
  private evN = 0;
  private shellN = 1;
  private entN = 1;
  private roundTurns = 0;
  private round = 0;
  private readonly hasHumans: boolean;
  private inputs = new Map<string, PlayerInput>();
  private jumpQ = new Set<string>();
  private fireQ = new Set<string>();
  private passQ = new Set<string>();
  private aimQ = new Map<string, { x: number; y: number }>();
  private readonly levels = new Map<string, AiLevel>();
  /** The AI's thinking for the current turn: undefined = not decided yet, null = nothing worth shooting (pass). */
  private bot: { turn: number; plan?: AiPlan | null } | null = null;

  constructor(readonly seed: number, players: MatchPlayer[], opts: MatchOptions = {}) {
    this.opts = opts;
    this.mode = MODES[opts.mode ?? "ffa"];
    this.map = opts.map ?? "valley";
    this.weather = opts.weather ?? "clear";
    this.time = opts.time ?? "day";
    this.terrain = opts.terrain ?? Terrain.generate(seed, this.map);
    if (this.weather === "rain" || this.weather === "storm") this.terrain.dragScale = CONFIG.weather.rainDrag;
    this.chars = spawnCharacters(this.terrain, seed, players.length);
    this.chars.forEach((c, i) => {
      const p = players[i];
      if (p.name) c.name = p.name;
      setClass(c, p.cls ?? "operator");
      c.team = this.mode.teams ? (p.team ?? i % 2) : -1;
      c.maxHp = c.hp = this.mode.health;
      if (p.look) c.look = { ...p.look };
      if (p.taunt) this.taunts.set(c.id, p.taunt);
      applyKit(c);
      this.owners.set(c.id, p.owner);
      this.levels.set(c.id, p.level ?? CONFIG.ai.defaultLevel);
    });
    this.hasHumans = players.some((p) => p.owner !== null);
    if (opts.hazards) this.props = placeHazards(this.terrain, seed, this.chars, () => this.entN++);
    this.nextTurn();
  }

  /* ---------- read-only helpers ---------- */
  get current(): Character | null { return this.currentIdx >= 0 ? this.chars[this.currentIdx] : null; }
  get currentId(): string | null { return this.current?.id ?? null; }
  windAt(turn: number): number { return Math.max(-1.5, Math.min(1.5, windForTurn(this.seed, Math.max(0, turn)) * this.mode.windScale * (MAPS[this.map]?.physics?.wind ?? 1))); }
  /** Wind (fraction) a shell feels `age` s into its flight: storms gust during the flight. */
  windInFlight(age: number): number {
    const w = this.wind;
    return this.weather === "storm" && (MAPS[this.map]?.physics?.wind ?? 1) > 0 ? Math.max(-1.8, Math.min(1.8, w + gustAt(this.seed, this.turn, age))) : w;
  }
  get wind(): number { return this.windAt(this.turn); }
  get over(): boolean { return this.phase === "over"; }
  /** Carve ops as [x, y, r] (older callers / tests). */
  get craters(): [number, number, number][] { return this.ops.filter((o) => o[0] === 0).map((o) => [o[1], o[2], o[3]]); }
  charOf(owner: string): Character[] { return this.chars.filter((c) => this.owners.get(c.id) === owner); }
  /** Does this host player control the character whose turn it is? */
  controls(owner: string): boolean { const c = this.current; return !!c && this.phase === "turn" && this.owners.get(c.id) === owner; }
  private enemies(a: Character, b: Character) { return a !== b && !allies(a, b); }

  /* ---------- commands (host validates the sender, the Match validates the turn). All return whether they were accepted. ---------- */
  private forActive(id: string): Character | null {
    const c = this.current;
    return c && c.id === id && this.phase === "turn" && c.canAct ? c : null;
  }
  setInput(id: string, input: Partial<PlayerInput>): boolean {
    if (!this.forActive(id)) return false;
    this.inputs.set(id, { ...(this.inputs.get(id) ?? IDLE), ...input });
    return true;
  }
  /** Choose the weapon for this turn's shot (before firing). */
  select(id: string, w: WeaponId): boolean { const c = this.forActive(id); return !!c && selectWeapon(c, w); }
  jump(id: string): boolean { if (!this.forActive(id)) return false; this.jumpQ.add(id); return true; }
  aimPoint(id: string, x: number, y: number): boolean {
    if (!this.forActive(id) || !Number.isFinite(x) || !Number.isFinite(y)) return false;
    this.aimQ.set(id, { x, y });
    return true;
  }
  fire(id: string): boolean { if (!this.forActive(id)) return false; this.fireQ.add(id); return true; }
  /** Movement tool: "jet" arms the jetpack (hold W to thrust), "grapple" fires the hook along the aim. Never ends the turn. */
  util(id: string, u: "jet" | "grapple"): boolean {
    const c = this.forActive(id);
    if (!c || c.grapple) return false;
    const U = CONFIG.util;
    if (u === "jet") {
      if (c.jetArmed || c.jetUses <= 0) return false;
      c.jetUses--; c.jetArmed = true; c.jetFuel = U.jetFuel;
      this.emit({ t: "util", id: c.id, kind: "jet", x: c.x, y: c.y });
      return true;
    }
    if (c.grappleUses <= 0) return false;
    const o = aimOrigin(c), a = (worldAngleDeg(c) * Math.PI) / 180, ux = Math.cos(a), uy = -Math.sin(a);
    for (let d = 10; d <= U.grappleRange; d += 2) {
      const x = o.x + ux * d, y = o.y + uy * d;
      if (this.terrain.isSolid(x, y)) {
        c.grappleUses--;
        c.grapple = { x: o.x + ux * (d - 4), y: o.y + uy * (d - 4), t: 0 };
        this.emit({ t: "util", id: c.id, kind: "grapple", x: c.grapple.x, y: c.grapple.y });
        return true;
      }
    }
    this.emit({ t: "util", id: c.id, kind: "miss", x: o.x + ux * U.grappleRange, y: o.y + uy * U.grappleRange });
    return false;
  }

  /** Quick emote from a player (rate limited by the host). Shown over their soldier. */
  emote(owner: string, i: number): boolean {
    const c = this.chars.find((k) => this.owners.get(k.id) === owner && k.alive) ?? this.chars.find((k) => this.owners.get(k.id) === owner);
    if (!c || !Number.isInteger(i) || i < 0 || i > 7) return false;
    this.emit({ t: "emote", id: c.id, amount: i });
    return true;
  }

  /** Soundboard: any player, any time (the host enforces the cooldown). `kind` = sound name. */
  sound(owner: string, name: string): boolean {
    const mine = this.chars.filter((k) => this.owners.get(k.id) === owner);
    if (!name || name.length > 64) return false;
    this.emit({ t: "sound", id: mine[0]?.id, kind: name, by: owner });
    return true;
  }

  /** Set shot power directly (hold-to-charge). */
  power(id: string, p: number): boolean { const c = this.forActive(id); return !!c && setPower(c, p); }
  pass(id: string): boolean { if (!this.forActive(id)) return false; this.passQ.add(id); return true; }

  /**
   * Ultimate. Shot ultimates toggle "armed" (the next fire() launches the ultimate projectile); instant ultimates
   * (cover, turret) happen right now and the turn continues.
   */
  ult(id: string): boolean {
    const c = this.forActive(id);
    if (!c || c.ultCharge < 100 || c.jammed > 0) return false;
    const d = CLASSES[c.cls];
    if (d.shot) { c.ultArmed = !c.ultArmed; return true; }
    if (d.ult === "cover") this.deployCover(c);
    else if (d.ult === "turret") this.deployTurret(c);
    c.ultCharge = 0;
    this.emit({ t: "ult", id: c.id, kind: d.ult, x: c.x, y: c.y });
    return true;
  }

  /** A player left the match: their characters are out (a leaver can't hold the game up). */
  removeOwner(owner: string): void {
    for (const c of this.charOf(owner)) if (c.alive) this.kill(c, "left");
  }

  /* ---------- simulation ---------- */
  step(dt: number = FIXED): void {
    const cur = this.phase === "turn" ? this.current : null;
    this.clock += dt;

    for (const c of this.chars) {
      let input = NO_INPUT;
      if (c === cur && c.canAct) {
        const inp = this.inputs.get(c.id) ?? IDLE;
        const pt = this.aimQ.get(c.id);
        if (pt) aimAtPoint(c, pt.x, pt.y);
        stepAim(c, inp, dt);
        if (this.fireQ.has(c.id)) {
          const shot = fire(c, this.terrain);
          if (shot) {
            this.projectiles.push(Projectile.fromFire(this.shellN++, shot));
            const W = WEAPONS[shot.weapon ?? "shell"];
            if (W.recoil) applyKnockback(c, -Math.sign(shot.vx || c.facing) * W.recoil, 0);
            this.emit({ t: "fire", id: c.id, x: shot.x, y: shot.y, w: shot.weapon, dir: Math.sign(shot.vx) || c.facing });
            this.enterResolving();
          }
        }
        if (c.canAct) input = { left: inp.left, right: inp.right, up: inp.up, jump: this.jumpQ.has(c.id) };
      }
      stepCharacter(this.terrain, c, input, dt);
    }
    this.jumpQ.clear(); this.fireQ.clear(); this.aimQ.clear();

    for (const c of this.chars) if (c.alive && c.submerged) this.kill(c, "drown");

    // Hard landings hurt (falling off a cliff, being blasted high). Dead / drowned characters just clear the record.
    for (const c of this.chars) {
      const v = c.landSpeed; c.landSpeed = 0;
      const amount = c.alive && !c.submerged ? fallDamage(v, CLASSES[c.cls].fallScale) : 0;
      if (amount) this.hurt(c, amount, "fall");
    }

    // Air strikes arriving.
    while (this.pending.length && this.pending[0].at <= this.clock) this.projectiles.push(Projectile.fromFire(this.shellN++, this.pending.shift()!.shot));

    for (const p of this.projectiles) {
      const hit = stepProjectile(p, this.terrain, this.chars, windAccel(this.windInFlight(p.age)), dt);
      if (hit) this.impact(p, hit);
    }
    this.stepProps(dt);
    this.projectiles = this.projectiles.filter((p) => p.alive || p.trail.length > 0);
    for (const p of this.projectiles) if (!p.alive) p.trail.shift(); // host never renders; just let finished shells go

    // Turrets drop when the ground under them is blown away.
    for (const tu of this.turrets) {
      if (!this.terrain.isSolid(tu.x, tu.y)) tu.y += 4;
      if (tu.y > this.terrain.waterLevel) tu.hp = 0;
    }
    this.cleanTurrets();

    this.phaseTime += dt;
    switch (this.phase) {
      case "turn": {
        this.timeLeft = Math.max(0, this.timeLeft - dt);
        const c = this.current!;
        if (!c.alive) this.enterResolving();
        else if (this.passQ.has(c.id)) this.autoPass("manual");
        else if (this.timeLeft <= 0) this.autoPass("timeout");
        else if (this.owners.get(c.id) === null) this.runBot(c);
        break;
      }
      case "resolving": {
        const quiet = !this.projectiles.some((p) => p.alive) && this.pending.length === 0 && this.chars.every((c) => c.settled) &&
          !this.props.some((p) => p.fuse >= 0 || !p.landed);
        this.settledTime = quiet ? this.settledTime + dt : 0;
        if (this.settledTime >= M.settleHold || this.phaseTime >= M.resolveTimeout + (this.pending.length ? 4 : 0)) this.finishTurn();
        break;
      }
      case "between":
        if (this.phaseTime >= M.turnGap) this.nextTurn();
        break;
      case "over":
        break;
    }
    this.passQ.clear();
  }

  /** What a landed shell does: blast + damage, plus the special effect of ultimate shots. */
  private impact(p: Projectile, hit: Impact): void {
    const W = WEAPONS[p.weaponId], shooter = this.chars.find((c) => c.id === p.shooterId);
    const solid = hit.kind === "terrain" || hit.kind === "character" || hit.kind === "fuse";
    if (p.weaponId === "flare") {
      if (!solid) { this.emit({ t: "splash", x: hit.x, y: hit.y }); return; }
      this.emit({ t: "flare", x: hit.x, y: hit.y, id: p.shooterId });
      if (shooter) this.scheduleStrike(shooter, hit.x, hit.y);
      return;
    }
    if (p.weaponId === "emp") {
      if (!solid) { this.emit({ t: "splash", x: hit.x, y: hit.y }); return; }
      this.emit({ t: "emp", x: hit.x, y: hit.y, r: U.empRadius, id: p.shooterId });
      for (const c of this.chars) {
        if (!c.alive || c.submerged || !shooter || !this.enemies(shooter, c) || CLASSES[c.cls].empProof) continue;
        if (Math.hypot(c.x - hit.x, c.y - H / 2 - hit.y) > U.empRadius) continue;
        c.jammed = Math.max(c.jammed, 1);
        c.ultCharge = Math.max(0, c.ultCharge - U.empDrain);
        c.ultArmed = false;
        this.hurt(c, U.empDamage, "damage", p.shooterId);
      }
      for (const tu of this.turrets) {
        const o = this.chars.find((c) => c.id === tu.owner);
        if (shooter && o && this.enemies(shooter, o) && Math.hypot(tu.x - hit.x, tu.y - hit.y) <= U.empRadius) tu.hp = 0;
      }
      this.cleanTurrets();
      return;
    }
    const boom = explodeImpact(this.terrain, this.chars, hit, W.explosion);
    if (!boom) {
      if (hit.kind === "water") this.emit({ t: "splash", x: hit.x, y: hit.y, r: W.explosion.blastRadius });
      return;
    }
    this.afterBlast(hit.x, hit.y, boom, W.maxDamage, p.shooterId, hit.kind, p.weaponId);
    if (p.weaponId === "napalm") this.addZone("fire", hit.x, hit.y, U.fireZone.radius, U.fireZone.turns, p.shooterId);
    if (p.weaponId === "toxin") this.addZone("gas", hit.x, hit.y - 30, U.gasZone.radius, U.gasZone.turns, p.shooterId);
  }

  /** Shared aftermath of any blast: crater op, event, damage, turrets and props caught in it. */
  private afterBlast(x: number, y: number, boom: ReturnType<typeof explode>, maxDamage: number, by: string | undefined, kind: string, w?: ShotId) {
    if (boom.dirty) this.ops.push([0, x, y, boom.craterRadius]);
    this.emit({ t: "explosion", x, y, r: boom.craterRadius, blast: boom.blastRadius, kind, w });
    for (const a of boom.affected) {
      const c = this.chars.find((k) => k.id === a.id)!;
      this.hurt(c, Math.max(1, Math.ceil(a.strength * maxDamage)), "damage", by);
    }
    for (const tu of this.turrets) {
      const st = blastStrength(this.terrain, x, y, tu.x, tu.y - 10, boom.blastRadius);
      if (st > 0) tu.hp -= Math.ceil(st * maxDamage);
    }
    this.cleanTurrets();
    for (const pr of this.props) {
      if (Math.hypot(pr.x - x, pr.y - 8 - y) > boom.blastRadius) continue;
      if (pr.kind === "mine" && pr.fuse < 0) pr.fuse = 0.08; // chain reaction
      else if (pr.kind === "barrel" && pr.fuse < 0) pr.fuse = 0.15;
      else if (pr.kind === "crate") { pr.fuse = -2; this.emit({ t: "propGone", x: pr.x, y: pr.y, kind: "crate" }); }
    }
    this.props = this.props.filter((pr) => pr.fuse !== -2);
  }

  /** A blast that isn't a projectile (mines, barrels, lightning). */
  private boomAt(x: number, y: number, p: ExplosionParams & { maxDamage: number }, by: string | undefined, kind: string) {
    const boom = explode(this.terrain, this.chars, x, y, p);
    this.afterBlast(x, y, boom, p.maxDamage, by, kind);
  }

  private stepProps(dt: number) {
    const PC = CONFIG.props;
    const fired: Prop[] = [];
    for (const pr of this.props) {
      // fall when unsupported (crates float down under a parachute)
      if (!this.terrain.isSolid(pr.x, pr.y + 1)) {
        pr.landed = false;
        pr.vy = pr.kind === "crate" ? PC.crate.fall : Math.min(600, pr.vy + 900 * dt);
        const ny = pr.y + pr.vy * dt;
        let y = pr.y;
        while (y < ny && !this.terrain.isSolid(pr.x, y + 1)) y++;
        pr.y = y;
        if (pr.y > this.terrain.waterLevel) { pr.fuse = -2; this.emit({ t: "splash", x: pr.x, y: this.terrain.waterLevel }); continue; }
      } else { pr.landed = true; pr.vy = 0; }
      if (pr.kind === "crate") {
        const c = this.chars.find((k) => k.alive && !k.submerged && Math.abs(k.x - pr.x) < 16 && pr.y >= k.y - 44 && pr.y <= k.y + 6);
        if (c) { this.pickup(c, pr); pr.fuse = -2; }
        continue;
      }
      if (pr.kind === "mine" && pr.fuse < 0 && pr.landed && this.chars.some((k) => k.alive && !k.submerged && Math.hypot(k.x - pr.x, k.y - pr.y) < PC.mine.trigger)) {
        pr.fuse = PC.mine.fuse;
        this.emit({ t: "mineArm", x: pr.x, y: pr.y });
      }
      if (pr.fuse >= 0) { pr.fuse -= dt; if (pr.fuse < 0) fired.push(pr); }
    }
    this.props = this.props.filter((pr) => pr.fuse !== -2 && !fired.includes(pr));
    for (const pr of fired) {
      if (pr.kind === "mine") this.boomAt(pr.x, pr.y - 4, PC.mine, undefined, "mine");
      else {
        this.boomAt(pr.x, pr.y - 10, PC.barrel, undefined, "barrel");
        this.addZone("fire", pr.x, pr.y - 10, PC.barrel.fire.radius, PC.barrel.fire.turns, "");
      }
    }
  }

  private pickup(c: Character, pr: Prop) {
    const PC = CONFIG.props;
    if (pr.crate === "health") c.hp = Math.min(c.maxHp, c.hp + PC.crate.heal);
    else if (pr.crate === "ammo") { c.ammo.heavy++; c.ammo.grenade++; }
    else if (pr.crate === "ult") c.ultCharge = Math.min(100, c.ultCharge + PC.crate.ult);
    else { c.jetUses++; c.grappleUses++; }
    this.emit({ t: "pickup", id: c.id, kind: pr.crate, x: pr.x, y: pr.y, hp: c.hp });
  }

  private addZone(kind: Zone["kind"], x: number, y: number, r: number, turns: number, owner: string) {
    const z = { id: this.entN++, kind, x, y, r, turns, owner };
    this.zones.push(z);
    this.emit({ t: "zone", kind, x, y, r });
  }

  /** Pilot: a gunship run of rockets across the mark. Spotter: heavy shells dropping right on it. Deterministic scatter. */
  private scheduleStrike(c: Character, x: number, y: number) {
    const rng = mulberry32((this.seed ^ Math.imul(this.turn + 7, 0x85ebca6b)) >>> 0);
    const gy = (px: number) => { const s = this.terrain.surfaceY(px); return s < 0 ? this.terrain.waterLevel : s; };
    if (CLASSES[c.cls].ult === "gunship") {
      const G = U.gunship, dir = c.x <= x ? 1 : -1;
      this.emit({ t: "gunship", x, y, dir, id: c.id });
      for (let i = 0; i < G.rockets; i++) {
        const tx = x - G.spread + (2 * G.spread * i) / (G.rockets - 1) + (rng() - 0.5) * 30, ty = gy(tx);
        const sx = tx - dir * 420, sy = Math.max(-60, ty - 520), d = Math.hypot(tx - sx, ty - sy);
        this.pending.push({ at: this.clock + G.delay + i * G.every, shot: { shooterId: c.id, x: sx, y: sy, vx: ((tx - sx) / d) * G.speed, vy: ((ty - sy) / d) * G.speed, angle: 0, power: 100, weapon: "rocket" } });
      }
    } else {
      const A = U.artillery;
      for (let i = 0; i < A.shells; i++) {
        const tx = x + (rng() - 0.5) * 2 * A.scatter;
        this.pending.push({ at: this.clock + A.delay + i * A.every, shot: { shooterId: c.id, x: tx - 30, y: -40, vx: 30, vy: A.speed, angle: 0, power: 100, weapon: "strike" } });
      }
    }
    this.pending.sort((a, b) => a.at - b.at);
  }

  private deployCover(c: Character) {
    const C = U.cover;
    let xc = c.x + c.facing * C.gap;
    for (let k = 0; k < 4; k++) {
      const blocked = this.chars.some((o) => o.alive && Math.abs(o.x - xc) < C.width / 2 + CONFIG.character.wallHalfWidth + 2 && Math.abs(o.y - c.y) < C.height);
      if (!blocked) break;
      xc += c.facing * 18;
    }
    let gy = this.terrain.surfaceY(xc, Math.max(0, c.y - 60));
    if (gy < 0 || gy > c.y + 80) gy = c.y;
    const x0 = Math.round(xc - C.width / 2), y0 = Math.round(gy + 8 - C.height);
    if (this.terrain.fillRect(x0, y0, C.width, C.height, CONCRETE)) this.ops.push([1, x0, y0, C.width, C.height, CONCRETE]);
  }

  private deployTurret(c: Character) {
    const x = c.x + c.facing * 26;
    let y = this.terrain.surfaceY(x, Math.max(0, c.y - 50));
    if (y < 0 || y > c.y + 60) y = c.y;
    const tu: Turret = { id: this.entN++, owner: c.id, x, y, hp: U.turret.hp, turns: U.turret.turns, facing: c.facing };
    this.turrets.push(tu);
    this.emit({ t: "turret", x, y, id: c.id });
  }

  private cleanTurrets() {
    for (const tu of this.turrets) if (tu.hp <= 0) this.emit({ t: "turretGone", x: tu.x, y: tu.y });
    this.turrets = this.turrets.filter((tu) => tu.hp > 0);
  }

  /** Line of sight between two points (no solid terrain on the way). */
  private los(x0: number, y0: number, x1: number, y1: number): boolean {
    const n = Math.ceil(Math.hypot(x1 - x0, y1 - y0) / 3);
    for (let i = 1; i < n; i++) if (this.terrain.isSolid(x0 + ((x1 - x0) * i) / n, y0 + ((y1 - y0) * i) / n)) return false;
    return true;
  }

  /** Damage with class armour; charges ultimates (attacker for damage dealt to enemies, victim for damage taken). */
  private hurt(c: Character, raw: number, cause: DamageCause, by?: string): void {
    if (!c.alive) return;
    const amount = cause === "fall" ? raw : Math.max(1, Math.round(raw * CLASSES[c.cls].damageTaken));
    c.hp = Math.max(0, c.hp - amount);
    this.emit({ t: "damage", id: c.id, amount, hp: c.hp, by, cause });
    c.ultCharge = Math.min(100, c.ultCharge + amount * U.chargePerHurt * this.mode.ultCharge);
    const a = by ? this.chars.find((k) => k.id === by) : undefined;
    if (a && this.enemies(a, c)) a.ultCharge = Math.min(100, a.ultCharge + amount * U.chargePerDamage * CLASSES[a.cls].chargeScale * this.mode.ultCharge);
    if (c.hp <= 0) this.kill(c, cause === "fire" || cause === "gas" || cause === "turret" ? "damage" : cause, by);
  }

  /**
   * AI turn driver. Uses only the public commands (ult / select / aimPoint / fire / pass), like a human client would:
   * at half the think time it plans, picks the weapon and aims (so the player can watch it line up), at the full think time it fires.
   * The plan is seeded from (seed, turn) so a Match replays identically.
   */
  private runBot(c: Character): void {
    const T = CONFIG.ai.thinkSeconds;
    if (!this.bot || this.bot.turn !== this.turn) this.bot = { turn: this.turn };
    const b = this.bot;
    if (b.plan === undefined && this.phaseTime >= T / 2) {
      const d = CLASSES[c.cls];
      if (!d.shot && c.ultCharge >= 100 && (d.ult === "turret" || c.hp <= c.maxHp * 0.7)) this.ult(c.id);
      const rng = mulberry32((this.seed * 7919 + this.turn * 104729 + 1) >>> 0);
      b.plan = planShot({ terrain: this.terrain, chars: this.chars, wind: this.wind }, c, this.levels.get(c.id) ?? CONFIG.ai.defaultLevel, rng);
      if (b.plan) {
        if (b.plan.ult) { if (!c.ultArmed) this.ult(c.id); }
        else this.select(c.id, b.plan.weapon as WeaponId);
        this.aimPoint(c.id, b.plan.aim.x, b.plan.aim.y);
      }
    }
    if (b.plan !== undefined && this.phaseTime >= T) {
      if (b.plan) this.fire(c.id); // a refused fire (cannot happen for a validated plan) falls through to the turn timer
      else this.autoPass("bot");
    }
  }

  /* ---------- internals ---------- */
  private emit(e: Omit<MatchEvent, "n">): void {
    for (const k of ["x", "y", "x2", "y2"] as const) if (typeof e[k] === "number") e[k] = Math.round(e[k]! * 10) / 10; // display only: trim for the wire
    this.events.push({ n: ++this.evN, ...e });
    if (this.events.length > M.eventLog) this.events.shift();
  }
  private setPhase(p: MatchPhase): void { this.phase = p; this.phaseTime = 0; this.settledTime = 0; }

  private autoPass(reason: "timeout" | "manual" | "bot"): void {
    const c = this.current!;
    this.emit({ t: "pass", id: c.id, reason });
    this.enterResolving();
  }
  /** The active character is done (fired, passed, ran out of time or died): lock them and wait for the world to calm down. */
  private enterResolving(): void {
    const c = this.current;
    if (c) { endTurn(c); c.ultArmed = false; if (c.jammed > 0) c.jammed--; }
    this.inputs.clear();
    this.setPhase("resolving");
  }
  private kill(c: Character, cause: "damage" | "drown" | "left" | "fall", by?: string): void {
    if (!c.alive) return;
    c.alive = false;
    c.hp = 0;
    endTurn(c);
    this.emit({ t: "death", id: c.id, cause, by });
    // taunts: the killer's kill sound, then the victim's death sound
    const killer = by && by !== c.id ? this.chars.find((k) => k.id === by) : undefined;
    const ko = killer ? this.taunts.get(killer.id)?.kill : undefined, dd = this.taunts.get(c.id)?.death;
    if (killer && ko) this.emit({ t: "sound", id: killer.id, kind: ko, by: this.owners.get(killer.id) ?? undefined });
    if (dd && cause !== "left") this.emit({ t: "sound", id: c.id, kind: dd, by: this.owners.get(c.id) ?? undefined });
    for (const tu of this.turrets) if (tu.owner === c.id) tu.hp = 0;
    this.cleanTurrets();
  }
  private finishTurn(): void {
    if (this.isOver()) this.endMatch();
    else this.setPhase("between");
  }
  private sides(): Set<string> {
    return new Set(this.chars.filter((c) => c.alive).map((c) => (c.team >= 0 ? `t${c.team}` : c.id)));
  }
  private isOver(): boolean {
    const alive = this.chars.filter((c) => c.alive);
    if (alive.length <= 1 || this.sides().size <= 1) return true;
    return this.hasHumans && !alive.some((c) => this.owners.get(c.id) !== null);
  }
  private endMatch(): void {
    const alive = this.chars.filter((c) => c.alive);
    if (this.mode.teams) {
      this.winnerTeam = this.sides().size === 1 ? alive[0].team : -1;
      this.winnerId = null;
    } else this.winnerId = alive.length === 1 ? alive[0].id : null; // null = draw (everyone died, e.g. a blast that killed the last two)
    this.setPhase("over");
    this.emit({ t: "over", winnerId: this.winnerId, winnerTeam: this.winnerTeam });
  }
  private nextTurn(): void {
    if (this.isOver()) return this.endMatch();
    const n = this.chars.length;
    let i = this.currentIdx;
    do i = (i + 1) % n; while (!this.chars[i].alive);
    this.currentIdx = i;
    this.turn++;
    const c = this.chars[i];
    beginTurn(c);
    if (c.jammed > 0) c.moveLeft *= 0.5;
    if (this.turn > 0) c.ultCharge = Math.min(100, c.ultCharge + U.chargePerTurn * CLASSES[c.cls].chargeScale * this.mode.ultCharge);
    this.timeLeft = M.turnSeconds;
    this.inputs.clear();
    this.setPhase("turn");
    this.emit({ t: "turn", id: c.id, turn: this.turn });

    // Rounds: the tide rises, sudden death, supply drops, lightning.
    if (++this.roundTurns >= this.chars.filter((k) => k.alive).length) {
      this.roundTurns = 0;
      this.round++;
      const rng = mulberry32((this.seed ^ Math.imul(this.round + 11, 0x27d4eb2f)) >>> 0);
      if (this.mode.tideRise > 0 && this.round >= this.mode.tideFrom) {
        this.terrain.waterLevel = Math.max(CONFIG.terrain.minSurfaceY - 60, this.terrain.waterLevel - this.mode.tideRise);
        this.emit({ t: "tide", y: this.terrain.waterLevel });
      }
      if (!this.sudden && this.opts.suddenDeath && this.round >= this.opts.suddenDeath) {
        this.sudden = true;
        for (const k of this.chars) if (k.alive) k.hp = Math.min(k.hp, 1);
        this.emit({ t: "suddenDeath" });
      }
      if (this.opts.drops && rng() < CONFIG.drops.chance) {
        const x = 220 + rng() * (this.terrain.width - 440);
        this.props.push({ id: this.entN++, kind: "crate", crate: crateKind(rng()), x, y: -30, vy: 0, fuse: -1, landed: false });
        this.emit({ t: "drop", x });
      }
      if (this.weather === "storm") {
        const x = 150 + rng() * (this.terrain.width - 300), y = this.terrain.surfaceY(x);
        if (y > 0) { this.emit({ t: "lightning", x, y }); this.boomAt(x, y, CONFIG.weather.lightning, undefined, "lightning"); }
      }
    }
    if (this.sudden) {
      this.terrain.waterLevel = Math.max(CONFIG.terrain.minSurfaceY - 60, this.terrain.waterLevel - CONFIG.suddenDeath.rise);
      this.emit({ t: "tide", y: this.terrain.waterLevel });
    }

    // Zones age (gas drifts with the wind), then burn / poison whoever starts their turn inside.
    for (const z of this.zones) {
      z.turns--;
      if (z.kind === "gas") z.x += this.wind * U.gasZone.drift;
    }
    this.zones = this.zones.filter((z) => z.turns > 0);
    const d = CLASSES[c.cls];
    for (const z of this.zones) {
      if (Math.hypot(c.x - z.x, c.y - H / 2 - z.y) > z.r) continue;
      if (z.kind === "fire" && !d.fireproof) this.hurt(c, U.fireZone.damage, "fire", z.owner);
      if (z.kind === "gas" && !d.gasMask) this.hurt(c, U.gasZone.damage, "gas", z.owner);
    }

    // The active character's turrets fire at the nearest visible enemy.
    for (const tu of this.turrets) {
      if (tu.owner !== c.id) continue;
      const mx = tu.x, my = tu.y - 14;
      let best: Character | null = null, bd: number = U.turret.range;
      for (const e of this.chars) {
        if (!e.alive || e.submerged || !this.enemies(c, e)) continue;
        const dd = Math.hypot(e.x - mx, e.y - H / 2 - my);
        if (dd < bd && this.los(mx, my, e.x, e.y - H / 2)) { bd = dd; best = e; }
      }
      if (best) {
        tu.facing = best.x >= tu.x ? 1 : -1;
        this.emit({ t: "tracer", x: mx, y: my, x2: best.x, y2: best.y - H / 2, id: best.id });
        this.hurt(best, U.turret.damage, "turret", c.id);
      }
      tu.turns--;
      if (tu.turns <= 0) tu.hp = 0;
    }
    this.cleanTurrets();
  }

  /* ---------- network ---------- */
  /** Network snapshot. `full` = include every terrain op (otherwise only the last few). Numbers are trimmed to save bandwidth. */
  snapshot(full = true, eventsAfter = -1): MatchSnapshot {
    const r1 = (v: number) => Math.round(v * 10) / 10, r0 = (v: number) => Math.round(v);
    const opsBase = full ? 0 : Math.max(0, this.ops.length - 6);
    return {
      seed: this.seed,
      mode: this.mode.id,
      map: this.map,
      phase: this.phase,
      turn: this.turn,
      currentId: this.phase === "turn" ? this.currentId : null,
      timeLeft: r1(this.timeLeft),
      winnerId: this.winnerId,
      winnerTeam: this.winnerTeam,
      wind: this.wind,
      windNext: this.windAt(this.turn + 1),
      waterLevel: this.terrain.waterLevel,
      chars: this.chars.map((c) => trim({
        id: c.id, name: c.name, color: c.color, owner: this.owners.get(c.id) ?? null,
        x: r1(c.x), y: r1(c.y), vy: r0(c.vy), kvx: r0(c.kvx), facing: c.facing, grounded: c.grounded, moving: c.moving, walkPhase: r0(c.walkPhase),
        submerged: c.submerged, hp: c.hp, maxHp: c.maxHp, alive: c.alive,
        moveLeft: r1(c.moveLeft), moveAllowance: c.moveAllowance, aimAngle: r1(c.aimAngle), power: r1(c.power), hasFired: c.hasFired, turnActive: c.turnActive, weapon: c.weapon, ammo: { ...c.ammo },
        cls: c.cls, team: c.team, ult: r0(c.ultCharge), ultArmed: c.ultArmed, jammed: c.jammed,
        jetUses: c.jetUses, grappleUses: c.grappleUses, jetArmed: c.jetArmed, jetFuel: r1(c.jetFuel), grapple: c.grapple ? { x: r0(c.grapple.x), y: r0(c.grapple.y), t: r1(c.grapple.t) } : null, look: c.look,
      }, full)),
      shells: this.projectiles.filter((p) => p.alive).map((p) => ({ id: p.id, shooterId: p.shooterId, weapon: p.weaponId, x: r1(p.x), y: r1(p.y), vx: r0(p.ball.vx), vy: r0(p.ball.vy) })),
      ops: opsBase ? this.ops.slice(opsBase) : this.ops,
      opsBase,
      zones: this.zones.map((z) => ({ ...z })),
      turrets: this.turrets.map((t) => ({ ...t })),
      props: this.props.map((p) => ({ ...p, x: r1(p.x), y: r1(p.y), vy: r0(p.vy), fuse: r1(p.fuse) })),
      weather: this.weather,
      time: this.time,
      sudden: this.sudden,
      gravityScale: this.terrain.gravityScale,
      dragScale: this.terrain.dragScale,
      events: eventsAfter >= 0 ? this.events.filter((e) => e.n > eventsAfter) : this.events.slice(-12),
    };
  }
}

/** Drop default-valued fields (and, unless `full`, the static ones) from a character snapshot. */
function trim(c: Required<CharSnap>, full: boolean): CharSnap {
  const o: Record<string, unknown> = { ...c };
  for (const k of Object.keys(o)) if (k !== "alive" && k !== "owner" && (o[k] === 0 || o[k] === false || o[k] === null)) delete o[k];
  if (!full) for (const k of STATIC_KEYS) delete o[k];
  return o as unknown as CharSnap;
}

/** Random class for bots, deterministic per (seed, index). */
export const botClass = (seed: number, i: number): ClassId => CLASS_IDS[Math.floor(mulberry32((seed ^ Math.imul(i + 3, 0x9e3779b1)) >>> 0)() * CLASS_IDS.length)];
