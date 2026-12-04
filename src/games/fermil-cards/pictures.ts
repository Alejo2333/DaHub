/**
 * Card pictures: the cropped ID photos in ./card-pictures/cut. Every deal the host picks a random seed (LcState.pic),
 * and each client shuffles the pictures onto the 108 card ids with that seed, so everyone sees the same random picture
 * on the same card and it changes every round. With no pictures in the folder, cards fall back to the plain design.
 */
const files = import.meta.glob("./card-pictures/cut/*.{jpg,jpeg,png,webp}", { eager: true, query: "?url", import: "default" }) as Record<string, string>;
export const PICTURES: string[] = Object.keys(files).sort().map((k) => files[k]);

const DECK_SIZE = 108;

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

let cachedSeed = NaN;
let cached: number[] = [];

/** Picture index for every card id under this seed: each picture is used about equally often, in a random order. */
function layout(seed: number): number[] {
  if (seed === cachedSeed) return cached;
  const rand = mulberry32(seed);
  const n = PICTURES.length;
  const out = Array.from({ length: DECK_SIZE }, (_, i) => i % n);
  for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [out[i], out[j]] = [out[j], out[i]]; }
  cachedSeed = seed; cached = out;
  return out;
}

/** The picture for a card, or null when there are no pictures. */
export function pictureFor(cardId: number, seed: number): string | null {
  if (!PICTURES.length) return null;
  const l = layout(seed);
  return PICTURES[l[((cardId % DECK_SIZE) + DECK_SIZE) % DECK_SIZE]];
}
