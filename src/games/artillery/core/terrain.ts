import { CONFIG } from "../config";
import { AIR, buildMap, CONCRETE, HARDNESS, MAPS, ROCK, type MapId, type TerrainPalette } from "./maps";
import { lerp } from "./rng";

/**
 * Pixel-accurate terrain: one byte per pixel holding the MATERIAL (0 air, 1 soil, 2 rock, 3 concrete; see core/maps.ts).
 * This single mask is the source of truth for BOTH collision and rendering, so they can't drift apart.
 *
 * Bounds rules: left/right/top outside the world = air (things fall off into the water); below the bottom = solid.
 * `waterLevel` lives here (not only in CONFIG) because the Rising Tide mode raises it during a match.
 */
/** Ground shading depends on depth below the surface only up to this many px (see toRGBARegion). */
export const SHADE_DEPTH = 70;
const DIRTY_LOG_MAX = 64;
export interface Rect { x: number; y: number; w: number; h: number }

export class Terrain {
  readonly mask: Uint8Array;
  /** Bumped on every change so render caches know when to rebuild. */
  version = 0;
  /** Recent change rects by the version they produced; lets render caches patch instead of rebuilding (see TerrainLayer). */
  readonly dirtyLog: { version: number; rect: Rect }[] = [];
  /** Y of the liquid surface (hazard). */
  waterLevel: number = CONFIG.world.waterLevel;
  map: MapId = "valley";
  /** Per-map physics (Moon: low gravity) and weather (rain: thicker air). */
  gravityScale = 1;
  dragScale = 1;
  /** Optional per-pixel colours (custom PNG maps; client-side, cosmetic). */
  colors: Uint8ClampedArray | null = null;
  palette: TerrainPalette = MAPS.valley.palette;

  constructor(
    readonly width: number,
    readonly height: number,
  ) {
    this.mask = new Uint8Array(width * height);
  }

  isSolid(x: number, y: number): boolean {
    const px = Math.floor(x);
    const py = Math.floor(y);
    if (py >= this.height) return true;
    if (px < 0 || px >= this.width || py < 0) return false;
    return this.mask[py * this.width + px] !== AIR;
  }

  materialAt(x: number, y: number): number {
    const px = Math.floor(x), py = Math.floor(y);
    if (px < 0 || px >= this.width || py < 0 || py >= this.height) return AIR;
    return this.mask[py * this.width + px];
  }

  /** First solid y scanning down from `fromY`, or -1 if the column is empty. */
  surfaceY(x: number, fromY = 0): number {
    const px = Math.floor(x);
    if (px < 0 || px >= this.width) return -1;
    for (let y = Math.max(0, fromY | 0); y < this.height; y++) {
      if (this.mask[y * this.width + px] !== AIR) return y;
    }
    return -1;
  }

  /**
   * Top of the main ground body at column x: starts inside solid ground at `fromY` and walks up to
   * the first air pixel. Ignores floating platforms above. Returns -1 if `fromY` is not solid.
   */
  groundSurfaceY(x: number, fromY: number = this.waterLevel): number {
    let y = Math.floor(fromY);
    if (!this.isSolid(x, y)) return -1;
    while (y > 0 && this.isSolid(x, y - 1)) y--;
    return y;
  }

  static generate(seed: number, map: MapId = "valley"): Terrain {
    const { width: W, height: H } = CONFIG.world;
    const t = new Terrain(W, H);
    t.map = map;
    t.palette = MAPS[map].palette;
    t.gravityScale = MAPS[map].physics?.gravity ?? 1;
    buildMap(t, seed, map);
    t.version++;
    return t;
  }

  fillEllipse(cx: number, cy: number, rx: number, ry: number, mat = 1): void {
    for (let y = Math.max(0, Math.floor(cy - ry)); y <= Math.min(this.height - 1, cy + ry); y++) {
      const dy = (y - cy) / ry;
      const half = rx * Math.sqrt(Math.max(0, 1 - dy * dy));
      for (let x = Math.max(0, Math.ceil(cx - half)); x <= Math.min(this.width - 1, cx + half); x++) {
        this.mask[y * this.width + x] = mat;
      }
    }
  }

  /** Shaded RGBA image of the whole terrain (alpha 0 = air). Same pixels as toRGBARegion over the full map. */
  toRGBA(): Uint8ClampedArray {
    return this.toRGBARegion(0, 0, this.width - 1, this.height - 1).data;
  }

  /**
   * Shaded RGBA for the inclusive pixel rectangle (clamped to the map). Shading depends on the distance below the surface
   * only up to SHADE_DEPTH px, so scanning starts that far above the region: the result equals the same rectangle of toRGBA().
   */
  toRGBARegion(x0: number, y0: number, x1: number, y1: number): Rect & { data: Uint8ClampedArray } {
    const { width: W, height: H, mask } = this, P = this.palette;
    x0 = Math.max(0, Math.floor(x0)); y0 = Math.max(0, Math.floor(y0));
    x1 = Math.min(W - 1, Math.ceil(x1)); y1 = Math.min(H - 1, Math.ceil(y1));
    const w = Math.max(0, x1 - x0 + 1), h = Math.max(0, y1 - y0 + 1);
    const data = new Uint8ClampedArray(w * h * 4);
    const start = Math.max(0, y0 - SHADE_DEPTH - 1);
    for (let x = x0; x <= x1; x++) {
      let depth = 0;
      for (let y = start; y <= y1; y++) {
        const m = mask[y * W + x];
        if (m === AIR) {
          depth = 0;
          continue;
        }
        if (y >= y0) {
          const hsh = (x * 73856093) ^ (y * 19349663);
          let grain = (hsh & 15) - 8;
          let r: number, g: number, b: number;
          const ci = (y * W + x) * 4, col = this.colors;
          if (col && col[ci + 3] > 0) { // custom artwork colours; exposed crater rims darken
            const k = depth < 2 ? 0.72 : 1;
            [r, g, b] = [col[ci] * k, col[ci + 1] * k, col[ci + 2] * k];
            grain = 0;
          } else if (m === CONCRETE) {
            const seam = x % 26 === 0 || y % 19 === 0;
            const k = depth < 2 ? 0.7 : seam ? 0.78 : 1;
            [r, g, b] = [P.concrete[0] * k, P.concrete[1] * k, P.concrete[2] * k];
            if (((hsh >>> 8) & 63) === 0) [r, g, b] = [r * 0.7, g * 0.7, b * 0.7]; // pock marks
            grain >>= 1;
          } else if (m === ROCK) {
            const band = ((y + ((x * 3) >> 4)) >> 3) & 1; // slanted strata
            const c = band ? P.rock : P.rock2, k = depth < 2 ? 0.75 : 1;
            [r, g, b] = [c[0] * k, c[1] * k, c[2] * k];
            grain = Math.round(grain * 1.4);
          } else if (depth < 2) [r, g, b] = P.edge;
          else if (depth < 6) [r, g, b] = P.top;
          else if (depth < 18) {
            const k = (depth - 6) / 12;
            [r, g, b] = [lerp(P.soil1[0], P.soil2[0], k), lerp(P.soil1[1], P.soil2[1], k), lerp(P.soil1[2], P.soil2[2], k)];
          } else if (depth < SHADE_DEPTH) {
            const k = (depth - 18) / (SHADE_DEPTH - 18);
            [r, g, b] = [lerp(P.soil2[0], P.deep[0], k), lerp(P.soil2[1], P.deep[1], k), lerp(P.soil2[2], P.deep[2], k)];
            if (((hsh >>> 6) & 255) === 0) [r, g, b] = [P.rock[0], P.rock[1], P.rock[2]]; // pebbles
          } else [r, g, b] = P.deep;
          const i = ((y - y0) * w + (x - x0)) * 4;
          data[i] = r + grain;
          data[i + 1] = g + grain;
          data[i + 2] = b + grain;
          data[i + 3] = 255;
        }
        depth++;
      }
    }
    return { x: x0, y: y0, w, h, data };
  }

  private touched(x0: number, y0: number, x1: number, y1: number): Rect {
    const { width: W, height: H } = this;
    x0 = Math.max(0, Math.floor(x0) - 1); x1 = Math.min(W - 1, Math.ceil(x1) + 1);
    y0 = Math.max(0, Math.floor(y0) - 1); y1 = Math.min(H - 1, Math.ceil(y1) + SHADE_DEPTH + 1);
    const rect = { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
    this.version++;
    this.dirtyLog.push({ version: this.version, rect });
    if (this.dirtyLog.length > DIRTY_LOG_MAX) this.dirtyLog.shift();
    return rect;
  }

  /**
   * Destroy a disc of terrain. Harder materials only give way nearer the centre (HARDNESS): rock and concrete resist blasts.
   * Deterministic integer-mask work, so every client carving the same (x, y, r) gets the identical map. Returns the pixel rect
   * that must be re-rendered (the disc PLUS the shading band below it), or null if nothing was removed.
   */
  carveCircle(cx: number, cy: number, r: number): Rect | null {
    const { width: W, height: H, mask } = this;
    const r2 = r * r;
    let changed = false;
    for (let y = Math.max(0, Math.ceil(cy - r)); y <= Math.min(H - 1, Math.floor(cy + r)); y++) {
      const dy = y - cy, half = Math.sqrt(Math.max(0, r2 - dy * dy));
      for (let x = Math.max(0, Math.ceil(cx - half)); x <= Math.min(W - 1, Math.floor(cx + half)); x++) {
        const i = y * W + x, m = mask[i];
        if (m === AIR) continue;
        const dx = x - cx, k = HARDNESS[m] ?? 1;
        if (k >= 1 || dx * dx + dy * dy <= r2 * k * k) { mask[i] = AIR; changed = true; }
      }
    }
    return changed ? this.touched(cx - r, cy - r, cx + r, cy + r) : null;
  }

  /** Build a solid block (deployable cover). Only fills air, never overwrites. Returns the dirty rect or null. */
  fillRect(x0: number, y0: number, w: number, h: number, mat: number = CONCRETE): Rect | null {
    const { width: W, height: H, mask } = this;
    let changed = false;
    for (let y = Math.max(0, Math.floor(y0)); y < Math.min(H, Math.floor(y0 + h)); y++)
      for (let x = Math.max(0, Math.floor(x0)); x < Math.min(W, Math.floor(x0 + w)); x++) {
        const i = y * W + x;
        if (mask[i] === AIR) { mask[i] = mat; changed = true; }
      }
    return changed ? this.touched(x0 - SHADE_DEPTH, y0 - SHADE_DEPTH, x0 + w, y0 + h) : null;
  }

  /** Apply a synced terrain op (see Match.ops): [0, x, y, r] carve, [1, x, y, w, h, mat] fill. */
  applyOp(op: readonly number[]): void {
    if (op[0] === 0) this.carveCircle(op[1], op[2], op[3]);
    else if (op[0] === 1) this.fillRect(op[1], op[2], op[3], op[4], op[5]);
  }
}
