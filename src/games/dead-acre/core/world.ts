import { LOOT, makeItem, type Item } from "./items";
import { irange, makeRng, pick, range, type Rng } from "./rng";

/** One tile is one metre. The town is a grid of roads with houses, a few stores and woods around the edge. */
export const W = 144;
export const H = 144;

export const enum G { GRASS, ROAD, SIDEWALK, WOOD, TILE, CARPET, DIRT, CONCRETE }
/** Edge contents. Each tile owns its north edge and its west edge. */
export const enum E { NONE, WALL, DOOR, WINDOW }

export type ObjKind =
  | "tree" | "pine" | "bush" | "car" | "fridge" | "counter" | "sink" | "stove" | "wardrobe" | "bed" | "nightstand"
  | "sofa" | "table" | "shelf" | "crate" | "toilet" | "medicine" | "fence" | "dumpster" | "lamp" | "pile";
export interface Obj {
  id: number;
  kind: ObjKind;
  /** Centre and size of the footprint. */
  x: number; z: number; w: number; d: number;
  /** Facing, in radians (0 = +z). */
  rot: number;
  solid: boolean;
  /** Visual tint for cars, sofas and so on. */
  color: number;
  container: number;
  building: number;
}
export interface Container { id: number; kind: string; obj: number; items: Item[]; searched: boolean }
export interface Door { key: number; open: boolean; hp: number; tx: number; tz: number; north: boolean; building: number }
export interface Building {
  id: number; x0: number; z0: number; x1: number; z1: number;
  kind: "house" | "store"; wall: number; roof: number;
}
export interface World {
  seed: number;
  ground: Uint8Array;
  edgeN: Uint8Array;
  edgeW: Uint8Array;
  /** Building id that owns each tile's floor, or -1 outdoors. */
  indoor: Int16Array;
  /** Tiles a zombie can't walk through (furniture, cars, trunks). */
  blocked: Uint8Array;
  objs: Obj[];
  containers: Container[];
  doors: Map<number, Door>;
  buildings: Building[];
  /** Sinks still have water until this day. */
  waterUntilDay: number;
  playerSpawn: { x: number; z: number };
  zombieSpawns: { x: number; z: number; indoor: boolean }[];
  /** Spatial index: tile -> object ids. */
  objGrid: number[][];
}

export const idx = (x: number, z: number) => z * W + x;
export const inside = (x: number, z: number) => x >= 0 && z >= 0 && x < W && z < H;
export const doorKey = (x: number, z: number, north: boolean) => idx(x, z) * 2 + (north ? 0 : 1);

export const ROADS = [14, 50, 86, 122];
export const ROAD_W = 6;
const WALL_COLORS = [0xd9d2c3, 0xb9c4c9, 0xcfb79a, 0xa9b39a, 0xe2dccd, 0x9fa9b5, 0xc8a98f, 0xb3a28c];
const ROOF_COLORS = [0x4a4440, 0x5b3b33, 0x3d4650, 0x4f5244, 0x6a5848, 0x38383c];
const CAR_COLORS = [0x8c1d1d, 0x23395d, 0xd8d8d8, 0x2b2b2b, 0x56606b, 0x3f5d3a, 0xb59a6a, 0x7a7f86];
const SOFA_COLORS = [0x6b4f3a, 0x4d5a6b, 0x7a3b36, 0x5d6650, 0x8a7d6b];

export function generateWorld(seed: number): World {
  const r = makeRng(seed);
  const n = W * H;
  const w: World = {
    seed,
    ground: new Uint8Array(n),
    edgeN: new Uint8Array(n),
    edgeW: new Uint8Array(n),
    indoor: new Int16Array(n).fill(-1),
    blocked: new Uint8Array(n),
    objs: [],
    containers: [],
    doors: new Map(),
    buildings: [],
    waterUntilDay: irange(r, 2, 4),
    playerSpawn: { x: 60, z: 60 },
    zombieSpawns: [],
    objGrid: Array.from({ length: n }, () => []),
  };

  // Roads with sidewalks on both sides.
  for (const s of ROADS) {
    for (let a = 0; a < W; a++) {
      for (let k = -2; k < ROAD_W + 2; k++) {
        const g = k < 0 || k >= ROAD_W ? G.SIDEWALK : G.ROAD;
        for (const [x, z] of [[s + k, a], [a, s + k]]) {
          if (!inside(x, z)) continue;
          const i = idx(x, z);
          if (w.ground[i] !== G.ROAD) w.ground[i] = g;
        }
      }
    }
  }

  // Blocks between the roads, each split into lots.
  const spans: [number, number][] = [];
  const edges = [0, ...ROADS.flatMap((s) => [s - 2, s + ROAD_W + 2]), W];
  for (let i = 0; i < edges.length; i += 2) if (edges[i + 1] - edges[i] >= 12) spans.push([edges[i], edges[i + 1]]);

  const houses: Building[] = [];
  for (const [bx0, bx1] of spans) {
    for (const [bz0, bz1] of spans) {
      const outer = bx0 === 0 || bz0 === 0 || bx1 === W || bz1 === H;
      if (outer) { forest(w, r, bx0, bz0, bx1, bz1); continue; }
      const bw = bx1 - bx0, bd = bz1 - bz0;
      const halfX = Math.floor(bw / 2), halfZ = Math.floor(bd / 2);
      // One block in a few gets a store across its top half.
      if (r() < 0.35) {
        const b = store(w, r, bx0 + 1, bz0 + 1, bx1 - 1, bz0 + halfZ - 1);
        if (b) houses.push(b);
        for (const lx of [bx0, bx0 + halfX]) {
          const b2 = lot(w, r, lx, bz0 + halfZ, lx + (lx === bx0 ? halfX : bw - halfX), bz1, false);
          if (b2) houses.push(b2);
        }
      } else {
        for (const lx of [bx0, bx0 + halfX]) for (const lz of [bz0, bz0 + halfZ]) {
          const lw = lx === bx0 ? halfX : bw - halfX, ld = lz === bz0 ? halfZ : bd - halfZ;
          const b = lot(w, r, lx, lz, lx + lw, lz + ld, lz === bz0);
          if (b) houses.push(b);
        }
      }
    }
  }

  // Parked cars along the curbs, and some abandoned in the lanes.
  for (const s of ROADS) {
    for (let a = 2; a < W - 6; a += irange(r, 6, 14)) {
      if (ROADS.some((q) => a + 5 > q - 2 && a < q + ROAD_W + 2)) continue;
      const side = r() < 0.5 ? 0.9 : ROAD_W - 0.9;
      const lane = r() < 0.15 ? range(r, 2, ROAD_W - 2) : side;
      if (r() < 0.5) addCar(w, r, s + lane, a + 2.2, r() < 0.5 ? 0 : Math.PI);
      else addCar(w, r, a + 2.2, s + lane, Math.PI / 2 + (r() < 0.5 ? 0 : Math.PI));
    }
  }
  // Street lamps.
  for (const s of ROADS) for (let a = 4; a < W; a += 16) {
    if (ROADS.some((q) => a > q - 3 && a < q + ROAD_W + 3)) continue;
    addObj(w, "lamp", s - 1.5, a + 0.5, 0.3, 0.3, 0, true, 0, -1);
    addObj(w, "lamp", a + 0.5, s + ROAD_W + 1.5, 0.3, 0.3, 0, true, 0, -1);
  }

  // Player starts inside a house near the middle; zombies everywhere else.
  const mid = houses.filter((b) => b.kind === "house").sort((a, b) =>
    Math.hypot((a.x0 + a.x1) / 2 - W / 2, (a.z0 + a.z1) / 2 - H / 2) - Math.hypot((b.x0 + b.x1) / 2 - W / 2, (b.z0 + b.z1) / 2 - H / 2));
  const home = mid[0] ?? houses[0];
  if (home) w.playerSpawn = freeTileIn(w, r, home) ?? w.playerSpawn;
  for (const b of houses) {
    if (b === home) continue;
    const c = b.kind === "store" ? irange(r, 2, 5) : r() < 0.55 ? irange(r, 1, 2) : 0;
    for (let k = 0; k < c; k++) { const p = freeTileIn(w, r, b); if (p) w.zombieSpawns.push({ ...p, indoor: true }); }
  }
  let tries = 0;
  while (w.zombieSpawns.length < 150 && tries++ < 5000) {
    const x = range(r, 2, W - 2), z = range(r, 2, H - 2);
    const i = idx(Math.floor(x), Math.floor(z));
    if (w.indoor[i] >= 0 || w.blocked[i]) continue;
    if (Math.hypot(x - w.playerSpawn.x, z - w.playerSpawn.z) < 18) continue;
    // Denser on the streets than in the woods.
    if (w.ground[i] === G.DIRT && r() < 0.6) continue;
    w.zombieSpawns.push({ x, z, indoor: false });
  }
  return w;
}

function freeTileIn(w: World, r: Rng, b: Building) {
  for (let k = 0; k < 60; k++) {
    const x = irange(r, b.x0, b.x1 - 1), z = irange(r, b.z0, b.z1 - 1);
    const i = idx(x, z);
    if (w.indoor[i] === b.id && !w.blocked[i]) return { x: x + 0.5, z: z + 0.5 };
  }
  return null;
}

export function addObj(w: World, kind: ObjKind, x: number, z: number, ow: number, od: number, rot: number, solid: boolean, color: number, building: number, loot?: string): Obj {
  const o: Obj = { id: w.objs.length, kind, x, z, w: ow, d: od, rot, solid, color, container: -1, building };
  w.objs.push(o);
  if (loot) {
    const c: Container = { id: w.containers.length, kind: loot, obj: o.id, items: [], searched: false };
    w.containers.push(c);
    o.container = c.id;
  }
  const x0 = Math.floor(x - ow / 2), x1 = Math.floor(x + ow / 2 - 0.001), z0 = Math.floor(z - od / 2), z1 = Math.floor(z + od / 2 - 0.001);
  for (let tz = z0; tz <= z1; tz++) for (let tx = x0; tx <= x1; tx++) {
    if (!inside(tx, tz)) continue;
    w.objGrid[idx(tx, tz)].push(o.id);
    if (solid && kind !== "tree" && kind !== "pine" && kind !== "lamp" && kind !== "fence") w.blocked[idx(tx, tz)] = 1;
  }
  return o;
}

/** Fills a container with loot. Done lazily, the first time someone searches it, so the RNG doesn't depend on order. */
export function rollLoot(c: Container, r: Rng) {
  const table = LOOT[c.kind];
  if (!table) return;
  const total = table.reduce((s, [, wt]) => s + wt, 0);
  const n = r() < 0.25 ? 0 : irange(r, 1, c.kind === "shelf" || c.kind === "counter" ? 4 : 2);
  for (let k = 0; k < n; k++) {
    let roll = r() * total;
    for (const [id, wt] of table) { roll -= wt; if (roll <= 0) { c.items.push(makeItem(id, id === "pistol" ? irange(r, 0, 9) : r() < 0.3 ? irange(r, 40, 90) : 100)); break; } }
  }
}

function addCar(w: World, r: Rng, x: number, z: number, rot: number) {
  const along = Math.abs(Math.sin(rot)) > 0.5;
  addObj(w, "car", x, z, along ? 4.3 : 1.9, along ? 1.9 : 4.3, rot, true, pick(r, CAR_COLORS), -1, r() < 0.6 ? "trunk" : undefined);
}

function forest(w: World, r: Rng, x0: number, z0: number, x1: number, z1: number) {
  for (let z = z0; z < z1; z++) for (let x = x0; x < x1; x++) if (w.ground[idx(x, z)] === G.GRASS && r() < 0.35) w.ground[idx(x, z)] = G.DIRT;
  const count = Math.floor(((x1 - x0) * (z1 - z0)) / 9);
  for (let k = 0; k < count; k++) {
    const x = range(r, x0 + 0.5, x1 - 0.5), z = range(r, z0 + 0.5, z1 - 0.5);
    if (w.ground[idx(Math.floor(x), Math.floor(z))] === G.ROAD || w.ground[idx(Math.floor(x), Math.floor(z))] === G.SIDEWALK) continue;
    const roll = r();
    if (roll < 0.5) addObj(w, "pine", x, z, 0.5, 0.5, r() * 6.28, true, 0, -1);
    else if (roll < 0.8) addObj(w, "tree", x, z, 0.5, 0.5, r() * 6.28, true, 0, -1);
    else addObj(w, "bush", x, z, 1, 1, r() * 6.28, false, 0, -1);
  }
}

/** Sets a straight run of edges from (x,z) going along x (north edges) or along z (west edges). */
function edgeRun(w: World, x: number, z: number, len: number, north: boolean, v: number) {
  for (let k = 0; k < len; k++) {
    const tx = north ? x + k : x, tz = north ? z : z + k;
    if (!inside(tx, tz)) continue;
    (north ? w.edgeN : w.edgeW)[idx(tx, tz)] = v;
  }
}
function setDoor(w: World, x: number, z: number, north: boolean, b: number) {
  (north ? w.edgeN : w.edgeW)[idx(x, z)] = E.DOOR;
  w.doors.set(doorKey(x, z, north), { key: doorKey(x, z, north), open: false, hp: 100, tx: x, tz: z, north, building: b });
}

interface Room { x0: number; z0: number; x1: number; z1: number; type: string }

/** A residential lot: a house with rooms, furniture, a yard and maybe a fence. `frontNorth` means the road is to the north. */
function lot(w: World, r: Rng, lx0: number, lz0: number, lx1: number, lz1: number, frontNorth: boolean): Building | null {
  const lw = lx1 - lx0, ld = lz1 - lz0;
  if (r() < 0.12) { // Empty lot: a little park.
    for (let k = 0; k < 6; k++) addObj(w, r() < 0.5 ? "tree" : "bush", range(r, lx0 + 1, lx1 - 1), range(r, lz0 + 1, lz1 - 1), r() < 0.5 ? 0.5 : 1, 0.5, r() * 6, true, 0, -1);
    return null;
  }
  const hw = irange(r, 8, Math.min(11, lw - 3)), hd = irange(r, 7, Math.min(9, ld - 4));
  const x0 = lx0 + irange(r, 1, lw - hw - 1);
  const z0 = frontNorth ? lz0 + 2 : lz1 - 2 - hd;
  const b: Building = { id: w.buildings.length, x0, z0, x1: x0 + hw, z1: z0 + hd, kind: "house", wall: pick(r, WALL_COLORS), roof: pick(r, ROOF_COLORS) };
  w.buildings.push(b);
  shell(w, r, b);

  // Rooms: split once along x, then split the bigger side along z.
  const rooms: Room[] = [];
  const sx = x0 + irange(r, 3, hw - 4);
  const A: Room = { x0, z0, x1: sx, z1: z0 + hd, type: "" };
  const B: Room = { x0: sx, z0, x1: x0 + hw, z1: z0 + hd, type: "" };
  edgeRun(w, sx, z0, hd, false, E.WALL);
  const big = B.x1 - B.x0 >= A.x1 - A.x0 ? B : A, small = big === B ? A : B;
  const sz = z0 + irange(r, 3, hd - 3);
  const B1: Room = { ...big, z1: sz }, B2: Room = { ...big, z0: sz };
  edgeRun(w, big.x0, sz, big.x1 - big.x0, true, E.WALL);
  setDoor(w, irange(r, big.x0, big.x1 - 1), sz, true, b.id);
  rooms.push(small, B1, B2);
  // Sometimes carve a bathroom off the small side.
  if (small.z1 - small.z0 >= 6 && small.x1 - small.x0 >= 3) {
    const cz = frontNorth ? small.z1 - 2 : small.z0 + 2;
    const bath: Room = frontNorth ? { ...small, z0: cz } : { ...small, z1: cz };
    if (frontNorth) small.z1 = cz; else small.z0 = cz;
    edgeRun(w, small.x0, cz, small.x1 - small.x0, true, E.WALL);
    setDoor(w, irange(r, small.x0, small.x1 - 1), cz, true, b.id);
    bath.type = "bath";
    rooms.push(bath);
  }
  // Door from the small side into the big side, never through the bathroom.
  setDoor(w, sx, irange(r, small.z0, small.z1 - 1), false, b.id);
  const named = rooms.filter((q) => !q.type).sort((a, c) => (c.x1 - c.x0) * (c.z1 - c.z0) - (a.x1 - a.x0) * (a.z1 - a.z0));
  ["living", "kitchen", "bedroom"].forEach((t, k) => { if (named[k]) named[k].type = t; });

  // Front door on the road side of the house, back door on the other.
  const fz = frontNorth ? z0 : z0 + hd;
  const living = rooms.find((q) => q.type === "living")!;
  const fronts = rooms.filter((q) => (frontNorth ? q.z0 === z0 : q.z1 === z0 + hd) && q.type !== "bath");
  const frontRoom = fronts.includes(living) ? living : fronts[0] ?? living;
  setDoor(w, irange(r, frontRoom.x0 + 1, Math.max(frontRoom.x0 + 1, frontRoom.x1 - 2)), fz, true, b.id);
  if (r() < 0.6) {
    const bz = frontNorth ? z0 + hd : z0;
    const backRoom = rooms.find((q) => (frontNorth ? q.z1 === z0 + hd : q.z0 === z0) && q.type !== "bath");
    if (backRoom) setDoor(w, irange(r, backRoom.x0 + 1, Math.max(backRoom.x0 + 1, backRoom.x1 - 2)), bz, true, b.id);
  }

  for (const q of rooms) {
    const g = q.type === "kitchen" || q.type === "bath" ? G.TILE : q.type === "bedroom" ? G.CARPET : G.WOOD;
    for (let z = q.z0; z < q.z1; z++) for (let x = q.x0; x < q.x1; x++) w.ground[idx(x, z)] = g;
    furnish(w, r, q, b);
  }

  // Driveway with a car, yard trees, and maybe a back fence.
  const dx = x0 + hw + 1 < lx1 - 2 ? x0 + hw + 1 : x0 - 3;
  if (dx >= lx0 && dx + 2 < lx1) {
    const dz0 = frontNorth ? lz0 : z0 + 1, dz1 = frontNorth ? z0 + hd - 1 : lz1;
    for (let z = dz0; z < dz1; z++) for (let x = dx; x < dx + 3; x++) if (w.ground[idx(x, z)] === G.GRASS) w.ground[idx(x, z)] = G.CONCRETE;
    if (r() < 0.55) addCar(w, r, dx + 1.5, (dz0 + dz1) / 2, r() < 0.5 ? 0 : Math.PI);
  }
  for (let k = 0; k < 3; k++) {
    const tx = range(r, lx0 + 0.7, lx1 - 0.7), tz = frontNorth ? range(r, z0 + hd + 1, lz1 - 0.7) : range(r, lz0 + 0.7, z0 - 1);
    const ti = idx(Math.floor(tx), Math.floor(tz));
    if (w.ground[ti] === G.GRASS && !w.objGrid[ti].length) addObj(w, r() < 0.6 ? "tree" : "bush", tx, tz, 0.5, 0.5, r() * 6, r() < 0.6, 0, -1);
  }
  if (r() < 0.5) {
    const fz2 = frontNorth ? lz1 - 0.15 : lz0 + 0.15;
    for (let x = lx0 + 0.5; x < lx1; x += 1) if (!w.blocked[idx(Math.floor(x), Math.floor(fz2))]) addObj(w, "fence", x, fz2, 1, 0.12, 0, true, 0, -1);
  }
  return b;
}

/** Exterior walls of a building, with windows spaced along them. */
function shell(w: World, r: Rng, b: Building) {
  const hw = b.x1 - b.x0, hd = b.z1 - b.z0;
  edgeRun(w, b.x0, b.z0, hw, true, E.WALL);
  edgeRun(w, b.x0, b.z1, hw, true, E.WALL);
  edgeRun(w, b.x0, b.z0, hd, false, E.WALL);
  edgeRun(w, b.x1, b.z0, hd, false, E.WALL);
  for (let x = b.x0 + 1; x < b.x1 - 1; x++) {
    if (r() < 0.33) w.edgeN[idx(x, b.z0)] = E.WINDOW;
    if (r() < 0.33) w.edgeN[idx(x, b.z1)] = E.WINDOW;
  }
  for (let z = b.z0 + 1; z < b.z1 - 1; z++) {
    if (r() < 0.3) w.edgeW[idx(b.x0, z)] = E.WINDOW;
    if (r() < 0.3) w.edgeW[idx(b.x1, z)] = E.WINDOW;
  }
  for (let z = b.z0; z < b.z1; z++) for (let x = b.x0; x < b.x1; x++) w.indoor[idx(x, z)] = b.id;
}

/** Is any edge of this tile a door? Furniture must not block a doorway. */
function nearDoor(w: World, x: number, z: number) {
  const e = (v: number) => v === E.DOOR;
  return e(w.edgeN[idx(x, z)]) || e(w.edgeW[idx(x, z)]) || (inside(x + 1, z) && e(w.edgeW[idx(x + 1, z)])) || (inside(x, z + 1) && e(w.edgeN[idx(x, z + 1)]));
}

/** Would blocking tile (x,z) still leave every free floor tile of the building reachable (all doors treated as open)? */
function staysConnected(w: World, b: Building, x: number, z: number) {
  const bi = idx(x, z);
  w.blocked[bi] = 1;
  let total = 0, start = -1;
  for (let tz = b.z0; tz < b.z1; tz++) for (let tx = b.x0; tx < b.x1; tx++) {
    const i = idx(tx, tz);
    if (w.blocked[i]) continue;
    total++;
    if (start < 0) start = i;
  }
  const seen = new Set<number>(start >= 0 ? [start] : []);
  const stack = start >= 0 ? [start] : [];
  while (stack.length) {
    const i = stack.pop()!, cx = i % W, cz = (i - cx) / W;
    for (const [dx, dz] of DIRS4) {
      const nx = cx + dx, nz = cz + dz;
      if (nx < b.x0 || nz < b.z0 || nx >= b.x1 || nz >= b.z1) continue;
      const ni = idx(nx, nz);
      if (w.blocked[ni] || seen.has(ni)) continue;
      const e = edgeBetween(w, cx, cz, dx, dz);
      if (e.v === E.WALL || e.v === E.WINDOW) continue;
      seen.add(ni); stack.push(ni);
    }
  }
  w.blocked[bi] = 0;
  return seen.size === total;
}

function furnish(w: World, r: Rng, q: Room, b: Building) {
  const want: Record<string, [ObjKind, string | undefined][]> = {
    kitchen: [["fridge", "fridge"], ["counter", "counter"], ["stove", undefined], ["sink", undefined], ["counter", "counter"], ["table", undefined]],
    bedroom: [["bed", undefined], ["wardrobe", "wardrobe"], ["nightstand", "nightstand"], ["shelf", "shelf"]],
    living: [["sofa", undefined], ["shelf", "shelf"], ["table", undefined], ["crate", "crate"]],
    bath: [["toilet", undefined], ["medicine", "medicine"], ["sink", undefined]],
  };
  // Candidate tiles hug the walls, facing into the room.
  const spots: { x: number; z: number; rot: number }[] = [];
  for (let x = q.x0; x < q.x1; x++) { spots.push({ x, z: q.z0, rot: 0 }); spots.push({ x, z: q.z1 - 1, rot: Math.PI }); }
  for (let z = q.z0 + 1; z < q.z1 - 1; z++) { spots.push({ x: q.x0, z, rot: Math.PI / 2 }); spots.push({ x: q.x1 - 1, z, rot: -Math.PI / 2 }); }
  for (let k = spots.length - 1; k > 0; k--) { const j = Math.floor(r() * (k + 1)); [spots[k], spots[j]] = [spots[j], spots[k]]; }
  for (const [kind, loot] of want[q.type] ?? []) {
    if (kind === "table") {
      const cx = Math.floor((q.x0 + q.x1) / 2), cz = Math.floor((q.z0 + q.z1) / 2);
      if (!w.blocked[idx(cx, cz)] && !nearDoor(w, cx, cz) && q.x1 - q.x0 >= 4 && q.z1 - q.z0 >= 4 && staysConnected(w, b, cx, cz)) addObj(w, "table", cx + 0.5, cz + 0.5, 1, 1, 0, true, 0x6b4a30, b.id);
      continue;
    }
    const s = spots.find((p) => !w.blocked[idx(p.x, p.z)] && !nearDoor(w, p.x, p.z) && staysConnected(w, b, p.x, p.z));
    if (!s) continue;
    addObj(w, kind, s.x + 0.5, s.z + 0.5, 0.95, 0.95, s.rot, true, kind === "sofa" || kind === "bed" ? pick(r, SOFA_COLORS) : 0, b.id, loot);
  }
}

/** A corner store or hardware store: one big room with aisles. */
function store(w: World, r: Rng, x0: number, z0: number, x1: number, z1: number): Building | null {
  if (x1 - x0 < 12 || z1 - z0 < 8) return null;
  const b: Building = { id: w.buildings.length, x0, z0, x1, z1, kind: "store", wall: pick(r, [0x8f8a80, 0x9c6b52, 0x7d8a8f]), roof: 0x3a3a3a };
  w.buildings.push(b);
  shell(w, r, b);
  for (let x = x0 + 1; x < x1 - 1; x++) w.edgeN[idx(x, z0)] = E.WINDOW;
  const mx = Math.floor((x0 + x1) / 2);
  w.edgeN[idx(mx - 1, z0)] = E.WALL; w.edgeN[idx(mx + 2, z0)] = E.WALL;
  setDoor(w, mx, z0, true, b.id); setDoor(w, mx + 1, z0, true, b.id);
  setDoor(w, x1 - 2, z1, true, b.id);
  for (let z = z0; z < z1; z++) for (let x = x0; x < x1; x++) w.ground[idx(x, z)] = G.TILE;
  // Aisles of shelves, a counter near the entrance, crates in the back.
  for (let x = x0 + 2; x < x1 - 2; x += 3) {
    if (x === mx || x === mx + 1) continue;
    for (let z = z0 + 3; z < z1 - 2; z++) addObj(w, "shelf", x + 0.5, z + 0.5, 0.95, 0.95, Math.PI / 2, true, 0, b.id, r() < 0.6 ? pick(r, ["shelf", "counter", "fridge", "medicine"]) : undefined);
  }
  addObj(w, "counter", x0 + 1.5, z0 + 1.5, 0.95, 0.95, 0, true, 0, b.id, "counter");
  addObj(w, "crate", x1 - 1.5, z1 - 1.5, 0.95, 0.95, 0, true, 0, b.id, "crate");
  addObj(w, "dumpster", x1 + 1.2, z1 - 1.5, 1.2, 2, 0, true, 0x2f4a33, -1, "crate");
  return b;
}

// ---------- queries ----------

export const edgeBlocksMove = (w: World, v: number, key: number) => v === E.WALL || v === E.WINDOW || (v === E.DOOR && !w.doors.get(key)?.open);
export const edgeBlocksSight = (w: World, v: number, key: number) => v === E.WALL || (v === E.DOOR && !w.doors.get(key)?.open);

/** Can you step from tile (x,z) to its neighbour (x+dx, z+dz)? dx/dz are -1, 0 or 1 with one of them 0. */
export function edgeBetween(w: World, x: number, z: number, dx: number, dz: number): { v: number; key: number } {
  if (dx === 1) return { v: w.edgeW[idx(x + 1, z)], key: doorKey(x + 1, z, false) };
  if (dx === -1) return { v: w.edgeW[idx(x, z)], key: doorKey(x, z, false) };
  if (dz === 1) return { v: w.edgeN[idx(x, z + 1)], key: doorKey(x, z + 1, true) };
  return { v: w.edgeN[idx(x, z)], key: doorKey(x, z, true) };
}

/** Grid ray walk from a to b. Returns false as soon as a wall or closed door is crossed. */
export function lineOfSight(w: World, ax: number, az: number, bx: number, bz: number, test = edgeBlocksSight): boolean {
  let x = Math.floor(ax), z = Math.floor(az);
  const tx = Math.floor(bx), tz = Math.floor(bz);
  const dx = bx - ax, dz = bz - az;
  const sx = Math.sign(dx), sz = Math.sign(dz);
  const tdx = sx ? Math.abs(1 / dx) : Infinity, tdz = sz ? Math.abs(1 / dz) : Infinity;
  let tmx = sx > 0 ? (x + 1 - ax) * tdx : sx < 0 ? (ax - x) * tdx : Infinity;
  let tmz = sz > 0 ? (z + 1 - az) * tdz : sz < 0 ? (az - z) * tdz : Infinity;
  for (let guard = 0; guard < 400 && (x !== tx || z !== tz); guard++) {
    if (!inside(x, z)) return false;
    if (tmx < tmz) {
      const e = edgeBetween(w, x, z, sx, 0);
      if (!inside(x + sx, z) || test(w, e.v, e.key)) return false;
      x += sx; tmx += tdx;
    } else {
      const e = edgeBetween(w, x, z, 0, sz);
      if (!inside(x, z + sz) || test(w, e.v, e.key)) return false;
      z += sz; tmz += tdz;
    }
  }
  return true;
}

/** Pushes a circle out of walls, closed doors, windows and solid objects. Mutates and returns p. */
export function collide(w: World, p: { x: number; z: number }, rad: number) {
  for (let pass = 0; pass < 2; pass++) {
    const cx = Math.floor(p.x), cz = Math.floor(p.z);
    for (let tz = cz - 1; tz <= cz + 1; tz++) for (let tx = cx - 1; tx <= cx + 1; tx++) {
      if (!inside(tx, tz)) continue;
      const i = idx(tx, tz), t = 0.09;
      if (edgeBlocksMove(w, w.edgeN[i], doorKey(tx, tz, true))) pushOut(p, rad, tx - t, tz - t, tx + 1 + t, tz + t);
      if (edgeBlocksMove(w, w.edgeW[i], doorKey(tx, tz, false))) pushOut(p, rad, tx - t, tz - t, tx + t, tz + 1 + t);
      for (const oid of w.objGrid[i]) {
        const o = w.objs[oid];
        if (!o.solid) continue;
        if (o.kind === "tree" || o.kind === "pine" || o.kind === "lamp") pushOutCircle(p, rad, o.x, o.z, 0.22);
        else pushOut(p, rad, o.x - o.w / 2, o.z - o.d / 2, o.x + o.w / 2, o.z + o.d / 2);
      }
    }
  }
  p.x = Math.min(W - 0.5, Math.max(0.5, p.x));
  p.z = Math.min(H - 0.5, Math.max(0.5, p.z));
  return p;
}
function pushOut(p: { x: number; z: number }, rad: number, x0: number, z0: number, x1: number, z1: number) {
  const qx = Math.max(x0, Math.min(p.x, x1)), qz = Math.max(z0, Math.min(p.z, z1));
  let dx = p.x - qx, dz = p.z - qz;
  const d2 = dx * dx + dz * dz;
  if (d2 >= rad * rad) return;
  if (d2 < 1e-8) { // Centre inside the box: leave by the nearest side.
    const opts = [[p.x - x0, -1, 0], [x1 - p.x, 1, 0], [p.z - z0, 0, -1], [z1 - p.z, 0, 1]].sort((a, b) => a[0] - b[0])[0];
    p.x += opts[1] * (opts[0] + rad); p.z += opts[2] * (opts[0] + rad);
    return;
  }
  const d = Math.sqrt(d2);
  dx /= d; dz /= d;
  p.x = qx + dx * rad; p.z = qz + dz * rad;
}
function pushOutCircle(p: { x: number; z: number }, rad: number, cx: number, cz: number, cr: number) {
  const dx = p.x - cx, dz = p.z - cz, d = Math.hypot(dx, dz), m = rad + cr;
  if (d >= m || d < 1e-6) return;
  p.x = cx + (dx / d) * m; p.z = cz + (dz / d) * m;
}

/** Distances from every tile to (px,pz), walking around walls. Closed doors cost extra so zombies prefer open ways but still bash through. */
export function flowField(w: World, px: number, pz: number, maxDist = 60): Float32Array {
  const dist = new Float32Array(W * H).fill(Infinity);
  const start = idx(Math.floor(px), Math.floor(pz));
  dist[start] = 0;
  // Bucketed Dijkstra: costs are small integers.
  const buckets: number[][] = [[start]];
  for (let c = 0; c < buckets.length && c <= maxDist; c++) {
    const list = buckets[c];
    if (!list) continue;
    for (const i of list) {
      if (dist[i] < c) continue;
      const x = i % W, z = (i - x) / W;
      for (const [dx, dz] of DIRS4) {
        const nx = x + dx, nz = z + dz;
        if (!inside(nx, nz)) continue;
        const ni = idx(nx, nz);
        const e = edgeBetween(w, x, z, dx, dz);
        if (e.v === E.WALL || e.v === E.WINDOW) continue;
        // Furniture and cars are expensive rather than impassable, so the field never gets cut off around a prop.
        const cost = (e.v === E.DOOR && !w.doors.get(e.key)?.open ? 8 : 1) + (w.blocked[ni] ? 6 : 0);
        const nd = c + cost;
        if (nd < dist[ni]) { dist[ni] = nd; (buckets[nd] ??= []).push(ni); }
      }
    }
  }
  return dist;
}
export const DIRS4 = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const;
