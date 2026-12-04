import * as THREE from "three";
import type { Game } from "../core/sim";
import { defOf } from "../core/items";
import { E, H, W, doorKey, idx, type Building, type Door, type Obj, type ObjKind } from "../core/world";
import { MODELS } from "./models";
import { makeRig, pose, setLook, setOpacity, setWeapon, type Rig } from "./rig";
import { bloodTexture, groundTexture, plasterTexture, shingleTexture } from "./textures";

const WALL_H = 2.6, WALL_T = 0.14;
/** Direction from the player toward the camera, flattened onto the ground, and screen-right. */
const TO_CAM = new THREE.Vector3(1, 0, 1).normalize();
const SCREEN_R = new THREE.Vector3(1, 0, -1).normalize();
const CAM_DIR = new THREE.Vector3(1, 1.05, 1).normalize();

interface WallRec { x: number; z: number; rot: number; kind: number; b: number; solid: number; sill: number; glass: number; lintel: number; cut: boolean; door?: DoorView }
interface DoorView { door: Door; pivot: THREE.Group; leaf: THREE.Mesh; base: number; angle: number }
interface RoofView { b: Building; mesh: THREE.Mesh; mat: THREE.MeshStandardMaterial; fade: number }

const hash = (n: number) => { let x = (n * 2654435761) >>> 0; x ^= x >>> 15; return (x >>> 0) / 4294967296; };
const lerp = (a: number, b: number, k: number) => a + (b - a) * k;

export class Renderer {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.OrthographicCamera;
  zoom = 9;
  private game: Game;
  private target = new THREE.Vector3();
  private sun = new THREE.DirectionalLight(0xffffff, 2.5);
  private hemi = new THREE.HemisphereLight(0xbcd0e8, 0x4a4434, 0.8);
  private flash = new THREE.SpotLight(0xfff2d8, 0, 26, 0.48, 0.5, 1.1);
  private aura = new THREE.PointLight(0x9aa8c8, 0, 10, 1.1);
  private muzzle = new THREE.PointLight(0xffc070, 0, 12, 2);
  private groundMat: THREE.MeshStandardMaterial;
  private walls: WallRec[] = [];
  private wallMesh: Record<"solid" | "sill" | "glass" | "lintel", THREE.InstancedMesh>;
  private doors: DoorView[] = [];
  private roofs: RoofView[] = [];
  private pileMesh: THREE.InstancedMesh[] = [];
  private bloodMesh: THREE.InstancedMesh;
  private bloodSeen = 0;
  private bloodLast: unknown = null;
  private player: Rig;
  private rigs: Rig[] = [];
  private rigOf = new Map<number, Rig>();
  private rain: THREE.LineSegments;
  private tracers: { line: THREE.Line; t: number }[] = [];
  private doorsVersion = -1;
  private objsVersion = -1;
  private dummy = new THREE.Object3D();
  private ray = new THREE.Raycaster();
  private aimPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -0.9);
  private time = 0;

  constructor(host: HTMLElement, game: Game) {
    this.game = game;
    const r = (this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" }));
    r.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    r.setSize(host.clientWidth, host.clientHeight);
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFShadowMap;
    r.outputColorSpace = THREE.SRGBColorSpace;
    r.toneMapping = THREE.ACESFilmicToneMapping;
    r.toneMappingExposure = 1.05;
    host.appendChild(r.domElement);
    r.domElement.style.display = "block";

    const a = host.clientWidth / host.clientHeight;
    this.camera = new THREE.OrthographicCamera(-this.zoom * a, this.zoom * a, this.zoom, -this.zoom, 0.1, 300);
    this.scene.background = new THREE.Color(0x101418);

    // Lights.
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    const sc = this.sun.shadow.camera;
    sc.left = -26; sc.right = 26; sc.top = 26; sc.bottom = -26; sc.near = 1; sc.far = 140;
    this.sun.shadow.bias = -0.0005;
    this.sun.shadow.normalBias = 0.03;
    this.scene.add(this.sun, this.sun.target, this.hemi, this.aura, this.muzzle);
    this.flash.castShadow = true;
    this.flash.shadow.mapSize.set(1024, 1024);
    this.flash.shadow.bias = -0.0008;
    this.scene.add(this.flash, this.flash.target);

    // Ground: one big painted plane.
    const gtex = groundTexture(game.w);
    gtex.anisotropy = r.capabilities.getMaxAnisotropy();
    this.groundMat = new THREE.MeshStandardMaterial({ map: gtex, roughness: 0.95, metalness: 0 });
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(W, H).rotateX(-Math.PI / 2).translate(W / 2, 0, H / 2), this.groundMat);
    ground.receiveShadow = true;
    this.scene.add(ground);

    this.wallMesh = this.buildWalls();
    this.buildRoofs();
    this.buildProps();
    this.buildPiles();

    const bmat = new THREE.MeshStandardMaterial({ map: bloodTexture(), transparent: true, depthWrite: false, roughness: 0.3, polygonOffset: true, polygonOffsetFactor: -2 });
    this.bloodMesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), bmat, 400);
    this.bloodMesh.count = 0;
    this.bloodMesh.receiveShadow = true;
    this.bloodMesh.position.y = 0.012;
    this.scene.add(this.bloodMesh);

    this.player = makeRig();
    setLook(this.player, { skin: 0xd2a684, shirt: 0x5a6b4a, pants: 0x3a4250, hair: 0x3a2818, tall: 1, female: false }, false);
    this.scene.add(this.player.root);

    // Rain streaks around the camera target.
    const n = 1400, pos = new Float32Array(n * 6);
    for (let i = 0; i < n; i++) { const x = (Math.random() - 0.5) * 50, y = Math.random() * 14, z = (Math.random() - 0.5) * 50; pos.set([x, y, z, x + 0.05, y - 0.5, z + 0.05], i * 6); }
    const rg = new THREE.BufferGeometry(); rg.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    this.rain = new THREE.LineSegments(rg, new THREE.LineBasicMaterial({ color: 0xa8b8c8, transparent: true, opacity: 0 }));
    this.rain.frustumCulled = false;
    this.scene.add(this.rain);

    this.target.set(game.p.x, 0, game.p.z);
  }

  // ---------- static world ----------
  private buildWalls() {
    const w = this.game.w;
    const tex = plasterTexture(3);
    const mk = (geo: THREE.BufferGeometry, count: number, mat: THREE.Material) => {
      const m = new THREE.InstancedMesh(geo, mat, Math.max(1, count));
      m.castShadow = true; m.receiveShadow = true; m.count = count;
      this.scene.add(m);
      return m;
    };
    const recs: WallRec[] = [];
    let ns = 0, nw = 0, nl = 0;
    const bOf = (x: number, z: number, x2: number, z2: number) => { const a = w.indoor[idx(x, z)]; return a >= 0 ? a : z2 >= 0 && x2 >= 0 ? w.indoor[idx(x2, z2)] : -1; };
    for (let z = 0; z < H; z++) for (let x = 0; x < W; x++) {
      const i = idx(x, z);
      for (const north of [true, false]) {
        const v = north ? w.edgeN[i] : w.edgeW[i];
        if (v === E.NONE) continue;
        const b = north ? bOf(x, z, x, z - 1) : bOf(x, z, x - 1, z);
        const rec: WallRec = { x: north ? x + 0.5 : x, z: north ? z : z + 0.5, rot: north ? 0 : Math.PI / 2, kind: v, b, solid: -1, sill: -1, glass: -1, lintel: -1, cut: false };
        if (v === E.WALL) rec.solid = ns++;
        else if (v === E.WINDOW) { rec.sill = nw; rec.glass = nw++; rec.lintel = nl++; }
        else rec.lintel = nl++;
        recs.push(rec);
      }
    }
    const wallMat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.9 });
    const meshes = {
      solid: mk(new THREE.BoxGeometry(1 + WALL_T, WALL_H, WALL_T), ns, wallMat),
      sill: mk(new THREE.BoxGeometry(1 + WALL_T, 0.9, WALL_T), nw, wallMat),
      lintel: mk(new THREE.BoxGeometry(1 + WALL_T, 0.5, WALL_T), nl, wallMat),
      glass: mk(new THREE.BoxGeometry(1, 1.2, 0.03), nw, new THREE.MeshStandardMaterial({ color: 0x8aa4b4, roughness: 0.05, metalness: 0.7, transparent: true, opacity: 0.35 })),
    };
    meshes.glass.castShadow = false;
    const col = new THREE.Color();
    for (const rec of recs) {
      const bd = rec.b >= 0 ? w.buildings[rec.b] : null;
      // Exterior walls take the building's siding colour, interior walls a pale wallpaper.
      const ext = this.isExterior(rec);
      col.setHex(bd ? (ext ? bd.wall : [0xe6dfd0, 0xd8dcd4, 0xe8d8c8, 0xd4d0c8][rec.b % 4]) : 0xcccccc);
      if (rec.solid >= 0) meshes.solid.setColorAt(rec.solid, col);
      if (rec.sill >= 0) meshes.sill.setColorAt(rec.sill, col);
      if (rec.lintel >= 0) meshes.lintel.setColorAt(rec.lintel, col);
      if (rec.kind === E.DOOR) rec.door = this.makeDoor(rec, bd);
      this.placeWall(meshes, rec, false);
    }
    for (const m of Object.values(meshes)) { m.instanceMatrix.needsUpdate = true; if (m.instanceColor) m.instanceColor.needsUpdate = true; }
    this.walls = recs;
    return meshes;
  }

  private isExterior(rec: WallRec) {
    const w = this.game.w;
    const north = rec.rot === 0;
    const x = Math.floor(rec.x), z = Math.floor(rec.z);
    const a = w.indoor[idx(x, z)], b = north ? (z > 0 ? w.indoor[idx(x, z - 1)] : -1) : (x > 0 ? w.indoor[idx(x - 1, z)] : -1);
    return a < 0 || b < 0;
  }

  private makeDoor(rec: WallRec, bd: Building | null): DoorView {
    const north = rec.rot === 0;
    const tx = north ? rec.x - 0.5 : rec.x, tz = north ? rec.z : rec.z - 0.5;
    const door = this.game.w.doors.get(doorKey(tx, tz, north))!;
    const pivot = new THREE.Group();
    pivot.position.set(north ? tx + 0.05 : tx, 0, north ? tz : tz + 0.05);
    const base = north ? 0 : -Math.PI / 2;
    pivot.rotation.y = base;
    const color = bd?.kind === "store" ? 0x6a7a80 : hash(rec.b + 7) < 0.5 ? 0x7a5a3c : 0xd8d4cc;
    const leaf = new THREE.Mesh(new THREE.BoxGeometry(0.9, 2.08, 0.05).translate(0.45, 1.04, 0), new THREE.MeshStandardMaterial({ color, roughness: 0.6 }));
    leaf.castShadow = true; leaf.receiveShadow = true;
    const knob = new THREE.Mesh(new THREE.SphereGeometry(0.03, 8, 6), new THREE.MeshStandardMaterial({ color: 0xb8a060, metalness: 0.8, roughness: 0.3 }));
    knob.position.set(0.8, 1.0, 0.05);
    leaf.add(knob);
    pivot.add(leaf);
    this.scene.add(pivot);
    const v: DoorView = { door, pivot, leaf, base, angle: 0 };
    this.doors.push(v);
    return v;
  }

  private placeWall(m: Renderer["wallMesh"], rec: WallRec, cut: boolean) {
    const d = this.dummy;
    const set = (mesh: THREE.InstancedMesh, i: number, y: number, sy: number) => {
      d.position.set(rec.x, y, rec.z); d.rotation.set(0, rec.rot, 0); d.scale.set(1, Math.max(sy, 0.0001), 1); d.updateMatrix();
      mesh.setMatrixAt(i, d.matrix);
    };
    const low = 0.55; // height of a cut-away wall
    if (rec.solid >= 0) set(m.solid, rec.solid, cut ? low / 2 : WALL_H / 2, cut ? low / WALL_H : 1);
    if (rec.sill >= 0) { set(m.sill, rec.sill, cut ? low / 2 : 0.45, cut ? low / 0.9 : 1); set(m.glass, rec.glass, 1.5, cut ? 0 : 1); }
    if (rec.lintel >= 0) set(m.lintel, rec.lintel, 2.35, cut ? 0 : 1);
    if (rec.door) rec.door.leaf.scale.y = cut ? 0.27 : 1;
  }

  private buildRoofs() {
    const tex = shingleTexture();
    tex.repeat.set(0.6, 0.6);
    for (const b of this.game.w.buildings) {
      const mat = new THREE.MeshStandardMaterial({ color: b.roof, map: b.kind === "house" ? tex : plasterTexture(9, 128, 40), roughness: 0.85, side: THREE.DoubleSide });
      const geo = b.kind === "house" ? gableRoof(b) : new THREE.BoxGeometry(b.x1 - b.x0 + 0.3, 0.25, b.z1 - b.z0 + 0.3).translate((b.x0 + b.x1) / 2, WALL_H + 0.12, (b.z0 + b.z1) / 2);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = true; mesh.receiveShadow = true;
      this.scene.add(mesh);
      this.roofs.push({ b, mesh, mat, fade: 1 });
    }
  }

  private buildProps() {
    const byKind = new Map<ObjKind, Obj[]>();
    for (const o of this.game.w.objs) { if (o.kind === "pile") continue; const l = byKind.get(o.kind) ?? []; l.push(o); byKind.set(o.kind, l); }
    const col = new THREE.Color();
    for (const [kind, list] of byKind) {
      for (const part of MODELS[kind]) {
        const mat = new THREE.MeshStandardMaterial({ color: part.color, roughness: part.rough ?? 0.8, metalness: part.metal ?? 0 });
        const m = new THREE.InstancedMesh(part.geo, mat, list.length);
        m.castShadow = part.shadow !== false; m.receiveShadow = true;
        list.forEach((o, i) => {
          m.setMatrixAt(i, this.objMatrix(o));
          if (part.tint) m.setColorAt(i, col.setHex(this.tintOf(o)));
        });
        m.instanceMatrix.needsUpdate = true;
        this.scene.add(m);
      }
    }
  }
  private objMatrix(o: Obj) {
    const d = this.dummy;
    const big = o.kind === "tree" || o.kind === "pine" || o.kind === "bush";
    const s = big ? 0.75 + hash(o.id) * 0.6 : 1;
    d.position.set(o.x, 0, o.z);
    d.rotation.set(0, o.rot, 0);
    d.scale.set(s, big ? s * (0.9 + hash(o.id + 3) * 0.3) : 1, s);
    d.updateMatrix();
    return d.matrix;
  }
  private tintOf(o: Obj) {
    if (o.kind === "tree" || o.kind === "bush") return new THREE.Color().setHSL(0.22 + hash(o.id) * 0.08, 0.35 + hash(o.id + 1) * 0.2, 0.2 + hash(o.id + 2) * 0.1).getHex();
    if (o.kind === "pine") return new THREE.Color().setHSL(0.3 + hash(o.id) * 0.05, 0.3, 0.14 + hash(o.id + 2) * 0.06).getHex();
    if (o.kind === "shelf") return new THREE.Color().setHSL(hash(o.id), 0.4, 0.5).getHex();
    return o.color || 0xffffff;
  }
  private buildPiles() {
    for (const m of this.pileMesh) { this.scene.remove(m); m.dispose(); }
    const piles = this.game.w.objs.filter((o) => o.kind === "pile");
    this.pileMesh = MODELS.pile.map((part) => {
      const m = new THREE.InstancedMesh(part.geo, new THREE.MeshStandardMaterial({ color: part.color, roughness: part.rough ?? 0.8 }), Math.max(1, piles.length));
      m.count = piles.length; m.castShadow = true;
      piles.forEach((o, i) => m.setMatrixAt(i, this.objMatrix(o)));
      this.scene.add(m);
      return m;
    });
    this.objsVersion = this.game.objsVersion;
  }

  // ---------- per frame ----------
  resize(w: number, h: number) {
    this.renderer.setSize(w, h);
    this.updateCamera();
  }
  setZoom(z: number) { this.zoom = Math.max(4.5, Math.min(18, z)); this.updateCamera(); }
  private updateCamera() {
    const el = this.renderer.domElement, a = el.clientWidth / Math.max(1, el.clientHeight);
    const c = this.camera;
    c.left = -this.zoom * a; c.right = this.zoom * a; c.top = this.zoom; c.bottom = -this.zoom;
    c.updateProjectionMatrix();
  }

  /** Cursor position on a plane at chest height, in world metres. */
  screenToGround(cx: number, cy: number) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((cx - rect.left) / rect.width) * 2 - 1, -((cy - rect.top) / rect.height) * 2 + 1);
    this.ray.setFromCamera(ndc, this.camera);
    const out = new THREE.Vector3();
    return this.ray.ray.intersectPlane(this.aimPlane, out) ? { x: out.x, z: out.z } : { x: this.game.p.x, z: this.game.p.z };
  }

  render(dt: number) {
    const g = this.game, p = g.p;
    this.time += dt;
    // Camera follows the player smoothly.
    this.target.lerp(new THREE.Vector3(p.x, 0, p.z), Math.min(1, dt * 6));
    this.camera.position.copy(this.target).addScaledVector(CAM_DIR, 80);
    this.camera.lookAt(this.target);
    this.updateCamera();

    this.updateLighting(dt);
    this.updateCutaway(dt);
    this.updateDoors(dt);
    if (g.objsVersion !== this.objsVersion) this.buildPiles();
    this.updateBlood();
    this.updateCharacters(dt);
    this.updateFx(dt);
    this.renderer.render(this.scene, this.camera);
  }

  private updateLighting(dt: number) {
    const g = this.game, p = g.p;
    const h = g.hour, day = g.daylight, rain = g.rain;
    // Sun arcs from east to west; at night a dim blue moon takes over.
    const a = ((h - 6) / 12) * Math.PI;
    const elev = Math.sin(a);
    const warm = new THREE.Color(0xffa860), noon = new THREE.Color(0xfff2e0), moon = new THREE.Color(0x7d8fc0);
    const sunCol = elev > 0 ? warm.clone().lerp(noon, Math.min(1, elev * 1.6)) : moon;
    this.sun.color.copy(sunCol);
    this.sun.intensity = (day > 0 ? day * 2.7 : 0) * (1 - rain * 0.55) + (1 - day) * 0.55;
    const dir = elev > 0.02 ? new THREE.Vector3(Math.cos(a) * 30, Math.max(elev, 0.18) * 42, 14) : new THREE.Vector3(-14, 34, 22);
    this.sun.position.set(this.target.x + dir.x, dir.y, this.target.z + dir.z);
    this.sun.target.position.copy(this.target);
    this.hemi.intensity = 0.22 + day * 0.85 * (1 - rain * 0.3);
    this.hemi.color.setHex(day > 0.3 ? 0xbcd0e8 : 0x5a6a90);
    this.scene.background = new THREE.Color(0x101418).lerp(new THREE.Color(0x3a4248), day * (1 - rain * 0.5));
    // Wet ground gets shinier in the rain.
    this.groundMat.roughness = lerp(0.95, 0.5, rain);

    // Flashlight in the player's hand, and a faint glow so you can always make out your surroundings.
    const fx = Math.sin(p.face), fz = Math.cos(p.face);
    this.flash.intensity = p.light && p.alive ? 160 : 0;
    this.flash.position.set(p.x + fx * 0.3, 1.25, p.z + fz * 0.3);
    this.flash.target.position.set(p.x + fx * 6, 0, p.z + fz * 6);
    this.aura.intensity = (1 - day) * 9;
    this.aura.position.set(p.x, 2.2, p.z);
    this.muzzle.intensity = Math.max(0, this.muzzle.intensity - dt * 400);

    // Rain.
    const rm = this.rain.material as THREE.LineBasicMaterial;
    rm.opacity = rain * 0.45;
    this.rain.visible = rain > 0.03;
    if (this.rain.visible) {
      const pos = this.rain.geometry.attributes.position as THREE.BufferAttribute;
      const fall = dt * 16;
      for (let i = 0; i < pos.count; i += 2) {
        let y = pos.getY(i) - fall;
        if (y < 0) y += 14;
        pos.setY(i, y); pos.setY(i + 1, y - 0.5);
      }
      pos.needsUpdate = true;
      this.rain.position.set(this.target.x, 0, this.target.z);
    }
  }

  /** Walls between the player and the camera drop to knee height, and roofs over or in front of the player fade out. */
  private updateCutaway(dt: number) {
    const g = this.game, p = g.p, w = g.w;
    const inB = w.indoor[idx(Math.floor(p.x), Math.floor(p.z))];
    let changed = false;
    for (const rec of this.walls) {
      const rx = rec.x - p.x, rz = rec.z - p.z;
      const depth = rx * TO_CAM.x + rz * TO_CAM.z, lat = rx * SCREEN_R.x + rz * SCREEN_R.z;
      const cut = (depth > -0.2 && depth < 8 && Math.abs(lat) < 3.5 + depth * 0.4) || (inB >= 0 && rec.b === inB && depth > -0.7);
      if (cut !== rec.cut) { rec.cut = cut; this.placeWall(this.wallMesh, rec, cut); changed = true; }
    }
    if (changed) for (const m of Object.values(this.wallMesh)) m.instanceMatrix.needsUpdate = true;

    for (const rf of this.roofs) {
      const b = rf.b;
      let hide = false;
      for (let t = 0; t <= 9 && !hide; t += 0.5) {
        const x = p.x + TO_CAM.x * t, z = p.z + TO_CAM.z * t;
        if (x > b.x0 - 0.6 && x < b.x1 + 0.6 && z > b.z0 - 0.6 && z < b.z1 + 0.6) hide = true;
      }
      rf.fade = lerp(rf.fade, hide ? 0 : 1, Math.min(1, dt * 7));
      const m = rf.mat;
      const tr = rf.fade < 0.98;
      if (m.transparent !== tr) { m.transparent = tr; m.needsUpdate = true; }
      m.opacity = rf.fade;
      // A faded roof still casts its shadow, so interiors stay dim.
      m.colorWrite = rf.fade > 0.03;
      m.depthWrite = rf.fade > 0.6;
    }
  }

  private updateDoors(dt: number) {
    for (const v of this.doors) {
      const broken = v.door.hp <= 0;
      v.leaf.visible = !broken;
      const target = v.door.open ? Math.PI / 2 * 0.95 : 0;
      v.angle = lerp(v.angle, target, Math.min(1, dt * 10));
      v.pivot.rotation.y = v.base + v.angle;
    }
  }

  private updateBlood() {
    const b = this.game.blood;
    const last = b[b.length - 1];
    if (b.length === this.bloodSeen && last === this.bloodLast) return;
    this.bloodSeen = b.length; this.bloodLast = last;
    const d = this.dummy;
    b.forEach((s, i) => {
      d.position.set(s.x, 0, s.z); d.rotation.set(0, s.rot, 0); d.scale.set(s.s, 1, s.s); d.updateMatrix();
      this.bloodMesh.setMatrixAt(i, d.matrix);
    });
    this.bloodMesh.count = b.length;
    this.bloodMesh.instanceMatrix.needsUpdate = true;
  }

  private updateCharacters(dt: number) {
    const g = this.game, p = g.p, t = this.time;
    // Player.
    const pr = this.player;
    pr.root.position.set(p.x, 0, p.z);
    pr.root.rotation.y = p.face;
    const it = g.equippedItem;
    setWeapon(pr, it ? it.def : "");
    const gun = !!it && defOf(it).kind === "gun";
    pose(pr, {
      phase: p.walkPhase, speed: p.speed, sneak: p.sneaking, swing: p.swing, heavy: g.weapon.weight > 1, shove: p.shove,
      aim: p.aiming, gun, recoil: p.recoil, stagger: p.stagger, sleep: p.sleeping, dead: p.alive ? 0 : 1, t,
    });

    // Zombies: give a rig to each one the player can currently see.
    const used = new Set<Rig>();
    const view = this.zoom * 2.2 + 6;
    for (const z of g.zs) {
      if (z.vis < 0.03 || Math.abs(z.x - this.target.x) + Math.abs(z.z - this.target.z) > view * 1.5) continue;
      let rig = this.rigOf.get(z.id);
      if (!rig) {
        rig = this.rigs.find((r) => !r.root.visible && !used.has(r) && ![...this.rigOf.values()].includes(r));
        if (!rig) { rig = makeRig(); this.rigs.push(rig); this.scene.add(rig.root); }
        this.rigOf.set(z.id, rig);
        setLook(rig, z.look, hash(z.id) < 0.6);
      }
      used.add(rig);
      rig.root.visible = true;
      rig.root.position.set(z.x, 0, z.z);
      rig.root.rotation.y = z.face;
      setOpacity(rig, Math.min(1, z.vis * 1.2));
      const fall = z.state === "dead" ? Math.min(1, z.deadT * 2.5) : 0;
      pose(rig, {
        phase: z.walkPhase, speed: z.state === "idle" || z.lunge > 0 ? 0 : z.speed * 1.4, zombie: true, lunge: z.lunge > 0 ? 1 - z.lunge / 0.55 : 0,
        down: z.state === "down" ? 1 : 0, dead: fall, t: t + z.id, limp: hash(z.id + 9) < 0.4 ? 0.7 : 0,
      });
      rig.mats.skin.emissive.setRGB(z.hitFlash * 0.5, 0, 0);
    }
    for (const [id, rig] of this.rigOf) if (!used.has(rig)) { rig.root.visible = false; this.rigOf.delete(id); }
    void dt;
  }

  private updateFx(dt: number) {
    for (const e of this.game.fx) {
      if (e.t === "shot") {
        const geo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(e.x, 1.25, e.z), new THREE.Vector3(e.tx, 1.1, e.tz)]);
        const line = new THREE.Line(geo, new THREE.LineBasicMaterial({ color: 0xffe8a0, transparent: true, opacity: 0.9 }));
        this.scene.add(line);
        this.tracers.push({ line, t: 0.08 });
        this.muzzle.position.set(e.x + Math.sin(this.game.p.face) * 0.6, 1.3, e.z + Math.cos(this.game.p.face) * 0.6);
        this.muzzle.intensity = 30;
      }
    }
    this.tracers = this.tracers.filter((tr) => {
      tr.t -= dt;
      (tr.line.material as THREE.LineBasicMaterial).opacity = Math.max(0, tr.t / 0.08);
      if (tr.t > 0) return true;
      this.scene.remove(tr.line); tr.line.geometry.dispose(); (tr.line.material as THREE.Material).dispose();
      return false;
    });
  }

  dispose() {
    this.scene.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.geometry) m.geometry.dispose();
      const mats = Array.isArray(m.material) ? m.material : m.material ? [m.material] : [];
      for (const mt of mats) { for (const v of Object.values(mt)) if (v instanceof THREE.Texture) v.dispose(); mt.dispose(); }
    });
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}

/** A pitched roof with its ridge along the building's longer side, with eaves overhanging the walls. */
function gableRoof(b: Building) {
  const o = 0.35, y0 = WALL_H;
  const alongX = b.x1 - b.x0 >= b.z1 - b.z0;
  const L0 = (alongX ? b.x0 : b.z0) - o, L1 = (alongX ? b.x1 : b.z1) + o;
  const S0 = (alongX ? b.z0 : b.x0) - o, S1 = (alongX ? b.z1 : b.x1) + o;
  const mid = (S0 + S1) / 2, rise = (S1 - S0) * 0.3;
  const slope = Math.hypot(mid - S0, rise);
  const P = (l: number, y: number, s: number) => (alongX ? [l, y, s] : [s, y, l]);
  const pos: number[] = [], uv: number[] = [];
  const quad = (a: number[], b2: number[], c: number[], d: number[], uvs: number[][]) => {
    pos.push(...a, ...b2, ...c, ...a, ...c, ...d);
    for (const k of [0, 1, 2, 0, 2, 3]) uv.push(...uvs[k]);
  };
  const len = L1 - L0;
  quad(P(L0, y0, S0), P(L1, y0, S0), P(L1, y0 + rise, mid), P(L0, y0 + rise, mid), [[0, 0], [len, 0], [len, slope], [0, slope]]);
  quad(P(L1, y0, S1), P(L0, y0, S1), P(L0, y0 + rise, mid), P(L1, y0 + rise, mid), [[0, 0], [len, 0], [len, slope], [0, slope]]);
  // Gable ends, set in from the eaves.
  for (const l of [L0 + o, L1 - o]) {
    pos.push(...P(l, y0, S0 + o), ...P(l, y0, S1 - o), ...P(l, y0 + rise * ((mid - S0 - o) / (mid - S0)), mid));
    uv.push(0, 0, 0, 0, 0, 0);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  g.computeVertexNormals();
  return g;
}
