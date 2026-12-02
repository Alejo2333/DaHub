/** Game modes. Pure data read by Match (rules) and the lobby (labels). */
export type ModeId = "ffa" | "teams" | "coop" | "tide" | "hardcore";
export const MODE_IDS: readonly ModeId[] = ["ffa", "teams", "coop", "tide", "hardcore"];
export const isModeId = (x: unknown): x is ModeId => typeof x === "string" && (MODE_IDS as readonly string[]).includes(x);

export interface ModeDef {
  id: ModeId;
  name: string;
  emoji: string;
  blurb: string;
  /** Characters belong to teams (0 / 1); the last team standing wins. */
  teams: boolean;
  /** All humans on team 0 against an AI squad. */
  coop: boolean;
  health: number;
  /** Aim guide length multiplier (0 = no guide). */
  preview: number;
  windScale: number;
  /** Water rises this many px after every full round (0 = off), starting with round `tideFrom`. */
  tideRise: number;
  tideFrom: number;
  ultCharge: number;
}

export const MODES: Record<ModeId, ModeDef> = {
  ffa: { id: "ffa", name: "Free-for-All", emoji: "💥", blurb: "Everyone for themselves. Last soldier standing wins.", teams: false, coop: false, health: 100, preview: 1, windScale: 1, tideRise: 0, tideFrom: 0, ultCharge: 1 },
  teams: { id: "teams", name: "Squad Battle", emoji: "⚔️", blurb: "Alpha vs Bravo. Friendly fire is on. Last squad standing wins.", teams: true, coop: false, health: 100, preview: 1, windScale: 1, tideRise: 0, tideFrom: 0, ultCharge: 1 },
  coop: { id: "coop", name: "Co-op vs AI", emoji: "🤝", blurb: "All players in one squad against a larger AI squad.", teams: true, coop: true, health: 100, preview: 1, windScale: 1, tideRise: 0, tideFrom: 0, ultCharge: 1 },
  tide: { id: "tide", name: "Rising Tide", emoji: "🌊", blurb: "Free-for-all, but the water rises every round. Get high or get wet.", teams: false, coop: false, health: 100, preview: 1, windScale: 1, tideRise: 38, tideFrom: 2, ultCharge: 1.2 },
  hardcore: { id: "hardcore", name: "Hardcore", emoji: "☠️", blurb: "60 HP, no aim guide, stronger wind, slower ultimates.", teams: false, coop: false, health: 60, preview: 0, windScale: 1.4, tideRise: 0, tideFrom: 0, ultCharge: 0.7 },
};

export const TEAM_NAMES = ["Alpha", "Bravo"] as const;
export const TEAM_COLORS = ["#3e7bfa", "#e5484d"] as const;
