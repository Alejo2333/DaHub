import { lazy } from "react";
import { create } from "zustand";
import { isBool, isNum, isRec, isStr } from "../../multiplayer/guards";
import type { GameModule, GameNet, HostContext } from "../../types/game";
import {
  COLORS, DEFAULT_RULES, HAND_SIZE, TARGETS, TURN_SECS, bestColor, botChoice, canPlay, cardName, effect, handPoints, identical, isNumber, legal,
  makeDeck, nextSeat, shuffle, type Card, type Color, type Rules, type Value,
} from "./rules";
import { SOUNDS, SOUND_COOLDOWN, playSound } from "./soundboard";

export const MAX_SEATS = 8;
/** How long the victim of a +4 has to decide whether to challenge it. */
export const CHALLENGE_MS = 10000;
const BOT_NAMES = ["Rosa", "Milo", "Juno", "Abe", "Vera", "Otis", "Lola", "Bert"];

export interface Seat {
  id: string; name: string; bot: boolean;
  /** Cards in hand. The cards themselves are private and only sent to their owner. */
  count: number;
  /** Bumped every time this hand changes, so the owner can tell their copy is stale. */
  hv: number;
  /** Said "last card" for their current hand. */
  called: boolean;
  score: number;
}
export type Phase = "setup" | "playing" | "roundOver" | "matchOver";
export interface LcState {
  phase: Phase;
  rules: Rules;
  seats: Seat[];
  turn: number;
  dir: 1 | -1;
  top: Card;
  /** The last few cards on the discard pile, oldest first, for drawing a realistic messy pile. */
  pile: Card[];
  color: Color;
  deck: number;
  /** The current player drew this turn and may only play that card, or pass. */
  drawn: boolean;
  /** Stacked draw penalty waiting for the current player (stacking rule). */
  pending: number;
  pendingType: "d2" | "wd4" | null;
  /** A +4 waiting for its victim to accept or challenge it. */
  challenge: { from: string; victim: string } | null;
  /** Seat id that went down to one card without calling it. Anyone can catch them until the next move. */
  vulnerable: string | null;
  /** Host clock time when the current turn (or challenge decision) times out. */
  turnEnds: number;
  /** Host clock when this state was published, so clients can correct for clock drift. */
  hn: number;
  round: number;
  /** Random seed for which ID picture goes on which card; new every deal. */
  pic: number;
  roundWinner: string | null;
  roundPoints: number;
  winner: string | null;
  /** Increments on every play, so the UI can animate the top card. */
  seq: number;
  lastBy: string | null;
  log: string[];
}
export type LcAction =
  | { t: "SYNC" }
  | { t: "PLAY"; id: number; color?: Color; target?: string }
  | { t: "JUMP"; id: number }
  | { t: "DRAW" }
  | { t: "PASS" }
  | { t: "CALL" }
  | { t: "CATCH"; target: string }
  | { t: "ACCEPT" }
  | { t: "CHALLENGE" }
  | { t: "SOUND"; name: string }
  | { t: "RULES"; rules: Rules }
  | { t: "ADD_BOT" }
  | { t: "REMOVE_BOT" }
  | { t: "DEAL" }
  | { t: "NEXT_ROUND" }
  | { t: "NEW_MATCH" };
/** Something worth animating or hearing. Sent to everyone in order with state updates. */
export type Fx =
  | { k: "deal" } | { k: "draw"; id: string; n: number } | { k: "skip"; id: string } | { k: "reverse" } | { k: "stack"; n: number }
  | { k: "swap"; a: string; b: string } | { k: "rotate" } | { k: "caught"; id: string } | { k: "jump"; id: string } | { k: "call"; id: string }
  | { k: "challenge"; id: string; guilty: boolean } | { k: "wild"; color: Color };
export type LcEvent =
  /** Private to one player: their hand, and which card they just drew (the only one they may play before passing). */
  | { t: "HAND"; hv: number; cards: Card[]; drawn: number | null }
  | { t: "SOUND"; from: string; name: string }
  | { t: "FX"; fx: Fx };

// ---------- validators ----------
const VALUES: Value[] = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9", "skip", "rev", "d2", "wild", "wd4"];
const isColor = (x: unknown): x is Color => COLORS.includes(x as Color);
const isCard = (x: unknown): x is Card => isRec(x) && isNum(x.id) && (isColor(x.c) || x.c === "wild") && VALUES.includes(x.v as Value);
const isSeat = (x: unknown) => isRec(x) && isStr(x.id) && isStr(x.name) && isBool(x.bot) && isNum(x.count) && isNum(x.hv) && isBool(x.called) && isNum(x.score);
export const isRules = (x: unknown): x is Rules =>
  isRec(x) && isBool(x.stack) && isBool(x.sevenO) && isBool(x.jumpIn) && isBool(x.drawToMatch) && isBool(x.challenge) &&
  TARGETS.includes(x.target as (typeof TARGETS)[number]) && TURN_SECS.includes(x.turnSec as (typeof TURN_SECS)[number]) &&
  (x.cards === "pictures" || x.cards === "classic");
const FX_KINDS = ["deal", "draw", "skip", "reverse", "stack", "swap", "rotate", "caught", "jump", "call", "challenge", "wild"];
const isFx = (x: unknown): x is Fx =>
  isRec(x) && FX_KINDS.includes(x.k as string) && (x.id === undefined || isStr(x.id)) && (x.n === undefined || isNum(x.n)) &&
  (x.a === undefined || isStr(x.a)) && (x.b === undefined || isStr(x.b)) && (x.color === undefined || isColor(x.color)) && (x.guilty === undefined || isBool(x.guilty));

/** The player's own hand, kept outside the shared state because nobody else may see it. */
export const useHand = create<{ hv: number; cards: Card[]; drawn: number | null }>(() => ({ hv: -1, cards: [], drawn: null }));
/** Animation and sound cues from the host, consumed by the table view. */
export const useFx = create<{ list: { uid: number; fx: Fx }[] }>(() => ({ list: [] }));
let fxUid = 0;

export const net: GameNet<LcState, LcAction, LcEvent> = {
  isState: (x): x is LcState =>
    isRec(x) && ["setup", "playing", "roundOver", "matchOver"].includes(x.phase as string) && isRules(x.rules) &&
    Array.isArray(x.seats) && x.seats.length <= 16 && x.seats.every(isSeat) &&
    isNum(x.turn) && (x.dir === 1 || x.dir === -1) && isCard(x.top) && Array.isArray(x.pile) && x.pile.length <= 12 && x.pile.every(isCard) &&
    isColor(x.color) && isNum(x.deck) && isBool(x.drawn) && isNum(x.pending) && (x.pendingType === null || x.pendingType === "d2" || x.pendingType === "wd4") &&
    (x.challenge === null || (isRec(x.challenge) && isStr(x.challenge.from) && isStr(x.challenge.victim))) &&
    (x.vulnerable === null || isStr(x.vulnerable)) && isNum(x.turnEnds) && isNum(x.hn) && isNum(x.round) && isNum(x.pic) &&
    (x.roundWinner === null || isStr(x.roundWinner)) && isNum(x.roundPoints) && (x.winner === null || isStr(x.winner)) &&
    isNum(x.seq) && (x.lastBy === null || isStr(x.lastBy)) && Array.isArray(x.log) && x.log.length <= 20 && x.log.every((l) => isStr(l, 200)),
  isAction: (x): x is LcAction => {
    if (!isRec(x)) return false;
    switch (x.t) {
      case "SYNC": case "DRAW": case "PASS": case "CALL": case "ACCEPT": case "CHALLENGE": case "ADD_BOT": case "REMOVE_BOT": case "DEAL": case "NEXT_ROUND": case "NEW_MATCH": return true;
      case "PLAY": return isNum(x.id) && (x.color === undefined || isColor(x.color)) && (x.target === undefined || isStr(x.target));
      case "JUMP": return isNum(x.id);
      case "CATCH": return isStr(x.target);
      case "SOUND": return isStr(x.name) && x.name.length > 0;
      case "RULES": return isRules(x.rules);
      default: return false;
    }
  },
  isEvent: (x): x is LcEvent =>
    isRec(x) && (
      (x.t === "HAND" && isNum(x.hv) && Array.isArray(x.cards) && x.cards.length <= 108 && x.cards.every(isCard) && (x.drawn === null || isNum(x.drawn))) ||
      (x.t === "SOUND" && isStr(x.from) && isStr(x.name)) ||
      (x.t === "FX" && isFx(x.fx))),
  createHost: (ctx) => createLcHost(ctx),
  client: {
    onStart: () => { useHand.setState({ hv: -1, cards: [], drawn: null }); useFx.setState({ list: [] }); },
    onStop: () => useHand.setState({ hv: -1, cards: [], drawn: null }),
    onEvent: (e) => {
      if (e.t === "HAND") { if (e.hv >= useHand.getState().hv) useHand.setState({ hv: e.hv, cards: e.cards, drawn: e.drawn }); }
      else if (e.t === "SOUND") playSound(e.name);
      else useFx.setState((s) => ({ list: [...s.list.slice(-20), { uid: ++fxUid, fx: e.fx }] }));
    },
  },
};

const RULES_KEY = "fermil-cards-rules";
const loadRules = (): Rules => { try { const r = { ...DEFAULT_RULES, ...JSON.parse(localStorage.getItem(RULES_KEY) ?? "null") }; return isRules(r) ? r : { ...DEFAULT_RULES }; } catch { return { ...DEFAULT_RULES }; } };
const saveRules = (r: Rules) => { try { localStorage.setItem(RULES_KEY, JSON.stringify(r)); } catch { /* ignore */ } };

/** Host logic, exported for tests. `rand` can be replaced to make games repeatable. */
export function createLcHost(ctx: HostContext<LcEvent>, rand: () => number = Math.random, opts: { rules?: Rules; autoDeal?: boolean } = {}) {
  const hands = new Map<string, Card[]>();
  let deck: Card[] = [];
  let discard: Card[] = [];
  let drawnId: number | null = null;
  /** Whether the +4 under challenge was played honestly. Host-only. */
  let wd4Honest = true;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let botTimer: ReturnType<typeof setTimeout> | null = null;
  let catchTimer: ReturnType<typeof setTimeout> | null = null;
  let jumpTimer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;
  const lastSound = new Map<string, number>();
  let botIds = 0;

  const humans = ctx.players().map((p) => ({ id: p.id, name: p.name, bot: false }));
  const mkSeat = (s: { id: string; name: string; bot: boolean }): Seat => ({ ...s, count: 0, hv: 0, called: false, score: 0 });
  const st: LcState = {
    phase: "setup", rules: opts.rules ?? loadRules(), seats: humans.map(mkSeat),
    turn: 0, dir: 1, top: { id: -1, c: "red", v: "0" }, pile: [], color: "red", deck: 108, drawn: false, pending: 0, pendingType: null, challenge: null,
    vulnerable: null, turnEnds: 0, hn: Date.now(), round: 0, pic: Math.floor(Math.random() * 2 ** 31), roundWinner: null, roundPoints: 0, winner: null, seq: 0, lastBy: null, log: [],
  };
  // Playing alone? Fill the table with bots.
  if (humans.length < 2) for (let k = 0; k < 3; k++) addBot();

  function addBot() {
    if (st.seats.length >= MAX_SEATS) return;
    const used = new Set(st.seats.map((s) => s.name));
    const name = shuffle(BOT_NAMES.filter((n) => !used.has(n)), rand)[0] ?? `Bot ${botIds + 1}`;
    st.seats.push(mkSeat({ id: `bot:${botIds++}`, name, bot: true }));
  }

  const seat = (id: string) => st.seats.find((s) => s.id === id);
  const seatIdx = (id: string) => st.seats.findIndex((s) => s.id === id);
  const cur = () => st.seats[st.turn];
  const after = (i: number, steps = 1) => st.seats[nextSeat(i, st.dir, steps, st.seats.length)];
  const log = (m: string) => { st.log.push(m); if (st.log.length > 10) st.log.shift(); };
  const fx = (f: Fx) => { if (!disposed) ctx.emit({ t: "FX", fx: f }); };
  const opt = () => ({ pending: st.pending, pendingType: st.pendingType, freeWd4: st.rules.challenge && !st.rules.stack });
  const sendHand = (id: string) => {
    const s = seat(id);
    if (!s || s.bot) return;
    const drawn = st.phase === "playing" && st.drawn && cur()?.id === id ? drawnId : null;
    ctx.sendTo(id, { t: "HAND", hv: s.hv, cards: hands.get(id) ?? [], drawn });
  };
  const handChanged = (id: string) => {
    const s = seat(id), h = hands.get(id);
    if (!s || !h) return;
    s.count = h.length; s.hv++;
    if (h.length > 2) s.called = false;
    sendHand(id);
  };
  const publish = () => { st.deck = deck.length; st.hn = Date.now(); if (!disposed) ctx.publish(); };

  function draw(id: string, n: number, show = true) {
    const h = hands.get(id)!;
    const got: Card[] = [];
    for (let k = 0; k < n; k++) {
      if (!deck.length) {
        // Reshuffle everything under the top card back into the draw pile.
        const top = discard.pop();
        deck = shuffle(discard, rand);
        discard = top ? [top] : [];
        if (!deck.length) break;
      }
      const c = deck.pop()!;
      h.push(c); got.push(c);
    }
    handChanged(id);
    if (show && got.length) fx({ k: "draw", id, n: got.length });
    return got;
  }

  function deal() {
    clearTimers();
    deck = shuffle(makeDeck(), rand);
    discard = [];
    hands.clear();
    for (const s of st.seats) { hands.set(s.id, deck.splice(0, HAND_SIZE)); s.called = false; handChanged(s.id); }
    // Start on a number card so the first player isn't hit by an action.
    let i = deck.findIndex(isNumber);
    if (i < 0) i = 0;
    const [first] = deck.splice(i, 1);
    discard.push(first);
    st.top = first; st.color = first.c as Color; st.pile = [first];
    st.round++;
    // Fresh random pictures each round. Math.random, not `rand`, so it never shifts a seeded game's deal.
    st.pic = Math.floor(Math.random() * 2 ** 31);
    st.dir = 1;
    st.turn = Math.floor(rand() * st.seats.length);
    st.phase = "playing"; st.drawn = false; drawnId = null; st.vulnerable = null; st.pending = 0; st.pendingType = null; st.challenge = null;
    st.roundWinner = null; st.roundPoints = 0; st.lastBy = null; st.seq++;
    fx({ k: "deal" });
    log(`Round ${st.round}. ${cur().name} goes first.`);
    startTurn();
  }

  function clearTimers() {
    for (const t of [timer, botTimer, jumpTimer]) if (t) clearTimeout(t);
    timer = botTimer = jumpTimer = null;
  }

  function startTurn() {
    clearTimers();
    st.drawn = false; drawnId = null;
    const s = cur();
    if (st.challenge) {
      st.turnEnds = Date.now() + CHALLENGE_MS;
      if (s.bot) botTimer = setTimeout(() => botChallenge(s.id), 1100 + rand() * 900);
      else timer = setTimeout(() => resolveChallenge(s.id, false), CHALLENGE_MS);
    } else {
      st.turnEnds = Date.now() + st.rules.turnSec * 1000;
      if (s.bot) botTimer = setTimeout(() => botMove(s.id), 900 + rand() * 900);
      else timer = setTimeout(() => timeout(s.id), st.rules.turnSec * 1000);
    }
    publish();
  }

  function advance(steps: number) {
    st.turn = nextSeat(st.turn, st.dir, steps, st.seats.length);
    startTurn();
  }

  /** Too slow: take any pending penalty, or draw a card and pass. */
  function timeout(id: string) {
    if (st.phase !== "playing" || cur().id !== id) return;
    log(`${cur().name} ran out of time.`);
    if (st.pending) { takePending(id); return; }
    if (!st.drawn) draw(id, 1);
    advance(1);
  }

  function endRound(winnerId: string) {
    clearTimers();
    const pts = st.seats.reduce((sum, s) => sum + (s.id === winnerId ? 0 : handPoints(hands.get(s.id) ?? [])), 0);
    const w = seat(winnerId)!;
    w.score += pts;
    st.roundWinner = winnerId; st.roundPoints = pts;
    st.vulnerable = null; st.pending = 0; st.pendingType = null; st.challenge = null;
    log(`${w.name} wins the round and scores ${pts}.`);
    if (w.score >= st.rules.target) { st.phase = "matchOver"; st.winner = winnerId; log(`${w.name} wins the match!`); }
    else st.phase = "roundOver";
    publish();
  }

  function play(id: string, cardId: number, color?: Color, target?: string, jump = false): boolean {
    if (st.phase !== "playing" || st.challenge) return false;
    const h = hands.get(id);
    const card = h?.find((c) => c.id === cardId);
    if (!h || !card) return false;
    if (jump) {
      if (!st.rules.jumpIn || st.pending || !identical(card, st.top) || cur().id === id) return false;
    } else {
      if (cur().id !== id || !legal(card, st.top, st.color, h, opt())) return false;
      if (st.drawn && card.id !== drawnId) return false;
    }
    if (card.c === "wild" && !color) return false;
    const swapping = st.rules.sevenO && card.v === "7" && h.length > 1;
    if (swapping && (!target || target === id || !seat(target))) return false;
    const honest = canPlay(card, st.top, st.color, h);
    // The previous player's chance to be caught ends when someone else moves.
    if (st.vulnerable && st.vulnerable !== id) st.vulnerable = null;
    h.splice(h.indexOf(card), 1);
    discard.push(card);
    st.top = card;
    st.pile = [...st.pile, card].slice(-8);
    st.color = card.c === "wild" ? color! : card.c;
    st.seq++; st.lastBy = id;
    const s = seat(id)!;
    if (jump) { st.turn = seatIdx(id); fx({ k: "jump", id }); log(`${s.name} jumped in!`); }
    handChanged(id);
    log(`${s.name} played ${cardName(card)}${card.c === "wild" ? ` and chose ${st.color}` : ""}.`);
    if (card.c === "wild") fx({ k: "wild", color: st.color });
    if (h.length === 0) { endRound(id); return true; }
    if (h.length === 1) {
      if (s.called) { log(`${s.name}: "Last card!"`); fx({ k: "call", id }); }
      else { st.vulnerable = id; scheduleBotCatch(id); }
    }
    // Seven-O.
    if (swapping) swapHands(id, target!);
    else if (st.rules.sevenO && card.v === "0") rotateHands();

    const n = st.seats.length;
    // Stacking: the penalty grows and moves on instead of landing.
    if (st.rules.stack && (card.v === "d2" || card.v === "wd4")) {
      st.pending += card.v === "d2" ? 2 : 4;
      st.pendingType = card.v === "wd4" || st.pendingType === "wd4" ? "wd4" : "d2";
      fx({ k: "stack", n: st.pending });
      advance(1);
      scheduleJump();
      return true;
    }
    // +4 under the challenge rule: the victim gets to decide first.
    if (card.v === "wd4" && opt().freeWd4) {
      wd4Honest = honest;
      const victim = after(st.turn);
      st.challenge = { from: id, victim: victim.id };
      st.turn = seatIdx(victim.id);
      log(`${victim.name} can accept the +4 or challenge it.`);
      startTurn();
      return true;
    }
    const e = effect(card, n);
    if (e.reverse) { st.dir = st.dir === 1 ? -1 : 1; fx({ k: "reverse" }); }
    if (e.draw) {
      const victim = after(st.turn);
      draw(victim.id, e.draw);
      fx({ k: "skip", id: victim.id });
      log(`${victim.name} draws ${e.draw} and is skipped.`);
    } else if (e.steps === 2) {
      const victim = after(st.turn);
      fx({ k: "skip", id: victim.id });
      log(`${victim.name} is skipped.`);
    }
    advance(e.steps);
    scheduleJump();
    return true;
  }

  function swapHands(a: string, b: string) {
    const ha = hands.get(a)!, hb = hands.get(b)!;
    hands.set(a, hb); hands.set(b, ha);
    for (const id of [a, b]) { seat(id)!.called = false; handChanged(id); }
    if (st.vulnerable === a || st.vulnerable === b) st.vulnerable = null;
    fx({ k: "swap", a, b });
    log(`${seat(a)!.name} swapped hands with ${seat(b)!.name}!`);
  }
  function rotateHands() {
    const ids = st.seats.map((s) => s.id);
    const old = ids.map((id) => hands.get(id)!);
    // Every hand moves one seat along in the direction of play.
    ids.forEach((id, i) => hands.set(ids[nextSeat(i, st.dir, 1, ids.length)], old[i]));
    for (const id of ids) { seat(id)!.called = false; handChanged(id); }
    st.vulnerable = null;
    fx({ k: "rotate" });
    log("Everyone passes their hand along!");
  }

  function takePending(id: string) {
    const n = st.pending;
    st.pending = 0; st.pendingType = null;
    draw(id, n);
    log(`${seat(id)!.name} takes the stack and draws ${n}.`);
    advance(1);
  }

  function drawTurn(id: string) {
    if (st.phase !== "playing" || st.challenge || cur().id !== id || st.drawn) return;
    if (st.vulnerable && st.vulnerable !== id) st.vulnerable = null;
    if (st.pending) { takePending(id); return; }
    const h = hands.get(id)!;
    let got: Card | undefined;
    let n = 0;
    // Draw one card, or under draw-to-match keep going until one fits.
    do { [got] = draw(id, 1, false); n++; } while (got && st.rules.drawToMatch && !legal(got, st.top, st.color, h, opt()) && n < 30);
    fx({ k: "draw", id, n });
    if (got && legal(got, st.top, st.color, h, opt())) {
      // A playable draw may be played straight away, or kept with a pass.
      st.drawn = true; drawnId = got.id;
      sendHand(id);
      log(`${cur().name} drew ${n === 1 ? "a card" : `${n} cards`}.`);
      if (cur().bot) { if (botTimer) clearTimeout(botTimer); botTimer = setTimeout(() => botAfterDraw(id), 700); }
      publish();
    } else {
      log(`${cur().name} drew ${n === 1 ? "a card" : `${n} cards`} and passed.`);
      advance(1);
    }
  }

  function resolveChallenge(id: string, challenged: boolean) {
    const c = st.challenge;
    if (!c || c.victim !== id || st.phase !== "playing") return;
    st.challenge = null;
    const victim = seat(id)!, from = seat(c.from);
    if (!challenged) {
      draw(id, 4);
      fx({ k: "skip", id });
      log(`${victim.name} accepts and draws 4.`);
      advance(1);
    } else if (!wd4Honest && from) {
      // Caught bluffing: the player who played it draws instead, and the victim plays on.
      draw(from.id, 4);
      fx({ k: "challenge", id, guilty: true });
      log(`${victim.name} challenged... ${from.name} was bluffing and draws 4!`);
      startTurn();
    } else {
      draw(id, 6);
      fx({ k: "challenge", id, guilty: false });
      log(`${victim.name} challenged, but the +4 was fair. Draw 6!`);
      advance(1);
    }
  }

  function call(id: string) {
    const s = seat(id);
    if (!s || st.phase !== "playing" || s.count > 2 || s.count === 0) return;
    if (!s.called) fx({ k: "call", id });
    s.called = true;
    if (st.vulnerable === id) { st.vulnerable = null; log(`${s.name}: "Last card!"`); }
    publish();
  }

  function catchOut(from: string, target: string) {
    if (st.phase !== "playing" || st.vulnerable !== target || from === target || !seat(from)) return;
    st.vulnerable = null;
    draw(target, 2);
    fx({ k: "caught", id: target });
    log(`${seat(from)!.name} caught ${seat(target)!.name}, who draws 2!`);
    if (seat(from)!.bot) botTaunt(0.35);
    publish();
  }

  function sound(from: string, name: string) {
    const now = Date.now();
    if (!SOUNDS.includes(name) || now - (lastSound.get(from) ?? -Infinity) < SOUND_COOLDOWN) return;
    lastSound.set(from, now);
    ctx.emit({ t: "SOUND", from, name });
  }

  // ---------- bots ----------
  const botColor = (h: Card[], played: Card) => bestColor(h.filter((x) => x.id !== played.id), rand);
  const botTarget = (id: string) => st.seats.filter((s) => s.id !== id).sort((a, b) => a.count - b.count)[0].id;
  function botPlay(id: string, c: Card) {
    const h = hands.get(id)!;
    // Bots usually remember to call their last card.
    if (h.length === 2 && rand() < 0.85) seat(id)!.called = true;
    const hurts = c.v === "wd4" || c.v === "d2";
    play(id, c.id, c.c === "wild" ? botColor(h, c) : undefined, st.rules.sevenO && c.v === "7" ? botTarget(id) : undefined);
    if (hurts) botTaunt(0.2);
  }
  function botMove(id: string) {
    if (disposed || st.phase !== "playing" || cur().id !== id || st.challenge) return;
    const h = hands.get(id)!;
    const c = botChoice(h, st.top, st.color, after(st.turn).count, rand, opt());
    if (!c) { drawTurn(id); return; }
    botPlay(id, c);
  }
  function botAfterDraw(id: string) {
    if (disposed || st.phase !== "playing" || cur().id !== id || !st.drawn) return;
    const c = hands.get(id)!.find((x) => x.id === drawnId);
    if (c) botPlay(id, c); else advance(1);
  }
  function botChallenge(id: string) {
    const c = st.challenge;
    if (disposed || !c || c.victim !== id) return;
    // More suspicious when the player who hit them holds lots of cards (more likely to have had the colour).
    const from = seat(c.from);
    resolveChallenge(id, rand() < 0.15 + Math.min(0.4, (from?.count ?? 0) * 0.04));
  }
  /** A bot might notice someone forgot to call. */
  function scheduleBotCatch(target: string) {
    const watchers = st.seats.filter((s) => s.bot && s.id !== target);
    if (!watchers.length) return;
    if (catchTimer) clearTimeout(catchTimer);
    catchTimer = setTimeout(() => { if (rand() < 0.6) catchOut(watchers[Math.floor(rand() * watchers.length)].id, target); }, 1200 + rand() * 1500);
  }
  /** A bot holding an exact copy of the top card may slam it down out of turn. */
  function scheduleJump() {
    if (!st.rules.jumpIn || st.pending || st.challenge || st.phase !== "playing") return;
    const seq = st.seq, top = st.top;
    const jumpers = st.seats.filter((s) => s.bot && s.id !== cur().id && hands.get(s.id)!.some((c) => identical(c, top)));
    if (!jumpers.length || rand() > 0.5) return;
    const j = jumpers[Math.floor(rand() * jumpers.length)];
    jumpTimer = setTimeout(() => {
      if (st.seq !== seq || disposed) return;
      const c = hands.get(j.id)!.find((x) => identical(x, st.top));
      if (c) { if (hands.get(j.id)!.length === 2 && rand() < 0.85) seat(j.id)!.called = true; play(j.id, c.id, undefined, st.rules.sevenO && c.v === "7" ? botTarget(j.id) : undefined, true); }
    }, 500 + rand() * 700);
  }
  function botTaunt(chance: number) {
    if (!SOUNDS.length || rand() > chance) return;
    const bot = st.seats.find((s) => s.bot);
    if (bot) sound(bot.id, SOUNDS[Math.floor(rand() * SOUNDS.length)]);
  }

  if (opts.autoDeal) deal();

  return {
    state: () => st,
    /** Test hook: the private hands. */
    _hands: hands,
    onAction(from: string, a: LcAction) {
      if (!seat(from)) return;
      const isHost = from === ctx.selfId;
      switch (a.t) {
        case "SYNC": sendHand(from); return;
        case "PLAY": if (!play(from, a.id, a.color, a.target)) sendHand(from); return;
        case "JUMP": if (!play(from, a.id, undefined, undefined, true)) sendHand(from); return;
        case "DRAW": drawTurn(from); return;
        case "PASS":
          if (st.phase === "playing" && cur().id === from && st.drawn) { log(`${cur().name} passed.`); advance(1); }
          return;
        case "CALL": call(from); return;
        case "CATCH": catchOut(from, a.target); return;
        case "ACCEPT": resolveChallenge(from, false); return;
        case "CHALLENGE": resolveChallenge(from, true); return;
        case "SOUND": sound(from, a.name); return;
        case "RULES":
          if (isHost && st.phase === "setup") {
            st.rules = { ...a.rules, challenge: a.rules.challenge && !a.rules.stack };
            saveRules(st.rules);
            publish();
          }
          return;
        case "ADD_BOT": if (isHost && st.phase === "setup") { addBot(); publish(); } return;
        case "REMOVE_BOT":
          if (isHost && st.phase === "setup") {
            const i = st.seats.map((s) => s.bot).lastIndexOf(true);
            if (i >= 0 && st.seats.length > 2) { st.seats.splice(i, 1); publish(); }
          }
          return;
        case "DEAL": if (isHost && st.phase === "setup" && st.seats.length >= 2) deal(); return;
        case "NEXT_ROUND": if (isHost && st.phase === "roundOver") deal(); return;
        case "NEW_MATCH":
          if (isHost && st.phase === "matchOver") {
            for (const s of st.seats) { s.score = 0; s.count = 0; }
            st.winner = null; st.round = 0; st.log = []; st.phase = "setup";
            publish();
          }
          return;
      }
    },
    onPlayerLeave(id: string) {
      const i = seatIdx(id);
      if (i < 0) return;
      const name = st.seats[i].name;
      // Their cards go to the bottom of the draw pile.
      deck.unshift(...(hands.get(id) ?? []));
      hands.delete(id);
      const wasTurn = i === st.turn;
      st.seats.splice(i, 1);
      if (st.vulnerable === id) st.vulnerable = null;
      if (st.challenge && (st.challenge.from === id || st.challenge.victim === id)) st.challenge = null;
      log(`${name} left the table.`);
      if (st.phase === "setup") { if (st.seats.length < 2) addBot(); publish(); return; }
      if (st.seats.length < 2 || st.seats.every((s) => s.bot)) {
        clearTimers();
        const w = st.seats.find((s) => !s.bot) ?? st.seats[0];
        st.phase = "matchOver"; st.winner = w?.id ?? null;
        publish();
        return;
      }
      if (st.phase !== "playing") { if (st.turn >= st.seats.length) st.turn = 0; publish(); return; }
      if (i < st.turn) st.turn--;
      if (st.turn >= st.seats.length) st.turn = 0;
      if (wasTurn) startTurn(); else publish();
    },
    dispose() { disposed = true; clearTimers(); if (catchTimer) clearTimeout(catchTimer); },
  };
}

const BEST_KEY = "fermil-cards-wins";
export const addWin = () => { try { localStorage.setItem(BEST_KEY, String(Number(localStorage.getItem(BEST_KEY) ?? 0) + 1)); } catch { /* ignore */ } };

const cover =
  "data:image/svg+xml;utf8," +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 240"><defs><radialGradient id="f" cx=".5" cy=".42" r=".7"><stop offset="0" stop-color="#2a7a64"/><stop offset=".7" stop-color="#14503f"/><stop offset="1" stop-color="#0b2b22"/></radialGradient><linearGradient id="w" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#7a4a26"/><stop offset="1" stop-color="#3a200e"/></linearGradient><filter id="s"><feDropShadow dx="0" dy="4" stdDeviation="4" flood-opacity=".5"/></filter></defs><rect width="320" height="240" fill="#1a120c"/><ellipse cx="160" cy="140" rx="170" ry="110" fill="url(#w)"/><ellipse cx="160" cy="140" rx="150" ry="92" fill="url(#f)"/><g transform="translate(160 138)" filter="url(#s)"><g transform="rotate(-22) translate(-34 -50)"><rect width="68" height="100" rx="9" fill="#fbfaf6"/><rect x="5" y="5" width="58" height="90" rx="6" fill="#2f6fd6"/><text x="34" y="64" font-family="Arial Black,Arial" font-size="40" font-weight="900" text-anchor="middle" fill="#fff">7</text></g><g transform="rotate(-6) translate(-34 -54)"><rect width="68" height="100" rx="9" fill="#fbfaf6"/><rect x="5" y="5" width="58" height="90" rx="6" fill="#2fa25a"/><text x="34" y="64" font-family="Arial Black,Arial" font-size="34" font-weight="900" text-anchor="middle" fill="#fff">+2</text></g><g transform="rotate(12) translate(-30 -54)"><rect width="68" height="100" rx="9" fill="#fbfaf6"/><rect x="5" y="5" width="58" height="90" rx="6" fill="#e8a524"/><text x="34" y="64" font-family="Arial Black,Arial" font-size="40" font-weight="900" text-anchor="middle" fill="#fff">3</text></g><g transform="rotate(28) translate(-22 -50)"><rect width="68" height="100" rx="9" fill="#fbfaf6"/><rect x="5" y="5" width="58" height="90" rx="6" fill="#1d1d24"/><circle cx="34" cy="50" r="20" fill="#d8413a"/><path d="M34 30 A20 20 0 0 1 54 50 L34 50Z" fill="#2f6fd6"/><path d="M54 50 A20 20 0 0 1 34 70 L34 50Z" fill="#2fa25a"/><path d="M34 70 A20 20 0 0 1 14 50 L34 50Z" fill="#e8a524"/></g></g><text x="160" y="34" font-family="Arial Black,Arial" font-size="26" font-weight="900" text-anchor="middle" fill="#f6e7c8" letter-spacing="2">FERMIL CARDS</text></svg>`,
  );

const game: GameModule = {
  id: "fermil-cards",
  title: "Fermil Cards",
  tagline: "Match colours, dump your hand, don't forget to call it.",
  cover,
  minPlayers: 1,
  maxPlayers: 8,
  category: "Cards",
  tags: ["Multiplayer", "Bots", "Turn-based", "House rules"],
  description:
    "The classic colour-matching card race at a real card table. Match the top card by colour or symbol, hit rivals with skips, reverses and draw cards, and call \"Last card!\" before someone catches you. Turn on house rules like stacking, Seven-O, jump-in and +4 challenges. Play alone and bots fill the table.",
  howTo: [
    "On your turn, play a card that matches the top card's colour, number or symbol. Wilds go on anything and let you pick the colour.",
    "Can't or don't want to play? Draw a card. If it fits you may play it straight away; otherwise your turn passes.",
    "Skip jumps the next player, Reverse flips the direction, Draw Two and Wild Draw Four make the next player draw and lose their turn.",
    "Press \"Last card!\" when you're down to two cards and about to play one. Forget, and anyone can catch you for a 2-card penalty.",
    "The host picks house rules before each match: stacking, Seven-O, jump-in, draw to match and +4 challenges, plus the target score and turn timer.",
    "Empty your hand to win the round and score the points left in everyone else's hands.",
  ],
  controls: ["Click a card to play it, or the deck to draw", "D draw · P pass · L last card · S scores · B soundboard", "Jump-in: click your matching card any time it lights up"],
  notice: "Fewer than two players? Three bots join you, and the host can add more before the deal.",
  best: () => { try { const n = Number(localStorage.getItem(BEST_KEY) ?? 0); return n ? `Matches won: ${n}` : null; } catch { return null; } },
  Component: lazy(() => import("./ui/FermilCards")),
  net,
};
export default game;
