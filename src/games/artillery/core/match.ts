import { CONFIG } from "../config";
import { type AiLevel, planShot, type AiPlan } from "./ai";
import { aimAtPoint, fire, stepAim } from "./aim";
import { beginTurn, Character, endTurn, fallDamage, NO_INPUT, spawnCharacters, stepCharacter } from "./character";
import { explodeImpact } from "./explosion";
import { Projectile, stepProjectile, type ImpactKind } from "./projectile";
import { mulberry32 } from "./rng";
import { Terrain } from "./terrain";
import { windAccel, windForTurn } from "./wind";
import { selectWeapon, WEAPONS, type WeaponId } from "./weapons";

const M = CONFIG.match, FIXED = CONFIG.character.fixedDt;

/**
 * Phase 7: the authoritative match / turn manager. Pure TypeScript, no host imports, deterministic given (seed, players, inputs).
 *
 * Flow:  turn  --(fire | pass | timer | active character dies)-->  resolving  --(shell gone AND everyone settled for
 *        `settleHold`, or `resolveTimeout`)-->  between  --(`turnGap`)-->  next turn   ...   or  over  (last one standing).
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
}
export const IDLE: PlayerInput = { left: false, right: false, angleUp: false, angleDown: false, powerUp: false, powerDown: false, fine: false };

export interface MatchPlayer {
  /** Display name; omit to keep the colour name (Red, Blue, ...). */
  name?: string;
  /** Host player id that controls this character, or null for an AI opponent (Phase 9). */
  owner: string | null;
  /** AI difficulty (only meaningful when `owner` is null). Defaults to CONFIG.ai.defaultLevel. */
  level?: AiLevel;
}

/** Flat, JSON-safe one-shot happenings. `n` increases monotonically so clients can drop ones they have already seen. */
export interface MatchEvent {
  n: number;
  t: "turn" | "fire" | "explosion" | "splash" | "damage" | "death" | "pass" | "over";
  id?: string;
  x?: number;
  y?: number;
  /** explosion: crater radius / blast radius. */
  r?: number;
  blast?: number;
  kind?: ImpactKind;
  amount?: number;
  hp?: number;
  cause?: "damage" | "drown" | "left" | "fall";
  by?: string;
  turn?: number;
  /** "bot" = the AI found no worthwhile shot and passed. */
  reason?: "timeout" | "manual" | "bot";
  winnerId?: string | null;
}

export interface CharSnap {
  id: string; name: string; color: string; owner: string | null;
  x: number; y: number; vy: number; kvx: number; facing: 1 | -1; grounded: boolean; moving: boolean; walkPhase: number;
  submerged: boolean; hp: number; maxHp: number; alive: boolean;
  moveLeft: number; moveAllowance: number; aimAngle: number; power: number; hasFired: boolean; turnActive: boolean;
  weapon: WeaponId; ammo: Record<WeaponId, number>;
}
export interface ShellSnap { id: number; shooterId: string; weapon: WeaponId; x: number; y: number; vx: number; vy: number }
export interface MatchSnapshot {
  seed: number;
  phase: MatchPhase;
  turn: number;
  currentId: string | null;
  timeLeft: number;
  winnerId: string | null;
  chars: CharSnap[];
  shells: ShellSnap[];
  /** Every crater so far, in order: clients carve them into their own copy of the terrain (never a bitmap). */
  craters: [number, number, number][];
  events: MatchEvent[];
}

export class Match {
  readonly terrain: Terrain;
  readonly chars: Character[];
  readonly owners = new Map<string, string | null>();
  projectiles: Projectile[] = [];
  craters: [number, number, number][] = [];
  events: MatchEvent[] = [];
  phase: MatchPhase = "turn";
  turn = -1;
  timeLeft: number = M.turnSeconds;
  winnerId: string | null = null;
  /** Seconds spent in the current phase. */
  phaseTime = 0;
  private settledTime = 0;
  private currentIdx = -1;
  private evN = 0;
  private shellN = 1;
  private readonly hasHumans: boolean;
  private inputs = new Map<string, PlayerInput>();
  private jumpQ = new Set<string>();
  private fireQ = new Set<string>();
  private passQ = new Set<string>();
  private aimQ = new Map<string, { x: number; y: number }>();
  private readonly levels = new Map<string, AiLevel>();
  /** The AI's thinking for the current turn: undefined = not decided yet, null = nothing worth shooting (pass). */
  private bot: { turn: number; plan?: AiPlan | null } | null = null;

  constructor(readonly seed: number, players: MatchPlayer[]) {
    this.terrain = Terrain.generate(seed);
    this.chars = spawnCharacters(this.terrain, seed, players.length);
    this.chars.forEach((c, i) => { if (players[i].name) c.name = players[i].name!; this.owners.set(c.id, players[i].owner); this.levels.set(c.id, players[i].level ?? CONFIG.ai.defaultLevel); });
    this.hasHumans = players.some((p) => p.owner !== null);
    this.nextTurn();
  }

  /* ---------- read-only helpers ---------- */
  get current(): Character | null { return this.currentIdx >= 0 ? this.chars[this.currentIdx] : null; }
  get currentId(): string | null { return this.current?.id ?? null; }
  get wind(): number { return windForTurn(this.seed, Math.max(0, this.turn)); }
  get over(): boolean { return this.phase === "over"; }
  charOf(owner: string): Character[] { return this.chars.filter((c) => this.owners.get(c.id) === owner); }
  /** Does this host player control the character whose turn it is? */
  controls(owner: string): boolean { const c = this.current; return !!c && this.phase === "turn" && this.owners.get(c.id) === owner; }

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
  pass(id: string): boolean { if (!this.forActive(id)) return false; this.passQ.add(id); return true; }

  /** A player left the match: their characters are out (a leaver can't hold the game up). */
  removeOwner(owner: string): void {
    for (const c of this.charOf(owner)) if (c.alive) this.kill(c, "left");
  }

  /* ---------- simulation ---------- */
  step(dt: number = FIXED): void {
    const cur = this.phase === "turn" ? this.current : null;

    for (const c of this.chars) {
      let input = NO_INPUT;
      if (c === cur && c.canAct) {
        const inp = this.inputs.get(c.id) ?? IDLE;
        const pt = this.aimQ.get(c.id);
        if (pt) aimAtPoint(c, pt.x, pt.y);
        stepAim(c, inp, dt);
        if (this.fireQ.has(c.id)) {
          const shot = fire(c);
          if (shot) {
            this.projectiles.push(Projectile.fromFire(this.shellN++, shot));
            this.emit({ t: "fire", id: c.id, x: shot.x, y: shot.y });
            this.enterResolving();
          }
        }
        if (c.canAct) input = { left: inp.left, right: inp.right, jump: this.jumpQ.has(c.id) };
      }
      stepCharacter(this.terrain, c, input, dt);
    }
    this.jumpQ.clear(); this.fireQ.clear(); this.aimQ.clear();

    for (const c of this.chars) if (c.alive && c.submerged) this.kill(c, "drown");

    // Phase 10: hard landings hurt (falling off a cliff, being blasted high). Dead / drowned characters just clear the record.
    for (const c of this.chars) {
      const v = c.landSpeed; c.landSpeed = 0;
      const amount = c.alive && !c.submerged ? fallDamage(v) : 0;
      if (!amount) continue;
      c.hp = Math.max(0, c.hp - amount);
      this.emit({ t: "damage", id: c.id, amount, hp: c.hp, cause: "fall" });
      if (c.hp <= 0) this.kill(c, "fall");
    }

    const wind = windAccel(this.wind);
    for (const p of this.projectiles) {
      const hit = stepProjectile(p, this.terrain, this.chars, wind, dt);
      if (!hit) continue;
      const W = WEAPONS[p.weaponId];
      const boom = explodeImpact(this.terrain, this.chars, hit, W.explosion);
      if (boom) {
        if (boom.dirty) this.craters.push([hit.x, hit.y, boom.craterRadius]);
        this.emit({ t: "explosion", x: hit.x, y: hit.y, r: boom.craterRadius, blast: boom.blastRadius, kind: hit.kind });
        for (const a of boom.affected) {
          const c = this.chars.find((k) => k.id === a.id)!;
          const amount = Math.max(1, Math.ceil(a.strength * W.maxDamage));
          c.hp = Math.max(0, c.hp - amount);
          this.emit({ t: "damage", id: c.id, amount, hp: c.hp, by: p.shooterId });
          if (c.hp <= 0) this.kill(c, "damage", p.shooterId);
        }
      } else if (hit.kind === "water") this.emit({ t: "splash", x: hit.x, y: hit.y });
    }
    this.projectiles = this.projectiles.filter((p) => p.alive || p.trail.length > 0);
    for (const p of this.projectiles) if (!p.alive) p.trail.shift(); // host never renders; just let finished shells go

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
        const quiet = !this.projectiles.some((p) => p.alive) && this.chars.every((c) => c.settled);
        this.settledTime = quiet ? this.settledTime + dt : 0;
        if (this.settledTime >= M.settleHold || this.phaseTime >= M.resolveTimeout) this.finishTurn();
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

  /**
   * AI turn driver. Uses only the public commands (select / aimPoint / fire / pass), like a human client would:
   * at half the think time it plans, picks the weapon and aims (so the player can watch it line up), at the full think time it fires.
   * The plan is seeded from (seed, turn) so a Match replays identically.
   */
  private runBot(c: Character): void {
    const T = CONFIG.ai.thinkSeconds;
    if (!this.bot || this.bot.turn !== this.turn) this.bot = { turn: this.turn };
    const b = this.bot;
    if (b.plan === undefined && this.phaseTime >= T / 2) {
      const rng = mulberry32((this.seed * 7919 + this.turn * 104729 + 1) >>> 0);
      b.plan = planShot({ terrain: this.terrain, chars: this.chars, wind: this.wind }, c, this.levels.get(c.id) ?? CONFIG.ai.defaultLevel, rng);
      if (b.plan) { this.select(c.id, b.plan.weapon); this.aimPoint(c.id, b.plan.aim.x, b.plan.aim.y); }
    }
    if (b.plan !== undefined && this.phaseTime >= T) {
      if (b.plan) this.fire(c.id); // a refused fire (cannot happen for a validated plan) falls through to the turn timer
      else this.autoPass("bot");
    }
  }

  /* ---------- internals ---------- */
  private emit(e: Omit<MatchEvent, "n">): void {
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
    if (c) endTurn(c);
    this.inputs.clear();
    this.setPhase("resolving");
  }
  private kill(c: Character, cause: "damage" | "drown" | "left" | "fall", by?: string): void {
    if (!c.alive) return;
    c.alive = false;
    c.hp = 0;
    endTurn(c);
    this.emit({ t: "death", id: c.id, cause, by });
  }
  private finishTurn(): void {
    if (this.isOver()) this.endMatch();
    else this.setPhase("between");
  }
  private isOver(): boolean {
    const alive = this.chars.filter((c) => c.alive);
    if (alive.length <= 1) return true;
    return this.hasHumans && !alive.some((c) => this.owners.get(c.id) !== null);
  }
  private endMatch(): void {
    const alive = this.chars.filter((c) => c.alive);
    this.winnerId = alive.length === 1 ? alive[0].id : null; // null = draw (everyone died, e.g. a blast that killed the last two)
    this.setPhase("over");
    this.emit({ t: "over", winnerId: this.winnerId });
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
    this.timeLeft = M.turnSeconds;
    this.inputs.clear();
    this.setPhase("turn");
    this.emit({ t: "turn", id: c.id, turn: this.turn });
  }

  /* ---------- network ---------- */
  snapshot(): MatchSnapshot {
    return {
      seed: this.seed,
      phase: this.phase,
      turn: this.turn,
      currentId: this.phase === "turn" ? this.currentId : null,
      timeLeft: this.timeLeft,
      winnerId: this.winnerId,
      chars: this.chars.map((c) => ({
        id: c.id, name: c.name, color: c.color, owner: this.owners.get(c.id) ?? null,
        x: c.x, y: c.y, vy: c.vy, kvx: c.kvx, facing: c.facing, grounded: c.grounded, moving: c.moving, walkPhase: c.walkPhase,
        submerged: c.submerged, hp: c.hp, maxHp: c.maxHp, alive: c.alive,
        moveLeft: c.moveLeft, moveAllowance: c.moveAllowance, aimAngle: c.aimAngle, power: c.power, hasFired: c.hasFired, turnActive: c.turnActive, weapon: c.weapon, ammo: { ...c.ammo },
      })),
      shells: this.projectiles.filter((p) => p.alive).map((p) => ({ id: p.id, shooterId: p.shooterId, weapon: p.weaponId, x: p.x, y: p.y, vx: p.ball.vx, vy: p.ball.vy })),
      craters: this.craters,
      events: this.events,
    };
  }
}
