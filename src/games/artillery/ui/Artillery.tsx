import { useEffect, useMemo, useReducer, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { leave } from "../../../multiplayer/party";
import { useApp } from "../../../stores/app";
import { botCount, buildRoster, matchOptions, MAX_BOTS, SOUND_COOLDOWN, SUDDEN_DEATH, TIMES, WEATHERS, type ArtilleryState, type LobbySettings } from "..";
import { AI_LEVELS } from "../core/ai";
import type { Look } from "../core/character";
import { CLASS_IDS, CLASSES, type ClassId } from "../core/classes";
import type { CustomMap } from "../core/custommap";
import { MAP_IDS, MAPS } from "../core/maps";
import { MODE_IDS, MODES, TEAM_COLORS, TEAM_NAMES } from "../core/modes";
import type { MatchOptions, MatchPlayer } from "../core/match";
import { ARMOR_COLORS, GRAVES, HELMETS, KITS, VICTORY_LINES } from "../core/social";
import Battlefield, { type Controls } from "./Battlefield";
import { sendAction, useSelfId } from "./hostBridge";
import MapEditor from "./MapEditor";
import { cachedMap, cacheMap, onMapCached } from "./mapStore";
import { label as soundLabel, loadTaunt, saveTaunt, SOUNDS, type Taunt } from "./soundboard";
import TouchControls from "./TouchControls";
import { setVoiceOn, voiceOn } from "./voice";

type Practice = { seed: number; players: MatchPlayer[]; options: MatchOptions; custom: CustomMap | null };
const LOOK_KEY = "artillery:look";
const loadLook = (): Look => { try { const l = JSON.parse(localStorage.getItem(LOOK_KEY) ?? "null"); if (l && typeof l === "object") return { helmet: 0, color: 0, grave: 0, kit: 2, line: 0, ...l }; } catch { /* none */ } return { helmet: 0, color: 0, grave: 0, kit: 2, line: 0 }; };
const coarse = () => typeof matchMedia !== "undefined" && matchMedia("(pointer: coarse)").matches;
const WEATHER_LABEL: Record<string, string> = { clear: "☀️ Clear", rain: "🌧️ Rain", storm: "⛈️ Storm", fog: "🌫️ Fog", random: "🎲 Random" };
const TIME_LABEL: Record<string, string> = { day: "🌞 Day", dusk: "🌇 Dusk", night: "🌙 Night" };

/** Host-bound screen: reads the state the host published, renders it, sends intents. Never mutates state. */
export default function Artillery() {
  const state = useApp((s) => s.gameState as ArtilleryState | null);
  const selfId = useSelfId();
  const stage = state?.stage;
  const [practice, setPractice] = useState<Practice | null>(null);
  const [editor, setEditor] = useState(false);
  const [, bump] = useReducer((x: number) => x + 1, 0);
  const section = useRef<HTMLElement>(null);
  const controls = useRef<Controls | null>(null);
  const [full, setFull] = useState(false);
  const [pseudoFull, setPseudoFull] = useState(false);
  const [touch, setTouch] = useState(coarse);
  const [menu, setMenu] = useState<"none" | "settings" | "sounds">("none");
  const [look, setLookState] = useState<Look>(loadLook);
  const [taunt, setTauntState] = useState<Taunt>(loadTaunt);
  const [tauntUntil, setTauntUntil] = useState(0);
  const [soundReady, setSoundReady] = useState(0); // Date.now() when the soundboard cools down
  const [, tickSb] = useReducer((x: number) => x + 1, 0);
  useEffect(() => { if (soundReady <= Date.now()) return; const t = setInterval(tickSb, 500); const e = setTimeout(() => clearInterval(t), soundReady - Date.now() + 100); return () => { clearInterval(t); clearTimeout(e); }; }, [soundReady]);
  useEffect(() => { // B toggles the soundboard
    const k = (e: KeyboardEvent) => { const tag = (e.target as HTMLElement | null)?.tagName; if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return; if (e.key.toLowerCase() === "b") setMenu((m) => (m === "sounds" ? "none" : "sounds")); };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, []);
  const lastEv = useRef(-1);
  useEffect(() => { // my soldier got a kill or died: open the taunt bar for a few seconds
    const m = state?.match;
    if (!m || !selfId) return;
    const mineIds = new Set(m.chars.filter((c) => c.owner === selfId).map((c) => c.id));
    for (const e of m.events) {
      if (e.n <= lastEv.current) continue;
      if (lastEv.current >= 0 && e.t === "death" && e.cause !== "left" && ((e.id && mineIds.has(e.id)) || (e.by && mineIds.has(e.by) && e.by !== e.id))) setTauntUntil(Date.now() + 6000);
    }
    lastEv.current = Math.max(lastEv.current, ...m.events.map((e) => e.n), 0);
  }, [state?.match, selfId]);
  useEffect(() => { if (tauntUntil <= Date.now()) return; const t = setTimeout(() => setTauntUntil(0), tauntUntil - Date.now()); return () => clearTimeout(t); }, [tauntUntil]);

  useEffect(() => onMapCached(bump), []);
  useEffect(() => { const f = () => setFull(!!document.fullscreenElement); document.addEventListener("fullscreenchange", f); return () => document.removeEventListener("fullscreenchange", f); }, []);

  // Join the lobby (host de-duplicates) and send our loadout. Re-send while in the lobby so a late/missed JOIN still lands.
  useEffect(() => {
    if (!state || stage !== "lobby") return;
    const join = () => { sendAction({ t: "JOIN", id: selfId ?? undefined }); sendAction({ t: "PICK", look, taunt }); };
    join();
    const t = setInterval(join, 3000);
    return () => clearInterval(t);
  }, [stage, selfId, !!state]); // eslint-disable-line react-hooks/exhaustive-deps

  // Custom map in play but not downloaded yet: ask the host for it.
  const need = state?.stage === "play" && state.activeCustom && !cachedMap(state.activeCustom) ? state.activeCustom : null;
  useEffect(() => {
    if (!need) return;
    sendAction({ t: "NEEDMAP" });
    const t = setInterval(() => sendAction({ t: "NEEDMAP" }), 3000);
    return () => clearInterval(t);
  }, [need]);

  if (!state) return null;
  const setLook = (l: Look) => { setLookState(l); try { localStorage.setItem(LOOK_KEY, JSON.stringify(l)); } catch { /* blocked */ } sendAction({ t: "PICK", look: l }); };
  const setTaunt = (t: Taunt) => { setTauntState(t); saveTaunt(t); sendAction({ t: "PICK", taunt: t }); };
  const exit = () => { leave(); history.replaceState(null, "", "/"); };
  const toggleFull = () => {
    const el = section.current;
    if (!el) return;
    if (document.fullscreenElement) { void document.exitFullscreen().catch(() => {}); return; }
    if (el.requestFullscreen) {
      el.requestFullscreen().then(() => (screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> })?.lock?.("landscape").catch(() => {})).catch(() => setPseudoFull((v) => !v));
    } else setPseudoFull((v) => !v); // iPhone Safari: no Fullscreen API
  };

  const inGame = !!practice || (state.stage === "play" && !!state.match);
  const me = state.match?.chars.filter((c) => c.owner === selfId) ?? [];
  void me;
  const canSound = SOUNDS.length > 0;
  const cooldown = Math.max(0, Math.ceil((soundReady - Date.now()) / 1000));
  const playSb = (n: string) => { if (cooldown > 0) return; controls.current?.sound(n); setSoundReady(Date.now() + SOUND_COOLDOWN); setTauntUntil(0); };

  let body: ReactNode;
  if (editor) {
    body = (
      <MapEditor
        onClose={() => setEditor(false)}
        canUse={!!selfId && selfId === state.hostId}
        onUse={(m) => { cacheMap(m); sendAction({ t: "CUSTOM_MAP", map: m }); setEditor(false); }}
        onTest={(m) => {
          const seed = Math.floor(Math.random() * 2 ** 31);
          const players = buildRoster([0, 1].map((i) => ({ owner: "local", name: `Player ${i + 1}`, pick: { cls: CLASS_IDS[i * 3], team: i, look } })), { ...state.settings, map: "custom", bots: 0 }, seed);
          setEditor(false);
          setPractice({ seed, players, options: matchOptions({ ...state.settings, map: "custom" }, seed, m), custom: m });
        }}
      />
    );
  } else if (practice) {
    body = <Battlefield mode="local" seed={practice.seed} players={practice.players} options={practice.options} custom={practice.custom} controlsRef={controls} />;
  } else if (state.stage === "lobby" || !state.match) {
    body = <Lobby state={state} selfId={selfId} look={look} setLook={setLook} taunt={taunt} setTaunt={setTaunt} onEditor={() => setEditor(true)} onPractice={setPractice} />;
  } else if (need) {
    body = <div style={{ height: "100%", display: "grid", placeItems: "center", background: "#141814", color: "#fff", fontFamily: "system-ui" }}>📥 Downloading the custom map…</div>;
  } else {
    body = <Battlefield key={state.seed} mode="net" seed={state.seed} map={state.match.map} gameMode={state.match.mode} snapshot={state.match} selfId={selfId} send={sendAction} custom={cachedMap(state.activeCustom)} controlsRef={controls} />;
  }

  const ghost: CSSProperties = { padding: "6px 10px", minWidth: 36 };
  return (
    <section ref={section} style={pseudoFull ? { position: "fixed", inset: 0, zIndex: 1000, height: "100dvh", background: "#000" } : { position: "relative", width: "100%", height: "100vh" }}>
      {body}
      {inGame && touch && <TouchControls controls={controls} />}
      <div style={{ position: "absolute", top: 8, right: 8, display: "flex", gap: 6, zIndex: 10 }}>
        {inGame && canSound && <button className="btn-ghost" style={ghost} title="Soundboard (B)" onClick={() => setMenu(menu === "sounds" ? "none" : "sounds")}>🔊{cooldown > 0 ? ` ${cooldown}s` : ""}</button>}
        {inGame && <button className="btn-ghost" style={ghost} title="Settings" onClick={() => setMenu(menu === "settings" ? "none" : "settings")}>⚙</button>}
        <button className="btn-ghost" style={ghost} title="Fullscreen" onClick={toggleFull}>{full || pseudoFull ? "🗗" : "⛶"}</button>
        {practice && <button className="btn-ghost" onClick={() => setPractice(null)}>Lobby</button>}
        <button onClick={exit} className="btn-ghost">Leave</button>
      </div>
      {inGame && tauntUntil > Date.now() && cooldown === 0 && SOUNDS.length > 0 && (
        <div style={{ position: "absolute", left: "50%", bottom: 150, transform: "translateX(-50%)", zIndex: 9, display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap", justifyContent: "center", maxWidth: "90%", padding: "8px 10px", borderRadius: 12, background: "rgba(14,18,16,0.85)", color: "#fff", fontFamily: "system-ui", border: "1px solid rgba(255,216,77,0.5)" }}>
          <b style={{ color: "#ffd84d" }}>😈 Taunt!</b>
          {SOUNDS.slice(0, 12).map((n) => <button key={n} className="btn-ghost" style={{ padding: "4px 8px" }} onClick={() => playSb(n)}>{soundLabel(n)}</button>)}
        </div>
      )}
      {menu === "settings" && inGame && (
        <Pop onClose={() => setMenu("none")} title="Settings">
          <Toggle label="🗣️ Voice lines" value={voiceOn()} onChange={(v) => { setVoiceOn(v); bump(); }} />
          <Toggle label="📱 Touch controls" value={touch} onChange={setTouch} />
          <div style={{ fontSize: 12, opacity: 0.7, marginTop: 6 }}>Sound volume follows the hub volume. Press H in game for controls.</div>
        </Pop>
      )}
      {menu === "sounds" && canSound && inGame && (
        <Pop onClose={() => setMenu("none")} title={cooldown > 0 ? `🔊 Soundboard · ready in ${cooldown}s` : "🔊 Soundboard · plays for everyone"}>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(120px, 1fr))", gap: 6, maxHeight: 280, overflow: "auto" }}>
            {SOUNDS.map((s) => <button key={s} className="btn-ghost" disabled={cooldown > 0} onClick={() => playSb(s)} style={{ textAlign: "left", opacity: cooldown > 0 ? 0.45 : 1 }}>{soundLabel(s)}</button>)}
          </div>
          <div style={{ fontSize: 11, opacity: 0.65, marginTop: 8 }}>One sound every {SOUND_COOLDOWN / 1000} s. Press B to open / close.</div>
          <div>
          </div>
        </Pop>
      )}
    </section>
  );
}

function Pop({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <div style={{ position: "absolute", top: 48, right: 8, width: 300, zIndex: 11, background: "rgba(14,18,16,0.92)", color: "#fff", borderRadius: 12, padding: 14, border: "1px solid rgba(255,255,255,0.12)", fontFamily: "system-ui, sans-serif" }}>
      <div style={{ display: "flex", alignItems: "center", marginBottom: 10 }}><b>{title}</b><button className="btn-ghost" style={{ marginLeft: "auto", padding: "2px 8px" }} onClick={onClose}>✕</button></div>
      {children}
    </div>
  );
}
function Toggle({ label, value, onChange }: { label: string; value: boolean; onChange: (v: boolean) => void }) {
  return (
    <label style={{ display: "flex", alignItems: "center", gap: 8, padding: "6px 0", cursor: "pointer" }}>
      <input type="checkbox" checked={value} onChange={(e) => onChange(e.target.checked)} /> {label}
    </label>
  );
}

/* ---------------- lobby ---------------- */

const panel: CSSProperties = { background: "rgba(10,14,12,0.72)", border: "1px solid rgba(255,255,255,0.08)", borderRadius: 14, padding: 16, backdropFilter: "blur(6px)" };
const h3: CSSProperties = { margin: "0 0 10px", fontSize: 13, letterSpacing: 2, textTransform: "uppercase", color: "#c9d6a3" };

function Card({ selected, onClick, children, style }: { selected?: boolean; onClick?: () => void; children: ReactNode; style?: CSSProperties }) {
  return (
    <button
      onClick={onClick}
      style={{
        textAlign: "left", cursor: "pointer", color: "#fff", borderRadius: 10, padding: "10px 12px", font: "inherit",
        background: selected ? "linear-gradient(135deg,rgba(255,225,77,0.28),rgba(255,160,40,0.18))" : "rgba(255,255,255,0.05)",
        border: selected ? "2px solid #ffe14d" : "2px solid transparent", ...style,
      }}
    >
      {children}
    </button>
  );
}
/** How a player's connection to the host travels: only "Relay" uses TURN data. */
const LINKS: Record<string, { icon: string; text: string; color: string; tip: string }> = {
  host: { icon: "👑", text: "Host", color: "#ffd84d", tip: "Runs the match" },
  local: { icon: "🏠", text: "Same network", color: "#7ee08a", tip: "Connected directly on the same network" },
  direct: { icon: "🟢", text: "Direct", color: "#7ee08a", tip: "Connected directly over the internet: uses no TURN data" },
  relay: { icon: "🟡", text: "Relay (TURN)", color: "#ffcf5a", tip: "Their network blocks direct connections, so the connection goes through the TURN server and uses its data allowance" },
  connecting: { icon: "⚪", text: "Checking…", color: "#aaa", tip: "Connection type not known yet" },
};
function LinkBadge({ kind }: { kind: string }) {
  const l = LINKS[kind] ?? LINKS.connecting;
  return <span title={l.tip} style={{ marginLeft: "auto", fontSize: 12, fontWeight: 700, color: l.color, whiteSpace: "nowrap" }}>{l.icon} {l.text}</span>;
}

function Pills<T extends string | number>({ value, options, label, onPick, locked }: { value: T; options: readonly T[]; label: (v: T) => string; onPick: (v: T) => void; locked?: (v: T) => boolean }) {
  return <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>{options.map((o) => <Card key={String(o)} selected={o === value} onClick={() => onPick(o)} style={{ padding: "6px 10px", fontSize: 12, ...(locked?.(o) ? { opacity: 0.55, cursor: "not-allowed" } : {}) }}>{label(o)}</Card>)}</div>;
}

function Lobby({ state, selfId, look, setLook, taunt, setTaunt, onEditor, onPractice }: {
  state: ArtilleryState; selfId: string | null; look: Look; setLook: (l: Look) => void; taunt: Taunt; setTaunt: (t: Taunt) => void; onEditor: () => void; onPractice: (p: Practice) => void;
}) {
  const joined = selfId ? state.lobby.includes(selfId) : state.lobby.length > 0;
  const s = state.settings;
  const mode = MODES[s.mode];
  const myPick = (selfId && state.picks[selfId]) || { cls: "operator" as ClassId, team: 0 };
  const [hover, setHover] = useState<ClassId | null>(null);
  const [seats, setSeats] = useState(2);
  const shown = CLASSES[hover ?? myPick.cls];
  const isHost = !!selfId && selfId === state.hostId;
  /** Only the host changes settings; everyone may pick the Random map / weather. */
  const allowed = (p: Partial<LobbySettings>) => isHost || Object.entries(p).every(([k, v]) => (k === "map" || k === "weather") && v === "random");
  const set = (p: Partial<LobbySettings>) => { if (allowed(p)) sendAction({ t: "SETTINGS", ...p }); };
  const lock = (p: Partial<LobbySettings>): CSSProperties => (allowed(p) ? {} : { opacity: 0.55, cursor: "not-allowed" });
  const humans = state.lobby.length;
  const bots = botCount(s, humans);
  const custom = state.customMap ? cachedMap(state.customMap.hash) : null;
  const canStart = joined && humans + bots >= 2 && (s.map !== "custom" || !!state.customMap);
  const theme = MAPS[s.map === "random" ? "valley" : s.map === "custom" ? state.customMap?.theme ?? "valley" : s.map];

  const practice = () => {
    const seed = Math.floor(Math.random() * 2 ** 31);
    const local = Array.from({ length: seats }, (_, i) => ({
      owner: "local", name: `Player ${i + 1}`,
      pick: { cls: i === 0 ? myPick.cls : CLASS_IDS[Math.floor(Math.random() * CLASS_IDS.length)], team: i % 2, look: i === 0 ? look : undefined },
    }));
    const players = buildRoster(local, s, seed);
    if (players.length < 2) return;
    const useCustom = s.map === "custom" ? custom : null;
    onPractice({ seed, players, options: matchOptions(useCustom ? s : { ...s, map: s.map === "custom" ? "random" : s.map }, seed, useCustom), custom: useCustom });
  };
  const hotseatOk = useMemo(() => seats + botCount(s, seats) >= 2, [seats, s]);

  return (
    <div style={{ height: "100%", overflow: "auto", background: `linear-gradient(180deg, ${theme.sky[0]} 0%, ${theme.sky[1]} 45%, #1b1f1a 100%)`, fontFamily: "system-ui, sans-serif", color: "#fff" }}>
      <div style={{ maxWidth: 1180, margin: "0 auto", padding: "20px 16px 40px" }}>
        <div style={{ display: "flex", alignItems: "baseline", gap: 14, marginBottom: 14, flexWrap: "wrap" }}>
          <h1 style={{ margin: 0, fontFamily: 'Impact, "Arial Black", sans-serif', fontSize: 44, letterSpacing: 2, color: "#ffe14d", textShadow: "0 3px 0 #2a1408, 0 0 20px rgba(0,0,0,0.4)" }}>ARTILLERY</h1>
          <span style={{ opacity: 0.85 }}>{isHost ? "You're the host: pick the mode, battlefield and options." : "The host picks the settings (you can still choose 🎲 Random). Pick your operative and loadout."}</span>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(340px, 1fr))", gap: 14 }}>
          <div style={{ display: "grid", gap: 14, alignContent: "start" }}>
            <div style={panel}>
              <h3 style={h3}>Game mode</h3>
              <div style={{ display: "grid", gap: 8 }}>
                {MODE_IDS.map((id) => (
                  <Card key={id} selected={s.mode === id} onClick={() => set({ mode: id })} style={lock({ mode: id })}>
                    <div style={{ fontWeight: 700 }}>{MODES[id].emoji} {MODES[id].name}</div>
                    <div style={{ fontSize: 12, opacity: 0.8 }}>{MODES[id].blurb}</div>
                  </Card>
                ))}
              </div>
            </div>

            <div style={panel}>
              <h3 style={h3}>Battlefield</h3>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(96px, 1fr))", gap: 8 }}>
                <Card selected={s.map === "random"} onClick={() => set({ map: "random" })} style={{ background: s.map === "random" ? undefined : "linear-gradient(135deg,#444,#222)" }}>
                  <div style={{ fontSize: 22 }}>🎲</div><div style={{ fontWeight: 700, fontSize: 13 }}>Random</div>
                </Card>
                {MAP_IDS.map((id) => {
                  const m = MAPS[id];
                  return (
                    <Card key={id} selected={s.map === id} onClick={() => set({ map: id })} style={{ ...lock({ map: id }), background: `linear-gradient(180deg, ${m.sky[1]} 0%, ${m.sky[2]} 55%, ${m.mountains[1]} 56%, rgb(${m.palette.soil2.join(",")}) 100%)` }}>
                      <div style={{ fontSize: 22 }}>{m.emoji}</div><div style={{ fontWeight: 700, fontSize: 13, textShadow: "0 1px 2px #000" }}>{m.name}</div>
                    </Card>
                  );
                })}
                {state.customMap && (
                  <Card selected={s.map === "custom"} onClick={() => set({ map: "custom" })} style={{ ...lock({ map: "custom" }), background: s.map === "custom" ? undefined : "linear-gradient(135deg,#3a2f5a,#1f1a30)" }}>
                    <div style={{ fontSize: 22 }}>🗺️</div><div style={{ fontWeight: 700, fontSize: 13 }}>{state.customMap.name}</div>
                    <div style={{ fontSize: 10, opacity: 0.7 }}>by {state.customMap.by}</div>
                  </Card>
                )}
                <Card onClick={onEditor} style={{ background: "linear-gradient(135deg,#2f5a3a,#1a301f)" }}>
                  <div style={{ fontSize: 22 }}>✏️</div><div style={{ fontWeight: 700, fontSize: 13 }}>Map Creator</div>
                </Card>
              </div>
              <div style={{ fontSize: 12, opacity: 0.8, marginTop: 8 }}>{s.map === "random" ? "A random battlefield each match." : s.map === "custom" ? `Custom map “${state.customMap?.name ?? "?"}”.` : MAPS[s.map].blurb}</div>
            </div>

            <div style={panel}>
              <h3 style={h3}>Battle options</h3>
              <div style={{ display: "grid", gap: 10 }}>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <Card selected={s.hazards} onClick={() => set({ hazards: !s.hazards })} style={{ padding: "6px 10px", fontSize: 12, ...lock({ hazards: true }) }}>💣 Mines & barrels {s.hazards ? "ON" : "OFF"}</Card>
                  <Card selected={s.drops} onClick={() => set({ drops: !s.drops })} style={{ padding: "6px 10px", fontSize: 12, ...lock({ drops: true }) }}>📦 Supply drops {s.drops ? "ON" : "OFF"}</Card>
                </div>
                <div><div style={{ fontSize: 12, opacity: 0.8, marginBottom: 4 }}>☠ Sudden death</div><Pills value={s.suddenDeath} options={SUDDEN_DEATH} label={(v) => (v ? `After ${v} rounds` : "Off")} onPick={(v) => set({ suddenDeath: v })} locked={() => !isHost} /></div>
                <div><div style={{ fontSize: 12, opacity: 0.8, marginBottom: 4 }}>Weather (rain = thicker air, storm = gusts + lightning, fog = shorter aim guide)</div><Pills value={s.weather} options={[...WEATHERS, "random"] as const} label={(v) => WEATHER_LABEL[v]} onPick={(v) => set({ weather: v })} locked={(v) => !isHost && v !== "random"} /></div>
                <div><div style={{ fontSize: 12, opacity: 0.8, marginBottom: 4 }}>Time of day</div><Pills value={s.time} options={TIMES} label={(v) => TIME_LABEL[v]} onPick={(v) => set({ time: v })} locked={() => !isHost} /></div>
              </div>
            </div>

            <div style={panel}>
              <h3 style={h3}>AI opponents {mode.coop ? "(required in Co-op)" : "(optional)"}</h3>
              <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                <button className="btn-ghost" disabled={!isHost || s.bots <= 0} onClick={() => set({ bots: s.bots - 1 })}>−</button>
                <span style={{ minWidth: 90, textAlign: "center", fontWeight: 700 }}>{s.bots === 0 ? "No AI" : `${s.bots} bot${s.bots > 1 ? "s" : ""}`}</span>
                <button className="btn-ghost" disabled={!isHost || s.bots >= MAX_BOTS} onClick={() => set({ bots: s.bots + 1 })}>+</button>
                <div style={{ marginLeft: "auto" }}><Pills value={s.ai} options={AI_LEVELS} label={(l) => l[0].toUpperCase() + l.slice(1)} onPick={(l) => set({ ai: l })} locked={() => !isHost} /></div>
              </div>
              {mode.coop && <div style={{ fontSize: 12, opacity: 0.8, marginTop: 8 }}>Co-op always fields at least one more bot than there are players ({bots} this match).</div>}
            </div>
          </div>

          <div style={{ display: "grid", gap: 14, alignContent: "start" }}>
            <div style={panel}>
              <h3 style={h3}>Choose your operative</h3>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(4, minmax(0,1fr))", gap: 8 }}>
                {CLASS_IDS.map((id) => {
                  const c = CLASSES[id];
                  return (
                    <Card key={id} selected={myPick.cls === id} onClick={() => sendAction({ t: "PICK", cls: id })} style={{ textAlign: "center", padding: "12px 6px" }}>
                      <div onMouseEnter={() => setHover(id)} onMouseLeave={() => setHover(null)}>
                        <div style={{ fontSize: 30, lineHeight: 1.1 }}>{c.emoji}</div>
                        <div style={{ fontWeight: 800, marginTop: 4 }}>{c.name}</div>
                        <div style={{ fontSize: 11, opacity: 0.75, marginTop: 2, minHeight: 28 }}>{c.role}</div>
                      </div>
                    </Card>
                  );
                })}
              </div>
              <div style={{ marginTop: 12, padding: 12, borderRadius: 10, background: "rgba(255,255,255,0.06)", display: "grid", gridTemplateColumns: "auto 1fr", gap: "6px 12px", alignItems: "start" }}>
                <div style={{ fontSize: 44, gridRow: "span 3" }}>{shown.emoji}</div>
                <div style={{ fontWeight: 800, fontSize: 18 }}>{shown.name} <span style={{ fontWeight: 400, fontSize: 13, opacity: 0.75 }}>— {shown.role}</span></div>
                <div style={{ fontSize: 13 }}><b style={{ color: "#9fe3a0" }}>Passive:</b> {shown.passive}</div>
                <div style={{ fontSize: 13 }}><b style={{ color: "#c79bff" }}>Ultimate · {shown.ultName}:</b> {shown.ultText}</div>
              </div>
              {mode.teams && !mode.coop && (
                <div style={{ display: "flex", gap: 8, marginTop: 12, alignItems: "center" }}>
                  <span style={{ fontSize: 13, opacity: 0.85 }}>Your squad:</span>
                  {[0, 1].map((t) => (
                    <Card key={t} selected={myPick.team === t} onClick={() => sendAction({ t: "TEAM", team: t })} style={{ padding: "6px 14px" }}>
                      <span style={{ color: TEAM_COLORS[t], fontWeight: 800 }}>■</span> {TEAM_NAMES[t]}
                    </Card>
                  ))}
                </div>
              )}
            </div>

            <div style={panel}>
              <h3 style={h3}>Loadout & looks</h3>
              <div style={{ display: "grid", gap: 10 }}>
                <div><div style={{ fontSize: 12, opacity: 0.8, marginBottom: 4 }}>Utility kit (doesn't end your turn)</div><Pills value={look.kit} options={[0, 1, 2]} label={(v) => KITS[v]} onPick={(v) => setLook({ ...look, kit: v })} /></div>
                <div><div style={{ fontSize: 12, opacity: 0.8, marginBottom: 4 }}>Helmet</div><Pills value={look.helmet} options={[0, 1, 2, 3, 4, 5]} label={(v) => HELMETS[v]} onPick={(v) => setLook({ ...look, helmet: v })} /></div>
                <div>
                  <div style={{ fontSize: 12, opacity: 0.8, marginBottom: 4 }}>Armour colour</div>
                  <div style={{ display: "flex", gap: 6 }}>{ARMOR_COLORS.map((c, i) => <button key={c} onClick={() => setLook({ ...look, color: i })} title={i === 0 ? "Class colour" : c} style={{ width: 28, height: 28, borderRadius: 14, background: i === 0 ? `conic-gradient(${ARMOR_COLORS.join(",")})` : c, border: look.color === i ? "3px solid #ffe14d" : "2px solid rgba(255,255,255,0.3)", cursor: "pointer" }} />)}</div>
                </div>
                <div><div style={{ fontSize: 12, opacity: 0.8, marginBottom: 4 }}>Gravestone</div><Pills value={look.grave} options={[0, 1, 2, 3]} label={(v) => GRAVES[v]} onPick={(v) => setLook({ ...look, grave: v })} /></div>
                {SOUNDS.length > 0 && (["kill", "death"] as const).map((k) => (
                  <label key={k} style={{ fontSize: 12, display: "flex", gap: 8, alignItems: "center" }}>
                    <span style={{ opacity: 0.8, minWidth: 110 }}>{k === "kill" ? "😈 Kill taunt sound" : "💀 Death sound"}</span>
                    <select value={taunt[k] ?? ""} onChange={(e) => setTaunt({ ...taunt, [k]: e.target.value || undefined })} style={{ background: "#222", color: "#fff", borderRadius: 6, padding: "4px 6px", border: "1px solid #555" }}>
                      <option value="">None</option>
                      {SOUNDS.map((n) => <option key={n} value={n}>{soundLabel(n)}</option>)}
                    </select>
                  </label>
                ))}
                {SOUNDS.length === 0 && <div style={{ fontSize: 11, opacity: 0.6 }}>Add audio files to src/games/artillery/soundboard to unlock kill / death taunt sounds.</div>}
                <div><div style={{ fontSize: 12, opacity: 0.8, marginBottom: 4 }}>Victory line</div><Pills value={look.line} options={[0, 1, 2, 3, 4, 5]} label={(v) => VICTORY_LINES[v]} onPick={(v) => setLook({ ...look, line: v })} /></div>
              </div>
            </div>

            <div style={panel}>
              <h3 style={h3}>Roster · {humans} player{humans === 1 ? "" : "s"}{bots ? ` + ${bots} AI` : ""}</h3>
              <div style={{ display: "grid", gap: 6 }}>
                {state.lobby.map((id) => {
                  const p = state.picks[id] ?? { cls: "operator", team: 0 };
                  const team = mode.coop ? 0 : p.team;
                  return (
                    <div key={id} style={{ display: "flex", alignItems: "center", gap: 10, padding: "6px 10px", borderRadius: 8, background: "rgba(255,255,255,0.05)" }}>
                      <span style={{ fontSize: 20 }}>{CLASSES[p.cls].emoji}</span>
                      <span style={{ fontWeight: 700 }}>{state.names[id] ?? "Player"}{id === selfId ? " (you)" : ""}</span>
                      <span style={{ opacity: 0.7, fontSize: 13 }}>{CLASSES[p.cls].name}</span>
                      <LinkBadge kind={id === state.hostId ? "host" : state.links?.[id] ?? "connecting"} />
                      {mode.teams && <span style={{ color: TEAM_COLORS[team], fontWeight: 700, fontSize: 13 }}>{TEAM_NAMES[team]}</span>}
                    </div>
                  );
                })}
                {bots > 0 && <div style={{ padding: "6px 10px", borderRadius: 8, background: "rgba(255,255,255,0.03)", opacity: 0.8, fontSize: 13 }}>🤖 {bots} AI opponent{bots > 1 ? "s" : ""} ({s.ai}) with random operatives</div>}
              </div>
              <div style={{ display: "flex", gap: 10, alignItems: "center", marginTop: 14, flexWrap: "wrap" }}>
                <button className="btn" disabled={!canStart} onClick={() => sendAction({ t: "START" })} style={{ padding: "12px 26px", fontSize: 17, fontWeight: 800 }}>
                  {!joined ? "Joining…" : canStart ? `Start ${mode.name}` : "Need 2+ soldiers"}
                </button>
                {!canStart && joined && <span style={{ fontSize: 12, opacity: 0.85 }}>Invite a friend or add AI opponents.</span>}
              </div>
              <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 12, paddingTop: 12, borderTop: "1px solid rgba(255,255,255,0.08)", flexWrap: "wrap" }}>
                <span style={{ fontSize: 13, opacity: 0.85 }}>Hot-seat on this screen:</span>
                <button className="btn-ghost" disabled={seats <= 1} onClick={() => setSeats(seats - 1)}>−</button>
                <span style={{ minWidth: 70, textAlign: "center" }}>{seats} player{seats > 1 ? "s" : ""}</span>
                <button className="btn-ghost" disabled={seats >= 4} onClick={() => setSeats(seats + 1)}>+</button>
                <button className="btn-ghost" disabled={!hotseatOk} onClick={practice}>Play hot-seat</button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
