/** Pure card rules for Fermil Cards: deck, legality, effects, scoring and the bot's choices. No timers or networking here. */
export const COLORS = ["red", "yellow", "green", "blue"] as const;
export type Color = (typeof COLORS)[number];
export type Value = "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "skip" | "rev" | "d2" | "wild" | "wd4";
export interface Card { id: number; c: Color | "wild"; v: Value }

export const HAND_SIZE = 7;
export const WILDS: Value[] = ["wild", "wd4"];
export const isWild = (c: Card) => c.c === "wild";

/** The standard 108-card deck: per colour one 0, two of 1-9, two each of skip/reverse/draw two; plus 4 wilds and 4 wild draw fours. */
export function makeDeck(): Card[] {
  const deck: Card[] = [];
  let id = 0;
  for (const c of COLORS) {
    deck.push({ id: id++, c, v: "0" });
    for (const v of ["1", "2", "3", "4", "5", "6", "7", "8", "9", "skip", "rev", "d2"] as Value[]) {
      deck.push({ id: id++, c, v }, { id: id++, c, v });
    }
  }
  for (let k = 0; k < 4; k++) deck.push({ id: id++, c: "wild", v: "wild" }, { id: id++, c: "wild", v: "wd4" });
  return deck;
}

export function shuffle<T>(a: T[], rand: () => number = Math.random): T[] {
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

/**
 * Can `card` go on `top` when the colour in play is `color`?
 * A wild draw four is only allowed when you hold nothing of the current colour.
 */
export function canPlay(card: Card, top: Card, color: Color, hand: Card[]): boolean {
  if (card.v === "wild") return true;
  if (card.v === "wd4") return !hand.some((h) => h.id !== card.id && h.c === color);
  return card.c === color || card.v === top.v;
}

export const isNumber = (c: Card) => /^[0-9]$/.test(c.v);

/** Points a card is worth to the round's winner. */
export const points = (c: Card) => (isNumber(c) ? Number(c.v) : isWild(c) ? 50 : 20);
export const handPoints = (h: Card[]) => h.reduce((s, c) => s + points(c), 0);

/** What playing a card does to turn order: how many seats to move, whether direction flips, and how many cards the next player draws. */
export function effect(card: Card, players: number): { steps: number; reverse: boolean; draw: number } {
  switch (card.v) {
    case "skip": return { steps: 2, reverse: false, draw: 0 };
    // With two players a reverse works like a skip.
    case "rev": return players === 2 ? { steps: 2, reverse: false, draw: 0 } : { steps: 1, reverse: true, draw: 0 };
    case "d2": return { steps: 2, reverse: false, draw: 2 };
    case "wd4": return { steps: 2, reverse: false, draw: 4 };
    default: return { steps: 1, reverse: false, draw: 0 };
  }
}

export const nextSeat = (i: number, dir: number, steps: number, n: number) => (((i + dir * steps) % n) + n) % n;

/** The colour a player holds most of; what a bot names after a wild. */
export function bestColor(hand: Card[], rand: () => number = Math.random): Color {
  const count = new Map<Color, number>();
  for (const c of hand) if (c.c !== "wild") count.set(c.c, (count.get(c.c) ?? 0) + points(c) / 10 + 1);
  let best: Color = COLORS[Math.floor(rand() * 4)], n = 0;
  for (const [c, v] of count) if (v > n) { best = c; n = v; }
  return best;
}

/**
 * The bot's move: the card to play, or null to draw.
 * It attacks when the next player is close to winning, otherwise sheds high cards and saves wilds for when it's stuck.
 */
export function botChoice(hand: Card[], top: Card, color: Color, nextCount: number, rand: () => number = Math.random, o?: Pending): Card | null {
  const ok = hand.filter((c) => (o ? legal(c, top, color, hand, o) : canPlay(c, top, color, hand)));
  if (!ok.length) return null;
  // With the +4 challenge rule a bluff is possible, but a careful bot only bluffs now and then.
  const honest = o?.freeWd4 ? ok.filter((c) => c.v !== "wd4" || canPlay(c, top, color, hand) || rand() < 0.15) : ok;
  if (!honest.length) return null;
  const score = (c: Card) => {
    let s = points(c);
    if (isWild(c)) s = c.v === "wd4" ? 5 : 2; // keep wilds for later
    if (nextCount <= 2 && (c.v === "d2" || c.v === "wd4" || c.v === "skip")) s += 100;
    if (c.c === color) s += 3; // keep the colour going
    return s + rand();
  };
  return honest.sort((a, b) => score(b) - score(a))[0];
}

export const valueLabel: Record<Value, string> = {
  "0": "0", "1": "1", "2": "2", "3": "3", "4": "4", "5": "5", "6": "6", "7": "7", "8": "8", "9": "9",
  skip: "Skip", rev: "Reverse", d2: "Draw Two", wild: "Wild", wd4: "Wild Draw Four",
};
export const cardName = (c: Card) => (isWild(c) ? valueLabel[c.v] : `${c.c[0].toUpperCase() + c.c.slice(1)} ${valueLabel[c.v]}`);

// ---------- house rules ----------

/** Optional rules the host picks before a match. */
export interface Rules {
  /** Answer a Draw Two with a Draw Two (or a Wild Draw Four) to pass the growing penalty along. */
  stack: boolean;
  /** Playing a 7 swaps hands with a player you pick; playing a 0 passes every hand along in the direction of play. */
  sevenO: boolean;
  /** Holding an exact copy of the top card (same colour and symbol) lets you play it out of turn. */
  jumpIn: boolean;
  /** Keep drawing until you get a card you can play. */
  drawToMatch: boolean;
  /** A Wild Draw Four may be played any time, but the next player can challenge it as a bluff. Off when stacking is on. */
  challenge: boolean;
  target: number;
  turnSec: number;
  /** Card faces: the ID pictures, or plain classic cards. */
  cards: CardStyle;
}
export type CardStyle = "pictures" | "classic";
export const CARD_STYLES: { key: CardStyle; name: string }[] = [{ key: "pictures", name: "Pictures" }, { key: "classic", name: "Normal" }];
export const DEFAULT_RULES: Rules = { stack: false, sevenO: false, jumpIn: false, drawToMatch: false, challenge: false, target: 300, turnSec: 30, cards: "pictures" };
export const TARGETS = [100, 200, 300, 500] as const;
export const TURN_SECS = [15, 30, 60] as const;
export const RULE_INFO: { key: "stack" | "sevenO" | "jumpIn" | "drawToMatch" | "challenge"; name: string; desc: string }[] = [
  { key: "stack", name: "Stacking", desc: "Answer a +2 with a +2 (or +4) to pass the growing penalty on." },
  { key: "sevenO", name: "Seven-O", desc: "A 7 swaps hands with a player you pick. A 0 passes every hand along." },
  { key: "jumpIn", name: "Jump-in", desc: "Hold the exact same card as the top? Slam it down out of turn." },
  { key: "drawToMatch", name: "Draw to match", desc: "Keep drawing until you get a card you can play." },
  { key: "challenge", name: "+4 challenge", desc: "+4 can be played any time, but the victim may call a bluff." },
];

export interface Pending { pending: number; pendingType: "d2" | "wd4" | null; freeWd4: boolean }

/** Legality including house rules: while a stacked penalty is pending you may only add to it. */
export function legal(card: Card, top: Card, color: Color, hand: Card[], o: Pending): boolean {
  if (o.pending > 0) return card.v === "wd4" || (card.v === "d2" && o.pendingType === "d2");
  if (card.v === "wd4" && o.freeWd4) return true;
  return canPlay(card, top, color, hand);
}

/** Exact copy of the top card, the only kind of card you can jump in with. */
export const identical = (a: Card, b: Card) => a.c !== "wild" && a.c === b.c && a.v === b.v;
