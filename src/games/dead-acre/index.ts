import { lazy } from "react";
import { isNum, isRec } from "../../multiplayer/guards";
import type { GameModule, GameNet } from "../../types/game";

/**
 * Dead Acre: an isometric zombie survival game. This first version is a single-player foundation:
 * each player in the party survives in their own copy of the same town (same seed). The host only picks the seed.
 */
export interface DaState { seed: number }
export type DaAction = { t: "NOOP" };

const net: GameNet<DaState, DaAction> = {
  isState: (x): x is DaState => isRec(x) && isNum(x.seed),
  isAction: (x): x is DaAction => isRec(x) && x.t === "NOOP",
  createHost() {
    const state: DaState = { seed: Math.floor(Math.random() * 2147483647) };
    return { state: () => state, onAction() {}, dispose() {} };
  },
};

const BEST_KEY = "dead-acre-best";
export const saveBest = (hours: number) => {
  try { if (hours > Number(localStorage.getItem(BEST_KEY) ?? 0)) localStorage.setItem(BEST_KEY, String(Math.floor(hours))); } catch { /* ignore */ }
};

const cover =
  "data:image/svg+xml;utf8," +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 240"><defs><radialGradient id="v" cx=".5" cy=".55" r=".7"><stop offset="0" stop-color="#3b4433"/><stop offset="1" stop-color="#0c0f0b"/></radialGradient></defs><rect width="320" height="240" fill="url(#v)"/><path d="M60 150 L160 100 L260 150 L160 200Z" fill="#4b4f45"/><path d="M110 125 L160 100 L210 125 L210 165 L160 190 L110 165Z" fill="#6b5f50"/><path d="M110 125 L160 150 L160 190 L110 165Z" fill="#8a7d68"/><path d="M160 150 L210 125 L210 165 L160 190Z" fill="#5a5044"/><path d="M100 128 L160 92 L220 128 L160 158Z" fill="#3a3330"/><rect x="138" y="168" width="10" height="16" fill="#1a1410" transform="skewY(26) translate(0,-70)"/><g fill="#7f8a6c"><ellipse cx="80" cy="190" rx="5" ry="3" fill="#000" opacity=".4"/><rect x="76" y="168" width="8" height="20" rx="3"/><circle cx="80" cy="164" r="5"/><rect x="82" y="170" width="12" height="3" rx="1.5"/></g><g fill="#7a836a"><ellipse cx="250" cy="196" rx="5" ry="3" fill="#000" opacity=".4"/><rect x="246" y="174" width="8" height="20" rx="3"/><circle cx="250" cy="170" r="5"/><rect x="236" y="176" width="12" height="3" rx="1.5"/></g><text x="160" y="52" font-family="Georgia,serif" font-size="34" font-weight="700" text-anchor="middle" fill="#d9d2c0" letter-spacing="4">DEAD ACRE</text><text x="160" y="72" font-family="Arial,sans-serif" font-size="11" text-anchor="middle" fill="#9a9a88" letter-spacing="3">HOW LONG WILL YOU LAST?</text></svg>`,
  );

const game: GameModule = {
  id: "dead-acre",
  title: "Dead Acre",
  tagline: "Scavenge. Hide. Survive as long as you can.",
  cover,
  minPlayers: 1,
  maxPlayers: 8,
  category: "Survival",
  tags: ["Singleplayer", "3D", "Zombies"],
  description:
    "An isometric zombie survival sandbox. Loot houses for food, water and weapons, keep your hunger, thirst and fatigue in check, and treat your wounds before they kill you. Zombies hear your footsteps, see you in daylight, bash down doors, and a single bite means infection.",
  howTo: [
    "Search fridges, counters, wardrobes and car trunks for supplies (E). Drink from sinks while the water is still on.",
    "Equip a weapon from your inventory. Fists barely hurt; a bat or crowbar knocks zombies down. Hit downed zombies to finish them.",
    "Running and fighting make noise that draws zombies. Sneak to stay unseen, close doors behind you, and avoid fighting crowds.",
    "Bandage bleeding wounds quickly. A bite always infects you; the infection is fatal within a couple of days.",
    "Sleep in a bed when tired, but only where no zombies are nearby. How long can you last?",
  ],
  controls: [
    "WASD to move, Shift to run, C to toggle sneaking",
    "Left-click to attack toward the cursor, hold right-click to aim",
    "Space to shove, E to interact, F flashlight, R reload",
    "Tab or I for inventory, H for health, mouse wheel to zoom",
  ],
  notice: "Early foundation build. In a party everyone survives in their own copy of the same town; shared co-op comes later.",
  best: () => {
    try { const h = Number(localStorage.getItem(BEST_KEY) ?? 0); return h ? `Best: ${Math.floor(h / 24)}d ${h % 24}h survived` : null; } catch { return null; }
  },
  Component: lazy(() => import("./ui/DeadAcre")),
  net,
};
export default game;
