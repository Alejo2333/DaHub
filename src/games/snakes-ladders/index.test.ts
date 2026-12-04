import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import game, { createSlHost, moveMs, net, type SlState } from ".";
import { CLASSIC, DEFAULT_RULES, LAST, cellXY, move, randomBoard, type Rules } from "./board";

/**
 * Host with a scriptable random source: queued values are used first (dice faces via `roll`, raw values via `raw`),
 * then it falls back to Math.random so bots can play on.
 */
function setup(ids: string[], rules: Partial<Rules> = {}) {
  const queue: number[] = [];
  const rand = () => (queue.length ? queue.shift()! : Math.random());
  const ctx = {
    selfId: ids[0],
    players: () => ids.map((id) => ({ id, name: id.toUpperCase(), ready: true })),
    nameOf: (id: string) => id, publish: vi.fn(), emit: vi.fn(), sendTo: vi.fn(),
  };
  const host = createSlHost(ctx, rand, { rules: { ...DEFAULT_RULES, ...rules } });
  const st = () => host.state() as SlState;
  const roll = (...faces: number[]) => queue.push(...faces.map((f) => (f - 1) / 6 + 0.01));
  /** Starts the game with seat `first` to roll first. */
  const begin = (first = 0) => { queue.unshift((first + 0.01) / st().seats.length); host.onAction(ctx.selfId, { t: "START" }); };
  return { host, st, ctx, roll, begin };
}
const settle = () => vi.advanceTimersByTime(5000);

describe("board", () => {
  it("numbers squares back and forth from the bottom left", () => {
    expect(cellXY(1)).toEqual({ x: 0.5, y: 9.5 });
    expect(cellXY(10)).toEqual({ x: 9.5, y: 9.5 });
    expect(cellXY(11)).toEqual({ x: 9.5, y: 8.5 });
    expect(cellXY(100)).toEqual({ x: 0.5, y: 0.5 });
  });
  it("climbs ladders and slides down snakes", () => {
    expect(move(CLASSIC, 0, 1, true)).toMatchObject({ landed: 1, to: 38, via: "ladder" });
    expect(move(CLASSIC, 12, 4, true)).toMatchObject({ landed: 16, to: 6, via: "snake" });
    expect(move(CLASSIC, 2, 3, true)).toMatchObject({ to: 5, via: null, steps: [3, 4, 5] });
  });
  it("bounces back from 100 with the exact-finish rule", () => {
    const m = move(CLASSIC, 97, 5, true);
    expect(m.steps).toEqual([98, 99, 100, 99, 98]);
    expect(m.bounced).toBe(true);
    // 98 is a snake head.
    expect(m.to).toBe(78);
    expect(move(CLASSIC, 97, 5, false).to).toBe(100);
    expect(move(CLASSIC, 97, 3, true).to).toBe(100);
  });
  it("makes random boards with no shared squares and nothing on 1 or 100", () => {
    let seed = 7;
    const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    for (let k = 0; k < 30; k++) {
      const b = randomBoard(rand);
      const ends = [...b.snakes, ...b.ladders].flat();
      expect(new Set(ends).size).toBe(ends.length);
      expect(ends).not.toContain(1);
      expect(ends).not.toContain(LAST);
      for (const [a, z] of b.ladders) expect(z).toBeGreaterThan(a);
      for (const [a, z] of b.snakes) expect(z).toBeLessThan(a);
    }
  });
});

describe("host", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("adds bots for a solo player and waits in setup", () => {
    const { st } = setup(["solo"]);
    expect(st().phase).toBe("setup");
    expect(st().seats).toHaveLength(4);
    expect(new Set(st().seats.map((s) => s.color)).size).toBe(4);
    expect(net.isState(JSON.parse(JSON.stringify(st())))).toBe(true);
  });

  it("only lets the current player roll, and moves their pawn", () => {
    const h = setup(["a", "b"]);
    h.begin(0);
    h.roll(3);
    h.host.onAction("b", { t: "ROLL" });
    expect(h.st().last).toBeNull();
    h.host.onAction("a", { t: "ROLL" });
    expect(h.st().last).toMatchObject({ by: "a", roll: 3, to: 3 });
    expect(h.st().seats[0].pos).toBe(3);
    expect(h.st().turn).toBe(1);
  });

  it("refuses rolls while the move is still animating", () => {
    const h = setup(["a", "b"]);
    h.begin(0);
    h.roll(3, 2);
    h.host.onAction("a", { t: "ROLL" });
    h.host.onAction("b", { t: "ROLL" });
    expect(h.st().seats[1].pos).toBe(0);
    vi.advanceTimersByTime(moveMs(3, null) + 1);
    h.host.onAction("b", { t: "ROLL" });
    expect(h.st().seats[1].pos).toBe(2);
  });

  it("a six rolls again; three sixes send you back to where the turn began", () => {
    const h = setup(["a", "b"]);
    h.begin(0);
    h.roll(6, 6, 6);
    h.host.onAction("a", { t: "ROLL" });
    expect(h.st().turn).toBe(0);
    vi.advanceTimersByTime(4000);
    h.host.onAction("a", { t: "ROLL" });
    expect(h.st().turn).toBe(0);
    expect(h.st().seats[0].pos).toBeGreaterThan(0);
    vi.advanceTimersByTime(4000);
    h.host.onAction("a", { t: "ROLL" });
    expect(h.st().last?.forfeit).toBe(true);
    expect(h.st().seats[0].pos).toBe(0);
    expect(h.st().turn).toBe(1);
  });

  it("bump sends the pawn you land on back to the start", () => {
    const h = setup(["a", "b"], { bump: true });
    h.begin(0);
    h.roll(2);
    h.st().seats[0].pos = 3; h.st().seats[1].pos = 5;
    h.host.onAction("a", { t: "ROLL" });
    expect(h.st().seats[0].pos).toBe(5);
    expect(h.st().seats[1].pos).toBe(0);
    expect(h.st().last?.bumped).toBe("b");
  });

  it("reaching 100 wins, and the game ends once the move has played out", () => {
    const h = setup(["a", "b"]);
    h.begin(0);
    h.roll(3);
    h.st().seats[0].pos = 97;
    h.host.onAction("a", { t: "ROLL" });
    expect(h.st().seats[0].pos).toBe(LAST);
    expect(h.st().winner).toBe("a");
    expect(h.st().phase).toBe("playing");
    settle();
    expect(h.st().phase).toBe("over");
  });

  it("bots play by themselves and a slow human is rolled for", () => {
    const h = setup(["solo"]);
    h.begin(0);
    const before = h.st().seq;
    vi.advanceTimersByTime(DEFAULT_RULES.turnSec * 1000 + 50);
    expect(h.st().seq).toBeGreaterThan(before);
    // Let a whole game run out on autopilot.
    for (let k = 0; k < 3000 && h.st().phase === "playing"; k++) vi.advanceTimersByTime(1000);
    expect(h.st().phase).toBe("over");
    expect(h.st().winner).not.toBeNull();
  });

  it("only the host changes rules and bots, and only in setup", () => {
    const h = setup(["a", "b"]);
    h.host.onAction("b", { t: "ADD_BOT" });
    expect(h.st().seats).toHaveLength(2);
    h.host.onAction("a", { t: "ADD_BOT" });
    expect(h.st().seats).toHaveLength(3);
    h.host.onAction("a", { t: "RULES", rules: { ...DEFAULT_RULES, randomBoard: true } });
    expect(h.st().rules.randomBoard).toBe(true);
    h.begin();
    h.host.onAction("a", { t: "ADD_BOT" });
    expect(h.st().seats).toHaveLength(3);
  });

  it("ends the game if everyone else leaves", () => {
    const h = setup(["a", "b"]);
    h.begin();
    h.host.onPlayerLeave("b");
    expect(h.st().phase).toBe("over");
    expect(h.st().winner).toBe("a");
  });

  it("is registered with an id and a title", () => {
    expect(game.id).toBe("snakes-ferdinand");
    expect(game.title).toBe("Snakes & Ferdinand");
  });
});
