// Dev helper: renders terrain + water to PNG without a browser. Run: npx tsx artillery/tests/render-preview.ts <seed> <out.png>
import sharp from "sharp";
import { CONFIG } from "../config";
import { Terrain } from "../core/terrain";
const [seed = "42", out = "preview.png"] = process.argv.slice(2);
const t = Terrain.generate(Number(seed)), { width: W, height: H, waterLevel } = CONFIG.world;
const px = Buffer.alloc(W * H * 4), rgba = t.toRGBA();
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  const i = (y * W + x) * 4, k = y / H;
  let c = [79 + 130 * k, 182 + 60 * k, 245 + 10 * k];
  if (rgba[i + 3]) c = [rgba[i], rgba[i + 1], rgba[i + 2]];
  if (y >= waterLevel) c = c.map((v, j) => v * 0.28 + [30, 120, 210][j] * 0.72);
  if (x % 200 === 0 || y % 200 === 0) c = c.map((v) => v * 0.8); // 5m grid
  px.set([...c, 255], i);
}
(async () => { await sharp(px, { raw: { width: W, height: H, channels: 4 } }).resize(1200).png().toFile(out); })();
