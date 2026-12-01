import { CONFIG } from "../config";
import { mulberry32 } from "./rng";

const W = CONFIG.wind;

/**
 * Wind for a given turn, as a signed fraction of max strength in [-1, 1] (+ = blows right).
 * Pure function of (seed, turn): every client computes the identical wind, nothing to sync but the turn index.
 * Phase 7's host turn manager publishes the turn number; the host never needs to send wind separately.
 */
export function windForTurn(seed: number, turn: number): number {
  const rng = mulberry32((seed ^ Math.imul(turn + 1, 0x9e3779b1)) >>> 0);
  rng(); rng(); // decorrelate the first draws from nearby turn numbers
  const calm = rng() < W.calmChance;
  const v = calm ? (rng() * 2 - 1) * 0.05 : rng() * 2 - 1;
  return Math.round(v * W.steps) / W.steps + 0; // + 0 normalises -0
}

/** Wind fraction -> horizontal acceleration in px/s^2 (what stepBall() takes). */
export const windAccel = (fraction: number) => fraction * W.maxAccel;
