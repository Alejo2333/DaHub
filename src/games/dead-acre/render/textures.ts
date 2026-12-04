import * as THREE from "three";
import { G, H, ROADS, ROAD_W, W, idx, type World } from "../core/world";
import { makeRng } from "../core/rng";

/** Pixels per metre of ground texture. */
export const PX = 16;

const canvas = (w: number, h: number) => { const c = document.createElement("canvas"); c.width = w; c.height = h; return c; };

/** Smooth value noise in 0..1, built from a coarse random grid. */
function valueNoise(seed: number, cell: number, w: number, h: number) {
  const r = makeRng(seed);
  const gw = Math.ceil(w / cell) + 2, gh = Math.ceil(h / cell) + 2;
  const g = new Float32Array(gw * gh).map(() => r());
  return (x: number, y: number) => {
    const fx = x / cell, fy = y / cell, ix = Math.floor(fx), iy = Math.floor(fy);
    const tx = fx - ix, ty = fy - iy, sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
    const a = g[iy * gw + ix], b = g[iy * gw + ix + 1], c = g[(iy + 1) * gw + ix], d = g[(iy + 1) * gw + ix + 1];
    return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
  };
}

const BASE: Record<number, [number, number, number]> = {
  [G.GRASS]: [86, 104, 58],
  [G.ROAD]: [58, 59, 61],
  [G.SIDEWALK]: [150, 147, 140],
  [G.WOOD]: [124, 88, 58],
  [G.TILE]: [196, 192, 182],
  [G.CARPET]: [112, 96, 88],
  [G.DIRT]: [96, 84, 60],
  [G.CONCRETE]: [128, 126, 120],
};
/** Per-pixel grain strength per surface. */
const GRAIN: Record<number, number> = { [G.GRASS]: 34, [G.ROAD]: 18, [G.SIDEWALK]: 12, [G.WOOD]: 8, [G.TILE]: 5, [G.CARPET]: 10, [G.DIRT]: 26, [G.CONCRETE]: 14 };

/** The whole town's ground painted into one texture: grass, asphalt with markings, sidewalks, floors. */
export function groundTexture(w: World): THREE.CanvasTexture {
  const cw = W * PX, ch = H * PX;
  const cv = canvas(cw, ch), g = cv.getContext("2d")!;
  const r = makeRng(w.seed + 11);
  const carpetTint = new Map<number, [number, number, number]>();
  for (let z = 0; z < H; z++) for (let x = 0; x < W; x++) {
    const t = w.ground[idx(x, z)];
    let [cr, cg, cb] = BASE[t];
    if (t === G.CARPET) {
      const b = w.indoor[idx(x, z)];
      if (!carpetTint.has(b)) carpetTint.set(b, [[112, 96, 88], [84, 92, 104], [120, 84, 80], [96, 104, 86]][Math.floor(r() * 4)] as [number, number, number]);
      [cr, cg, cb] = carpetTint.get(b)!;
    }
    const v = (r() - 0.5) * (t === G.GRASS || t === G.DIRT ? 10 : 4);
    g.fillStyle = `rgb(${cr + v},${cg + v},${cb + v})`;
    g.fillRect(x * PX, z * PX, PX, PX);
    const X = x * PX, Z = z * PX;
    if (t === G.WOOD) { // Planks running along x with staggered seams.
      g.fillStyle = "rgba(40,24,12,0.35)";
      for (let k = 0; k < PX; k += 4) g.fillRect(X, Z + k, PX, 1);
      for (let k = 0; k < 4; k++) g.fillRect(X + ((x * 7 + k * 5 + z * 3) % PX), Z + k * 4, 1, 4);
    } else if (t === G.TILE) {
      g.fillStyle = "rgba(90,90,85,0.45)";
      for (let k = 0; k < PX; k += 8) { g.fillRect(X + k, Z, 1, PX); g.fillRect(X, Z + k, PX, 1); }
    } else if (t === G.SIDEWALK) {
      g.fillStyle = "rgba(70,68,64,0.5)";
      if (x % 2 === 0) g.fillRect(X, Z, 1, PX);
      if (z % 2 === 0) g.fillRect(X, Z, PX, 1);
    } else if (t === G.CONCRETE && (x + z) % 3 === 0) {
      g.fillStyle = "rgba(70,68,64,0.35)";
      g.fillRect(X, Z, PX, 1);
    }
  }
  // Road markings: dashed yellow centre lines and faded white edge lines, skipped at junctions.
  const inRoadBand = (v: number) => ROADS.some((s) => v >= s - 2 && v < s + ROAD_W + 2);
  for (const s of ROADS) {
    for (let a = 0; a < W; a++) {
      if (inRoadBand(a)) continue;
      const c = (s + ROAD_W / 2) * PX;
      if (a % 3 !== 0) {
        g.fillStyle = "rgba(196,160,58,0.75)";
        g.fillRect(c - 1, a * PX, 2, PX); // vertical road
        g.fillRect(a * PX, c - 1, PX, 2); // horizontal road
      }
      g.fillStyle = "rgba(200,200,190,0.45)";
      g.fillRect(s * PX + 3, a * PX, 1.5, PX); g.fillRect((s + ROAD_W) * PX - 4, a * PX, 1.5, PX);
      g.fillRect(a * PX, s * PX + 3, PX, 1.5); g.fillRect(a * PX, (s + ROAD_W) * PX - 4, PX, 1.5);
    }
  }
  // Cracks and oil stains on asphalt.
  for (let k = 0; k < 900; k++) {
    const x = r() * W, z = r() * H, t = w.ground[idx(Math.floor(x), Math.floor(z))];
    if (t !== G.ROAD && t !== G.CONCRETE) continue;
    if (r() < 0.5) {
      g.strokeStyle = "rgba(20,20,20,0.45)"; g.lineWidth = 0.8; g.beginPath();
      let px = x * PX, pz = z * PX; g.moveTo(px, pz);
      for (let s = 0; s < 6; s++) { px += (r() - 0.5) * 14; pz += (r() - 0.5) * 14; g.lineTo(px, pz); }
      g.stroke();
    } else {
      const gr = g.createRadialGradient(x * PX, z * PX, 0, x * PX, z * PX, 10 + r() * 14);
      gr.addColorStop(0, "rgba(15,15,18,0.35)"); gr.addColorStop(1, "rgba(15,15,18,0)");
      g.fillStyle = gr; g.fillRect(x * PX - 30, z * PX - 30, 60, 60);
    }
  }

  // Grain and large soft patches (dry grass, mud) in one pass over the pixels.
  const img = g.getImageData(0, 0, cw, ch), d = img.data;
  const n1 = valueNoise(w.seed + 1, 48, cw, ch), n2 = valueNoise(w.seed + 2, 11, cw, ch);
  let s = (w.seed * 2654435761) >>> 0;
  for (let py = 0; py < ch; py++) {
    const tz = (py / PX) | 0;
    for (let px = 0; px < cw; px++) {
      const t = w.ground[tz * W + ((px / PX) | 0)];
      s = (s * 1664525 + 1013904223) >>> 0;
      const grain = ((s >>> 24) / 255 - 0.5) * GRAIN[t];
      const o = (py * cw + px) * 4;
      let dr = grain, dg = grain, db = grain;
      if (t === G.GRASS || t === G.DIRT) {
        const big = n1(px, py), small = n2(px, py);
        const dry = Math.max(0, big - 0.55) * 90; // straw-coloured patches
        const dark = (small - 0.5) * 26;
        dr += dry * 0.9 + dark; dg += dry * 0.5 + dark * 1.2; db += dark * 0.6 - dry * 0.2;
      } else if (t === G.ROAD || t === G.CONCRETE || t === G.SIDEWALK) {
        const big = (n1(px, py) - 0.5) * 16;
        dr += big; dg += big; db += big;
      }
      d[o] = clamp8(d[o] + dr); d[o + 1] = clamp8(d[o + 1] + dg); d[o + 2] = clamp8(d[o + 2] + db);
    }
  }
  g.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  return tex;
}
const clamp8 = (v: number) => (v < 0 ? 0 : v > 255 ? 255 : v);

/** Light grey grain used on walls and furniture, tinted by the material colour. */
export function plasterTexture(seed = 3, size = 128, grain = 22): THREE.CanvasTexture {
  const cv = canvas(size, size), g = cv.getContext("2d")!;
  const img = g.createImageData(size, size), r = makeRng(seed), n = valueNoise(seed, 24, size, size);
  for (let i = 0; i < size * size; i++) {
    const x = i % size, y = (i / size) | 0;
    const v = 228 + (r() - 0.5) * grain + (n(x, y) - 0.5) * 18 - (y > size * 0.9 ? 25 : 0);
    img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = clamp8(v);
    img.data[i * 4 + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

/** Overlapping rows of asphalt shingles. */
export function shingleTexture(): THREE.CanvasTexture {
  const size = 256, cv = canvas(size, size), g = cv.getContext("2d")!, r = makeRng(77);
  g.fillStyle = "#d8d8d8"; g.fillRect(0, 0, size, size);
  const rows = 12, rh = size / rows;
  for (let y = 0; y < rows; y++) {
    const off = (y % 2) * 12;
    for (let x = -24; x < size; x += 24) {
      const v = 170 + r() * 70;
      g.fillStyle = `rgb(${v},${v},${v})`;
      g.fillRect(x + off + 1, y * rh + 1, 22, rh - 1);
    }
    g.fillStyle = "rgba(0,0,0,0.45)"; g.fillRect(0, y * rh + rh - 2, size, 2);
  }
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 4;
  return t;
}

/** An irregular blood splat with drips, used as an alpha decal. */
export function bloodTexture(): THREE.CanvasTexture {
  const size = 128, cv = canvas(size, size), g = cv.getContext("2d")!, r = makeRng(5);
  const blob = (x: number, y: number, rad: number, a: number) => {
    const gr = g.createRadialGradient(x, y, 0, x, y, rad);
    gr.addColorStop(0, `rgba(92,6,8,${a})`); gr.addColorStop(0.7, `rgba(110,10,10,${a * 0.9})`); gr.addColorStop(1, "rgba(110,10,10,0)");
    g.fillStyle = gr; g.beginPath(); g.arc(x, y, rad, 0, 6.29); g.fill();
  };
  blob(64, 64, 30, 0.95);
  for (let k = 0; k < 18; k++) { const a = r() * 6.28, d = 16 + r() * 40; blob(64 + Math.cos(a) * d, 64 + Math.sin(a) * d, 3 + r() * 9, 0.85); }
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** Soft round shadow blob under characters. */
export function blobTexture(): THREE.CanvasTexture {
  const size = 64, cv = canvas(size, size), g = cv.getContext("2d")!;
  const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  gr.addColorStop(0, "rgba(0,0,0,0.55)"); gr.addColorStop(1, "rgba(0,0,0,0)");
  g.fillStyle = gr; g.fillRect(0, 0, size, size);
  return new THREE.CanvasTexture(cv);
}
