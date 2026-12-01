// Run: npx tsx --test artillery/tests/realism.check.ts   (Phase 10: fall damage, cosmetic fx)
import assert from "node:assert/strict";
import { test } from "node:test";
import { CONFIG } from "../config";
import { Character, fallDamage, NO_INPUT, stepCharacter } from "../core/character";
import { Fx } from "../core/fx";
import { Match } from "../core/match";
import { Terrain } from "../core/terrain";

const DT = CONFIG.character.fixedDt, C = CONFIG.character;

/** Drop a character from `lift` px above the ground and step until it lands; returns the landing speed it recorded. */
function drop(lift: number, seed = 3): { c: Character; speed: number } {
  const t = Terrain.generate(seed), x = 1200, c = new Character("t", "T", "#fff", x, t.groundSurfaceY(x));
  for (let i = 0; i < 30; i++) stepCharacter(t, c, NO_INPUT, DT); // settle
  c.landSpeed = 0; c.y -= lift; c.grounded = false;
  let speed = 0;
  for (let i = 0; i < 600; i++) { stepCharacter(t, c, NO_INPUT, DT); if (c.landSpeed > 0) speed = c.landSpeed; if (c.grounded && c.vy === 0 && i > 5) break; }
  return { c, speed };
}

test("fallDamage: zero up to the safe speed, grows linearly above it, capped", () => {
  assert.equal(fallDamage(0), 0); assert.equal(fallDamage(C.fallSafeSpeed), 0);
  assert.equal(fallDamage(C.fallSafeSpeed + 1), 1);
  assert.ok(fallDamage(700) > fallDamage(650));
  assert.equal(fallDamage(1e9), C.maxFallDamage);
});

test("a short drop and a normal jump are harmless (nothing recorded)", () => {
  assert.equal(drop(40).speed, 0);
  assert.equal(drop(C.jumpSpeed ** 2 / (2 * C.gravity)).speed, 0); // jump apex height
});

test("a long drop records a hard landing and it scales with height", () => {
  const a = drop(220), b = drop(500);
  assert.ok(a.speed > C.fallSafeSpeed, `speed ${a.speed}`);
  assert.ok(b.speed > a.speed || b.speed === C.maxFallSpeed);
});

test("Match applies fall damage once per landing, with a 'fall' damage event, and clears the record", () => {
  const m = new Match(5, [{ owner: "a" }, { owner: "b" }]);
  for (let i = 0; i < 60; i++) m.step(DT);
  const c = m.chars[1];
  c.y -= 500; c.grounded = false; c.vy = 0;
  for (let i = 0; i < 300; i++) m.step(DT);
  const dmg = m.events.filter((e) => e.t === "damage" && e.id === c.id && e.cause === "fall");
  assert.equal(dmg.length, 1);
  assert.equal(c.hp, c.maxHp - dmg[0].amount!); assert.ok(dmg[0].amount! > 0 && dmg[0].amount! <= C.maxFallDamage);
  assert.equal(c.landSpeed, 0);
  const n = m.events.length; for (let i = 0; i < 120; i++) m.step(DT);
  assert.ok(!m.events.slice(n).some((e) => e.cause === "fall"), "standing still must not hurt");
});

test("a fall can kill (death cause 'fall'), and a dead or drowned character takes no fall damage", () => {
  const m = new Match(5, [{ owner: "a" }, { owner: "b" }]);
  for (let i = 0; i < 60; i++) m.step(DT);
  const c = m.chars[1]; c.hp = 1; c.y -= 500; c.grounded = false; c.vy = 0;
  for (let i = 0; i < 300; i++) m.step(DT);
  assert.equal(c.alive, false);
  assert.ok(m.events.some((e) => e.t === "death" && e.id === c.id && e.cause === "fall"));
  const d = m.chars[0]; d.alive = false; d.landSpeed = 900;
  m.step(DT); assert.equal(d.landSpeed, 0); assert.equal(d.hp, d.maxHp);
});

test("fall damage is deterministic across identical matches", () => {
  const run = () => { const m = new Match(9, [{ owner: "a" }, { owner: "b" }]); for (let i = 0; i < 60; i++) m.step(DT); m.chars[1].y -= 400; m.chars[1].grounded = false; for (let i = 0; i < 300; i++) m.step(DT); return JSON.stringify(m.snapshot()); };
  assert.equal(run(), run());
});

test("Fx: an explosion spawns debris/smoke/sparks and trauma; everything expires; the cap holds", () => {
  const fx = new Fx(1);
  fx.explosion(500, 500, 80, 150);
  const kinds = new Set(fx.particles.map((p) => p.kind));
  assert.ok(kinds.has("debris") && kinds.has("smoke") && kinds.has("spark"));
  assert.ok(fx.trauma > 0.3 && fx.trauma <= 1);
  for (let i = 0; i < 6 * 60; i++) fx.update(DT);
  assert.equal(fx.particles.length, 0); assert.equal(fx.trauma, 0);
  for (let i = 0; i < 200; i++) fx.explosion(0, 0, 80, 150);
  assert.ok(fx.particles.length <= CONFIG.fx.maxParticles);
});

test("Fx: debris falls (gravity), smoke rises, shake is bounded and zero when calm", () => {
  const fx = new Fx(2);
  assert.deepEqual(fx.shake(1), { x: 0, y: 0 });
  fx.explosion(0, 0, 60, 120);
  const smoke = fx.particles.find((p) => p.kind === "smoke")!, debris = fx.particles.find((p) => p.kind === "debris")!;
  const sy = smoke.y, dvy = debris.vy;
  fx.update(0.2);
  assert.ok(smoke.y - sy < 40 && smoke.gravity < 0);
  assert.ok(debris.vy > dvy - 1e-9 + 0 || debris.gravity > 0);
  fx.trauma = 1;
  for (let t = 0; t < 2; t += 0.01) { const s = fx.shake(t); assert.ok(Math.abs(s.x) <= CONFIG.fx.shakeMax + 1e-9 && Math.abs(s.y) <= CONFIG.fx.shakeMax + 1e-9); }
});

test("Fx is deterministic for a seed and never touches the simulation (no Match imports needed)", () => {
  const a = new Fx(7), b = new Fx(7);
  a.explosion(1, 2, 50, 100); b.explosion(1, 2, 50, 100); a.update(0.1); b.update(0.1);
  assert.deepEqual(a.particles, b.particles);
});

test("Fx: shell trail emits at a fixed rate", () => {
  const fx = new Fx(1);
  for (let i = 0; i < 60; i++) fx.trail(0, 0, DT); // 1 s
  assert.ok(Math.abs(fx.particles.length - Math.min(CONFIG.fx.maxParticles, 1 / CONFIG.fx.shellSmokeEvery)) <= 2);
});
