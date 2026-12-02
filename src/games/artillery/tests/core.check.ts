// Run: npx tsx --test artillery/tests/core.check.ts   (uses node:test; convert to vitest if your host prefers)
import assert from "node:assert/strict";
import { test } from "node:test";
import { CONFIG } from "../config";
import { Camera } from "../core/camera";
import { Terrain } from "../core/terrain";

const hash = (m: Uint8Array) => { let h = 2166136261; for (let i = 0; i < m.length; i += 7) h = Math.imul(h ^ m[i], 16777619); return h >>> 0; };

test("terrain is deterministic per seed and differs across seeds", () => {
  assert.equal(hash(Terrain.generate(42).mask), hash(Terrain.generate(42).mask));
  assert.notEqual(hash(Terrain.generate(42).mask), hash(Terrain.generate(43).mask));
});

test("every seed gives playable land above water in the middle and water at the edges", () => {
  for (let seed = 1; seed <= 50; seed++) {
    const t = Terrain.generate(seed);
    let land = 0, n = 0; // the middle is mostly playable land (the valley map has a river somewhere)
    for (let x = 600; x < 2600; x += 25, n++) { const y = t.surfaceY(x); if (y > 0 && y < CONFIG.world.waterLevel - 150) land++; }
    assert.ok(land / n >= 0.8, `seed ${seed} land ${land}/${n}`);
    assert.ok(t.surfaceY(2) > CONFIG.world.waterLevel, `seed ${seed} left edge must be under water`);
    assert.ok(t.surfaceY(CONFIG.world.width - 3) > CONFIG.world.waterLevel, `seed ${seed} right edge`);
  }
});

test("isSolid bounds rules and surface consistency", () => {
  const t = Terrain.generate(7);
  const x = 1200, sy = t.surfaceY(x);
  assert.ok(!t.isSolid(x, sy - 1) && t.isSolid(x, sy));
  assert.ok(!t.isSolid(-5, 500) && !t.isSolid(5000, 500) && !t.isSolid(x, -10));
  assert.ok(t.isSolid(x, CONFIG.world.height + 5));
});

test("RGBA alpha matches the mask exactly (render == collision)", () => {
  const t = Terrain.generate(9), rgba = t.toRGBA();
  for (let i = 0; i < t.mask.length; i += 997) assert.equal(rgba[i * 4 + 3] === 255, t.mask[i] !== 0);
});

test("camera: never shows void, zoom keeps cursor point fixed, round-trips", () => {
  const c = new Camera(); c.setViewport(1200, 700); c.reset();
  assert.ok(c.zoom >= 0.7 - 1e-9);
  c.pan(-100000, -100000);
  assert.ok(c.x - 600 / c.zoom >= -1e-6 && c.y - 350 / c.zoom >= -1e-6);
  c.reset(); c.zoomAt(600, 350, 1.5);
  const before = c.screenToWorld(700, 300); c.zoomAt(700, 300, 1.3);
  const after = c.screenToWorld(700, 300);
  assert.ok(Math.hypot(before.x - after.x, before.y - after.y) < 1e-6);
  const s = c.worldToScreen(1000, 500), w = c.screenToWorld(s.x, s.y);
  assert.ok(Math.abs(w.x - 1000) < 1e-6 && Math.abs(w.y - 500) < 1e-6);
  for (let i = 0; i < 40; i++) c.zoomAt(600, 350, 0.5);
  assert.ok(c.zoom >= c.fitZoom - 1e-9);
});
