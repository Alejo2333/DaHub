import { lazy } from "react";
import { isRec } from "../../multiplayer/guards";
import type { GameModule, GameNet } from "../../types/game";
import { CONFIG } from "./config";
import { isAiLevel, type AiLevel } from "./core/ai";
import { CLASSES, isClassId, type ClassId } from "./core/classes";
import { isMapId, MAP_IDS, type MapId } from "./core/maps";
import { isModeId, MODES, type ModeId } from "./core/modes";
import { isWeaponId, type WeaponId } from "./core/weapons";
import { botClass, Match, type MatchOptions, type MatchPlayer, type MatchSnapshot, type PlayerInput, type TimeOfDay, type WeatherId } from "./core/match";
import { isLook, type Look } from "./core/character";
import { mulberry32 } from "./core/rng";
import { decodeMask, hashMask, isCustomMap, terrainFromCustom, type CustomMap } from "./core/custommap";
import { cacheMap } from "./ui/mapStore";
import { linkTypes, type LinkType } from "../../multiplayer/party";

/**
 * Artillery: 2D turn-based artillery game on destructible terrain.
 * The HOST runs the one real Match (core/match.ts) at 60 Hz and publishes snapshots (~20 Hz). Clients only send intents
 * (INPUT / JUMP / AIM / FIRE / ULT / PASS) and render what they receive (core/view.ts). Game logic stays in ./core (pure TS).
 */

const MAX_PLAYERS = 6;
const MAX_CHARS = 8;
export const MAX_BOTS = 5;
/** Soundboard cooldown per player (ms). */
export const SOUND_COOLDOWN = 15_000;

export interface LobbySettings {
  mode: ModeId;
  map: MapId | "random" | "custom";
  /** AI opponents to add (0 = humans only). Co-op vs AI always has at least one more bot than humans. */
  bots: number;
  ai: AiLevel;
  hazards: boolean;
  drops: boolean;
  /** Rounds before sudden death (0 = off). */
  suddenDeath: number;
  weather: WeatherId | "random";
  time: TimeOfDay;
}
export interface LobbyPick { cls: ClassId; team: number; look?: Look; taunt?: { kill?: string; death?: string } }
export const WEATHERS: readonly WeatherId[] = ["clear", "rain", "storm", "fog"];
export const TIMES: readonly TimeOfDay[] = ["day", "dusk", "night"];
export const SUDDEN_DEATH = [0, 8, 12] as const;
export const DEFAULT_SETTINGS: LobbySettings = { mode: "ffa", map: "random", bots: 0, ai: "normal", hazards: true, drops: true, suddenDeath: 0, weather: "clear", time: "day" };

/** What every player can see. The host sends it whenever it changes. */
export interface ArtilleryState {
  v: 9; // state version marker
  /** The host's player id: only the host changes lobby settings (others may only pick the 🎲 Random options). */
  hostId: string;
  seed: number;
  stage: "lobby" | "play";
  /** Host player ids that have joined (lobby order = turn order). */
  lobby: string[];
  names: Record<string, string>;
  picks: Record<string, LobbyPick>;
  settings: LobbySettings;
  /** The custom map offered in the lobby (metadata only: the map itself travels once as a MAP event). */
  customMap: { name: string; hash: string; theme: MapId; by: string } | null;
  /** Hash of the custom map the running match uses (null = generated map). */
  activeCustom: string | null;
  /** How each player is connected to the host (lobby only; measured by the host's browser). */
  links?: Record<string, LinkType>;
  match: MatchSnapshot | null;
}
export type ArtilleryEvent = { t: "MAP"; map: CustomMap };

export type ArtilleryAction =
  | { t: "JOIN"; id?: string }
  | { t: "START" }
  | { t: "RESTART" }
  | ({ t: "INPUT" } & PlayerInput)
  | { t: "JUMP" }
  | { t: "AIM"; x: number; y: number }
  | { t: "FIRE" }
  | { t: "POWER"; p: number }
  | { t: "ULT" }
  | { t: "SELECT"; w: WeaponId }
  | { t: "PASS" }
  | { t: "PICK"; cls?: ClassId; look?: Look; taunt?: { kill?: string; death?: string } }
  | { t: "TEAM"; team: number }
  | { t: "UTIL"; u: "jet" | "grapple" }
  | { t: "EMOTE"; i: number }
  | { t: "CUSTOM_MAP"; map: CustomMap }
  | { t: "NEEDMAP" }
  | { t: "SOUND"; name: string }
  | { t: "SETTINGS"; mode?: ModeId; map?: MapId | "random" | "custom"; bots?: number; ai?: AiLevel; hazards?: boolean; drops?: boolean; suddenDeath?: number; weather?: WeatherId | "random"; time?: TimeOfDay };

const bool = (v: unknown) => v === true;
const isInput = (x: Record<string, unknown>) => ["left", "right", "angleUp", "angleDown", "powerUp", "powerDown", "fine"].every((k) => typeof x[k] === "boolean") && (x.up === undefined || typeof x.up === "boolean");

/** Number of AI opponents a match with `humans` players gets under these settings (AI is opt-in, except in Co-op vs AI). */
export function botCount(s: LobbySettings, humans: number): number {
  const want = MODES[s.mode].coop ? Math.max(s.bots, humans + 1) : s.bots;
  return Math.max(0, Math.min(want, MAX_CHARS - humans));
}

/** Build the roster: humans in lobby order, then bots. Team modes balance bots onto the smaller team; co-op puts every human on team 0. */
export function buildRoster(humans: { owner: string; name?: string; pick?: LobbyPick }[], s: LobbySettings, seed: number): MatchPlayer[] {
  const mode = MODES[s.mode];
  const players: MatchPlayer[] = humans.map((h, i) => ({
    owner: h.owner, name: h.name, cls: h.pick?.cls ?? "operator", look: h.pick?.look, taunt: h.pick?.taunt,
    team: mode.coop ? 0 : mode.teams ? (h.pick?.team ?? i % 2) : undefined,
  }));
  const n = botCount(s, humans.length);
  for (let i = 0; i < n; i++) {
    const cls = botClass(seed, i);
    let team: number | undefined;
    if (mode.coop) team = 1;
    else if (mode.teams) { const a = players.filter((p) => p.team === 0).length, b = players.filter((p) => p.team === 1).length; team = a <= b ? 0 : 1; }
    players.push({ owner: null, name: `${CLASSES[cls].name} AI`, level: s.ai, cls, team });
  }
  return players;
}
/** Match options from lobby settings (random map / weather resolved from the seed). */
export function matchOptions(s: LobbySettings, seed: number, custom?: CustomMap | null): MatchOptions {
  const r = mulberry32(seed ^ 0x51a3c9e7);
  r();
  const terrain = s.map === "custom" && custom ? terrainFromCustom(custom) ?? undefined : undefined;
  return { terrain, mode: s.mode, map: terrain && custom ? custom.theme : resolveMap(s.map === "custom" ? "random" : s.map, seed), hazards: s.hazards, drops: s.drops, suddenDeath: s.suddenDeath, weather: s.weather === "random" ? WEATHERS[Math.floor(r() * WEATHERS.length)] : s.weather, time: s.time };
}
export const resolveMap = (m: MapId | "random", seed: number): MapId => (m === "random" ? MAP_IDS[Math.floor(mulberry32(seed ^ 0x3c6ef372)() * MAP_IDS.length)] : m);

const net: GameNet<ArtilleryState, ArtilleryAction, ArtilleryEvent> = {
  isState: (x): x is ArtilleryState =>
    isRec(x) && x.v === 9 && Number.isInteger(x.seed) && (x.stage === "lobby" || x.stage === "play") && Array.isArray(x.lobby) && isRec(x.settings) && isRec(x.picks) &&
    (x.stage === "lobby" || (isRec(x.match) && Array.isArray(x.match.chars) && Array.isArray(x.match.ops))),
  isEvent: (x): x is ArtilleryEvent => isRec(x) && x.t === "MAP" && isCustomMap(x.map),
  client: { onEvent: (e) => { if (e.t === "MAP") cacheMap(e.map); } },
  isAction: (x): x is ArtilleryAction => {
    if (!isRec(x)) return false;
    switch (x.t) {
      case "JOIN": return x.id === undefined || typeof x.id === "string";
      case "START": case "RESTART": case "JUMP": case "FIRE": case "PASS": case "ULT": return true;
      case "INPUT": return isInput(x);
      case "SELECT": return isWeaponId(x.w);
      case "AIM": return Number.isFinite(x.x) && Number.isFinite(x.y);
      case "POWER": return Number.isFinite(x.p);
      case "PICK": return (x.cls === undefined || isClassId(x.cls)) && (x.look === undefined || isLook(x.look)) &&
        (x.taunt === undefined || (isRec(x.taunt) && [x.taunt.kill, x.taunt.death].every((v) => v === undefined || (typeof v === "string" && v.length <= 64))));
      case "UTIL": return x.u === "jet" || x.u === "grapple";
      case "CUSTOM_MAP": return isCustomMap(x.map);
      case "NEEDMAP": return true;
      case "SOUND": return typeof x.name === "string" && x.name.length > 0 && x.name.length <= 64;
      case "EMOTE": return Number.isInteger(x.i) && (x.i as number) >= 0 && (x.i as number) < 8;
      case "TEAM": return x.team === 0 || x.team === 1;
      case "SETTINGS":
        return (x.mode === undefined || isModeId(x.mode)) && (x.map === undefined || x.map === "random" || x.map === "custom" || isMapId(x.map)) &&
          (x.bots === undefined || (Number.isInteger(x.bots) && (x.bots as number) >= 0 && (x.bots as number) <= MAX_BOTS)) && (x.ai === undefined || isAiLevel(x.ai)) &&
          (x.hazards === undefined || typeof x.hazards === "boolean") && (x.drops === undefined || typeof x.drops === "boolean") &&
          (x.suddenDeath === undefined || (SUDDEN_DEATH as readonly unknown[]).includes(x.suddenDeath)) &&
          (x.weather === undefined || x.weather === "random" || (WEATHERS as readonly unknown[]).includes(x.weather)) && (x.time === undefined || (TIMES as readonly unknown[]).includes(x.time));
      default: return false;
    }
  },
  createHost(ctx) {
    const newSeed = () => Math.floor(Math.random() * 2 ** 31);
    // Seed is chosen on the host only; clients never roll their own.
    let seed = newSeed();
    let stage: "lobby" | "play" = "lobby";
    const lobby: string[] = [];
    const names: Record<string, string> = {};
    const picks: Record<string, LobbyPick> = {};
    const settings: LobbySettings = { ...DEFAULT_SETTINGS, ai: CONFIG.ai.defaultLevel as AiLevel };
    const lastEmote = new Map<string, number>(), lastSound = new Map<string, number>();
    let custom: CustomMap | null = null, customBy = "", activeCustom: string | null = null;
    let match: Match | null = null;
    let publishN = 0;
    // Lobby: check every few seconds how each player's connection travels (direct vs through TURN) and show it to everyone.
    let links: Record<string, LinkType> = {};
    const linkTimer = setInterval(() => {
      if (stage !== "lobby") return;
      void linkTypes().then((l) => {
        if (JSON.stringify(l) !== JSON.stringify(links)) { links = l; ctx.publish(); }
      }).catch(() => {});
    }, 3000);
    /** Newest event id in each of the last few published snapshots: each snapshot repeats events back to the oldest (overlap). */
    const evRing: number[] = [];
    let timer: ReturnType<typeof setInterval> | null = null;

    const stop = () => { if (timer !== null) { clearInterval(timer); timer = null; } };
    const run = () => {
      stop();
      let last = Date.now(), acc = 0, sinceSend = 0;
      const dt = CONFIG.character.fixedDt, fast = 1 / CONFIG.match.snapshotHz, slow = 1 / CONFIG.match.idleSnapshotHz;
      timer = setInterval(() => {
        if (!match) return;
        const now = Date.now();
        const el = Math.min(0.25, (now - last) / 1000);
        last = now;
        acc += el; sinceSend += el;
        while (acc >= dt) { acc -= dt; match.step(dt); }
        // Full rate while things move (shells, falling / sliding soldiers, phase changes); lower while someone just aims.
        const busy = match.phase !== "turn" || match.projectiles.some((p) => p.alive) || match.chars.some((c) => !c.settled || c.moving);
        if (sinceSend >= (busy ? fast : slow)) { sinceSend = 0; ctx.publish(); }
      }, 1000 / 60);
    };

    const nameOf = (id: string) => { try { return (ctx.nameOf(id) || "Player").slice(0, 12); } catch { return "Player"; } };
    const canStart = () => { const h = Math.min(lobby.length, MAX_PLAYERS); return h + botCount(settings, h) >= 2; };

    /** Snapshot for publishing: full every 30th; events since a few publishes ago (a client that skips a frame loses none). */
    const snapFor = (m: Match) => {
      const s = m.snapshot(++publishN % 30 === 0 || publishN <= 3, evRing.length >= 4 ? evRing[0] : -1);
      evRing.push(m.events.length ? m.events[m.events.length - 1].n : -1);
      if (evRing.length > 4) evRing.shift();
      return s;
    };

    const start = () => {
      const humans = lobby.slice(0, MAX_PLAYERS);
      seed = newSeed();
      const players = buildRoster(humans.map((owner) => ({ owner, name: names[owner], pick: picks[owner] })), settings, seed);
      if (players.length < 2) return;
      const opts = matchOptions(settings, seed, custom);
      activeCustom = opts.terrain && custom ? custom.hash : null;
      if (activeCustom && custom) ctx.emit({ t: "MAP", map: custom }); // make sure everyone has it
      match = new Match(seed, players, opts);
      publishN = 0; evRing.length = 0;
      stage = "play";
      run();
    };

    return {
      state: (): ArtilleryState => ({ v: 9, hostId: ctx.selfId, seed, stage, lobby, names, picks, settings, activeCustom, links: stage === "lobby" ? links : undefined,
        customMap: custom ? { name: custom.name, hash: custom.hash, theme: custom.theme, by: customBy } : null, match: match ? snapFor(match) : null }),
      onAction(from: string, a: ArtilleryAction) {
        if (!a || typeof from !== "string") return;
        if (a.t === "JOIN") {
          if (stage === "lobby" && !lobby.includes(from) && lobby.length < MAX_PLAYERS) {
            lobby.push(from);
            names[from] = nameOf(from);
            picks[from] ??= { cls: "operator", team: (lobby.length - 1) % 2 };
          }
        } else if (a.t === "PICK" || a.t === "TEAM") {
          if (stage === "lobby" && lobby.includes(from)) {
            const p = (picks[from] ??= { cls: "operator", team: 0 });
            if (a.t === "PICK") { if (a.cls) p.cls = a.cls; if (a.look) p.look = a.look; if (a.taunt) p.taunt = { kill: a.taunt.kill, death: a.taunt.death }; } else p.team = a.team;
          }
        } else if (a.t === "SETTINGS") {
          // host: anything; everyone else: only the Random choices (map / weather)
          const onlyRandom = Object.entries(a).every(([k, v]) => k === "t" || ((k === "map" || k === "weather") && v === "random"));
          if (stage === "lobby" && lobby.includes(from) && (from === ctx.selfId || onlyRandom)) {
            if (a.mode) settings.mode = a.mode;
            if (a.map && (a.map !== "custom" || custom)) settings.map = a.map;
            if (a.bots !== undefined) settings.bots = a.bots;
            if (a.ai) settings.ai = a.ai;
            if (a.hazards !== undefined) settings.hazards = a.hazards;
            if (a.drops !== undefined) settings.drops = a.drops;
            if (a.suddenDeath !== undefined) settings.suddenDeath = a.suddenDeath;
            if (a.weather) settings.weather = a.weather;
            if (a.time) settings.time = a.time;
          }
        } else if (a.t === "START") {
          if (stage === "lobby" && lobby.includes(from) && canStart()) start();
        } else if (a.t === "RESTART") {
          if (match?.over && lobby.includes(from)) { stop(); match = null; stage = "lobby"; seed = newSeed(); }
        } else if (a.t === "CUSTOM_MAP") {
          if (stage === "lobby" && from === ctx.selfId) { // offering a custom map changes the map: host only
            const mask = decodeMask(a.map.mask);
            if (mask) {
              custom = { ...a.map, hash: hashMask(mask) }; // the host computes the hash itself
              customBy = names[from] ?? "Player";
              settings.map = "custom";
              cacheMap(custom);
              ctx.emit({ t: "MAP", map: custom });
            }
          }
        } else if (a.t === "NEEDMAP") {
          if (custom) ctx.sendTo(from, { t: "MAP", map: custom });
        } else if (a.t === "SOUND") {
          const now = Date.now();
          if (match && now - (lastSound.get(from) ?? -Infinity) >= SOUND_COOLDOWN && match.sound(from, a.name)) lastSound.set(from, now);
        } else if (a.t === "EMOTE") {
          const now = Date.now();
          if (match && now - (lastEmote.get(from) ?? 0) >= 2500) { lastEmote.set(from, now); match.emote(from, a.i); }
        } else if (match) {
          const c = match.current;
          if (c && match.owners.get(c.id) === from) { // only the owner of the ACTIVE character can act; Match re-validates the turn
            if (a.t === "INPUT") match.setInput(c.id, { left: bool(a.left), right: bool(a.right), angleUp: bool(a.angleUp), angleDown: bool(a.angleDown), powerUp: bool(a.powerUp), powerDown: bool(a.powerDown), fine: bool(a.fine), up: bool(a.up) });
            else if (a.t === "JUMP") match.jump(c.id);
            else if (a.t === "AIM") match.aimPoint(c.id, a.x, a.y);
            else if (a.t === "SELECT") match.select(c.id, a.w);
            else if (a.t === "FIRE") match.fire(c.id);
            else if (a.t === "POWER") match.power(c.id, a.p);
            else if (a.t === "ULT") match.ult(c.id);
            else if (a.t === "UTIL") match.util(c.id, a.u);
            else if (a.t === "PASS") match.pass(c.id);
          }
          return; // in-match intents show up in the next regular snapshot (no extra send per keypress / mouse move)
        }
        ctx.publish();
      },
      onPlayerLeave(id: string) {
        const i = lobby.indexOf(id);
        if (i >= 0 && stage === "lobby") lobby.splice(i, 1);
        match?.removeOwner(id);
        ctx.publish();
      },
      dispose() {
        stop(); // the match timer must never outlive the game
        clearInterval(linkTimer);
      },
    };
  },
};

const cover =
  "data:image/svg+xml;utf8," +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 240"><defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2a1a22"/><stop offset="0.6" stop-color="#6a2e28"/><stop offset="1" stop-color="#e0703a"/></linearGradient></defs><rect width="320" height="240" fill="url(#s)"/><circle cx="250" cy="60" r="24" fill="#ffb070"/><path d="M0 175 Q60 120 120 150 L160 90 L200 150 Q260 130 320 165 V240 H0Z" fill="#3a2f2c"/><rect x="58" y="110" width="8" height="45" fill="#2a2220"/><rect x="44" y="104" width="36" height="7" fill="#2a2220"/><circle cx="170" cy="70" r="26" fill="#ffd25a" opacity="0.9"/><circle cx="170" cy="70" r="14" fill="#fff3b0"/><rect y="215" width="320" height="25" fill="#e8501a"/><text x="16" y="36" font-family="Impact,Arial Black,sans-serif" font-size="30" fill="#ffe14d" stroke="#2a1408" stroke-width="2">ARTILLERY</text></svg>`,
  );

const game: GameModule = {
  id: "artillery",
  title: "Artillery",
  tagline: "Pick an operative, call in strikes, reshape the battlefield.",
  cover,
  minPlayers: 1,
  maxPlayers: 6,
  category: "Party", // TODO: use a better category if your host's GameModule type allows it
  tags: ["Multiplayer"],
  description: "Turn-based artillery combat on destructible terrain, with 8 operatives, 5 battlefields and 5 game modes.",
  howTo: [
    "In the lobby pick a game mode, a battlefield, your operative and (optionally) AI opponents.",
    "Take turns: move up to 2 m, aim, set power and fire once per turn (30 s timer). Shells feel air drag and wind; the wind drifts from turn to turn. The dotted aim guide shows only the opening of the path.",
    "Hide behind terrain: hills and walls absorb part of a blast. Rock and concrete resist explosions.",
    "Your ultimate charges each turn and when you deal or take damage. Press U when it's ready.",
    "Drowning (or lava) is instant defeat. Last soldier or squad standing wins.",
  ],
  controls: ["A/D or Left/Right: move", "W: jump (double-tap: backflip; hold with jetpack: thrust)", "Z: jetpack · X: grapple", "T: emotes", "Up/Down: aim angle (Shift = fine)", "Q/E: power", "1-4 or Tab: choose weapon", "U or 5: ultimate", "Right-mouse drag: aim with mouse", "Space or FIRE button: fire", "Enter: pass your turn", "Drag or I/J/K/L: pan camera", "Wheel: zoom", "G: debug", "Home: reset camera"],
  Component: lazy(() => import("./ui/Artillery")),
  net,
};
export default game;
