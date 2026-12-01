import { describe, expect, it } from "vitest";
import { beginTurn, Character, spawnCharacters } from "../core/character";
import { launchVelocity, muzzlePosition } from "../core/aim";
import { simulateTrajectory } from "../core/ballistics";
import { Terrain } from "../core/terrain";
import { CONFIG } from "../config";

describe("artillery spawns", () => {
  it("randomly places players on islands and ground at varied elevations, deterministically", () => {
    const terrain = Terrain.generate(17);
    const first = spawnCharacters(terrain, 17, 4);
    const second = spawnCharacters(terrain, 17, 4);

    expect(first.map((character) => [character.x, character.y])).toEqual(second.map((character) => [character.x, character.y]));
    expect(first).toHaveLength(4);
    const xs = first.map((character) => character.x);
    expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThan(CONFIG.world.width * 0.5);
    const orderedXs = xs.slice().sort((a, b) => a - b);
    for (let i = 1; i < orderedXs.length; i++) {
      expect(orderedXs[i] - orderedXs[i - 1]).toBeGreaterThanOrEqual(300);
    }
    expect(first.some((character) =>
      terrain.groundSurfaceY(character.x) - character.y > 100,
    )).toBe(true);
    expect(new Set(first.map((character) => Math.round(character.y / 40))).size).toBeGreaterThan(1);
    for (const character of first) {
      expect(terrain.isSolid(character.x, character.y)).toBe(true);
      expect(terrain.isSolid(character.x, character.y - CONFIG.character.height)).toBe(false);
    }
  });

  it("keeps a full six-player match at least 300 pixels apart", () => {
    const characters = spawnCharacters(Terrain.generate(42), 42, 6);
    const xs = characters.map((character) => character.x).sort((a, b) => a - b);

    expect(characters).toHaveLength(6);
    for (let i = 1; i < xs.length; i++) {
      expect(xs[i] - xs[i - 1]).toBeGreaterThanOrEqual(300);
    }
  });

  it("lets a full-power shell cross a long, level stretch of the enlarged map", () => {
    const terrain = new Terrain(CONFIG.world.width, CONFIG.world.height);
    for (let y = 600; y < terrain.height; y++) {
      terrain.mask.fill(1, y * terrain.width, (y + 1) * terrain.width);
    }

    const shooter = new Character("shooter", "Shooter", "#f00", 200, 600);
    beginTurn(shooter);
    shooter.aimAngle = 45;
    shooter.power = 100;
    const muzzle = muzzlePosition(shooter);
    const velocity = launchVelocity(shooter);
    const trajectory = simulateTrajectory(terrain, muzzle.x, muzzle.y, velocity.vx, velocity.vy);

    expect(trajectory.end).toBe("terrain");
    expect(trajectory.hit!.x - shooter.x).toBeGreaterThan(2000);
  });
});
