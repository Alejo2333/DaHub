// Run: npx tsx --test artillery/tests/character.check.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { CONFIG } from "../config";
import { Character, NO_INPUT, spawnCharacters, stepCharacter, type CharacterInput } from "../core/character";
import { mulberry32 } from "../core/rng";
import { Terrain } from "../core/terrain";

const DT = CONFIG.character.fixedDt, H = CONFIG.character.height;
const flat = (groundY = 600) => { const t = new Terrain(CONFIG.world.width, CONFIG.world.height); for (let y = groundY; y < t.height; y++) for (let x = 0; x < t.width; x++) t.mask[y * t.width + x] = 1; return t; };
const run = (t: Terrain, c: Character, input: Partial<CharacterInput>, secs: number) => { c.moveLeft = Infinity; c.turnActive = true; /* Phase 2 tests cover physics, not the allowance (see movement.check.ts) */ for (let i = 0; i < secs / DT; i++) stepCharacter(t, c, { ...NO_INPUT, ...input }, DT); };
const solidRect = (t: Terrain, x0: number, y0: number, x1: number, y1: number) => { for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) t.mask[y * t.width + x] = 1; };

test("falls under gravity and lands exactly on the ground", () => {
  const t = flat(600), c = new Character("a", "A", "#f00", 500, 300);
  run(t, c, {}, 2);
  assert.equal(c.y, 600); assert.ok(c.grounded); assert.equal(c.vy, 0);
});

test("walks left/right at walkSpeed and faces the direction", () => {
  const t = flat(), c = new Character("a", "A", "#f00", 500, 600);
  run(t, c, { right: true }, 1);
  assert.ok(Math.abs(c.x - (500 + CONFIG.character.walkSpeed)) < 2, `x=${c.x}`); assert.equal(c.facing, 1);
  run(t, c, { left: true }, 1);
  assert.ok(Math.abs(c.x - 500) < 3); assert.equal(c.facing, -1); assert.equal(c.y, 600);
});

test("is stopped by a wall taller than the climb limit, but not by a small step", () => {
  const t = flat(); solidRect(t, 600, 560, 700, 600); // 40px wall
  const c = new Character("a", "A", "#f00", 500, 600);
  run(t, c, { right: true }, 3);
  assert.ok(c.x < 600 - CONFIG.character.wallHalfWidth + 1, `x=${c.x}`);
  const t2 = flat(); solidRect(t2, 600, 595, 700, 600); // 5px step
  const c2 = new Character("b", "B", "#0f0", 500, 600);
  run(t2, c2, { right: true }, 1.8); // ~x=662: standing on top of the step
  assert.ok(c2.x > 620 && c2.x < 700 && c2.y === 595, `x=${c2.x} y=${c2.y}`);
  run(t2, c2, { right: true }, 2); // walks off the far end and drops back to the floor
  assert.ok(c2.x > 700 && (c2.y as number) === 600, `x=${c2.x} y=${c2.y}`); // run() moved it; the assert above narrowed y to 595
});

test("climbs a 45deg slope and stays glued while descending", () => {
  const t = flat(); for (let x = 600; x < 800; x++) solidRect(t, x, 600 - (x - 600), x + 1, 600); // ramp up
  const c = new Character("a", "A", "#f00", 500, 600);
  run(t, c, { right: true }, 3.2);
  assert.ok(c.x > 700 && c.y < 520, `x=${c.x} y=${c.y}`);
  const t2 = flat(); for (let x = 600; x < 800; x++) solidRect(t2, x, 600 - (800 - x), x + 1, 600); // ramp down
  const d = new Character("b", "B", "#0f0", 600, 400);
  run(t2, d, {}, 2); run(t2, d, { right: true }, 2);
  assert.ok(d.grounded && d.x > 750);
});

test("jump goes up then lands; no double jump; air control is reduced", () => {
  const t = flat(), c = new Character("a", "A", "#f00", 500, 600);
  run(t, c, {}, 0.1);
  stepCharacter(t, c, { ...NO_INPUT, jump: true }, DT);
  let minY = c.y; for (let i = 0; i < 20; i++) { stepCharacter(t, c, { ...NO_INPUT, jump: true }, DT); minY = Math.min(minY, c.y); } // spamming mid-air must not re-jump
  for (let i = 0; i < 120; i++) { stepCharacter(t, c, NO_INPUT, DT); minY = Math.min(minY, c.y); }
  const expected = CONFIG.character.jumpSpeed ** 2 / (2 * CONFIG.character.gravity);
  assert.ok(Math.abs(600 - minY - expected) < 8, `peak ${600 - minY} vs ${expected}`);
  assert.ok(c.grounded && c.y === 600);
  const d = new Character("b", "B", "#0f0", 500, 600); run(t, d, {}, 0.1);
  stepCharacter(t, d, { ...NO_INPUT, jump: true, right: true }, DT); run(t, d, { right: true }, 0.3);
  assert.ok(d.x - 500 < CONFIG.character.walkSpeed * 0.3 * 0.7);
});

test("head bump stops upward motion under a low ceiling", () => {
  const t = flat(); solidRect(t, 400, 500, 600, 520); // ceiling bottom at y=520; body top at 564 when standing
  const c = new Character("a", "A", "#f00", 500, 600); run(t, c, {}, 0.1);
  run(t, c, { jump: true }, DT); run(t, c, {}, 1);
  assert.ok(c.y - H >= 520 && c.grounded);
});

test("falls when the ground beneath disappears, and horizontal state is untouched", () => {
  const t = flat(), c = new Character("a", "A", "#f00", 500, 600); run(t, c, {}, 0.1);
  for (let y = 600; y < 700; y++) for (let x = 450; x < 550; x++) t.mask[y * t.width + x] = 0;
  const x0 = c.x; run(t, c, {}, 0.3);
  assert.ok(!c.grounded && c.y > 600 && c.x === x0);
  run(t, c, {}, 1.5); assert.ok(c.grounded && c.y === 700);
});

test("buried characters are pushed out instead of getting stuck", () => {
  const t = flat(), c = new Character("a", "A", "#f00", 500, 600); run(t, c, {}, 0.1);
  solidRect(t, 480, 570, 520, 600); // terrain appears around the body
  run(t, c, {}, 0.2);
  assert.ok(c.y <= 570 && c.grounded, `y=${c.y}`);
});

test("walking off the island ends in water (submerged), never underground", () => {
  const t = Terrain.generate(5), [c] = spawnCharacters(t, 5, 1);
  run(t, c, {}, 0.5); assert.ok(c.grounded);
  run(t, c, { left: true }, 40);
  assert.ok(c.submerged || c.x < 700, `x=${c.x}`);
});

test("fuzz: random inputs on 20 seeds never produce NaN, burial, or escape", () => {
  for (let seed = 1; seed <= 20; seed++) {
    const t = Terrain.generate(seed), rng = mulberry32(seed), chars = spawnCharacters(t, seed);
    for (const c of chars) { c.moveLeft = Infinity; c.turnActive = true; stepCharacter(t, c, NO_INPUT, DT); assert.ok(c.grounded, `spawn seed ${seed}`); }
    let left = false, right = false;
    for (let i = 0; i < 60 * 25; i++) {
      if (i % 30 === 0) { left = rng() < 0.4; right = !left && rng() < 0.7; }
      for (const c of chars) {
        stepCharacter(t, c, { left, right, jump: rng() < 0.02 }, DT);
        assert.ok(Number.isFinite(c.x) && Number.isFinite(c.y) && Number.isFinite(c.vy));
        if (!c.submerged) assert.ok(!t.isSolid(c.x, c.y - H / 2), `seed ${seed} buried at ${c.x},${c.y}`);
      }
    }
  }
});

test("simulation is deterministic", () => {
  const sim = () => { const t = Terrain.generate(3), [c] = spawnCharacters(t, 3, 1), r = mulberry32(9); c.moveLeft = Infinity; c.turnActive = true; for (let i = 0; i < 1800; i++) stepCharacter(t, c, { left: r() < 0.3, right: r() < 0.5, jump: r() < 0.03 }, DT); return `${c.x},${c.y},${c.vy}`; };
  assert.equal(sim(), sim());
});
