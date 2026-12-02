// Run: npx tsx --test artillery/tests/aim.check.ts   (Phase 4: aiming, power, firing, trajectory preview)
import assert from "node:assert/strict";
import { test } from "node:test";
import { CONFIG } from "../config";
import { aimAtPoint, aimOrigin, fire, launchVelocity, muzzlePosition, NO_AIM_INPUT, stepAim, worldAngleDeg } from "../core/aim";
import { marchHit, simulateTrajectory, stepBall } from "../core/ballistics";
import { beginTurn, Character, endTurn, NO_INPUT, stepCharacter } from "../core/character";
import { Terrain } from "../core/terrain";

const DT = CONFIG.character.fixedDt, P = CONFIG.projectile, W = CONFIG.world.width;
const flat = (groundY = 600) => { const t = new Terrain(W, CONFIG.world.height); for (let y = groundY; y < t.height; y++) for (let x = 0; x < W; x++) t.mask[y * W + x] = 1; return t; };
const turnChar = (facing: 1 | -1 = 1) => { const c = new Character("a", "A", "#f00", 800, 600); c.facing = facing; beginTurn(c); return c; };
const near = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} vs ${b}`);

test("angle is relative to facing; facing left mirrors the world angle", () => {
  const c = turnChar(1); c.aimAngle = 30; near(worldAngleDeg(c), 30);
  c.facing = -1; near(worldAngleDeg(c), 150);
  c.aimAngle = 0; near(worldAngleDeg(c), 180); c.aimAngle = 180; near(worldAngleDeg(c), 0); // 180 = straight behind
});

test("held keys aim from straight down (-90) to straight up (90) and power 0..100, clamped at the ends; Shift is finer", () => {
  const c = turnChar();
  for (let i = 0; i < 600; i++) stepAim(c, { ...NO_AIM_INPUT, angleUp: true, powerUp: true }, DT);
  near(c.aimAngle, 90); near(c.power, 100); assert.equal(c.facing, 1);
  for (let i = 0; i < 600; i++) stepAim(c, { ...NO_AIM_INPUT, angleDown: true, powerDown: true }, DT);
  near(c.aimAngle, -90); near(c.power, 0);
  const a = turnChar(), b = turnChar(); a.aimAngle = b.aimAngle = 60;
  for (let i = 0; i < 60; i++) { stepAim(a, { ...NO_AIM_INPUT, angleDown: true }, DT); stepAim(b, { ...NO_AIM_INPUT, angleDown: true, fine: true }, DT); }
  near(60 - a.aimAngle, CONFIG.aim.angleRate, 1e-6); near(60 - b.aimAngle, CONFIG.aim.angleRate * CONFIG.aim.fineScale, 1e-6);
});

test("launch velocity matches angle and power, in both facings", () => {
  const c = turnChar(1); c.aimAngle = 45; c.power = 100;
  let v = launchVelocity(c); near(v.vx, P.maxSpeed * Math.SQRT1_2, 1e-6); near(v.vy, -P.maxSpeed * Math.SQRT1_2, 1e-6);
  c.facing = -1; v = launchVelocity(c); near(v.vx, -P.maxSpeed * Math.SQRT1_2, 1e-6); near(v.vy, -P.maxSpeed * Math.SQRT1_2, 1e-6);
  c.aimAngle = 90; c.power = 50; v = launchVelocity(c); near(v.vx, 0, 1e-6); near(v.vy, -P.maxSpeed / 2, 1e-6);
  c.aimAngle = 180; v = launchVelocity(c); assert.ok(v.vx > 0 && Math.abs(v.vy) < 1e-6); // facing left, aiming straight behind = right
});

test("muzzle sits on the aim line just outside the body center", () => {
  const c = turnChar(); c.aimAngle = 90; const m = muzzlePosition(c), o = aimOrigin(c);
  near(m.x, o.x, 1e-6); near(o.y - m.y, CONFIG.aim.muzzleOffset, 1e-6);
});

test("fire: one shot per turn, locks movement/jump/aim, refilled by the next beginTurn, aim persists", () => {
  const t = flat(), c = turnChar(); c.aimAngle = 60; c.power = 70;
  const e = fire(c)!;
  assert.ok(e && e.shooterId === "a"); near(e.angle, 60); near(e.power, 70);
  assert.equal(fire(c), null, "no second shot");
  assert.ok(c.hasFired && !c.canAct && c.moveLeft === 0);
  const x = c.x, y = c.y;
  for (let i = 0; i < 120; i++) { stepCharacter(t, c, { left: false, right: true, jump: true }, DT); stepAim(c, { ...NO_AIM_INPUT, angleUp: true, powerUp: true }, DT); }
  assert.equal(c.x, x); assert.equal(c.y, y); near(c.aimAngle, 60); near(c.power, 70);
  assert.equal(aimAtPoint(c, 0, 0), false);
  beginTurn(c); assert.ok(c.canAct && !c.hasFired); near(c.aimAngle, 60);
  assert.ok(fire(c));
});

test("EXPLOIT: nothing works outside your turn (fire, aim, mouse aim, move, jump)", () => {
  const t = flat(), c = new Character("a", "A", "#f00", 800, 600); // never began a turn
  assert.equal(fire(c), null); assert.equal(aimAtPoint(c, 900, 500), false);
  const before = [c.aimAngle, c.power, c.facing];
  stepAim(c, { ...NO_AIM_INPUT, angleUp: true, powerUp: true }, 1);
  for (let i = 0; i < 60; i++) stepCharacter(t, c, { left: false, right: true, jump: true }, DT);
  assert.deepEqual([c.aimAngle, c.power, c.facing], before); assert.equal(c.x, 800); assert.equal(c.y, 600);
  const d = turnChar(); endTurn(d); assert.equal(fire(d), null);
});

test("cannot fire below the minimum power", () => {
  const c = turnChar(); c.power = CONFIG.aim.minFirePower - 1; assert.equal(fire(c), null); assert.ok(c.canAct && !c.hasFired);
  c.power = CONFIG.aim.minFirePower; assert.ok(fire(c));
});

test("mouse aim: faces the cursor, sets angle and power, aims below the horizon too", () => {
  const c = turnChar(), o = aimOrigin(c);
  aimAtPoint(c, o.x + 100, o.y - 100); assert.equal(c.facing, 1); near(c.aimAngle, 45, 1e-6); near(c.power, (Math.hypot(100, 100) / CONFIG.aim.mouseMaxDrag) * 100, 1e-6);
  aimAtPoint(c, o.x - 100, o.y - 100); assert.equal(c.facing, -1); near(c.aimAngle, 45, 1e-6); near(worldAngleDeg(c), 135, 1e-6);
  aimAtPoint(c, o.x, o.y - 100); near(c.aimAngle, 90, 1e-6);
  aimAtPoint(c, o.x + 100, o.y + 100); assert.equal(c.facing, 1); near(c.aimAngle, -45, 1e-6); // below the horizon: aims down
  aimAtPoint(c, o.x - 100, o.y + 100); assert.equal(c.facing, -1); near(worldAngleDeg(c), 225, 1e-6);
  aimAtPoint(c, o.x + 5000, o.y - 5000); assert.equal(c.power, 100);
});

test("movement still works alongside aiming, and turning mirrors the aim", () => {
  const t = flat(), c = turnChar(); c.aimAngle = 30;
  for (let i = 0; i < 30; i++) stepCharacter(t, c, { ...NO_INPUT, left: true }, DT);
  assert.equal(c.facing, -1); near(c.aimAngle, 30); near(worldAngleDeg(c), 150); assert.ok(c.x < 800);
});

test("trajectory (no obstacles) follows the analytic parabola and lands where predicted", () => {
  const t = new Terrain(W, CONFIG.world.height); // empty world: only water ends the flight
  const x0 = 1200, y0 = 500, a = Math.PI / 4, v = 700, vx = Math.cos(a) * v, vy = -Math.sin(a) * v;
  const tr = simulateTrajectory(t, x0, y0, vx, vy, 20, 0, 1, 0); // drag off: the vacuum case must match the analytic parabola
  assert.equal(tr.end, "water"); near(tr.hit!.y, CONFIG.world.waterLevel, 1e-6);
  const g = P.gravity, dy = CONFIG.world.waterLevel - y0;
  const T = (-vy + Math.sqrt(vy * vy + 2 * g * dy)) / g; // continuous solution of y0 + vy*t + g*t^2/2 = waterLevel
  assert.ok(Math.abs(tr.hit!.x - (x0 + vx * T)) < 15, `landing ${tr.hit!.x} vs ${x0 + vx * T}`); // discrete Euler vs continuous: small drift
  let apex = Infinity; for (const p of tr.points) apex = Math.min(apex, p.y);
  assert.ok(Math.abs(y0 - apex - (vy * vy) / (2 * g)) < 6, `apex ${y0 - apex}`);
});

test("trajectory hits terrain at the first solid pixel and never tunnels through thin walls at max speed", () => {
  const t = flat(700);
  const tr = simulateTrajectory(t, 400, 650, 100, -300);
  assert.equal(tr.end, "terrain"); assert.ok(t.isSolid(tr.hit!.x, tr.hit!.y) && !t.isSolid(tr.points[tr.points.length - 2].x, tr.points[tr.points.length - 2].y));
  const thin = flat(900); for (let y = 0; y < 900; y++) for (let x = 1000; x < 1003; x++) thin.mask[y * W + x] = 1; // 3 px wall
  const s = simulateTrajectory(thin, 300, 500, P.maxSpeed, 0);
  assert.equal(s.end, "terrain"); assert.ok(s.hit!.x >= 1000 && s.hit!.x < 1004, `hit x ${s.hit!.x}`);
  assert.ok(marchHit(thin, 990, 500, 1010, 500));
});

test("trajectory ends out of bounds and on timeout; preview step equals the shared stepBall", () => {
  const empty = new Terrain(W, CONFIG.world.height);
  assert.equal(simulateTrajectory(empty, 100, 300, -800, -100).end, "out");
  assert.equal(simulateTrajectory(empty, 1200, 300, 0, -1, 0.5).end, "timeout");
  const b = { x: 100, y: 100, vx: 50, vy: -80 }, tr = simulateTrajectory(empty, 100, 100, 50, -80, 1);
  for (let i = 1; i <= 10; i++) { stepBall(b, P.fixedDt); near(tr.points[i].x, b.x, 1e-9); near(tr.points[i].y, b.y, 1e-9); }
});

test("preview matches the shot the character would actually fire", () => {
  const t = flat(700), c = turnChar(); c.y = 700; c.aimAngle = 50; c.power = 60;
  const m = muzzlePosition(c), v = launchVelocity(c), tr = simulateTrajectory(t, m.x, m.y, v.vx, v.vy);
  const e = fire(c)!; near(e.x, m.x); near(e.y, m.y); near(e.vx, v.vx); near(e.vy, v.vy);
  assert.deepEqual(simulateTrajectory(t, e.x, e.y, e.vx, e.vy), tr);
});
