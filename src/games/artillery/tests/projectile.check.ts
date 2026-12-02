// Run: npx tsx --test artillery/tests/projectile.check.ts   (Phase 5: real projectiles, wind, hit detection)
import assert from "node:assert/strict";
import { test } from "node:test";
import { CONFIG } from "../config";
import { fire, launchVelocity, muzzlePosition } from "../core/aim";
import { simulateTrajectory, stepBall } from "../core/ballistics";
import { beginTurn, Character } from "../core/character";
import { pointHitsCharacter, Projectile, stepProjectile } from "../core/projectile";
import { mulberry32 } from "../core/rng";
import { Terrain } from "../core/terrain";
import { windAccel, windForTurn } from "../core/wind";

const P = CONFIG.projectile, W = CONFIG.world.width, DT = P.fixedDt;
const flat = (groundY = 600) => { const t = new Terrain(W, CONFIG.world.height); for (let y = groundY; y < t.height; y++) for (let x = 0; x < W; x++) t.mask[y * W + x] = 1; return t; };
const empty = () => new Terrain(W, CONFIG.world.height);
const mk = (id: string, x: number, y = 600) => { const c = new Character(id, id, "#f00", x, y); return c; };
const near = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} vs ${b}`);
/** Run a projectile to its end. */
function fly(p: Projectile, t: Terrain, chars: Character[], wind = 0, maxSteps = 2000) {
  for (let i = 0; i < maxSteps; i++) { const hit = stepProjectile(p, t, chars, wind, DT); if (hit) return hit; }
  throw new Error("projectile never ended");
}
const shot = (c: Character, angle: number, power: number) => { c.aimAngle = angle; c.power = power; beginTurn(c); const e = fire(c); assert.ok(e); return Projectile.fromFire(1, e!); };

test("wind: deterministic per (seed, turn), in [-1,1], quantised, varies, sometimes calm", () => {
  const seen = new Set<number>();
  let calm = 0;
  for (let turn = 0; turn < 400; turn++) {
    const w = windForTurn(12345, turn);
    assert.equal(w, windForTurn(12345, turn));
    assert.ok(w >= -1 && w <= 1);
    near(w * CONFIG.wind.steps, Math.round(w * CONFIG.wind.steps), 1e-9);
    seen.add(w);
    if (Math.abs(w) <= 0.05) calm++;
  }
  assert.ok(seen.size > 100, "wind should vary a lot");
  assert.ok(calm > 10, "calm turns exist");
  assert.notEqual(windForTurn(1, 3), windForTurn(2, 3)); // different seeds differ (overwhelmingly likely)
  const ws = Array.from({ length: 400 }, (_, i) => windForTurn(99, i));
  assert.ok(ws.some((w) => w > 0.5) && ws.some((w) => w < -0.5), "both directions, strong");
  near(windAccel(1), CONFIG.wind.maxAccel); near(windAccel(-0.5), -CONFIG.wind.maxAccel / 2);
});

test("stepBall: wind accelerates horizontally only; zero wind unchanged", () => {
  const a = { x: 0, y: 0, vx: 10, vy: -20 }, b = { ...a };
  stepBall(a, DT); stepBall(b, DT, 300);
  near(a.vy, b.vy); near(b.vx - a.vx, 300 * P.windInfluence * DT);
  const c = { x: 0, y: 0, vx: 10, vy: -20 }; stepBall(c, DT, 0);
  assert.deepEqual(c, a);
});

test("wind pushes the shell the way it blows, further with stronger wind", () => {
  const t = flat(), c = mk("a", 800);
  const land = (w: number) => { const p = shot(c, 45, 60); c.hasFired = false; return fly(p, t, [], windAccel(w)).x; };
  const calm = land(0), right = land(0.5), left = land(-0.5), strong = land(1);
  assert.ok(right > calm && left < calm && strong > right);
  assert.ok(Math.abs(right - calm - (calm - left)) < 40, "roughly symmetric");
});

test("real flight ends exactly where the preview says (terrain), with and without wind, 15 seeds", () => {
  const rnd = mulberry32(7);
  for (let seed = 1; seed <= 15; seed++) {
    const t = Terrain.generate(seed), c = new Character("a", "A", "#f00", 400 + rnd() * 1600, 300);
    for (let k = 0; k < 10; k++) {
      c.facing = rnd() < 0.5 ? 1 : -1; c.aimAngle = rnd() * 180; c.power = 20 + rnd() * 80; c.hasFired = false;
      beginTurn(c);
      const w = windAccel(rnd() * 2 - 1), m = muzzlePosition(c), v = launchVelocity(c);
      const tr = simulateTrajectory(t, m.x, m.y, v.vx, v.vy, undefined, w);
      const e = fire(c)!;
      const hit = fly(Projectile.fromFire(1, e), t, [], w);
      if (tr.end === "timeout") { assert.ok(["timeout", "terrain", "water", "out"].includes(hit.kind)); continue; }
      assert.equal(hit.kind, tr.end, `seed ${seed} shot ${k}`);
      near(hit.x, tr.hit!.x, 1e-9); near(hit.y, tr.hit!.y, 1e-9);
    }
  }
});

test("shell follows the preview point-for-point", () => {
  const t = empty(), c = mk("a", 800, 600); c.aimAngle = 40; c.power = 70; beginTurn(c);
  const m = muzzlePosition(c), v = launchVelocity(c), w = windAccel(0.3);
  const tr = simulateTrajectory(t, m.x, m.y, v.vx, v.vy, 1, w), p = Projectile.fromFire(1, fire(c)!);
  for (let i = 1; i <= 30; i++) { stepProjectile(p, t, [], w, DT); near(p.x, tr.points[i].x, 1e-9); near(p.y, tr.points[i].y, 1e-9); }
});

test("hits a character standing in the flight path, before the terrain behind it", () => {
  const t = flat(), a = mk("a", 400), b = mk("b", 700);
  const p = shot(a, 20, 55);
  const free = simulateTrajectory(t, p.x, p.y, p.ball.vx, p.ball.vy);
  b.x = Math.round(free.points[Math.floor(free.points.length / 2)].x); // park b under the middle of the arc
  b.y = 600;
  // aim so the arc passes through b's body: search a power that hits
  let hit = null as ReturnType<typeof fly> | null;
  for (let pw = 20; pw <= 100 && !hit; pw += 0.5) { const q = shot(a, 30, pw); a.hasFired = false; const h = fly(q, t, [a, b]); if (h.kind === "character" && h.targetId === "b") hit = h; }
  assert.ok(hit, "some power must hit b");
  assert.ok(pointHitsCharacter(b, hit!.x, hit!.y));
});

test("character hit box: body rectangle plus hitRadius; misses just outside", () => {
  const c = mk("a", 500, 600), r = P.hitRadius, hw = CONFIG.character.wallHalfWidth, h = CONFIG.character.height;
  assert.ok(pointHitsCharacter(c, 500, 600 - h / 2));
  assert.ok(pointHitsCharacter(c, 500 + hw + r, 590));
  assert.ok(!pointHitsCharacter(c, 500 + hw + r + 1, 590));
  assert.ok(!pointHitsCharacter(c, 500, 600 - h - r - 1));
  assert.ok(!pointHitsCharacter(c, 500, 600 + r + 1));
});

test("no tunnelling through a character at max speed", () => {
  const t = empty(), b = mk("b", 1000, 600);
  for (let y = 566; y <= 598; y += 2) { // horizontal shells crossing b's column at every height of the body
    const p = new Projectile(1, "x", { shooterId: "x", x: 940, y, vx: P.maxSpeed, vy: 0, angle: 0, power: 100 });
    const h = fly(p, t, [b], 0, 400);
    assert.equal(h.kind, "character", `y=${y}`);
  }
});

test("the shooter is not hit by their own muzzle, but can be hit when the shell comes back down", () => {
  const t = flat(), a = mk("a", 800);
  const flat1 = shot(a, 0, 50); // fired straight ahead: must not hit the shooter
  assert.notEqual(fly(flat1, t, [a]).targetId, "a");
  a.hasFired = false;
  const up = shot(a, 90, 40); // straight up: falls back on the shooter
  const h = fly(up, t, [a]);
  assert.equal(h.kind, "character"); assert.equal(h.targetId, "a");
  assert.ok(up.age > CONFIG.projectile.shooterGrace);
});

test("drowned (submerged) characters can't be hit; shell passes through", () => {
  const t = empty(), b = mk("b", 1000, 600); b.submerged = true;
  const p = new Projectile(1, "x", { shooterId: "x", x: 900, y: 580, vx: 600, vy: 0, angle: 0, power: 50 });
  assert.notEqual(fly(p, t, [b], 0, 400).kind, "character");
});

test("ends in water, out of the map, on timeout; dead shells stop moving", () => {
  const e = empty();
  const w = fly(new Projectile(1, "x", { shooterId: "x", x: 1200, y: 800, vx: 0, vy: 100, angle: 0, power: 0 }), e, []);
  assert.equal(w.kind, "water"); near(w.y, CONFIG.world.waterLevel);
  const o = fly(new Projectile(1, "x", { shooterId: "x", x: 100, y: 300, vx: -800, vy: -100, angle: 0, power: 0 }), e, []);
  assert.equal(o.kind, "out"); assert.equal(o.x, 0);
  const wind = fly(new Projectile(1, "x", { shooterId: "x", x: 2300, y: 100, vx: 0, vy: -1, angle: 0, power: 0 }), e, [], 300 * 5); // strong gust blows it off the right edge
  assert.equal(wind.kind, "out"); assert.equal(wind.x, W);
  // a powered drone (no gravity) hovering upward runs out of fuel: timeout (shells with air drag always come down)
  const p = new Projectile(1, "x", { shooterId: "x", x: 1200, y: 800, vx: 0, vy: -20, angle: 0, power: 0, weapon: "drone" });
  assert.equal(fly(p, e, [], 0, 5000).kind, "timeout");
  assert.equal(p.alive, false);
  const before = { ...p.ball };
  assert.equal(stepProjectile(p, e, [], 0, DT), null);
  assert.deepEqual(p.ball, before);
});

test("fuzz: 20 seeds x 20 random shots always end with a finite impact inside the lifetime", () => {
  const rnd = mulberry32(99);
  for (let seed = 1; seed <= 20; seed++) {
    const t = Terrain.generate(seed), chars = [mk("a", 600 + rnd() * 1200, 300), mk("b", 600 + rnd() * 1200, 300)];
    for (let k = 0; k < 20; k++) {
      const c = chars[k % 2]; c.aimAngle = rnd() * 180; c.power = 5 + rnd() * 95; c.facing = rnd() < 0.5 ? 1 : -1; c.hasFired = false;
      beginTurn(c);
      const p = Projectile.fromFire(k, fire(c)!), h = fly(p, t, chars, windAccel(windForTurn(seed, k)), Math.ceil(P.lifetime / DT) + 5);
      assert.ok(Number.isFinite(h.x) && Number.isFinite(h.y));
      assert.ok(p.age <= P.lifetime + DT);
      assert.ok(p.trail.length <= P.trailLength);
    }
  }
});

test("firing does not move or change the shooter; one shell per fire()", () => {
  const c = mk("a", 800), before = { x: c.x, y: c.y };
  beginTurn(c);
  const e = fire(c)!; assert.ok(e); assert.equal(fire(c), null);
  assert.deepEqual({ x: c.x, y: c.y }, before);
});
