import { lazy } from "react";
import { isBool, isNum, isRec, isStr } from "../../multiplayer/guards";
import type { GameModule, GameNet, HostContext } from "../../types/game";
import { SOUNDS, SOUND_COOLDOWN, playSound } from "../fermil-cards/soundboard";
import { CLASSIC, DEFAULT_RULES, LAST, TURN_SECS, move, randomBoard, type Board, type Jump, type Rules } from "./board";

export const MAX_SEATS = 6;
export const PAWN_COLORS = ["#d93a2f", "#2c6fd8", "#2f9e57", "#f2b524", "#8e44c9", "#ef7d22"];
const BOT_NAMES = ["Rosa", "Milo", "Juno", "Abe", "Vera", "Otis"];

/** How long the clients need to show a move: the die tumbling, each hop, then a ladder climb or snake slide. Host waits this long before the next turn. */
export const DICE_MS = 750, HOP_MS = 230, JUMP_MS = 1100, SETTLE_MS = 350;
export const moveMs = (steps: number, via: string | null) => DICE_MS + steps * HOP_MS + (via ? JUMP_MS : 0) + SETTLE_MS;

export interface SlSeat { id: string; name: string; bot: boolean; pos: number; color: string }
export interface LastMove {
  by: string; roll: number; from: number; steps: number[]; landed: number; to: number;
  via: "snake" | "ladder" | null; bounced: boolean;
  /** Player knocked back to the start by this move (bump rule). */
  bumped: string | null;
  /** Third six in a row: the move was cancelled and the pawn sent back. */
  forfeit: boolean;
}
export type SlPhase = "setup" | "playing" | "over";
export interface SlState {
  phase: SlPhase;
  rules: Rules;
  board: Board;
  seats: SlSeat[];
  turn: number;
  /** Sixes rolled so far this turn. */
  sixes: number;
  /** Clients are animating; rolls are refused until host clock passes this. */
  busyUntil: number;
  turnEnds: number;
  hn: number;
  last: LastMove | null;
  seq: number;
  winner: string | null;
  log: string[];
}
export type SlAction =
  | { t: "ROLL" } | { t: "RULES"; rules: Rules } | { t: "ADD_BOT" } | { t: "REMOVE_BOT" } | { t: "START" } | { t: "NEW_GAME" }
  | { t: "SOUND"; name: string };
export type SlEvent = { t: "SOUND"; from: string; name: string };

const isJump = (x: unknown): x is Jump => Array.isArray(x) && x.length === 2 && x.every((n) => Number.isInteger(n) && n >= 1 && n <= LAST);
const isBoard = (x: unknown): x is Board => isRec(x) && Array.isArray(x.snakes) && Array.isArray(x.ladders) && x.snakes.length <= 20 && x.ladders.length <= 20 && x.snakes.every(isJump) && x.ladders.every(isJump);
export const isRules = (x: unknown): x is Rules =>
  isRec(x) && isBool(x.exact) && isBool(x.sixAgain) && isBool(x.threeSixes) && isBool(x.randomBoard) && isBool(x.bump) && TURN_SECS.includes(x.turnSec as (typeof TURN_SECS)[number]);
const isSeat = (x: unknown) => isRec(x) && isStr(x.id) && isStr(x.name) && isBool(x.bot) && isNum(x.pos) && isStr(x.color, 16);
const isLast = (x: unknown) =>
  x === null || (isRec(x) && isStr(x.by) && isNum(x.roll) && isNum(x.from) && Array.isArray(x.steps) && x.steps.length <= 6 && x.steps.every(isNum) &&
    isNum(x.landed) && isNum(x.to) && (x.via === null || x.via === "snake" || x.via === "ladder") && isBool(x.bounced) && (x.bumped === null || isStr(x.bumped)) && isBool(x.forfeit));

export const net: GameNet<SlState, SlAction, SlEvent> = {
  isState: (x): x is SlState =>
    isRec(x) && ["setup", "playing", "over"].includes(x.phase as string) && isRules(x.rules) && isBoard(x.board) &&
    Array.isArray(x.seats) && x.seats.length <= 16 && x.seats.every(isSeat) && isNum(x.turn) && isNum(x.sixes) && isNum(x.busyUntil) &&
    isNum(x.turnEnds) && isNum(x.hn) && isLast(x.last) && isNum(x.seq) && (x.winner === null || isStr(x.winner)) &&
    Array.isArray(x.log) && x.log.length <= 20 && x.log.every((l) => isStr(l, 200)),
  isAction: (x): x is SlAction => {
    if (!isRec(x)) return false;
    switch (x.t) {
      case "ROLL": case "ADD_BOT": case "REMOVE_BOT": case "START": case "NEW_GAME": return true;
      case "RULES": return isRules(x.rules);
      case "SOUND": return isStr(x.name) && x.name.length > 0;
      default: return false;
    }
  },
  isEvent: (x): x is SlEvent => isRec(x) && x.t === "SOUND" && isStr(x.from) && isStr(x.name),
  createHost: (ctx) => createSlHost(ctx),
  client: { onEvent: (e) => playSound(e.name) },
};

const RULES_KEY = "snakes-ladders-rules";
const loadRules = (): Rules => { try { const r = JSON.parse(localStorage.getItem(RULES_KEY) ?? "null"); return isRules(r) ? r : { ...DEFAULT_RULES }; } catch { return { ...DEFAULT_RULES }; } };
const saveRules = (r: Rules) => { try { localStorage.setItem(RULES_KEY, JSON.stringify(r)); } catch { /* ignore */ } };

/** Host logic, exported for tests. */
export function createSlHost(ctx: HostContext<SlEvent>, rand: () => number = Math.random, opts: { rules?: Rules; autoStart?: boolean } = {}) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;
  let turnStart = 0;
  let botIds = 0;
  const lastSound = new Map<string, number>();
  const st: SlState = {
    phase: "setup", rules: opts.rules ?? loadRules(), board: CLASSIC, seats: [], turn: 0, sixes: 0, busyUntil: 0, turnEnds: 0, hn: Date.now(),
    last: null, seq: 0, winner: null, log: [],
  };
  const freeColor = () => PAWN_COLORS.find((c) => !st.seats.some((s) => s.color === c)) ?? PAWN_COLORS[st.seats.length % PAWN_COLORS.length];
  for (const p of ctx.players().slice(0, MAX_SEATS)) st.seats.push({ id: p.id, name: p.name, bot: false, pos: 0, color: freeColor() });
  if (st.seats.length < 2) for (let k = 0; k < 3; k++) addBot();

  function addBot() {
    if (st.seats.length >= MAX_SEATS) return;
    const used = new Set(st.seats.map((s) => s.name));
    const name = BOT_NAMES.find((n) => !used.has(n)) ?? `Bot ${botIds + 1}`;
    st.seats.push({ id: `bot:${botIds++}`, name, bot: true, pos: 0, color: freeColor() });
  }
  const seat = (id: string) => st.seats.find((s) => s.id === id);
  const cur = () => st.seats[st.turn];
  const log = (m: string) => { st.log.push(m); if (st.log.length > 10) st.log.shift(); };
  const publish = () => { st.hn = Date.now(); if (!disposed) ctx.publish(); };
  const clear = () => { if (timer) clearTimeout(timer); timer = null; };

  function start() {
    st.board = st.rules.randomBoard ? randomBoard(rand) : CLASSIC;
    for (const s of st.seats) s.pos = 0;
    st.phase = "playing"; st.winner = null; st.last = null; st.log = [];
    st.turn = Math.floor(rand() * st.seats.length);
    log(`${cur().name} rolls first.`);
    startTurn(true);
  }

  function startTurn(fresh: boolean) {
    clear();
    if (fresh) { st.sixes = 0; turnStart = cur().pos; }
    const s = cur(), wait = Math.max(0, st.busyUntil - Date.now());
    st.turnEnds = Date.now() + wait + st.rules.turnSec * 1000;
    // Bots roll after a beat; slow humans get rolled for.
    timer = setTimeout(() => roll(s.id), wait + (s.bot ? 700 + rand() * 700 : st.rules.turnSec * 1000));
    publish();
  }

  function roll(id: string) {
    if (st.phase !== "playing" || cur()?.id !== id || Date.now() < st.busyUntil) return;
    clear();
    const s = cur();
    const r = 1 + Math.floor(rand() * 6);
    if (r === 6) st.sixes++;
    let m = move(st.board, s.pos, r, st.rules.exact);
    let forfeit = false, bumped: string | null = null;
    if (st.rules.sixAgain && st.rules.threeSixes && st.sixes >= 3) {
      // Third six: no move, back to where the turn began.
      forfeit = true;
      m = { ...m, steps: [], landed: s.pos, to: turnStart, via: null, bounced: false };
      log(`${s.name} rolled a third 6 and goes back to ${turnStart || "the start"}!`);
    } else {
      log(`${s.name} rolled ${r}${m.bounced ? ", bounced back" : ""}${m.via === "ladder" ? `, climbed a ladder to ${m.to}` : m.via === "snake" ? `, slid down a snake to ${m.to}` : ` to ${m.to}`}.`);
    }
    s.pos = m.to;
    if (st.rules.bump && !forfeit && m.to > 0 && m.to < LAST) {
      const hit = st.seats.find((o) => o.id !== s.id && o.pos === m.to);
      if (hit) { hit.pos = 0; bumped = hit.id; log(`${s.name} bumped ${hit.name} back to the start!`); }
    }
    st.last = { by: s.id, roll: r, from: m.from, steps: m.steps, landed: m.landed, to: m.to, via: m.via, bounced: m.bounced, bumped, forfeit };
    st.seq++;
    const ms = moveMs(m.steps.length, m.via) + (bumped ? 600 : 0);
    st.busyUntil = Date.now() + ms;
    if (s.pos === LAST) {
      st.winner = s.id;
      log(`${s.name} reached 100 and wins!`);
      publish();
      timer = setTimeout(() => { st.phase = "over"; publish(); }, ms);
      return;
    }
    if (r === 6 && st.rules.sixAgain && !forfeit) { log(`${s.name} rolls again.`); startTurn(false); return; }
    st.turn = (st.turn + 1) % st.seats.length;
    startTurn(true);
  }

  function sound(from: string, name: string) {
    const now = Date.now();
    if (!SOUNDS.includes(name) || now - (lastSound.get(from) ?? -Infinity) < SOUND_COOLDOWN) return;
    lastSound.set(from, now);
    ctx.emit({ t: "SOUND", from, name });
  }

  if (opts.autoStart) start();

  return {
    state: () => st,
    onAction(from: string, a: SlAction) {
      if (!seat(from)) return;
      const host = from === ctx.selfId;
      switch (a.t) {
        case "ROLL": roll(from); return;
        case "SOUND": sound(from, a.name); return;
        case "RULES": if (host && st.phase === "setup") { st.rules = a.rules; saveRules(a.rules); st.board = a.rules.randomBoard ? randomBoard(rand) : CLASSIC; publish(); } return;
        case "ADD_BOT": if (host && st.phase === "setup") { addBot(); publish(); } return;
        case "REMOVE_BOT":
          if (host && st.phase === "setup") {
            const i = st.seats.map((s) => s.bot).lastIndexOf(true);
            if (i >= 0 && st.seats.length > 2) { st.seats.splice(i, 1); publish(); }
          }
          return;
        case "START": if (host && st.phase === "setup" && st.seats.length >= 2) start(); return;
        case "NEW_GAME": if (host && st.phase === "over") { clear(); st.phase = "setup"; st.winner = null; st.last = null; for (const s of st.seats) s.pos = 0; publish(); } return;
      }
    },
    onPlayerLeave(id: string) {
      const i = st.seats.findIndex((s) => s.id === id);
      if (i < 0) return;
      const name = st.seats[i].name, wasTurn = i === st.turn;
      st.seats.splice(i, 1);
      log(`${name} left the game.`);
      if (st.phase === "setup") { if (st.seats.length < 2) addBot(); publish(); return; }
      if (st.phase === "playing" && (st.seats.length < 2 || st.seats.every((s) => s.bot))) {
        clear();
        st.winner = st.seats.find((s) => !s.bot)?.id ?? st.seats[0]?.id ?? null;
        st.phase = "over";
        publish();
        return;
      }
      if (i < st.turn) st.turn--;
      if (st.turn >= st.seats.length) st.turn = 0;
      if (wasTurn && st.phase === "playing") startTurn(true); else publish();
    },
    dispose() { disposed = true; clear(); },
  };
}

const BEST_KEY = "snakes-ladders-wins";
export const addWin = () => { try { localStorage.setItem(BEST_KEY, String(Number(localStorage.getItem(BEST_KEY) ?? 0) + 1)); } catch { /* ignore */ } };

const cover =
  "data:image/svg+xml;utf8," +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 240"><defs><linearGradient id="b" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#f6e7c4"/><stop offset="1" stop-color="#e2c992"/></linearGradient><linearGradient id="s" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#4fae3a"/><stop offset="1" stop-color="#2a6b20"/></linearGradient></defs><rect width="320" height="240" fill="#3a2414"/><rect x="40" y="20" width="240" height="200" rx="8" fill="url(#b)"/><g fill="#d9573f" opacity=".35"><rect x="40" y="20" width="40" height="40"/><rect x="120" y="20" width="40" height="40"/><rect x="200" y="20" width="40" height="40"/><rect x="80" y="60" width="40" height="40"/><rect x="160" y="60" width="40" height="40"/><rect x="240" y="60" width="40" height="40"/><rect x="40" y="100" width="40" height="40"/><rect x="120" y="100" width="40" height="40"/><rect x="200" y="100" width="40" height="40"/><rect x="80" y="140" width="40" height="40"/><rect x="160" y="140" width="40" height="40"/><rect x="240" y="140" width="40" height="40"/><rect x="40" y="180" width="40" height="40"/><rect x="120" y="180" width="40" height="40"/><rect x="200" y="180" width="40" height="40"/></g><g stroke="#8a5a2a" stroke-width="6" stroke-linecap="round"><line x1="80" y1="200" x2="130" y2="50"/><line x1="100" y1="205" x2="150" y2="55"/></g><g stroke="#b07a40" stroke-width="4">${[0, 1, 2, 3, 4, 5, 6].map((k) => `<line x1="${84 + k * 7}" y1="${190 - k * 21}" x2="${104 + k * 7}" y2="${195 - k * 21}"/>`).join("")}</g><path d="M250 40 C 180 80, 280 130, 200 190" stroke="url(#s)" stroke-width="16" fill="none" stroke-linecap="round"/><circle cx="250" cy="40" r="12" fill="#3f8e2e"/><circle cx="246" cy="36" r="2.5" fill="#fff"/><circle cx="254" cy="36" r="2.5" fill="#fff"/><rect x="34" y="96" width="252" height="48" rx="10" fill="#2a1a0ecc"/><text x="160" y="128" font-family="Georgia,serif" font-size="22" font-weight="700" text-anchor="middle" fill="#f6e7c4">SNAKES &amp; FERDINAND</text></svg>`,
  );

const game: GameModule = {
  id: "snakes-ferdinand",
  title: "Snakes & Ferdinand",
  tagline: "Climb the ladders, dodge the snakes, first to 100 wins.",
  cover,
  minPlayers: 1,
  maxPlayers: MAX_SEATS,
  category: "Board",
  tags: ["Multiplayer", "Bots", "Turn-based", "House rules"],
  description:
    "The classic race to square 100. Roll the die, hop your pawn along the board, climb every ladder you land on and slide down every snake. Choose house rules like exact finish, roll again on a six, three-sixes penalty, bumping and random boards. Play alone and bots join in.",
  howTo: [
    "On your turn, roll the die and move that many squares.",
    "Land at the foot of a ladder to climb it. Land on a snake's head and slide down to its tail.",
    "The first player to reach square 100 wins.",
    "The host picks house rules before the game: exact finish, six rolls again, three sixes, bump and a random board.",
  ],
  controls: ["Click the die or press Space to roll", "B soundboard"],
  notice: "Fewer than two players? Three bots join you. Up to 6 pawns.",
  best: () => { try { const n = Number(localStorage.getItem(BEST_KEY) ?? 0); return n ? `Games won: ${n}` : null; } catch { return null; } },
  Component: lazy(() => import("./ui/SnakesLadders")),
  net,
};
export default game;
