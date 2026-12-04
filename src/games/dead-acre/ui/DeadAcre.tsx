import { useEffect, useRef, useState } from "react";
import ChatBox from "../../../app/ChatBox";
import { isHost, leave, returnToLobby } from "../../../multiplayer/party";
import { useApp } from "../../../stores/app";
import { saveBest, type DaState } from "..";
import { defOf, type Item } from "../core/items";
import { Game, type Input, type LogLine } from "../core/sim";
import type { Renderer } from "../render/render";
import { Audio } from "./audio";
import "./deadAcre.css";

const CONTAINER_NAME: Record<string, string> = {
  fridge: "fridge", counter: "cupboard", wardrobe: "wardrobe", nightstand: "nightstand", shelf: "shelf", crate: "crate",
  medicine: "medicine cabinet", car: "car trunk", dumpster: "dumpster", pile: "items on the floor",
};
const ACTION_NAME: Record<string, string> = { search: "Searching", eat: "Eating", drink: "Drinking", bandage: "Bandaging", disinfect: "Disinfecting", pills: "Taking pills", reload: "Reloading", sink: "Drinking" };

interface Hud {
  day: number; clock: string; night: boolean; hp: number; stamina: number; hunger: number; thirst: number; fatigue: number;
  status: { label: string; tone: string }[]; weapon: string; weaponInfo: string; prompt: string; action: { name: string; pct: number } | null;
  log: LogLine[]; inv: Item[]; equipped: number | null; container: { id: number; name: string; items: Item[] } | null;
  weight: number; capacity: number; sleeping: boolean; alive: boolean; kills: number; cause: string; hours: number;
  wounds: { id: number; part: string; kind: string; bleeding: boolean; bandaged: boolean }[]; sneaking: boolean; light: boolean; infected: boolean;
}

function snapshot(g: Game): Hud {
  const p = g.p, h = g.hour, hh = Math.floor(h), mm = Math.floor((h - hh) * 60);
  const t = g.interactTarget();
  let prompt = "";
  if (t?.kind === "door") prompt = t.door.hp <= 0 ? "Broken door" : t.door.open ? "Close door" : "Open door";
  else if (t?.kind === "container") { const o = g.w.objs[t.c.obj]; prompt = `${t.c.searched ? "Open" : "Search"} ${CONTAINER_NAME[o.kind] ?? o.kind}`; }
  else if (t?.kind === "sink") prompt = "Drink from the tap";
  else if (t?.kind === "bed") prompt = "Sleep";
  const it = g.equippedItem, wd = g.weapon;
  const c = g.openContainer >= 0 ? g.w.containers[g.openContainer] : null;
  return {
    day: g.day, clock: `${((hh + 11) % 12) + 1}:${String(mm).padStart(2, "0")} ${hh < 12 ? "AM" : "PM"}`, night: g.daylight < 0.4,
    hp: p.hp, stamina: p.stamina, hunger: p.hunger, thirst: p.thirst, fatigue: p.fatigue, status: g.status(),
    weapon: wd.name, weaponInfo: it ? (wd.kind === "gun" ? `${it.cond}/${wd.mag} rounds` : `${Math.round(it.cond)}% condition`) : "",
    prompt, action: p.action ? { name: ACTION_NAME[p.action.kind], pct: Math.min(1, p.action.t / p.action.dur) } : null,
    log: [...g.log], inv: [...p.inv], equipped: p.equipped,
    container: c ? { id: c.id, name: CONTAINER_NAME[g.w.objs[c.obj].kind] ?? "container", items: [...c.items] } : null,
    weight: g.weight, capacity: g.capacity, sleeping: p.sleeping, alive: p.alive, kills: p.kills, cause: p.causeOfDeath,
    hours: g.time / 60, wounds: p.wounds.map((w) => ({ id: w.id, part: w.part, kind: w.kind, bleeding: w.bleeding, bandaged: w.bandaged })),
    sneaking: p.sneaking, light: p.light, infected: p.infection > 0.25,
  };
}

const actionLabel = (it: Item, equipped: boolean) => {
  const d = defOf(it);
  if (d.kind === "food") return "Eat";
  if (d.kind === "drink") return "Drink";
  if (d.kind === "medical") return it.def === "painkillers" ? "Take" : "Apply";
  if (d.kind === "weapon" || d.kind === "gun") return equipped ? "Unequip" : "Equip";
  if (it.def === "flashlight") return "Toggle";
  if (it.def === "ammo") return "Load";
  return "";
};
const itemNote = (it: Item) => {
  const d = defOf(it);
  if (d.kind === "weapon") return `${Math.round(it.cond)}%`;
  if (d.kind === "gun") return `${it.cond}/${d.mag}`;
  if (it.def === "ammo") return `${it.cond >= 100 ? 10 : it.cond} rds`;
  return "";
};

export default function DeadAcre() {
  const state = useApp((s) => s.gameState as DaState | null);
  const [seed, setSeed] = useState<number | null>(null);
  useEffect(() => { if (state && seed === null) setSeed(state.seed); }, [state, seed]);
  if (seed === null) return null;
  return <Session key={seed} seed={seed} onRestart={() => setSeed(Math.floor(Math.random() * 2147483647))} />;
}

function Session({ seed, onRestart }: { seed: number; onRestart: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const gameRef = useRef<Game | null>(null);
  const [hud, setHud] = useState<Hud | null>(null);
  const [loading, setLoading] = useState(true);
  const [panel, setPanel] = useState<{ inv: boolean; health: boolean; help: boolean }>({ inv: false, health: false, help: true });

  useEffect(() => {
    let dead = false, raf = 0, renderer: Renderer | null = null;
    const audio = new Audio();
    const keys = new Set<string>();
    const mouse = { x: 0, y: 0, left: false, right: false };
    let sneak = false;
    const game = new Game(seed);
    gameRef.current = game;
    // Handy for poking at the simulation from the browser console during development.
    if (import.meta.env.DEV) (window as unknown as { __deadAcre?: Game }).__deadAcre = game;

    const typing = () => { const a = document.activeElement; return a instanceof HTMLInputElement || a instanceof HTMLTextAreaElement; };
    const onKey = (e: KeyboardEvent) => {
      if (typing()) return;
      const k = e.key.toLowerCase();
      if (e.type === "keyup") { keys.delete(k); return; }
      if (["tab", " ", "arrowup", "arrowdown", "arrowleft", "arrowright"].includes(k)) e.preventDefault();
      keys.add(k);
      if (e.repeat) return;
      audio.resume();
      if (k === "e") game.interact();
      else if (k === " ") game.shove();
      else if (k === "f") game.toggleLight();
      else if (k === "r") game.reload();
      else if (k === "c") sneak = !sneak;
      else if (k === "tab" || k === "i") setPanel((p) => ({ ...p, inv: !p.inv, help: false }));
      else if (k === "h") setPanel((p) => ({ ...p, health: !p.health, help: false }));
      else if (k === "?" || k === "f1") setPanel((p) => ({ ...p, help: !p.help }));
      else if (k === "escape") { game.openContainer = -1; setPanel({ inv: false, health: false, help: false }); }
      else setPanel((p) => (p.help ? { ...p, help: false } : p));
    };
    const blur = () => { keys.clear(); mouse.left = mouse.right = false; };
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onKey);
    window.addEventListener("blur", blur);

    const el = box.current!;
    const onDown = (e: PointerEvent) => {
      const a = document.activeElement;
      if (a instanceof HTMLElement && a.classList.contains("chat-input")) a.blur();
      audio.resume();
      if (e.button === 0) mouse.left = true;
      if (e.button === 2) mouse.right = true;
      setPanel((p) => (p.help ? { ...p, help: false } : p));
    };
    const onUp = (e: PointerEvent) => { if (e.button === 0) mouse.left = false; if (e.button === 2) mouse.right = false; };
    const onMove = (e: PointerEvent) => { mouse.x = e.clientX; mouse.y = e.clientY; };
    const onWheel = (e: WheelEvent) => { e.preventDefault(); renderer?.setZoom(renderer.zoom * (e.deltaY > 0 ? 1.1 : 0.9)); };
    const noMenu = (e: Event) => e.preventDefault();
    el.addEventListener("pointerdown", onDown);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointermove", onMove);
    el.addEventListener("wheel", onWheel, { passive: false });
    el.addEventListener("contextmenu", noMenu);
    const ro = new ResizeObserver(() => renderer?.resize(el.clientWidth, el.clientHeight));
    ro.observe(el);

    void import("../render/render").then(({ Renderer }) => {
      if (dead) return;
      renderer = new Renderer(el, game);
      mouse.x = el.clientWidth / 2; mouse.y = el.clientHeight / 2;
      setLoading(false);
      let last = performance.now(), hudT = 0, savedAt = -1;
      const frame = (now: number) => {
        if (dead) return;
        raf = requestAnimationFrame(frame);
        const dt = Math.min(0.1, (now - last) / 1000);
        last = now;
        // Screen-relative movement: W goes up the screen, which is north-west in the world.
        const up = (keys.has("w") || keys.has("arrowup") ? 1 : 0) - (keys.has("s") || keys.has("arrowdown") ? 1 : 0);
        const right = (keys.has("d") || keys.has("arrowright") ? 1 : 0) - (keys.has("a") || keys.has("arrowleft") ? 1 : 0);
        const k = Math.SQRT1_2;
        const aim = renderer!.screenToGround(mouse.x, mouse.y);
        const inp: Input = {
          mx: (-up + right) * k, mz: (-up - right) * k, ax: aim.x, az: aim.z,
          run: keys.has("shift"), sneak, aim: mouse.right, attack: mouse.left,
        };
        game.update(dt, inp);
        renderer!.render(dt);
        audio.play(game.fx, game.p.x, game.p.z);
        audio.ambience(game.rain, 1 - game.daylight, game.p.sleeping);
        hudT -= dt;
        if (hudT <= 0) { hudT = 0.1; setHud(snapshot(game)); }
        if (!game.p.alive && savedAt < 0) { savedAt = game.time; saveBest(game.time / 60); }
      };
      raf = requestAnimationFrame(frame);
    });

    return () => {
      dead = true;
      cancelAnimationFrame(raf);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKey);
      window.removeEventListener("blur", blur);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerdown", onDown);
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("contextmenu", noMenu);
      ro.disconnect();
      renderer?.dispose();
      audio.dispose();
    };
  }, [seed]);

  const g = gameRef.current;
  const exit = () => { if (window.confirm("Leave the game? Your survivor will be lost.")) { leave(); history.replaceState(null, "", "/"); } };
  const act = (fn: (g: Game) => void) => () => { if (g) { fn(g); setHud(snapshot(g)); } };

  return (
    <div className="game-root da-root">
      <div ref={box} className="da-canvas" />
      {loading && <div className="loading-screen da-loading"><div className="spinner-chip" />Building the town…</div>}
      {hud && (
        <>
          <div className={`da-vignette ${hud.hp < 35 ? "da-low" : ""}`} />
          <header className="da-top">
            <div className="da-clock">
              <b>Day {hud.day}</b>
              <span>{hud.clock}</span>
            </div>
            <div className="da-top-actions">
              {isHost() && <button className="da-btn" onClick={(e) => { e.currentTarget.blur(); if (window.confirm("Return everyone to the lobby?")) returnToLobby(); }}>Lobby</button>}
              <button className="da-btn" onClick={(e) => { e.currentTarget.blur(); exit(); }}>Leave</button>
            </div>
          </header>

          <aside className="da-vitals">
            <Bar label="Health" v={hud.hp} tone={hud.hp < 35 ? "bad" : "hp"} />
            <Bar label="Endurance" v={hud.stamina} tone="sta" />
            <div className="da-moodles">
              {hud.status.map((s) => <span key={s.label} className={`da-moodle da-${s.tone}`}>{s.label}</span>)}
              {hud.sneaking && <span className="da-moodle da-info">Sneaking</span>}
              {hud.light && <span className="da-moodle da-info">Flashlight</span>}
            </div>
          </aside>

          <div className="da-weapon">
            <span className="da-label">Equipped</span>
            <b>{hud.weapon}</b>
            {hud.weaponInfo && <span className="da-sub">{hud.weaponInfo}</span>}
          </div>

          <ul className="da-log" aria-live="polite">
            {hud.log.map((l) => <li key={l.id} className={`da-${l.tone}`}>{l.text}</li>)}
          </ul>

          {hud.action && (
            <div className="da-action">
              <span>{hud.action.name}…</span>
              <i style={{ width: `${hud.action.pct * 100}%` }} />
            </div>
          )}
          {!hud.action && hud.prompt && hud.alive && !hud.sleeping && <div className="da-prompt"><kbd>E</kbd> {hud.prompt}</div>}

          {(panel.inv || hud.container) && hud.alive && (
            <div className="da-panels">
              {hud.container && (
                <section className="da-panel">
                  <h3>{hud.container.name}<button className="da-x" onClick={act((g) => { g.openContainer = -1; })} aria-label="Close">×</button></h3>
                  {hud.container.items.length === 0 && <p className="da-empty">Empty.</p>}
                  <ul>
                    {hud.container.items.map((it) => (
                      <li key={it.uid}>
                        <span className="da-name">{defOf(it).name}</span>
                        <span className="da-note">{itemNote(it)}</span>
                        <span className="da-w">{defOf(it).weight.toFixed(1)}</span>
                        <button onClick={act((g) => g.take(hud.container!.id, it.uid))}>Take</button>
                      </li>
                    ))}
                  </ul>
                  {hud.container.items.length > 1 && <button className="da-btn da-wide" onClick={act((g) => g.takeAll(hud.container!.id))}>Take all</button>}
                </section>
              )}
              <section className="da-panel">
                <h3>Inventory <span className={`da-weight ${hud.weight > hud.capacity ? "da-bad" : ""}`}>{hud.weight.toFixed(1)} / {hud.capacity} kg</span></h3>
                {hud.inv.length === 0 && <p className="da-empty">You carry nothing.</p>}
                <ul>
                  {hud.inv.map((it) => {
                    const eq = it.uid === hud.equipped, label = actionLabel(it, eq);
                    return (
                      <li key={it.uid} className={eq ? "da-eq" : ""}>
                        <span className="da-name">{defOf(it).name}{eq && " (equipped)"}</span>
                        <span className="da-note">{itemNote(it)}</span>
                        <span className="da-w">{defOf(it).weight.toFixed(1)}</span>
                        {label && <button onClick={act((g) => g.use(it.uid))}>{label}</button>}
                        <button className="da-drop" onClick={act((g) => g.drop(it.uid))} title={hud.container ? "Put it in the container" : "Drop it on the floor"}>{hud.container ? "Store" : "Drop"}</button>
                      </li>
                    );
                  })}
                </ul>
              </section>
            </div>
          )}

          {panel.health && hud.alive && (
            <section className="da-panel da-health">
              <h3>Health<button className="da-x" onClick={() => setPanel((p) => ({ ...p, health: false }))} aria-label="Close">×</button></h3>
              <Bar label="Health" v={hud.hp} tone="hp" />
              <Bar label="Hunger" v={100 - hud.hunger} tone="food" />
              <Bar label="Thirst" v={100 - hud.thirst} tone="water" />
              <Bar label="Rest" v={100 - hud.fatigue} tone="sta" />
              <h4>Injuries</h4>
              {hud.wounds.length === 0 && <p className="da-empty">No injuries.</p>}
              <ul>
                {hud.wounds.map((w) => (
                  <li key={w.id}>
                    <span className="da-name">{w.kind[0].toUpperCase() + w.kind.slice(1)}: {w.part}</span>
                    <span className={w.bleeding && !w.bandaged ? "da-bad" : "da-note"}>{w.bandaged ? (w.bleeding ? "bandaged, seeping" : "bandaged") : w.bleeding ? "bleeding" : "open"}</span>
                  </li>
                ))}
              </ul>
              {hud.infected && <p className="da-bad">You don't feel well at all.</p>}
            </section>
          )}

          {hud.sleeping && <div className="da-sleep"><b>Sleeping…</b><span>Day {hud.day}, {hud.clock}</span></div>}

          {panel.help && hud.alive && (
            <div className="da-help" role="dialog" aria-label="Controls">
              <h3>Dead Acre</h3>
              <p>Find food, water and a weapon. Don't get bitten.</p>
              <dl>
                <dt>WASD</dt><dd>Move (Shift run, C sneak)</dd>
                <dt>Left click</dt><dd>Attack toward the cursor</dd>
                <dt>Right click</dt><dd>Hold to aim</dd>
                <dt>Space</dt><dd>Shove</dd>
                <dt>E</dt><dd>Doors, containers, sinks, beds</dd>
                <dt>Tab / I</dt><dd>Inventory</dd>
                <dt>H</dt><dd>Health and injuries</dd>
                <dt>F / R</dt><dd>Flashlight / reload</dd>
                <dt>Wheel</dt><dd>Zoom</dd>
              </dl>
              <p className="da-sub">Press any key to start. ? shows this again.</p>
            </div>
          )}

          {!hud.alive && (
            <div className="da-death">
              <div className="da-death-card">
                <h2>You died</h2>
                <p className="da-cause">{hud.cause}</p>
                <p>You survived <b>{Math.floor(hud.hours / 24)} days, {Math.floor(hud.hours % 24)} hours</b> and put down <b>{hud.kills}</b> {hud.kills === 1 ? "zombie" : "zombies"}.</p>
                <div className="da-death-actions">
                  <button className="btn-primary" onClick={onRestart}>New survivor</button>
                  <button className="btn-ghost" onClick={() => { leave(); history.replaceState(null, "", "/"); }}>Leave</button>
                </div>
              </div>
            </div>
          )}
          <ChatBox variant="game" />
        </>
      )}
    </div>
  );
}

function Bar({ label, v, tone }: { label: string; v: number; tone: string }) {
  return (
    <div className="da-bar">
      <span className="da-label">{label}</span>
      <div className="da-track" role="progressbar" aria-label={label} aria-valuenow={Math.round(v)} aria-valuemin={0} aria-valuemax={100}>
        <i className={`da-fill da-fill-${tone}`} style={{ width: `${Math.max(0, Math.min(100, v))}%` }} />
      </div>
    </div>
  );
}
