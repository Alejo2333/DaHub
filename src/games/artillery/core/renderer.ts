import { CONFIG } from "../config";
import { Camera } from "./camera";
import type { Trajectory } from "./ballistics";
import type { Character } from "./character";
import { CLASSES } from "./classes";
import { MAPS, SOIL, type DecorKind, type MapTheme } from "./maps";
import { makeNoise1D, mulberry32 } from "./rng";
import type { Terrain } from "./terrain";
import type { ImpactKind, Projectile } from "./projectile";
import type { MatchPhase, TimeOfDay, Turret, WeatherId, Zone } from "./match";
import type { Prop } from "./props";
import { ARMOR_COLORS, EMOTES, VICTORY_LINES } from "./social";
import { TEAM_COLORS, TEAM_NAMES, type ModeDef } from "./modes";
import type { Fx } from "./fx";
import { WEAPONS } from "./weapons";
import { drawCrosshair, drawHud, type FeedItem } from "./hud";
export { emoteRect, fireButtonRect, minimapRect, utilRect, weaponSlotRect, WEAPON_SLOTS } from "./hud";

/** Caches the terrain as an offscreen canvas; rebuilds only when terrain.version changes. Burn marks are painted on top. */
export class TerrainLayer {
  readonly canvas: HTMLCanvasElement;
  private built = -1;
  private scorches: { x: number; y: number; r: number }[] = [];
  constructor(private terrain: Terrain) {
    this.canvas = document.createElement("canvas");
    this.canvas.width = terrain.width;
    this.canvas.height = terrain.height;
  }
  /** Queue a burn mark around a crater (painted only onto existing ground). */
  scorch(x: number, y: number, r: number) { this.scorches.push({ x, y, r }); }
  refresh() {
    const t = this.terrain;
    const ctx = this.canvas.getContext("2d")!;
    if (this.built !== t.version) {
      // Patch just the changed rects when the log covers every version since our last build; otherwise rebuild everything.
      const missed = t.dirtyLog.filter((d) => d.version > this.built);
      const covered = this.built >= 0 && missed.length === t.version - this.built;
      if (covered) {
        for (const d of missed) {
          const r = t.toRGBARegion(d.rect.x, d.rect.y, d.rect.x + d.rect.w - 1, d.rect.y + d.rect.h - 1);
          ctx.putImageData(new ImageData(new Uint8ClampedArray(r.data), r.w, r.h), r.x, r.y);
        }
      } else {
        const rgba = t.toRGBA();
        ctx.putImageData(new ImageData(new Uint8ClampedArray(rgba), t.width, t.height), 0, 0);
      }
      this.built = t.version;
    }
    if (this.scorches.length) {
      ctx.save();
      ctx.globalCompositeOperation = "source-atop";
      for (const s of this.scorches) {
        const g = ctx.createRadialGradient(s.x, s.y, s.r * 0.6, s.x, s.y, s.r * 1.45);
        g.addColorStop(0, "rgba(20,14,10,0.75)"); g.addColorStop(0.5, "rgba(30,20,14,0.4)"); g.addColorStop(1, "rgba(30,20,14,0)");
        ctx.fillStyle = g;
        ctx.beginPath(); ctx.arc(s.x, s.y, s.r * 1.45, 0, Math.PI * 2); ctx.fill();
      }
      ctx.restore();
      this.scorches.length = 0;
    }
  }
}

/** Seeded, themed background (sky, sun, parallax mountains or skyline, clouds) and weather. Purely cosmetic. */
export class Background {
  private mtn = [makeNoise1D(mulberry32(1)), makeNoise1D(mulberry32(2))];
  private clouds: { x: number; y: number; s: number; v: number }[];
  private weatherP: { x: number; y: number; s: number; v: number }[];
  private skyline: { x: number; w: number; h: number }[] = [];
  readonly theme: MapTheme;
  private stars: { x: number; y: number; s: number }[];
  readonly weatherKind: string;
  constructor(seed: number, theme: MapTheme = MAPS.valley, readonly weather: WeatherId = "clear", readonly time: TimeOfDay = "day") {
    this.theme = theme;
    this.weatherKind = weather === "rain" || weather === "storm" ? "rain" : theme.weather;
    const rng = mulberry32(seed ^ 0x9e3779b9);
    this.clouds = Array.from({ length: 10 }, () => ({ x: rng() * CONFIG.world.width, y: 30 + rng() * 220, s: 0.6 + rng() * 1.1, v: 6 + rng() * 10 }));
    this.stars = Array.from({ length: 140 }, () => ({ x: rng(), y: rng() * 0.7, s: rng() }));
    this.weatherP = Array.from({ length: this.weatherKind === "none" ? 0 : this.weatherKind === "rain" ? (weather === "storm" ? 260 : 170) : 110 }, () => ({ x: rng(), y: rng(), s: 0.5 + rng(), v: 0.5 + rng() }));
    for (let x = 0; x < 4000;) { const w = 40 + rng() * 90; this.skyline.push({ x, w, h: 60 + rng() * 170 }); x += w + rng() * 14; }
  }

  draw(ctx: CanvasRenderingContext2D, cam: Camera, time: number) {
    const W = cam.viewW, H = cam.viewH, T = this.theme;
    const g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, T.sky[0]); g.addColorStop(0.55, T.sky[1]); g.addColorStop(1, T.sky[2]);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
    if (this.weather === "storm" || this.weather === "rain") { ctx.fillStyle = this.weather === "storm" ? "rgba(30,34,48,0.55)" : "rgba(60,66,78,0.35)"; ctx.fillRect(0, 0, W, H); }
    if (this.time === "dusk") { const d = ctx.createLinearGradient(0, 0, 0, H); d.addColorStop(0, "rgba(60,30,90,0.45)"); d.addColorStop(1, "rgba(255,120,60,0.35)"); ctx.fillStyle = d; ctx.fillRect(0, 0, W, H); }
    if (this.time === "night") { ctx.fillStyle = "rgba(4,8,24,0.78)"; ctx.fillRect(0, 0, W, H); }
    if (T.stars || this.time === "night") {
      for (const st of this.stars) { ctx.fillStyle = `rgba(255,255,255,${0.35 + 0.5 * st.s * (0.7 + 0.3 * Math.sin(time * 2 + st.x * 50))})`; ctx.fillRect(((st.x * W * 1.3 - cam.x * cam.zoom * 0.03) % W + W) % W, st.y * H, 1.5, 1.5); }
    }

    if (T.sun) {
      const sx = W * T.sun.x - cam.x * cam.zoom * 0.02, sy = H * T.sun.y;
      const glow = ctx.createRadialGradient(sx, sy, 0, sx, sy, T.sun.r * 5);
      glow.addColorStop(0, T.sun.glow); glow.addColorStop(1, "rgba(255,255,255,0)");
      ctx.fillStyle = glow; ctx.beginPath(); ctx.arc(sx, sy, T.sun.r * 5, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = T.sun.color; ctx.beginPath(); ctx.arc(sx, sy, T.sun.r, 0, Math.PI * 2); ctx.fill();
    }

    for (const c of this.clouds) {
      const x = ((c.x + time * c.v - cam.x * 0.1) % (W + 400) + W + 400) % (W + 400) - 200;
      const y = c.y * cam.zoom;
      const r = 26 * c.s * cam.zoom;
      ctx.fillStyle = "rgba(60,70,90,0.10)";
      ctx.beginPath(); ctx.ellipse(x, y + r * 0.35, r * 1.9, r * 0.42, 0, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = T.cloud;
      for (const [dx, dy, k] of [[0, 0, 1], [1.1, 0.2, 0.8], [-1.1, 0.25, 0.75], [0.4, -0.5, 0.8], [-0.5, -0.35, 0.6]]) {
        ctx.beginPath(); ctx.arc(x + dx * r, y + dy * r, r * k, 0, Math.PI * 2); ctx.fill();
      }
    }

    const base = H / 2 + (600 - cam.y) * cam.zoom * 0.85;
    if (T.id === "ruins") {
      ctx.fillStyle = T.mountains[0];
      for (const b of this.skyline) {
        const x = b.x * cam.zoom * 0.6 - cam.x * cam.zoom * 0.15;
        if (x > W || x + b.w * cam.zoom < -50) continue;
        ctx.fillRect(x, base - b.h * cam.zoom * 0.9, b.w * cam.zoom * 0.6, H);
        ctx.fillStyle = "rgba(255,210,140,0.25)";
        for (let wy = base - b.h * cam.zoom * 0.9 + 8; wy < base - 10; wy += 16 * cam.zoom) if ((b.x + wy) % 3 < 1) ctx.fillRect(x + 4, wy, 4 * cam.zoom, 5 * cam.zoom);
        ctx.fillStyle = T.mountains[0];
      }
    }
    const layers = [{ f: 0.15, color: T.mountains[0], amp: 220, sc: 380, skip: T.id === "ruins" }, { f: 0.3, color: T.mountains[1], amp: 160, sc: 240, skip: false }];
    layers.forEach((l, i) => {
      if (l.skip) return;
      ctx.fillStyle = l.color;
      ctx.beginPath();
      ctx.moveTo(0, H);
      for (let sx = 0; sx <= W; sx += 8) {
        const u = (sx + cam.x * cam.zoom * l.f) / (l.sc * cam.zoom);
        let n = this.mtn[i](u);
        if (T.id === "arctic" || T.id === "volcanic") n = 1 - Math.abs(2 * n - 1);
        ctx.lineTo(sx, base - n * l.amp * cam.zoom);
      }
      ctx.lineTo(W, H);
      ctx.fill();
    });
    if (T.id === "volcanic") { // glowing haze
      const hz = ctx.createLinearGradient(0, H * 0.5, 0, H);
      hz.addColorStop(0, "rgba(255,90,30,0)"); hz.addColorStop(1, "rgba(255,90,30,0.18)");
      ctx.fillStyle = hz; ctx.fillRect(0, 0, W, H);
    }
  }

  /** Screen-space weather in front of the world. `wind` (fraction) slants rain/snow. */
  drawWeather(ctx: CanvasRenderingContext2D, cam: Camera, time: number, wind: number) {
    const W = cam.viewW, H = cam.viewH, kind = this.weatherKind;
    if (this.weather === "fog") { const f = ctx.createLinearGradient(0, 0, 0, H); f.addColorStop(0, "rgba(210,215,220,0.15)"); f.addColorStop(1, "rgba(210,215,220,0.55)"); ctx.fillStyle = f; ctx.fillRect(0, 0, W, H); }
    if (kind === "none") return;
    for (const p of this.weatherP) {
      const fall = kind === "rain" ? 900 : kind === "snow" ? 60 : kind === "embers" ? -40 : 15;
      const drift = wind * (kind === "rain" ? 250 : 80) + (kind === "dust" ? 120 : 0);
      const x = (((p.x * W + time * drift * p.v - cam.x * cam.zoom * 0.2) % W) + W) % W;
      const y = (((p.y * H + time * fall * p.v) % H) + H) % H;
      if (kind === "rain") { ctx.strokeStyle = "rgba(200,215,230,0.35)"; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + drift * 0.02, y + 14); ctx.stroke(); }
      else if (kind === "snow") { ctx.fillStyle = "rgba(255,255,255,0.85)"; ctx.beginPath(); ctx.arc(x + Math.sin(time + p.x * 9) * 8, y, 1.2 + p.s * 1.4, 0, Math.PI * 2); ctx.fill(); }
      else if (kind === "embers") { ctx.fillStyle = `rgba(255,${120 + Math.floor(p.s * 60)},40,${0.5 + 0.4 * Math.sin(time * 4 + p.x * 20)})`; ctx.fillRect(x, y, 2, 2); }
      else { ctx.fillStyle = "rgba(220,180,130,0.25)"; ctx.fillRect(x, y, 2.5 * p.s, 1.2); }
    }
  }
}

/** Trees, cacti, lamp posts... placed on the generated surface. They vanish once the ground under them is blown away. */
export class Scenery {
  items: { x: number; y: number; kind: DecorKind; s: number; gone: boolean }[] = [];
  constructor(terrain: Terrain, theme: MapTheme, seed: number) {
    const rng = mulberry32(seed ^ 0x6a09e667);
    for (let x = 120; x < terrain.width - 120; x += 60 + rng() * 110) {
      const y = terrain.surfaceY(x);
      if (y < 0 || y > terrain.waterLevel - 30 || terrain.materialAt(x, y + 2) !== SOIL) continue;
      if (!terrain.isSolid(x - 6, y + 3) || !terrain.isSolid(x + 6, y + 3)) continue;
      this.items.push({ x, y, kind: theme.decor[Math.floor(rng() * theme.decor.length)], s: 0.8 + rng() * 0.5, gone: false });
    }
  }
  draw(ctx: CanvasRenderingContext2D, t: Terrain, time: number, theme: MapTheme) {
    for (const d of this.items) {
      if (d.gone) continue;
      if (!t.isSolid(d.x, d.y + 1) || t.isSolid(d.x, d.y - 4)) { d.gone = true; continue; }
      drawDecor(ctx, d.kind, d.x, d.y + 2, d.s, time, theme);
    }
  }
}

function drawDecor(ctx: CanvasRenderingContext2D, kind: DecorKind, x: number, y: number, s: number, time: number, theme: MapTheme) {
  ctx.save(); ctx.translate(x, y); ctx.scale(s, s);
  const sway = Math.sin(time * 1.3 + x) * 1.5;
  switch (kind) {
    case "tree":
      ctx.fillStyle = "#5a3e26"; ctx.fillRect(-3, -30, 6, 30);
      for (const [dx, dy, r, c] of [[0, -44, 18, "#3f7a35"], [-12, -36, 13, "#356b2d"], [12, -36, 13, "#356b2d"], [3, -52, 12, "#4d8f3e"]] as const) {
        ctx.fillStyle = c; ctx.beginPath(); ctx.arc(dx + sway, dy, r, 0, Math.PI * 2); ctx.fill();
      }
      break;
    case "pine":
      ctx.fillStyle = "#4b3424"; ctx.fillRect(-2.5, -14, 5, 14);
      for (let i = 0; i < 3; i++) {
        const w = 18 - i * 4, yy = -12 - i * 14;
        ctx.fillStyle = "#2d5a3d"; ctx.beginPath(); ctx.moveTo(-w + sway * 0.3, yy); ctx.lineTo(w + sway * 0.3, yy); ctx.lineTo(sway, yy - 20); ctx.fill();
        if (theme.weather === "snow") { ctx.fillStyle = "#f2f7fb"; ctx.beginPath(); ctx.moveTo(-w * 0.5 + sway * 0.6, yy - 10); ctx.lineTo(w * 0.5 + sway * 0.6, yy - 10); ctx.lineTo(sway, yy - 20); ctx.fill(); }
      }
      break;
    case "bush":
      ctx.fillStyle = "#3c6e30";
      for (const [dx, r] of [[-7, 7], [0, 9], [7, 7]]) { ctx.beginPath(); ctx.arc(dx, -6, r, 0, Math.PI * 2); ctx.fill(); }
      break;
    case "cactus":
      ctx.fillStyle = "#4f8a3c"; ctx.strokeStyle = "#3a6a2c"; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.roundRect(-4, -40, 8, 40, 4); ctx.fill(); ctx.stroke();
      ctx.beginPath(); ctx.roundRect(-14, -28, 6, 14, 3); ctx.fill(); ctx.fillRect(-12, -16, 10, 4);
      ctx.beginPath(); ctx.roundRect(8, -34, 6, 14, 3); ctx.fill(); ctx.fillRect(2, -22, 10, 4);
      break;
    case "deadtree":
      ctx.strokeStyle = theme.id === "volcanic" ? "#1e1816" : "#6b5440"; ctx.lineWidth = 4; ctx.lineCap = "round";
      ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(1, -30); ctx.moveTo(1, -18); ctx.lineTo(-10, -30); ctx.moveTo(1, -24); ctx.lineTo(11, -36); ctx.stroke();
      ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(-10, -30); ctx.lineTo(-14, -36); ctx.moveTo(11, -36); ctx.lineTo(16, -38); ctx.stroke();
      break;
    case "lamp": {
      ctx.fillStyle = "#2c2f33"; ctx.fillRect(-1.5, -50, 3, 50); ctx.fillRect(-1.5, -50, 12, 3);
      const on = Math.sin(time * 7 + x) > -0.6;
      ctx.fillStyle = on ? "#ffd98a" : "#776"; ctx.beginPath(); ctx.arc(10, -45, 3, 0, Math.PI * 2); ctx.fill();
      if (on) { const g = ctx.createRadialGradient(10, -45, 0, 10, -45, 26); g.addColorStop(0, "rgba(255,220,140,0.35)"); g.addColorStop(1, "rgba(255,220,140,0)"); ctx.fillStyle = g; ctx.beginPath(); ctx.arc(10, -45, 26, 0, Math.PI * 2); ctx.fill(); }
      break;
    }
    case "barrel":
      ctx.fillStyle = "#7a2f22"; ctx.fillRect(-6, -16, 12, 16);
      ctx.fillStyle = "#5c2219"; ctx.fillRect(-6, -12, 12, 2); ctx.fillRect(-6, -5, 12, 2);
      ctx.fillStyle = "#ffcc33"; ctx.fillRect(-2, -10, 4, 3);
      break;
    case "sandbags":
      ctx.fillStyle = "#a8915f"; ctx.strokeStyle = "#7d6a42"; ctx.lineWidth = 1;
      for (const [dx, dy] of [[-12, -6], [0, -6], [12, -6], [-6, -13], [6, -13]]) { ctx.beginPath(); ctx.ellipse(dx, dy, 7, 4, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke(); }
      break;
    case "vent":
      ctx.fillStyle = "#2a2220"; ctx.beginPath(); ctx.moveTo(-10, 0); ctx.lineTo(-4, -8); ctx.lineTo(4, -8); ctx.lineTo(10, 0); ctx.fill();
      for (let i = 0; i < 3; i++) {
        const k = ((time * 0.6 + i / 3 + x * 0.01) % 1);
        ctx.fillStyle = `rgba(90,80,75,${0.45 * (1 - k)})`; ctx.beginPath(); ctx.arc(Math.sin(k * 6 + x) * 4, -10 - k * 50, 4 + k * 10, 0, Math.PI * 2); ctx.fill();
      }
      ctx.fillStyle = "rgba(255,120,40,0.7)"; ctx.fillRect(-3, -9, 6, 2);
      break;
    case "palm":
      ctx.strokeStyle = "#7a5a34"; ctx.lineWidth = 4; ctx.lineCap = "round";
      ctx.beginPath(); ctx.moveTo(0, 0); ctx.quadraticCurveTo(6, -24, 2 + sway, -46); ctx.stroke();
      ctx.strokeStyle = "#3f8a3a"; ctx.lineWidth = 3;
      for (let i = 0; i < 6; i++) { const a = (i / 6) * Math.PI * 2; ctx.beginPath(); ctx.moveTo(2 + sway, -46); ctx.quadraticCurveTo(2 + sway + Math.cos(a) * 14, -54 + Math.sin(a) * 4, 2 + sway + Math.cos(a) * 22, -42 + Math.abs(Math.sin(a)) * 6); ctx.stroke(); }
      break;
    case "fern":
      ctx.strokeStyle = "#4f9a3e"; ctx.lineWidth = 2;
      for (let i = -3; i <= 3; i++) { ctx.beginPath(); ctx.moveTo(0, 0); ctx.quadraticCurveTo(i * 3, -12, i * 6 + sway, -16 + Math.abs(i) * 2); ctx.stroke(); }
      break;
    case "flag":
      ctx.fillStyle = "#cfd2d6"; ctx.fillRect(-1, -40, 2, 40);
      ctx.fillStyle = "#e5484d"; ctx.beginPath(); ctx.moveTo(1, -40); ctx.lineTo(18 + sway, -35); ctx.lineTo(1, -30); ctx.fill();
      break;
    case "pipe":
      ctx.fillStyle = "#6a7078"; ctx.fillRect(-3, -26, 6, 26); ctx.fillRect(-3, -26, 16, 6);
      ctx.fillStyle = "#8a9098"; ctx.fillRect(-4, -12, 8, 3);
      break;
    case "wreck":
      ctx.fillStyle = "#4a4d45"; ctx.beginPath(); ctx.roundRect(-20, -14, 40, 10, 3); ctx.fill();
      ctx.fillStyle = "#3a3c36"; ctx.beginPath(); ctx.moveTo(-10, -14); ctx.lineTo(-6, -22); ctx.lineTo(8, -22); ctx.lineTo(12, -14); ctx.fill();
      ctx.fillStyle = "#1f201d"; ctx.beginPath(); ctx.arc(-12, -4, 4.5, 0, Math.PI * 2); ctx.arc(12, -4, 4.5, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "rgba(40,30,25,0.6)"; ctx.fillRect(-4, -20, 10, 4);
      break;
  }
  ctx.restore();
}

export interface RenderState {
  terrain: Terrain;
  layer: TerrainLayer;
  background: Background;
  scenery: Scenery | null;
  camera: Camera;
  time: number;
  dt: number;
  seed: number;
  fps: number;
  debug: boolean;
  characters: Character[];
  activeId: string | null;
  /** Predicted flight of the active character's shot (null when they can't shoot). */
  preview: Trajectory | null;
  /** Fraction of the preview path shown. */
  previewFraction: number;
  /** Short status message shown top-center. */
  banner: string | null;
  /** Current turn's wind as a signed fraction of max (+ = right). */
  wind: number;
  /** Next turn's wind (shown to Signal players), or null. */
  windNext: number | null;
  /** Shells in flight. */
  projectiles: readonly Projectile[];
  impacts: readonly ImpactMark[];
  zones: readonly Zone[];
  turrets: readonly Turret[];
  mode: ModeDef;
  phase: MatchPhase;
  turn: number;
  timeLeft: number;
  winnerId: string | null;
  winnerTeam: number;
  /** True when THIS player controls the active character right now (shows move/aim HUD + FIRE button). */
  controlling: boolean;
  /** Floating damage numbers in world space (`age` in seconds). */
  floaters: readonly Floater[];
  fx?: Fx;
  props: readonly Prop[];
  ghost?: Ghost | null;
  /** Emote bubbles: character id, emote index, age (s). */
  emotes: readonly { id: string; i: number; age: number }[];
  time_of_day: TimeOfDay;
  /** Space held: power is charging. */
  charging: boolean;
  /** Kill feed. */
  feed: readonly FeedItem[];
  showHelp: boolean;
  emoteWheel: boolean;
  sudden: boolean;
}
/** Where this soldier's previous shot flew and landed (drawn faintly on their next turn). */
export interface Ghost { pts: { x: number; y: number }[]; hit: { x: number; y: number } | null; angle: number; power: number }
export interface Floater { x: number; y: number; text: string; color: string; age: number }

/** `radius`/`blast` are set when the impact exploded (crater / push radius in px). */
export interface ImpactMark { x: number; y: number; kind: ImpactKind | string; age: number; radius?: number; blast?: number }

const tumble = new Map<string, number>();

export function render(ctx: CanvasRenderingContext2D, dpr: number, s: RenderState) {
  const cam = s.camera, theme = s.background.theme;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  s.background.draw(ctx, cam, s.time);

  s.layer.refresh();
  cam.apply(ctx, dpr);
  if (s.fx) { const sh = s.fx.shake(s.time); ctx.translate(sh.x / cam.zoom, sh.y / cam.zoom); } // screen shake: shifts the whole world layer
  for (const z of s.zones) drawZoneBase(ctx, z, s.time);
  s.scenery?.draw(ctx, s.terrain, s.time, theme);
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(s.layer.canvas, 0, 0);
  for (const t of s.turrets) drawTurret(ctx, t, s.characters, s.time);
  for (const p of s.props) drawProp(ctx, p, s.time);
  drawCharacters(ctx, s.characters, s.activeId, s.time, s.dt, s.mode);
  const activeChar = s.characters.find((c) => c.id === s.activeId);
  if (activeChar && s.controlling) drawMoveBar(ctx, activeChar);
  if (s.ghost) drawGhost(ctx, s.ghost);
  if (s.preview && s.previewFraction > 0) drawPreview(ctx, s.preview, s.previewFraction);
  for (const m of s.impacts) drawImpact(ctx, m);
  if (s.fx) drawParticles(ctx, s.fx);
  for (const p of s.projectiles) drawProjectile(ctx, p, s.time);
  if (activeChar?.canAct && s.controlling) drawCrosshair(ctx, activeChar, s.time);
  drawLiquid(ctx, s.terrain, s.time, theme);
  if (s.time_of_day === "night") drawNight(ctx, s);
  for (const e of s.emotes) { const c = s.characters.find((k) => k.id === e.id); if (c) drawBubble(ctx, c, EMOTES[e.i] ?? "", e.age); }
  if (s.fx) drawFxOverlay(ctx, s.fx, s.time);
  for (const f of s.floaters) drawFloater(ctx, f);
  if (s.debug) drawGrid(ctx, cam);

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  s.background.drawWeather(ctx, cam, s.time, s.wind);
  if (s.fx && s.fx.flash > 0.01) { ctx.fillStyle = `rgba(255,248,225,${s.fx.flash * 0.55})`; ctx.fillRect(0, 0, cam.viewW, cam.viewH); }
  drawHud(ctx, {
    camera: cam, time: s.time, characters: s.characters, active: activeChar ?? null, controlling: s.controlling, mode: s.mode, phase: s.phase,
    timeLeft: s.timeLeft, wind: s.wind, windNext: s.windNext, terrain: s.terrain, theme, projectiles: s.projectiles, charging: s.charging, feed: s.feed, showHelp: s.showHelp, emoteWheel: s.emoteWheel, sudden: s.sudden,
  });
  if (s.banner && s.phase !== "over") drawBanner(ctx, cam, s.banner, 78);
  if (s.phase === "over") drawGameOver(ctx, cam, s);
  if (s.debug) {
    ctx.save(); ctx.translate(cam.viewW - 346, 140);
    ctx.fillStyle = "rgba(0,0,0,0.55)";
    ctx.fillRect(8, 8, 330, 90);
    ctx.fillStyle = "#fff";
    ctx.font = "12px monospace";
    ctx.fillText(`seed ${s.seed}  zoom ${cam.zoom.toFixed(2)}  ${s.fps.toFixed(0)} fps`, 16, 28);
    ctx.fillText(`cam ${cam.x.toFixed(0)},${cam.y.toFixed(0)}  1m=${CONFIG.world.pixelsPerMeter}px  water ${s.terrain.waterLevel}`, 16, 46);
    const a = s.characters.find((c) => c.id === s.activeId);
    if (a) ctx.fillText(`${a.name} x${a.x.toFixed(0)} y${a.y.toFixed(0)} vy${a.vy.toFixed(0)} ${a.grounded ? "ground" : "air"} left${a.moveLeft.toFixed(1)}px`, 16, 78);
    ctx.fillText(`particles ${s.fx?.particles.length ?? 0}`, 16, 94);
    ctx.restore();
  }
}

function drawLiquid(ctx: CanvasRenderingContext2D, t: Terrain, time: number, theme: MapTheme) {
  const { width: W, height: H } = CONFIG.world, y0 = t.waterLevel, L = theme.liquid;
  const lava = theme.id === "volcanic";
  const grad = ctx.createLinearGradient(0, y0, 0, Math.max(H, y0 + 200));
  grad.addColorStop(0, L.top); grad.addColorStop(0.25, L.mid); grad.addColorStop(1, L.deep);
  if (L.glow) {
    const g = ctx.createLinearGradient(0, y0 - 80, 0, y0);
    g.addColorStop(0, "rgba(255,110,30,0)"); g.addColorStop(1, L.glow);
    ctx.fillStyle = g; ctx.fillRect(0, y0 - 80, W, 80);
  }
  const spd = lava ? 0.6 : 2, amp = lava ? 2 : 3;
  ctx.beginPath();
  ctx.moveTo(0, H + 400);
  for (let x = 0; x <= W; x += 12) ctx.lineTo(x, y0 + Math.sin(x / 40 + time * spd) * amp + Math.sin(x / 17 - time * 1.3 * spd) * 1.5);
  ctx.lineTo(W, H + 400);
  ctx.closePath();
  ctx.fillStyle = grad;
  ctx.fill();
  ctx.strokeStyle = L.line;
  ctx.lineWidth = lava ? 2.5 : 1.5;
  ctx.stroke();
  ctx.save();
  ctx.beginPath(); ctx.rect(0, y0, W, H + 400 - y0); ctx.clip();
  if (lava) {
    for (let i = 0; i < 40; i++) {
      const x = (i * 97 + time * 8 * ((i % 3) - 1)) % W, y = y0 + 10 + ((i * 37) % 80), r = 6 + (i % 5) * 3;
      ctx.fillStyle = `rgba(255,${200 + (i % 3) * 20},90,${0.25 + 0.2 * Math.sin(time * 2 + i)})`;
      ctx.beginPath(); ctx.ellipse((x + W) % W, y, r * 2, r * 0.6, 0, 0, Math.PI * 2); ctx.fill();
    }
  } else {
    ctx.strokeStyle = "rgba(197,235,226,0.16)"; ctx.lineWidth = 1;
    for (let row = 0; row < 7; row++) {
      const y = y0 + 18 + row * 16;
      for (let x = -24; x < W; x += 74) {
        const shift = (time * (10 + row * 2) + x) % 74;
        ctx.beginPath(); ctx.moveTo(x + shift, y + Math.sin(x / 90 + time) * 2); ctx.lineTo(x + shift + 30, y + Math.sin(x / 90 + time + 0.3) * 2); ctx.stroke();
      }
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

const teamColor = (c: Character) => (c.team >= 0 ? TEAM_COLORS[c.team % 2] : c.color);

function drawCharacters(ctx: CanvasRenderingContext2D, chars: Character[], activeId: string | null, time: number, dt: number, mode: ModeDef) {
  const H = CONFIG.character.height;
  ctx.textAlign = "center";
  for (const c of chars) {
    if (!c.alive) { drawGrave(ctx, c); continue; }
    // Blasted soldiers tumble through the air; they right themselves on landing.
    let rot = tumble.get(c.id) ?? 0;
    if (!c.grounded && (Math.abs(c.kvx) > 60 || c.vy < -250)) rot += (c.kvx >= 0 ? 1 : -1) * dt * (6 + Math.abs(c.kvx) / 60);
    else rot *= Math.max(0, 1 - dt * 12);
    if (Math.abs(rot) > Math.PI * 2) rot %= Math.PI * 2;
    tumble.set(c.id, rot);
    drawSoldier(ctx, c, time, rot, teamColor(c));
    // health bar + name + class badge
    const bw = 36, f = Math.max(0, c.hp / c.maxHp), by = c.y - H - 22;
    ctx.fillStyle = "rgba(0,0,0,0.65)"; ctx.fillRect(c.x - bw / 2 - 1, by - 1, bw + 2, 6);
    ctx.fillStyle = f > 0.5 ? "#5ee06a" : f > 0.25 ? "#ffe14d" : "#e5484d"; ctx.fillRect(c.x - bw / 2, by, bw * f, 4);
    ctx.font = "bold 12px sans-serif";
    ctx.lineWidth = 3; ctx.strokeStyle = "rgba(0,0,0,0.65)"; ctx.fillStyle = mode.teams ? teamColor(c) : "#fff";
    const label = `${CLASSES[c.cls].emoji} ${c.name}`;
    ctx.strokeText(label, c.x, by - 5); ctx.fillText(label, c.x, by - 5);
    if (c.ultCharge >= 100) { ctx.fillStyle = `rgba(255,225,77,${0.6 + 0.4 * Math.sin(time * 6)})`; ctx.font = "bold 9px sans-serif"; ctx.fillText("ULT", c.x + bw / 2 + 12, by + 5); }
    if (c.jammed > 0) { ctx.fillStyle = "#53c7ff"; ctx.font = "bold 10px sans-serif"; ctx.fillText("⚡JAMMED", c.x, c.y + 18); }
    if (c.id === activeId) { // active marker
      const bob = Math.sin(time * 5) * 3;
      ctx.fillStyle = "#ffe14d"; ctx.strokeStyle = "rgba(0,0,0,0.5)"; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(c.x - 7, by - 30 + bob); ctx.lineTo(c.x + 7, by - 30 + bob); ctx.lineTo(c.x, by - 20 + bob); ctx.closePath(); ctx.fill(); ctx.stroke();
    }
  }
  ctx.textAlign = "start";
}

/** A soldier with class gear. Feet at (c.x, c.y). */
function drawSoldier(ctx: CanvasRenderingContext2D, c: Character, time: number, rot: number, color: string) {
  const d = CLASSES[c.cls], f = c.facing;
  const walking = c.grounded && c.moving;
  const leg = walking ? Math.sin(c.walkPhase * 0.35) * 5 : 0;
  const bob = c.grounded && !c.moving ? Math.sin(time * 3 + c.x) * 1 : 0;
  ctx.save();
  ctx.translate(c.x, c.y);
  if (c.grounded) { ctx.fillStyle = "rgba(0,0,0,0.25)"; ctx.beginPath(); ctx.ellipse(0, 0, 11, 2.5, 0, 0, Math.PI * 2); ctx.fill(); }
  if (rot) { ctx.translate(0, -18); ctx.rotate(rot); ctx.translate(0, 18); }
  // back gear (behind the body)
  ctx.save(); ctx.scale(f, 1);
  if (d.ult === "flame" || d.ult === "toxic") { // fuel / chem tanks
    ctx.fillStyle = d.ult === "flame" ? "#b23a1e" : "#6aa02c";
    ctx.beginPath(); ctx.roundRect(-14, -27 + bob, 6, 16, 3); ctx.fill();
    ctx.beginPath(); ctx.roundRect(-10, -26 + bob, 5, 14, 3); ctx.fill();
  } else if (d.ult === "emp" || d.ult === "drone") { // radio pack + antenna
    ctx.fillStyle = "#3a4048"; ctx.fillRect(-13, -26 + bob, 6, 14);
    ctx.strokeStyle = "#222"; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(-11, -26 + bob); ctx.lineTo(-14, -44 + bob + Math.sin(time * 4) * 1.5); ctx.stroke();
    ctx.fillStyle = "#e5484d"; ctx.fillRect(-15, -46 + bob, 2, 2);
  } else { ctx.fillStyle = "#4a4b41"; ctx.fillRect(-12, -25 + bob, 4, 11); }
  ctx.restore();
  // legs
  const legH = c.grounded ? 8 : 5;
  ctx.strokeStyle = "#282b2a"; ctx.lineWidth = 4; ctx.lineCap = "round";
  ctx.beginPath(); ctx.moveTo(-3, -7); ctx.lineTo(-5 + leg, -legH); ctx.moveTo(3, -7); ctx.lineTo(5 - leg, -legH); ctx.stroke();
  ctx.strokeStyle = "#3a332a"; ctx.lineWidth = 3;
  ctx.beginPath(); ctx.moveTo(-5 + leg, -legH); ctx.lineTo(-6 + leg, -1); ctx.moveTo(5 - leg, -legH); ctx.lineTo(4 - leg, -1); ctx.stroke();
  // body: team/player colour armour over class fatigues
  const armor = ctx.createLinearGradient(-9, -26, 9, -7);
  const ac = c.look?.color ? ARMOR_COLORS[c.look.color] : d.gear;
  armor.addColorStop(0, ac); armor.addColorStop(0.55, ac); armor.addColorStop(1, "#22261f");
  ctx.fillStyle = armor; ctx.strokeStyle = "rgba(15,20,18,0.85)"; ctx.lineWidth = 1.5;
  ctx.beginPath(); ctx.roundRect(-8, -26 + bob, 16, 19, 4); ctx.fill(); ctx.stroke();
  ctx.fillStyle = color; ctx.fillRect(-8, -21 + bob, 16, 5); // coloured band
  ctx.fillStyle = "rgba(0,0,0,0.25)"; ctx.fillRect(-2, -26 + bob, 4, 19);
  // head
  ctx.fillStyle = "#c69d75";
  ctx.beginPath(); ctx.arc(0, -30 + bob, 7, 0, Math.PI * 2); ctx.fill();
  ctx.save(); ctx.scale(f, 1);
  const hs = c.look?.helmet ?? 0;
  if (hs === 1) { ctx.fillStyle = "#7a1f2a"; ctx.beginPath(); ctx.ellipse(-1, -35 + bob, 8.5, 3.5, -0.2, 0, Math.PI * 2); ctx.fill(); ctx.fillStyle = "#e8b931"; ctx.fillRect(3, -36 + bob, 2, 2); }
  else if (hs === 2) { ctx.fillStyle = "#b03030"; ctx.fillRect(-7, -35 + bob, 14, 3); ctx.beginPath(); ctx.moveTo(-7, -34 + bob); ctx.lineTo(-13, -31 + bob + Math.sin(time * 6)); ctx.lineTo(-12, -35 + bob); ctx.fill(); }
  else if (hs === 3) { ctx.fillStyle = "#2c3238"; ctx.beginPath(); ctx.ellipse(0, -34 + bob, 8, 4.5, 0, Math.PI, Math.PI * 2); ctx.fill(); ctx.fillStyle = "#3fe06a"; ctx.fillRect(2, -36 + bob, 7, 3); }
  else if (hs === 4) { ctx.fillStyle = "#6b5a3a"; ctx.fillRect(-11, -35 + bob, 22, 2.5); ctx.beginPath(); ctx.ellipse(0, -37 + bob, 6.5, 3.5, 0, Math.PI, Math.PI * 2); ctx.fill(); }
  else if (hs === 5) { const gg = ctx.createLinearGradient(0, -40, 0, -32); gg.addColorStop(0, "#fff2a0"); gg.addColorStop(1, "#c9921a"); ctx.fillStyle = gg; ctx.beginPath(); ctx.ellipse(0, -34 + bob, 8, 5, 0, Math.PI, Math.PI * 2); ctx.fill(); ctx.fillRect(-8, -35 + bob, 16, 3); }
  if (hs === 0) switch (d.ult) {
    case "gunship": // flight helmet + visor
      ctx.fillStyle = "#59603e"; ctx.beginPath(); ctx.arc(0, -31 + bob, 8, Math.PI * 0.9, Math.PI * 2.1); ctx.fill();
      ctx.fillStyle = "#1c2b3a"; ctx.fillRect(1, -33 + bob, 7, 4);
      break;
    case "artillery": // boonie hat + binoculars
      ctx.fillStyle = "#6b5a3a"; ctx.fillRect(-10, -35 + bob, 20, 3); ctx.beginPath(); ctx.ellipse(0, -36 + bob, 7, 4, 0, Math.PI, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "#1f2220"; ctx.fillRect(4, -32 + bob, 6, 4);
      break;
    case "turret": // hard hat
      ctx.fillStyle = "#e8b931"; ctx.beginPath(); ctx.ellipse(0, -34 + bob, 8, 5, 0, Math.PI, Math.PI * 2); ctx.fill(); ctx.fillRect(-9, -35 + bob, 19, 2.5);
      ctx.fillStyle = "#252a27"; ctx.fillRect(2, -31 + bob, 6, 2);
      break;
    case "toxic": case "flame": // gas mask
      ctx.fillStyle = "#454a40"; ctx.beginPath(); ctx.ellipse(0, -34 + bob, 8, 4, 0, Math.PI, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "#2b2e2a"; ctx.beginPath(); ctx.arc(4, -29 + bob, 4, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = d.ult === "flame" ? "#ff9a2e" : "#a6e04f"; ctx.beginPath(); ctx.arc(4, -31 + bob, 1.6, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "#555"; ctx.fillRect(6, -28 + bob, 4, 3);
      break;
    case "emp": case "drone": // headset helmet
      ctx.fillStyle = "#3a4048"; ctx.beginPath(); ctx.ellipse(0, -34 + bob, 8, 4.5, 0, Math.PI, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "#222"; ctx.fillRect(-8, -32 + bob, 3, 6); ctx.strokeStyle = "#222"; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(-6, -27 + bob); ctx.lineTo(3, -27 + bob); ctx.stroke();
      ctx.fillStyle = "#252a27"; ctx.fillRect(2, -31 + bob, 6, 2);
      break;
    default: // combat helmet
      ctx.fillStyle = "#3a4152"; ctx.beginPath(); ctx.ellipse(0, -34 + bob, 8, 4.5, 0, Math.PI, Math.PI * 2); ctx.fill(); ctx.fillRect(-8, -35 + bob, 16, 3);
      ctx.fillStyle = "#252a27"; ctx.fillRect(2, -31 + bob, 6, 2);
  }
  // weapon (follows aim angle while aiming)
  const a = (Math.min(90, Math.max(-90, c.aimAngle)) * Math.PI) / 180;
  ctx.save(); ctx.translate(3, -20 + bob); ctx.rotate(-a * (c.turnActive ? 1 : 0.3));
  ctx.fillStyle = "#202522"; ctx.fillRect(0, -2, 15, 4); ctx.fillStyle = "#a9aa9b"; ctx.fillRect(13, -1.5, 3, 1.5);
  ctx.fillStyle = "#2c2f2a"; ctx.fillRect(2, 1, 3, 4);
  ctx.restore();
  if (d.ult === "cover") { // ballistic shield in front
    ctx.fillStyle = "#26334a"; ctx.strokeStyle = "#111"; ctx.lineWidth = 1.2;
    ctx.beginPath(); ctx.roundRect(8, -30 + bob, 6, 26, 2); ctx.fill(); ctx.stroke();
    ctx.fillStyle = "rgba(160,200,255,0.55)"; ctx.fillRect(9.5, -27 + bob, 3, 5);
    ctx.fillStyle = "#e5e5e5"; ctx.font = "bold 5px sans-serif"; ctx.save(); ctx.translate(11, -12 + bob); ctx.rotate(-Math.PI / 2); ctx.fillText("SHIELD", -9, 2); ctx.restore();
  }
  if (c.jetArmed) { // jetpack + flame
    ctx.fillStyle = "#555b61"; ctx.fillRect(-13, -27 + bob, 6, 13);
    if (!c.grounded) { ctx.globalCompositeOperation = "lighter"; ctx.fillStyle = "#ffb347"; ctx.beginPath(); ctx.ellipse(-10, -10 + bob, 3, 7 + Math.random() * 5, 0, 0, Math.PI * 2); ctx.fill(); ctx.globalCompositeOperation = "source-over"; }
  }
  ctx.restore();
  ctx.restore();
  if (c.grapple) { // rope
    ctx.strokeStyle = "#d8c8a0"; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(c.x, c.y - 22); ctx.lineTo(c.grapple.x, c.grapple.y); ctx.stroke();
    ctx.fillStyle = "#888"; ctx.beginPath(); ctx.arc(c.grapple.x, c.grapple.y, 3, 0, Math.PI * 2); ctx.fill();
  }
}

function drawProp(ctx: CanvasRenderingContext2D, p: Prop, time: number) {
  ctx.save(); ctx.translate(p.x, p.y);
  if (p.kind === "mine") {
    ctx.fillStyle = "#3a3f36"; ctx.beginPath(); ctx.ellipse(0, -2, 8, 3.5, 0, Math.PI, Math.PI * 2); ctx.fill(); ctx.fillRect(-8, -2, 16, 2);
    const armed = p.fuse >= 0;
    ctx.fillStyle = armed ? (Math.floor(time * 12) % 2 ? "#ff3b3b" : "#550") : Math.sin(time * 3) > 0.7 ? "#ff5050" : "#5a1c1c";
    ctx.beginPath(); ctx.arc(0, -5, 1.8, 0, Math.PI * 2); ctx.fill();
  } else if (p.kind === "barrel") {
    ctx.fillStyle = "#b8371f"; ctx.beginPath(); ctx.roundRect(-7, -20, 14, 20, 2); ctx.fill();
    ctx.fillStyle = "#7d2414"; ctx.fillRect(-7, -15, 14, 2); ctx.fillRect(-7, -6, 14, 2);
    ctx.fillStyle = "#ffd84d"; ctx.beginPath(); ctx.moveTo(0, -13); ctx.lineTo(3, -8); ctx.lineTo(-3, -8); ctx.fill();
    if (p.fuse >= 0) { ctx.globalCompositeOperation = "lighter"; ctx.fillStyle = "#ff8a3d"; ctx.beginPath(); ctx.arc(0, -22, 4 + Math.random() * 3, 0, Math.PI * 2); ctx.fill(); ctx.globalCompositeOperation = "source-over"; }
  } else {
    if (!p.landed) { // parachute
      ctx.strokeStyle = "rgba(240,240,240,0.8)"; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(-8, -14); ctx.lineTo(-16, -40); ctx.moveTo(8, -14); ctx.lineTo(16, -40); ctx.stroke();
      ctx.fillStyle = "#e8e2d0"; ctx.beginPath(); ctx.ellipse(0, -42, 22, 10, 0, Math.PI, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "#e5484d"; ctx.beginPath(); ctx.ellipse(0, -42, 8, 10, 0, Math.PI, Math.PI * 2); ctx.fill();
    }
    const col = p.crate === "health" ? "#e8e8e8" : p.crate === "ult" ? "#8b5cf6" : p.crate === "utility" ? "#3e7bfa" : "#7a6a3a";
    ctx.fillStyle = col; ctx.strokeStyle = "rgba(0,0,0,0.5)"; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.roundRect(-8, -15, 16, 15, 2); ctx.fill(); ctx.stroke();
    ctx.font = "10px sans-serif"; ctx.textAlign = "center";
    ctx.fillText(p.crate === "health" ? "➕" : p.crate === "ult" ? "⭐" : p.crate === "utility" ? "🚀" : "💥", 0, -4);
    ctx.textAlign = "start";
  }
  ctx.restore();
}

function drawBubble(ctx: CanvasRenderingContext2D, c: Character, text: string, age: number) {
  if (age > 3) return;
  const a = Math.min(1, (3 - age) * 2), pop = age < 0.15 ? 0.5 + age / 0.3 : 1;
  ctx.save(); ctx.globalAlpha = a; ctx.translate(c.x, c.y - 74); ctx.scale(pop, pop);
  ctx.font = "bold 12px system-ui, sans-serif"; ctx.textAlign = "center";
  const w = ctx.measureText(text).width + 16;
  ctx.fillStyle = "rgba(255,255,255,0.95)"; ctx.strokeStyle = "rgba(0,0,0,0.4)"; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.roundRect(-w / 2, -14, w, 22, 10); ctx.fill(); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(-5, 8); ctx.lineTo(0, 15); ctx.lineTo(5, 8); ctx.fill();
  ctx.fillStyle = "#1b1b1b"; ctx.fillText(text, 0, 2);
  ctx.restore();
}

/** Night: darkness everywhere except light pools (soldiers, blasts, fire, flares, lava). Drawn on an offscreen layer. */
let nightCv: HTMLCanvasElement | null = null;
function drawNight(ctx: CanvasRenderingContext2D, s: RenderState) {
  const cam = s.camera, W = Math.ceil(cam.viewW), H = Math.ceil(cam.viewH);
  nightCv ??= document.createElement("canvas");
  if (nightCv.width !== W || nightCv.height !== H) { nightCv.width = W; nightCv.height = H; }
  const n = nightCv.getContext("2d")!;
  n.globalCompositeOperation = "source-over"; n.clearRect(0, 0, W, H);
  n.fillStyle = "rgba(4,8,24,0.72)"; n.fillRect(0, 0, W, H);
  n.globalCompositeOperation = "destination-out";
  const hole = (wx: number, wy: number, r: number, k = 1) => {
    const p = cam.worldToScreen(wx, wy), rr = r * cam.zoom;
    const g = n.createRadialGradient(p.x, p.y, 0, p.x, p.y, rr); g.addColorStop(0, `rgba(0,0,0,${k})`); g.addColorStop(1, "rgba(0,0,0,0)");
    n.fillStyle = g; n.beginPath(); n.arc(p.x, p.y, rr, 0, Math.PI * 2); n.fill();
  };
  for (const c of s.characters) if (c.alive) hole(c.x, c.y - 20, c.id === s.activeId ? 190 : 120);
  for (const m of s.impacts) if (m.radius) hole(m.x, m.y, 260, Math.max(0, 1 - m.age));
  for (const z of s.zones) if (z.kind === "fire") hole(z.x, z.y, z.r * 1.6, 0.9);
  for (const p of s.projectiles) if (p.alive) hole(p.x, p.y, 80, 0.8);
  for (const p of s.props) if (p.kind === "crate") hole(p.x, p.y - 8, 50, 0.6);
  if (s.background.theme.id === "volcanic") for (let x = 0; x < s.terrain.width; x += 200) hole(x, s.terrain.waterLevel, 220, 0.7);
  ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0);
  const dpr = ctx.canvas.width / Math.max(1, cam.viewW);
  ctx.drawImage(nightCv, 0, 0, W, H, 0, 0, W * dpr, H * dpr);
  ctx.restore();
}

/** Dead characters stay as a gravestone (physics keeps them on the ground). */
function drawGrave(ctx: CanvasRenderingContext2D, c: Character) {
  ctx.save();
  ctx.translate(c.x, c.y);
  ctx.fillStyle = "#8d939c"; ctx.strokeStyle = "#3d4048"; ctx.lineWidth = 2;
  const gs = c.look?.grave ?? 0;
  if (gs === 1) { ctx.fillRect(-2, -26, 4, 26); ctx.fillRect(-8, -20, 16, 4); ctx.strokeRect(-2, -26, 4, 26); }
  else if (gs === 2) { ctx.fillStyle = "#3a3f36"; ctx.fillRect(-1.5, -26, 3, 26); ctx.fillStyle = "#55663f"; ctx.beginPath(); ctx.ellipse(0, -27, 8, 4.5, 0, Math.PI, Math.PI * 2); ctx.fill(); }
  else if (gs === 3) { ctx.fillStyle = "#cfd2d6"; ctx.fillRect(-1, -32, 2, 32); ctx.fillStyle = c.color; ctx.beginPath(); ctx.moveTo(1, -32); ctx.lineTo(16, -27); ctx.lineTo(1, -22); ctx.fill(); }
  else {
    ctx.beginPath(); ctx.moveTo(-9, 0); ctx.lineTo(-9, -16); ctx.arc(0, -16, 9, Math.PI, 0); ctx.lineTo(9, 0); ctx.closePath(); ctx.fill(); ctx.stroke();
    ctx.fillStyle = "#3d4048"; ctx.font = "bold 8px sans-serif"; ctx.textAlign = "center"; ctx.fillText("RIP", 0, -13);
  }
  ctx.restore();
  ctx.textAlign = "center";
  ctx.font = "bold 11px sans-serif"; ctx.lineWidth = 3; ctx.strokeStyle = "rgba(0,0,0,0.6)"; ctx.fillStyle = "rgba(255,255,255,0.7)";
  ctx.strokeText(c.name, c.x, c.y - 30); ctx.fillText(c.name, c.x, c.y - 30);
}

function drawZoneBase(ctx: CanvasRenderingContext2D, z: Zone, time: number) {
  const g = ctx.createRadialGradient(z.x, z.y, 0, z.x, z.y, z.r);
  if (z.kind === "fire") { g.addColorStop(0, `rgba(255,140,40,${0.28 + 0.06 * Math.sin(time * 9)})`); g.addColorStop(1, "rgba(255,80,20,0)"); }
  else { g.addColorStop(0, "rgba(140,210,60,0.32)"); g.addColorStop(1, "rgba(120,190,40,0)"); }
  ctx.fillStyle = g; ctx.beginPath(); ctx.arc(z.x, z.y, z.r, 0, Math.PI * 2); ctx.fill();
}

function drawTurret(ctx: CanvasRenderingContext2D, t: Turret, chars: readonly Character[], time: number) {
  const owner = chars.find((c) => c.id === t.owner);
  ctx.save(); ctx.translate(t.x, t.y);
  ctx.strokeStyle = "#2a2d2a"; ctx.lineWidth = 2.5;
  ctx.beginPath(); ctx.moveTo(0, -10); ctx.lineTo(-9, 0); ctx.moveTo(0, -10); ctx.lineTo(9, 0); ctx.moveTo(0, -10); ctx.lineTo(0, 0); ctx.stroke();
  ctx.fillStyle = "#59603e"; ctx.beginPath(); ctx.roundRect(-8, -20, 16, 10, 3); ctx.fill();
  ctx.fillStyle = owner ? teamColor(owner) : "#999"; ctx.fillRect(-8, -14, 16, 2);
  ctx.fillStyle = "#1f2220"; ctx.fillRect(t.facing > 0 ? 6 : -20, -18, 14, 3);
  ctx.fillStyle = Math.sin(time * 5) > 0 ? "#ff4d4d" : "#661f1f"; ctx.beginPath(); ctx.arc(0, -22, 1.8, 0, Math.PI * 2); ctx.fill();
  ctx.restore();
  ctx.fillStyle = "rgba(0,0,0,0.6)"; ctx.fillRect(t.x - 11, t.y - 30, 22, 4);
  ctx.fillStyle = "#5ee06a"; ctx.fillRect(t.x - 10, t.y - 29, 20 * Math.max(0, t.hp / CONFIG.ult.turret.hp), 2);
}

function drawFloater(ctx: CanvasRenderingContext2D, f: Floater) {
  const k = Math.min(1, f.age / 1.4);
  ctx.globalAlpha = 1 - k * k;
  const pop = 1 + Math.max(0, 0.6 - f.age * 4);
  ctx.font = `900 ${Math.round(20 * pop)}px sans-serif`; ctx.textAlign = "center"; ctx.lineWidth = 5; ctx.strokeStyle = "rgba(0,0,0,0.8)"; ctx.fillStyle = f.color;
  const y = f.y - 20 - k * 44;
  ctx.strokeText(f.text, f.x, y); ctx.fillText(f.text, f.x, y);
  ctx.globalAlpha = 1; ctx.textAlign = "start";
}



function drawGameOver(ctx: CanvasRenderingContext2D, cam: Camera, s: RenderState) {
  const w = s.winnerId ? s.characters.find((c) => c.id === s.winnerId) : null;
  ctx.fillStyle = "rgba(0,0,0,0.55)"; ctx.fillRect(0, 0, cam.viewW, cam.viewH);
  ctx.textAlign = "center";
  let title = "Draw!", color = "#fff";
  if (s.winnerTeam >= 0) { title = `${TEAM_NAMES[s.winnerTeam % 2]} squad wins!`; color = TEAM_COLORS[s.winnerTeam % 2]; }
  else if (w) { title = `${CLASSES[w.cls].emoji} ${w.name} wins!`; color = w.color; }
  ctx.fillStyle = color; ctx.font = "900 46px sans-serif"; ctx.lineWidth = 6; ctx.strokeStyle = "rgba(0,0,0,0.6)";
  ctx.strokeText(title, cam.viewW / 2, cam.viewH / 2 - 6); ctx.fillText(title, cam.viewW / 2, cam.viewH / 2 - 6);
  ctx.fillStyle = "#fff"; ctx.font = "16px sans-serif";
  ctx.fillText(s.banner ?? "Match over", cam.viewW / 2, cam.viewH / 2 + 28);
  if (w) { ctx.font = "italic 18px sans-serif"; ctx.fillStyle = "#ffd84d"; ctx.fillText(`“${VICTORY_LINES[w.look?.line ?? 0]}”`, cam.viewW / 2, cam.viewH / 2 + 56); }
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


function drawGhost(ctx: CanvasRenderingContext2D, g: Ghost) {
  if (g.pts.length < 2) return;
  ctx.save();
  ctx.strokeStyle = "rgba(255,255,255,0.38)"; ctx.lineWidth = 2; ctx.setLineDash([7, 6]);
  ctx.beginPath(); g.pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y))); ctx.stroke();
  ctx.setLineDash([]);
  const h = g.hit ?? g.pts[g.pts.length - 1];
  ctx.strokeStyle = "rgba(255,90,90,0.85)"; ctx.lineWidth = 3;
  ctx.beginPath(); ctx.moveTo(h.x - 8, h.y - 8); ctx.lineTo(h.x + 8, h.y + 8); ctx.moveTo(h.x + 8, h.y - 8); ctx.lineTo(h.x - 8, h.y + 8); ctx.stroke();
  ctx.font = "bold 12px system-ui, sans-serif"; ctx.textAlign = "center"; ctx.lineWidth = 3; ctx.strokeStyle = "rgba(0,0,0,0.7)"; ctx.fillStyle = "rgba(255,255,255,0.9)";
  const label = `last: ${Math.round(g.angle)}° · ${Math.round(g.power)}%`;
  ctx.strokeText(label, h.x, h.y - 14); ctx.fillText(label, h.x, h.y - 14);
  ctx.restore();
}

/** Dotted opening segment of the predicted path. Uses the same physics as the real shot (core/ballistics.ts). */
function drawPreview(ctx: CanvasRenderingContext2D, tr: Trajectory, fraction: number) {
  const spacing = CONFIG.preview.dotSpacing;
  const visibleEnd = Math.min(tr.points.length, Math.max(2, Math.ceil(tr.points.length * fraction)));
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





function drawBanner(ctx: CanvasRenderingContext2D, cam: Camera, text: string, top = 14) {
  ctx.font = "bold 14px sans-serif"; ctx.textAlign = "center";
  const w = ctx.measureText(text).width + 28;
  ctx.fillStyle = "rgba(0,0,0,0.6)";
  ctx.beginPath(); ctx.roundRect((cam.viewW - w) / 2, top, w, 32, 8); ctx.fill();
  ctx.fillStyle = "#fff"; ctx.fillText(text, cam.viewW / 2, top + 21);
  ctx.textAlign = "start";
}

/** Debris chunks, smoke, fire, sparks, droplets, gas. Cosmetic only. */
function drawParticles(ctx: CanvasRenderingContext2D, fx: Fx) {
  for (const p of fx.particles) {
    const k = p.age / p.life, a = 1 - k;
    if (p.kind === "smoke" || p.kind === "gas") {
      ctx.fillStyle = p.color; ctx.globalAlpha = a * (p.kind === "gas" ? 0.28 : 0.5) * Math.min(1, p.age * 6);
      ctx.beginPath(); ctx.arc(p.x, p.y, p.size * (0.6 + k * 1.2), 0, Math.PI * 2); ctx.fill();
    } else if (p.kind === "debris") {
      ctx.fillStyle = p.color; ctx.globalAlpha = Math.min(1, a * 2);
      ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.rot); ctx.fillRect(-p.size / 2, -p.size / 2, p.size, p.size * 0.7); ctx.restore();
    } else if (p.kind === "fire") {
      ctx.globalCompositeOperation = "lighter";
      ctx.fillStyle = p.color; ctx.globalAlpha = a * 0.85;
      ctx.beginPath(); ctx.arc(p.x, p.y, p.size * (1.1 - k * 0.7), 0, Math.PI * 2); ctx.fill();
      ctx.globalCompositeOperation = "source-over";
    } else {
      ctx.fillStyle = p.color; ctx.globalAlpha = a;
      ctx.beginPath(); ctx.arc(p.x, p.y, p.size * (0.5 + a * 0.5), 0, Math.PI * 2); ctx.fill();
    }
  }
  ctx.globalAlpha = 1;
}

/** Rings, tracers, EMP arcs, helicopters and comic words (world space, drawn above the water). */
function drawFxOverlay(ctx: CanvasRenderingContext2D, fx: Fx, time: number) {
  for (const r of fx.rings) {
    const k = r.age / r.life;
    ctx.strokeStyle = `rgba(${r.color},${(1 - k) * 0.8})`; ctx.lineWidth = r.width * (1 - k) + 1;
    ctx.beginPath(); ctx.arc(r.x, r.y, r.r * (0.2 + 0.8 * Math.sqrt(k)), 0, Math.PI * 2); ctx.stroke();
  }
  for (const t of fx.tracers) {
    const k = t.age / 0.25;
    ctx.strokeStyle = `rgba(255,230,120,${1 - k})`; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(t.x, t.y); ctx.lineTo(t.x2, t.y2); ctx.stroke();
  }
  for (const b of fx.bolts) {
    ctx.strokeStyle = `rgba(170,230,255,${1 - b.age / 0.35})`; ctx.lineWidth = 2;
    ctx.beginPath(); b.pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y))); ctx.stroke();
  }
  for (const f of fx.flybys) drawHeli(ctx, f.x, f.y + Math.sin(f.age * 3) * 6, f.dir, time);
  for (const w of fx.words) {
    const k = w.age / w.life, pop = w.age < 0.12 ? 0.4 + (w.age / 0.12) * 0.9 : 1.3 - Math.min(0.3, (w.age - 0.12) * 1.5);
    ctx.save(); ctx.translate(w.x, w.y - k * 30); ctx.rotate(w.tilt); ctx.scale(pop, pop);
    ctx.globalAlpha = Math.min(1, (1 - k) * 2.5);
    ctx.font = `900 ${w.size}px Impact, "Arial Black", sans-serif`; ctx.textAlign = "center";
    ctx.lineWidth = 7; ctx.strokeStyle = "#2a1408"; ctx.strokeText(w.text, 0, 0);
    ctx.fillStyle = w.color; ctx.fillText(w.text, 0, 0);
    ctx.restore();
  }
  ctx.globalAlpha = 1; ctx.textAlign = "start";
}

function drawHeli(ctx: CanvasRenderingContext2D, x: number, y: number, dir: number, time: number) {
  ctx.save(); ctx.translate(x, y); ctx.scale(dir * 1.4, 1.4); ctx.rotate(0.12);
  ctx.fillStyle = "#3c4434";
  ctx.beginPath(); ctx.ellipse(0, 0, 30, 11, 0, 0, Math.PI * 2); ctx.fill();
  ctx.fillRect(-62, -4, 36, 5);
  ctx.beginPath(); ctx.moveTo(-62, -4); ctx.lineTo(-68, -16); ctx.lineTo(-58, -4); ctx.fill();
  ctx.fillStyle = "rgba(150,200,230,0.8)"; ctx.beginPath(); ctx.ellipse(16, -2, 10, 6, 0, -Math.PI / 2, Math.PI / 2); ctx.fill();
  ctx.fillStyle = "#2a2f26"; ctx.fillRect(-10, 10, 26, 2); ctx.fillRect(-4, 8, 2, 4); ctx.fillRect(10, 8, 2, 4);
  ctx.fillRect(-2, -16, 4, 6);
  const sw = Math.abs(Math.sin(time * 40)) * 44 + 8;
  ctx.fillStyle = "rgba(30,30,30,0.6)"; ctx.fillRect(-sw, -17, sw * 2, 2.5);
  ctx.save(); ctx.translate(-66, -10); ctx.rotate(time * 40); ctx.fillRect(-9, -1, 18, 2); ctx.restore();
  ctx.fillStyle = "#59603e"; ctx.fillRect(-4, 6, 14, 4); // rocket pod
  ctx.restore();
}

/** Shell / rocket / drone / canister with its trail; oriented along its flight. */
function drawProjectile(ctx: CanvasRenderingContext2D, p: Projectile, time: number) {
  const tr = p.trail, w = WEAPONS[p.weaponId];
  const trailCol = p.weaponId === "flare" ? "255,90,80" : p.weaponId === "toxin" ? "160,230,90" : p.weaponId === "emp" ? "120,210,255" : p.weaponId === "napalm" ? "255,160,60" : "255,255,255";
  for (let i = 1; i < tr.length; i++) {
    ctx.strokeStyle = `rgba(${trailCol},${(i / tr.length) * 0.6})`;
    ctx.lineWidth = 1 + (i / tr.length) * 3;
    ctx.beginPath(); ctx.moveTo(tr[i - 1].x, tr[i - 1].y); ctx.lineTo(tr[i].x, tr[i].y); ctx.stroke();
  }
  if (!p.alive) return;
  const ang = Math.atan2(p.ball.vy, p.ball.vx);
  ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(ang);
  if (p.weaponId === "drone") {
    ctx.rotate(-ang);
    ctx.fillStyle = "#2c333a"; ctx.fillRect(-9, -2, 18, 4); ctx.beginPath(); ctx.arc(0, 0, 4, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = "rgba(40,40,40,0.55)";
    for (const dx of [-10, 10]) { const sw = Math.abs(Math.sin(time * 50 + dx)) * 7 + 2; ctx.fillRect(dx - sw, -5, sw * 2, 1.5); }
    ctx.fillStyle = Math.sin(time * 12) > 0 ? "#ff4d4d" : "#4dff6a"; ctx.fillRect(-1, 3, 2, 2);
  } else if (p.weaponId === "rocket") {
    ctx.fillStyle = "#cfd2cf"; ctx.fillRect(-9, -2, 14, 4); ctx.beginPath(); ctx.moveTo(5, -2); ctx.lineTo(10, 0); ctx.lineTo(5, 2); ctx.fill();
    ctx.globalCompositeOperation = "lighter"; ctx.fillStyle = "#ffb347"; ctx.beginPath(); ctx.ellipse(-13, 0, 5 + Math.random() * 3, 2.5, 0, 0, Math.PI * 2); ctx.fill(); ctx.globalCompositeOperation = "source-over";
  } else if (w.bounce) {
    ctx.fillStyle = w.color; ctx.strokeStyle = "#1f2a1a"; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.arc(0, 0, w.radius + 1.5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    const left = Math.max(0, w.bounce.fuse - p.age); // lit fuse: blinks faster as it burns down
    if (Math.floor(p.age * (4 + 10 * (1 - left / w.bounce.fuse))) % 2 === 0) { ctx.fillStyle = "#ff5c5c"; ctx.beginPath(); ctx.arc(0, -w.radius - 3, 2.5, 0, Math.PI * 2); ctx.fill(); }
  } else {
    const L = w.radius * 3.2, R = w.radius + 1;
    ctx.fillStyle = w.color; ctx.strokeStyle = "rgba(0,0,0,0.6)"; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(-L / 2, -R); ctx.lineTo(L / 4, -R); ctx.quadraticCurveTo(L / 2 + R, 0, L / 4, R); ctx.lineTo(-L / 2, R); ctx.closePath(); ctx.fill(); ctx.stroke();
    ctx.fillStyle = "#c9a227"; ctx.fillRect(-L / 2 + 1, -R, 2, R * 2);
    if (p.weaponId === "flare" || p.weaponId === "emp" || p.weaponId === "napalm" || p.weaponId === "toxin") {
      ctx.globalCompositeOperation = "lighter"; ctx.fillStyle = `rgba(${trailCol},0.6)`; ctx.beginPath(); ctx.arc(0, 0, R * 2.5, 0, Math.PI * 2); ctx.fill(); ctx.globalCompositeOperation = "source-over";
    }
  }
  ctx.restore();
}

/** Short-lived glow at an explosion centre (most of the show is in Fx). */
function drawImpact(ctx: CanvasRenderingContext2D, m: ImpactMark) {
  if (!m.radius) return;
  const k = m.age / CONFIG.explosion.fxDuration;
  if (k >= 1) return;
  const r = m.radius * (0.7 + 1.1 * Math.sqrt(k)), a = 1 - k;
  const g = ctx.createRadialGradient(m.x, m.y, 0, m.x, m.y, r);
  g.addColorStop(0, `rgba(255,255,230,${a})`); g.addColorStop(0.35, `rgba(255,200,80,${a * 0.9})`); g.addColorStop(0.7, `rgba(240,90,20,${a * 0.6})`); g.addColorStop(1, "rgba(120,30,10,0)");
  ctx.globalCompositeOperation = "lighter";
  ctx.fillStyle = g; ctx.beginPath(); ctx.arc(m.x, m.y, r, 0, Math.PI * 2); ctx.fill();
  ctx.globalCompositeOperation = "source-over";
}

