import { CONFIG } from "../config";
import { mulberry32 } from "./rng";

const W = CONFIG.wind;

/** Deterministic value in [-1, 1] for (seed, k). */
const knot = (seed: number, k: number, salt: number) => {
  const rng = mulberry32((seed ^ Math.imul(k + 1, 0x9e3779b1) ^ salt) >>> 0);
  rng(); rng();
  return rng() * 2 - 1;
};

/**
 * Wind for a given turn, as a signed fraction of max strength in [-1, 1] (+ = blows right).
 * Realistic weather: a front drifts smoothly over `frontTurns` turns (cosine-interpolated knots), plus a small per-turn gust,
 * with an occasional calm. Pure function of (seed, turn): every client computes the identical wind.
 */
export function windForTurn(seed: number, turn: number): number {
  const f = turn / W.frontTurns, k = Math.floor(f), u = (1 - Math.cos((f - k) * Math.PI)) / 2;
  const front = knot(seed, k, 0x5bd1e995) * (1 - u) + knot(seed, k + 1, 0x5bd1e995) * u;
  const gust = knot(seed, turn, 0x27d4eb2f) * W.gust;
  const calm = (knot(seed, turn, 0x165667b1) + 1) / 2 < W.calmChance;
  const v = calm ? gust * 0.2 : Math.max(-1, Math.min(1, front * (1 - W.gust) + gust));
  return Math.round(v * W.steps) / W.steps + 0; // + 0 normalises -0
}

/** Storm gusts: extra wind fraction at `age` s into a shell's flight (pure function of seed, turn, age). */
export function gustAt(seed: number, turn: number, age: number): number {
  const ph = (knot(seed, turn, 0x2f6b9a1d) + 1) * Math.PI;
  return Math.sin(age * CONFIG.weather.gustFreq + ph) * CONFIG.weather.gustAmp * (0.6 + 0.4 * Math.sin(age * 0.9 + ph * 2));
}

/** Wind fraction -> horizontal acceleration in px/s^2 (what stepBall() takes). */
export const windAccel = (fraction: number) => fraction * W.maxAccel;
