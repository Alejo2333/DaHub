// Run: npx tsx --test artillery/tests/movement.check.ts   (Phase 3: per-turn movement allowance)
import assert from "node:assert/strict";
import { test } from "node:test";
import { CONFIG } from "../config";
import { beginTurn, Character, endTurn, NO_INPUT, respawn, spawnCharacters, stepCharacter, type CharacterInput } from "../core/character";
import { mulberry32 } from "../core/rng";
import { Terrain } from "../core/terrain";

const DT = CONFIG.character.fixedDt, ALLOW = CONFIG.character.moveAllowanceMeters * CONFIG.world.pixelsPerMeter;
const flat = (groundY = 600) => { const t = new Terrain(CONFIG.world.width, CONFIG.world.height); for (let y = groundY; y < t.height; y++) for (let x = 0; x < t.width; x++) t.mask[y * t.width + x] = 1; return t; };
const rect = (t: Terrain, x0: number, y0: number, x1: number, y1: number) => { for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) t.mask[y * t.width + x] = 1; };
const turnChar = (x = 800, y = 600) => { const c = new Character("a", "A", "#f00", x, y); beginTurn(c); return c; };
/** Steps and returns total horizontal path length (sum of |dx|), which is what the allowance must bound. */
const run = (t: Terrain, c: Character, input: Partial<CharacterInput> | ((i: number) => Partial<CharacterInput>), secs: number) => {
  let path = 0;
  for (let i = 0; i < secs / DT; i++) {
    const x0 = c.x, before = c.moveLeft;
    stepCharacter(t, c, { ...NO_INPUT, ...(typeof input === "function" ? input(i) : input) }, DT);
    const dx = Math.abs(c.x - x0); if (before > 0) path += dx; // once the allowance is gone only physics moves you (e.g. sliding down a steep slope): not walking
    assert.ok(c.moveLeft <= before + 1e-9, "moveLeft must never increase mid-turn");
  }
  return path;
};

test("default allowance is 2 m = 80 px and is configurable", () => {
  assert.equal(ALLOW, 80);
  const c = new Character("a", "A", "#f00", 0, 0);
  assert.equal(c.moveAllowance, 80); assert.equal(c.moveLeft, 0);
});

test("holding a direction stops at exactly the allowance and stays stopped", () => {
  const t = flat(), c = turnChar(), x0 = c.x;
  const path = run(t, c, { right: true }, 5);
  assert.ok(Math.abs(c.x - x0 - ALLOW) < 1e-6, `moved ${c.x - x0}`); assert.ok(path <= ALLOW + 1e-6);
  assert.equal(c.moveLeft, 0); assert.equal(c.moving, false);
  assert.equal(run(t, c, { right: true }, 2) + run(t, c, { left: true }, 2), 0);
});

test("turning around does not recover allowance (cumulative distance)", () => {
  const t = flat(), c = turnChar(), x0 = c.x;
  const p1 = run(t, c, { right: true }, 0.5);   // ~45 px
  const p2 = run(t, c, { left: true }, 3);       // uses only what's left
  assert.ok(p1 + p2 <= ALLOW + 1e-6 && Math.abs(p1 + p2 - ALLOW) < 1e-6, `total ${p1 + p2}`);
  assert.equal(c.moveLeft, 0);
  assert.ok(Math.abs(c.x - (x0 + p1 - p2)) < 1e-6);
});

test("moving less than the max is allowed and leaves the remainder", () => {
  const t = flat(), c = turnChar();
  const p = run(t, c, { right: true }, 0.2);
  assert.ok(p > 10 && p < 25); assert.ok(Math.abs(c.moveLeft - (ALLOW - p)) < 1e-6);
  run(t, c, {}, 1); assert.ok(Math.abs(c.moveLeft - (ALLOW - p)) < 1e-6, "idle costs nothing");
});

test("EXPLOIT: rapid left/right oscillation cannot exceed the allowance", () => {
  const t = flat(), c = turnChar();
  const path = run(t, c, (i) => (i % 2 ? { left: true } : { right: true }), 10);
  assert.ok(path <= ALLOW + 1e-6, `path ${path}`);
});

test("EXPLOIT: jumping (even repeatedly) does not reset or bypass the allowance", () => {
  const t = flat(), c = turnChar(), x0 = c.x;
  const path = run(t, c, (i) => ({ right: true, jump: i % 5 === 0 }), 8);
  assert.ok(path <= ALLOW + 1e-6, `path ${path}`); assert.ok(c.x - x0 <= ALLOW + 1e-6); assert.equal(c.moveLeft, 0);
});

test("air drift is charged too; with 0 left you can still jump but only vertically", () => {
  const t = flat(), c = turnChar(); run(t, c, {}, 0.1);
  stepCharacter(t, c, { ...NO_INPUT, jump: true, right: true }, DT);
  run(t, c, { right: true }, 0.3); // airborne, drifting
  assert.ok(c.moveLeft < ALLOW && c.moveLeft > 0 && !c.grounded === (c.y < 600));
  run(t, c, { right: true }, 3); assert.equal(c.moveLeft, 0);
  const x = c.x; run(t, c, (i) => ({ right: true, left: false, jump: i === 0 }), 2);
  assert.equal(c.x, x); // jump with no allowance: no horizontal travel
});

test("falling costs nothing and never refunds", () => {
  const t = flat(), c = turnChar(); run(t, c, { right: true }, 0.3);
  const left = c.moveLeft, x = c.x;
  for (let y = 600; y < 750; y++) for (let xx = (x | 0) - 60; xx < x + 60; xx++) t.mask[y * t.width + (xx | 0)] = 0; // pit
  run(t, c, {}, 1);
  assert.ok(c.y > 600 && c.x === x && c.moveLeft === left);
});

test("blocked movement (wall) is free; slopes charge horizontal distance only", () => {
  const t = flat(); rect(t, 840, 540, 900, 600);                 // tall wall
  const c = turnChar(); const p = run(t, c, { right: true }, 3);
  assert.ok(p > 30 && p < 36, `path ${p}`);                      // stops ~6px (half body) short of the wall at x=840
  assert.ok(Math.abs(c.moveLeft - (ALLOW - p)) < 1e-6, `pressing into a wall must not burn allowance (left ${c.moveLeft}, path ${p})`);
  const t2 = flat(); for (let x = 900; x < 1000; x++) rect(t2, x, 600 - (x - 900) / 2 | 0, x + 1, 600); // gentle ramp
  const d = turnChar(850); const x0 = d.x; const q = run(t2, d, { right: true }, 4);
  assert.ok(Math.abs(q - (d.x - x0)) < 1e-6 && Math.abs(q - ALLOW) < 1e-6, `slope charged ${q} for dx ${d.x - x0}`);
});

test("beginTurn refills, endTurn locks, respawn does not refill, characters start locked", () => {
  const t = flat(), c = turnChar(); run(t, c, { right: true }, 3); assert.equal(c.moveLeft, 0);
  beginTurn(c); assert.equal(c.moveLeft, ALLOW);
  run(t, c, { left: true }, 0.2); endTurn(c); const x = c.x;
  assert.equal(run(t, c, { left: true }, 2), 0); assert.equal(c.x, x);
  respawn(c); assert.equal(c.moveLeft, 0);
  const fresh = new Character("b", "B", "#0f0", 500, 600); assert.equal(run(t, fresh, { right: true }, 2), 0);
});

test("per-character allowance override works", () => {
  const t = flat(), c = new Character("a", "A", "#f00", 800, 600); c.moveAllowance = 40; beginTurn(c);
  assert.ok(Math.abs(run(t, c, { right: true }, 3) - 40) < 1e-6);
});

test("facing can change with no allowance left (needed for aiming later)", () => {
  const t = flat(), c = turnChar(); run(t, c, { right: true }, 3);
  run(t, c, { left: true }, 0.1); assert.equal(c.facing, -1);
});

test("fuzz: random inputs over many turns never exceed the allowance per turn", () => {
  for (let seed = 1; seed <= 20; seed++) {
    const t = Terrain.generate(seed), r = mulberry32(seed), chars = spawnCharacters(t, seed);
    for (let turn = 0; turn < 6; turn++) {
      const c = chars[turn % chars.length]; beginTurn(c);
      const path = run(t, c, () => ({ left: r() < 0.45, right: r() < 0.45, jump: r() < 0.05 }), 8);
      // + a couple of px: nudgeOut() slides a character out of an overhang it was squeezed under (an unmetered physics fix, not walking)
      assert.ok(path <= ALLOW + CONFIG.character.wallHalfWidth + 3, `seed ${seed} turn ${turn} path ${path}`);
      endTurn(c);
    }
  }
});
