import { lazy } from "react";
import { isRec } from "../../multiplayer/guards";
import type { GameModule, GameNet } from "../../types/game";
import { CONFIG } from "./config";
import { isWeaponId, type WeaponId } from "./core/weapons";
import { Match, type MatchPlayer, type MatchSnapshot, type PlayerInput } from "./core/match";

/**
 * Artillery: 2D turn-based artillery game (Worms / DDTank inspired).
 * Phase 7: the HOST runs the one real Match (core/match.ts) at 60 Hz and publishes snapshots (~20 Hz). Clients only send intents
 * (INPUT / JUMP / AIM / FIRE / PASS) and render what they receive (core/view.ts). Game logic stays in ./core (pure TS).
 */

const MAX_PLAYERS = 6;

/** What every player can see. The host sends it whenever it changes. */
export interface ArtilleryState {
  v: 7; // state version marker
  seed: number;
  stage: "lobby" | "play";
  /** Host player ids that have joined (lobby order = turn order). */
  lobby: string[];
  match: MatchSnapshot | null;
}

export type ArtilleryAction =
  | { t: "JOIN"; id?: string }
  | { t: "START" }
  | { t: "RESTART" }
  | ({ t: "INPUT" } & PlayerInput)
  | { t: "JUMP" }
  | { t: "AIM"; x: number; y: number }
  | { t: "FIRE" }
  | { t: "SELECT"; w: WeaponId }
  | { t: "PASS" };

const bool = (v: unknown) => v === true;
const isInput = (x: Record<string, unknown>) => ["left", "right", "angleUp", "angleDown", "powerUp", "powerDown", "fine"].every((k) => typeof x[k] === "boolean");

const net: GameNet<ArtilleryState, ArtilleryAction> = {
  isState: (x): x is ArtilleryState =>
    isRec(x) && x.v === 7 && Number.isInteger(x.seed) && (x.stage === "lobby" || x.stage === "play") && Array.isArray(x.lobby) &&
    (x.stage === "lobby" || (isRec(x.match) && Array.isArray(x.match.chars) && Array.isArray(x.match.craters))),
  isAction: (x): x is ArtilleryAction => {
    if (!isRec(x)) return false;
    switch (x.t) {
      case "JOIN": return x.id === undefined || typeof x.id === "string";
      case "START": case "RESTART": case "JUMP": case "FIRE": case "PASS": return true;
      case "INPUT": return isInput(x);
      case "SELECT": return isWeaponId(x.w);
      case "AIM": return Number.isFinite(x.x) && Number.isFinite(x.y);
      default: return false;
    }
  },
  createHost(ctx) {
    const newSeed = () => Math.floor(Math.random() * 2 ** 31);
    // Seed is chosen on the host only; clients never roll their own.
    let seed = newSeed();
    let stage: "lobby" | "play" = "lobby";
    const lobby: string[] = [];
    let match: Match | null = null;
    let timer: ReturnType<typeof setInterval> | null = null;

    const stop = () => { if (timer !== null) { clearInterval(timer); timer = null; } };
    const run = () => {
      stop();
      let last = Date.now(), acc = 0, sinceSend = 0;
      const dt = CONFIG.character.fixedDt, every = 1 / CONFIG.match.snapshotHz;
      timer = setInterval(() => {
        if (!match) return;
        const now = Date.now();
        const el = Math.min(0.25, (now - last) / 1000);
        last = now;
        acc += el; sinceSend += el;
        while (acc >= dt) { acc -= dt; match.step(dt); }
        if (sinceSend >= every) { sinceSend = 0; ctx.publish(); }
      }, 1000 / 60);
    };

    /**
     * ASSUMPTION (host types were not available): the host calls onAction(<sender id>, <action>) and onPlayerLeave(<id>).
     * Arguments are located by type rather than position so either argument order works. If the sender id can't be found,
     * a JOIN's own `id` is used. Fix in ONE place (here) once the real GameNet signature is confirmed.
     */
    const parse = (args: unknown[]) => {
      const action = args.find((a) => net.isAction(a)) as ArtilleryAction | undefined;
      const from = args.find((a): a is string => typeof a === "string");
      return { action, from: from ?? (action?.t === "JOIN" ? action.id : undefined) };
    };

    const start = () => {
      const humans = lobby.slice(0, MAX_PLAYERS);
      const players: MatchPlayer[] = humans.map((owner) => ({ owner }));
      // Solo: AI opponent(s) to shoot at. Always at least 2 characters.
      if (humans.length < 2) for (let i = 0; i < CONFIG.match.soloBots; i++) players.push({ owner: null, name: "AI" });
      while (players.length < 2) players.push({ owner: null, name: "AI" });
      seed = newSeed();
      match = new Match(seed, players);
      stage = "play";
      run();
    };

    return {
      state: (): ArtilleryState => ({ v: 7, seed, stage, lobby, match: match ? match.snapshot() : null }),
      onAction(...args: unknown[]) {
        const { action: a, from } = parse(args);
        if (!a || !from) return;
        if (a.t === "JOIN") {
          if (stage === "lobby" && !lobby.includes(from) && lobby.length < MAX_PLAYERS) lobby.push(from);
        } else if (a.t === "START") {
          if (stage === "lobby" && lobby.includes(from)) start();
        } else if (a.t === "RESTART") {
          if (match?.over && lobby.includes(from)) { stop(); match = null; stage = "lobby"; seed = newSeed(); }
        } else if (match) {
          const c = match.current;
          if (c && match.owners.get(c.id) === from) { // only the owner of the ACTIVE character can act; Match re-validates the turn
            if (a.t === "INPUT") match.setInput(c.id, { left: bool(a.left), right: bool(a.right), angleUp: bool(a.angleUp), angleDown: bool(a.angleDown), powerUp: bool(a.powerUp), powerDown: bool(a.powerDown), fine: bool(a.fine) });
            else if (a.t === "JUMP") match.jump(c.id);
            else if (a.t === "AIM") match.aimPoint(c.id, a.x, a.y);
            else if (a.t === "SELECT") match.select(c.id, a.w);
            else if (a.t === "FIRE") match.fire(c.id);
            else if (a.t === "PASS") match.pass(c.id);
          }
        }
        ctx.publish();
      },
      onPlayerLeave(...args: unknown[]) {
        const id = args.find((a): a is string => typeof a === "string");
        if (id) {
          const i = lobby.indexOf(id);
          if (i >= 0 && stage === "lobby") lobby.splice(i, 1);
          match?.removeOwner(id);
        }
        ctx.publish();
      },
      dispose() {
        stop(); // the match timer must never outlive the game
      },
    };
  },
};

const cover =
  "data:image/svg+xml;utf8," +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 240"><rect width="320" height="240" fill="#4fb6f5"/><path d="M0 170 Q80 110 160 150 T320 140 V240 H0Z" fill="#4eb23e"/><path d="M0 200 Q100 170 200 195 T320 190 V240 H0Z" fill="#8a5a34"/><circle cx="250" cy="55" r="22" fill="#ffd84d"/></svg>`,
  );

const game: GameModule = {
  id: "artillery",
  title: "Artillery",
  tagline: "Aim, fire, and reshape the battlefield.",
  cover,
  minPlayers: 1,
  maxPlayers: 6,
  category: "Party", // TODO: use a better category if your host's GameModule type allows it
  tags: ["Multiplayer"],
  description: "Turn-based artillery combat on destructible terrain.",
  howTo: ["Take turns: move up to 2 m, aim, set power and fire once per turn (30 s timer). The dotted aim guide shows only the opening of the shell's path, so judge the landing using angle, power and wind. Pick a weapon (1-4 / Tab): Shell, Heavy (2), Mini, Grenade (3, bounces, 3 s fuse). Explosions carve craters, knock characters back and deal damage. Drowning is instant defeat. Last one standing wins."],
  controls: ["A/D or Left/Right: move", "W: jump", "Up/Down: aim angle (Shift = fine)", "Q/E: power", "1-4 or Tab: choose weapon", "Right-mouse drag: aim with mouse", "Space or FIRE button: fire", "Enter: pass your turn", "Drag or I/J/K/L: pan camera", "Wheel: zoom", "G: debug", "Home: reset camera"],
  Component: lazy(() => import("./ui/Artillery")),
  net,
};
export default game;
