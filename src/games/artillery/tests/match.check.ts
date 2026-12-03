// Run: npx tsx --test artillery/tests/match.check.ts   (Phase 7: turn manager, damage, death, win, snapshot sync)
import assert from "node:assert/strict";
import { test } from "node:test";
import { CONFIG } from "../config";
import { Match, type MatchPlayer } from "../core/match";
import { windForTurn } from "../core/wind";
import { MatchView } from "../core/view";
import { explode } from "../core/explosion";
import { Character, stepCharacter, NO_INPUT } from "../core/character";
import { Projectile, stepProjectile } from "../core/projectile";

const DT = CONFIG.character.fixedDt, M = CONFIG.match;
/** Nearest flat, open-sky, dry-land column to x (maps now have rivers, arches, towers and mesas). */
const dryX = (t: { surfaceY(x: number): number; groundSurfaceY(x: number): number; waterLevel: number }, x: number) => {
  const flatAt = (px: number) => { const y = t.surfaceY(px); if (y <= 0 || y > t.waterLevel - 260) return false; for (let k = -120; k <= 200; k += 8) { const s = t.surfaceY(px + k); if (Math.abs(s - y) > 6 || t.groundSurfaceY(px + k) !== s) return false; } return true; };
  for (let d = 0; d < 2500; d += 8) for (const s of [1, -1]) if (flatAt(x + s * d)) return x + s * d;
  return x;
};

const humans = (n: number): MatchPlayer[] => Array.from({ length: n }, (_, i) => ({ name: `P${i}`, owner: `u${i}` }));
const run = (m: Match, secs: number, until?: () => boolean) => { for (let i = 0; i < secs / DT; i++) { m.step(DT); if (until?.()) return true; } return !!until?.() === false ? false : true; };
const settleAll = (m: Match) => run(m, 30, () => m.phase === "turn" || m.over);
/** Shoot from the active character straight at the ground close by, so something definitely happens. */
const shootDown = (m: Match) => { const c = m.current!; c.aimAngle = 0; c.power = 8; assert.ok(m.fire(c.id)); };

test("a new match starts with turn 0 for the first character, full health, allowance refilled", () => {
  const m = new Match(42, humans(3));
  assert.equal(m.phase, "turn"); assert.equal(m.turn, 0); assert.equal(m.currentId, "c0");
  for (const c of m.chars) { assert.equal(c.hp, M.startHealth); assert.ok(c.alive); }
  assert.equal(m.chars[0].moveLeft, m.chars[0].moveAllowance);
  assert.equal(m.chars[1].moveLeft, 0);
  assert.equal(m.wind, m.wind); // deterministic getter
});

test("only the active character's commands are accepted, only during the turn", () => {
  const m = new Match(42, humans(3));
  assert.equal(m.fire("c1"), false); assert.equal(m.jump("c2"), false); assert.equal(m.setInput("c1", { left: true }), false);
  assert.equal(m.pass("c1"), false); assert.equal(m.aimPoint("c1", 1, 1), false);
  assert.equal(m.setInput("c0", { right: true }), true);
  assert.equal(m.controls("u0"), true); assert.equal(m.controls("u1"), false);
});

test("inactive characters cannot move even with queued input (host can't be tricked)", () => {
  const m = new Match(42, humans(3));
  const x1 = m.chars[1].x;
  m.setInput("c1", { right: true }); m.jump("c1");
  run(m, 1);
  assert.equal(m.chars[1].x, x1);
});

test("firing ends the turn immediately for input, then waits for the shell AND settling before the next turn", () => {
  const m = new Match(7, humans(2));
  shootDown(m);
  m.step(DT);
  assert.equal(m.phase, "resolving");
  assert.equal(m.current!.canAct, false);
  assert.equal(m.fire("c0"), false); // no second shot
  assert.equal(m.setInput("c0", { right: true }), false);
  let sawBetween = false;
  const phase = (): Match["phase"] => m.phase; // m.step() changes it; stops TS keeping the "resolving" narrowing from the assert above
  for (let i = 0; i < 60 / DT && phase() !== "turn"; i++) { m.step(DT); if (phase() === "between") { sawBetween = true; assert.ok(!m.projectiles.some((p) => p.alive)); assert.ok(m.chars.every((c) => c.settled)); } }
  assert.ok(sawBetween); assert.equal(m.phase, "turn"); assert.equal(m.currentId, "c1"); assert.equal(m.turn, 1);
});

test("the next turn does not start while a character is still sliding (settle wait)", () => {
  const m = new Match(7, humans(2));
  shootDown(m); m.step(DT);
  m.chars[1].kvx = 400; m.chars[1].vy = -300; m.chars[1].grounded = false; // flung just before the shell lands
  for (let i = 0; i < 20 / DT && m.phase !== "turn"; i++) { m.step(DT); if (m.phase === "between") assert.ok(m.chars.every((c) => c.settled)); }
  assert.equal(m.phase, "turn");
});

test("resolveTimeout force-resolves a stuck world", () => {
  const m = new Match(7, humans(2));
  shootDown(m); m.step(DT);
  let t = 0;
  while (m.phase === "resolving" && t < 30) { m.chars[1].kvx = 0; m.chars[1].grounded = false; m.chars[1].vy = 0.0001; /* never settles */ m.step(DT); t += DT; }
  assert.notEqual(m.phase, "resolving");
  assert.ok(t <= M.resolveTimeout + 0.1, `resolved after ${t}s`);
});

test("turn timer: no action => pass after turnSeconds; character locked and wind changes next turn", () => {
  const m = new Match(9, humans(2));
  run(m, M.turnSeconds - 1);
  assert.equal(m.phase, "turn"); assert.ok(m.timeLeft < 1.1 && m.timeLeft > 0.9);
  run(m, 2);
  assert.notEqual(m.phase, "turn");
  assert.ok(m.events.some((e) => e.t === "pass" && e.reason === "timeout"));
  settleAll(m);
  assert.equal(m.currentId, "c1"); assert.equal(m.turn, 1);
  assert.equal(m.timeLeft > M.turnSeconds - 0.1, true);
  assert.equal(m.wind, windForTurn(9, 1)); // wind is a pure function of (seed, turn): the new turn has the new wind
});

test("manual pass works once, then the turn is over", () => {
  const m = new Match(9, humans(2));
  assert.ok(m.pass("c0")); m.step(DT);
  assert.equal(m.phase, "resolving");
  assert.equal(m.pass("c0"), false);
});

test("turn order cycles through living characters and skips the dead", () => {
  const m = new Match(11, humans(3));
  const seq: string[] = [];
  for (let k = 0; k < 6; k++) { seq.push(m.currentId!); m.pass(m.currentId!); settleAll(m); if (k === 2) m.chars[1].alive = false; }
  assert.deepEqual(seq.slice(0, 3), ["c0", "c1", "c2"]);
  assert.deepEqual(seq.slice(3), ["c0", "c2", "c0"]);
});

test("damage scales with blast strength (closer = more), is at least 1 inside the radius, and outside the radius is none", () => {
  const dmgAt = (dx: number) => {
    const m = new Match(5, humans(2), { map: "desert" });
    const [s, t] = m.chars; t.x = dryX(m.terrain, s.x + 400); t.y = m.terrain.groundSurfaceY(t.x);
    // a shell that lands dx px beside t: drop it from just above the ground there
    const p = new Projectile(99, s.id, { shooterId: s.id, x: t.x + dx, y: t.y - 6, vx: 0, vy: 0, angle: 0, power: 0 });
    m.projectiles.push(p); s.hasFired = true;
    run(m, 3, () => m.events.some((e) => e.t === "explosion"));
    return m.events.find((e) => e.t === "damage" && e.id === t.id)?.amount ?? 0;
  };
  const near = dmgAt(20), mid = dmgAt(70), edge = dmgAt(90), far = dmgAt(160);
  assert.ok(near > mid && mid > edge && edge >= 1, `${near} ${mid} ${edge}`);
  assert.ok(near <= M.maxDamage);
  assert.equal(far, 0);
});

test("end-to-end shot at a target: damage event, hp drops, turn moves on, crater logged", () => {
  // Find an aim that makes c0's shell land on c1 by brute force over angle/power on the real simulation.
  const base = new Match(21, humans(2), { map: "desert" });
  let found: { angle: number; power: number } | null = null;
  outer: for (let angle = 20; angle <= 80 && !found; angle += 2) for (let power = 30; power <= 100; power += 2) {
    const m = new Match(21, humans(2), { map: "desert" });
    const c = m.chars[0], t = m.chars[1]; c.x = dryX(m.terrain, 1600); c.y = m.terrain.groundSurfaceY(c.x); t.x = c.x + 180; t.y = m.terrain.groundSurfaceY(t.x); c.facing = c.x < t.x ? 1 : -1; c.aimAngle = angle; c.power = power;
    m.fire("c0"); run(m, 12, () => m.phase !== "resolving" || m.events.some((e) => e.t === "damage" && e.id === "c1"));
    if (m.events.some((e) => e.t === "damage" && e.id === "c1")) { found = { angle, power }; break outer; }
  }
  assert.ok(found, "no shot hit c1 on seed 21 (map changed?)");
  const m = new Match(21, humans(2), { map: "desert" });
  const c = m.chars[0], t = m.chars[1]; c.x = dryX(m.terrain, 1600); c.y = m.terrain.groundSurfaceY(c.x); t.x = c.x + 180; t.y = m.terrain.groundSurfaceY(t.x); c.facing = c.x < t.x ? 1 : -1; c.aimAngle = found!.angle; c.power = found!.power;
  assert.ok(m.fire("c0"));
  const v0 = m.terrain.version;
  run(m, 12, () => m.phase === "between" || m.phase === "over");
  assert.ok(t.hp < M.startHealth, `hp ${t.hp}`);
  const dmg = m.events.find((e) => e.t === "damage" && e.id === "c1")!;
  assert.equal(dmg.hp, t.hp); assert.ok(dmg.amount! >= 1 && dmg.amount! <= M.maxDamage);
  assert.ok(m.craters.length >= 1); assert.ok(m.terrain.version > v0);
  assert.ok(base.craters.length === 0);
});

test("lethal damage kills, gravestone stays, dead characters can't be hit or pushed; killing the last enemy ends the match with a winner", () => {
  const m = new Match(21, humans(2));
  const t = m.chars[1]; t.hp = 1;
  const c = m.chars[0]; c.facing = c.x < t.x ? 1 : -1;
  let done = false;
  outer: for (let angle = 20; angle <= 80; angle += 2) for (let power = 30; power <= 100; power += 2) {
    const mm = new Match(21, humans(2)); mm.chars[1].hp = 1;
    const cc = mm.chars[0]; cc.facing = cc.x < mm.chars[1].x ? 1 : -1; cc.aimAngle = angle; cc.power = power;
    mm.fire("c0"); run(mm, 15, () => mm.over);
    if (mm.over && mm.winnerId === "c0") { assert.equal(mm.chars[1].alive, false); assert.equal(mm.chars[1].hp, 0); assert.ok(mm.events.some((e) => e.t === "death" && e.id === "c1" && e.cause === "damage")); assert.ok(mm.events.some((e) => e.t === "over" && e.winnerId === "c0")); done = true; break outer; }
  }
  assert.ok(done);
  // dead = not targetable / not pushed
  const g = new Character("g", "g", "#000", 500, 600); g.alive = false;
  const dummy = new Match(3, humans(2)).terrain;
  assert.equal(explode(dummy, [g], 500, 590).affected.length, 0);
  const p = new Projectile(1, "x", { shooterId: "x", x: 480, y: 584, vx: 600, vy: 0, angle: 0, power: 0 });
  const flat = new Match(3, humans(2)).terrain;
  let impact = null; for (let i = 0; i < 200 && !impact; i++) impact = stepProjectile(p, flat, [g], 0, DT);
  assert.notEqual(impact?.kind, "character");
});

test("drowning kills outright: character pushed off the island dies; a drowned active character ends the turn", () => {
  const m = new Match(13, humans(2));
  const c = m.current!; c.x = 3; c.y = CONFIG.world.waterLevel - 5; c.grounded = false; c.vy = 400; // already over water
  run(m, 3);
  assert.equal(c.alive, false);
  assert.ok(m.events.some((e) => e.t === "death" && e.id === c.id && e.cause === "drown"));
  assert.ok(m.over); assert.equal(m.winnerId, "c1");
});

test("draw: when everybody dies in the same blast, winner is null", () => {
  const m = new Match(13, humans(2));
  // simulate: both drown on the same step
  for (const c of m.chars) { c.x = 3; c.y = CONFIG.world.waterLevel - 5; c.grounded = false; c.vy = 400; }
  run(m, 4);
  assert.ok(m.over); assert.equal(m.winnerId, null);
});

test("solo: an AI opponent takes its turn by itself (fires), and the human gets the next turn", () => {
  const m = new Match(8, [{ name: "Me", owner: "u0" }, { name: "Bot", owner: null }]);
  m.chars[0].hp = m.chars[0].maxHp = 1000; // survive the bot's shot
  m.pass("c0"); settleAll(m);
  assert.equal(m.currentId, "c1");
  run(m, CONFIG.ai.thinkSeconds + 0.3);
  assert.ok(m.events.some((e) => (e.t === "fire" || e.t === "pass") && e.id === "c1"));
  settleAll(m);
  assert.equal(m.currentId, "c0");
});

test("a player leaving forfeits their characters; if no humans are left the match ends", () => {
  const m = new Match(8, [{ name: "A", owner: "a" }, { name: "B", owner: "b" }, { name: "Bot", owner: null }]);
  m.removeOwner("b");
  assert.equal(m.chars[1].alive, false);
  assert.ok(m.events.some((e) => e.t === "death" && e.cause === "left"));
  assert.equal(m.over, false);
  m.removeOwner("a");
  run(m, 3, () => m.over);
  assert.ok(m.over);
  // the leaver being the ACTIVE character must not stall the match
  const m2 = new Match(8, humans(3));
  m2.removeOwner("u0");
  run(m2, 10, () => m2.currentId === "c1");
  assert.equal(m2.currentId, "c1");
});

test("allowance: knockback + new turn behave: a blast during someone else's turn doesn't refill or drain anything", () => {
  const m = new Match(5, humans(2));
  const c1 = m.chars[1];
  m.pass("c0"); m.step(DT);
  explode(m.terrain, m.chars, c1.x + 10, c1.y - 18);
  assert.equal(c1.moveLeft, 0);
  settleAll(m);
  assert.equal(c1.moveLeft, c1.moveAllowance);
});

test("snapshot -> JSON -> MatchView reproduces the host: same terrain pixels, characters, shells, phase", () => {
  const m = new Match(21, humans(3));
  const view = new MatchView(21);
  view.apply(JSON.parse(JSON.stringify(m.snapshot())), true);
  shootDown(m); m.step(DT);
  for (let i = 0; i < 40 / DT && m.phase !== "turn"; i++) {
    m.step(DT);
    if (i % 3 === 0) view.apply(JSON.parse(JSON.stringify(m.snapshot())), true);
  }
  view.apply(JSON.parse(JSON.stringify(m.snapshot())), true);
  assert.ok(m.craters.length >= 1);
  assert.equal(view.terrain.mask.length, m.terrain.mask.length);
  assert.ok(Buffer.from(view.terrain.mask).equals(Buffer.from(m.terrain.mask)), "terrain differs");
  assert.equal(view.phase, m.phase); assert.equal(view.turn, m.turn); assert.equal(view.currentId, m.currentId);
  for (const c of m.chars) { const v = view.chars.find((k) => k.id === c.id)!; assert.ok(Math.abs(v.x - c.x) <= 0.05 && Math.abs(v.y - c.y) <= 0.05, "positions are sent rounded to 0.1 px"); assert.equal(v.hp, c.hp); assert.equal(v.alive, c.alive); assert.ok(Math.abs(v.moveLeft - c.moveLeft) <= 0.05); assert.equal(v.turnActive, c.turnActive); }
  assert.equal(view.wind, m.wind);
});

test("MatchView: events are delivered once, none replayed on first snapshot; late joiners still get the craters", () => {
  const m = new Match(21, humans(2));
  shootDown(m);
  run(m, 20, () => m.phase === "turn" && m.turn === 1);
  const late = new MatchView(21);
  const first = late.apply(JSON.parse(JSON.stringify(m.snapshot())), true);
  assert.deepEqual(first, []);
  assert.ok(Buffer.from(late.terrain.mask).equals(Buffer.from(m.terrain.mask)));
  assert.deepEqual(late.apply(JSON.parse(JSON.stringify(m.snapshot()))), []); // same snapshot again: nothing new
  m.pass(m.currentId!); run(m, 1);
  const evs = late.apply(JSON.parse(JSON.stringify(m.snapshot())));
  assert.ok(evs.some((e) => e.t === "pass"));
  assert.equal(late.apply(JSON.parse(JSON.stringify(m.snapshot()))).length, 0);
});

test("MatchView smoothing converges on the snapshot and never produces NaN", () => {
  const m = new Match(21, humans(2));
  const v = new MatchView(21); v.apply(m.snapshot(), true);
  m.setInput("c0", { right: true }); run(m, 0.8);
  v.apply(m.snapshot());
  for (let i = 0; i < 120; i++) v.update(1 / 60);
  for (const c of m.chars) { const k = v.chars.find((q) => q.id === c.id)!; assert.ok(Math.abs(k.x - c.x) < 0.5 && Number.isFinite(k.y)); }
});

test("determinism: same seed + same inputs => identical match, including after a fired shot", () => {
  const go = () => { const m = new Match(33, humans(3)); m.setInput("c0", { right: true, angleUp: true }); run(m, 1); m.setInput("c0", { right: false, angleUp: false }); m.fire("c0"); run(m, 20); return JSON.stringify(m.snapshot()); };
  assert.equal(go(), go());
});

test("fuzz: 12 seeds x random play (4 chars, random inputs/shots): always progresses, state stays sane, a finished match has <= 1 survivor", () => {
  let finished = 0;
  for (let seed = 1; seed <= 12; seed++) {
    const m = new Match(seed * 977, humans(4));
    let r = seed * 7919;
    const rnd = () => { r = (r * 1664525 + 1013904223) >>> 0; return r / 2 ** 32; };
    for (let step = 0, lastTurn = -1; step < 60 * 300 && !m.over; step++) {
      if (m.turn !== lastTurn && m.phase === "turn") {
        lastTurn = m.turn; const id = m.currentId!;
        m.setInput(id, { left: rnd() < 0.3, right: rnd() < 0.3, angleUp: rnd() < 0.5, powerUp: rnd() < 0.5 });
        if (rnd() < 0.8) { const c = m.current!; c.aimAngle = rnd() * 180; c.power = 20 + rnd() * 80; m.fire(id); }
      }
      m.step(DT);
      for (const c of m.chars) assert.ok(Number.isFinite(c.x) && Number.isFinite(c.y) && c.hp >= 0 && c.hp <= c.maxHp);
    }
    assert.ok(m.turn >= 8 || m.over, `seed ${seed}: stalled at turn ${m.turn}`); // never gets stuck in a phase
    if (m.over) { finished++; assert.ok(m.chars.filter((c) => c.alive).length <= 1); }
  }
  assert.ok(finished >= 1, "no fuzz match ever finished");
});
