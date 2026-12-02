import type { UltShotId } from "./weapons";

/**
 * Playable operatives. Each has a small passive and an ultimate that charges over the match (CONFIG.ult).
 * Ultimates are either a special shot (fired like a weapon once armed) or instant (placed on the spot, the turn goes on).
 */
export type ClassId = "operator" | "pilot" | "spotter" | "shield" | "incinerator" | "engineer" | "chemist" | "signal";
export const CLASS_IDS: readonly ClassId[] = ["operator", "pilot", "spotter", "shield", "incinerator", "engineer", "chemist", "signal"];
export const isClassId = (x: unknown): x is ClassId => typeof x === "string" && (CLASS_IDS as readonly string[]).includes(x);

export type UltKind = "drone" | "gunship" | "artillery" | "cover" | "flame" | "turret" | "toxic" | "emp";

export interface ClassDef {
  id: ClassId;
  name: string;
  emoji: string;
  role: string;
  passive: string;
  ultName: string;
  ultText: string;
  ult: UltKind;
  /** The projectile fired when the ultimate is armed; null = instant ultimate. */
  shot: UltShotId | null;
  /** Gear colour used when drawing the soldier. */
  gear: string;
  /* passive numbers */
  previewScale: number;
  moveMeters: number;
  fallScale: number;
  damageTaken: number;
  chargeScale: number;
  fireproof?: boolean;
  gasMask?: boolean;
  empProof?: boolean;
  forecast?: boolean;
  bonusAmmo?: boolean;
}

const base = { previewScale: 1, moveMeters: 2, fallScale: 1, damageTaken: 1, chargeScale: 1 };

export const CLASSES: Record<ClassId, ClassDef> = {
  operator: { ...base, id: "operator", name: "Operator", emoji: "🛰️", role: "Controls drones and battlefield electronics.", passive: "Battle network: ultimate charges 30% faster.", ultName: "Drone Strike", ultText: "Fly a kamikaze drone in a straight line where you aim: no gravity, no wind.", ult: "drone", shot: "drone", gear: "#3b4652", chargeScale: 1.3 },
  pilot: { ...base, id: "pilot", name: "Pilot", emoji: "🚁", role: "Calls in an attack helicopter.", passive: "Parachute: half fall damage, +0.5 m movement.", ultName: "Gunship Run", ultText: "Throw a smoke flare; a gunship strafes the marked area with rockets.", ult: "gunship", shot: "flare", gear: "#5d6b3a", moveMeters: 2.5, fallScale: 0.5 },
  spotter: { ...base, id: "spotter", name: "Spotter", emoji: "🎯", role: "Marks enemy positions.", passive: "Rangefinder: aim guide shows 80% more of the path.", ultName: "Precision Artillery", ultText: "Mark a spot with a flare; three heavy shells land right on it.", ult: "artillery", shot: "flare", gear: "#6b5a3a", previewScale: 1.8 },
  shield: { ...base, id: "shield", name: "Shield", emoji: "🛡️", role: "Carries a portable ballistic shield.", passive: "Ballistic shield: takes 25% less damage.", ultName: "Deploy Cover", ultText: "Instantly build a concrete barricade in front of you, then keep playing your turn.", ult: "cover", shot: null, gear: "#2f3f5a", damageTaken: 0.75 },
  incinerator: { ...base, id: "incinerator", name: "Incinerator", emoji: "🔥", role: "Specialized in area denial.", passive: "Fireproof: immune to flames.", ultName: "Flame Zone", ultText: "Napalm canister: sets the area ablaze for several turns.", ult: "flame", shot: "napalm", gear: "#7a3a22", fireproof: true },
  engineer: { ...base, id: "engineer", name: "Engineer", emoji: "⚙️", role: "Builds battlefield equipment.", passive: "Quartermaster: +1 Heavy and +1 Grenade.", ultName: "Automated Turret", ultText: "Deploy a sentry that fires at the nearest visible enemy on each of your turns.", ult: "turret", shot: null, gear: "#8a6a1e", bonusAmmo: true },
  chemist: { ...base, id: "chemist", name: "Chemist", emoji: "☢️", role: "Uses fictional chemical weapons.", passive: "Gas mask: immune to toxic clouds.", ultName: "Toxic Cloud", ultText: "Canister releases a poison cloud that drifts with the wind.", ult: "toxic", shot: "toxin", gear: "#4a6a2a", gasMask: true },
  signal: { ...base, id: "signal", name: "Signal", emoji: "📡", role: "Electronic-warfare specialist.", passive: "Weather link: sees next turn's wind; immune to EMP.", ultName: "EMP Pulse", ultText: "Jams enemies nearby for a turn: no aim guide, half movement, drained ultimates; fries turrets.", ult: "emp", shot: "emp", gear: "#2a4a5a", empProof: true, forecast: true },
};
