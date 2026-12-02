import { CONFIG } from "../config";
import type { Camera } from "./camera";
import { aimOrigin, worldAngleDeg } from "./aim";
import type { Character } from "./character";
import { CLASSES } from "./classes";
import type { MapTheme } from "./maps";
import type { MatchPhase } from "./match";
import { TEAM_COLORS, TEAM_NAMES, type ModeDef } from "./modes";
import type { Projectile } from "./projectile";
import type { Terrain } from "./terrain";
import { WEAPON_ORDER, WEAPONS } from "./weapons";
import { EMOTES } from "./social";

/**
 * Screen-space in-game UI: command dock (weapons, ultimate, angle dial, power / move bars, FIRE), turn banner with a countdown
 * ring, squad scoreboard, minimap, wind gauge, kill feed, controls overlay, and the world-space crosshair.
 * Click targets (dock slots, FIRE, minimap) are exported so ui/Battlefield hit-tests exactly what is drawn.
 */

export interface FeedItem { text: string; color: string; age: number }

export interface HudState {
  camera: Camera;
  time: number;
  characters: readonly Character[];
  active: Character | null;
  controlling: boolean;
  mode: ModeDef;
  phase: MatchPhase;
  timeLeft: number;
  wind: number;
  windNext: number | null;
  terrain: Terrain;
  theme: MapTheme;
  projectiles: readonly Projectile[];
  charging: boolean;
  feed: readonly FeedItem[];
  showHelp: boolean;
  emoteWheel: boolean;
  sudden: boolean;
  /** Global HUD scale (small screens). */
  ui?: number;
}

const FONT = "system-ui, -apple-system, Segoe UI, sans-serif";
const font = (px: number, weight = 600) => `${weight} ${px}px ${FONT}`;
const teamColor = (c: Character) => (c.team >= 0 ? TEAM_COLORS[c.team % 2] : c.color);
const hpColor = (f: number) => (f > 0.5 ? "#5ee06a" : f > 0.25 ? "#ffd84d" : "#ff5a5f");

function glass(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r = 12, alpha = 0.62) {
  const g = ctx.createLinearGradient(0, y, 0, y + h);
  g.addColorStop(0, `rgba(28,34,30,${alpha})`); g.addColorStop(1, `rgba(10,13,11,${alpha + 0.12})`);
  ctx.fillStyle = g;
  ctx.beginPath(); ctx.roundRect(x, y, w, h, r); ctx.fill();
  ctx.strokeStyle = "rgba(255,255,255,0.10)"; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.roundRect(x + 0.5, y + 0.5, w - 1, h - 1, r); ctx.stroke();
}
function text(ctx: CanvasRenderingContext2D, s: string, x: number, y: number, px: number, color = "#fff", align: CanvasTextAlign = "left", weight = 600) {
  ctx.font = font(px, weight); ctx.textAlign = align; ctx.fillStyle = color; ctx.fillText(s, x, y);
}

/* ---------------- layout (shared with the click handlers) ---------------- */

export const WEAPON_SLOTS = WEAPON_ORDER.length + 1;
export function dockLayout(cam: Camera) {
  const W = Math.min(cam.viewW - 24, 700), H = 122, x = (cam.viewW - W) / 2, y = cam.viewH - H - 10;
  const fire = { x: x + W - 106, y: y + 12, w: 94, h: H - 24 };
  const area = W - 24 - 112, slotW = (area - 4 * 6) / 5;
  const slots = Array.from({ length: WEAPON_SLOTS }, (_, i) => ({ x: x + 12 + i * (slotW + 6), y: y + 10, w: slotW, h: 46 }));
  const bars = { x: x + 84, w: area - 72 };
  return { x, y, w: W, h: H, fire, slots, dial: { cx: x + 44, cy: y + 90, r: 24 }, power: { ...bars, y: y + 68, h: 14 }, move: { ...bars, y: y + 98, h: 8 } };
}
export const weaponSlotRect = (cam: Camera, i: number) => dockLayout(cam).slots[i];
export const fireButtonRect = (cam: Camera) => dockLayout(cam).fire;
/** Utility buttons (0 = jetpack, 1 = grapple), right end of the dock's move row. */
export const utilRect = (cam: Camera, i: number) => { const L = dockLayout(cam); return { x: L.move.x + L.move.w - 136 + i * 70, y: L.move.y - 16, w: 66, h: 22 }; };
/** Emote wheel slots (centre of the screen). */
export const emoteRect = (cam: Camera, i: number) => {
  const a = (i / EMOTES.length) * Math.PI * 2 - Math.PI / 2, R = 130, w = 132, h = 34;
  return { x: cam.viewW / 2 + Math.cos(a) * R - w / 2, y: cam.viewH / 2 + Math.sin(a) * R - h / 2, w, h };
};
export const minimapRect = (cam: Camera) => ({ x: cam.viewW - 232, y: 46, w: 220, h: 66 });

/* ---------------- dock ---------------- */

function weaponIcon(ctx: CanvasRenderingContext2D, id: string, x: number, y: number, color: string) {
  ctx.save(); ctx.translate(x, y);
  if (id === "grenade") {
    ctx.fillStyle = color; ctx.beginPath(); ctx.arc(0, 1, 6, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = "#333"; ctx.fillRect(-2, -7, 4, 3); ctx.strokeStyle = "#ccc"; ctx.lineWidth = 1; ctx.beginPath(); ctx.arc(4, -6, 2.5, 0, Math.PI * 2); ctx.stroke();
  } else {
    const L = id === "heavy" ? 18 : id === "mini" ? 10 : 14, R = id === "heavy" ? 5 : id === "mini" ? 2.5 : 3.8;
    ctx.rotate(-0.6);
    ctx.fillStyle = color; ctx.beginPath(); ctx.moveTo(-L / 2, -R); ctx.lineTo(L / 4, -R); ctx.quadraticCurveTo(L / 2 + R, 0, L / 4, R); ctx.lineTo(-L / 2, R); ctx.closePath(); ctx.fill();
    ctx.fillStyle = "#c9a227"; ctx.fillRect(-L / 2 + 1, -R, 2, R * 2);
  }
  ctx.restore();
}

function drawDock(ctx: CanvasRenderingContext2D, s: HudState, c: Character) {
  const L = dockLayout(s.camera), locked = !c.canAct, d = CLASSES[c.cls];
  glass(ctx, L.x, L.y, L.w, L.h, 16, 0.7);
  // weapon slots
  WEAPON_ORDER.forEach((id, i) => {
    const r = L.slots[i], w = WEAPONS[id], left = c.ammo[id], empty = left === 0, sel = c.weapon === id && !c.ultArmed;
    ctx.fillStyle = sel ? "rgba(255,216,77,0.92)" : empty ? "rgba(255,255,255,0.03)" : "rgba(255,255,255,0.07)";
    ctx.beginPath(); ctx.roundRect(r.x, r.y, r.w, r.h, 10); ctx.fill();
    weaponIcon(ctx, id, r.x + 18, r.y + r.h / 2, empty ? "#666" : sel ? "#2b2b2b" : w.color === "#2b2b3a" ? "#9aa0b4" : w.color);
    const fg = sel ? "#1b1b1b" : empty ? "#777" : "#fff";
    text(ctx, w.name, r.x + 34, r.y + 20, 13, fg, "left", 700);
    text(ctx, left < 0 ? "∞" : `×${left}`, r.x + 34, r.y + 36, 12, sel ? "#3a3a3a" : "#b9c2b0");
    ctx.fillStyle = sel ? "rgba(0,0,0,0.25)" : "rgba(255,255,255,0.12)"; ctx.beginPath(); ctx.roundRect(r.x + r.w - 18, r.y + 5, 13, 13, 4); ctx.fill();
    text(ctx, String(i + 1), r.x + r.w - 11.5, r.y + 15, 10, fg, "center", 700);
  });
  // ultimate slot
  const r = L.slots[WEAPON_ORDER.length], ready = c.ultCharge >= 100 && c.jammed === 0;
  const ug = ctx.createLinearGradient(r.x, 0, r.x + r.w, 0);
  ug.addColorStop(0, c.ultArmed ? "rgba(139,92,246,0.95)" : "rgba(80,50,140,0.55)"); ug.addColorStop(1, c.ultArmed ? "rgba(190,120,255,0.95)" : "rgba(50,30,90,0.55)");
  ctx.fillStyle = ug; ctx.beginPath(); ctx.roundRect(r.x, r.y, r.w, r.h, 10); ctx.fill();
  ctx.save(); ctx.beginPath(); ctx.roundRect(r.x, r.y, r.w, r.h, 10); ctx.clip();
  ctx.fillStyle = "rgba(199,155,255,0.35)"; ctx.fillRect(r.x, r.y + r.h * (1 - c.ultCharge / 100), r.w, r.h * (c.ultCharge / 100));
  ctx.restore();
  if (ready) { ctx.strokeStyle = `rgba(255,216,77,${0.55 + 0.45 * Math.sin(s.time * 7)})`; ctx.lineWidth = 2.5; ctx.beginPath(); ctx.roundRect(r.x, r.y, r.w, r.h, 10); ctx.stroke(); }
  ctx.font = font(18); ctx.textAlign = "left"; ctx.fillText(d.emoji, r.x + 8, r.y + 29);
  text(ctx, d.ultName, r.x + 34, r.y + 19, 11.5, "#fff", "left", 700);
  text(ctx, c.jammed ? "⚡ JAMMED" : ready ? (d.shot ? (c.ultArmed ? "ARMED · fire!" : "READY · U") : "READY · U") : `${Math.floor(c.ultCharge)}%`, r.x + 34, r.y + 35, 11, ready ? "#ffd84d" : "#d7c8ff", "left", 700);

  // angle dial
  const { cx, cy, r: R } = L.dial, wa = (worldAngleDeg(c) * Math.PI) / 180;
  ctx.fillStyle = "rgba(255,255,255,0.06)"; ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = "rgba(255,255,255,0.18)"; ctx.lineWidth = 1;
  for (let k = 0; k < 12; k++) { const a = (k / 12) * Math.PI * 2; ctx.beginPath(); ctx.moveTo(cx + Math.cos(a) * (R - 4), cy - Math.sin(a) * (R - 4)); ctx.lineTo(cx + Math.cos(a) * R, cy - Math.sin(a) * R); ctx.stroke(); }
  ctx.strokeStyle = c.ultArmed ? "#c79bff" : "#ffd84d"; ctx.lineWidth = 3; ctx.lineCap = "round";
  ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + Math.cos(wa) * (R - 3), cy - Math.sin(wa) * (R - 3)); ctx.stroke(); ctx.lineCap = "butt";
  ctx.fillStyle = "#fff"; ctx.beginPath(); ctx.arc(cx, cy, 2.5, 0, Math.PI * 2); ctx.fill();
  text(ctx, `${Math.round(c.aimAngle)}°`, cx + R + 8, L.power.y - 4, 11, "#cfd8c4", "left", 700);

  // power bar
  const P = L.power, pf = c.power / 100;
  text(ctx, s.charging ? "CHARGING…" : "POWER", P.x + 40, P.y - 4, 11, s.charging ? "#ffd84d" : "#cfd8c4", "left", 700);
  text(ctx, `${Math.round(c.power)}%`, P.x + P.w, P.y - 4, 12, "#fff", "right", 800);
  ctx.fillStyle = "rgba(255,255,255,0.12)"; ctx.beginPath(); ctx.roundRect(P.x, P.y, P.w, P.h, 7); ctx.fill();
  const pg = ctx.createLinearGradient(P.x, 0, P.x + P.w, 0);
  pg.addColorStop(0, "#4cd964"); pg.addColorStop(0.55, "#ffd84d"); pg.addColorStop(1, "#ff4d4f");
  ctx.fillStyle = locked ? "#667" : pg; ctx.beginPath(); ctx.roundRect(P.x, P.y, Math.max(7, P.w * pf), P.h, 7); ctx.fill();
  if (s.charging) { ctx.fillStyle = `rgba(255,255,255,${0.25 + 0.25 * Math.sin(s.time * 20)})`; ctx.beginPath(); ctx.roundRect(P.x, P.y, P.w * pf, P.h, 7); ctx.fill(); }
  ctx.strokeStyle = "rgba(0,0,0,0.35)"; for (let k = 1; k < 10; k++) { ctx.beginPath(); ctx.moveTo(P.x + (P.w * k) / 10, P.y + 2); ctx.lineTo(P.x + (P.w * k) / 10, P.y + P.h - 2); ctx.stroke(); }

  // move bar
  const M = L.move, mf = c.moveAllowance > 0 ? c.moveLeft / c.moveAllowance : 0;
  text(ctx, `MOVE ${(c.moveLeft / CONFIG.world.pixelsPerMeter).toFixed(1)} m`, M.x + 40, M.y - 3, 10, "#cfd8c4", "left", 700);
  const mw = M.w - 110 - 146;
  ctx.fillStyle = "rgba(255,255,255,0.12)"; ctx.beginPath(); ctx.roundRect(M.x + 110, M.y - 9, mw, M.h, 4); ctx.fill();
  ctx.fillStyle = mf > 0 ? "#6fd3ff" : "#ff5a5f"; ctx.beginPath(); ctx.roundRect(M.x + 110, M.y - 9, Math.max(4, mw * mf), M.h, 4); ctx.fill();
  // utilities
  ([["🚀", c.jetUses, "Z", c.jetArmed ? `${c.jetFuel.toFixed(1)}s` : ""], ["🪝", c.grappleUses, "X", ""]] as const).forEach(([icon, n, key, extra], i) => {
    const r = utilRect(s.camera, i), on = i === 0 && c.jetArmed;
    ctx.fillStyle = on ? "rgba(255,160,60,0.85)" : n > 0 && !locked ? "rgba(255,255,255,0.12)" : "rgba(255,255,255,0.04)";
    ctx.beginPath(); ctx.roundRect(r.x, r.y, r.w, r.h, 6); ctx.fill();
    ctx.font = font(12); ctx.textAlign = "left"; ctx.fillStyle = "#fff"; ctx.fillText(icon, r.x + 5, r.y + 16);
    text(ctx, extra || `×${n}`, r.x + 24, r.y + 15, 11, n > 0 || on ? "#fff" : "#777", "left", 700);
    text(ctx, key, r.x + r.w - 6, r.y + 15, 10, "rgba(255,255,255,0.6)", "right", 700);
  });

  // FIRE
  const F = L.fire;
  const fg = ctx.createLinearGradient(0, F.y, 0, F.y + F.h);
  if (locked) { fg.addColorStop(0, "#5a5f66"); fg.addColorStop(1, "#3a3e44"); }
  else if (c.ultArmed) { fg.addColorStop(0, "#a879ff"); fg.addColorStop(1, "#6b3fd6"); }
  else { fg.addColorStop(0, "#ff6a5a"); fg.addColorStop(1, "#c8282c"); }
  ctx.fillStyle = fg; ctx.beginPath(); ctx.roundRect(F.x, F.y, F.w, F.h, 14); ctx.fill();
  ctx.fillStyle = "rgba(255,255,255,0.18)"; ctx.beginPath(); ctx.roundRect(F.x + 3, F.y + 3, F.w - 6, F.h * 0.42, 11); ctx.fill();
  text(ctx, c.hasFired ? "FIRED" : c.ultArmed ? "LAUNCH" : "FIRE", F.x + F.w / 2, F.y + F.h / 2 + 4, 19, "#fff", "center", 900);
  text(ctx, locked ? "" : "hold Space", F.x + F.w / 2, F.y + F.h / 2 + 22, 10, "rgba(255,255,255,0.8)", "center", 600);
}

/* ---------------- top bar ---------------- */

function drawTurn(ctx: CanvasRenderingContext2D, s: HudState) {
  if (s.phase === "over") return;
  const a = s.active, cam = s.camera;
  let label: string, sub = "";
  if (s.phase === "turn" && a) { label = s.controlling ? "YOUR TURN" : `${a.name}`; sub = `${CLASSES[a.cls].emoji} ${CLASSES[a.cls].name}${a.team >= 0 ? ` · ${TEAM_NAMES[a.team % 2]}` : ""}`; }
  else label = s.phase === "resolving" ? "Shells in the air…" : "Next turn…";
  ctx.font = font(16, 800);
  const w = Math.max(220, ctx.measureText(label).width + 110), x = (cam.viewW - w) / 2, y = 8, h = 46;
  glass(ctx, x, y, w, h, 23, s.controlling && s.phase === "turn" ? 0.5 : 0.62);
  if (s.controlling && s.phase === "turn") { ctx.strokeStyle = "rgba(94,224,106,0.8)"; ctx.lineWidth = 2; ctx.beginPath(); ctx.roundRect(x + 1, y + 1, w - 2, h - 2, 22); ctx.stroke(); }
  if (a && s.phase === "turn") { ctx.fillStyle = teamColor(a); ctx.beginPath(); ctx.roundRect(x + w - 14, y + 12, 5, h - 24, 3); ctx.fill(); }
  // countdown ring
  const cx = x + 26, cy = y + h / 2, R = 15, t = s.phase === "turn" ? s.timeLeft : 0, f = Math.max(0, Math.min(1, t / CONFIG.match.turnSeconds));
  ctx.strokeStyle = "rgba(255,255,255,0.15)"; ctx.lineWidth = 4; ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.stroke();
  ctx.strokeStyle = t <= 5 ? "#ff5a5f" : t <= 10 ? "#ffd84d" : "#5ee06a"; ctx.lineCap = "round";
  ctx.beginPath(); ctx.arc(cx, cy, R, -Math.PI / 2, -Math.PI / 2 + f * Math.PI * 2); ctx.stroke(); ctx.lineCap = "butt";
  text(ctx, s.phase === "turn" ? String(Math.ceil(t)) : "…", cx, cy + 5, 13, t <= 5 && s.phase === "turn" ? "#ff8a8a" : "#fff", "center", 800);
  text(ctx, label, x + 52, sub ? y + 21 : y + 29, 16, "#fff", "left", 800);
  if (sub) text(ctx, sub, x + 52, y + 37, 11, "#c7d0bd", "left", 600);
  if (s.sudden) { const t2 = "☠ SUDDEN DEATH"; ctx.font = font(12, 900); const w2 = ctx.measureText(t2).width + 20; ctx.fillStyle = `rgba(200,30,40,${0.75 + 0.2 * Math.sin(s.time * 6)})`; ctx.beginPath(); ctx.roundRect(x + w + 8, y + 12, w2, 22, 11); ctx.fill(); text(ctx, t2, x + w + 8 + w2 / 2, y + 27, 12, "#fff", "center", 900); }
  text(ctx, `${s.mode.emoji} ${s.mode.name} · ${s.theme.emoji} ${s.theme.name} · H: controls`, cam.viewW / 2, y + h + 15, 11, "rgba(255,255,255,0.75)", "center", 600);
}

function drawScoreboard(ctx: CanvasRenderingContext2D, s: HudState) {
  const chars = s.characters, x = 10, rowH = 26, w = 232;
  const groups: { title: string | null; color: string; list: Character[] }[] = s.mode.teams
    ? [0, 1].map((t) => ({ title: TEAM_NAMES[t], color: TEAM_COLORS[t], list: chars.filter((c) => c.team === t) }))
    : [{ title: null, color: "#fff", list: [...chars] }];
  const h = groups.reduce((n, g) => n + g.list.length * rowH + (g.title ? 22 : 0), 0) + 10;
  let y = 10;
  glass(ctx, x, y, w, h, 12);
  y += 6;
  for (const g of groups) {
    if (g.title) {
      const hp = g.list.reduce((n, c) => n + (c.alive ? c.hp : 0), 0), alive = g.list.filter((c) => c.alive).length;
      ctx.fillStyle = g.color; ctx.fillRect(x + 8, y + 5, 4, 12);
      text(ctx, `${g.title.toUpperCase()}`, x + 18, y + 15, 11, g.color, "left", 800);
      text(ctx, `${alive} alive · ${hp} HP`, x + w - 10, y + 15, 10, "#c7d0bd", "right");
      y += 22;
    }
    for (const c of g.list) {
      const act = s.active?.id === c.id;
      if (act) { ctx.fillStyle = "rgba(255,216,77,0.18)"; ctx.beginPath(); ctx.roundRect(x + 4, y, w - 8, rowH - 2, 7); ctx.fill(); }
      ctx.globalAlpha = c.alive ? 1 : 0.45;
      ctx.fillStyle = teamColor(c); ctx.beginPath(); ctx.arc(x + 14, y + 12, 4, 0, Math.PI * 2); ctx.fill();
      ctx.font = font(14); ctx.textAlign = "left"; ctx.fillText(CLASSES[c.cls].emoji, x + 22, y + 17);
      text(ctx, c.name.slice(0, 11), x + 44, y + 12, 12, "#fff", "left", 700);
      text(ctx, c.alive ? CLASSES[c.cls].name : c.submerged ? "drowned" : "K.O.", x + 44, y + 23, 9.5, "#aab4a2");
      const bx = x + 136, bw = 64, f = Math.max(0, c.hp / c.maxHp);
      ctx.fillStyle = "rgba(255,255,255,0.12)"; ctx.beginPath(); ctx.roundRect(bx, y + 5, bw, 7, 3); ctx.fill();
      ctx.fillStyle = hpColor(f); ctx.beginPath(); ctx.roundRect(bx, y + 5, Math.max(c.alive ? 3 : 0, bw * f), 7, 3); ctx.fill();
      if (c.alive) {
        ctx.fillStyle = "rgba(255,255,255,0.10)"; ctx.fillRect(bx, y + 15, bw, 3);
        ctx.fillStyle = c.ultCharge >= 100 ? `rgba(255,216,77,${0.7 + 0.3 * Math.sin(s.time * 6)})` : "#a879ff"; ctx.fillRect(bx, y + 15, bw * (c.ultCharge / 100), 3);
      }
      text(ctx, c.alive ? String(c.hp) : "✝", x + w - 10, y + 15, 11, "#fff", "right", 800);
      ctx.globalAlpha = 1;
      y += rowH;
    }
  }
}

/* ---------------- minimap / wind / feed ---------------- */

let miniCache: { version: number; water: number; tops: Float32Array } | null = null;
function drawMinimap(ctx: CanvasRenderingContext2D, s: HudState) {
  const r = minimapRect(s.camera), t = s.terrain, cols = Math.floor(r.w);
  if (!miniCache || miniCache.version !== t.version || miniCache.tops.length !== cols) {
    const tops = new Float32Array(cols);
    for (let i = 0; i < cols; i++) { const y = t.surfaceY((i / cols) * t.width); tops[i] = y < 0 ? t.height : y; }
    miniCache = { version: t.version, water: t.waterLevel, tops };
  }
  glass(ctx, r.x, r.y, r.w, r.h, 10);
  const sx = r.w / t.width, sy = (r.h - 8) / t.height, oy = r.y + 4;
  ctx.save(); ctx.beginPath(); ctx.roundRect(r.x, r.y, r.w, r.h, 10); ctx.clip();
  const P = t.palette;
  ctx.fillStyle = `rgb(${P.top.join(",")})`;
  ctx.beginPath(); ctx.moveTo(r.x, r.y + r.h);
  for (let i = 0; i < cols; i++) ctx.lineTo(r.x + i, oy + miniCache.tops[i] * sy);
  ctx.lineTo(r.x + r.w, r.y + r.h); ctx.fill();
  ctx.fillStyle = s.theme.id === "volcanic" ? "rgba(255,120,40,0.85)" : "rgba(60,150,210,0.8)";
  ctx.fillRect(r.x, oy + t.waterLevel * sy, r.w, r.h);
  for (const p of s.projectiles) if (p.alive) { ctx.fillStyle = "#fff"; ctx.fillRect(r.x + p.x * sx - 1, oy + p.y * sy - 1, 2.5, 2.5); }
  for (const c of s.characters) {
    if (!c.alive) continue;
    ctx.fillStyle = teamColor(c); ctx.beginPath(); ctx.arc(r.x + c.x * sx, oy + (c.y - 18) * sy, s.active?.id === c.id ? 3.6 : 2.6, 0, Math.PI * 2); ctx.fill();
    if (s.active?.id === c.id) { ctx.strokeStyle = "#ffd84d"; ctx.lineWidth = 1.5; ctx.stroke(); }
  }
  const cam = s.camera, vw = cam.viewW / cam.zoom, vh = cam.viewH / cam.zoom;
  ctx.strokeStyle = "rgba(255,255,255,0.75)"; ctx.lineWidth = 1;
  ctx.strokeRect(r.x + (cam.x - vw / 2) * sx, oy + (cam.y - vh / 2) * sy, vw * sx, vh * sy);
  ctx.restore();
}

function drawWind(ctx: CanvasRenderingContext2D, s: HudState) {
  const m = minimapRect(s.camera), w = m.w, h = s.windNext === null ? 34 : 50, x = m.x, y = m.y + m.h + 6, cx = x + w / 2;
  glass(ctx, x, y, w, h, 10);
  const f = Math.min(1, Math.abs(s.wind)), dir = s.wind >= 0 ? 1 : -1;
  text(ctx, "WIND", x + 10, y + 14, 10, "#c7d0bd", "left", 800);
  text(ctx, `${Math.round(Math.abs(s.wind) * 100)}%`, x + w - 10, y + 14, 12, "#fff", "right", 800);
  const bw = w - 20, by = y + 20;
  ctx.fillStyle = "rgba(255,255,255,0.12)"; ctx.beginPath(); ctx.roundRect(x + 10, by, bw, 8, 4); ctx.fill();
  const g = ctx.createLinearGradient(cx, 0, cx + dir * (bw / 2), 0); g.addColorStop(0, "#7cc8ff"); g.addColorStop(1, f > 0.66 ? "#ff8a5c" : "#b6e3ff");
  ctx.fillStyle = g; ctx.fillRect(dir > 0 ? cx : cx - (bw / 2) * f, by, (bw / 2) * f, 8);
  // animated chevrons in the wind's direction
  if (f > 0.02) { ctx.fillStyle = "rgba(255,255,255,0.85)"; for (let k = 0; k < 3; k++) { const px = cx + dir * ((((s.time * 30 * (0.4 + f)) + k * 18) % 54) * (bw / 2 / 54) * f); ctx.beginPath(); ctx.moveTo(px, by); ctx.lineTo(px + dir * 4, by + 4); ctx.lineTo(px, by + 8); ctx.fill(); } }
  ctx.fillStyle = "#fff"; ctx.fillRect(cx - 1, by - 3, 2, 14);
  if (s.windNext !== null) text(ctx, `📡 Next turn: ${Math.round(Math.abs(s.windNext) * 100)}% ${Math.abs(s.windNext) < 0.005 ? "" : s.windNext > 0 ? "→" : "←"}`, cx, y + 44, 11, "#9fe3ff", "center", 700);
}

function drawFeed(ctx: CanvasRenderingContext2D, s: HudState) {
  const m = minimapRect(s.camera), x = m.x + m.w, y0 = m.y + m.h + (s.windNext === null ? 48 : 64);
  s.feed.slice(-5).forEach((f, i) => {
    const a = Math.max(0, Math.min(1, (6 - f.age) / 1.2));
    if (a <= 0) return;
    ctx.globalAlpha = a;
    ctx.font = font(12, 700);
    const w = ctx.measureText(f.text).width + 18;
    glass(ctx, x - w, y0 + i * 26, w, 22, 8, 0.55);
    text(ctx, f.text, x - 9, y0 + i * 26 + 15, 12, f.color, "right", 700);
    ctx.globalAlpha = 1;
  });
}

function drawHelp(ctx: CanvasRenderingContext2D, s: HudState) {
  const cam = s.camera, w = Math.min(560, cam.viewW - 40), h = 372, x = (cam.viewW - w) / 2, y = (cam.viewH - h) / 2;
  ctx.fillStyle = "rgba(0,0,0,0.45)"; ctx.fillRect(0, 0, cam.viewW, cam.viewH);
  glass(ctx, x, y, w, h, 16, 0.85);
  text(ctx, "CONTROLS", x + w / 2, y + 34, 20, "#ffd84d", "center", 900);
  const rows: [string, string][] = [
    ["A / D  ·  ← / →", "Move (2 m per turn) · turning is free"], ["W", "Jump"], ["↑ / ↓", "Aim angle, straight down to straight up (Shift = fine)"],
    ["Mouse drag near you / right-drag", "Aim in any direction, power by distance"], ["Hold Space", "Charge power, release to fire (tap = fire at set power)"],
    ["Q / E", "Power down / up"], ["1–4 · Tab", "Choose weapon"], ["Z · X · W W", "Jetpack (hold W) · grapple along the aim · backflip"], ["T · B", "Emote wheel · soundboard (15 s cooldown)"], ["U  (or 5)", "Ultimate: arm it, or deploy instantly"], ["Enter", "Pass the turn"],
    ["Drag · I J K L · wheel", "Pan / zoom camera · click minimap to look there"], ["F · Home", "Follow active soldier · reset camera"], ["H", "Toggle this help"],
  ];
  rows.forEach(([k, v], i) => {
    const ry = y + 66 + i * 21;
    text(ctx, k, x + 24, ry, 12, "#fff", "left", 800);
    text(ctx, v, x + w * 0.44, ry, 12, "#c7d0bd", "left", 600);
  });
}

function drawEmoteWheel(ctx: CanvasRenderingContext2D, s: HudState) {
  const cam = s.camera;
  ctx.fillStyle = "rgba(0,0,0,0.3)"; ctx.beginPath(); ctx.arc(cam.viewW / 2, cam.viewH / 2, 200, 0, Math.PI * 2); ctx.fill();
  text(ctx, "EMOTE", cam.viewW / 2, cam.viewH / 2 + 5, 14, "#ffd84d", "center", 900);
  EMOTES.forEach((e, i) => {
    const r = emoteRect(cam, i);
    glass(ctx, r.x, r.y, r.w, r.h, 17, 0.8);
    text(ctx, `${i + 1}  ${e}`, r.x + r.w / 2, r.y + 22, 13, "#fff", "center", 700);
  });
}

/** Everything screen-space. */
export function drawHud(ctx: CanvasRenderingContext2D, s: HudState) {
  drawScoreboard(ctx, s);
  drawTurn(ctx, s);
  drawMinimap(ctx, s);
  drawWind(ctx, s);
  drawFeed(ctx, s);
  if (s.active && s.controlling) drawDock(ctx, s, s.active);
  if (s.emoteWheel) drawEmoteWheel(ctx, s);
  if (s.showHelp) drawHelp(ctx, s);
  ctx.textAlign = "start";
}

/** World-space crosshair at the aim direction; its distance shows the power. Always visible, even through terrain. */
export function drawCrosshair(ctx: CanvasRenderingContext2D, c: Character, time: number) {
  const o = aimOrigin(c), a = (worldAngleDeg(c) * Math.PI) / 180, d = 40 + c.power * 1.4;
  const x = o.x + Math.cos(a) * d, y = o.y - Math.sin(a) * d, col = c.ultArmed ? "199,155,255" : "255,216,77";
  ctx.strokeStyle = `rgba(${col},0.35)`; ctx.lineWidth = 1.5; ctx.setLineDash([4, 5]);
  ctx.beginPath(); ctx.moveTo(o.x + Math.cos(a) * 18, o.y - Math.sin(a) * 18); ctx.lineTo(x, y); ctx.stroke(); ctx.setLineDash([]);
  const R = 9 + Math.sin(time * 6) * 1;
  ctx.strokeStyle = "rgba(0,0,0,0.6)"; ctx.lineWidth = 4; ctx.beginPath(); ctx.arc(x, y, R, 0, Math.PI * 2); ctx.stroke();
  ctx.strokeStyle = `rgb(${col})`; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(x, y, R, 0, Math.PI * 2); ctx.stroke();
  for (let k = 0; k < 4; k++) { const b = (k * Math.PI) / 2; ctx.beginPath(); ctx.moveTo(x + Math.cos(b) * (R - 4), y + Math.sin(b) * (R - 4)); ctx.lineTo(x + Math.cos(b) * (R + 5), y + Math.sin(b) * (R + 5)); ctx.stroke(); }
  ctx.fillStyle = `rgb(${col})`; ctx.beginPath(); ctx.arc(x, y, 1.6, 0, Math.PI * 2); ctx.fill();
}
