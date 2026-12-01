import { CONFIG } from "../config";

const clampOrCenter = (v: number, lo: number, hi: number) =>
  lo > hi ? (lo + hi) / 2 : Math.min(Math.max(v, lo), hi);

/** 2D camera. (x,y) is the world point at the screen center. Never shows space outside the world. */
export class Camera {
  x: number;
  y: number;
  zoom = 1;
  viewW = 1;
  viewH = 1;
  private tx: number;
  private ty: number;
  private tz = 1;

  constructor(
    readonly worldW: number = CONFIG.world.width,
    readonly worldH: number = CONFIG.world.height,
  ) {
    this.x = this.tx = worldW / 2;
    this.y = this.ty = worldH / 2;
  }

  /** Smallest zoom that still fills the viewport with world (no void). */
  get fitZoom() {
    return Math.max(CONFIG.camera.minZoom, this.viewW / this.worldW, this.viewH / this.worldH);
  }

  setViewport(w: number, h: number) {
    this.viewW = Math.max(1, w);
    this.viewH = Math.max(1, h);
    this.zoom = this.tz = Math.min(CONFIG.camera.maxZoom, Math.max(this.fitZoom, this.zoom));
    this.clamp();
  }

  private clamp() {
    const hw = this.viewW / (2 * this.zoom);
    const hh = this.viewH / (2 * this.zoom);
    this.x = clampOrCenter(this.x, hw, this.worldW - hw);
    this.y = clampOrCenter(this.y, hh, this.worldH - hh);
  }

  /** Immediate pan by a screen-pixel delta (dragging / keyboard). */
  pan(dxScreen: number, dyScreen: number) {
    this.x -= dxScreen / this.zoom;
    this.y -= dyScreen / this.zoom;
    this.clamp();
    this.tx = this.x;
    this.ty = this.y;
  }

  /** Zoom keeping the world point under the screen position (sx,sy) fixed. */
  zoomAt(sx: number, sy: number, factor: number) {
    const before = this.screenToWorld(sx, sy);
    this.zoom = Math.min(CONFIG.camera.maxZoom, Math.max(this.fitZoom, this.zoom * factor));
    this.x = before.x - (sx - this.viewW / 2) / this.zoom;
    this.y = before.y - (sy - this.viewH / 2) / this.zoom;
    this.clamp();
    this.tx = this.x;
    this.ty = this.y;
    this.tz = this.zoom;
  }

  /** Smoothly move toward a world point (used later to follow characters/projectiles). */
  focusOn(wx: number, wy: number, zoom?: number) {
    this.tx = wx;
    this.ty = wy;
    if (zoom !== undefined) this.tz = Math.min(CONFIG.camera.maxZoom, Math.max(this.fitZoom, zoom));
  }

  update(dt: number) {
    const k = 1 - Math.exp(-dt * CONFIG.camera.smoothing);
    this.x += (this.tx - this.x) * k;
    this.y += (this.ty - this.y) * k;
    this.zoom += (this.tz - this.zoom) * k;
    this.clamp();
  }

  reset() {
    this.zoom = this.tz = this.fitZoom;
    this.x = this.tx = this.worldW / 2;
    this.y = this.ty = this.worldH / 2;
    this.clamp();
  }

  worldToScreen(wx: number, wy: number) {
    return { x: (wx - this.x) * this.zoom + this.viewW / 2, y: (wy - this.y) * this.zoom + this.viewH / 2 };
  }
  screenToWorld(sx: number, sy: number) {
    return { x: (sx - this.viewW / 2) / this.zoom + this.x, y: (sy - this.viewH / 2) / this.zoom + this.y };
  }

  /** Apply the world transform to a 2D context (dpr = device pixel ratio). */
  apply(ctx: CanvasRenderingContext2D, dpr = 1) {
    const z = this.zoom * dpr;
    ctx.setTransform(z, 0, 0, z, (this.viewW / 2 - this.x * this.zoom) * dpr, (this.viewH / 2 - this.y * this.zoom) * dpr);
  }
}
