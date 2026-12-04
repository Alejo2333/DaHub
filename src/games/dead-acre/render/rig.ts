import * as THREE from "three";

/** A jointed humanoid built from capsules. Roughly 1.75 m tall. Each rig owns its materials so it can be tinted and faded. */
export interface Rig {
  root: THREE.Group;
  body: THREE.Group;
  hips: THREE.Group;
  torso: THREE.Group;
  head: THREE.Group;
  armL: THREE.Group; armR: THREE.Group; foreL: THREE.Group; foreR: THREE.Group;
  legL: THREE.Group; legR: THREE.Group; shinL: THREE.Group; shinR: THREE.Group;
  hand: THREE.Group;
  mats: { skin: THREE.MeshStandardMaterial; shirt: THREE.MeshStandardMaterial; pants: THREE.MeshStandardMaterial; hair: THREE.MeshStandardMaterial; shoe: THREE.MeshStandardMaterial; blood: THREE.MeshStandardMaterial };
  weapon: string;
  opacity: number;
}

const geo = {
  upperArm: new THREE.CapsuleGeometry(0.055, 0.22, 4, 8).translate(0, -0.15, 0),
  foreArm: new THREE.CapsuleGeometry(0.048, 0.2, 4, 8).translate(0, -0.13, 0),
  hand: new THREE.SphereGeometry(0.05, 8, 6).scale(0.8, 1.2, 0.6),
  thigh: new THREE.CapsuleGeometry(0.075, 0.3, 4, 8).translate(0, -0.21, 0),
  shin: new THREE.CapsuleGeometry(0.06, 0.32, 4, 8).translate(0, -0.21, 0),
  shoe: new THREE.BoxGeometry(0.1, 0.07, 0.24).translate(0, -0.035, 0.04),
  torso: new THREE.CapsuleGeometry(0.17, 0.3, 4, 10).scale(1, 1, 0.62),
  pelvis: new THREE.CapsuleGeometry(0.15, 0.06, 4, 10).scale(1, 1, 0.65),
  neck: new THREE.CylinderGeometry(0.05, 0.055, 0.1, 8),
  head: new THREE.SphereGeometry(0.105, 14, 10).scale(0.92, 1.1, 1),
  hair: new THREE.SphereGeometry(0.112, 12, 8, 0, Math.PI * 2, 0, Math.PI * 0.55).scale(0.95, 1.08, 1.05),
  hairLong: new THREE.CylinderGeometry(0.1, 0.115, 0.22, 10, 1, true, Math.PI * 0.6, Math.PI * 1.8),
  blood: new THREE.SphereGeometry(0.07, 6, 4).scale(1.3, 1.8, 0.3),
};

const weaponGeo: Record<string, THREE.BufferGeometry> = {
  bat: new THREE.CylinderGeometry(0.035, 0.018, 0.8, 8).translate(0, 0.38, 0),
  crowbar: new THREE.CylinderGeometry(0.012, 0.012, 0.7, 6).translate(0, 0.33, 0),
  knife: new THREE.BoxGeometry(0.02, 0.2, 0.035).translate(0, 0.12, 0),
  hammer: new THREE.CylinderGeometry(0.015, 0.015, 0.32, 6).translate(0, 0.14, 0),
  pan: new THREE.CylinderGeometry(0.012, 0.012, 0.22, 6).translate(0, 0.1, 0),
  pistol: new THREE.BoxGeometry(0.035, 0.12, 0.17).translate(0, 0.02, 0.06),
};
const weaponHead: Record<string, [THREE.BufferGeometry, number]> = {
  hammer: [new THREE.BoxGeometry(0.12, 0.04, 0.04).translate(0, 0.3, 0), 0x555555],
  pan: [new THREE.CylinderGeometry(0.12, 0.1, 0.04, 14).rotateX(Math.PI / 2).translate(0, 0.32, 0), 0x2a2a2a],
  knife: [new THREE.BoxGeometry(0.025, 0.09, 0.03).translate(0, -0.0, 0), 0x222222],
};
const weaponColor: Record<string, number> = { bat: 0xb08a5a, crowbar: 0x8a2020, knife: 0xc8c8cc, hammer: 0x7a5a3a, pan: 0x333333, pistol: 0x1c1c1e };

function group(parent: THREE.Object3D, x = 0, y = 0, z = 0) { const g = new THREE.Group(); g.position.set(x, y, z); parent.add(g); return g; }
function part(parent: THREE.Object3D, g: THREE.BufferGeometry, m: THREE.Material, x = 0, y = 0, z = 0) {
  const mesh = new THREE.Mesh(g, m); mesh.position.set(x, y, z); mesh.castShadow = true; parent.add(mesh); return mesh;
}

export function makeRig(): Rig {
  const mk = (c: number, rough = 0.85) => new THREE.MeshStandardMaterial({ color: c, roughness: rough, metalness: 0 });
  const mats = { skin: mk(0xc8a080, 0.7), shirt: mk(0x445566), pants: mk(0x333a44), hair: mk(0x3a2a1a, 0.95), shoe: mk(0x1e1a18, 0.6), blood: mk(0x4a0606, 0.4) };
  const root = new THREE.Group();
  const body = group(root);
  const hips = group(body, 0, 0.93, 0);
  part(hips, geo.pelvis, mats.pants, 0, 0.02, 0);
  const torso = group(hips, 0, 0.08, 0);
  part(torso, geo.torso, mats.shirt, 0, 0.27, 0);
  const stain = part(torso, geo.blood, mats.blood, 0.05, 0.3, 0.1); stain.castShadow = false;
  part(torso, geo.neck, mats.skin, 0, 0.55, 0);
  const head = group(torso, 0, 0.6, 0);
  part(head, geo.head, mats.skin, 0, 0.1, 0.01);
  part(head, geo.hair, mats.hair, 0, 0.115, -0.005);
  const armL = group(torso, 0.22, 0.47, 0), armR = group(torso, -0.22, 0.47, 0);
  part(armL, geo.upperArm, mats.shirt); part(armR, geo.upperArm, mats.shirt);
  const foreL = group(armL, 0, -0.3, 0), foreR = group(armR, 0, -0.3, 0);
  part(foreL, geo.foreArm, mats.skin); part(foreR, geo.foreArm, mats.skin);
  part(foreL, geo.hand, mats.skin, 0, -0.29, 0);
  const hand = group(foreR, 0, -0.29, 0);
  part(hand, geo.hand, mats.skin);
  const legL = group(hips, 0.09, -0.02, 0), legR = group(hips, -0.09, -0.02, 0);
  part(legL, geo.thigh, mats.pants); part(legR, geo.thigh, mats.pants);
  const shinL = group(legL, 0, -0.43, 0), shinR = group(legR, 0, -0.43, 0);
  part(shinL, geo.shin, mats.pants); part(shinR, geo.shin, mats.pants);
  part(shinL, geo.shoe, mats.shoe, 0, -0.44, 0); part(shinR, geo.shoe, mats.shoe, 0, -0.44, 0);
  return { root, body, hips, torso, head, armL, armR, foreL, foreR, legL, legR, shinL, shinR, hand, mats, weapon: "", opacity: 1 };
}

export function setLongHair(rig: Rig, on: boolean) {
  let m = rig.head.getObjectByName("long") as THREE.Mesh | undefined;
  if (on && !m) { m = part(rig.head, geo.hairLong, rig.mats.hair, 0, 0.02, -0.01); m.name = "long"; }
  if (m) m.visible = on;
}

export function setWeapon(rig: Rig, id: string) {
  if (rig.weapon === id) return;
  rig.weapon = id;
  rig.hand.children.slice(1).forEach((c) => rig.hand.remove(c));
  const g = weaponGeo[id];
  if (!g) return;
  const holder = new THREE.Group();
  // Held pointing forward out of the fist.
  holder.rotation.x = id === "pistol" ? 0 : Math.PI / 2;
  rig.hand.add(holder);
  const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: weaponColor[id], roughness: id === "crowbar" || id === "knife" ? 0.4 : 0.7, metalness: id === "crowbar" || id === "knife" || id === "pistol" ? 0.6 : 0 }));
  m.castShadow = true;
  holder.add(m);
  const h = weaponHead[id];
  if (h) { const hm = new THREE.Mesh(h[0], new THREE.MeshStandardMaterial({ color: h[1], roughness: 0.5, metalness: 0.5 })); hm.castShadow = true; holder.add(hm); }
}

export function setOpacity(rig: Rig, o: number) {
  if (Math.abs(rig.opacity - o) < 0.01) return;
  rig.opacity = o;
  const transparent = o < 0.99;
  for (const m of Object.values(rig.mats)) { m.opacity = o; if (m.transparent !== transparent) { m.transparent = transparent; m.needsUpdate = true; } }
}

/** Shared pose inputs for any humanoid. Angles in radians. */
export interface Pose {
  phase: number; speed: number;
  zombie?: boolean; lunge?: number; sneak?: boolean;
  swing?: number; heavy?: boolean; shove?: number; aim?: boolean; gun?: boolean; recoil?: number;
  down?: number; dead?: number; stagger?: number; sleep?: boolean; t: number; limp?: number;
}

/** Poses the rig. `down`/`dead` 0..1 blend toward lying on the ground. */
export function pose(rig: Rig, p: Pose) {
  const s = Math.min(1.8, p.speed / 2.4);
  rig.torso.rotation.y = 0;
  const sw = Math.sin(p.phase), sw2 = Math.sin(p.phase + Math.PI);
  const lean = p.zombie ? 0.18 + (p.lunge ?? 0) * 0.45 : p.sneak ? 0.35 : s > 1.2 ? 0.15 : 0.04 * s;
  // Legs: swing at the hip, bend the knee on the back stroke.
  const legAmp = (p.zombie ? 0.45 : 0.62) * Math.min(1, s * 1.3);
  const limp = p.limp ?? 0;
  rig.legL.rotation.x = sw * legAmp * (1 - limp * 0.6) - (p.sneak ? 0.45 : 0);
  rig.legR.rotation.x = sw2 * legAmp - (p.sneak ? 0.45 : 0);
  rig.shinL.rotation.x = Math.max(0, -Math.cos(p.phase)) * legAmp * 1.2 + (p.sneak ? 0.8 : 0);
  rig.shinR.rotation.x = Math.max(0, Math.cos(p.phase)) * legAmp * 1.2 + (p.sneak ? 0.8 : 0);
  rig.hips.position.y = 0.93 - (p.sneak ? 0.2 : 0) + Math.abs(Math.cos(p.phase)) * 0.025 * s;
  rig.torso.rotation.x = lean;
  rig.torso.rotation.z = p.zombie ? Math.sin(p.t * 0.7 + p.phase * 0.5) * 0.08 : 0;
  rig.head.rotation.x = p.zombie ? -0.25 + Math.sin(p.t * 1.3) * 0.1 : -lean * 0.6;
  rig.head.rotation.z = p.zombie ? 0.25 + Math.sin(p.t * 0.9) * 0.12 : 0;

  if (p.zombie) {
    // Arms raised and reaching, swaying out of step with the legs.
    const reach = 1.25 + (p.lunge ?? 0) * 0.35;
    rig.armL.rotation.set(-reach + Math.sin(p.t * 1.7) * 0.12, 0, 0.12);
    rig.armR.rotation.set(-reach * 0.85 + Math.sin(p.t * 1.5 + 1) * 0.15, 0, -0.1);
    rig.foreL.rotation.x = -0.25; rig.foreR.rotation.x = -0.45;
  } else if (p.gun) {
    // Pistol held out in both hands when aiming, at the hip otherwise.
    const up = p.aim ? 1.45 : 0.7;
    rig.armR.rotation.set(-up - (p.recoil ?? 0) * 0.3, 0, 0.1);
    rig.armL.rotation.set(-up + 0.05, 0, -0.45);
    rig.foreR.rotation.x = p.aim ? -0.05 : -0.6; rig.foreL.rotation.x = p.aim ? -0.15 : -0.7;
  } else if ((p.swing ?? 0) > 0) {
    // Swing: wind up behind the shoulder, then strike forward and across.
    const k = 1 - (p.swing ?? 0);
    const strike = k < 0.3 ? -k / 0.3 : (k - 0.3) / 0.7;
    rig.armR.rotation.set(-1.2 - (strike < 0 ? -strike * 1.6 : (1 - strike) * 1.6) + 0.4, 0, -0.3 + strike * 0.8);
    rig.foreR.rotation.x = -0.4;
    rig.armL.rotation.set(-0.6 - (p.heavy ? 0.6 : 0), 0, -0.3);
    rig.foreL.rotation.x = -0.6;
    rig.torso.rotation.y = (strike < 0 ? strike * 0.5 : strike * 0.6 - 0.1);
  } else if ((p.shove ?? 0) > 0) {
    const k = Math.sin((p.shove ?? 0) * Math.PI);
    rig.armL.rotation.set(-1.5 * k - 0.2, 0, -0.1); rig.armR.rotation.set(-1.5 * k - 0.2, 0, 0.1);
    rig.foreL.rotation.x = rig.foreR.rotation.x = -0.3 * (1 - k);
    rig.torso.rotation.x = lean + 0.2 * k;
  } else {
    rig.armL.rotation.set(sw2 * 0.5 * s - (p.sneak ? 0.3 : 0), 0, 0.06);
    rig.armR.rotation.set(sw * 0.5 * s - (p.sneak ? 0.3 : 0) - (rig.weapon ? 0.25 : 0), 0, -0.06);
    rig.foreL.rotation.x = -0.15 - s * 0.35; rig.foreR.rotation.x = -0.15 - s * 0.35 - (rig.weapon ? 0.5 : 0);
  }
  if (p.stagger) rig.torso.rotation.x -= p.stagger * 0.6;

  // Falling over: rotate the whole body about the feet until it lies flat.
  const lie = Math.max(p.down ?? 0, p.dead ?? 0, p.sleep ? 1 : 0);
  rig.body.rotation.x = -lie * Math.PI / 2;
  rig.body.position.y = lie * 0.12;
  if (lie > 0.5) {
    rig.armL.rotation.set(-0.3, 0, 0.9 * lie); rig.armR.rotation.set(-0.2, 0, -1.1 * lie);
    rig.legL.rotation.x = 0.1; rig.legR.rotation.x = -0.15; rig.shinL.rotation.x = 0.2; rig.shinR.rotation.x = 0.05;
    rig.torso.rotation.set(0, 0, 0); rig.head.rotation.set(0, 0, (p.dead ?? 0) * 0.6);
  }
}

export function setLook(rig: Rig, look: { skin: number; shirt: number; pants: number; hair: number; tall: number; female: boolean }, bloody: boolean) {
  rig.mats.skin.color.setHex(look.skin);
  rig.mats.shirt.color.setHex(look.shirt);
  rig.mats.pants.color.setHex(look.pants);
  rig.mats.hair.color.setHex(look.hair);
  rig.root.scale.setScalar(look.tall);
  setLongHair(rig, look.female);
  const stain = rig.torso.children.find((c) => (c as THREE.Mesh).material === rig.mats.blood);
  if (stain) stain.visible = bloody;
}
