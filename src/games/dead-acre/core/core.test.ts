import { describe, expect, it } from "vitest";
import { makeItem } from "./items";
import { Game, type Input, type Zombie } from "./sim";
import { E, W, collide, flowField, generateWorld, idx, lineOfSight } from "./world";

const idle = (p: { x: number; z: number }, extra: Partial<Input> = {}): Input => ({ mx: 0, mz: 0, ax: p.x, az: p.z + 1, run: false, sneak: false, aim: false, attack: false, ...extra });
const run = (g: Game, secs: number, inp: () => Input) => { for (let t = 0; t < secs; t += 0.05) g.update(0.05, inp()); };
/** A game with every zombie removed, so a test can place its own. */
const quiet = (seed = 1234) => { const g = new Game(seed); g.zs.length = 0; return g; };
const addZombie = (g: Game, x: number, z: number, over: Partial<Zombie> = {}) => {
  const z0: Zombie = {
    id: g.zs.length, x, z, face: 0, hp: 100, speed: 1, state: "idle", tx: x, tz: z, timer: 99, memory: 0, seen: false, senseT: 0,
    attackCd: 0, lunge: 0, down: 0, hitFlash: 0, deadT: 0, walkPhase: 0, bang: 0, vis: 0, groanCd: 99,
    look: { skin: 0, shirt: 0, pants: 0, hair: 0, tall: 1, female: false }, ...over,
  };
  g.zs.push(z0);
  return z0;
};
/** Finds an open outdoor spot (no walls or props nearby) to stage a fight in daylight. */
const openSpot = (g: Game) => {
  for (let z = 20; z < W - 20; z++) for (let x = 20; x < W - 20; x++) {
    let ok = true;
    for (let dz = -3; dz <= 3 && ok; dz++) for (let dx = -3; dx <= 3 && ok; dx++) {
      const i = idx(x + dx, z + dz);
      if (g.w.indoor[i] >= 0 || g.w.blocked[i] || g.w.objGrid[i].length || g.w.edgeN[i] || g.w.edgeW[i]) ok = false;
    }
    if (ok) return { x: x + 0.5, z: z + 0.5 };
  }
  throw new Error("no open spot");
};

describe("world generation", () => {
  it("is deterministic for a seed", () => {
    const a = generateWorld(42), b = generateWorld(42), c = generateWorld(43);
    expect(a.ground).toEqual(b.ground);
    expect(a.edgeN).toEqual(b.edgeN);
    expect(a.objs.length).toBe(b.objs.length);
    expect(a.ground).not.toEqual(c.ground);
  });

  it("builds a town with houses, doors, containers and zombies", () => {
    const w = generateWorld(7);
    expect(w.buildings.length).toBeGreaterThan(15);
    expect(w.doors.size).toBeGreaterThan(w.buildings.length);
    expect(w.containers.length).toBeGreaterThan(40);
    expect(w.zombieSpawns.length).toBeGreaterThan(100);
    const s = w.playerSpawn, i = idx(Math.floor(s.x), Math.floor(s.z));
    expect(w.indoor[i]).toBeGreaterThanOrEqual(0);
    expect(w.blocked[i]).toBe(0);
  });

  it("lets you walk to every room of every building through doors", () => {
    for (const seed of [1, 2, 3, 99]) {
      const w = generateWorld(seed);
      // Open all doors, then flood from where the player wakes up. Props cost extra, so count only cheap paths.
      for (const d of w.doors.values()) d.open = true;
      const dist = flowField(w, w.playerSpawn.x, w.playerSpawn.z, 10000);
      const walkable = (i: number) => isFinite(dist[i]) && dist[i] < 2000;
      for (const b of w.buildings) {
        let free = 0, reached = 0;
        for (let z = b.z0; z < b.z1; z++) for (let x = b.x0; x < b.x1; x++) {
          const i = idx(x, z);
          if (w.blocked[i]) continue;
          free++;
          if (walkable(i)) reached++;
        }
        // Furniture can wall off a corner tile, but each building's rooms must be reachable.
        expect(reached / free, `seed ${seed} building ${b.id}`).toBeGreaterThan(0.85);
      }
    }
  });
});

describe("walls", () => {
  const w = generateWorld(5);
  const b = w.buildings[0];
  it("block sight through solid walls but not open air", () => {
    // Find a solid stretch of the north wall.
    let x = b.x0 + 1;
    while (w.edgeN[idx(x, b.z0)] !== E.WALL) x++;
    expect(lineOfSight(w, x + 0.5, b.z0 + 0.5, x + 0.5, b.z0 - 0.8)).toBe(false);
    expect(lineOfSight(w, x + 0.5, b.z0 - 0.5, x + 0.5, b.z0 - 3)).toBe(true);
  });
  it("stop movement", () => {
    let x = b.x0 + 1;
    while (w.edgeN[idx(x, b.z0)] !== E.WALL) x++;
    const p = { x: x + 0.5, z: b.z0 + 0.5 };
    for (let k = 0; k < 60; k++) { p.z -= 0.05; collide(w, p, 0.28); }
    expect(p.z).toBeGreaterThan(b.z0);
  });
});

describe("survival", () => {
  it("hunger and thirst rise over time", () => {
    const g = quiet();
    const h0 = g.p.hunger, t0 = g.p.thirst;
    run(g, 120, () => idle(g.p)); // two game hours
    expect(g.p.hunger).toBeGreaterThan(h0 + 4);
    expect(g.p.thirst).toBeGreaterThan(t0 + 6);
  });

  it("needs a can opener for canned food", () => {
    const g = quiet();
    const beans = makeItem("beans");
    g.p.inv.push(beans);
    g.p.hunger = 60;
    g.use(beans.uid);
    expect(g.p.action).toBeNull();
    g.p.inv.push(makeItem("opener"));
    g.use(beans.uid);
    expect(g.p.action?.kind).toBe("eat");
    run(g, 3, () => idle(g.p));
    expect(g.p.hunger).toBeLessThan(30);
    expect(g.p.inv.includes(beans)).toBe(false);
  });

  it("a bandage stops bleeding", () => {
    const g = quiet();
    g.p.wounds.push({ id: 1, part: "left forearm", kind: "laceration", bleeding: true, bandaged: false, disinfected: false, heal: 20 });
    const b = makeItem("bandage");
    g.p.inv.push(b);
    g.use(b.uid);
    run(g, 3, () => idle(g.p));
    expect(g.p.wounds[0].bandaged).toBe(true);
    expect(g.p.wounds[0].bleeding).toBe(false);
  });
});

describe("zombies", () => {
  it("chase and hurt a player who stands still", () => {
    const g = quiet();
    const s = openSpot(g);
    g.p.x = s.x; g.p.z = s.z;
    addZombie(g, s.x, s.z + 2, { face: Math.PI });
    run(g, 25, () => idle(g.p));
    expect(g.p.wounds.length + (100 - g.p.hp)).toBeGreaterThan(0);
  });

  it("can be beaten to death with a bat", () => {
    const g = quiet();
    const s = openSpot(g);
    g.p.x = s.x; g.p.z = s.z;
    const bat = makeItem("bat");
    g.p.inv.push(bat);
    g.use(bat.uid);
    const z = addZombie(g, s.x, s.z + 1.2, { face: Math.PI, hp: 100 });
    run(g, 12, () => idle(g.p, { ax: z.x, az: z.z, attack: z.state !== "dead" }));
    expect(z.state).toBe("dead");
    expect(g.p.kills).toBe(1);
    expect(bat.cond).toBeLessThan(100);
  });

  it("come to investigate a gunshot", () => {
    const g = quiet();
    const s = openSpot(g);
    g.p.x = s.x; g.p.z = s.z;
    const gun = makeItem("pistol", 5);
    g.p.inv.push(gun);
    g.use(gun.uid);
    // Behind the player and out of sight, but well within earshot.
    const z = addZombie(g, s.x - 20, s.z, { face: Math.PI / 2 });
    g.update(0.05, idle(g.p, { ax: s.x + 5, az: s.z, attack: true }));
    expect(gun.cond).toBe(4);
    g.update(0.05, idle(g.p));
    expect(["investigate", "chase"]).toContain(z.state);
  });

  it("don't notice a sneaking player behind them at night as easily", () => {
    const g = quiet();
    const s = openSpot(g);
    g.time = 15 * 60; // midnight
    g.p.x = s.x; g.p.z = s.z;
    const z = addZombie(g, s.x, s.z + 5, { face: 0 }); // facing away
    run(g, 3, () => idle(g.p, { sneak: true }));
    expect(z.state).not.toBe("chase");
  });
});
