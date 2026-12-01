import { useEffect, useRef } from "react";
import { CONFIG } from "../config";
import { launchVelocity, muzzlePosition } from "../core/aim";
import { simulateTrajectory } from "../core/ballistics";
import { windAccel } from "../core/wind";
import { Camera } from "../core/camera";
import { Match, type MatchEvent, type MatchSnapshot, type PlayerInput } from "../core/match";
import { Fx } from "../core/fx";
import { Background, fireButtonRect, type Floater, type ImpactMark, render, TerrainLayer, weaponSlotRect } from "../core/renderer";
import { nextWeapon, WEAPON_ORDER, WEAPONS, type WeaponId } from "../core/weapons";
import { MatchView } from "../core/view";
import type { ArtilleryAction } from "..";

/** What the renderer/controls need from either a local Match or a MatchView (same field names on purpose). */
type World = Pick<Match, "terrain" | "chars" | "projectiles" | "wind" | "phase" | "turn" | "timeLeft" | "winnerId" | "currentId" | "current">;

export type BattlefieldProps =
  /** Hot-seat sandbox: one machine, every character is controlled locally (no host needed). R = new match. */
  | { mode: "local"; seed: number }
  /** Networked: mirror the host's snapshots, send intents. */
  | { mode: "net"; seed: number; snapshot: MatchSnapshot | null; selfId: string | null; send: (a: ArtilleryAction) => void };

const LOCAL_PLAYERS = 4;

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
    const cam = new Camera();
    const background = new Background(seed);
    const keys = new Set<string>();

    // ---- the world: a local Match (authoritative here) or a MatchView (mirror of the host) ----
    let match: Match | null = null;
    let view: MatchView | null = null;
    let world: World;
    let layer: TerrainLayer;
    let localSeed = seed;
    const bind = () => {
      if (isNet) { view = new MatchView(seed); world = view; }
      else { match = new Match(localSeed, Array.from({ length: LOCAL_PLAYERS }, () => ({ owner: "local" }))); world = match; }
      layer = new TerrainLayer(world.terrain);
    };
    bind();

    let appliedSnap: MatchSnapshot | null = null;
    const owners = new Map<string, string | null>(); // net: character id -> host player id
    const impacts: ImpactMark[] = [];
    const floaters: Floater[] = [];
    const fx = new Fx(seed); // Phase 10: cosmetic particles + screen shake (never touches the simulation)
    let banner: { text: string; until: number } | null = null;
    let hold: { x: number; y: number; until: number } | null = null; // camera lingers on the last blast
    let follow = true, jumpQueued = false, fireQueued = false, passQueued = false, aiming = false, acc = 0, lastTurnSeen = -2;
    let lastSent = "", lastAimSent = 0, focusId: string | null = null, lastEventN = 0;
    const FIXED = CONFIG.character.fixedDt;
    let dpr = 1, debug = false, raf = 0, last = performance.now(), fps = 60, drag: { x: number; y: number } | null = null;

    const say = (text: string, now: number, ms = 3500) => { banner = { text, until: now + ms }; };
    const nameOf = (id?: string) => world.chars.find((c) => c.id === id)?.name ?? "?";

    const onEvent = (e: MatchEvent, now: number) => {
      switch (e.t) {
        case "explosion":
          impacts.push({ x: e.x!, y: e.y!, kind: e.kind!, age: 0, radius: e.r, blast: e.blast });
          fx.explosion(e.x!, e.y!, e.r ?? 0, e.blast ?? 0);
          hold = { x: e.x!, y: e.y!, until: now + CONFIG.explosion.cameraHold * 1000 };
          break;
        case "splash":
          impacts.push({ x: e.x!, y: e.y!, kind: "water", age: 0 });
          fx.splash(e.x!, e.y!);
          say("Splash! Into the water", now, 2000);
          break;
        case "damage": {
          const c = world.chars.find((k) => k.id === e.id);
          if (c) { floaters.push({ x: c.x, y: c.y - CONFIG.character.height, text: `-${e.amount}`, color: e.cause === "fall" ? "#ffb347" : "#ff6b6b", age: 0 }); fx.hit(c.x, c.y - CONFIG.character.height / 2, e.amount ?? 0); }
          break;
        }
        case "death":
          say(e.cause === "drown" ? `${nameOf(e.id)} drowned!` : e.cause === "fall" ? `${nameOf(e.id)} fell to their death!` : e.cause === "left" ? `${nameOf(e.id)} left the match` : `${nameOf(e.id)} was knocked out!`, now, 4000);
          break;
        case "pass":
          say(e.reason === "timeout" ? `${nameOf(e.id)} ran out of time` : e.reason === "bot" ? `${nameOf(e.id)} has no safe shot and passes` : `${nameOf(e.id)} passed`, now, 2500);
          break;
        case "turn":
          follow = true; hold = null;
          break;
        case "over":
          say(isNet ? "Press R for a rematch" : "Press R for a new match", now, 1e9);
          break;
        case "fire":
          banner = null;
          break;
      }
    };

    // ---- controls: the same calls whether we're the local Match or sending intents to the host ----
    const meId = () => (isNet ? (live.current as Extract<BattlefieldProps, { mode: "net" }>).selfId : "local");
    const controlling = () => {
      const id = world.currentId;
      if (!id || world.phase !== "turn") return false;
      return isNet ? owners.get(id) === meId() && meId() !== null : true;
    };
    const send = (a: ArtilleryAction) => { if (isNet) (live.current as Extract<BattlefieldProps, { mode: "net" }>).send(a); };
    const doJump = () => { if (!controlling()) return; if (match) match.jump(world.currentId!); else send({ t: "JUMP" }); };
    const doFire = () => { if (!controlling()) return; if (match) match.fire(world.currentId!); else send({ t: "FIRE" }); };
    const doPass = () => { if (!controlling()) return; if (match) match.pass(world.currentId!); else send({ t: "PASS" }); };
    const doSelect = (w: WeaponId) => { if (!controlling()) return; if (match) match.select(world.currentId!, w); else send({ t: "SELECT", w }); };
    const doAim = (wx: number, wy: number, now: number) => {
      if (!controlling()) return;
      if (match) match.aimPoint(world.currentId!, wx, wy);
      else if (now - lastAimSent > 40) { lastAimSent = now; send({ t: "AIM", x: wx, y: wy }); }
    };
    const heldInput = (): PlayerInput => ({
      left: keys.has("a") || keys.has("arrowleft"), right: keys.has("d") || keys.has("arrowright"),
      angleUp: keys.has("arrowup"), angleDown: keys.has("arrowdown"), powerUp: keys.has("e"), powerDown: keys.has("q"), fine: keys.has("shift"),
    });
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
    const down = (e: PointerEvent) => {
      const p = local(e), fb = fireButtonRect(cam);
      if (e.button === 0 && controlling()) {
        const i = WEAPON_ORDER.findIndex((_, k) => { const r = weaponSlotRect(cam, k); return p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h; });
        if (i >= 0) { doSelect(WEAPON_ORDER[i]); return; }
      }
      if (e.button === 2) { aiming = true; aimFromPointer(e); cv.setPointerCapture(e.pointerId); return; } // right-drag = mouse aim
      if (e.button === 0 && p.x >= fb.x && p.x <= fb.x + fb.w && p.y >= fb.y && p.y <= fb.y + fb.h) { fireQueued = true; return; }
      drag = { x: e.clientX, y: e.clientY };
      cv.setPointerCapture(e.pointerId);
    };
    const move = (e: PointerEvent) => {
      if (aiming) { aimFromPointer(e); return; }
      if (!drag) return;
      follow = false;
      cam.pan(e.clientX - drag.x, e.clientY - drag.y);
      drag = { x: e.clientX, y: e.clientY };
    };
    const up = () => { drag = null; aiming = false; };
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
      bind(); impacts.length = 0; floaters.length = 0; fx.clear(); banner = null; hold = null; follow = true; lastEventN = 0; lastTurnSeen = -2;
    };
    const kd = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return; // don't steal typing (chat)
      const k = e.key.toLowerCase();
      if (k === "g") debug = !debug;
      else if (k === "home") { cam.reset(); follow = false; }
      else if (k === "f") follow = true;
      else if (k === "r") { if (world.phase === "over") restart(); }
      else if (k === "tab") { e.preventDefault(); const c = world.current; if (c && controlling()) doSelect(nextWeapon(c)); }
      else if (k >= "1" && k <= String(WEAPON_ORDER.length)) doSelect(WEAPON_ORDER[Number(k) - 1]);
      else if (k === "enter") { e.preventDefault(); if (!e.repeat) passQueued = true; }
      else if (k === " ") { e.preventDefault(); if (!e.repeat) fireQueued = true; }
      else if (k === "w") { e.preventDefault(); if (!e.repeat) jumpQueued = true; keys.add(k); }
      else { if (k.startsWith("arrow")) e.preventDefault(); keys.add(k); }
    };
    const ku = (e: KeyboardEvent) => keys.delete(e.key.toLowerCase());
    const blur = () => keys.clear(); // a key released while the window had no focus must not stay "held"

    cv.addEventListener("pointerdown", down);
    cv.addEventListener("pointermove", move);
    cv.addEventListener("pointerup", up);
    cv.addEventListener("pointercancel", up);
    cv.addEventListener("wheel", wheel, { passive: false });
    cv.addEventListener("contextmenu", noMenu);
    window.addEventListener("keydown", kd);
    window.addEventListener("keyup", ku);
    window.addEventListener("blur", blur);

    const frame = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      fps += (1 / Math.max(dt, 1e-3) - fps) * 0.1;
      const s = CONFIG.camera.panSpeed * dt;
      const dx = (keys.has("j") ? 1 : 0) - (keys.has("l") ? 1 : 0); // camera pan: I/J/K/L (arrows are for moving/aiming)
      const dy = (keys.has("i") ? 1 : 0) - (keys.has("k") ? 1 : 0);
      if (dx || dy) { follow = false; cam.pan(dx * s, dy * s); }

      // ---- advance the world ----
      if (isNet && view) {
        const snap = (live.current as Extract<BattlefieldProps, { mode: "net" }>).snapshot;
        if (snap && snap !== appliedSnap) {
          appliedSnap = snap;
          for (const c of snap.chars) owners.set(c.id, c.owner);
          for (const e of view.apply(snap)) onEvent(e, now);
        }
        view.update(dt);
      } else if (match) {
        acc = Math.min(acc + dt, 0.25);
        while (acc >= FIXED) {
          acc -= FIXED;
          syncInput();
          if (jumpQueued) { doJump(); jumpQueued = false; }
          if (fireQueued) { doFire(); fireQueued = false; }
          if (passQueued) { doPass(); passQueued = false; }
          match.step(FIXED);
          for (const e of match.events) if (e.n > lastEventN) { lastEventN = e.n; onEvent(e, now); }
          for (const m of impacts) m.age += FIXED;
          for (const f of floaters) f.age += FIXED;
        }
      }
      if (isNet) {
        syncInput();
        if (jumpQueued) { doJump(); jumpQueued = false; }
        if (fireQueued) { doFire(); fireQueued = false; }
        if (passQueued) { doPass(); passQueued = false; }
        for (const m of impacts) m.age += dt;
        for (const f of floaters) f.age += dt;
      }
      jumpQueued = false; fireQueued = false; passQueued = false;
      if (world.turn !== lastTurnSeen) { lastTurnSeen = world.turn; lastSent = ""; } // new turn: held keys get re-sent
      while (impacts.length && impacts[0].age > 1.5) impacts.shift();
      while (floaters.length && floaters[0].age > 1.5) floaters.shift();

      // ---- camera: shell in flight > blast > active character ----
      if (world.currentId) focusId = world.currentId;
      const flying = world.projectiles.find((p) => p.alive);
      const fc = world.chars.find((c) => c.id === focusId);
      if (flying) cam.focusOn(flying.x, flying.y, 1.0);
      else if (hold && now < hold.until) cam.focusOn(hold.x, hold.y, 1.2);
      else if (follow && fc) cam.focusOn(fc.x, fc.y - 40, 1.4);
      cam.update(dt);
      fx.update(dt);
      for (const p of world.projectiles) if (p.alive) fx.trail(p.x, p.y, dt);

      // ---- draw ----
      const ctl = controlling();
      const a = world.current;
      let preview = null;
      if (ctl && a && a.canAct) { const m = muzzlePosition(a), v = launchVelocity(a); preview = simulateTrajectory(world.terrain, m.x, m.y, v.vx, v.vy, undefined, windAccel(world.wind), WEAPONS[a.weapon].windInfluence); }
      if (banner && now > banner.until) banner = null;
      render(ctx, dpr, {
        terrain: world.terrain, layer, background, camera: cam, time: now / 1000, seed: isNet ? seed : localSeed, fps, debug,
        characters: world.chars, activeId: world.currentId, preview, banner: banner?.text ?? null, wind: world.wind,
        projectiles: world.projectiles, impacts, phase: world.phase, turn: world.turn, timeLeft: world.timeLeft, winnerId: world.winnerId,
        controlling: ctl, floaters, fx,
      });
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);

    return () => {
      cancelAnimationFrame(raf);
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
