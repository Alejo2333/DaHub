import { CONFIG } from "../config";
import { Camera } from "./camera";
import { muzzlePosition, worldAngleDeg } from "./aim";
import type { Trajectory } from "./ballistics";
import type { Character } from "./character";
import { makeNoise1D, mulberry32 } from "./rng";
import type { Terrain } from "./terrain";
import type { ImpactKind, Projectile } from "./projectile";
import type { MatchPhase } from "./match";
import type { Fx } from "./fx";
import { WEAPON_ORDER, WEAPONS } from "./weapons";

/** Caches the terrain as an offscreen canvas; rebuilds only when terrain.version changes. */
export class TerrainLayer {
  readonly canvas: HTMLCanvasElement;
  private built = -1;
  constructor(private terrain: Terrain) {
    this.canvas = document.createElement("canvas");
    this.canvas.width = terrain.width;
    this.canvas.height = terrain.height;
  }
  refresh() {
    const t = this.terrain;
    if (this.built === t.version) return;
    const ctx = this.canvas.getContext("2d")!;
    // Patch just the carved rects when the log covers every version since our last build; otherwise rebuild everything.
    const missed = t.dirtyLog.filter((d) => d.version > this.built);
    const covered = this.built >= 0 && missed.length === t.version - this.built;
    if (covered) {
      for (const d of missed) {
        const r = t.toRGBARegion(d.rect.x, d.rect.y, d.rect.x + d.rect.w - 1, d.rect.y + d.rect.h - 1);
        ctx.putImageData(new ImageData(new Uint8ClampedArray(r.data), r.w, r.h), r.x, r.y); // putImageData replaces pixels (incl. alpha) => holes appear
      }
    } else {
      const rgba = t.toRGBA();
      ctx.putImageData(new ImageData(new Uint8ClampedArray(rgba), t.width, t.height), 0, 0);
    }
    this.built = t.version;
  }
}

/** Seeded background (sky, parallax mountains, clouds). Purely cosmetic. */
export class Background {
  private mtn = [makeNoise1D(mulberry32(1)), makeNoise1D(mulberry32(2))];
  private clouds: { x: number; y: number; s: number; v: number }[];
  constructor(seed: number) {
    const rng = mulberry32(seed ^ 0x9e3779b9);
    this.clouds = Array.from({ length: 9 }, () => ({ x: rng() * CONFIG.world.width, y: 40 + rng() * 220, s: 0.6 + rng() * 0.9, v: 6 + rng() * 10 }));
  }

  draw(ctx: CanvasRenderingContext2D, cam: Camera, time: number) {
    const W = cam.viewW, H = cam.viewH;
    const g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, "#4fb6f5");
    g.addColorStop(1, "#d9f2ff");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);

    ctx.fillStyle = "rgba(255,255,255,0.68)";
    for (const c of this.clouds) {
      const x = ((c.x + time * c.v - cam.x * 0.1) % (W + 400)) - 200;
      const y = c.y * cam.zoom;
      const r = 26 * c.s * cam.zoom;
      ctx.fillStyle = "rgba(104,145,174,0.12)";
      ctx.beginPath();
      ctx.ellipse(x, y + r * 0.28, r * 1.8, r * 0.42, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "rgba(255,255,255,0.78)";
      for (const [dx, dy, k] of [[0, 0, 1], [1.1, 0.2, 0.8], [-1.1, 0.25, 0.75], [0.4, -0.5, 0.8]]) {
        ctx.beginPath();
        ctx.arc(x + dx * r, y + dy * r, r * k, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    const layers = [{ f: 0.15, color: "#9cc7e6", amp: 220, sc: 380 }, { f: 0.3, color: "#6fa5c9", amp: 160, sc: 240 }];
    layers.forEach((l, i) => {
      const base = H / 2 + (600 - cam.y) * cam.zoom * 0.85;
      ctx.fillStyle = l.color;
      ctx.beginPath();
      ctx.moveTo(0, H);
      for (let sx = 0; sx <= W; sx += 8) {
        const u = (sx + cam.x * cam.zoom * l.f) / (l.sc * cam.zoom);
        ctx.lineTo(sx, base - this.mtn[i](u) * l.amp * cam.zoom);
      }
      ctx.lineTo(W, H);
      ctx.fill();
    });
  }
}

export interface RenderState {
  terrain: Terrain;
  layer: TerrainLayer;
  background: Background;
  camera: Camera;
  time: number;
  seed: number;
  fps: number;
  debug: boolean;
  characters: Character[];
  activeId: string | null;
  /** Predicted flight of the active character's shot (null when they can't shoot). */
  preview: Trajectory | null;
  /** Short status message shown top-center. */
  banner: string | null;
  /** Current turn's wind as a signed fraction of max (+ = right). */
  wind: number;
  /** Shells in flight. */
  projectiles: readonly Projectile[];
  /** Recent impact markers (Phase 5 placeholder until Phase 6 explosions). `age` in seconds. */
  impacts: readonly ImpactMark[];
  /** Phase 7 match flow. */
  phase: MatchPhase;
  turn: number;
  timeLeft: number;
  winnerId: string | null;
  /** True when THIS player controls the active character right now (shows move/aim HUD + FIRE button). */
  controlling: boolean;
  /** Floating damage numbers in world space (`age` in seconds). */
  floaters: readonly Floater[];
  /** Phase 10 cosmetic particles + screen shake (optional so older callers still work). */
  fx?: Fx;
}
export interface Floater { x: number; y: number; text: string; color: string; age: number }

/** `radius`/`blast` are set when the impact exploded (crater / push radius in px). */
export interface ImpactMark { x: number; y: number; kind: ImpactKind; age: number; radius?: number; blast?: number }

export function render(ctx: CanvasRenderingContext2D, dpr: number, s: RenderState) {
  const cam = s.camera;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  s.background.draw(ctx, cam, s.time);

  s.layer.refresh();
  cam.apply(ctx, dpr);
  if (s.fx) { const sh = s.fx.shake(s.time); ctx.translate(sh.x / cam.zoom, sh.y / cam.zoom); } // screen shake: shifts the whole world layer
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(s.layer.canvas, 0, 0);
  drawCharacters(ctx, s.characters, s.activeId, s.time);
  const activeChar = s.characters.find((c) => c.id === s.activeId);
  if (activeChar && s.controlling) drawMoveBar(ctx, activeChar);
  if (s.preview) drawPreview(ctx, s.preview);
  if (s.fx) drawParticles(ctx, s.fx);
  for (const m of s.impacts) drawImpact(ctx, m);
  for (const p of s.projectiles) drawProjectile(ctx, p);
  if (activeChar?.canAct) drawAimArrow(ctx, activeChar);
  drawWater(ctx, s.time);
  for (const f of s.floaters) drawFloater(ctx, f);
  if (s.debug) drawGrid(ctx, cam);

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  if (activeChar && s.controlling) {
    drawMoveHud(ctx, cam, activeChar);
    drawAimHud(ctx, cam, activeChar);
    drawWeaponBar(ctx, cam, activeChar);
  }
  drawWindHud(ctx, cam, s.wind);
  drawScoreboard(ctx, s.characters, s.activeId);
  drawTurnHud(ctx, cam, s, activeChar ?? null);
  if (s.banner && s.phase !== "over") drawBanner(ctx, cam, s.banner, 56);
  if (s.phase === "over") drawGameOver(ctx, cam, s);
  if (s.debug) {
    ctx.save(); ctx.translate(cam.viewW - 346, 96); // top-right, under the wind gauge
    ctx.fillStyle = "rgba(0,0,0,0.55)";
    ctx.fillRect(8, 8, 330, 90);
    ctx.fillStyle = "#fff";
    ctx.font = "12px monospace";
    ctx.fillText(`seed ${s.seed}  zoom ${cam.zoom.toFixed(2)}  ${s.fps.toFixed(0)} fps`, 16, 28);
    ctx.fillText(`cam ${cam.x.toFixed(0)},${cam.y.toFixed(0)}  1m=${CONFIG.world.pixelsPerMeter}px`, 16, 46);
    const a = s.characters.find((c) => c.id === s.activeId);
    if (a) ctx.fillText(`${a.name} x${a.x.toFixed(0)} y${a.y.toFixed(0)} vy${a.vy.toFixed(0)} ${a.grounded ? "ground" : "air"} left${a.moveLeft.toFixed(1)}px`, 16, 78);
    ctx.fillText("drag/IJKL pan · wheel zoom · G grid · Home reset", 16, 94);
    ctx.restore();
  }
}

function drawWater(ctx: CanvasRenderingContext2D, time: number) {
  const { width: W, height: H, waterLevel: y0 } = CONFIG.world;
  const water = ctx.createLinearGradient(0, y0, 0, H);
  water.addColorStop(0, "rgba(70,160,197,0.84)");
  water.addColorStop(0.25, "rgba(24,105,150,0.9)");
  water.addColorStop(1, "rgba(10,48,80,0.96)");
  ctx.beginPath();
  ctx.moveTo(0, H);
  for (let x = 0; x <= W; x += 12) ctx.lineTo(x, y0 + Math.sin(x / 40 + time * 2) * 3 + Math.sin(x / 17 - time * 1.3) * 1.5);
  ctx.lineTo(W, H);
  ctx.closePath();
  ctx.fillStyle = water;
  ctx.fill();
  ctx.strokeStyle = "rgba(193,229,224,0.75)";
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, y0, W, H - y0);
  ctx.clip();
  ctx.strokeStyle = "rgba(197,235,226,0.16)";
  ctx.lineWidth = 1;
  for (let row = 0; row < 7; row++) {
    const y = y0 + 18 + row * 16;
    for (let x = -24; x < W; x += 74) {
      const shift = (time * (10 + row * 2) + x) % 74;
      ctx.beginPath();
      ctx.moveTo(x + shift, y + Math.sin(x / 90 + time) * 2);
      ctx.lineTo(x + shift + 30, y + Math.sin(x / 90 + time + 0.3) * 2);
      ctx.stroke();
    }
  }
  ctx.restore();
}

/** Debug grid: a line every 5 m (heavier every 10 m). Verifies the meter scale visually. */
function drawGrid(ctx: CanvasRenderingContext2D, cam: Camera) {
  const ppm = CONFIG.world.pixelsPerMeter, step = ppm * 5;
  ctx.font = `${11 / cam.zoom}px monospace`;
  for (let x = 0; x <= cam.worldW; x += step) {
    ctx.strokeStyle = x % (step * 2) === 0 ? "rgba(0,0,0,0.35)" : "rgba(0,0,0,0.15)";
    ctx.lineWidth = 1 / cam.zoom;
    ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, cam.worldH); ctx.stroke();
    ctx.fillStyle = "rgba(0,0,0,0.6)";
    ctx.fillText(`${x / ppm}m`, x + 3, 14 / cam.zoom);
  }
  for (let y = 0; y <= cam.worldH; y += step) {
    ctx.strokeStyle = "rgba(0,0,0,0.15)";
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(cam.worldW, y); ctx.stroke();
  }
}

function drawCharacters(ctx: CanvasRenderingContext2D, chars: Character[], activeId: string | null, time: number) {
  const H = CONFIG.character.height;
  ctx.textAlign = "center";
  for (const c of chars) {
    if (!c.alive) { drawGrave(ctx, c); continue; }
    const walking = c.grounded && c.moving;
    const leg = walking ? Math.sin(c.walkPhase * 0.35) * 5 : 0;
    const bob = c.grounded && !c.moving ? Math.sin(time * 3 + c.x) * 1 : 0;
    ctx.save();
    ctx.translate(c.x, c.y);
    ctx.fillStyle = "rgba(0,0,0,0.22)";
    ctx.beginPath(); ctx.ellipse(0, 0, 11, 2.5, 0, 0, Math.PI * 2); ctx.fill();
    const legH = c.grounded ? 8 : 5;
    ctx.strokeStyle = "#282b2a"; ctx.lineWidth = 4; ctx.lineCap = "round";
    ctx.beginPath(); ctx.moveTo(-3, -7); ctx.lineTo(-5 + leg, -legH); ctx.moveTo(3, -7); ctx.lineTo(5 - leg, -legH); ctx.stroke();
    ctx.strokeStyle = "#51483c"; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(-5 + leg, -legH); ctx.lineTo(-7 + leg, -1); ctx.moveTo(5 - leg, -legH); ctx.lineTo(3 - leg, -1); ctx.stroke();
    const armor = ctx.createLinearGradient(-9, -26, 9, -7);
    armor.addColorStop(0, c.color);
    armor.addColorStop(0.48, c.color);
    armor.addColorStop(1, "#333b37");
    ctx.fillStyle = armor;
    ctx.strokeStyle = "rgba(15,20,18,0.8)";
    ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.roundRect(-8, -26 + bob, 16, 19, 4); ctx.fill(); ctx.stroke();
    ctx.fillStyle = "rgba(220,210,176,0.65)";
    ctx.fillRect(-2, -24 + bob, 4, 13);
    ctx.fillStyle = "#4a4b41";
    ctx.fillRect(-11, -25 + bob, 4, 11);
    ctx.fillStyle = "#c69d75";
    ctx.beginPath(); ctx.arc(0, -30 + bob, 7, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = "#454a40";
    ctx.beginPath(); ctx.ellipse(0, -34 + bob, 8, 4, 0, Math.PI, Math.PI * 2); ctx.fill();
    ctx.fillRect(-8, -35 + bob, 16, 3);
    ctx.fillStyle = "#252a27";
    ctx.fillRect(c.facing * 2, -31 + bob, c.facing * 6, 2);
    ctx.strokeStyle = "#292d2b"; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.moveTo(c.facing * 4, -20 + bob); ctx.lineTo(c.facing * 12, -18 + bob); ctx.stroke();
    ctx.fillStyle = "#202522";
    ctx.fillRect(c.facing * 9, -20 + bob, c.facing * 9, 3);
    ctx.fillStyle = "#a9aa9b";
    ctx.fillRect(c.facing * 15, -20 + bob, c.facing * 2, 1);
    ctx.restore();
    // health bar + name
    const bw = 34, f = Math.max(0, c.hp / c.maxHp), by = c.y - H - 20;
    ctx.fillStyle = "rgba(0,0,0,0.65)"; ctx.fillRect(c.x - bw / 2 - 1, by - 1, bw + 2, 6);
    ctx.fillStyle = f > 0.5 ? "#5ee06a" : f > 0.25 ? "#ffe14d" : "#e5484d"; ctx.fillRect(c.x - bw / 2, by, bw * f, 4);
    ctx.font = "bold 12px sans-serif";
    ctx.lineWidth = 3; ctx.strokeStyle = "rgba(0,0,0,0.6)"; ctx.fillStyle = "#fff";
    ctx.strokeText(c.name, c.x, by - 4); ctx.fillText(c.name, c.x, by - 4);
    if (c.id === activeId) { // active marker
      ctx.fillStyle = "#ffe14d";
      ctx.beginPath(); ctx.moveTo(c.x - 6, by - 26); ctx.lineTo(c.x + 6, by - 26); ctx.lineTo(c.x, by - 17); ctx.fill();
    }
  }
  ctx.textAlign = "start";
}

/** Dead characters stay as a gravestone (physics keeps them on the ground). */
function drawGrave(ctx: CanvasRenderingContext2D, c: Character) {
  ctx.save();
  ctx.translate(c.x, c.y);
  ctx.fillStyle = "#8d939c"; ctx.strokeStyle = "#3d4048"; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(-9, 0); ctx.lineTo(-9, -16); ctx.arc(0, -16, 9, Math.PI, 0); ctx.lineTo(9, 0); ctx.closePath(); ctx.fill(); ctx.stroke();
  ctx.fillStyle = "#3d4048"; ctx.font = "bold 8px sans-serif"; ctx.textAlign = "center"; ctx.fillText("RIP", 0, -13);
  ctx.restore();
  ctx.font = "bold 11px sans-serif"; ctx.lineWidth = 3; ctx.strokeStyle = "rgba(0,0,0,0.6)"; ctx.fillStyle = "rgba(255,255,255,0.7)";
  ctx.strokeText(c.name, c.x, c.y - 30); ctx.fillText(c.name, c.x, c.y - 30);
}

function drawFloater(ctx: CanvasRenderingContext2D, f: Floater) {
  const k = Math.min(1, f.age / 1.4);
  ctx.globalAlpha = 1 - k * k;
  ctx.font = "bold 18px sans-serif"; ctx.textAlign = "center"; ctx.lineWidth = 4; ctx.strokeStyle = "rgba(0,0,0,0.7)"; ctx.fillStyle = f.color;
  const y = f.y - 20 - k * 40;
  ctx.strokeText(f.text, f.x, y); ctx.fillText(f.text, f.x, y);
  ctx.globalAlpha = 1; ctx.textAlign = "start";
}

/** Top-left list of every character with a health bar; the active one is highlighted. */
function drawScoreboard(ctx: CanvasRenderingContext2D, chars: readonly Character[], activeId: string | null) {
  const rowH = 22, w = 190, x = 12, y = 12;
  ctx.fillStyle = "rgba(0,0,0,0.5)";
  ctx.beginPath(); ctx.roundRect(x, y, w, chars.length * rowH + 8, 8); ctx.fill();
  chars.forEach((c, i) => {
    const ry = y + 6 + i * rowH;
    if (c.id === activeId) { ctx.fillStyle = "rgba(255,225,77,0.22)"; ctx.fillRect(x + 3, ry - 1, w - 6, rowH - 2); }
    ctx.fillStyle = c.alive ? c.color : "#777"; ctx.beginPath(); ctx.arc(x + 14, ry + 9, 6, 0, Math.PI * 2); ctx.fill();
    ctx.font = "bold 12px sans-serif"; ctx.fillStyle = c.alive ? "#fff" : "#999"; ctx.textAlign = "start";
    ctx.fillText(c.name.slice(0, 10), x + 26, ry + 13);
    const bx = x + 100, bw = 78;
    ctx.fillStyle = "rgba(255,255,255,0.2)"; ctx.fillRect(bx, ry + 5, bw, 8);
    const f = Math.max(0, c.hp / c.maxHp);
    ctx.fillStyle = f > 0.5 ? "#5ee06a" : f > 0.25 ? "#ffe14d" : "#e5484d"; ctx.fillRect(bx, ry + 5, bw * f, 8);
    if (!c.alive) { ctx.fillStyle = "#ccc"; ctx.font = "10px sans-serif"; ctx.fillText(c.submerged ? "drowned" : "dead", bx + 4, ry + 13); }
  });
}

/** Top-centre: whose turn it is + countdown (or what the game is waiting for). */
function drawTurnHud(ctx: CanvasRenderingContext2D, cam: Camera, s: RenderState, active: Character | null) {
  if (s.phase === "over") return;
  const mine = s.controlling;
  let text: string, color = "#fff";
  if (s.phase === "turn" && active) {
    const t = Math.ceil(s.timeLeft);
    text = `${mine ? "YOUR TURN" : `${active.name}'s turn`}  ·  ${t}s`;
    if (t <= 5) color = "#ff8a8a";
  } else text = s.phase === "resolving" ? "Resolving…" : "Next turn…";
  ctx.font = "bold 15px sans-serif"; ctx.textAlign = "center";
  const w = ctx.measureText(text).width + 32;
  ctx.fillStyle = mine && s.phase === "turn" ? "rgba(30,120,60,0.8)" : "rgba(0,0,0,0.6)";
  ctx.beginPath(); ctx.roundRect((cam.viewW - w) / 2, 10, w, 30, 15); ctx.fill();
  ctx.fillStyle = color; ctx.fillText(text, cam.viewW / 2, 31);
  ctx.textAlign = "start";
}

function drawGameOver(ctx: CanvasRenderingContext2D, cam: Camera, s: RenderState) {
  const w = s.winnerId ? s.characters.find((c) => c.id === s.winnerId) : null;
  ctx.fillStyle = "rgba(0,0,0,0.55)"; ctx.fillRect(0, 0, cam.viewW, cam.viewH);
  ctx.textAlign = "center";
  ctx.fillStyle = w?.color ?? "#fff"; ctx.font = "bold 44px sans-serif";
  ctx.fillText(w ? `${w.name} wins!` : "Draw!", cam.viewW / 2, cam.viewH / 2 - 6);
  ctx.fillStyle = "#fff"; ctx.font = "16px sans-serif";
  ctx.fillText(s.banner ?? "Match over", cam.viewW / 2, cam.viewH / 2 + 28);
  ctx.textAlign = "start";
}

const fmtM = (px: number) => (px / CONFIG.world.pixelsPerMeter).toFixed(1);

/** Small bar under the active character's feet (world space) showing remaining movement. */
function drawMoveBar(ctx: CanvasRenderingContext2D, c: Character) {
  const w = 34, h = 5, x = c.x - w / 2, y = c.y + 8, f = c.moveAllowance > 0 ? c.moveLeft / c.moveAllowance : 0;
  ctx.fillStyle = "rgba(0,0,0,0.65)";
  ctx.fillRect(x - 1, y - 1, w + 2, h + 2);
  ctx.fillStyle = f > 0 ? "#5ee06a" : "#e5484d";
  ctx.fillRect(x, y, w * f, h);
}

/** Screen-space HUD: remaining / allowed movement in meters. */
function drawMoveHud(ctx: CanvasRenderingContext2D, cam: Camera, c: Character) {
  const w = 220, h = 14, x = (cam.viewW - w) / 2, y = cam.viewH - 44;
  const f = c.moveAllowance > 0 ? c.moveLeft / c.moveAllowance : 0;
  ctx.fillStyle = "rgba(0,0,0,0.55)";
  ctx.beginPath(); ctx.roundRect(x - 8, y - 22, w + 16, h + 32, 8); ctx.fill();
  ctx.fillStyle = "#fff"; ctx.font = "bold 12px sans-serif"; ctx.textAlign = "center";
  ctx.fillText(`${c.name} · MOVE ${fmtM(c.moveLeft)} / ${fmtM(c.moveAllowance)} m`, x + w / 2, y - 6);
  ctx.fillStyle = "rgba(255,255,255,0.2)"; ctx.fillRect(x, y, w, h);
  ctx.fillStyle = f > 0 ? "#5ee06a" : "#e5484d"; ctx.fillRect(x, y, w * f, h);
  ctx.textAlign = "start";
}

/** Dotted opening segment of the predicted path. Uses the same physics as the real shot (core/ballistics.ts). */
function drawPreview(ctx: CanvasRenderingContext2D, tr: Trajectory) {
  const spacing = CONFIG.preview.dotSpacing;
  const visibleEnd = Math.max(2, Math.ceil(tr.points.length * CONFIG.preview.visibleFraction));
  let acc: number = spacing, drawn = 0;
  for (let i = 1; i < visibleEnd; i++) {
    acc += Math.hypot(tr.points[i].x - tr.points[i - 1].x, tr.points[i].y - tr.points[i - 1].y);
    if (acc < spacing) continue;
    acc = 0;
    ctx.fillStyle = `rgba(255,255,255,${Math.max(0.25, 0.95 - drawn * 0.012)})`;
    ctx.strokeStyle = "rgba(0,0,0,0.45)";
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.arc(tr.points[i].x, tr.points[i].y, 3, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    drawn++;
  }
}

/** Short arrow from the character showing the aim direction. */
function drawAimArrow(ctx: CanvasRenderingContext2D, c: Character) {
  const m = muzzlePosition(c), a = (worldAngleDeg(c) * Math.PI) / 180, len = 30;
  const ex = m.x + Math.cos(a) * len, ey = m.y - Math.sin(a) * len;
  ctx.strokeStyle = "#ffe14d"; ctx.fillStyle = "#ffe14d"; ctx.lineWidth = 3; ctx.lineCap = "round";
  ctx.beginPath(); ctx.moveTo(m.x, m.y); ctx.lineTo(ex, ey); ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(ex + Math.cos(a) * 7, ey - Math.sin(a) * 7);
  ctx.lineTo(ex + Math.cos(a + 2.5) * 7, ey - Math.sin(a + 2.5) * 7);
  ctx.lineTo(ex + Math.cos(a - 2.5) * 7, ey - Math.sin(a - 2.5) * 7);
  ctx.fill();
  ctx.lineCap = "butt";
}

/** Screen-space FIRE button rect (shared with the click handler in ui/Battlefield). */
export const fireButtonRect = (cam: Camera) => ({ x: cam.viewW - 130, y: cam.viewH - 62, w: 112, h: 44 });

function drawAimHud(ctx: CanvasRenderingContext2D, cam: Camera, c: Character) {
  const x = 12, y = cam.viewH - 74, w = 230, h = 62;
  ctx.fillStyle = "rgba(0,0,0,0.55)";
  ctx.beginPath(); ctx.roundRect(x, y, w, h, 8); ctx.fill();
  const locked = !c.canAct;
  ctx.textAlign = "start"; ctx.font = "bold 12px sans-serif"; ctx.fillStyle = locked ? "#9aa" : "#fff";
  ctx.fillText(`ANGLE ${c.aimAngle.toFixed(0)}° (${worldAngleDeg(c).toFixed(0)}° world)`, x + 10, y + 20);
  ctx.fillText(`POWER ${c.power.toFixed(0)}%`, x + 10, y + 38);
  ctx.fillStyle = "rgba(255,255,255,0.2)"; ctx.fillRect(x + 90, y + 28, w - 100, 12);
  const g = ctx.createLinearGradient(x + 90, 0, x + w - 10, 0);
  g.addColorStop(0, "#5ee06a"); g.addColorStop(0.6, "#ffe14d"); g.addColorStop(1, "#e5484d");
  ctx.fillStyle = locked ? "#778" : g;
  ctx.fillRect(x + 90, y + 28, (w - 100) * (c.power / 100), 12);
  ctx.font = "11px sans-serif"; ctx.fillStyle = "#cde";
  ctx.fillText(c.hasFired ? "FIRED — turn over" : c.turnActive ? "↑↓ angle · Q/E power · Space fire · Enter pass" : "not your turn", x + 10, y + 56);

  const b = fireButtonRect(cam);
  ctx.fillStyle = locked ? "rgba(90,90,100,0.7)" : "#e5484d";
  ctx.beginPath(); ctx.roundRect(b.x, b.y, b.w, b.h, 10); ctx.fill();
  ctx.fillStyle = "#fff"; ctx.font = "bold 16px sans-serif"; ctx.textAlign = "center";
  ctx.fillText("FIRE", b.x + b.w / 2, b.y + b.h / 2 + 6);
  ctx.textAlign = "start";
}

/** Screen-space weapon slots (shared with the click handler in ui/Battlefield). */
export const weaponSlotRect = (cam: Camera, i: number) => ({ x: cam.viewW / 2 - (WEAPON_ORDER.length * 98) / 2 + i * 98, y: cam.viewH - 112, w: 92, h: 38 });

function drawWeaponBar(ctx: CanvasRenderingContext2D, cam: Camera, c: Character) {
  WEAPON_ORDER.forEach((id, i) => {
    const r = weaponSlotRect(cam, i), w = WEAPONS[id], left = c.ammo[id], empty = left === 0, sel = c.weapon === id;
    ctx.fillStyle = sel ? "rgba(255,225,77,0.9)" : "rgba(0,0,0,0.55)";
    ctx.beginPath(); ctx.roundRect(r.x, r.y, r.w, r.h, 8); ctx.fill();
    ctx.fillStyle = empty ? "#777" : w.color; ctx.beginPath(); ctx.arc(r.x + 14, r.y + r.h / 2, 6, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = sel ? "#222" : empty ? "#888" : "#fff"; ctx.font = "bold 12px sans-serif"; ctx.textAlign = "start";
    ctx.fillText(`${i + 1} ${w.name}`, r.x + 26, r.y + 16);
    ctx.font = "11px sans-serif"; ctx.fillText(left < 0 ? "∞" : `x${left}`, r.x + 26, r.y + 31);
  });
}

function drawBanner(ctx: CanvasRenderingContext2D, cam: Camera, text: string, top = 14) {
  ctx.font = "bold 14px sans-serif"; ctx.textAlign = "center";
  const w = ctx.measureText(text).width + 28;
  ctx.fillStyle = "rgba(0,0,0,0.6)";
  ctx.beginPath(); ctx.roundRect((cam.viewW - w) / 2, top, w, 32, 8); ctx.fill();
  ctx.fillStyle = "#fff"; ctx.fillText(text, cam.viewW / 2, top + 21);
  ctx.textAlign = "start";
}

/** Debris chunks, smoke puffs and sparks. Cosmetic only. */
function drawParticles(ctx: CanvasRenderingContext2D, fx: Fx) {
  for (const p of fx.particles) {
    const k = p.age / p.life, a = 1 - k;
    if (p.kind === "smoke") {
      ctx.fillStyle = p.color; ctx.globalAlpha = a * 0.45;
      ctx.beginPath(); ctx.arc(p.x, p.y, p.size * (0.6 + k), 0, Math.PI * 2); ctx.fill();
    } else if (p.kind === "debris") {
      ctx.fillStyle = p.color; ctx.globalAlpha = Math.min(1, a * 2);
      ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.rot); ctx.fillRect(-p.size / 2, -p.size / 2, p.size, p.size * 0.7); ctx.restore();
    } else {
      ctx.fillStyle = p.color; ctx.globalAlpha = a;
      ctx.beginPath(); ctx.arc(p.x, p.y, p.size * (0.5 + a * 0.5), 0, Math.PI * 2); ctx.fill();
    }
  }
  ctx.globalAlpha = 1;
}

/** Shell with a fading trail. */
function drawProjectile(ctx: CanvasRenderingContext2D, p: Projectile) {
  const tr = p.trail;
  for (let i = 1; i < tr.length; i++) {
    ctx.strokeStyle = `rgba(255,255,255,${(i / tr.length) * 0.6})`;
    ctx.lineWidth = 1 + (i / tr.length) * 3;
    ctx.beginPath(); ctx.moveTo(tr[i - 1].x, tr[i - 1].y); ctx.lineTo(tr[i].x, tr[i].y); ctx.stroke();
  }
  if (!p.alive) return;
  const w = WEAPONS[p.weaponId];
  ctx.fillStyle = w.color; ctx.strokeStyle = "#ffe14d"; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.arc(p.x, p.y, w.radius + 1, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  if (w.bounce) { // lit fuse: blinks faster as it burns down
    const left = Math.max(0, w.bounce.fuse - p.age);
    if (Math.floor(p.age * (4 + 10 * (1 - left / w.bounce.fuse))) % 2 === 0) { ctx.fillStyle = "#ff5c5c"; ctx.beginPath(); ctx.arc(p.x, p.y - w.radius - 3, 2.5, 0, Math.PI * 2); ctx.fill(); }
  }
}

/** Explosion fireball + shockwave (terrain/character impacts) or a blue splash ring (water). Purely cosmetic. */
function drawImpact(ctx: CanvasRenderingContext2D, m: ImpactMark) {
  if (m.radius) {
    const k = m.age / CONFIG.explosion.fxDuration;
    if (k >= 1) return;
    const r = m.radius * (0.55 + 0.75 * Math.sqrt(k)), a = 1 - k;
    const g = ctx.createRadialGradient(m.x, m.y, 0, m.x, m.y, r);
    g.addColorStop(0, `rgba(255,250,210,${a})`); g.addColorStop(0.45, `rgba(255,170,40,${a * 0.9})`); g.addColorStop(1, `rgba(200,50,20,${a * 0.25})`);
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(m.x, m.y, r, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = `rgba(255,255,255,${a * 0.5})`; ctx.lineWidth = 3; // shockwave out to the push radius
    ctx.beginPath(); ctx.arc(m.x, m.y, (m.blast ?? m.radius * 2) * Math.min(1, k * 1.6), 0, Math.PI * 2); ctx.stroke();
    ctx.fillStyle = `rgba(255,220,120,${a})`; // sparks: fixed fan of rays, deterministic
    for (let i = 0; i < 12; i++) {
      const ang = (i / 12) * Math.PI * 2 + 0.3, d = m.radius * (0.6 + 1.2 * k) * (0.7 + 0.3 * ((i * 7) % 5) / 4);
      ctx.beginPath(); ctx.arc(m.x + Math.cos(ang) * d, m.y + Math.sin(ang) * d + k * k * 30, 3 * a + 1, 0, Math.PI * 2); ctx.fill();
    }
    return;
  }
  const k = Math.min(1, m.age / 1.0);
  if (k >= 1 || m.kind === "out" || m.kind === "timeout") return;
  ctx.strokeStyle = `rgba(124,200,255,${1 - k})`; ctx.lineWidth = 3;
  ctx.beginPath(); ctx.arc(m.x, m.y, 6 + k * 26, 0, Math.PI * 2); ctx.stroke();
}

/** Screen-space wind gauge, top-right under the Leave button: arrow + strength %. */
function drawWindHud(ctx: CanvasRenderingContext2D, cam: Camera, wind: number) {
  const w = 150, h = 40, x = cam.viewW - w - 12, y = 48, cx = x + w / 2, f = Math.abs(wind);
  ctx.fillStyle = "rgba(0,0,0,0.55)";
  ctx.beginPath(); ctx.roundRect(x, y, w, h, 8); ctx.fill();
  ctx.fillStyle = "#fff"; ctx.font = "bold 12px sans-serif"; ctx.textAlign = "center";
  ctx.fillText(`WIND ${Math.round(f * 100)}% ${f < 0.005 ? "" : wind > 0 ? "→" : "←"}`, cx, y + 15);
  ctx.fillStyle = "rgba(255,255,255,0.2)"; ctx.fillRect(x + 10, y + 24, w - 20, 8);
  ctx.fillStyle = "#7cc8ff";
  const half = (w - 20) / 2;
  ctx.fillRect(wind >= 0 ? cx : cx - half * f, y + 24, half * f, 8); // bar grows from the centre in the wind's direction
  ctx.fillStyle = "#fff"; ctx.fillRect(cx - 1, y + 21, 2, 14);
  ctx.textAlign = "start";
}
