import { CONFIG } from "../config";
import { stepBall } from "./ballistics";
import { Character } from "./character";
import type { MapId } from "./maps";
import type { MatchEvent, MatchPhase, MatchSnapshot, TimeOfDay, Turret, WeatherId, Zone } from "./match";
import type { Prop } from "./props";
import { gustAt } from "./wind";
import { MODES, type ModeDef, type ModeId } from "./modes";
import { Projectile } from "./projectile";
import { WEAPONS } from "./weapons";
import { Terrain } from "./terrain";
import { windAccel } from "./wind";

/**
 * Client-side mirror of the host's Match. Never simulates gameplay: it copies each published snapshot, replays the same terrain
 * ops into its own terrain (so only ops travel over the network, not bitmaps) and smooths what it draws.
 * Exposes the same shape the renderer reads from a local Match (terrain, chars, projectiles, wind, ...).
 */
export class MatchView {
  readonly terrain: Terrain;
  chars: Character[] = [];
  projectiles: Projectile[] = [];
  zones: Zone[] = [];
  turrets: Turret[] = [];
  props: Prop[] = [];
  weather: WeatherId = "clear";
  time: TimeOfDay = "day";
  sudden = false;
  phase: MatchPhase = "turn";
  turn = 0;
  currentId: string | null = null;
  timeLeft = 0;
  winnerId: string | null = null;
  winnerTeam = -1;
  wind = 0;
  windNext = 0;
  mode: ModeDef;
  private targets = new Map<string, { x: number; y: number }>();
  private opCount = 0;
  private lastEvent = -1;

  constructor(readonly seed: number, readonly map: MapId = "valley", mode: ModeId = "ffa", terrain?: Terrain) {
    this.terrain = terrain ?? Terrain.generate(seed, map);
    this.mode = MODES[mode];
  }

  windInFlight(age: number): number {
    return this.weather === "storm" && this.wind !== 0 ? Math.max(-1.8, Math.min(1.8, this.wind + gustAt(this.seed, this.turn, age))) : this.wind;
  }
  get current(): Character | null { return this.chars.find((c) => c.id === this.currentId) ?? null; }

  /**
   * Take a snapshot. Returns the events that are new since the previous call (none on the very first snapshot, so joining mid-match
   * doesn't replay history). `snap` skips position smoothing (first snapshot / tests).
   */
  apply(s: MatchSnapshot, snap = false): MatchEvent[] {
    // Ops arrive from index opsBase on; if we've missed some (late join), wait for the next full list.
    const base = s.opsBase ?? 0;
    if (base <= this.opCount) {
      for (let i = this.opCount; i < base + s.ops.length; i++) this.terrain.applyOp(s.ops[i - base]);
      this.opCount = Math.max(this.opCount, base + s.ops.length);
    }
    this.terrain.waterLevel = s.waterLevel;
    this.mode = MODES[s.mode] ?? this.mode;

    this.phase = s.phase; this.turn = s.turn; this.currentId = s.currentId; this.timeLeft = s.timeLeft; this.winnerId = s.winnerId;
    this.winnerTeam = s.winnerTeam; this.wind = s.wind; this.windNext = s.windNext;
    this.zones = s.zones; this.turrets = s.turrets; this.props = s.props ?? [];
    this.weather = s.weather ?? "clear"; this.time = s.time ?? "day"; this.sudden = !!s.sudden;
    this.terrain.gravityScale = s.gravityScale ?? 1; this.terrain.dragScale = s.dragScale ?? 1;

    const first = this.chars.length === 0;
    for (const cs of s.chars) {
      let c = this.chars.find((k) => k.id === cs.id);
      if (!c) {
        if (cs.name === undefined) continue; // static info only comes in full snapshots: wait for one
        c = new Character(cs.id, cs.name, cs.color ?? "#888", cs.x, cs.y); this.chars.push(c);
      }
      const far = Math.hypot(c.x - cs.x, c.y - cs.y) > 120;
      this.targets.set(c.id, { x: cs.x, y: cs.y });
      if (snap || first || far) { c.x = cs.x; c.y = cs.y; }
      // static fields: keep the last known value when a snapshot leaves them out
      if (cs.name !== undefined) c.name = cs.name;
      if (cs.color !== undefined) c.color = cs.color;
      if (cs.maxHp !== undefined) c.maxHp = cs.maxHp;
      if (cs.moveAllowance !== undefined) c.moveAllowance = cs.moveAllowance;
      if (cs.cls !== undefined) c.cls = cs.cls;
      if (cs.team !== undefined) c.team = cs.team;
      if (cs.look) c.look = cs.look;
      // dynamic fields: a missing one means its default (0 / false / null)
      c.vy = cs.vy ?? 0; c.kvx = cs.kvx ?? 0; c.facing = cs.facing; c.grounded = cs.grounded ?? false; c.moving = cs.moving ?? false;
      c.walkPhase = cs.walkPhase ?? 0; c.submerged = cs.submerged ?? false; c.hp = cs.hp; c.alive = cs.alive; c.moveLeft = cs.moveLeft ?? 0;
      c.aimAngle = cs.aimAngle ?? 0; c.power = cs.power ?? 0; c.hasFired = cs.hasFired ?? false; c.turnActive = cs.turnActive ?? false; c.weapon = cs.weapon; c.ammo = { ...cs.ammo };
      c.ultCharge = cs.ult ?? 0; c.ultArmed = cs.ultArmed ?? false; c.jammed = cs.jammed ?? 0;
      c.jetUses = cs.jetUses ?? 0; c.grappleUses = cs.grappleUses ?? 0; c.jetArmed = cs.jetArmed ?? false; c.jetFuel = cs.jetFuel ?? 0; c.grapple = cs.grapple ?? null;
    }

    const live = new Set(s.shells.map((p) => p.id));
    for (const p of this.projectiles) if (!live.has(p.id)) p.alive = false;
    for (const sh of s.shells) {
      let p = this.projectiles.find((k) => k.id === sh.id);
      if (!p) { p = new Projectile(sh.id, sh.shooterId, { shooterId: sh.shooterId, x: sh.x, y: sh.y, vx: sh.vx, vy: sh.vy, angle: 0, power: 0, weapon: sh.weapon }); this.projectiles.push(p); }
      p.ball.x = sh.x; p.ball.y = sh.y; p.ball.vx = sh.vx; p.ball.vy = sh.vy;
    }

    const fresh = first && this.lastEvent < 0 ? [] : s.events.filter((e) => e.n > this.lastEvent);
    for (const e of s.events) this.lastEvent = Math.max(this.lastEvent, e.n);
    return fresh;
  }

  /** Per-frame smoothing: glide characters toward the latest snapshot and fly shells on between snapshots (visual only). */
  update(dt: number): void {
    const k = 1 - Math.exp(-30 * dt);
    for (const c of this.chars) {
      const t = this.targets.get(c.id);
      if (!t) continue;
      c.x += (t.x - c.x) * k;
      c.y += (t.y - c.y) * k;
    }
    for (const p of this.projectiles) {
      if (p.alive) {
        const W = WEAPONS[p.weaponId];
        p.age += dt;
        stepBall(p.ball, dt, windAccel(this.windInFlight(p.age)), W.windInfluence, W.drag * this.terrain.dragScale, W.gravityScale * this.terrain.gravityScale);
        p.trail.push({ x: p.ball.x, y: p.ball.y });
        if (p.trail.length > CONFIG.projectile.trailLength) p.trail.shift();
      } else p.trail.shift();
    }
    this.projectiles = this.projectiles.filter((p) => p.alive || p.trail.length > 0);
  }
}
