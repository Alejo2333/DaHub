/** Deterministic seeded RNG so every client generates the identical map from one seed. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Smooth 1D value noise in [0,1]. */
export function makeNoise1D(rng: () => number): (x: number) => number {
  const N = 256;
  const v = Array.from({ length: N }, () => rng());
  return (x) => {
    const i = Math.floor(x);
    const f = x - i;
    const a = v[((i % N) + N) % N];
    const b = v[(((i + 1) % N) + N) % N];
    const t = (1 - Math.cos(f * Math.PI)) / 2;
    return a + (b - a) * t;
  };
}

export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const smoothstep = (t: number) => {
  const c = Math.min(1, Math.max(0, t));
  return c * c * (3 - 2 * c);
};
