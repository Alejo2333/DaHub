// Run: npx tsx --test artillery/tests/round2.check.ts   (props, utilities, weather, sudden death, custom maps, soundboard)
import assert from "node:assert/strict";
import { test } from "node:test";
import { CONFIG } from "../config";
import { Match, type MatchPlayer } from "../core/match";
import { MatchView } from "../core/view";
import { decodeMask, encodeMask, hashMask, terrainFromCustom, type CustomMap } from "../core/custommap";
import { Terrain } from "../core/terrain";
import { launchVelocity, muzzlePosition } from "../core/aim";
import { simulateTrajectory } from "../core/ballistics";
import { Projectile, stepProjectile } from "../core/projectile";
import { windAccel } from "../core/wind";
import { WEAPONS } from "../core/weapons";

const DT = CONFIG.character.fixedDt;
const humans = (n: number): MatchPlayer[] => Array.from({ length: n }, (_, i) => ({ name: `P${i}`, owner: `u${i}` }));
const run = (m: Match, secs: number, until?: () => boolean) => { for (let i = 0; i < secs / DT; i++) { m.step(DT); if (until?.()) return true; } return false; };

test("custom map: RLE round-trips exactly, hash is stable, corrupt data is rejected", () => {
  const t = Terrain.generate(9, "ruins"), s = encodeMask(t.mask), back = decodeMask(s)!;
  assert.ok(back && back.every((v, i) => v === t.mask[i]));
  assert.equal(hashMask(back), hashMask(t.mask));
  assert.ok(s.length < 200_000, `encoded ${s.length}`);
  assert.equal(decodeMask(s.slice(0, s.length - 8)), null);
  assert.equal(decodeMask("!!!!"), null);
});

test("custom map: a match on it is identical on host and mirror after blasts", () => {
  const src = Terrain.generate(4, "desert");
  const map: CustomMap = { name: "x", theme: "moon", water: 880, mask: encodeMask(src.mask), hash: hashMask(src.mask) };
  const m = new Match(4, humans(2), { map: "moon", terrain: terrainFromCustom(map)! });
  assert.equal(m.terrain.waterLevel, 880); assert.equal(m.terrain.gravityScale, MAPS_MOON_G);
  const v = new MatchView(4, "moon", "ffa", terrainFromCustom(map)!);
  const c = m.current!; c.aimAngle = 0; c.power = 30; m.fire(c.id);
  run(m, 12, () => m.phase === "between");
  v.apply(m.snapshot(), true);
  assert.ok(m.ops.length > 0);
  assert.ok(m.terrain.mask.every((x, i) => x === v.terrain.mask[i]));
});
const MAPS_MOON_G = 0.45;

test("props: a crate is picked up by walking onto it; a mine arms near a soldier and blows up (and chains)", () => {
  const m = new Match(12, humans(2), { map: "desert" });
  const c = m.current!; c.hp = 50;
  m.props.push({ id: 900, kind: "crate", crate: "health", x: c.x, y: c.y, vy: 0, fuse: -1, landed: true });
  m.step(DT);
  assert.equal(c.hp, 50 + CONFIG.props.crate.heal);
  assert.ok(m.events.some((e) => e.t === "pickup"));
  const other = m.chars[1];
  m.props.push({ id: 901, kind: "mine", x: other.x + 10, y: other.y, vy: 0, fuse: -1, landed: true }, { id: 902, kind: "mine", x: other.x + 60, y: m.terrain.surfaceY(other.x + 60), vy: 0, fuse: -1, landed: true });
  run(m, 3, () => !m.props.some((p) => p.id === 902));
  assert.ok(m.events.some((e) => e.t === "mineArm"));
  assert.ok(!m.props.some((p) => p.kind === "mine" && (p.id === 901 || p.id === 902)), "both mines went off (chain)");
});

test("utilities: jetpack lifts while W is held and runs out of fuel; grapple zips toward the hit point; nothing after firing", () => {
  const m = new Match(12, humans(2), { map: "desert" });
  const c = m.current!; c.jetUses = 1; c.grappleUses = 1;
  const y0 = c.y;
  assert.ok(m.util(c.id, "jet"));
  m.setInput(c.id, { up: true });
  run(m, 0.5);
  assert.ok(c.y < y0 - 40, `rose ${y0 - c.y}`);
  run(m, CONFIG.util.jetFuel + 0.2);
  assert.equal(c.jetArmed, false);
  assert.equal(m.util(c.id, "jet"), false); // no uses left
  m.setInput(c.id, { up: false });
  run(m, 2);
  c.aimAngle = 0; c.facing = 1;
  const x0 = c.x;
  if (m.util(c.id, "grapple")) { run(m, 1.5); assert.ok(c.x > x0, "pulled toward the hook"); }
  c.power = 30; m.fire(c.id); m.step(DT);
  assert.equal(m.util(c.id, "jet"), false);
});

test("storm: the aim guide still matches the real flight (gusts are a pure function of flight time)", () => {
  const m = new Match(31, humans(2), { map: "desert", weather: "storm" });
  const c = m.current!; c.aimAngle = 50; c.power = 70;
  const W = WEAPONS.shell, mp = muzzlePosition(c, m.terrain), v = launchVelocity(c);
  const tr = simulateTrajectory(m.terrain, mp.x, mp.y, v.vx, v.vy, 8, (a) => windAccel(m.windInFlight(a)), W.windInfluence, W.drag, W.gravityScale);
  const p = new Projectile(1, "nobody", { shooterId: "nobody", x: mp.x, y: mp.y, vx: v.vx, vy: v.vy, angle: 0, power: 0 });
  for (let i = 0; i < 8 / DT && p.alive; i++) stepProjectile(p, m.terrain, [], windAccel(m.windInFlight(p.age)), DT);
  assert.ok(tr.hit && p.impact);
  assert.ok(Math.hypot(tr.hit!.x - p.impact!.x, tr.hit!.y - p.impact!.y) < 3, `${JSON.stringify(tr.hit)} vs ${JSON.stringify(p.impact)}`);
  assert.equal(m.terrain.dragScale, CONFIG.weather.rainDrag);
});

test("sudden death drops everyone to 1 HP and raises the water each turn", () => {
  const m = new Match(5, humans(2), { map: "desert", suddenDeath: 1 });
  const w0 = m.terrain.waterLevel;
  for (let t = 0; t < 4 && !m.sudden; t++) { m.pass(m.currentId!); run(m, 20, () => m.phase === "turn" && m.turn > t); }
  assert.ok(m.sudden);
  for (const c of m.chars) if (c.alive) assert.equal(c.hp, 1);
  assert.ok(m.terrain.waterLevel < w0);
});

test("soundboard: anyone can play a sound any time; kill / death taunts play automatically", () => {
  const m = new Match(5, [{ owner: "a", taunt: { kill: "boom" } }, { owner: "b", taunt: { death: "sad" } }], { map: "desert" });
  assert.equal(m.sound("a", "x"), true); // alive, any time (the 15 s cooldown lives on the host)
  assert.equal(m.sound("a", ""), false);
  m.chars[1].hp = 1;
  const t = m.chars[1];
  m.projectiles.push(new Projectile(99, m.chars[0].id, { shooterId: m.chars[0].id, x: t.x, y: t.y - 6, vx: 0, vy: 0, angle: 0, power: 0 }));
  m.chars[0].hasFired = true;
  run(m, 2, () => !t.alive);
  assert.equal(t.alive, false);
  assert.deepEqual(m.events.filter((e) => e.t === "sound").map((e) => e.kind).slice(-2), ["boom", "sad"]);
});

test("lobby: only the host changes settings; others may only pick the Random map / weather", async () => {
  const { default: game } = await import("../index");
  const ctx = { selfId: "host", players: () => [], nameOf: (id: string) => id, publish: () => {}, emit: () => {}, sendTo: () => {} };
  const h = game.net.createHost(ctx as never);
  h.onAction("host", { t: "JOIN" }); h.onAction("guest", { t: "JOIN" });
  h.onAction("guest", { t: "SETTINGS", mode: "teams" });
  assert.equal(h.state().settings.mode, "ffa");
  h.onAction("host", { t: "SETTINGS", map: "moon", weather: "fog" });
  h.onAction("guest", { t: "SETTINGS", map: "desert" });
  assert.equal(h.state().settings.map, "moon");
  h.onAction("guest", { t: "SETTINGS", map: "random", weather: "random" });
  assert.equal(h.state().settings.map, "random"); assert.equal(h.state().settings.weather, "random");
  h.onAction("host", { t: "SETTINGS", mode: "teams" });
  assert.equal(h.state().settings.mode, "teams");
  const t = Terrain.generate(1, "valley");
  h.onAction("guest", { t: "CUSTOM_MAP", map: { name: "x", theme: "valley", water: 900, mask: encodeMask(t.mask), hash: "0" } });
  assert.equal(h.state().customMap, null);
  h.dispose();
});

test("A/D turns the soldier even with no movement allowance left (and doesn't move them)", () => {
  const m = new Match(5, humans(2), { map: "desert" });
  const c = m.current!; c.moveLeft = 0;
  const f0 = c.facing, x0 = c.x;
  m.setInput(c.id, { left: f0 > 0, right: f0 < 0 });
  for (let i = 0; i < 5; i++) m.step(DT);
  assert.equal(c.facing, -f0);
  assert.ok(Math.abs(c.x - x0) < 1e-9);
});
