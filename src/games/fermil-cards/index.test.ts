import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import game, { CHALLENGE_MS, createLcHost, net, type LcEvent, type LcState } from ".";
import { PICTURES, pictureFor } from "./pictures";
import { SOUNDS, SOUND_COOLDOWN } from "./soundboard";
import { DEFAULT_RULES, canPlay, makeDeck, type Card, type Rules } from "./rules";

const TURN_MS = DEFAULT_RULES.turnSec * 1000;

const rng = (seed: number) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
function setup(ids: string[], seed = 1, rules: Partial<Rules> = {}, autoDeal = true) {
  const sent: { to: string; e: LcEvent }[] = [];
  const ctx = {
    selfId: ids[0],
    players: () => ids.map((id) => ({ id, name: id.toUpperCase(), ready: true })),
    nameOf: (id: string) => id,
    publish: vi.fn(),
    emit: vi.fn(),
    sendTo: (to: string, e: LcEvent) => sent.push({ to, e }),
  };
  const host = createLcHost(ctx, rng(seed), { rules: { ...DEFAULT_RULES, ...rules }, autoDeal });
  const st = () => host.state() as LcState;
  const hand = (id: string) => host._hands.get(id)!;
  const turnId = () => st().seats[st().turn].id;
  return { host, st, hand, turnId, sent, ctx };
}
const card = (id: number, c: Card["c"], v: Card["v"]): Card => ({ id, c, v });

describe("Fermil Cards host", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("deals seven cards each and starts on a number card", () => {
    const { st, hand } = setup(["a", "b", "c"]);
    expect(st().seats.map((s) => s.count)).toEqual([7, 7, 7]);
    for (const s of st().seats) expect(hand(s.id)).toHaveLength(7);
    expect(st().top.v).toMatch(/^[0-9]$/);
    expect(st().deck).toBe(108 - 21 - 1);
  });

  it("adds three bots when playing alone", () => {
    const { st } = setup(["solo"]);
    expect(st().seats).toHaveLength(4);
    expect(st().seats.filter((s) => s.bot)).toHaveLength(3);
  });

  it("never puts anyone's cards in the shared state", () => {
    const { st, hand } = setup(["a", "b"]);
    const json = JSON.stringify(st());
    expect(net.isState(JSON.parse(json))).toBe(true);
    const secret = hand("b").filter((c) => c.id !== st().top.id);
    for (const c of secret) expect(json).not.toContain(`"id":${c.id},`);
  });

  it("sends a player their own hand on request", () => {
    const { host, sent, hand } = setup(["a", "b"]);
    sent.length = 0;
    host.onAction("b", { t: "SYNC" });
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe("b");
    const e = sent[0].e;
    expect(e.t === "HAND" && e.cards).toEqual(hand("b"));
  });

  it("rejects a card that doesn't match and accepts one that does", () => {
    const { host, st, hand, turnId } = setup(["a", "b", "c"]);
    const id = turnId();
    st().top = card(900, "red", "5"); st().color = "red";
    hand(id).splice(0, 7, card(901, "blue", "7"), card(902, "red", "2"), card(903, "green", "1"));
    host.onAction(id, { t: "PLAY", id: 901 });
    expect(turnId()).toBe(id);
    host.onAction(id, { t: "PLAY", id: 902 });
    expect(st().top.id).toBe(902);
    expect(turnId()).not.toBe(id);
    expect(st().seats.find((s) => s.id === id)!.count).toBe(2);
  });

  it("ignores moves out of turn", () => {
    const { host, st, turnId } = setup(["a", "b"]);
    const other = st().seats.find((s) => s.id !== turnId())!.id;
    const before = st().seq;
    host.onAction(other, { t: "DRAW" });
    host.onAction(other, { t: "PLAY", id: 0 });
    expect(st().seq).toBe(before);
  });

  it("only allows wild draw four when you hold nothing of the current colour", () => {
    const wd4 = card(1, "wild", "wd4"), top = card(2, "red", "5");
    expect(canPlay(wd4, top, "red", [wd4, card(3, "red", "9")])).toBe(false);
    expect(canPlay(wd4, top, "red", [wd4, card(3, "blue", "9")])).toBe(true);
  });

  it("draw two makes the next player draw and lose their turn", () => {
    const { host, st, hand, turnId } = setup(["a", "b", "c"]);
    const id = turnId(), i = st().turn;
    const next = st().seats[(i + 1) % 3], after = st().seats[(i + 2) % 3];
    st().top = card(900, "green", "5"); st().color = "green";
    hand(id).splice(0, 7, card(901, "green", "d2"), card(902, "red", "2"));
    host.onAction(id, { t: "PLAY", id: 901 });
    expect(next.count).toBe(9);
    expect(turnId()).toBe(after.id);
  });

  it("a reverse works like a skip with two players", () => {
    const { host, st, hand, turnId } = setup(["a", "b"]);
    const id = turnId();
    st().top = card(900, "blue", "5"); st().color = "blue";
    hand(id).splice(0, 7, card(901, "blue", "rev"), card(902, "red", "2"));
    host.onAction(id, { t: "PLAY", id: 901 });
    expect(turnId()).toBe(id);
  });

  it("a wild needs a colour and sets it", () => {
    const { host, st, hand, turnId } = setup(["a", "b"]);
    const id = turnId();
    hand(id).splice(0, 7, card(901, "wild", "wild"), card(902, "red", "2"), card(903, "red", "3"));
    host.onAction(id, { t: "PLAY", id: 901 });
    expect(st().top.id).not.toBe(901);
    host.onAction(id, { t: "PLAY", id: 901, color: "yellow" });
    expect(st().top.id).toBe(901);
    expect(st().color).toBe("yellow");
  });

  it("forgetting to call your last card lets others catch you for two cards", () => {
    const { host, st, hand, turnId } = setup(["a", "b", "c"]);
    const id = turnId(), catcher = st().seats.find((s) => s.id !== id)!.id;
    st().top = card(900, "red", "5"); st().color = "red";
    hand(id).splice(0, 7, card(901, "red", "1"), card(902, "blue", "2"));
    host.onAction(id, { t: "PLAY", id: 901 });
    expect(st().vulnerable).toBe(id);
    host.onAction(catcher, { t: "CATCH", target: id });
    expect(st().seats.find((s) => s.id === id)!.count).toBe(3);
    expect(st().vulnerable).toBeNull();
  });

  it("calling it first keeps you safe", () => {
    const { host, st, hand, turnId } = setup(["a", "b"]);
    const id = turnId();
    st().top = card(900, "red", "5"); st().color = "red";
    hand(id).splice(0, 7, card(901, "red", "1"), card(902, "blue", "2"));
    st().seats.find((s) => s.id === id)!.count = 2;
    host.onAction(id, { t: "CALL" });
    host.onAction(id, { t: "PLAY", id: 901 });
    expect(st().vulnerable).toBeNull();
  });

  it("drawing an unplayable card passes the turn automatically", () => {
    const { host, st, hand, turnId } = setup(["a", "b"], 3);
    const id = turnId();
    st().top = card(900, "red", "5"); st().color = "red";
    hand(id).splice(0, 7, card(902, "blue", "2"));
    // Rig the draw: whatever comes off the pile, make it unplayable unless it happens to match.
    host.onAction(id, { t: "DRAW" });
    const drawn = hand(id)[hand(id).length - 1];
    if (canPlay(drawn, st().top, st().color, hand(id))) {
      expect(st().drawn).toBe(true);
      host.onAction(id, { t: "PASS" });
    }
    expect(turnId()).not.toBe(id);
  });

  it("times out a slow player: they draw and the turn moves on", () => {
    const { st, turnId } = setup(["a", "b"]);
    const id = turnId(), count = st().seats.find((s) => s.id === id)!.count;
    vi.advanceTimersByTime(TURN_MS + 10);
    expect(turnId()).not.toBe(id);
    expect(st().seats.find((s) => s.id === id)!.count).toBe(count + 1);
  });

  it("empties a hand to win the round and score the others' cards", () => {
    const { host, st, hand, turnId } = setup(["a", "b"]);
    const id = turnId(), other = st().seats.find((s) => s.id !== id)!.id;
    st().top = card(900, "red", "5"); st().color = "red";
    hand(id).splice(0, 7, card(901, "red", "1"));
    hand(other).splice(0, 7, card(950, "wild", "wild"), card(951, "blue", "skip"), card(952, "green", "7"));
    host.onAction(id, { t: "PLAY", id: 901 });
    expect(st().phase).toBe("roundOver");
    expect(st().roundPoints).toBe(50 + 20 + 7);
    expect(st().seats.find((s) => s.id === id)!.score).toBe(77);
    const pic = st().pic;
    host.onAction("a", { t: "NEXT_ROUND" });
    expect(st().phase).toBe("playing");
    expect(st().round).toBe(2);
    // A new random picture layout every round.
    expect(st().pic).not.toBe(pic);
  });

  it("puts the same random picture on a card for everyone, using every picture about equally", () => {
    expect(PICTURES.length).toBeGreaterThan(0);
    const seed = 12345;
    const ids = makeDeck().map((c) => c.id);
    const a = ids.map((id) => pictureFor(id, seed));
    expect(ids.map((id) => pictureFor(id, seed))).toEqual(a);
    const counts = new Map<string, number>();
    for (const p of a) counts.set(p!, (counts.get(p!) ?? 0) + 1);
    expect(counts.size).toBe(PICTURES.length);
    expect(Math.max(...counts.values()) - Math.min(...counts.values())).toBeLessThanOrEqual(1);
    expect(ids.map((id) => pictureFor(id, seed + 1))).not.toEqual(a);
  });

  it("a solo game with bots plays through to the end of a round", () => {
    const { st } = setup(["solo"], 7);
    // The human never moves, so they time out every turn; the bots carry the game.
    for (let k = 0; k < 4000 && st().phase === "playing"; k++) vi.advanceTimersByTime(1000);
    expect(st().phase).not.toBe("playing");
    expect(st().roundWinner).not.toBeNull();
  });

  it("keeps going when a player leaves mid-turn", () => {
    const { host, st, turnId } = setup(["a", "b", "c"]);
    const leaving = turnId();
    host.onPlayerLeave(leaving);
    expect(st().seats).toHaveLength(2);
    expect(st().seats.some((s) => s.id === leaving)).toBe(false);
    expect(st().seats[st().turn]).toBeDefined();
    expect(st().phase).toBe("playing");
  });

  it("ends the match when only one player is left", () => {
    const { host, st } = setup(["a", "b"]);
    host.onPlayerLeave("b");
    expect(st().phase).toBe("matchOver");
    expect(st().winner).toBe("a");
  });


  // ---------- setup and house rules ----------
  it("starts in setup, where the host can add bots and set rules before dealing", () => {
    const { host, st } = setup(["a", "b"], 1, {}, false);
    expect(st().phase).toBe("setup");
    host.onAction("b", { t: "ADD_BOT" });
    expect(st().seats).toHaveLength(2); // only the host may
    host.onAction("a", { t: "ADD_BOT" });
    expect(st().seats).toHaveLength(3);
    host.onAction("a", { t: "RULES", rules: { ...DEFAULT_RULES, stack: true, challenge: true, target: 100 } });
    expect(st().rules.stack).toBe(true);
    expect(st().rules.challenge).toBe(false); // can't combine with stacking
    expect(st().rules.target).toBe(100);
    // Picture cards by default; only the host can switch to normal cards.
    expect(st().rules.cards).toBe("pictures");
    host.onAction("b", { t: "RULES", rules: { ...st().rules, cards: "classic" } });
    expect(st().rules.cards).toBe("pictures");
    host.onAction("a", { t: "RULES", rules: { ...st().rules, cards: "classic" } });
    expect(st().rules.cards).toBe("classic");
    expect(net.isAction({ t: "RULES", rules: { ...DEFAULT_RULES, cards: "fancy" } })).toBe(false);
    host.onAction("a", { t: "DEAL" });
    expect(st().phase).toBe("playing");
    expect(st().seats.every((s) => s.count === 7)).toBe(true);
  });

  it("stacking passes a growing penalty along until someone takes it", () => {
    const { host, st, hand, turnId } = setup(["a", "b", "c"], 1, { stack: true });
    const p1 = turnId();
    st().top = card(900, "red", "5"); st().color = "red";
    hand(p1).splice(0, 7, card(901, "red", "d2"), card(902, "blue", "3"));
    host.onAction(p1, { t: "PLAY", id: 901 });
    expect(st().pending).toBe(2);
    const p2 = turnId();
    expect(p2).not.toBe(p1);
    hand(p2).splice(0, 7, card(903, "blue", "d2"), card(904, "green", "3"), card(905, "green", "4"));
    // A normal card isn't allowed while a stack is pending.
    host.onAction(p2, { t: "PLAY", id: 904 });
    expect(st().pending).toBe(2);
    host.onAction(p2, { t: "PLAY", id: 903 });
    expect(st().pending).toBe(4);
    const p3 = turnId();
    const before = hand(p3).length;
    host.onAction(p3, { t: "DRAW" });
    expect(hand(p3).length).toBe(before + 4);
    expect(st().pending).toBe(0);
    expect(turnId()).not.toBe(p3);
  });

  it("Seven-O: a 7 swaps hands with the chosen player", () => {
    const { host, st, hand, turnId } = setup(["a", "b", "c"], 1, { sevenO: true });
    const id = turnId(), other = st().seats.find((s) => s.id !== id)!.id;
    st().top = card(900, "red", "5"); st().color = "red";
    hand(id).splice(0, 7, card(901, "red", "7"), card(902, "blue", "3"));
    const theirs = [...hand(other)];
    host.onAction(id, { t: "PLAY", id: 901 }); // no target: refused
    expect(st().top.id).toBe(900);
    host.onAction(id, { t: "PLAY", id: 901, target: other });
    expect(hand(id)).toEqual(theirs);
    expect(hand(other).map((c) => c.id)).toEqual([902]);
  });

  it("Seven-O: a 0 passes every hand along", () => {
    const { host, st, hand, turnId } = setup(["a", "b", "c"], 1, { sevenO: true });
    const id = turnId(), i = st().turn;
    st().top = card(900, "red", "5"); st().color = "red";
    hand(id).splice(0, 7, card(901, "red", "0"), card(902, "blue", "3"));
    const next = st().seats[(i + 1) % 3].id;
    host.onAction(id, { t: "PLAY", id: 901 });
    expect(hand(next).map((c) => c.id)).toEqual([902]);
  });

  it("jump-in: an identical card can be played out of turn", () => {
    const { host, st, hand, turnId } = setup(["a", "b", "c"], 1, { jumpIn: true });
    const id = turnId(), i = st().turn;
    const jumper = st().seats[(i + 2) % 3].id;
    st().top = card(900, "green", "6"); st().color = "green";
    hand(jumper).splice(0, 7, card(950, "green", "6"), card(951, "red", "1"), card(952, "red", "2"));
    host.onAction(jumper, { t: "JUMP", id: 951 }); // not identical
    expect(turnId()).toBe(id);
    host.onAction(jumper, { t: "JUMP", id: 950 });
    expect(st().top.id).toBe(950);
    // Play continues from the jumper.
    const j = st().seats.findIndex((s) => s.id === jumper);
    expect(turnId()).toBe(st().seats[(j + 1) % 3].id);
  });

  it("+4 challenge: a caught bluff makes the bluffer draw 4", () => {
    const { host, st, hand, turnId } = setup(["a", "b"], 1, { challenge: true });
    const id = turnId(), victim = st().seats.find((s) => s.id !== id)!.id;
    st().top = card(900, "red", "5"); st().color = "red";
    hand(id).splice(0, 7, card(901, "wild", "wd4"), card(902, "red", "3"), card(903, "blue", "3"));
    host.onAction(id, { t: "PLAY", id: 901, color: "blue" }); // holding red: a bluff
    expect(st().challenge).toEqual({ from: id, victim });
    const vBefore = hand(victim).length;
    host.onAction(victim, { t: "CHALLENGE" });
    expect(hand(id)).toHaveLength(6);
    expect(hand(victim)).toHaveLength(vBefore);
    expect(turnId()).toBe(victim);
  });

  it("+4 challenge: challenging a fair +4 costs six cards", () => {
    const { host, st, hand, turnId } = setup(["a", "b"], 1, { challenge: true });
    const id = turnId(), victim = st().seats.find((s) => s.id !== id)!.id;
    st().top = card(900, "red", "5"); st().color = "red";
    hand(id).splice(0, 7, card(901, "wild", "wd4"), card(903, "blue", "3"));
    host.onAction(id, { t: "PLAY", id: 901, color: "blue" });
    const vBefore = hand(victim).length;
    host.onAction(victim, { t: "CHALLENGE" });
    expect(hand(victim)).toHaveLength(vBefore + 6);
    expect(turnId()).toBe(id);
  });

  it("+4 challenge: doing nothing accepts the 4 cards", () => {
    const { host, st, hand, turnId } = setup(["a", "b"], 1, { challenge: true });
    const id = turnId(), victim = st().seats.find((s) => s.id !== id)!.id;
    st().top = card(900, "red", "5"); st().color = "red";
    hand(id).splice(0, 7, card(901, "wild", "wd4"), card(903, "blue", "3"));
    host.onAction(id, { t: "PLAY", id: 901, color: "blue" });
    const vBefore = hand(victim).length;
    vi.advanceTimersByTime(CHALLENGE_MS + 10);
    expect(hand(victim)).toHaveLength(vBefore + 4);
    expect(st().challenge).toBeNull();
  });

  it("draw to match keeps drawing until a playable card turns up", () => {
    const { host, st, hand, turnId } = setup(["a", "b"], 5, { drawToMatch: true });
    const id = turnId();
    hand(id).splice(0, 7, card(902, st().color === "blue" ? "red" : "blue", st().top.v === "9" ? "8" : "9"));
    host.onAction(id, { t: "DRAW" });
    const last = hand(id)[hand(id).length - 1];
    expect(canPlay(last, st().top, st().color, hand(id))).toBe(true);
    expect(st().drawn).toBe(true);
  });

  it("relays soundboard clips to everyone, with a per-player cooldown", () => {
    const { host, ctx } = setup(["a", "b"]);
    const sounds = (ctx.emit as ReturnType<typeof vi.fn>).mock.calls.filter(([e]) => e.t === "SOUND");
    host.onAction("b", { t: "SOUND", name: "definitely-not-a-clip" });
    expect(sounds).toHaveLength(0);
    expect(SOUNDS.length).toBeGreaterThan(0);
    const count = () => (ctx.emit as ReturnType<typeof vi.fn>).mock.calls.filter(([e]) => e.t === "SOUND").length;
    host.onAction("b", { t: "SOUND", name: SOUNDS[0] });
    host.onAction("b", { t: "SOUND", name: SOUNDS[0] });
    expect(count()).toBe(1);
    vi.advanceTimersByTime(SOUND_COOLDOWN + 1);
    host.onAction("b", { t: "SOUND", name: SOUNDS[0] });
    expect(count()).toBe(2);
  });

  it("has a full 108-card deck and a registered module", () => {
    expect(makeDeck()).toHaveLength(108);
    expect(game.id).toBe("fermil-cards");
    expect(game.title).toBe("Fermil Cards");
  });
});
