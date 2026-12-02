import { CONFIG } from "../config";
import type { Character } from "./character";
import { mulberry32 } from "./rng";
import type { Terrain } from "./terrain";

/** Map props. Pure data simulated by Match: land mines, oil barrels, parachuted supply crates. */
export type PropKind = "mine" | "barrel" | "crate";
export type CrateKind = "health" | "ammo" | "ult" | "utility";
export interface Prop { id: number; kind: PropKind; x: number; y: number; vy: number; crate?: CrateKind; fuse: number; landed: boolean }

const P = CONFIG.props;

/** Seeded mines + barrels on open ground, clear of the soldiers. */
export function placeHazards(t: Terrain, seed: number, chars: readonly Character[], nextId: () => number): Prop[] {
  const rng = mulberry32((seed ^ 0x7f4a7c15) >>> 0), out: Prop[] = [];
  const count = (r: readonly number[]) => r[0] + Math.floor(rng() * (r[1] - r[0] + 1));
  const want: PropKind[] = [...Array(count(P.mines)).fill("mine"), ...Array(count(P.barrels)).fill("barrel")];
  for (const kind of want) {
    for (let tries = 0; tries < 40; tries++) {
      const x = 200 + rng() * (t.width - 400), y = t.surfaceY(x);
      if (y < 40 || y > t.waterLevel - 60) continue;
      if (!t.isSolid(x - 5, y + 1) || !t.isSolid(x + 5, y + 1)) continue;
      if (chars.some((c) => Math.abs(c.x - x) < P.spawnClear) || out.some((o) => Math.abs(o.x - x) < 60)) continue;
      out.push({ id: nextId(), kind, x, y, vy: 0, fuse: -1, landed: true });
      break;
    }
  }
  return out;
}

export function crateKind(r: number): CrateKind { return r < 0.4 ? "health" : r < 0.65 ? "ammo" : r < 0.85 ? "ult" : "utility"; }
