import { CONFIG } from "../config";
import { lerp, makeNoise1D, mulberry32, smoothstep } from "./rng";
import type { Terrain } from "./terrain";

/**
 * Battlefields. Each theme has its own terrain generator (shape, materials, structures), palette, sky and weather.
 * Pure TypeScript: generation is deterministic per (seed, map) so every client builds the identical terrain.
 *
 * Materials in Terrain.mask: 0 air, 1 soil, 2 rock (harder: smaller craters), 3 concrete (hardest: walls, bunkers, cover).
 */
export const AIR = 0, SOIL = 1, ROCK = 2, CONCRETE = 3;
/** Fraction of a blast's crater radius that removes each material. */
export const HARDNESS = [0, 1, 0.6, 0.48] as const;

export type MapId = "valley" | "desert" | "arctic" | "ruins" | "volcanic" | "jungle" | "oilrig" | "moon";
export const MAP_IDS: readonly MapId[] = ["valley", "desert", "arctic", "ruins", "volcanic", "jungle", "oilrig", "moon"];
export const isMapId = (x: unknown): x is MapId => typeof x === "string" && (MAP_IDS as readonly string[]).includes(x);

type RGB = readonly [number, number, number];
export interface TerrainPalette { edge: RGB; top: RGB; soil1: RGB; soil2: RGB; deep: RGB; rock: RGB; rock2: RGB; concrete: RGB }
export type Weather = "none" | "snow" | "embers" | "dust" | "rain";
export type DecorKind = "tree" | "pine" | "bush" | "cactus" | "deadtree" | "lamp" | "barrel" | "sandbags" | "vent" | "wreck" | "palm" | "fern" | "flag" | "pipe";

export interface MapTheme {
  id: MapId;
  name: string;
  emoji: string;
  blurb: string;
  palette: TerrainPalette;
  sky: readonly [string, string, string];
  mountains: readonly [string, string];
  sun: { color: string; glow: string; x: number; y: number; r: number } | null;
  cloud: string;
  liquid: { name: string; top: string; mid: string; deep: string; line: string; glow?: string };
  weather: Weather;
  decor: readonly DecorKind[];
  /** Map physics: gravity multiplier (characters + shells) and wind multiplier. */
  physics?: { gravity: number; wind: number };
  /** Draw a starfield (space / night). */
  stars?: boolean;
}

export const MAPS: Record<MapId, MapTheme> = {
  valley: {
    id: "valley", name: "Green Valley", emoji: "🌲", blurb: "Rolling hills, a river, rock arches and watchtowers.",
    palette: { edge: [46, 66, 36], top: [84, 128, 58], soil1: [118, 92, 58], soil2: [96, 74, 52], deep: [78, 70, 62], rock: [112, 112, 108], rock2: [92, 92, 90], concrete: [150, 148, 140] },
    sky: ["#3f9fe0", "#8fcaf0", "#e4f4ff"], mountains: ["#9cbfd8", "#6f9a7e"],
    sun: { color: "#fff6c8", glow: "rgba(255,240,170,0.35)", x: 0.78, y: 0.16, r: 34 }, cloud: "rgba(255,255,255,0.85)",
    liquid: { name: "river", top: "rgba(70,160,197,0.85)", mid: "rgba(24,105,150,0.9)", deep: "rgba(10,48,80,0.96)", line: "rgba(193,229,224,0.8)" },
    weather: "none", decor: ["tree", "tree", "bush", "sandbags", "tree", "barrel"],
  },
  desert: {
    id: "desert", name: "Red Canyon", emoji: "🏜️", blurb: "Terraced mesas, sandstone strata and natural arches.",
    palette: { edge: [150, 98, 54], top: [214, 170, 110], soil1: [201, 146, 88], soil2: [178, 118, 70], deep: [140, 88, 56], rock: [168, 92, 58], rock2: [140, 72, 46], concrete: [196, 170, 130] },
    sky: ["#3d8fd6", "#9cc9e6", "#f6dcb0"], mountains: ["#d9a87c", "#b9784e"],
    sun: { color: "#fffbe0", glow: "rgba(255,220,140,0.45)", x: 0.25, y: 0.14, r: 40 }, cloud: "rgba(255,248,235,0.7)",
    liquid: { name: "oasis", top: "rgba(60,170,170,0.85)", mid: "rgba(30,120,130,0.9)", deep: "rgba(14,60,70,0.96)", line: "rgba(200,240,230,0.8)" },
    weather: "dust", decor: ["cactus", "cactus", "deadtree", "barrel", "wreck", "sandbags"],
  },
  arctic: {
    id: "arctic", name: "Frozen Ridge", emoji: "🏔️", blurb: "Jagged peaks, ice shelves and freezing sea.",
    palette: { edge: [196, 214, 230], top: [240, 246, 252], soil1: [150, 160, 172], soil2: [120, 130, 146], deep: [90, 98, 112], rock: [150, 196, 222], rock2: [116, 168, 204], concrete: [170, 176, 184] },
    sky: ["#5a7fa8", "#a9c3dc", "#e9f1f8"], mountains: ["#c3d4e6", "#8ea6c0"],
    sun: { color: "#f4f8ff", glow: "rgba(220,235,255,0.35)", x: 0.7, y: 0.2, r: 26 }, cloud: "rgba(240,245,252,0.85)",
    liquid: { name: "icy sea", top: "rgba(120,180,210,0.85)", mid: "rgba(50,110,150,0.9)", deep: "rgba(16,44,74,0.96)", line: "rgba(235,248,255,0.9)" },
    weather: "snow", decor: ["pine", "pine", "pine", "sandbags", "barrel"],
  },
  ruins: {
    id: "ruins", name: "Urban Ruins", emoji: "🏚️", blurb: "Bombed-out buildings with floors to fight from.",
    palette: { edge: [62, 60, 56], top: [96, 92, 84], soil1: [112, 100, 86], soil2: [92, 84, 74], deep: [72, 68, 64], rock: [104, 100, 96], rock2: [86, 82, 80], concrete: [148, 144, 136] },
    sky: ["#6b6f7a", "#a59a8e", "#e2c3a0"], mountains: ["#8a8580", "#64605c"],
    sun: { color: "#ffd9a0", glow: "rgba(255,180,110,0.4)", x: 0.18, y: 0.3, r: 30 }, cloud: "rgba(120,115,110,0.55)",
    liquid: { name: "flooded canal", top: "rgba(90,120,110,0.88)", mid: "rgba(50,80,72,0.92)", deep: "rgba(22,38,36,0.96)", line: "rgba(170,190,170,0.7)" },
    weather: "rain", decor: ["lamp", "wreck", "barrel", "sandbags", "deadtree", "lamp"],
  },
  volcanic: {
    id: "volcanic", name: "Ash Island", emoji: "🌋", blurb: "A volcano of basalt spires above a sea of lava.",
    palette: { edge: [40, 34, 32], top: [72, 62, 58], soil1: [84, 72, 66], soil2: [66, 56, 52], deep: [50, 42, 40], rock: [58, 56, 60], rock2: [42, 40, 46], concrete: [110, 106, 102] },
    sky: ["#2a1a22", "#6a2e28", "#e0703a"], mountains: ["#5a3330", "#3a2524"],
    sun: { color: "#ffb070", glow: "rgba(255,120,60,0.4)", x: 0.82, y: 0.25, r: 46 }, cloud: "rgba(60,50,50,0.6)",
    liquid: { name: "lava", top: "rgba(255,170,60,0.95)", mid: "rgba(230,80,20,0.96)", deep: "rgba(120,20,10,0.98)", line: "rgba(255,230,140,0.95)", glow: "rgba(255,110,30,0.35)" },
    weather: "embers", decor: ["deadtree", "vent", "vent", "sandbags", "barrel"],
  },
  jungle: {
    id: "jungle", name: "Jungle Delta", emoji: "🌴", blurb: "Swampy lowlands, rock ledges and treehouse platforms.",
    palette: { edge: [30, 58, 26], top: [60, 120, 44], soil1: [92, 70, 44], soil2: [72, 56, 38], deep: [56, 50, 44], rock: [96, 104, 88], rock2: [76, 84, 70], concrete: [120, 96, 64] },
    sky: ["#3f8f6a", "#9fd3b0", "#e8f6e0"], mountains: ["#6fa58a", "#3f7a52"],
    sun: { color: "#fffbe0", glow: "rgba(255,250,200,0.3)", x: 0.6, y: 0.12, r: 30 }, cloud: "rgba(240,255,245,0.75)",
    liquid: { name: "swamp", top: "rgba(80,120,70,0.88)", mid: "rgba(46,80,44,0.92)", deep: "rgba(20,38,22,0.97)", line: "rgba(170,210,150,0.75)" },
    weather: "rain", decor: ["palm", "fern", "palm", "bush", "fern", "tree"],
  },
  oilrig: {
    id: "oilrig", name: "Oil Rig", emoji: "🛢️", blurb: "Steel decks on stilts over a stormy sea.",
    palette: { edge: [60, 64, 66], top: [96, 100, 100], soil1: [110, 104, 92], soil2: [90, 86, 78], deep: [70, 68, 64], rock: [86, 92, 96], rock2: [70, 76, 82], concrete: [128, 132, 136] },
    sky: ["#3d4f66", "#8296ad", "#cfd8e2"], mountains: ["#7d8fa3", "#5d6f83"],
    sun: null, cloud: "rgba(150,160,175,0.7)",
    liquid: { name: "sea", top: "rgba(50,110,150,0.88)", mid: "rgba(24,70,110,0.92)", deep: "rgba(8,30,56,0.97)", line: "rgba(200,225,240,0.85)" },
    weather: "rain", decor: ["pipe", "barrel", "flag", "pipe", "sandbags"],
  },
  moon: {
    id: "moon", name: "Lunar Base", emoji: "🌕", blurb: "Low gravity, no wind, craters, and the void below.",
    palette: { edge: [120, 120, 124], top: [170, 170, 174], soil1: [150, 150, 154], soil2: [124, 124, 130], deep: [92, 92, 98], rock: [110, 110, 118], rock2: [90, 90, 98], concrete: [176, 180, 188] },
    sky: ["#03040a", "#0b0f1e", "#1c2236"], mountains: ["#3a3d4a", "#2a2c36"],
    sun: { color: "#9ec8ff", glow: "rgba(120,170,255,0.25)", x: 0.8, y: 0.18, r: 40 }, cloud: "rgba(0,0,0,0)",
    liquid: { name: "void", top: "rgba(20,16,40,0.9)", mid: "rgba(8,6,20,0.96)", deep: "rgba(0,0,0,1)", line: "rgba(140,120,255,0.6)", glow: "rgba(110,90,255,0.18)" },
    weather: "none", decor: ["flag", "pipe", "sandbags"], physics: { gravity: 0.45, wind: 0 }, stars: true,
  },
};

/* ---------------- generation ---------------- */

function fillRect(t: Terrain, x0: number, y0: number, w: number, h: number, mat: number) {
  const { width: W, height: H, mask } = t;
  for (let y = Math.max(0, Math.floor(y0)); y < Math.min(H, Math.floor(y0 + h)); y++)
    for (let x = Math.max(0, Math.floor(x0)); x < Math.min(W, Math.floor(x0 + w)); x++) mask[y * W + x] = mat;
}
function ellipse(t: Terrain, cx: number, cy: number, rx: number, ry: number, mat: number, onlySolid = false) {
  const { width: W, height: H, mask } = t;
  for (let y = Math.max(0, Math.floor(cy - ry)); y <= Math.min(H - 1, cy + ry); y++) {
    const dy = (y - cy) / ry, half = rx * Math.sqrt(Math.max(0, 1 - dy * dy));
    for (let x = Math.max(0, Math.ceil(cx - half)); x <= Math.min(W - 1, cx + half); x++) {
      const i = y * W + x;
      if (!onlySolid || mask[i] !== AIR) mask[i] = mat;
    }
  }
}
/** Watchtower / spire: a pillar with a deck on top. */
function tower(t: Terrain, cx: number, gy: number, h: number, deck: number, mat: number) {
  fillRect(t, cx - 8, gy - h, 16, h + 14, mat);
  fillRect(t, cx - deck / 2, gy - h - 12, deck, 12, mat);
}
/** Tapered rock spire with a flat top you can stand on. */
function spire(t: Terrain, cx: number, gy: number, h: number, base: number, topW: number, mat: number) {
  for (let y = Math.floor(gy - h); y <= gy + 10; y++) {
    const k = Math.max(0, Math.min(1, (y - (gy - h)) / h)), half = (topW + (base - topW) * k * k) / 2;
    fillRect(t, cx - half, y, half * 2, 1, mat);
  }
}
/** Natural arch: a ring of rock above the ground with air under it. */
function arch(t: Terrain, cx: number, gy: number, span: number, h: number, thick: number, mat: number) {
  const { width: W, mask } = t, rx = span / 2;
  for (let y = Math.max(0, Math.floor(gy - h)); y <= gy + 4; y++)
    for (let x = Math.max(0, Math.floor(cx - rx)); x <= Math.min(W - 1, cx + rx); x++) {
      const o = ((x - cx) / rx) ** 2 + ((y - gy) / h) ** 2, i = ((x - cx) / (rx - thick)) ** 2 + ((y - gy) / (h - thick)) ** 2;
      if (o > 1) continue;
      if (i > 1) mask[y * W + x] = mat;
      else if (y < gy - 2) mask[y * W + x] = AIR;
    }
}
/** Multi-storey ruin: concrete shell, floors you can stand on, blown-out windows and a collapsed corner. */
function building(t: Terrain, x0: number, w: number, floors: number, surface: Float32Array, rng: () => number) {
  let gy = Infinity, low = 0;
  for (let x = Math.max(0, Math.floor(x0)); x < Math.min(t.width, x0 + w); x++) { gy = Math.min(gy, surface[x]); low = Math.max(low, surface[x]); }
  gy = Math.floor(gy);
  fillRect(t, x0, gy, w, low - gy + 12, CONCRETE); // foundation levels the slope
  const FH = 72, top = gy - floors * FH;
  fillRect(t, x0, top, 14, gy - top, CONCRETE);
  fillRect(t, x0 + w - 14, top, 14, gy - top, CONCRETE);
  for (let f = 1; f <= floors; f++) {
    const y = gy - f * FH;
    fillRect(t, x0, y, w, 12, CONCRETE);
    // window holes in both walls on the floor below this slab
    fillRect(t, x0, y + 26, 14, 26, AIR);
    fillRect(t, x0 + w - 14, y + 26, 14, 26, AIR);
    if (f < floors && rng() < 0.45) fillRect(t, x0 + w * (0.3 + rng() * 0.3), y, 40 + rng() * 30, 10, AIR); // hole in the floor
  }
  // doorways at ground level
  fillRect(t, x0, gy - 44, 14, 44, AIR);
  fillRect(t, x0 + w - 14, gy - 44, 14, 44, AIR);
  // collapse: chew a random top corner
  const side = rng() < 0.5 ? x0 : x0 + w;
  ellipse(t, side, top + 10, 30 + rng() * 40, 50 + rng() * 50, AIR, true);
}

/** Fill the island body from the surface profile; deep ground becomes rock (bedrock strata). */
function body(t: Terrain, surface: Float32Array, rockDepth: number, noise: (x: number) => number) {
  const { width: W, height: H, mask } = t;
  for (let x = 0; x < W; x++) {
    const s = Math.floor(surface[x]), rd = rockDepth + noise(x / 60) * 40;
    for (let y = Math.max(0, s); y < H; y++) mask[y * W + x] = y - s > rd ? ROCK : SOIL;
  }
}

export function buildMap(t: Terrain, seed: number, id: MapId): void {
  const { width: W, waterLevel } = CONFIG.world, cfg = CONFIG.terrain;
  const rng = mulberry32((seed ^ (MAP_IDS.indexOf(id) + 1) * 0x2545f491) >>> 0);
  const noise = makeNoise1D(rng), noise2 = makeNoise1D(rng);
  const edgeY = waterLevel + 40;
  const surface = new Float32Array(W);
  const shape = (x: number, base: number) => lerp(edgeY, base, smoothstep(Math.min(x, W - 1 - x) / cfg.edgeMargin));
  const fbm = (x: number) => noise(x / 420) * 0.6 + noise(x / 160) * 0.3 + noise(x / 55) * 0.1;
  const surfAt = (x: number) => surface[Math.max(0, Math.min(W - 1, Math.round(x)))];
  const pick = (a: number, b: number) => a + rng() * (b - a);

  if (id === "valley") {
    const river = pick(0.35, 0.65) * W, rw = 75;
    for (let x = 0; x < W; x++) {
      let y = lerp(640, 400, fbm(x));
      const d = Math.abs(x - river);
      if (d < rw * 2.2) y = lerp(waterLevel + 30, y, smoothstep((d - rw * 0.6) / (rw * 1.6)));
      surface[x] = shape(x, y);
    }
    body(t, surface, 150, noise2);
    for (let i = 0; i < 5; i++) { const x = pick(300, W - 300); if (Math.abs(x - river) > 220) ellipse(t, x, surfAt(x) + 6, pick(45, 85), pick(26, 44), ROCK); }
    for (let i = 0; i < 2; i++) { const x = pick(0.15, 0.85) * W; ellipse(t, x, surfAt(x) + pick(90, 140), pick(70, 110), 22, AIR, true); } // caves
    const ax = river < W / 2 ? pick(0.62, 0.8) * W : pick(0.2, 0.38) * W;
    arch(t, ax, surfAt(ax) + 4, pick(200, 260), pick(150, 190), 26, ROCK);
    for (const fx of [0.14, 0.86]) { const x = (fx + pick(-0.04, 0.04)) * W; tower(t, x, surfAt(x), pick(150, 200), 110, CONCRETE); }
  } else if (id === "desert") {
    for (let x = 0; x < W; x++) {
      const n = fbm(x), q = Math.round(n * 4) / 4, m = lerp(n, q, 0.8);
      surface[x] = shape(x, lerp(660, 360, m));
    }
    body(t, surface, 200, noise2);
    // sandstone strata
    const { mask } = t;
    for (let x = 0; x < W; x++) {
      const s = Math.floor(surface[x]);
      for (let y = s + 18; y < t.height; y++) if (((y + Math.floor(noise2(x / 300) * 20)) % 48) < 9 && mask[y * W + x] === SOIL) mask[y * W + x] = ROCK;
    }
    for (let i = 0; i < 2; i++) { const x = (0.3 + i * 0.4 + pick(-0.06, 0.06)) * W; arch(t, x, surfAt(x) + 4, pick(220, 300), pick(160, 210), 30, ROCK); }
    const x = pick(0.45, 0.55) * W; tower(t, x, surfAt(x), 170, 120, CONCRETE);
  } else if (id === "arctic") {
    for (let x = 0; x < W; x++) {
      const n = noise(x / 300), ridge = 1 - Math.abs(2 * n - 1), jag = noise2(x / 38) * 0.12 + noise(x / 90) * 0.18;
      surface[x] = shape(x, lerp(680, 330, Math.min(1, ridge * 0.78 + jag)));
    }
    body(t, surface, 110, noise2);
    for (let i = 0; i < 4; i++) { // ice shelves jutting out of slopes
      const x = pick(320, W - 320), dir = surfAt(x - 30) < surfAt(x + 30) ? 1 : -1, y = surfAt(x) + 4, len = pick(110, 170);
      fillRect(t, dir > 0 ? x : x - len, y, len, 16, ROCK);
    }
    for (let i = 0; i < 3; i++) { const x = pick(0.15, 0.85) * W; ellipse(t, x, surfAt(x) + pick(70, 120), pick(60, 100), 24, AIR, true); }
    const x = pick(0.15, 0.25) * W; tower(t, x, surfAt(x), 160, 100, CONCRETE);
  } else if (id === "ruins") {
    for (let x = 0; x < W; x++) surface[x] = shape(x, lerp(620, 520, fbm(x)));
    body(t, surface, 120, noise2);
    const n = 5 + Math.floor(rng() * 2), slot = (W - 600) / n;
    for (let i = 0; i < n; i++) {
      const w = pick(150, 230), x0 = 300 + i * slot + pick(0, slot - w);
      building(t, x0, w, 2 + Math.floor(rng() * 3), surface, rng);
    }
    for (let i = 0; i < 7; i++) { const x = pick(250, W - 250); ellipse(t, x, surfAt(x) - 6, pick(30, 60), pick(14, 22), SOIL); } // rubble
  } else if (id === "jungle") {
    const swamps = [pick(0.25, 0.4), pick(0.6, 0.75)].map((f) => f * W);
    for (let x = 0; x < W; x++) {
      let y = lerp(650, 430, fbm(x));
      for (const sx of swamps) { const d = Math.abs(x - sx); if (d < 150) y = lerp(waterLevel + 24, y, smoothstep((d - 50) / 100)); }
      surface[x] = shape(x, y);
    }
    body(t, surface, 140, noise2);
    for (let i = 0; i < 6; i++) { const x = pick(300, W - 300); if (swamps.every((s) => Math.abs(x - s) > 200)) ellipse(t, x, surfAt(x) + 4, pick(40, 70), pick(20, 34), ROCK); }
    for (const sx of swamps) { tower(t, sx - 70, waterLevel + 24, waterLevel + 24 - surfAt(sx - 200) + 40, 120, CONCRETE); } // treehouse decks over the swamps
    for (let i = 0; i < 3; i++) { const x = pick(0.1, 0.9) * W; if (swamps.every((s) => Math.abs(x - s) > 220)) tower(t, x, surfAt(x), pick(130, 180), 90, CONCRETE); }
  } else if (id === "oilrig") {
    for (let x = 0; x < W; x++) surface[x] = waterLevel + 60;
    body(t, surface, 0, noise2);
    const rigs = [0.2, 0.5, 0.8].map((f) => (f + pick(-0.03, 0.03)) * W);
    for (const cx of rigs) {
      const w = pick(320, 420), x0 = cx - w / 2, levels = 2 + Math.floor(rng() * 2);
      for (const lx of [x0 + 20, x0 + w / 2 - 8, x0 + w - 36]) fillRect(t, lx, 420, 16, waterLevel + 60 - 420, CONCRETE); // legs
      for (let l = 0; l < levels; l++) {
        const y = 640 - l * 110, inset = l * 40;
        fillRect(t, x0 + inset, y, w - inset * 2, 14, CONCRETE);
      }
      fillRect(t, cx - 10, 640 - levels * 110 - 120, 20, 130, CONCRETE); // derrick
      fillRect(t, cx - 50, 640 - levels * 110 - 130, 100, 12, CONCRETE);
    }
    for (let i = 0; i < 2; i++) { const a = rigs[i], b = rigs[i + 1]; fillRect(t, a + 160, 600, b - a - 320, 10, CONCRETE); } // catwalk bridges
  } else if (id === "moon") {
    for (let x = 0; x < W; x++) surface[x] = shape(x, lerp(640, 470, fbm(x)));
    body(t, surface, 90, noise2);
    for (let i = 0; i < 9; i++) { const x = pick(250, W - 250), r = pick(50, 120); ellipse(t, x, surfAt(x) - r * 0.25, r, r * 0.45, AIR, true); } // impact craters
    for (let i = 0; i < 6; i++) { const x = pick(250, W - 250); ellipse(t, x, surfAt(x), pick(24, 46), pick(18, 30), ROCK); } // boulders
    for (let i = 0; i < 2; i++) { const x = (0.3 + i * 0.4 + pick(-0.05, 0.05)) * W; tower(t, x, surfAt(x), pick(140, 190), 110, CONCRETE); } // base modules
  } else {
    const cx = W * pick(0.45, 0.55);
    for (let x = 0; x < W; x++) {
      const d = (x - cx) / 520, cone = Math.exp(-d * d) * 300, caldera = Math.exp(-(((x - cx) / 90) ** 2)) * 110;
      surface[x] = shape(x, lerp(680, 520, fbm(x)) - cone + caldera);
    }
    body(t, surface, 60, noise2);
    for (let i = 0; i < 4; i++) { const x = (i < 2 ? pick(0.12, 0.32) : pick(0.68, 0.88)) * W; spire(t, x, surfAt(x), pick(140, 210), pick(90, 130), pick(40, 64), ROCK); }
    for (let i = 0; i < 2; i++) { const x = cx + (i ? 1 : -1) * pick(220, 360); ellipse(t, x, surfAt(x) + 90, 80, 22, AIR, true); } // lava tubes
  }
}
