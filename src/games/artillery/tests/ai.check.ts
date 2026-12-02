// Run: npx tsx --test artillery/tests/ai.check.ts   (Phase 9: AI planning, difficulty, Match integration, determinism)
import assert from "node:assert/strict";
import { test } from "node:test";
import { CONFIG } from "../config";
import { planShot, scoreImpact, simulateShot, type AiLevel } from "../core/ai";
import { Match, type MatchPlayer } from "../core/match";
import { mulberry32 } from "../core/rng";

const DT = CONFIG.character.fixedDt;
const bots = (n: number, level?: AiLevel): MatchPlayer[] => Array.from({ length: n }, (_, i) => ({ name: `B${i}`, owner: null, level }));
const world = (m: Match) => ({ terrain: m.terrain, chars: m.chars, wind: m.wind });
const runUntil = (m: Match, secs: number, pred: () => boolean) => { for (let i = 0; i < secs / DT; i++) { m.step(DT); if (pred()) return true; } return false; };

test("planShot is pure: it does not touch the world, the shooter's ammo or aim", () => {
  const m = new Match(11, [{ owner: "u" }, { owner: null }]);
  const me = m.chars[0], before = JSON.stringify(m.snapshot());
  const plan = planShot(world(m), me, "hard", mulberry32(1));
  assert.ok(plan);
  assert.equal(JSON.stringify(m.snapshot()), before);
});

test("planShot is deterministic for the same rng seed", () => {
  const m = new Match(11, bots(3));
  const a = planShot(world(m), m.chars[0], "normal", mulberry32(5)), b = planShot(world(m), m.chars[0], "normal", mulberry32(5));
  assert.deepEqual(a, b);
});

test("the plan's aim point reproduces the planned facing, angle and power through the normal aiming command", () => {
  const m = new Match(21, [{ owner: null }, { owner: null }]);
  for (let i = 0; i < 60; i++) m.step(DT); // let the freshly spawned characters land first (the aim origin follows the body)
  const me = m.chars[0], plan = planShot(world(m), me, "normal", mulberry32(3))!;
  assert.ok(plan);
  assert.ok(m.select(me.id, plan.weapon)); assert.ok(m.aimPoint(me.id, plan.aim.x, plan.aim.y));
  m.step(DT);
  assert.equal(me.facing, plan.facing);
  assert.ok(Math.abs(me.aimAngle - plan.angle) < 1e-6, `${me.aimAngle} vs ${plan.angle}`);
  assert.ok(Math.abs(me.power - plan.power) < 1e-6);
});

test("hard AI usually hits something on the first turn across many maps (the dry run is exact)", () => {
  let hits = 0, N = 12;
  for (let seed = 1; seed <= N; seed++) {
    const m = new Match(seed * 97, bots(2, "hard"));
    const me = m.chars[0], plan = planShot(world(m), me, "hard", mulberry32(seed))!;
    if (!plan) continue;
    const r = simulateShot(world(m), me, plan.weapon, plan.facing, plan.angle, plan.power)!;
    const s = scoreImpact(world(m), me, plan.weapon, r.impact, 1);
    if (s.target) hits++;
  }
  assert.ok(hits >= N * 0.75, `hard AI damaged an enemy on only ${hits}/${N} maps`);
});

test("difficulty: hard deals more damage than easy over a batch of first shots", () => {
  const total = (level: AiLevel) => {
    let sum = 0;
    for (let seed = 1; seed <= 12; seed++) {
      const m = new Match(seed * 31, bots(2, level)), me = m.chars[0];
      const plan = planShot(world(m), me, level, mulberry32(seed));
      if (!plan) continue;
      const r = simulateShot(world(m), me, plan.weapon, plan.facing, plan.angle, plan.power);
      if (r) sum += scoreImpact(world(m), me, plan.weapon, r.impact, 0).value;
    }
    return sum;
  };
  assert.ok(total("hard") > total("easy"), `hard ${total("hard")} <= easy ${total("easy")}`);
});

test("easy AI only uses shell/mini; it never spends limited weapons", () => {
  for (let seed = 1; seed <= 8; seed++) {
    const m = new Match(seed, bots(2, "easy"));
    const plan = planShot(world(m), m.chars[0], "easy", mulberry32(seed));
    if (plan) assert.ok(plan.weapon === "shell" || plan.weapon === "mini");
  }
});

test("the AI never picks an empty weapon", () => {
  const m = new Match(5, bots(2, "hard"));
  m.chars[0].ammo.heavy = 0; m.chars[0].ammo.grenade = 0;
  for (let s = 1; s <= 5; s++) { const p = planShot(world(m), m.chars[0], "hard", mulberry32(s)); if (p) assert.ok(p.weapon === "shell" || p.weapon === "mini"); }
});

test("no enemies alive, or no usable weapon => no plan (the match would pass)", () => {
  const m = new Match(5, bots(2));
  m.chars[1].alive = false;
  assert.equal(planShot(world(m), m.chars[0], "normal", mulberry32(1)), null);
  const m2 = new Match(5, bots(2));
  m2.chars[0].ammo.shell = 0; m2.chars[0].ammo.mini = 0; m2.chars[0].ammo.heavy = 0; m2.chars[0].ammo.grenade = 0;
  assert.equal(planShot(world(m2), m2.chars[0], "normal", mulberry32(1)), null);
});

test("an AI vs AI match plays real turns (aims, then fires)", () => {
  const m = new Match(33, bots(2, "hard"));
  const seenAim: number[] = [];
  const fired = runUntil(m, 10, () => { if (m.phase === "turn" && m.current!.aimAngle !== CONFIG.aim.defaultAngle) seenAim.push(m.phaseTime); return m.events.some((e) => e.t === "fire"); });
  assert.ok(fired, "bot never fired");
  assert.ok(seenAim.length > 0, "bot should aim before firing (visible to players)");
  assert.equal(m.events.find((e) => e.t === "fire")!.id, "c0");
});

test("AI matches finish: every turn is taken by the bots, no stalls, and the winner is one of them (fuzz over seeds)", () => {
  for (const seed of [1, 2, 3, 4, 5, 6]) {
    const m = new Match(seed * 1013, bots(3, "normal"));
    const done = runUntil(m, 20 * 60 * 3, () => m.over);
    assert.ok(done, `seed ${seed}: match never ended (turn ${m.turn}, phase ${m.phase})`);
    assert.ok(m.chars.filter((c) => c.alive).length <= 1);
  }
});

test("AI matches are deterministic: same seed, same events", () => {
  const run = () => { const m = new Match(77, bots(3, "normal")); runUntil(m, 60, () => m.over); return JSON.stringify(m.snapshot()); };
  assert.equal(run(), run());
});

test("a bot acts only on its own turn: while the human is up, nothing is fired or passed for the bot", () => {
  const m = new Match(8, [{ owner: "u0" }, { owner: null }]);
  m.chars[0].hp = m.chars[0].maxHp = 1000; // the human must survive the bot's shot for this check
  m.pass("c0");
  assert.ok(runUntil(m, 30, () => m.phase === "turn" && m.currentId === "c1"));
  assert.ok(runUntil(m, 30, () => m.phase === "turn" && m.currentId === "c0")); // bot has played, human is up again
  const n = m.events.length;
  { const before = JSON.stringify(m.events); for (let i = 0; i < 5 * 60; i++) m.step(DT); assert.equal(JSON.stringify(m.events), before, "events appeared during the human's turn"); }
  assert.ok(n > 0);
});

test("planning is fast enough for the host (< 1.5 s worst case per plan with all weapons)", () => {
  let worst = 0;
  for (let seed = 1; seed <= 4; seed++) {
    const m = new Match(seed * 7, bots(4, "hard"));
    const t0 = performance.now(); planShot(world(m), m.chars[0], "hard", mulberry32(seed)); worst = Math.max(worst, performance.now() - t0);
  }
  console.log(`worst plan time: ${worst.toFixed(0)} ms`);
  assert.ok(worst < 1500, `plan took ${worst} ms`);
});
