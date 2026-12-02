import { CONFIG } from "../config";
import { isMapId, MAPS, type MapId } from "./maps";
import { Terrain } from "./terrain";

/**
 * Custom maps (map creator / PNG import). The material mask is the gameplay truth: run-length encoded and lossless, so every
 * client rebuilds the identical terrain. `colors` (a WebP/PNG data URL of the artwork) is cosmetic only.
 */
export interface CustomMap { name: string; theme: MapId; water: number; mask: string; colors?: string; hash: string }

export const MAX_MASK_CHARS = 900_000, MAX_COLOR_CHARS = 3_000_000;
const W = CONFIG.world.width, H = CONFIG.world.height;

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
function b64encode(bytes: number[]): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i], b = bytes[i + 1] ?? 0, c = bytes[i + 2] ?? 0, n = (a << 16) | (b << 8) | c;
    s += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + (i + 1 < bytes.length ? B64[(n >> 6) & 63] : "=") + (i + 2 < bytes.length ? B64[n & 63] : "=");
  }
  return s;
}
function b64decode(s: string): Uint8Array | null {
  if (s.length % 4) return null;
  const out = new Uint8Array((s.length / 4) * 3 - (s.endsWith("==") ? 2 : s.endsWith("=") ? 1 : 0));
  let o = 0;
  for (let i = 0; i < s.length; i += 4) {
    const v = [0, 1, 2, 3].map((k) => (s[i + k] === "=" ? 0 : B64.indexOf(s[i + k])));
    if (v.some((x) => x < 0)) return null;
    const n = (v[0] << 18) | (v[1] << 12) | (v[2] << 6) | v[3];
    if (o < out.length) out[o++] = (n >> 16) & 255;
    if (o < out.length) out[o++] = (n >> 8) & 255;
    if (o < out.length) out[o++] = n & 255;
  }
  return out;
}

/** RLE: [material byte, run length varint]... then base64. */
export function encodeMask(mask: Uint8Array): string {
  const bytes: number[] = [];
  for (let i = 0; i < mask.length;) {
    const v = mask[i];
    let j = i;
    while (j < mask.length && mask[j] === v) j++;
    let run = j - i;
    bytes.push(v);
    while (run >= 128) { bytes.push((run & 127) | 128); run >>>= 7; }
    bytes.push(run);
    i = j;
  }
  return b64encode(bytes);
}
export function decodeMask(s: string, len = W * H): Uint8Array | null {
  const b = b64decode(s);
  if (!b) return null;
  const out = new Uint8Array(len);
  let o = 0;
  for (let i = 0; i < b.length;) {
    const v = b[i++];
    if (v > 3) return null;
    let run = 0, shift = 0;
    for (;;) { if (i >= b.length) return null; const x = b[i++]; run |= (x & 127) << shift; if (x < 128) break; shift += 7; if (shift > 28) return null; }
    if (o + run > len) return null;
    out.fill(v, o, o + run);
    o += run;
  }
  return o === len ? out : null;
}
export function hashMask(mask: Uint8Array): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < mask.length; i++) { h ^= mask[i]; h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(16).padStart(8, "0");
}

export const isCustomMap = (x: unknown): x is CustomMap => {
  if (typeof x !== "object" || x === null) return false;
  const m = x as Record<string, unknown>;
  return typeof m.name === "string" && m.name.length <= 40 && isMapId(m.theme) && Number.isFinite(m.water) &&
    typeof m.mask === "string" && m.mask.length <= MAX_MASK_CHARS && typeof m.hash === "string" && m.hash.length <= 16 &&
    (m.colors === undefined || (typeof m.colors === "string" && m.colors.length <= MAX_COLOR_CHARS && m.colors.startsWith("data:image/")));
};

/** Build the terrain of a custom map (null if the mask is corrupt). Colours are applied separately on clients. */
export function terrainFromCustom(m: CustomMap): Terrain | null {
  const mask = decodeMask(m.mask);
  if (!mask) return null;
  const t = new Terrain(W, H);
  t.mask.set(mask);
  t.map = m.theme;
  t.palette = MAPS[m.theme].palette;
  t.gravityScale = MAPS[m.theme].physics?.gravity ?? 1;
  t.waterLevel = Math.max(250, Math.min(H - 10, Math.round(m.water)));
  t.version++;
  return t;
}
