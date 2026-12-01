import { CONFIG } from "../config";
import { lerp, makeNoise1D, mulberry32, smoothstep } from "./rng";

/**
 * Pixel-accurate terrain: one byte per pixel (1 = solid). This single mask is the source of truth
 * for BOTH collision and rendering, so they can't drift apart (needed for Phase 6 destruction).
 *
 * Bounds rules: left/right/top outside the world = air (things fall off into the water);
 * below the bottom = solid.
 */
/** Ground shading depends on depth below the surface only up to this many px (see toRGBARegion). */
export const SHADE_DEPTH = 70;
const DIRTY_LOG_MAX = 64;
export interface Rect { x: number; y: number; w: number; h: number }

export class Terrain {
  readonly mask: Uint8Array;
  /** Bumped on every change so render caches know when to rebuild. */
  version = 0;
  /** Recent carve rects by the version they produced; lets render caches patch instead of rebuilding (see TerrainLayer). */
  readonly dirtyLog: { version: number; rect: Rect }[] = [];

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
    return this.mask[py * this.width + px] === 1;
  }

  /** First solid y scanning down from `fromY`, or -1 if the column is empty. */
  surfaceY(x: number, fromY = 0): number {
    const px = Math.floor(x);
    if (px < 0 || px >= this.width) return -1;
    for (let y = Math.max(0, fromY | 0); y < this.height; y++) {
      if (this.mask[y * this.width + px] === 1) return y;
    }
    return -1;
  }

  /**
   * Top of the main ground body at column x: starts inside solid ground at `fromY` and walks up to
   * the first air pixel. Ignores floating platforms above. Returns -1 if `fromY` is not solid.
   */
  groundSurfaceY(x: number, fromY: number = CONFIG.world.waterLevel): number {
    let y = Math.floor(fromY);
    if (!this.isSolid(x, y)) return -1;
    while (y > 0 && this.isSolid(x, y - 1)) y--;
    return y;
  }

  static generate(seed: number, world = CONFIG.world, cfg = CONFIG.terrain): Terrain {
    const { width: W, height: H, waterLevel } = world;
    const t = new Terrain(W, H);
    const rng = mulberry32(seed);
    const noise = makeNoise1D(rng);
    const edgeY = waterLevel + 40; // ground height at the very edge: below water

    const surface = new Float32Array(W);
    for (let x = 0; x < W; x++) {
      const n = noise(x / 420) * 0.6 + noise(x / 160) * 0.3 + noise(x / 55) * 0.1;
      const base = lerp(cfg.maxSurfaceY, cfg.minSurfaceY, n);
      const fall = smoothstep(Math.min(x, W - 1 - x) / cfg.edgeMargin);
      surface[x] = lerp(edgeY, base, fall);
      for (let y = Math.floor(surface[x]); y < H; y++) t.mask[y * W + x] = 1;
    }

    // Floating platforms, placed clear above the ground beneath them.
    const p = cfg.platforms;
    const count = p.min + Math.floor(rng() * (p.max - p.min + 1));
    for (let i = 0; i < count; i++) {
      const rx = lerp(p.minRx, p.maxRx, rng());
      const ry = lerp(p.minRy, p.maxRy, rng());
      const cx = lerp(W * 0.12, W * 0.88, (i + rng() * 0.8) / count);
      let top = Infinity;
      for (let x = Math.floor(cx - rx); x <= cx + rx; x++) top = Math.min(top, surface[x] ?? top);
      const cy = Math.max(140, top - lerp(160, 280, rng()));
      t.fillEllipse(cx, cy, rx, ry);
    }
    t.version++;
    return t;
  }

  fillEllipse(cx: number, cy: number, rx: number, ry: number): void {
    for (let y = Math.max(0, Math.floor(cy - ry)); y <= Math.min(this.height - 1, cy + ry); y++) {
      const dy = (y - cy) / ry;
      const half = rx * Math.sqrt(Math.max(0, 1 - dy * dy));
      for (let x = Math.max(0, Math.ceil(cx - half)); x <= Math.min(this.width - 1, cx + half); x++) {
        this.mask[y * this.width + x] = 1;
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
    const { width: W, height: H, mask } = this;
    x0 = Math.max(0, Math.floor(x0)); y0 = Math.max(0, Math.floor(y0));
    x1 = Math.min(W - 1, Math.ceil(x1)); y1 = Math.min(H - 1, Math.ceil(y1));
    const w = Math.max(0, x1 - x0 + 1), h = Math.max(0, y1 - y0 + 1);
    const data = new Uint8ClampedArray(w * h * 4);
    const start = Math.max(0, y0 - SHADE_DEPTH - 1);
    for (let x = x0; x <= x1; x++) {
      let depth = 0;
      for (let y = start; y <= y1; y++) {
        if (mask[y * W + x] !== 1) {
          depth = 0;
          continue;
        }
        if (y >= y0) {
          const grain = (((x * 73856093) ^ (y * 19349663)) & 15) - 8;
          let r: number, g: number, b: number;
          if (depth < 2) [r, g, b] = [52, 70, 42];
          else if (depth < 6) [r, g, b] = [74, 112, 55];
          else if (depth < 18) {
            const k = (depth - 6) / 12;
            [r, g, b] = [lerp(116, 130, k), lerp(91, 94, k), lerp(57, 57, k)];
          } else if (depth < SHADE_DEPTH) {
            const k = (depth - 18) / (SHADE_DEPTH - 18);
            [r, g, b] = [lerp(130, 94, k), lerp(94, 72, k), lerp(57, 54, k)];
          } else [r, g, b] = [72, 67, 61];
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

  /**
   * Destroy a disc of terrain (Phase 6). Deterministic and pure integer-mask work, so every client carving the same
   * (x, y, r) gets the identical map. Returns the pixel rect that must be re-rendered (the disc PLUS the shading band
   * below it, since the new surface re-shades up to SHADE_DEPTH px of ground beneath), or null if nothing was removed.
   * Bumps `version` and logs the rect so TerrainLayer can patch instead of rebuilding.
   */
  carveCircle(cx: number, cy: number, r: number): Rect | null {
    const { width: W, height: H, mask } = this;
    const r2 = r * r;
    let changed = false;
    for (let y = Math.max(0, Math.ceil(cy - r)); y <= Math.min(H - 1, Math.floor(cy + r)); y++) {
      const dy = y - cy, half = Math.sqrt(Math.max(0, r2 - dy * dy));
      for (let x = Math.max(0, Math.ceil(cx - half)); x <= Math.min(W - 1, Math.floor(cx + half)); x++) {
        const i = y * W + x;
        if (mask[i] === 1) { mask[i] = 0; changed = true; }
      }
    }
    if (!changed) return null;
    const x0 = Math.max(0, Math.floor(cx - r) - 1), x1 = Math.min(W - 1, Math.ceil(cx + r) + 1);
    const y0 = Math.max(0, Math.floor(cy - r) - 1), y1 = Math.min(H - 1, Math.ceil(cy + r) + SHADE_DEPTH + 1);
    const rect = { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
    this.version++;
    this.dirtyLog.push({ version: this.version, rect });
    if (this.dirtyLog.length > DIRTY_LOG_MAX) this.dirtyLog.shift();
    return rect;
  }
}
