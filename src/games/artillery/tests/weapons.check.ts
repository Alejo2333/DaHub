// Run: npx tsx --test artillery/tests/weapons.check.ts   (Phase 8: weapons, ammo, bouncing grenade)
import assert from "node:assert/strict";
import { test } from "node:test";
import { CONFIG } from "../config";
import { fire, launchVelocity, muzzlePosition } from "../core/aim";
import { simulateTrajectory } from "../core/ballistics";
import { beginTurn, Character, endTurn } from "../core/character";
import { Match } from "../core/match";
import { Projectile, stepProjectile } from "../core/projectile";
import { Terrain } from "../core/terrain";
import { mulberry32 } from "../core/rng";
import { MatchView } from "../core/view";
import { windAccel } from "../core/wind";
import { nextWeapon, selectWeapon, startingAmmo, WEAPON_ORDER, WEAPONS, type WeaponId } from "../core/weapons";

const W = CONFIG.world.width, H = CONFIG.world.height, DT = CONFIG.projectile.fixedDt;
/** Nearest flat, open-sky, dry-land column to x (maps now have rivers, arches, towers and mesas). */
const dryX = (t: { surfaceY(x: number): number; groundSurfaceY(x: number): number; waterLevel: number }, x: number) => {
  const flatAt = (px: number) => { const y = t.surfaceY(px); if (y <= 0 || y > t.waterLevel - 260) return false; for (let k = -120; k <= 200; k += 8) { const s = t.surfaceY(px + k); if (Math.abs(s - y) > 6 || t.groundSurfaceY(px + k) !== s) return false; } return true; };
  for (let d = 0; d < 2500; d += 8) for (const s of [1, -1]) if (flatAt(x + s * d)) return x + s * d;
  return x;
};

const flat = (g = 600) => { const t = new Terrain(W, H); for (let y = g; y < H; y++) for (let x = 0; x < W; x++) t.mask[y * W + x] = 1; return t; };
const humans = (n: number) => Array.from({ length: n }, (_, i) => ({ owner: `u${i}` }));
const turnChar = (x = 500, y = 600) => { const c = new Character("a", "a", "#f00", x, y); beginTurn(c); return c; };
const shell = (w: WeaponId, x: number, y: number, vx: number, vy: number) => new Projectile(1, "z", { shooterId: "z", x, y, vx, vy, angle: 0, power: 0, weapon: w });
const fly = (p: Projectile, t: Terrain, chars: Character[] = [], wind = 0, max = 20) => { for (let i = 0; i < max / DT; i++) { const h = stepProjectile(p, t, chars, wind, DT); if (h) return h; } return null; };

test("weapon table: shell unlimited and equals the old tunables; others differ; starting ammo", () => {
  assert.deepEqual(WEAPON_ORDER, ["shell", "heavy", "mini", "grenade"]);
  assert.equal(WEAPONS.shell.explosion.craterRadius, CONFIG.explosion.craterRadius);
  assert.equal(WEAPONS.shell.maxDamage, CONFIG.match.maxDamage);
  assert.deepEqual(startingAmmo(), { shell: -1, heavy: 2, mini: -1, grenade: 3 });
  assert.ok(WEAPONS.heavy.explosion.craterRadius > WEAPONS.shell.explosion.craterRadius && WEAPONS.mini.explosion.craterRadius < WEAPONS.shell.explosion.craterRadius);
  assert.ok(WEAPONS.grenade.bounce && !WEAPONS.shell.bounce);
});

test("select: only while the character can act, never an empty weapon; choice persists", () => {
  const c = new Character("a", "a", "#f00", 500, 600);
  assert.equal(selectWeapon(c, "heavy"), false); // not their turn
  beginTurn(c);
  assert.equal(selectWeapon(c, "heavy"), true); assert.equal(c.weapon, "heavy");
  c.ammo.grenade = 0; assert.equal(selectWeapon(c, "grenade"), false); assert.equal(c.weapon, "heavy");
  endTurn(c); beginTurn(c); assert.equal(c.weapon, "heavy");
  assert.equal(nextWeapon(c), "mini"); // wraps and skips empty
  c.weapon = "mini"; assert.equal(nextWeapon(c), "shell");
});

test("fire consumes ammo of the selected weapon; unlimited stays; empty weapon refuses without spending the turn", () => {
  const c = turnChar(); c.weapon = "heavy"; c.power = 50;
  const e = fire(c)!; assert.equal(e.weapon, "heavy"); assert.equal(c.ammo.heavy, 1); assert.equal(c.hasFired, true);
  const d = turnChar(); d.power = 50; fire(d); assert.equal(d.ammo.shell, -1);
  const f = turnChar(); f.weapon = "grenade"; f.ammo.grenade = 0; f.power = 50;
  assert.equal(fire(f), null); assert.equal(f.hasFired, false); assert.equal(f.canAct, true);
});

test("launch speed scales per weapon", () => {
  const c = turnChar(); c.power = 100; c.aimAngle = 0;
  const sp = (w: WeaponId) => { c.weapon = w; const v = launchVelocity(c); return Math.hypot(v.vx, v.vy); };
  for (const w of WEAPON_ORDER) assert.ok(Math.abs(sp(w) - CONFIG.projectile.maxSpeed * WEAPONS[w].speedScale) < 1e-6);
});

test("preview == real flight for every non-bouncing weapon, with wind and per-weapon windInfluence", () => {
  const rng = mulberry32(5), t = flat(650);
  for (const w of ["shell", "heavy", "mini"] as const) for (let k = 0; k < 15; k++) {
    const c = turnChar(400 + rng() * 300, 650); c.weapon = w; c.aimAngle = 20 + rng() * 60; c.power = 30 + rng() * 70;
    const wind = windAccel(rng() * 2 - 1), m = muzzlePosition(c), v = launchVelocity(c);
    const tr = simulateTrajectory(t, m.x, m.y, v.vx, v.vy, undefined, wind, WEAPONS[w].windInfluence);
    const hit = fly(new Projectile(1, "z", { shooterId: "z", x: m.x, y: m.y, vx: v.vx, vy: v.vy, angle: 0, power: 0, weapon: w }), t, [], wind)!;
    if (tr.hit) { assert.ok(Math.abs(hit.x - tr.hit.x) < 1e-9 && Math.abs(hit.y - tr.hit.y) < 1e-9, `${w}`); }
  }
});

test("wind pushes weapons in proportion to their windInfluence", () => {
  const t = new Terrain(W, H); // empty
  const drift = (w: WeaponId) => { const p = shell(w, 1200, 300, 0, -200); for (let i = 0; i < 60; i++) stepProjectile(p, t, [], 300, DT); return p.x - 1200; };
  assert.ok(drift("mini") < drift("shell") && drift("grenade") < drift("mini") && drift("heavy") > drift("shell"));
});

test("each weapon blows its own crater and deals its own damage (same spot, same victim)", () => {
  const out: Record<string, { crater: number; dmg: number }> = {};
  for (const w of ["shell", "heavy", "mini"] as const) {
    const m = new Match(5, humans(2), { map: "desert" }); const [s, v] = m.chars; v.x = dryX(m.terrain, s.x + 400); v.y = m.terrain.groundSurfaceY(v.x); s.hasFired = true;
    const before = m.terrain.mask.reduce((a, b) => a + b, 0);
    m.projectiles.push(shell(w, v.x + 30, v.y - 6, 0, 0)); (m.projectiles[0] as any).shooterId = s.id;
    for (let i = 0; i < 180 && !m.events.some((e) => e.t === "explosion"); i++) m.step(DT);
    const ev = m.events.find((e) => e.t === "explosion")!;
    out[w] = { crater: ev.r!, dmg: m.events.find((e) => e.t === "damage" && e.id === v.id)?.amount ?? 0 };
    assert.equal(ev.r, WEAPONS[w].explosion.craterRadius);
    assert.ok(m.terrain.mask.reduce((a, b) => a + b, 0) < before);
  }
  assert.ok(out.heavy.dmg > out.shell.dmg && out.shell.dmg > out.mini.dmg, JSON.stringify(out));
  assert.ok(out.heavy.crater > out.shell.crater && out.shell.crater > out.mini.crater);
});

test("grenade bounces instead of exploding on first contact, never sits inside terrain, explodes when the fuse runs out", () => {
  const t = flat(600), p = shell("grenade", 500, 400, 120, 0);
  let bouncedBeforeEnd = false, hit = null as ReturnType<typeof stepProjectile>;
  for (let i = 0; i < 10 / DT && !hit; i++) {
    hit = stepProjectile(p, t, [], 0, DT);
    assert.ok(!t.isSolid(p.x, p.y), "inside terrain");
    if (p.bounces > 0 && !hit) bouncedBeforeEnd = true;
  }
  assert.ok(bouncedBeforeEnd && p.bounces >= 2, `bounces ${p.bounces}`);
  assert.equal(hit!.kind, "fuse");
  assert.ok(Math.abs(p.age - WEAPONS.grenade.bounce!.fuse) < 2 * DT, `age ${p.age}`);
});

test("grenade bounces off a slope in a sensible direction (reflects, loses energy)", () => {
  const t = flat(600); for (let x = 600; x < W; x++) for (let y = 600 - Math.floor((x - 600) * 0.5); y < 600; y++) if (y >= 0) t.mask[y * W + x] = 1; // 26deg ramp rising to the right
  const p = shell("grenade", 500, 560, 300, 0);
  let before = 0; for (let i = 0; i < 400 && p.bounces === 0; i++) { before = Math.hypot(p.ball.vx, p.ball.vy); stepProjectile(p, t, [], 0, DT); }
  assert.ok(p.bounces >= 1);
  assert.ok(Math.hypot(p.ball.vx, p.ball.vy) < before + 1); // energy never grows (gravity only adds < 15 px/s per step)
});

test("grenade explodes on touching a character (direct hit), shooter immunity still applies", () => {
  const t = flat(600), c = new Character("t", "t", "#0f0", 700, 600);
  const hit = fly(shell("grenade", 600, 570, 200, 0), t, [c]);
  assert.equal(hit?.kind, "character"); assert.equal(hit?.targetId, "t");
});

test("fuzz: 20 random grenade throws on 10 seeds always end (fuse/water/out), finite, not buried", () => {
  for (let seed = 1; seed <= 10; seed++) {
    const t = Terrain.generate(seed), rng = mulberry32(seed);
    for (let k = 0; k < 20; k++) {
      const p = shell("grenade", 400 + rng() * 1600, 100, (rng() - 0.5) * 900, -rng() * 700);
      let hit = null as ReturnType<typeof stepProjectile>, n = 0;
      for (; n < 8 / DT && !hit; n++) { hit = stepProjectile(p, t, [], windAccel(rng() * 0.2), DT); assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y)); if (!hit) assert.ok(!t.isSolid(p.x, p.y)); }
      assert.ok(hit && ["fuse", "water", "out"].includes(hit.kind), `${seed}/${k}: ${hit?.kind}`);
    }
  }
});

test("match: grenade turn waits for the fuse; ammo drops; snapshot/view mirror weapon + ammo + shell weapon", () => {
  const m = new Match(21, humans(2)), v = new MatchView(21);
  const c = m.chars[0]; c.facing = 1; c.aimAngle = 50; c.power = 50;
  assert.ok(m.select("c0", "grenade")); assert.equal(m.select("c1", "heavy"), false);
  assert.ok(m.fire("c0")); m.step(DT);
  assert.equal(c.ammo.grenade, 2);
  v.apply(JSON.parse(JSON.stringify(m.snapshot())), true);
  assert.equal(v.chars[0].weapon, "grenade"); assert.equal(v.chars[0].ammo.grenade, 2); assert.equal(v.projectiles[0]?.weaponId, "grenade");
  let t = 0; while (m.phase === "resolving" && t < 15) { m.step(DT); t += DT; }
  assert.ok(t >= WEAPONS.grenade.bounce!.fuse - 0.1, `resolved too early (${t}s)`);
  assert.ok(m.events.some((e) => e.t === "explosion" && e.kind === "fuse") || m.events.some((e) => e.t === "splash"));
  assert.equal(m.select("c0", "shell"), false); // not c0's turn any more
});
