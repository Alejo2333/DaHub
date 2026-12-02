import { useEffect, useRef, type MutableRefObject } from "react";
import { CONFIG } from "../config";
import { launchVelocity, muzzlePosition, shotOf } from "../core/aim";
import { simulateTrajectory } from "../core/ballistics";
import { windAccel } from "../core/wind";
import { Camera } from "../core/camera";
import { CLASSES } from "../core/classes";
import { MAPS, type MapId } from "../core/maps";
import { Match, type MatchEvent, type MatchOptions, type MatchPlayer, type MatchSnapshot, type PlayerInput, type Turret, type Zone } from "../core/match";
import { MODES, type ModeDef, type ModeId } from "../core/modes";
import { Fx } from "../core/fx";
import { Background, type Ghost, emoteRect, fireButtonRect, type Floater, type ImpactMark, minimapRect, render, Scenery, TerrainLayer, utilRect, weaponSlotRect, WEAPON_SLOTS } from "../core/renderer";
import type { Prop } from "../core/props";
import { terrainFromCustom, type CustomMap } from "../core/custommap";
import { applyColors } from "./mapStore";
import * as voice from "./voice";
import { label as soundLabel, playSound } from "./soundboard";
import type { FeedItem } from "../core/hud";
import { aimOrigin } from "../core/aim";
import { nextWeapon, WEAPON_ORDER, WEAPONS, type WeaponId } from "../core/weapons";
import { MatchView } from "../core/view";
import type { Character } from "../core/character";
import type { Projectile } from "../core/projectile";
import type { Terrain } from "../core/terrain";
import * as sfx from "./sfx";
import type { ArtilleryAction } from "..";

/** What the renderer/controls need from either a local Match or a MatchView (same field names on purpose). */
interface World {
  terrain: Terrain; chars: Character[]; projectiles: Projectile[]; zones: readonly Zone[]; turrets: readonly Turret[];
  wind: number; phase: Match["phase"]; turn: number; timeLeft: number; winnerId: string | null; winnerTeam: number;
  currentId: string | null; current: Character | null;
  props: readonly Prop[]; sudden: boolean;
}

/** One control surface for keyboard, mouse and the touch overlay. */
export interface Controls {
  held(k: keyof PlayerInput, on: boolean): void;
  jump(): void;
  fireDown(): void;
  fireUp(): void;
  ult(): void;
  util(u: "jet" | "grapple"): void;
  cycleWeapon(): void;
  pass(): void;
  toggleEmotes(): void;
  emote(i: number): void;
  toggleHelp(): void;
  /** Soundboard (only works while all your soldiers are dead). */
  sound(name: string): void;
}
interface Common { custom?: CustomMap | null; controlsRef?: MutableRefObject<Controls | null> }

export type BattlefieldProps =
  /** Hot-seat sandbox: one machine; every "local" character is controlled here, bots (owner null) play themselves. R = new match. */
  | ({ mode: "local"; seed: number; players: MatchPlayer[]; options: MatchOptions } & Common)
  /** Networked: mirror the host's snapshots, send intents. */
  | ({ mode: "net"; seed: number; map: MapId; gameMode: ModeId; snapshot: MatchSnapshot | null; selfId: string | null; send: (a: ArtilleryAction) => void } & Common);

const hex = (c: readonly number[]) => `rgb(${c[0]},${c[1]},${c[2]})`;

export default function Battlefield(props: BattlefieldProps) {
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  // Latest props, read by the render loop without restarting it on every snapshot.
  const live = useRef(props);
  live.current = props;
  const { mode, seed } = props;

  useEffect(() => {
    const el = wrap.current!, cv = canvas.current!, ctx = cv.getContext("2d")!;
    const isNet = mode === "net";
    const p0 = live.current;
    const mapId: MapId = p0.mode === "net" ? p0.map : p0.options.map ?? "valley";
    const theme = MAPS[mapId];
    const cam = new Camera();
    const keys = new Set<string>();

    // ---- the world: a local Match (authoritative here) or a MatchView (mirror of the host) ----
    let match: Match | null = null;
    let view: MatchView | null = null;
    let world: World;
    let layer: TerrainLayer;
    let scenery: Scenery;
    let background: Background;
    let localSeed = seed;
    let gameMode: ModeDef = MODES[p0.mode === "net" ? p0.gameMode : p0.options.mode ?? "ffa"];
    const weather = p0.mode === "net" ? p0.snapshot?.weather ?? "clear" : p0.options.weather ?? "clear";
    const tod = p0.mode === "net" ? p0.snapshot?.time ?? "day" : p0.options.time ?? "day";
    const bind = () => {
      const custom = p0.custom ? terrainFromCustom(p0.custom) ?? undefined : undefined;
      if (p0.mode === "net") { view = new MatchView(seed, mapId, p0.gameMode, custom); world = view; }
      else { match = new Match(localSeed, p0.players, { ...p0.options, terrain: custom }); world = match; gameMode = match.mode; }
      layer = new TerrainLayer(world.terrain);
      scenery = new Scenery(world.terrain, theme, isNet ? seed : localSeed);
      if (p0.custom?.colors) { scenery.items.length = 0; void applyColors(world.terrain, p0.custom.colors); }
      background = new Background(isNet ? seed : localSeed, theme, weather, tod);
    };
    bind();

    let appliedSnap: MatchSnapshot | null = null;
    const owners = new Map<string, string | null>(); // character id -> host player id
    const impacts: ImpactMark[] = [];
    const floaters: Floater[] = [];
    const fx = new Fx(seed); // cosmetic particles + screen shake (never touches the simulation)
    const P = theme.palette;
    fx.debrisColors = [hex(P.soil1), hex(P.soil2), hex(P.top), hex(P.rock), hex(P.deep)];
    const liquidColor = theme.id === "volcanic" ? "#ffb347" : "#9fd8ff";
    let banner: { text: string; until: number } | null = null;
    let hold: { x: number; y: number; until: number } | null = null; // camera lingers on the last blast
    let follow = true, jumpQueued = false, fireQueued = false, passQueued = false, ultQueued = false, aiming = false, acc = 0, lastTurnSeen = -2;
    let lastSent = "", lastAimSent = 0, focusId: string | null = null, lastEventN = 0;
    const ultSeen = new Map<string, number>();
    /** Last-shot ghosts per character, and the shot being recorded right now. */
    const lastShot = new Map<string, Ghost>();
    let tracking: { shooter: string; pid: number | null; pts: { x: number; y: number }[]; hit: { x: number; y: number } | null; angle: number; power: number } | null = null;
    const feed: FeedItem[] = [];
    const pushFeed = (text: string, color = "#fff") => { feed.push({ text, color, age: 0 }); if (feed.length > 8) feed.shift(); };
    const CHARGE_DELAY = 0.18, CHARGE_RATE = 70; // s before a held Space starts charging; %/s while charging
    let charging = false, chargeT0 = 0, lastPowerSent = 0, showHelp = false, emoteWheel = false;
    const emotes: { id: string; i: number; age: number }[] = [];
    const touchHeld = new Set<keyof PlayerInput>();
    const pointers = new Map<number, { x: number; y: number }>();
    let pinch: { d: number; mx: number; my: number } | null = null;
    const FIXED = CONFIG.character.fixedDt;
    let dpr = 1, debug = false, raf = 0, last = performance.now(), fps = 60, drag: { x: number; y: number } | null = null;

    const say = (text: string, now: number, ms = 3500) => { banner = { text, until: now + ms }; };
    const nameOf = (id?: string) => world.chars.find((c) => c.id === id)?.name ?? "?";
    const at = (x = cam.x, y = cam.y): sfx.Place => ({ dx: x - cam.x, dist: Math.hypot(x - cam.x, y - cam.y) });
    const meId = () => (isNet ? (live.current as Extract<BattlefieldProps, { mode: "net" }>).selfId : "local");
    const mine = (id: string | undefined | null) => !!id && owners.get(id) === meId() && meId() !== null;

    const onEvent = (e: MatchEvent, now: number) => {
      switch (e.t) {
        case "explosion":
          if (tracking && tracking.pid !== null && !tracking.hit) tracking.hit = { x: e.x!, y: e.y! };
          impacts.push({ x: e.x!, y: e.y!, kind: e.kind!, age: 0, radius: e.r || 20, blast: e.blast });
          fx.explosion(e.x!, e.y!, e.r ?? 0, e.blast ?? 0);
          if (e.r) layer.scorch(e.x!, e.y!, e.r);
          hold = { x: e.x!, y: e.y!, until: now + CONFIG.explosion.cameraHold * 1000 };
          sfx.boom(e.blast ?? 80, at(e.x, e.y));
          break;
        case "splash":
          if (tracking && tracking.pid !== null && !tracking.hit) tracking.hit = { x: e.x!, y: e.y! };
          fx.splash(e.x!, e.y!, e.r ? Math.min(2, e.r / 90) : 1, liquidColor);
          sfx.splash(at(e.x, e.y));
          say(theme.id === "volcanic" ? "Sizzle! Into the lava" : `Splash! Into the ${theme.liquid.name}`, now, 2000);
          break;
        case "damage": {
          const c = world.chars.find((k) => k.id === e.id);
          const col = e.cause === "fall" ? "#ffb347" : e.cause === "fire" ? "#ff8a3d" : e.cause === "gas" ? "#a6e04f" : e.cause === "turret" ? "#ffe14d" : "#ff6b6b";
          if (c) { floaters.push({ x: c.x, y: c.y - CONFIG.character.height, text: `-${e.amount}`, color: col, age: 0 }); fx.hit(c.x, c.y - CONFIG.character.height / 2, e.amount ?? 0); }
          break;
        }
        case "death": {
          const c = world.chars.find((k) => k.id === e.id);
          if (c && e.cause !== "drown") fx.word("K.O.!", c.x, c.y - 60, "#ff6b6b", 30);
          sfx.death(at(c?.x, c?.y));
          {
            const killer = e.by && e.by !== e.id ? world.chars.find((k) => k.id === e.by) : undefined;
            const vic = `${c ? CLASSES[c.cls].emoji + " " : ""}${nameOf(e.id)}`;
            pushFeed(killer ? `${CLASSES[killer.cls].emoji} ${killer.name}  💥  ${vic}` : e.cause === "drown" ? `🌊  ${vic}` : e.cause === "fall" ? `🪂  ${vic}` : e.cause === "left" ? `🚪  ${vic}` : `💀  ${vic}`, "#ffb3b3");
          }
          say(e.cause === "drown" ? `${nameOf(e.id)} ${theme.id === "volcanic" ? "was melted" : "drowned"}!` : e.cause === "fall" ? `${nameOf(e.id)} fell to their death!` : e.cause === "left" ? `${nameOf(e.id)} left the match` : `${nameOf(e.id)} was knocked out!`, now, 4000);
          break;
        }
        case "pass":
          say(e.reason === "timeout" ? `${nameOf(e.id)} ran out of time` : e.reason === "bot" ? `${nameOf(e.id)} has no safe shot and passes` : `${nameOf(e.id)} passed`, now, 2500);
          break;
        case "turn":
          follow = true; hold = null;
          if (mine(e.id)) sfx.yourTurn();
          break;
        case "over":
          say(isNet ? "Press R for a rematch" : "Press R for a new match", now, 1e9);
          break;
        case "fire": {
          const sc = world.chars.find((k) => k.id === e.id);
          if (sc && mine(sc.id)) tracking = { shooter: sc.id, pid: null, pts: [{ x: e.x!, y: e.y! }], hit: null, angle: sc.aimAngle, power: sc.power };
        }
          banner = null;
          if (e.w === "drone") pushFeed(`🛰️ ${nameOf(e.id)} launched a Drone Strike`, "#d7c8ff");
          else if (e.w === "napalm") pushFeed(`🔥 ${nameOf(e.id)} fired Napalm`, "#ffc58a");
          else if (e.w === "toxin") pushFeed(`☢️ ${nameOf(e.id)} fired a Toxic Cloud`, "#c4f08a");
          fx.muzzle(e.x!, e.y!, e.dir ?? 1);
          sfx.cannon(e.w ?? "shell", at(e.x, e.y));
          break;
        case "flare": {
          fx.flare(e.x!, e.y!);
          const s = world.chars.find((k) => k.id === e.id);
          hold = { x: e.x!, y: e.y!, until: now + 3500 };
          pushFeed(`${s ? CLASSES[s.cls].emoji : "🎯"} ${nameOf(e.id)} called ${s && CLASSES[s.cls].ult === "artillery" ? "Precision Artillery" : "a Gunship Run"}`, "#d7c8ff");
          if (s && CLASSES[s.cls].ult === "artillery") { say("🎯 Target marked: artillery inbound!", now, 3000); setTimeout(() => sfx.whistle(at(e.x, e.y)), 500); }
          else say("🚁 Target marked: gunship inbound!", now, 3000);
          break;
        }
        case "gunship":
          fx.flyby(e.x!, e.dir ?? 1, Math.max(60, (e.y ?? 400) - 330));
          sfx.rotor(at(e.x, e.y));
          break;
        case "emp":
          fx.emp(e.x!, e.y!, e.r ?? 200);
          sfx.emp(at(e.x, e.y));
          hold = { x: e.x!, y: e.y!, until: now + 1200 };
          say("📡 EMP! Enemies nearby are jammed", now, 2500);
          pushFeed(`📡 ${nameOf(e.id)} fired an EMP Pulse`, "#9fe3ff");
          break;
        case "zone":
          if (e.kind === "fire") { sfx.fireWhoosh(at(e.x, e.y)); say("🔥 The area is ablaze!", now, 2200); }
          else say("☢️ Toxic cloud released!", now, 2200);
          break;
        case "tracer":
          fx.tracer(e.x!, e.y!, e.x2!, e.y2!);
          sfx.burstFire(at(e.x, e.y));
          break;
        case "ult":
          pushFeed(`${e.kind === "cover" ? "🛡️" : "⚙️"} ${nameOf(e.id)} used ${e.kind === "cover" ? "Deploy Cover" : "Automated Turret"}`, "#d7c8ff");
          if (e.kind === "cover") { sfx.build(at(e.x, e.y)); say(`🛡️ ${nameOf(e.id)} deployed cover`, now, 2000); }
          else if (e.kind === "turret") { sfx.build(at(e.x, e.y)); say(`⚙️ ${nameOf(e.id)} deployed a turret`, now, 2000); }
          break;
        case "turretGone":
          fx.explosion(e.x!, e.y! - 10, 0, 50);
          sfx.boom(40, at(e.x, e.y));
          break;
        case "tide":
          say(theme.id === "volcanic" ? "🌋 The lava is rising!" : "🌊 The tide is rising!", now, 2500);
          break;
        case "drop":
          say("📦 Supply drop incoming!", now, 2200);
          pushFeed("📦 Supply drop", "#ffe9a8");
          break;
        case "pickup": {
          const c = world.chars.find((k) => k.id === e.id);
          const what = e.kind === "health" ? "+35 HP" : e.kind === "ammo" ? "+1 Heavy, +1 Grenade" : e.kind === "ult" ? "+40% ultimate" : "+1 jetpack, +1 grapple";
          if (c) { floaters.push({ x: c.x, y: c.y - 40, text: what, color: "#9fffb0", age: 0 }); if (mine(c.id)) voice.say(voice.pick(voice.LINES.pickup), c.cls); }
          sfx.ultReady();
          pushFeed(`📦 ${nameOf(e.id)} picked up ${what}`, "#c8ffd0");
          break;
        }
        case "mineArm":
          sfx.emp(at(e.x, e.y));
          fx.word("BEEP!", e.x!, e.y! - 24, "#ff5a5f", 18);
          break;
        case "propGone":
          fx.explosion(e.x!, e.y! - 8, 0, 30);
          break;
        case "util":
          if (e.kind === "grapple") { sfx.build(at(e.x, e.y)); }
          else if (e.kind === "miss") say("🪝 Nothing to grab there", now, 1500);
          else sfx.fireWhoosh(at(e.x, e.y));
          break;
        case "suddenDeath":
          say("☠ SUDDEN DEATH! Everyone is at 1 HP and the water rises every turn", now, 4500);
          voice.say("Sudden death!", null, true);
          fx.flash = 0.6;
          break;
        case "lightning":
          fx.lightning(e.x!, e.y!);
          sfx.boom(140, at(e.x, e.y));
          break;
        case "sound":
          { const sc = e.id ? world.chars.find((k) => k.id === e.id) : undefined; playSound(String(e.kind), sc ? at(sc.x, sc.y - 20) : undefined); } // spatial: from the soldier who played it
          pushFeed(`🔊 ${e.id ? nameOf(e.id) : "Spectator"}: ${soundLabel(String(e.kind))}`, "#ffe9a8");
          break;
        case "emote":
          emotes.push({ id: e.id!, i: e.amount ?? 0, age: 0 });
          if (emotes.length > 6) emotes.shift();
          break;
      }
      // voice lines
      if (e.t === "turn") { const c = world.chars.find((k) => k.id === e.id); if (c && mine(c.id)) voice.say(voice.pick(voice.LINES.turn), c.cls); }
      else if (e.t === "fire" && e.w && CLASSES[world.chars.find((k) => k.id === e.id)?.cls ?? "operator"].shot === e.w) { const c = world.chars.find((k) => k.id === e.id)!; voice.say(voice.LINES.ult[CLASSES[c.cls].ult], c.cls, true); }
      else if (e.t === "flare" || e.t === "ult") { const c = world.chars.find((k) => k.id === e.id); if (c && e.t === "ult") voice.say(voice.LINES.ult[CLASSES[c.cls].ult], c.cls, true); }
      else if (e.t === "damage" && (e.amount ?? 0) >= 25) { const c = world.chars.find((k) => k.id === e.id); if (c) voice.say(voice.pick(voice.LINES.hurt), c.cls); }
      else if (e.t === "death" && e.by) { const k = world.chars.find((c) => c.id === e.by); if (k && k.id !== e.id) voice.say(voice.pick(voice.LINES.ko), k.cls); }
    };

    // ---- controls: the same calls whether we're the local Match or sending intents to the host ----
    const controlling = () => {
      const id = world.currentId;
      if (!id || world.phase !== "turn") return false;
      return mine(id);
    };
    const send = (a: ArtilleryAction) => { if (isNet) (live.current as Extract<BattlefieldProps, { mode: "net" }>).send(a); };
    const doJump = () => { if (!controlling()) return; if (match) match.jump(world.currentId!); else send({ t: "JUMP" }); };
    const doFire = () => { if (!controlling()) return; if (match) match.fire(world.currentId!); else send({ t: "FIRE" }); };
    const doPass = () => { if (!controlling()) return; if (match) match.pass(world.currentId!); else send({ t: "PASS" }); };
    const doUlt = () => { if (!controlling()) return; if (match) match.ult(world.currentId!); else send({ t: "ULT" }); };
    const doPower = (p: number, now: number, force = false) => {
      if (!controlling()) return;
      if (match) match.power(world.currentId!, p);
      else if (force || now - lastPowerSent > 50) { lastPowerSent = now; send({ t: "POWER", p }); }
    };
    const doUtil = (u: "jet" | "grapple") => { if (!controlling()) return; if (match) match.util(world.currentId!, u); else send({ t: "UTIL", u }); };
    const doEmote = (i: number) => { emoteWheel = false; if (match) { const c = match.current ?? match.chars.find((k) => k.alive); if (c) match.emote(match.owners.get(c.id) ?? "local", i); } else send({ t: "EMOTE", i }); };
    const startCharge = () => { if (controlling() && world.current?.canAct) { charging = true; chargeT0 = performance.now(); } };
    const releaseCharge = () => {
      if (!charging) return;
      const held = (performance.now() - chargeT0) / 1000;
      charging = false;
      if (held >= CHARGE_DELAY) doPower(Math.min(100, (held - CHARGE_DELAY) * CHARGE_RATE), performance.now(), true);
      fireQueued = true;
    };
    const doSelect = (w: WeaponId) => { if (!controlling()) return; if (match) match.select(world.currentId!, w); else send({ t: "SELECT", w }); };
    const doAim = (wx: number, wy: number, now: number) => {
      if (!controlling()) return;
      if (match) match.aimPoint(world.currentId!, wx, wy);
      else if (now - lastAimSent > 40) { lastAimSent = now; send({ t: "AIM", x: wx, y: wy }); }
    };
    const T = (k: keyof PlayerInput) => touchHeld.has(k);
    const heldInput = (): PlayerInput => ({
      left: keys.has("a") || keys.has("arrowleft") || T("left"), right: keys.has("d") || keys.has("arrowright") || T("right"),
      angleUp: keys.has("arrowup") || T("angleUp"), angleDown: keys.has("arrowdown") || T("angleDown"), powerUp: keys.has("e") || T("powerUp"), powerDown: keys.has("q") || T("powerDown"),
      fine: keys.has("shift") || T("fine"), up: keys.has("w") || T("up"),
    });
    const controls: Controls = {
      held: (k, on) => { if (on) touchHeld.add(k); else touchHeld.delete(k); },
      jump: () => { jumpQueued = true; },
      fireDown: startCharge,
      fireUp: releaseCharge,
      ult: () => { ultQueued = true; },
      util: doUtil,
      cycleWeapon: () => { const c = world.current; if (c && controlling()) doSelect(nextWeapon(c)); },
      pass: () => { passQueued = true; },
      toggleEmotes: () => { emoteWheel = !emoteWheel; },
      emote: doEmote,
      toggleHelp: () => { showHelp = !showHelp; },
      sound: (name) => { if (match) match.sound(meId() ?? "local", name); else send({ t: "SOUND", name }); },
    };
    if (p0.controlsRef) p0.controlsRef.current = controls;
    /** Held keys: applied to the Match directly, or sent to the host only when they change (and re-sent each new turn). */
    const syncInput = () => {
      if (!controlling()) { lastSent = ""; return; }
      const h = heldInput();
      if (match) { match.setInput(world.currentId!, h); return; }
      const j = JSON.stringify(h);
      if (j !== lastSent) { lastSent = j; send({ t: "INPUT", ...h }); }
    };

    const resize = () => {
      dpr = window.devicePixelRatio || 1;
      const r = el.getBoundingClientRect();
      cv.width = Math.round(r.width * dpr);
      cv.height = Math.round(r.height * dpr);
      cam.setViewport(r.width, r.height);
    };
    const ro = new ResizeObserver(resize);
    ro.observe(el);
    resize();
    cam.reset();

    const local = (e: PointerEvent | MouseEvent) => { const r = cv.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
    const aimFromPointer = (e: PointerEvent) => { const p = local(e), w = cam.screenToWorld(p.x, p.y); doAim(w.x, w.y, performance.now()); };
    const hitR = (p: { x: number; y: number }, r: { x: number; y: number; w: number; h: number }) => p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;
    const down = (e: PointerEvent) => {
      const p = local(e), fb = fireButtonRect(cam), mm = minimapRect(cam);
      if (e.pointerType === "touch") {
        pointers.set(e.pointerId, p);
        if (pointers.size === 2) { const [a, b] = [...pointers.values()]; pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 }; drag = null; aiming = false; return; }
      }
      if (emoteWheel) { for (let i = 0; i < 8; i++) if (hitR(p, emoteRect(cam, i))) { doEmote(i); return; } emoteWheel = false; return; }
      if (e.button === 0 && controlling()) for (let i = 0; i < 2; i++) if (hitR(p, utilRect(cam, i))) { doUtil(i ? "grapple" : "jet"); return; }
      if (e.button === 0 && p.x >= mm.x && p.x <= mm.x + mm.w && p.y >= mm.y && p.y <= mm.y + mm.h) { // minimap: look there
        follow = false; hold = null;
        cam.focusOn(((p.x - mm.x) / mm.w) * world.terrain.width, ((p.y - mm.y - 4) / (mm.h - 8)) * world.terrain.height);
        return;
      }
      if (e.button === 0 && controlling()) {
        for (let k = 0; k < WEAPON_SLOTS; k++) {
          const r = weaponSlotRect(cam, k);
          if (p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h) { if (k < WEAPON_ORDER.length) doSelect(WEAPON_ORDER[k]); else ultQueued = true; return; }
        }
      }
      if (e.button === 2) { aiming = true; aimFromPointer(e); cv.setPointerCapture(e.pointerId); return; } // right-drag = mouse aim
      const me = world.current;
      if (e.button === 0 && me && controlling() && me.canAct) { // left-drag that starts on / near your soldier = aim
        const w = cam.screenToWorld(p.x, p.y), o = aimOrigin(me);
        if (Math.hypot(w.x - o.x, w.y - o.y) < 70) { aiming = true; cv.setPointerCapture(e.pointerId); return; }
      }
      if (e.button === 0 && hitR(p, fb)) { startCharge(); if (!charging) fireQueued = true; cv.setPointerCapture(e.pointerId); return; }
      drag = { x: e.clientX, y: e.clientY };
      cv.setPointerCapture(e.pointerId);
    };
    const move = (e: PointerEvent) => {
      if (e.pointerType === "touch" && pointers.has(e.pointerId)) {
        pointers.set(e.pointerId, local(e));
        if (pinch && pointers.size >= 2) {
          const [a, b] = [...pointers.values()], d = Math.hypot(a.x - b.x, a.y - b.y), mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
          follow = false;
          cam.pan(mx - pinch.mx, my - pinch.my);
          if (pinch.d > 10) cam.zoomAt(mx, my, d / pinch.d);
          pinch = { d, mx, my };
          return;
        }
      }
      if (aiming) { aimFromPointer(e); return; }
      if (!drag) return;
      follow = false;
      cam.pan(e.clientX - drag.x, e.clientY - drag.y);
      drag = { x: e.clientX, y: e.clientY };
    };
    const up = (e: PointerEvent) => { pointers.delete(e.pointerId); if (pointers.size < 2) pinch = null; drag = null; aiming = false; if (charging) releaseCharge(); };
    const noMenu = (e: Event) => e.preventDefault();
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      follow = false;
      const r = cv.getBoundingClientRect();
      cam.zoomAt(e.clientX - r.left, e.clientY - r.top, e.deltaY < 0 ? CONFIG.camera.zoomStep : 1 / CONFIG.camera.zoomStep);
    };
    const restart = () => {
      if (isNet) { if (world.phase === "over") send({ t: "RESTART" }); return; }
      localSeed = Math.floor(Math.random() * 2 ** 31);
      bind(); lastShot.clear(); tracking = null; impacts.length = 0; floaters.length = 0; fx.clear(); banner = null; hold = null; follow = true; lastEventN = 0; lastTurnSeen = -2;
      owners.clear();
    };
    const kd = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return; // don't steal typing (chat)
      const k = e.key.toLowerCase();
      if (k === "g") debug = !debug;
      else if (k === "home") { cam.reset(); follow = false; }
      else if (k === "f") follow = true;
      else if (k === "r") { if (world.phase === "over") restart(); }
      else if (emoteWheel && k >= "1" && k <= "8") doEmote(Number(k) - 1);
      else if (k === "u" || k === "5") { if (!e.repeat) ultQueued = true; }
      else if (k === "z") { if (!e.repeat) doUtil("jet"); }
      else if (k === "x") { if (!e.repeat) doUtil("grapple"); }
      else if (k === "t") emoteWheel = !emoteWheel;
      else if (k === "tab") { e.preventDefault(); const c = world.current; if (c && controlling()) doSelect(nextWeapon(c)); }
      else if (k >= "1" && k <= String(WEAPON_ORDER.length)) doSelect(WEAPON_ORDER[Number(k) - 1]);
      else if (k === "enter") { e.preventDefault(); if (!e.repeat) passQueued = true; }
      else if (k === " ") {
        e.preventDefault();
        if (!e.repeat) startCharge();
      }
      else if (k === "h") showHelp = !showHelp;
      else if (k === "escape") { showHelp = false; emoteWheel = false; }
      else if (k === "w") { e.preventDefault(); if (!e.repeat) jumpQueued = true; keys.add(k); }
      else { if (k.startsWith("arrow")) e.preventDefault(); keys.add(k); }
    };
    const ku = (e: KeyboardEvent) => {
      const k = e.key.toLowerCase();
      keys.delete(k);
      if (k === " ") releaseCharge(); // a tap fires at the set power, a hold fires at the charged power
    };
    const blur = () => { keys.clear(); charging = false; }; // a key released while the window had no focus must not stay "held"

    cv.addEventListener("pointerdown", down);
    cv.addEventListener("pointermove", move);
    cv.addEventListener("pointerup", up);
    cv.addEventListener("pointercancel", up);
    cv.addEventListener("wheel", wheel, { passive: false });
    cv.addEventListener("contextmenu", noMenu);
    window.addEventListener("keydown", kd);
    window.addEventListener("keyup", ku);
    window.addEventListener("blur", blur);

    const flushOneShots = () => {
      if (jumpQueued) doJump();
      if (ultQueued) doUlt();
      if (fireQueued) doFire();
      if (passQueued) doPass();
      jumpQueued = fireQueued = passQueued = ultQueued = false;
    };

    const frame = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      fps += (1 / Math.max(dt, 1e-3) - fps) * 0.1;
      const s = CONFIG.camera.panSpeed * dt;
      const dx = (keys.has("j") ? 1 : 0) - (keys.has("l") ? 1 : 0); // camera pan: I/J/K/L (arrows are for moving/aiming)
      const dy = (keys.has("i") ? 1 : 0) - (keys.has("k") ? 1 : 0);
      if (dx || dy) { follow = false; cam.pan(dx * s, dy * s); }

      if (charging) {
        const held = (now - chargeT0) / 1000;
        if (!controlling() || !world.current?.canAct) charging = false;
        else if (held >= CHARGE_DELAY) doPower(Math.min(100, (held - CHARGE_DELAY) * CHARGE_RATE), now);
      }
      for (const f of feed) f.age += dt;
      for (const m of emotes) m.age += dt;
      while (emotes.length && emotes[0].age > 3.2) emotes.shift();
      while (feed.length && feed[0].age > 7) feed.shift();

      // ---- advance the world ----
      if (isNet && view) {
        const snap = (live.current as Extract<BattlefieldProps, { mode: "net" }>).snapshot;
        if (snap && snap !== appliedSnap) {
          appliedSnap = snap;
          for (const c of snap.chars) owners.set(c.id, c.owner);
          gameMode = view.mode;
          for (const e of view.apply(snap)) onEvent(e, now);
        }
        view.update(dt);
        syncInput();
        flushOneShots();
        for (const m of impacts) m.age += dt;
        for (const f of floaters) f.age += dt;
      } else if (match) {
        for (const c of match.chars) owners.set(c.id, match.owners.get(c.id) ?? null);
        acc = Math.min(acc + dt, 0.25);
        while (acc >= FIXED) {
          acc -= FIXED;
          syncInput();
          flushOneShots();
          match.step(FIXED);
          for (const e of match.events) if (e.n > lastEventN) { lastEventN = e.n; onEvent(e, now); }
          for (const m of impacts) m.age += FIXED;
          for (const f of floaters) f.age += FIXED;
        }
      }
      jumpQueued = fireQueued = passQueued = ultQueued = false;
      if (world.turn !== lastTurnSeen) { lastTurnSeen = world.turn; lastSent = ""; } // new turn: held keys get re-sent
      while (impacts.length && impacts[0].age > 1.5) impacts.shift();
      while (floaters.length && floaters[0].age > 1.5) floaters.shift();
      for (const c of world.chars) { // ultimate-ready chime for my soldiers
        const prev = ultSeen.get(c.id) ?? 0;
        if (prev < 100 && c.ultCharge >= 100 && mine(c.id) && c.alive) sfx.ultReady();
        ultSeen.set(c.id, c.ultCharge);
      }

      // ---- last-shot ghost: follow my shell, keep its path when it lands ----
      if (tracking) {
        const tr = tracking;
        const p = tr.pid === null ? world.projectiles.find((q) => q.alive && q.shooterId === tr.shooter) : world.projectiles.find((q) => q.id === tr.pid);
        if (p && tr.pid === null) tr.pid = p.id;
        if (p && p.alive) { const l = tr.pts[tr.pts.length - 1]; if (Math.hypot(p.x - l.x, p.y - l.y) > 6) tr.pts.push({ x: p.x, y: p.y }); }
        else if (tr.pid !== null || world.phase !== "turn") {
          if (tr.pts.length > 1) lastShot.set(tr.shooter, { pts: tr.pts.slice(-160), hit: tr.hit, angle: tr.angle, power: tr.power });
          tracking = null;
        }
      }

      // ---- camera: shell in flight > blast > active character ----
      if (world.currentId) focusId = world.currentId;
      const flying = world.projectiles.find((p) => p.alive);
      const fc = world.chars.find((c) => c.id === focusId);
      if (flying) cam.focusOn(flying.x, flying.y, 1.0);
      else if (hold && now < hold.until) cam.focusOn(hold.x, hold.y, 1.2);
      else if (follow && fc) cam.focusOn(fc.x, fc.y - 40, 1.4);
      cam.update(dt);
      fx.update(dt);
      for (const p of world.projectiles) if (p.alive) fx.trail(p.x, p.y, dt, p.weaponId === "flare" ? "#e8463c" : p.weaponId === "toxin" ? "#9bd64a" : "#bbb");
      for (const z of world.zones) fx.zone(z.kind, z.x, z.y, z.r, dt);

      // ---- draw ----
      const ctl = controlling();
      const a = world.current;
      let preview = null, previewFraction = 0;
      if (ctl && a && a.canAct) {
        const W = WEAPONS[shotOf(a)];
        const m = muzzlePosition(a), v = launchVelocity(a);
        const wf = view ? (age: number) => windAccel(view!.windInFlight(age)) : (age: number) => windAccel(match!.windInFlight(age));
        preview = simulateTrajectory(world.terrain, m.x, m.y, v.vx, v.vy, undefined, wf, W.windInfluence, W.drag, W.gravityScale);
        previewFraction = a.jammed > 0 ? 0 : Math.min(1, CONFIG.preview.visibleFraction * gameMode.preview * CLASSES[a.cls].previewScale * (weather === "fog" ? CONFIG.weather.fogPreview : 1));
      }
      const myChar = world.chars.find((c) => mine(c.id) && c.alive && CLASSES[c.cls].forecast);
      const windNext = myChar ? (view ? view.windNext : match!.windAt(match!.turn + 1)) : null;
      if (banner && now > banner.until) banner = null;
      render(ctx, dpr, {
        terrain: world.terrain, layer, background, scenery, camera: cam, time: now / 1000, dt, seed: isNet ? seed : localSeed, fps, debug,
        characters: world.chars, activeId: world.currentId, preview, previewFraction, banner: banner?.text ?? null, wind: world.wind, windNext,
        projectiles: world.projectiles, impacts, zones: world.zones, turrets: world.turrets, mode: gameMode,
        phase: world.phase, turn: world.turn, timeLeft: world.timeLeft, winnerId: world.winnerId, winnerTeam: world.winnerTeam,
        ghost: ctl && a ? lastShot.get(a.id) ?? null : null,
        controlling: ctl, floaters, fx, feed, showHelp, emoteWheel, props: world.props, emotes, time_of_day: tod, sudden: world.sudden,
        charging: charging && (now - chargeT0) / 1000 >= CHARGE_DELAY,
      });
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);

    return () => {
      cancelAnimationFrame(raf);
      voice.stopVoice();
      if (p0.controlsRef?.current === controls) p0.controlsRef.current = null;
      ro.disconnect();
      cv.removeEventListener("pointerdown", down);
      cv.removeEventListener("pointermove", move);
      cv.removeEventListener("pointerup", up);
      cv.removeEventListener("pointercancel", up);
      cv.removeEventListener("wheel", wheel);
      cv.removeEventListener("contextmenu", noMenu);
      window.removeEventListener("keydown", kd);
      window.removeEventListener("keyup", ku);
      window.removeEventListener("blur", blur);
    };
  }, [mode, seed]);

  return (
    <div ref={wrap} style={{ position: "relative", width: "100%", height: "100%", minHeight: 360, overflow: "hidden" }}>
      <canvas ref={canvas} style={{ width: "100%", height: "100%", display: "block", touchAction: "none", cursor: "grab" }} />
    </div>
  );
}
