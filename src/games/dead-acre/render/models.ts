import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { ObjKind } from "../core/world";

/** One piece of a prop: geometry already placed in the prop's local space (footprint centred on the origin, front facing +z). */
export interface Part { geo: THREE.BufferGeometry; color: number; tint?: boolean; rough?: number; metal?: number; transparent?: boolean; shadow?: boolean }

const box = (w: number, h: number, d: number, x = 0, y = 0, z = 0) => new THREE.BoxGeometry(w, h, d).translate(x, y, z);
const cyl = (rt: number, rb: number, h: number, x = 0, y = 0, z = 0, seg = 10) => new THREE.CylinderGeometry(rt, rb, h, seg).translate(x, y, z);
const merge = (...g: THREE.BufferGeometry[]) => {
  // mergeGeometries needs matching attributes; strip to position/normal/uv.
  const clean = g.map((x) => { const n = x.index ? x.toNonIndexed() : x; for (const k of Object.keys(n.attributes)) if (!["position", "normal", "uv"].includes(k)) n.deleteAttribute(k); return n; });
  return mergeGeometries(clean)!;
};
/** Lumpy foliage: an icosphere with its vertices pushed in and out. */
function blob(r: number, x: number, y: number, z: number, seed: number, sy = 0.85) {
  const g = new THREE.IcosahedronGeometry(r, 2);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const vx = p.getX(i), vy = p.getY(i), vz = p.getZ(i);
    const n = 1 + 0.16 * Math.sin(vx * 5.1 + seed) * Math.cos(vz * 4.3 + seed * 2) + 0.08 * Math.sin(vy * 9 + seed);
    p.setXYZ(i, vx * n, vy * n * sy, vz * n);
  }
  g.computeVertexNormals();
  return g.translate(x, y, z);
}

const WOOD = 0x7a5838, DARK_WOOD = 0x5a3e28, WHITE = 0xe4e2dc, STEEL = 0x8c9094;

export const MODELS: Record<ObjKind, Part[]> = {
  tree: [
    { geo: cyl(0.1, 0.17, 2.4, 0, 1.2, 0, 8), color: 0x4a3a2c, rough: 1 },
    { geo: merge(blob(1.25, 0, 3.0, 0, 1), blob(0.95, 0.6, 2.5, 0.3, 2), blob(0.85, -0.5, 3.5, -0.2, 3), blob(0.8, 0.1, 2.4, -0.7, 4)), color: 0xffffff, tint: true, rough: 0.95 },
  ],
  pine: [
    { geo: cyl(0.08, 0.14, 1.6, 0, 0.8, 0, 7), color: 0x3e3024, rough: 1 },
    { geo: merge(cyl(0, 1.25, 2.0, 0, 2.0, 0, 9), cyl(0, 1.0, 1.8, 0, 3.0, 0, 9), cyl(0, 0.68, 1.5, 0, 3.9, 0, 9)), color: 0xffffff, tint: true, rough: 0.95 },
  ],
  bush: [{ geo: merge(blob(0.55, 0, 0.38, 0, 5, 0.7), blob(0.4, 0.3, 0.3, 0.2, 6, 0.7)), color: 0xffffff, tint: true, rough: 0.95 }],
  car: [
    { geo: box(1.8, 0.62, 4.2, 0, 0.62, 0), color: 0xffffff, tint: true, rough: 0.35, metal: 0.45 },
    { geo: box(1.56, 0.5, 2.1, 0, 1.17, -0.25), color: 0xffffff, tint: true, rough: 0.35, metal: 0.45 },
    { geo: merge(box(1.6, 0.4, 1.95, 0, 1.18, -0.25), box(1.4, 0.38, 0.06, 0, 1.15, 0.82)), color: 0x1a2228, rough: 0.08, metal: 0.85 },
    { geo: merge(...[[-0.84, 1.35], [0.84, 1.35], [-0.84, -1.35], [0.84, -1.35]].map(([x, z]) => new THREE.CylinderGeometry(0.33, 0.33, 0.22, 14).rotateZ(Math.PI / 2).translate(x, 0.33, z))), color: 0x161616, rough: 0.9 },
    { geo: merge(box(0.35, 0.12, 0.04, -0.6, 0.72, 2.1), box(0.35, 0.12, 0.04, 0.6, 0.72, 2.1)), color: 0xe8e4d0, rough: 0.2 },
    { geo: merge(box(0.35, 0.1, 0.04, -0.62, 0.75, -2.1), box(0.35, 0.1, 0.04, 0.62, 0.75, -2.1)), color: 0x7a1010, rough: 0.3 },
  ],
  fridge: [
    { geo: box(0.78, 1.8, 0.68, 0, 0.9, -0.12), color: WHITE, rough: 0.3 },
    { geo: merge(box(0.03, 0.4, 0.04, 0.3, 1.35, 0.24), box(0.03, 0.3, 0.04, 0.3, 0.7, 0.24), box(0.78, 0.01, 0.01, 0, 1.12, 0.225)), color: 0x9a9a9a, metal: 0.6, rough: 0.3 },
  ],
  counter: [
    { geo: box(0.95, 0.84, 0.62, 0, 0.42, -0.15), color: 0x8a6a48, rough: 0.7 },
    { geo: box(0.97, 0.04, 0.66, 0, 0.86, -0.14), color: 0x3c3a36, rough: 0.35 },
    { geo: merge(box(0.4, 0.02, 0.02, -0.22, 0.7, 0.165), box(0.4, 0.02, 0.02, 0.22, 0.7, 0.165)), color: STEEL, metal: 0.7, rough: 0.3 },
  ],
  stove: [
    { geo: box(0.76, 0.88, 0.64, 0, 0.44, -0.14), color: 0xdad8d2, rough: 0.35 },
    { geo: merge(box(0.76, 0.03, 0.64, 0, 0.895, -0.14), box(0.6, 0.35, 0.02, 0, 0.45, 0.185)), color: 0x1e1e1e, rough: 0.25 },
  ],
  sink: [
    { geo: box(0.95, 0.84, 0.62, 0, 0.42, -0.15), color: 0x8a6a48, rough: 0.7 },
    { geo: box(0.97, 0.04, 0.66, 0, 0.86, -0.14), color: 0x3c3a36, rough: 0.35 },
    { geo: merge(box(0.5, 0.03, 0.36, 0, 0.885, -0.12), cyl(0.015, 0.015, 0.25, 0, 1.0, -0.38, 6)), color: 0xa8acb0, metal: 0.8, rough: 0.2 },
  ],
  wardrobe: [
    { geo: box(0.9, 2.0, 0.55, 0, 1.0, -0.2), color: 0x6b4a32, rough: 0.75 },
    { geo: merge(box(0.01, 1.9, 0.01, 0, 1.0, 0.075), box(0.03, 0.2, 0.03, -0.06, 1.0, 0.09), box(0.03, 0.2, 0.03, 0.06, 1.0, 0.09)), color: 0x2a1c12, rough: 0.6 },
  ],
  bed: [
    { geo: merge(box(0.95, 0.3, 0.95, 0, 0.15, 0), box(0.95, 0.8, 0.06, 0, 0.4, -0.45)), color: DARK_WOOD, rough: 0.8 },
    { geo: box(0.88, 0.18, 0.86, 0, 0.39, 0.03), color: 0xffffff, tint: true, rough: 0.95 },
    { geo: box(0.6, 0.1, 0.24, 0, 0.53, -0.3), color: 0xeeeae2, rough: 0.95 },
  ],
  nightstand: [
    { geo: box(0.45, 0.55, 0.4, 0, 0.275, -0.2), color: WOOD, rough: 0.75 },
    { geo: merge(cyl(0.06, 0.09, 0.05, 0, 0.58, -0.25, 10), cyl(0.012, 0.012, 0.25, 0, 0.7, -0.25, 6), cyl(0.1, 0.13, 0.15, 0, 0.86, -0.25, 12)), color: 0xd8ccb0, rough: 0.6 },
  ],
  sofa: [
    { geo: merge(box(0.95, 0.42, 0.8, 0, 0.21, 0), box(0.95, 0.5, 0.22, 0, 0.6, -0.3), box(0.14, 0.28, 0.8, -0.42, 0.56, 0), box(0.14, 0.28, 0.8, 0.42, 0.56, 0)), color: 0xffffff, tint: true, rough: 0.95 },
  ],
  table: [
    { geo: merge(box(1.0, 0.05, 1.0, 0, 0.74, 0), ...[[-0.42, -0.42], [0.42, -0.42], [-0.42, 0.42], [0.42, 0.42]].map(([x, z]) => box(0.06, 0.72, 0.06, x, 0.36, z))), color: 0x6b4a30, rough: 0.6 },
  ],
  shelf: [
    { geo: merge(box(0.04, 1.8, 0.42, -0.44, 0.9, -0.2), box(0.04, 1.8, 0.42, 0.44, 0.9, -0.2), box(0.9, 1.8, 0.02, 0, 0.9, -0.4), ...[0.05, 0.5, 0.95, 1.4, 1.78].map((y) => box(0.88, 0.03, 0.42, 0, y, -0.2))), color: 0x8a8278, rough: 0.6, metal: 0.3 },
    { geo: merge(box(0.22, 0.25, 0.3, -0.25, 0.2, -0.2), box(0.18, 0.2, 0.28, 0.1, 0.62, -0.2), box(0.3, 0.3, 0.3, 0.2, 1.12, -0.2), box(0.16, 0.22, 0.26, -0.2, 1.53, -0.22), box(0.14, 0.18, 0.2, 0.25, 0.6, -0.2)), color: 0xffffff, tint: true, rough: 0.8 },
  ],
  crate: [{ geo: merge(box(0.8, 0.7, 0.8, 0, 0.35, 0), box(0.84, 0.06, 0.06, 0, 0.6, 0.4), box(0.84, 0.06, 0.06, 0, 0.1, 0.4)), color: 0x8a6a40, rough: 0.9 }],
  toilet: [
    { geo: merge(cyl(0.17, 0.14, 0.4, 0, 0.2, 0.02, 12), box(0.42, 0.36, 0.18, 0, 0.6, -0.3), cyl(0.2, 0.2, 0.04, 0, 0.42, 0.04, 14)), color: 0xf2f0ec, rough: 0.15 },
  ],
  medicine: [
    { geo: merge(box(0.6, 0.7, 0.2, 0, 1.45, -0.38), box(0.55, 0.85, 0.45, 0, 0.42, -0.22)), color: 0xeae8e2, rough: 0.3 },
    { geo: box(0.5, 0.6, 0.01, 0, 1.45, -0.275), color: 0x9ab0b8, rough: 0.05, metal: 0.9 },
  ],
  fence: [{ geo: merge(box(1.0, 0.08, 0.04, 0, 0.35, 0), box(1.0, 0.08, 0.04, 0, 0.85, 0), box(0.08, 1.05, 0.08, -0.46, 0.52, 0), ...[-0.3, -0.1, 0.1, 0.3].map((x) => box(0.09, 0.95, 0.02, x, 0.55, 0.03))), color: 0xb8ab90, rough: 0.9 }],
  dumpster: [
    { geo: box(1.2, 1.15, 2.0, 0, 0.6, 0), color: 0xffffff, tint: true, rough: 0.6, metal: 0.3 },
    { geo: box(1.25, 0.06, 2.05, 0, 1.2, 0), color: 0x1c1c1c, rough: 0.6 },
  ],
  lamp: [
    { geo: merge(cyl(0.05, 0.07, 4.6, 0, 2.3, 0, 8), box(0.06, 0.06, 1.2, 0, 4.55, 0.6)), color: 0x55585c, rough: 0.5, metal: 0.6 },
    { geo: box(0.3, 0.1, 0.45, 0, 4.48, 1.15), color: 0x2a2c2e, rough: 0.4 },
  ],
  pile: [
    { geo: merge(box(0.32, 0.16, 0.24, 0, 0.08, 0), new THREE.SphereGeometry(0.14, 8, 6).scale(1, 0.7, 1).translate(0.12, 0.09, 0.1)), color: 0x6b5a40, rough: 0.9 },
  ],
};
