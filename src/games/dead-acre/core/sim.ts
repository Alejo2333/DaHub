import { FISTS, ITEMS, defOf, makeItem, type Item, type ItemDef } from "./items";
import { makeRng, pick, range, type Rng } from "./rng";
import {
  E, H, W, addObj, collide, doorKey, edgeBetween, flowField, generateWorld, idx, inside, lineOfSight, rollLoot,
  type Container, type Door, type World,
} from "./world";

/** Real seconds -> game minutes. One in-game day lasts 24 real minutes. */
export const MIN_PER_SEC = 1;
const SLEEP_MIN_PER_SEC = 16;
export const START_HOUR = 9;

export const SPEED = { walk: 2.3, run: 4.4, sneak: 1.25, aim: 1.5 };
const PLAYER_R = 0.28, ZOMBIE_R = 0.3;

export type WoundKind = "scratch" | "laceration" | "bite";
export interface Wound { id: number; part: string; kind: WoundKind; bleeding: boolean; bandaged: boolean; disinfected: boolean; heal: number }
export type ActionKind = "search" | "eat" | "drink" | "bandage" | "disinfect" | "pills" | "reload" | "sink";
export interface Action { kind: ActionKind; t: number; dur: number; target: number }
export interface Player {
  x: number; z: number; face: number; speed: number;
  hp: number; hunger: number; thirst: number; fatigue: number; stamina: number; panic: number; pain: number;
  /** 0 = healthy. Rises from 0 to 1 once infected; at 1 you die. */
  infection: number; infected: boolean; infectionRate: number;
  wounds: Wound[]; inv: Item[]; equipped: number | null;
  light: boolean; moving: boolean; running: boolean; sneaking: boolean; aiming: boolean;
  swingCd: number; swing: number; shoveCd: number; shove: number; stagger: number; recoil: number;
  action: Action | null; sleeping: boolean; alive: boolean; kills: number; causeOfDeath: string;
  walkPhase: number;
}
export type ZState = "idle" | "wander" | "investigate" | "chase" | "down" | "dead";
export interface Zombie {
  id: number; x: number; z: number; face: number; hp: number; speed: number; state: ZState;
  tx: number; tz: number; timer: number; memory: number; seen: boolean; senseT: number;
  attackCd: number; lunge: number; down: number; hitFlash: number; deadT: number; walkPhase: number; bang: number;
  /** Smoothed 0..1: how visible this zombie is to the player (line of sight + view cone). */
  vis: number;
  look: { skin: number; shirt: number; pants: number; hair: number; tall: number; female: boolean };
  groanCd: number;
}
export interface Noise { x: number; z: number; r: number }
export interface LogLine { id: number; text: string; tone: "info" | "warn" | "bad" | "good" }
export interface Blood { x: number; z: number; s: number; rot: number }
/** Something the renderer or audio wants to know about this frame. */
export type FxEvent =
  | { t: "swing"; heavy: boolean } | { t: "hit"; x: number; z: number; kill: boolean } | { t: "miss" }
  | { t: "shot"; x: number; z: number; tx: number; tz: number } | { t: "empty" } | { t: "hurt"; kind: WoundKind }
  | { t: "groan"; x: number; z: number } | { t: "door"; open: boolean; x: number; z: number } | { t: "bang"; x: number; z: number }
  | { t: "shove" } | { t: "step"; run: boolean; surface: number } | { t: "eat" } | { t: "break"; x: number; z: number } | { t: "reload" };

export interface Input {
  /** Desired move direction in world space, length 0..1. */
  mx: number; mz: number;
  /** Cursor position on the ground. */
  ax: number; az: number;
  run: boolean; sneak: boolean; aim: boolean; attack: boolean;
}

const PARTS = ["left hand", "right hand", "left forearm", "right forearm", "left upper arm", "right upper arm", "neck", "upper torso", "lower torso", "left thigh", "right thigh", "left shin", "right shin"];
const SKINS = [0x9a9a7a, 0x8e9277, 0xa39b80, 0x7f7a68, 0x9c8e7b, 0x6f6a5a, 0x8b8f7c];
const SHIRTS = [0x4a5a6a, 0x6b3a3a, 0x3d4d3a, 0x8a8170, 0x2e3440, 0x6d6045, 0x5b4f66, 0x8f8f8a, 0x3f5468];
const PANTS = [0x2f3a4a, 0x3a3a3a, 0x4a4235, 0x2d3830, 0x55504a];
const HAIRS = [0x2a2018, 0x4a3420, 0x6b5a3a, 0x1a1a1a, 0x8a8070, 0x5a3a28];

export class Game {
  readonly w: World;
  readonly p: Player;
  readonly zs: Zombie[] = [];
  /** Game minutes since the start. */
  time = 0;
  rain = 0;
  private rainTarget = 0;
  private rainT = 120;
  readonly blood: Blood[] = [];
  readonly log: LogLine[] = [];
  fx: FxEvent[] = [];
  /** Container the loot panel is showing. */
  openContainer = -1;
  /** Bumped when doors change or floor piles appear, so the renderer can rebuild them. */
  doorsVersion = 0;
  objsVersion = 0;
  private noises: Noise[] = [];
  private flow: Float32Array | null = null;
  private flowT = 0;
  private flowTile = -1;
  private stepT = 0;
  private logId = 0;
  private woundId = 0;
  private r: Rng;
  private zGrid = new Map<number, Zombie[]>();

  constructor(seed: number) {
    this.r = makeRng(seed ^ 0x5eed);
    this.w = generateWorld(seed);
    const s = this.w.playerSpawn;
    this.p = {
      x: s.x, z: s.z, face: 0, speed: 0, hp: 100, hunger: 18, thirst: 15, fatigue: 10, stamina: 100, panic: 0, pain: 0,
      infection: 0, infected: false, infectionRate: 0, wounds: [], inv: [makeItem("water"), makeItem("bar")], equipped: null,
      light: false, moving: false, running: false, sneaking: false, aiming: false,
      swingCd: 0, swing: 0, shoveCd: 0, shove: 0, stagger: 0, recoil: 0,
      action: null, sleeping: false, alive: true, kills: 0, causeOfDeath: "", walkPhase: 0,
    };
    for (const sp of this.w.zombieSpawns) this.spawnZombie(sp.x, sp.z, sp.indoor);
    this.say("You wake up in an abandoned house. Find food, water and something to fight with.", "info");
  }

  // ---------- clock ----------
  get hour() { return (START_HOUR + this.time / 60) % 24; }
  get day() { return 1 + Math.floor((START_HOUR * 60 + this.time) / 1440); }
  /** 0 at deep night, 1 in full daylight. */
  get daylight() {
    const h = this.hour;
    if (h < 5 || h > 21) return 0;
    if (h < 7) return (h - 5) / 2;
    if (h > 19) return (21 - h) / 2;
    return 1;
  }
  get capacity() { return 12 + (this.p.inv.some((i) => i.def === "backpack") ? ITEMS.backpack.capacity! : 0); }
  get weight() { return this.p.inv.reduce((s, i) => s + defOf(i).weight, 0); }
  get weapon(): ItemDef { const it = this.equippedItem; return it ? defOf(it) : FISTS; }
  get equippedItem() { return this.p.inv.find((i) => i.uid === this.p.equipped) ?? null; }

  say(text: string, tone: LogLine["tone"] = "info") {
    this.log.push({ id: ++this.logId, text, tone });
    if (this.log.length > 6) this.log.shift();
  }
  noise(x: number, z: number, r: number) { this.noises.push({ x, z, r }); }

  private spawnZombie(x: number, z: number, indoor: boolean) {
    const r = this.r;
    const fast = r() < 0.05;
    this.zs.push({
      id: this.zs.length, x, z, face: r() * 6.28, hp: range(r, 70, 120), speed: fast ? range(r, 1.6, 1.9) : range(r, 0.65, 1.2),
      state: indoor ? "idle" : r() < 0.5 ? "wander" : "idle", tx: x, tz: z, timer: range(r, 1, 8), memory: 0, seen: false, senseT: r() * 0.3,
      attackCd: 0, lunge: 0, down: 0, hitFlash: 0, deadT: 0, walkPhase: r() * 6, bang: 0, vis: 0, groanCd: range(r, 3, 15),
      look: { skin: pick(r, SKINS), shirt: pick(r, SHIRTS), pants: pick(r, PANTS), hair: pick(r, HAIRS), tall: range(r, 0.92, 1.08), female: r() < 0.45 },
    });
  }

  // ---------- main loop ----------
  update(dtReal: number, inp: Input) {
    this.fx = [];
    dtReal = Math.min(dtReal, 0.1);
    if (!this.p.alive) { this.updateZombies(dtReal, false); this.noises = []; return; }
    const sleeping = this.p.sleeping;
    const gameMin = dtReal * (sleeping ? SLEEP_MIN_PER_SEC : MIN_PER_SEC);
    this.time += gameMin;
    this.updateWeather(gameMin);
    if (sleeping) this.updateSleep();
    else this.updatePlayer(dtReal, inp);
    this.updateStats(dtReal, gameMin / 60);
    // While asleep the world runs faster too, in small steps so nothing tunnels through walls.
    const steps = sleeping ? 4 : 1;
    for (let k = 0; k < steps && this.p.alive; k++) this.updateZombies(dtReal, true);
    this.noises = [];
    if (this.openContainer >= 0) {
      const c = this.w.containers[this.openContainer], o = this.w.objs[c.obj];
      if (Math.hypot(o.x - this.p.x, o.z - this.p.z) > 2.2) this.openContainer = -1;
    }
  }

  private updateWeather(gameMin: number) {
    this.rainT -= gameMin;
    if (this.rainT <= 0) { this.rainTarget = this.r() < 0.3 ? range(this.r, 0.3, 1) : 0; this.rainT = range(this.r, 60, 300); }
    this.rain += (this.rainTarget - this.rain) * Math.min(1, gameMin * 0.02);
  }

  private updatePlayer(dt: number, inp: Input) {
    const p = this.p;
    p.swingCd = Math.max(0, p.swingCd - dt);
    p.shoveCd = Math.max(0, p.shoveCd - dt);
    p.swing = Math.max(0, p.swing - dt * 2.6);
    p.shove = Math.max(0, p.shove - dt * 3.5);
    p.stagger = Math.max(0, p.stagger - dt);
    p.recoil = Math.max(0, p.recoil - dt * 4);

    let mx = inp.mx, mz = inp.mz;
    const ml = Math.hypot(mx, mz);
    if (ml > 1) { mx /= ml; mz /= ml; }
    p.moving = ml > 0.1;
    p.aiming = inp.aim;
    p.sneaking = inp.sneak && !inp.run;
    const tired = p.stamina < 10 || p.fatigue > 90;
    p.running = inp.run && p.moving && !tired && !p.aiming;

    if (p.action) {
      if (p.moving && p.action.kind !== "reload") { p.action = null; this.say("Interrupted.", "warn"); }
      else { p.action.t += dt; if (p.action.t >= p.action.dur) this.finishAction(); }
    }

    // Speed: base by gait, slowed by weight, pain, leg wounds and exhaustion.
    let sp = p.aiming ? SPEED.aim : p.running ? SPEED.run : p.sneaking ? SPEED.sneak : SPEED.walk;
    const over = this.weight - this.capacity;
    if (over > 0) sp *= Math.max(0.45, 1 - over / this.capacity);
    sp *= 1 - Math.min(0.35, p.pain / 250);
    if (p.wounds.some((w) => /thigh|shin/.test(w.part) && w.kind !== "scratch")) sp *= 0.85;
    if (p.fatigue > 80) sp *= 0.85;
    if (p.stagger > 0) sp *= 0.3;
    if (p.action?.kind === "reload") sp *= 0.6;
    const bx = p.x, bz = p.z;
    const q = collide(this.w, { x: p.x + mx * sp * dt, z: p.z + mz * sp * dt }, PLAYER_R);
    p.x = q.x; p.z = q.z;
    p.speed = Math.hypot(p.x - bx, p.z - bz) / Math.max(dt, 1e-4);
    p.walkPhase += p.speed * dt * 3.2;

    // Facing: toward the cursor when aiming or attacking, otherwise toward the walk direction.
    const aimAng = Math.atan2(inp.ax - p.x, inp.az - p.z);
    const target = p.aiming || inp.attack || p.swing > 0 ? aimAng : p.moving ? Math.atan2(mx, mz) : p.face;
    p.face = turn(p.face, target, dt * (p.aiming ? 18 : 10));

    // Footstep noise and sounds.
    if (p.moving && p.speed > 0.2) {
      this.stepT -= dt * p.speed;
      if (this.stepT <= 0) {
        this.stepT = 0.85;
        this.noise(p.x, p.z, p.running ? 11 : p.sneaking ? 1.2 : 4.5);
        this.fx.push({ t: "step", run: p.running, surface: this.w.ground[idx(Math.floor(p.x), Math.floor(p.z))] });
      }
    }

    if (inp.attack && !p.action && p.stagger <= 0) this.attack(aimAng);
  }

  private updateStats(dt: number, hours: number) {
    const p = this.p;
    // Stamina works in real seconds.
    if (!p.sleeping) {
      if (p.running) p.stamina -= dt * 8 * (this.weight > this.capacity ? 1.6 : 1);
      else p.stamina += dt * (p.moving ? 3.5 : 6) * (p.fatigue > 70 ? 0.5 : 1) * (p.hunger > 85 ? 0.5 : 1);
    } else p.stamina += dt * 10;
    p.stamina = clamp(p.stamina, 0, 100);

    p.hunger = clamp(p.hunger + hours * (p.sleeping ? 1.6 : 3.1) * (p.running ? 1.3 : 1), 0, 100);
    p.thirst = clamp(p.thirst + hours * (p.sleeping ? 2.2 : 4.4) * (p.running ? 1.4 : 1), 0, 100);
    p.fatigue = clamp(p.fatigue + hours * (p.sleeping ? -11 : 3.9), 0, 100);

    // Panic rises with nearby visible zombies and fades slowly.
    let threat = 0;
    for (const z of this.zs) if (z.state !== "dead" && z.vis > 0.5) { const d = Math.hypot(z.x - p.x, z.z - p.z); if (d < 9) threat += (9 - d) / 9; }
    p.panic = clamp(p.panic + (threat > 0 ? threat * 9 * dt : -3 * dt), 0, 100);

    // Wounds: bleeding drains health in real seconds; healing runs in game hours.
    let bleed = 0, pain = 0;
    for (const w of p.wounds) {
      if (w.bleeding && !w.bandaged) bleed += w.kind === "bite" ? 0.45 : w.kind === "laceration" ? 0.3 : 0.1;
      pain += (w.kind === "bite" ? 25 : w.kind === "laceration" ? 15 : 6) * (w.bandaged ? 0.6 : 1);
      if (w.kind !== "bite" || w.bandaged) w.heal -= hours * (w.bandaged ? 1 : 0.4) * (w.disinfected ? 2 : 1);
      if (w.bandaged && w.bleeding && w.heal < (w.kind === "laceration" ? 14 : 5)) w.bleeding = false;
    }
    const healed = p.wounds.filter((w) => w.heal <= 0 && w.kind !== "bite");
    if (healed.length) { p.wounds = p.wounds.filter((w) => !healed.includes(w)); this.say(`Your ${healed[0].part} has healed.`, "good"); }
    p.pain += (pain - p.pain) * Math.min(1, dt * 0.5);

    let dhp = -bleed * dt;
    if (p.hunger > 85) dhp -= hours * 6;
    if (p.thirst > 85) dhp -= hours * 9;
    if (p.hunger < 60 && p.thirst < 60 && bleed === 0 && !p.infected) dhp += hours * (p.sleeping ? 8 : 3);
    if (p.infected) {
      const before = p.infection;
      p.infection = clamp(p.infection + hours * p.infectionRate, 0, 1);
      if (p.infection > 0.45) dhp -= hours * 6 * p.infection;
      if (before <= 0.25 && p.infection > 0.25) this.say("You feel queasy. Something is wrong.", "bad");
      if (before <= 0.6 && p.infection > 0.6) this.say("Fever. Your skin is grey and clammy.", "bad");
    }
    p.hp = clamp(p.hp + dhp, 0, 100);
    if (p.hp <= 0 || p.infection >= 1) this.die(p.infection >= 1 ? "The infection took you." : bleed > 0 ? "You bled out." : p.thirst > 85 ? "You died of dehydration." : p.hunger > 85 ? "You starved." : "You died.");
  }

  private updateSleep() {
    const p = this.p;
    if (p.fatigue <= 0) { this.wake("You wake up rested."); return; }
    if (p.hp < 30) { this.wake("Pain wakes you."); return; }
    for (const z of this.zs) {
      if (z.state === "dead") continue;
      const d = Math.hypot(z.x - p.x, z.z - p.z);
      if (d < 5 || (z.bang > 0 && d < 12)) { this.wake("Something woke you up!"); p.panic = 60; return; }
    }
  }
  private wake(msg: string) { this.p.sleeping = false; this.say(msg, msg.includes("!") ? "bad" : "info"); }

  private die(cause: string) {
    if (!this.p.alive) return;
    this.p.alive = false;
    this.p.causeOfDeath = cause;
    this.p.sleeping = false;
    this.p.action = null;
    this.openContainer = -1;
    this.say(cause, "bad");
  }

  // ---------- combat ----------
  private attack(ang: number) {
    const p = this.p, wd = this.weapon;
    if (p.swingCd > 0) return;
    if (wd.kind === "gun") { this.fire(ang); return; }
    const exhausted = p.stamina < 15;
    p.swingCd = (wd.speed ?? 0.6) * (exhausted ? 1.6 : 1) * (p.fatigue > 70 ? 1.2 : 1);
    p.swing = 1;
    p.stamina = Math.max(0, p.stamina - (wd.stamina ?? 5));
    this.fx.push({ t: "swing", heavy: wd.weight > 1 });
    // Ground attacks on downed zombies always land and hurt more.
    const reach = (wd.range ?? 1) + ZOMBIE_R;
    const cands = this.zs
      .filter((z) => z.state !== "dead")
      .map((z) => ({ z, d: Math.hypot(z.x - p.x, z.z - p.z), a: Math.abs(angDiff(Math.atan2(z.x - p.x, z.z - p.z), ang)) }))
      .filter((c) => c.d < reach && (c.a < 0.95 || c.d < 0.5) && lineOfSight(this.w, p.x, p.z, c.z.x, c.z.z))
      .sort((a, b) => a.d - b.d)
      .slice(0, wd.targets ?? 1);
    this.noise(p.x, p.z, cands.length ? wd.noise ?? 4 : 2);
    if (!cands.length) { this.fx.push({ t: "miss" }); return; }
    let landed = false;
    for (const { z } of cands) {
      const downed = z.state === "down";
      const chance = downed ? 1 : 0.92 - p.panic * 0.003 - (p.fatigue > 70 ? 0.1 : 0) - (exhausted ? 0.15 : 0);
      if (this.r() > chance) continue;
      landed = true;
      let dmg = (wd.damage ?? 7) * range(this.r, 0.75, 1.25) * (exhausted ? 0.6 : 1) * (downed ? 1.8 : 1);
      if (this.r() < (wd.crit ?? 0) * (downed ? 2 : 1)) dmg = 999;
      this.hurtZombie(z, dmg, Math.atan2(z.x - p.x, z.z - p.z), wd.knock ?? 0);
    }
    if (!landed) { this.fx.push({ t: "miss" }); return; }
    const it = this.equippedItem;
    if (it && wd.wear) {
      it.cond -= wd.wear * range(this.r, 0.5, 1.5);
      if (it.cond <= 0) { this.removeItem(it); this.say(`Your ${wd.name.toLowerCase()} broke!`, "bad"); this.fx.push({ t: "break", x: p.x, z: p.z }); }
    }
  }

  private fire(ang: number) {
    const p = this.p, it = this.equippedItem!, wd = defOf(it);
    if (p.action?.kind === "reload") return;
    p.swingCd = wd.speed ?? 0.35;
    if (it.cond <= 0) { this.fx.push({ t: "empty" }); this.say("Click. The gun is empty. Press R to reload.", "warn"); p.swingCd = 0.4; return; }
    it.cond--;
    p.recoil = 1;
    this.noise(p.x, p.z, wd.noise ?? 40);
    // Aim cone grows with panic and movement; holding right-click steadies it.
    const spread = (p.aiming ? 0.03 : 0.12) + p.panic * 0.0018 + (p.moving ? 0.05 : 0);
    const a = ang + (this.r() - 0.5) * 2 * spread;
    const dx = Math.sin(a), dz = Math.cos(a);
    let best: Zombie | null = null, bestT = wd.range ?? 18;
    for (const z of this.zs) {
      if (z.state === "dead") continue;
      const rx = z.x - p.x, rz = z.z - p.z, t = rx * dx + rz * dz;
      if (t <= 0 || t > bestT) continue;
      const perp = Math.abs(rx * dz - rz * dx);
      if (perp < (z.state === "down" ? 0.25 : 0.33)) { best = z; bestT = t; }
    }
    // The bullet stops at the first wall.
    let end = bestT;
    for (let t = 0.3; t < end; t += 0.25) if (!lineOfSight(this.w, p.x, p.z, p.x + dx * t, p.z + dz * t)) { end = t; best = null; break; }
    this.fx.push({ t: "shot", x: p.x, z: p.z, tx: p.x + dx * end, tz: p.z + dz * end });
    if (best) {
      const crit = this.r() < (wd.crit ?? 0.3) * (1 - bestT / 30);
      this.hurtZombie(best, crit ? 999 : (wd.damage ?? 60) * range(this.r, 0.7, 1.2), a, 0.3);
    }
  }

  shove() {
    const p = this.p;
    if (!p.alive || p.sleeping || p.shoveCd > 0 || p.action || p.stagger > 0) return;
    p.shoveCd = 0.65; p.shove = 1;
    p.stamina = Math.max(0, p.stamina - 6);
    this.fx.push({ t: "shove" });
    for (const z of this.zs) {
      if (z.state === "dead" || z.state === "down") continue;
      const dx = z.x - p.x, dz = z.z - p.z, d = Math.hypot(dx, dz);
      if (d > 1.15 || Math.abs(angDiff(Math.atan2(dx, dz), p.face)) > 1.1) continue;
      z.lunge = 0; z.attackCd = Math.max(z.attackCd, 0.9);
      // Shoving one from behind is much more likely to drop it.
      const behind = Math.abs(angDiff(z.face, Math.atan2(dx, dz))) < 1.2;
      const push = 0.9 / Math.max(d, 0.3);
      const q = collide(this.w, { x: z.x + dx * push, z: z.z + dz * push }, ZOMBIE_R);
      z.x = q.x; z.z = q.z;
      if (this.r() < (behind ? 0.65 : 0.35) * (p.stamina < 15 ? 0.5 : 1)) { z.state = "down"; z.down = range(this.r, 2, 4); }
    }
    this.noise(p.x, p.z, 3);
  }

  private hurtZombie(z: Zombie, dmg: number, ang: number, knock: number) {
    z.hp -= dmg;
    z.hitFlash = 1;
    z.lunge = 0;
    z.attackCd = Math.max(z.attackCd, 0.6);
    this.addBlood(z.x + Math.sin(ang) * 0.4, z.z + Math.cos(ang) * 0.4, dmg > 100 ? 1 : 0.6);
    const q = collide(this.w, { x: z.x + Math.sin(ang) * 0.35, z: z.z + Math.cos(ang) * 0.35 }, ZOMBIE_R);
    z.x = q.x; z.z = q.z;
    if (z.hp <= 0) {
      z.state = "dead"; z.deadT = 0; z.face = ang + Math.PI;
      this.p.kills++;
      this.addBlood(z.x, z.z, 1.3);
      this.fx.push({ t: "hit", x: z.x, z: z.z, kill: true });
      return;
    }
    // A hit makes it notice you.
    if (z.state !== "down") { z.state = "chase"; z.memory = 10; z.tx = this.p.x; z.tz = this.p.z; }
    this.fx.push({ t: "hit", x: z.x, z: z.z, kill: false });
    if (z.state !== "down" && this.r() < knock) { z.state = "down"; z.down = range(this.r, 1.8, 3.6); }
  }

  private addBlood(x: number, z: number, s: number) {
    this.blood.push({ x, z, s: s * range(this.r, 0.5, 1.1), rot: this.r() * 6.28 });
    if (this.blood.length > 400) this.blood.shift();
  }

  private zombieHitsPlayer(z: Zombie) {
    const p = this.p;
    const toZ = Math.atan2(z.x - p.x, z.z - p.z);
    const behind = Math.abs(angDiff(toZ, p.face)) > 1.9;
    const crowd = this.zs.filter((o) => o !== z && o.state === "chase" && Math.hypot(o.x - p.x, o.z - p.z) < 1.2).length;
    let chance = 0.45 + (behind ? 0.25 : 0) + crowd * 0.12 - (p.shove > 0 ? 0.25 : 0);
    if (p.running) chance -= 0.15;
    if (this.r() > chance) return;
    const roll = this.r();
    const kind: WoundKind = roll < (behind ? 0.3 : 0.14) ? "bite" : roll < 0.5 ? "laceration" : "scratch";
    const part = pick(this.r, PARTS);
    p.wounds.push({ id: ++this.woundId, part, kind, bleeding: kind !== "scratch" || this.r() < 0.5, bandaged: false, disinfected: false, heal: kind === "bite" ? 999 : kind === "laceration" ? 22 : 8 });
    p.hp = Math.max(0, p.hp - (kind === "bite" ? 16 : kind === "laceration" ? 9 : 4));
    p.stagger = 0.35; p.panic = Math.min(100, p.panic + 25);
    if (p.action) { p.action = null; }
    p.sleeping = false;
    this.addBlood(p.x, p.z, 0.5);
    this.fx.push({ t: "hurt", kind });
    const label = kind === "bite" ? "bitten" : kind === "laceration" ? "lacerated" : "scratched";
    this.say(`You got ${label} on the ${part}!`, kind === "bite" ? "bad" : "warn");
    // Infection: certain from a bite, possible from a deep cut or a scratch.
    const infectChance = kind === "bite" ? 1 : kind === "laceration" ? 0.25 : 0.07;
    if (!p.infected && this.r() < infectChance) { p.infected = true; p.infectionRate = 1 / range(this.r, 36, 60); }
    if (p.hp <= 0) this.die(kind === "bite" ? "Torn apart by the dead." : "Overwhelmed by the dead.");
  }

  // ---------- zombies ----------
  private updateZombies(dt: number, alive: boolean) {
    const p = this.p, w = this.w;
    // Flow field toward the player, refreshed when they move to a new tile.
    this.flowT -= dt;
    const pt = idx(Math.floor(p.x), Math.floor(p.z));
    if (alive && (this.flowT <= 0 || pt !== this.flowTile)) { this.flow = flowField(w, p.x, p.z); this.flowT = 0.6; this.flowTile = pt; }

    const night = this.daylight < 0.4;
    const sightBase = night ? (p.light ? 13 : 6) : 15;
    this.zGrid.clear();
    for (const z of this.zs) if (z.state !== "dead") { const k = idx(Math.floor(z.x), Math.floor(z.z)); let b = this.zGrid.get(k); if (!b) this.zGrid.set(k, (b = [])); b.push(z); }

    for (const z of this.zs) {
      z.hitFlash = Math.max(0, z.hitFlash - dt * 4);
      const dx = p.x - z.x, dz = p.z - z.z, d = Math.hypot(dx, dz);
      // Visibility to the player: line of sight, inside a wide cone in front, or right next to them.
      const toZ = Math.atan2(-dx, -dz);
      const viewRange = this.daylight > 0.4 ? 34 : p.light && Math.abs(angDiff(toZ, p.face)) < 0.5 ? 20 : 7 + this.daylight * 10;
      const inCone = Math.abs(angDiff(toZ, p.face)) < 1.95 || d < 2.2;
      const visible = alive && !p.sleeping && d < viewRange && inCone && lineOfSight(w, p.x, p.z, z.x, z.z);
      z.vis += ((visible ? 1 : 0) - z.vis) * Math.min(1, dt * 6);
      if (z.state === "dead") { z.deadT += dt; continue; }
      if (z.state === "down") {
        z.down -= dt;
        if (z.down <= 0) { z.state = z.memory > 0 ? "chase" : "idle"; z.timer = 1; }
        continue;
      }
      z.attackCd = Math.max(0, z.attackCd - dt);
      z.bang = Math.max(0, z.bang - dt);
      z.groanCd -= dt;

      // Senses, checked a few times per second.
      z.senseT -= dt;
      if (z.senseT <= 0) {
        z.senseT = 0.25;
        if (alive) {
          const fov = Math.abs(angDiff(Math.atan2(dx, dz), z.face)) < 1.4;
          const sight = sightBase * (p.sneaking ? 0.55 : 1) * (this.rain > 0.5 ? 0.8 : 1) * (p.sleeping ? 0.3 : 1);
          z.seen = d < 1.6 || (d < sight && (fov || d < 3) && lineOfSight(w, z.x, z.z, p.x, p.z));
        } else z.seen = false;
        if (z.seen) {
          if (z.state !== "chase" && z.groanCd < 2) { this.fx.push({ t: "groan", x: z.x, z: z.z }); z.groanCd = range(this.r, 4, 10); }
          z.state = "chase"; z.memory = 9; z.tx = p.x; z.tz = p.z;
        }
      }
      if (!z.seen && z.state !== "chase") {
        for (const n of this.noises) {
          const nd = Math.hypot(n.x - z.x, n.z - z.z);
          if (nd > n.r) continue;
          // Walls muffle sound.
          const r = lineOfSight(w, n.x, n.z, z.x, z.z) ? n.r : n.r * 0.55;
          if (nd < r) { z.state = "investigate"; z.tx = n.x + range(this.r, -1.5, 1.5); z.tz = n.z + range(this.r, -1.5, 1.5); z.timer = 12; }
        }
      }
      if (z.groanCd <= 0) { this.fx.push({ t: "groan", x: z.x, z: z.z }); z.groanCd = range(this.r, 6, 18); }

      // Decide where to walk.
      let gx = 0, gz = 0, sp = z.speed;
      if (z.state === "chase") {
        if (!z.seen) z.memory -= dt;
        if (z.memory <= 0) { z.state = "investigate"; z.timer = 6; }
        if (z.seen) { gx = dx; gz = dz; }
        else {
          const step = this.flowStep(z);
          if (step) { gx = step.x; gz = step.z; } else { gx = z.tx - z.x; gz = z.tz - z.z; }
        }
        if (d < 0.95 && alive) {
          gx = gz = 0;
          if (z.lunge <= 0 && z.attackCd <= 0) z.lunge = 0.55;
        }
      } else if (z.state === "investigate") {
        gx = z.tx - z.x; gz = z.tz - z.z;
        z.timer -= dt;
        if (Math.hypot(gx, gz) < 0.8 || z.timer <= 0) { z.state = "idle"; z.timer = range(this.r, 3, 10); }
        sp *= 0.85;
      } else if (z.state === "wander") {
        gx = z.tx - z.x; gz = z.tz - z.z; sp *= 0.45;
        z.timer -= dt;
        if (Math.hypot(gx, gz) < 0.5 || z.timer <= 0) { z.state = "idle"; z.timer = range(this.r, 4, 14); }
      } else {
        z.timer -= dt;
        if (z.timer <= 0) {
          const indoor = w.indoor[idx(Math.floor(z.x), Math.floor(z.z))] >= 0;
          z.state = "wander"; z.timer = 10;
          const r = indoor ? 2.5 : 7;
          z.tx = clamp(z.x + range(this.r, -r, r), 1, W - 1); z.tz = clamp(z.z + range(this.r, -r, r), 1, H - 1);
        }
      }

      if (z.lunge > 0) {
        z.lunge -= dt;
        z.face = turn(z.face, Math.atan2(dx, dz), dt * 6);
        if (z.lunge <= 0) {
          z.attackCd = range(this.r, 1.1, 1.6);
          if (alive && d < 1.1 && lineOfSight(w, z.x, z.z, p.x, p.z)) this.zombieHitsPlayer(z);
        }
        continue;
      }

      const gl = Math.hypot(gx, gz);
      let moved = 0;
      if (gl > 0.05) {
        gx /= gl; gz /= gl;
        z.face = turn(z.face, Math.atan2(gx, gz), dt * 3.5);
        // Shamble: they lurch forward the way they face, not straight where they want to go.
        const fx = Math.sin(z.face), fz = Math.cos(z.face);
        const lurch = 0.65 + 0.35 * Math.sin(z.walkPhase);
        const ox = z.x, oz = z.z;
        const q = collide(w, { x: z.x + fx * sp * lurch * dt, z: z.z + fz * sp * lurch * dt }, ZOMBIE_R);
        z.x = q.x; z.z = q.z;
        moved = Math.hypot(z.x - ox, z.z - oz);
        // Stuck at a closed door while chasing: bash it.
        if (z.state === "chase" && moved < sp * dt * 0.25) this.tryBash(z, gx, gz, dt);
      }
      z.walkPhase += moved * 3.4;

      // Personal space with other zombies and the player.
      const cx = Math.floor(z.x), cz = Math.floor(z.z);
      for (let tz = cz - 1; tz <= cz + 1; tz++) for (let tx = cx - 1; tx <= cx + 1; tx++) {
        const b = this.zGrid.get(idx(tx, tz));
        if (!b) continue;
        for (const o of b) {
          if (o === z || o.state === "down") continue;
          const ex = z.x - o.x, ez = z.z - o.z, ed = Math.hypot(ex, ez);
          if (ed > 0 && ed < ZOMBIE_R * 2) { const push = (ZOMBIE_R * 2 - ed) * 0.5; z.x += (ex / ed) * push; z.z += (ez / ed) * push; }
        }
      }
      if (alive && d < ZOMBIE_R + PLAYER_R && d > 0) {
        const push = ZOMBIE_R + PLAYER_R - d;
        z.x -= (dx / d) * push * 0.7; z.z -= (dz / d) * push * 0.7;
        const q = collide(w, { x: p.x + (dx / d) * push * 0.3, z: p.z + (dz / d) * push * 0.3 }, PLAYER_R);
        p.x = q.x; p.z = q.z;
      }
      const q = collide(w, { x: z.x, z: z.z }, ZOMBIE_R); z.x = q.x; z.z = q.z;
    }
  }

  /** Direction to the neighbouring tile that's closest to the player on the flow field. */
  private flowStep(z: Zombie): { x: number; z: number } | null {
    const f = this.flow;
    if (!f) return null;
    const x = Math.floor(z.x), zz = Math.floor(z.z);
    const here = f[idx(x, zz)];
    if (!isFinite(here)) return null;
    let best = here, bx = 0, bz = 0;
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const nx = x + dx, nz = zz + dz;
      if (!inside(nx, nz)) continue;
      const e = edgeBetween(this.w, x, zz, dx, dz);
      if (e.v === E.WALL || e.v === E.WINDOW) continue;
      const v = f[idx(nx, nz)];
      if (v < best) { best = v; bx = dx; bz = dz; }
    }
    if (!bx && !bz) return null;
    // Aim for the middle of the next tile so they line up with doorways.
    return { x: x + bx + 0.5 - z.x, z: zz + bz + 0.5 - z.z };
  }

  private tryBash(z: Zombie, gx: number, gz: number, dt: number) {
    const x = Math.floor(z.x), zz = Math.floor(z.z);
    const dx = Math.abs(gx) > Math.abs(gz) ? Math.sign(gx) : 0, dz = dx ? 0 : Math.sign(gz);
    if (!dx && !dz) return;
    if (!inside(x + dx, zz + dz)) return;
    const e = edgeBetween(this.w, x, zz, dx, dz);
    if (e.v !== E.DOOR) return;
    const door = this.w.doors.get(e.key);
    if (!door || door.open) return;
    door.hp -= dt * range(this.r, 3, 7);
    if (z.bang <= 0) {
      z.bang = 0.9;
      this.fx.push({ t: "bang", x: z.x, z: z.z });
      this.noise(z.x, z.z, 9);
    }
    if (door.hp <= 0) {
      door.open = true; door.hp = 0; this.doorsVersion++;
      this.flowT = 0;
      this.fx.push({ t: "break", x: z.x, z: z.z });
      this.noise(z.x, z.z, 16);
      if (Math.hypot(z.x - this.p.x, z.z - this.p.z) < 25) this.say("You hear a door splinter!", "bad");
    }
  }

  // ---------- interaction ----------
  /** What pressing E would do right now, for the on-screen prompt. */
  interactTarget(): { kind: "door"; door: Door } | { kind: "container"; c: Container } | { kind: "sink" } | { kind: "bed" } | null {
    const p = this.p, w = this.w;
    if (!p.alive || p.sleeping) return null;
    let bestD = Infinity;
    let best: ReturnType<Game["interactTarget"]> = null;
    const fx = Math.sin(p.face), fz = Math.cos(p.face);
    // Prefer things in front of you.
    const score = (x: number, z: number) => { const dx = x - p.x, dz = z - p.z, d = Math.hypot(dx, dz); return d - ((dx * fx + dz * fz) / Math.max(d, 0.01)) * 0.35; };
    const here = w.indoor[idx(Math.floor(p.x), Math.floor(p.z))];
    const cx = Math.floor(p.x), cz = Math.floor(p.z);
    for (let tz = cz - 2; tz <= cz + 2; tz++) for (let tx = cx - 2; tx <= cx + 2; tx++) {
      if (!inside(tx, tz)) continue;
      for (const north of [true, false]) {
        const door = w.doors.get(doorKey(tx, tz, north));
        if (!door) continue;
        const mx = north ? tx + 0.5 : tx, mz = north ? tz : tz + 0.5;
        if (Math.hypot(mx - p.x, mz - p.z) > 1.5) continue;
        const s = score(mx, mz);
        if (s < bestD) { bestD = s; best = { kind: "door", door }; }
      }
      for (const oid of w.objGrid[idx(tx, tz)]) {
        const o = w.objs[oid];
        if (o.container < 0 && o.kind !== "sink" && o.kind !== "bed") continue;
        const ex = Math.max(Math.abs(o.x - p.x) - o.w / 2, 0), ez = Math.max(Math.abs(o.z - p.z) - o.d / 2, 0);
        if (Math.hypot(ex, ez) > 0.9) continue;
        // Don't reach through walls: same building, or a clear line to it.
        if (o.building !== here && !lineOfSight(w, p.x, p.z, o.x, o.z)) continue;
        const s = score(o.x, o.z) + 0.05;
        if (s >= bestD) continue;
        bestD = s;
        if (o.container >= 0) best = { kind: "container", c: w.containers[o.container] };
        else if (o.kind === "sink") best = { kind: "sink" };
        else best = { kind: "bed" };
      }
    }
    return best;
  }

  interact() {
    const p = this.p;
    if (!p.alive || p.sleeping || p.action) return;
    const t = this.interactTarget();
    if (!t) return;
    if (t.kind === "door") {
      const d = t.door;
      if (d.hp <= 0) { this.say("The door is smashed off its hinges.", "warn"); return; }
      if (d.open) {
        // Can't close a door on someone standing in the doorway.
        const mx = d.north ? d.tx + 0.5 : d.tx, mz = d.north ? d.tz : d.tz + 0.5;
        if (this.zs.some((z) => z.state !== "dead" && Math.hypot(z.x - mx, z.z - mz) < 0.55) || Math.hypot(p.x - mx, p.z - mz) < 0.3) { this.say("Something is in the way.", "warn"); return; }
      }
      d.open = !d.open;
      this.doorsVersion++;
      this.flowT = 0;
      this.noise(p.x, p.z, 4);
      this.fx.push({ t: "door", open: d.open, x: d.tx, z: d.tz });
    } else if (t.kind === "container") {
      if (t.c.searched) { this.openContainer = t.c.id; return; }
      p.action = { kind: "search", t: 0, dur: 1.4, target: t.c.id };
      this.noise(p.x, p.z, 2.5);
    } else if (t.kind === "sink") {
      if (this.day > this.w.waterUntilDay) { this.say("The tap sputters. The water has been shut off.", "warn"); return; }
      if (p.thirst < 3) { this.say("You're not thirsty.", "info"); return; }
      p.action = { kind: "sink", t: 0, dur: 2, target: 0 };
    } else {
      if (p.fatigue < 25) { this.say("You're not tired enough to sleep.", "info"); return; }
      if (this.zs.some((z) => z.state !== "dead" && z.vis > 0.5 && Math.hypot(z.x - p.x, z.z - p.z) < 14)) { this.say("You can't sleep with zombies nearby.", "warn"); return; }
      p.sleeping = true;
      this.openContainer = -1;
      this.say("You lie down and close your eyes…", "info");
    }
  }

  private finishAction() {
    const p = this.p, a = p.action!;
    p.action = null;
    if (a.kind === "search") {
      const c = this.w.containers[a.target];
      if (!c.searched) { rollLoot(c, makeRng(this.w.seed * 7919 + c.id * 104729)); c.searched = true; }
      this.openContainer = c.id;
      if (!c.items.length) this.say("Nothing useful here.", "info");
      return;
    }
    if (a.kind === "sink") { p.thirst = Math.max(0, p.thirst - 35); this.fx.push({ t: "eat" }); this.say("You drink from the tap.", "good"); return; }
    if (a.kind === "reload") { this.finishReload(); return; }
    const it = p.inv.find((i) => i.uid === a.target);
    if (!it) return;
    const d = defOf(it);
    if (a.kind === "eat" || a.kind === "drink") {
      p.hunger = clamp(p.hunger + (d.hunger ?? 0), 0, 100);
      p.thirst = clamp(p.thirst + (d.thirst ?? 0), 0, 100);
      this.removeItem(it);
      this.fx.push({ t: "eat" });
      this.say(`You ${a.kind === "eat" ? "eat" : "drink"} the ${d.name.toLowerCase()}.`, "good");
    } else if (a.kind === "bandage") {
      const wd = this.worstWound();
      if (!wd) return;
      wd.bandaged = true;
      // Ripped sheets only slow a deep wound's bleeding; a proper bandage stops it.
      if (it.def === "bandage" || wd.kind === "scratch") wd.bleeding = false;
      this.removeItem(it);
      this.say(`You bandage your ${wd.part}.`, "good");
    } else if (a.kind === "disinfect") {
      for (const wd of p.wounds) wd.disinfected = true;
      this.removeItem(it);
      this.say("You clean your wounds. It stings.", "good");
    } else if (a.kind === "pills") {
      p.pain = Math.max(0, p.pain - 40);
      p.panic = Math.max(0, p.panic - 20);
      this.removeItem(it);
      this.say("You swallow a couple of painkillers.", "good");
    }
  }

  private worstWound() {
    const order: Record<WoundKind, number> = { bite: 0, laceration: 1, scratch: 2 };
    return this.p.wounds.filter((w) => !w.bandaged).sort((a, b) => (b.bleeding ? 1 : 0) - (a.bleeding ? 1 : 0) || order[a.kind] - order[b.kind])[0];
  }

  private removeItem(it: Item) {
    this.p.inv = this.p.inv.filter((i) => i !== it);
    if (this.p.equipped === it.uid) this.p.equipped = null;
    if (it.def === "flashlight" && !this.p.inv.some((i) => i.def === "flashlight")) this.p.light = false;
  }

  /** Use an item from the inventory: eat, drink, treat wounds, equip. */
  use(uid: number) {
    const p = this.p;
    if (!p.alive || p.sleeping || p.action) return;
    const it = p.inv.find((i) => i.uid === uid);
    if (!it) return;
    const d = defOf(it);
    if (d.kind === "food") {
      if (d.canned && !p.inv.some((i) => i.def === "opener" || i.def === "knife")) { this.say("You need a can opener or a knife to open this.", "warn"); return; }
      if (p.hunger < 5) { this.say("You're too full to eat.", "info"); return; }
      p.action = { kind: "eat", t: 0, dur: 2.2, target: uid };
    } else if (d.kind === "drink") {
      p.action = { kind: "drink", t: 0, dur: 1.6, target: uid };
    } else if (d.kind === "medical") {
      if (it.def === "painkillers") { p.action = { kind: "pills", t: 0, dur: 1.2, target: uid }; return; }
      if (it.def === "disinfectant") {
        if (!p.wounds.length) { this.say("You have no wounds to clean.", "info"); return; }
        p.action = { kind: "disinfect", t: 0, dur: 2, target: uid };
        return;
      }
      if (!this.worstWound()) { this.say("You have no wounds that need a bandage.", "info"); return; }
      p.action = { kind: "bandage", t: 0, dur: it.def === "bandage" ? 2.4 : 3.2, target: uid };
    } else if (d.kind === "weapon" || d.kind === "gun") {
      p.equipped = p.equipped === uid ? null : uid;
      this.say(p.equipped ? `You ready the ${d.name.toLowerCase()}.` : "You put it away.", "info");
    } else if (it.def === "flashlight") {
      this.toggleLight();
    } else if (it.def === "ammo") {
      this.reload();
    }
  }

  toggleLight() {
    if (!this.p.inv.some((i) => i.def === "flashlight")) { this.say("You don't have a flashlight.", "warn"); this.p.light = false; return; }
    this.p.light = !this.p.light;
  }

  reload() {
    const p = this.p, it = this.equippedItem;
    if (!it || defOf(it).kind !== "gun" || p.action) return;
    if (it.cond >= (defOf(it).mag ?? 15)) return;
    if (!p.inv.some((i) => i.def === "ammo")) { this.say("You have no ammo.", "warn"); return; }
    p.action = { kind: "reload", t: 0, dur: 1.8, target: it.uid };
    this.fx.push({ t: "reload" });
  }
  private finishReload() {
    const it = this.equippedItem;
    if (!it) return;
    const mag = defOf(it).mag ?? 15;
    for (const box of this.p.inv.filter((i) => i.def === "ammo")) {
      // A box's cond is the rounds left in it, out of 10 (100 means a fresh box).
      const left = box.cond >= 100 ? 10 : box.cond;
      const take = Math.min(left, mag - it.cond);
      it.cond += take;
      box.cond = left - take;
      if (box.cond <= 0) this.removeItem(box);
      if (it.cond >= mag) break;
    }
  }

  take(cid: number, uid: number) {
    const c = this.w.containers[cid];
    if (!c || this.openContainer !== cid || this.p.action) return;
    const it = c.items.find((i) => i.uid === uid);
    if (!it) return;
    c.items = c.items.filter((i) => i !== it);
    this.p.inv.push(it);
    if (this.weight > this.capacity) this.say("You're carrying too much. You'll move slower.", "warn");
  }
  takeAll(cid: number) { for (const it of [...(this.w.containers[cid]?.items ?? [])]) this.take(cid, it.uid); }

  /** Put an item into the open container, or on the floor. */
  drop(uid: number) {
    const p = this.p;
    const it = p.inv.find((i) => i.uid === uid);
    if (!it || p.action || !p.alive) return;
    let c = this.openContainer >= 0 ? this.w.containers[this.openContainer] : null;
    if (!c) {
      const o = addObj(this.w, "pile", p.x, p.z, 0.45, 0.45, this.r() * 6.28, false, 0, this.w.indoor[idx(Math.floor(p.x), Math.floor(p.z))], "pile");
      c = this.w.containers[o.container];
      c.searched = true;
      this.objsVersion++;
      this.openContainer = c.id;
    }
    this.removeItem(it);
    c.items.push(it);
  }

  /** Moodles: short status words shown on the HUD. */
  status() {
    const p = this.p;
    const s: { label: string; tone: "bad" | "warn" | "good" }[] = [];
    const lv = (v: number, a: number, b: number, c: number) => (v >= c ? 3 : v >= b ? 2 : v >= a ? 1 : 0);
    const add = (names: string[], l: number, tone: "bad" | "warn" = "warn") => { if (l) s.push({ label: names[l - 1], tone: l >= 3 ? "bad" : tone }); };
    add(["Peckish", "Hungry", "Starving"], lv(p.hunger, 45, 65, 85));
    add(["Thirsty", "Very thirsty", "Parched"], lv(p.thirst, 45, 65, 85));
    add(["Tired", "Very tired", "Exhausted"], lv(p.fatigue, 55, 75, 90));
    add(["Winded", "Out of breath", "Spent"], lv(100 - p.stamina, 50, 75, 90));
    add(["Anxious", "Panicked", "Terrified"], lv(p.panic, 20, 50, 80));
    add(["Sore", "In pain", "Agony"], lv(p.pain, 10, 25, 50));
    const bleeding = p.wounds.filter((w) => w.bleeding && !w.bandaged).length;
    if (bleeding) s.push({ label: bleeding > 1 ? "Bleeding heavily" : "Bleeding", tone: "bad" });
    if (p.infection > 0.25) s.push({ label: p.infection > 0.6 ? "Feverish" : "Queasy", tone: "bad" });
    const over = this.weight - this.capacity;
    if (over > 0) add(["Encumbered", "Heavy load", "Overloaded"], over > 8 ? 3 : over > 4 ? 2 : 1);
    if (this.rain > 0.4) s.push({ label: "Raining", tone: "warn" });
    return s;
  }
}

export const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
export const angDiff = (a: number, b: number) => { let d = (a - b) % (Math.PI * 2); if (d > Math.PI) d -= Math.PI * 2; if (d < -Math.PI) d += Math.PI * 2; return d; };
export const turn = (from: number, to: number, k: number) => from - angDiff(from, to) * Math.min(1, k);
