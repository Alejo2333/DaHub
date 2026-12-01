// Run: npx tsx --test artillery/tests/explosion.check.ts   (Phase 6: craters, partial re-render, knockback, settling)
import assert from "node:assert/strict";
import { test } from "node:test";
import { CONFIG } from "../config";
import { applyKnockback, beginTurn, Character, NO_INPUT, respawn, stepCharacter } from "../core/character";
import { DEFAULT_EXPLOSION, explode, explodeImpact, impactExplodes } from "../core/explosion";
import { mulberry32 } from "../core/rng";
import { SHADE_DEPTH, Terrain } from "../core/terrain";

const W = CONFIG.world.width, H = CONFIG.world.height, DT = CONFIG.character.fixedDt, E = CONFIG.explosion, CH = CONFIG.character.height;
const flat = (groundY = 600) => { const t = new Terrain(W, H); for (let y = groundY; y < H; y++) for (let x = 0; x < W; x++) t.mask[y * W + x] = 1; return t; };
const mk = (id: string, x: number, y = 600) => new Character(id, id, "#f00", x, y);
const settle = (t: Terrain, cs: Character[], steps = 900) => { for (let i = 0; i < steps; i++) for (const c of cs) stepCharacter(t, c, NO_INPUT, DT); };
const count = (t: Terrain) => t.mask.reduce((a, b) => a + b, 0);
const near = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} vs ${b}`);

test("carveCircle removes exactly the disc, nothing else, and bumps version once", () => {
  const t = flat(), before = Uint8Array.from(t.mask), v = t.version, cx = 1000, cy = 620, r = 45;
  const rect = t.carveCircle(cx, cy, r)!;
  assert.ok(rect); assert.equal(t.version, v + 1);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const inside = (x - cx) ** 2 + (y - cy) ** 2 <= r * r, i = y * W + x;
    assert.equal(t.mask[i], inside ? 0 : before[i], `${x},${y}`);
  }
  assert.equal(t.carveCircle(cx, cy, r), null); // already empty: no change, no version bump
  assert.equal(t.version, v + 1);
  assert.equal(t.carveCircle(1000, 100, 30), null); // pure air
});

test("carving at the map edges is clipped safely (left/right/top/bottom)", () => {
  const t = flat(300);
  for (const [x, y] of [[0, 400], [W - 1, 400], [-20, 400], [W + 20, 400], [1000, 0], [1000, H - 1], [1000, H + 30], [0, 0]] as const) {
    const r = t.carveCircle(x, y, 60);
    if (r) assert.ok(r.x >= 0 && r.y >= 0 && r.x + r.w <= W && r.y + r.h <= H);
  }
  assert.equal(t.mask.length, W * H);
});

test("terrain below the map bottom stays solid even if the bottom rows are carved out of the mask", () => {
  const t = flat(); t.carveCircle(1000, H - 1, 80);
  assert.ok(t.isSolid(1000, H)); assert.ok(t.isSolid(1000, H + 100));
});

test("toRGBARegion equals the same rectangle of toRGBA (incl. the shading look-behind)", () => {
  const t = Terrain.generate(5), full = t.toRGBA();
  for (const [x0, y0, x1, y1] of [[0, 0, 100, 100], [500, 380, 700, 700], [1200, 500, 1203, 502], [2300, 900, 2399, 999]] as const) {
    const r = t.toRGBARegion(x0, y0, x1, y1);
    for (let y = 0; y < r.h; y++) for (let x = 0; x < r.w; x++) for (let k = 0; k < 4; k++)
      assert.equal(r.data[(y * r.w + x) * 4 + k], full[((r.y + y) * W + r.x + x) * 4 + k], `${r.x + x},${r.y + y}`);
  }
});

test("patching only the dirty rects gives exactly the full re-render (30 random craters, 5 seeds, incl. edges and stacked)", () => {
  const rnd = mulberry32(3);
  for (let seed = 1; seed <= 5; seed++) {
    const t = Terrain.generate(seed), img = t.toRGBA();
    for (let k = 0; k < 30; k++) {
      const x = rnd() < 0.15 ? (rnd() < 0.5 ? 5 : W - 5) : 200 + rnd() * (W - 400), y = 150 + rnd() * 600, r = 20 + rnd() * 60;
      const d = t.carveCircle(x, y, r);
      if (!d) continue;
      const reg = t.toRGBARegion(d.x, d.y, d.x + d.w - 1, d.y + d.h - 1);
      for (let yy = 0; yy < reg.h; yy++) img.set(reg.data.subarray(yy * reg.w * 4, (yy + 1) * reg.w * 4), ((reg.y + yy) * W + reg.x) * 4);
    }
    const fresh = t.toRGBA();
    assert.ok(img.every((v, i) => v === fresh[i]), `seed ${seed}: patched image differs from full render`);
  }
  assert.ok(SHADE_DEPTH >= 70);
});

test("dirtyLog records every carve with consecutive versions", () => {
  const t = flat(), v0 = t.version;
  t.carveCircle(500, 620, 30); t.carveCircle(900, 620, 30); t.carveCircle(500, 620, 30); // third is a no-op
  assert.deepEqual(t.dirtyLog.map((d) => d.version), [v0 + 1, v0 + 2]);
});

test("explosion pushes characters away from the centre, falling off linearly, none outside the blast radius", () => {
  const t = flat(), x = 1000, y = 600;
  const near1 = mk("n", x + 30), far = mk("f", x + 80), out = mk("o", x + 130), left = mk("l", x - 30);
  const ex = explode(t, [near1, far, out, left], x, y - CH / 2);
  assert.deepEqual(ex.affected.map((a) => a.id).sort(), ["f", "l", "n"]);
  const s = Object.fromEntries(ex.affected.map((a) => [a.id, a.strength]));
  assert.ok(s.n > s.f && s.f > 0); near(s.n, 1 - 30 / DEFAULT_EXPLOSION.blastRadius); near(s.n, s.l);
  assert.ok(near1.kvx > 0 && far.kvx > 0 && left.kvx < 0 && out.kvx === 0);
  assert.ok(near1.kvx > far.kvx); near(near1.kvx, -left.kvx);
  assert.ok(near1.vy < 0, "tossed upward");
});

test("blast exactly at a character's centre throws straight up", () => {
  const t = flat(), c = mk("a", 1000);
  explode(t, [c], 1000, 600 - CH / 2);
  assert.equal(c.kvx, 0); assert.ok(c.vy < 0);
});

test("explosion knockback never touches the movement allowance (even at 0, even when blocked)", () => {
  const t = flat(), c = mk("a", 1000);
  beginTurn(c); c.moveLeft = 37.5;
  explode(t, [c], 1030, 600 - CH / 2);
  settle(t, [c], 600);
  assert.equal(c.moveLeft, 37.5);
  assert.ok(c.x < 1000, "pushed away (left)");
  const d = mk("d", 1000); d.moveLeft = 0; // out of allowance: still gets pushed
  explode(t, [d], 970, 600 - CH / 2); settle(t, [d], 600);
  assert.ok(d.x > 1000); assert.equal(d.moveLeft, 0);
  const e = mk("e", 1000); // not even your turn
  explode(t, [e], 1030, 600 - CH / 2); settle(t, [e], 600);
  assert.ok(e.x < 1000); assert.equal(e.moveLeft, 0); assert.equal(e.turnActive, false);
});

test("a pushed character slides, lands, and comes to rest (settled); friction ends the slide", () => {
  const t = flat(), c = mk("a", 1000);
  settle(t, [c], 5); assert.ok(c.settled);
  explode(t, [c], 1040, 600 - CH / 2);
  stepCharacter(t, c, NO_INPUT, DT);
  assert.equal(c.settled, false);
  settle(t, [c], 600);
  assert.ok(c.settled); assert.equal(c.kvx, 0); assert.equal(c.y, 600);
  assert.ok(c.x < 1000 && c.x > 1000 - 400, `x=${c.x}`);
});

test("pushing into a wall stops the push and never embeds the character", () => {
  const t = flat();
  for (let y = 300; y < 600; y++) for (let x = 940; x < 960; x++) t.mask[y * W + x] = 1; // wall left of the character
  const c = mk("a", 975); settle(t, [c], 5);
  applyKnockback(c, -700, -50);
  settle(t, [c], 300);
  assert.ok(c.x >= 960 + CONFIG.character.wallHalfWidth - 1, `x=${c.x}`);
  assert.ok(c.settled && c.kvx === 0);
});

test("ground removed under a character drops them into the crater; a destroyed platform drops its occupant", () => {
  const t = flat(), c = mk("a", 1000); settle(t, [c], 5);
  t.carveCircle(1000, 640, 45); // crater whose top is below... under the feet: bowl from y=595..685
  settle(t, [c], 300);
  assert.ok(c.y > 600 && c.grounded, `y=${c.y}`);
  const p = new Terrain(W, H); p.fillEllipse(1500, 400, 90, 16);
  const d = mk("d", 1500, 384); settle(p, [d], 5);
  assert.ok(d.grounded);
  p.carveCircle(1500, 400, 100);
  settle(p, [d], 120);
  assert.ok(d.y > 500 || d.submerged, "fell with no ground below");
});

test("explosions fling characters off the island into the water (submerged), and submerged ones are ignored later", () => {
  const t = Terrain.generate(42), edge = mk("e", 60, t.groundSurfaceY(60)); settle(t, [edge], 60);
  explode(t, [edge], 100, edge.y - CH / 2);
  settle(t, [edge], 600);
  assert.ok(edge.x < 60 || edge.submerged || edge.grounded);
  edge.submerged = true;
  const kvx = edge.kvx; explode(t, [edge], edge.x + 10, edge.y - CH / 2);
  assert.equal(edge.kvx, kvx);
});

test("respawn clears any knock velocity", () => {
  const c = mk("a", 100); c.kvx = 300; respawn(c); assert.equal(c.kvx, 0);
});

test("impactExplodes: ground and direct hits only; water/out/timeout don't carve", () => {
  const t = flat(), n = count(t);
  for (const kind of ["water", "out", "timeout"] as const) { assert.equal(impactExplodes({ kind, x: 1000, y: 620 }), false); assert.equal(explodeImpact(t, [], { kind, x: 1000, y: 620 }), null); }
  assert.equal(count(t), n);
  assert.ok(explodeImpact(t, [], { kind: "terrain", x: 1000, y: 620 })); assert.ok(count(t) < n);
  assert.ok(explodeImpact(t, [], { kind: "character", x: 1400, y: 620, targetId: "b" }));
});

test("determinism: same explosions in the same order give identical terrain and characters", () => {
  const run = () => {
    const t = Terrain.generate(8), cs = [mk("a", 900, t.groundSurfaceY(900)), mk("b", 980, t.groundSurfaceY(980))];
    for (const [x, y] of [[940, 520], [960, 560], [1100, 540]] as const) { explode(t, cs, x, y); settle(t, cs, 200); }
    return { m: Buffer.from(t.mask).toString("base64"), cs: cs.map((c) => [c.x, c.y, c.vy, c.kvx]) };
  };
  assert.deepEqual(run(), run());
});

test("fuzz: 20 seeds x random blasts near random characters; always finite, never buried, always eventually settled or submerged", () => {
  const rnd = mulberry32(21);
  for (let seed = 1; seed <= 20; seed++) {
    const t = Terrain.generate(seed), cs = [0, 1, 2].map((i) => { const x = 500 + i * 500 + rnd() * 100; return mk(`c${i}`, x, t.groundSurfaceY(x)); });
    settle(t, cs, 90);
    for (let k = 0; k < 6; k++) {
      const c = cs[k % 3];
      explode(t, cs, c.x + (rnd() - 0.5) * 120, c.y - CH / 2 + (rnd() - 0.5) * 120);
      settle(t, cs, 700);
      for (const q of cs) {
        assert.ok(Number.isFinite(q.x) && Number.isFinite(q.y) && Number.isFinite(q.vy) && Number.isFinite(q.kvx));
        if (!q.submerged) assert.ok(!t.isSolid(q.x, q.y - CH / 2), `seed ${seed}: ${q.id} buried at ${q.x},${q.y}`);
        assert.ok(q.settled, `seed ${seed} k ${k}: ${q.id} not settled`);
      }
    }
  }
});

test("regression: landing on a ledge with a wall inside the body width slides out instead of jittering forever", () => {
  const t = flat();
  for (let y = 400; y < 598; y++) for (let x = 1005; x < 1100; x++) t.mask[y * W + x] = 1; // wall 5 px right of the character, ground below it
  const c = mk("a", 1000, 600);
  settle(t, [c], 5);
  let ys = new Set<number>();
  for (let i = 0; i < 200; i++) { stepCharacter(t, c, NO_INPUT, DT); ys.add(c.y); }
  assert.ok(c.settled, "must come to rest");
  assert.equal(ys.size, 1, "no up/down jitter");
  assert.ok(c.x < 1000 && !t.isSolid(c.x + CONFIG.character.wallHalfWidth, c.y - CH / 2), `x=${c.x}`);
  assert.equal(c.moveLeft, 0); // the slide-out is a correction, never walking
});

test("explosion config sanity", () => {
  assert.ok(E.blastRadius > E.craterRadius); assert.ok(E.groundFriction > 0 && E.stopSpeed > 0);
});
