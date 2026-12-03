import {
  getRelaySockets,
  joinRoom,
  selfId,
  type JoinRoomConfig,
} from "trystero/nostr";
import type { Env } from "../types/net";
export { selfId };
export interface Room {
  send: (e: Env, to?: string) => void;
  leave: () => void;
  /** Route each connected peer's connection uses (see linkType). */
  linkTypes: () => Promise<Record<string, LinkType>>;
}
/**
 * Signalling relays: peers find each other through these, and every client uses all of them, so one working relay in common
 * is enough. Pinned because Trystero's default list includes relays that are down or reject its events.
 * The first five delivered a test offer; the rest answered subscriptions when probed (Dec 2026). More relays = fewer
 * "sometimes can't join" failures when a few are slow or down. Every client must use the same list (it ships with the build).
 */
const RELAY_URLS = [
  // Verified to deliver Trystero WebRTC offers
  "nos.lol",
  "nostr.sathoarder.com",
  "relay.mostro.network",
  "nostr.data.haus",
  "yabu.me/v2",
  // Verified online strfry relays (note: damus/primal may rate-limit rapid bursts)
  "nostr.rblb.it",
  "relay.damus.io",
  "relay.primal.net",
  // Additional open-write public relays
  "nostr.mom",
  "relay.snort.social",
  "relay.layer.systems",
  "nostr.oxtr.dev",
  "nostr.bitcoiner.social",
  "relay.wellorder.net",
].map((h) => "wss://" + h);
/** True if at least one signalling relay is connected. */
export const relayConnected = () =>
  Object.values(getRelaySockets() as Record<string, WebSocket>).some(
    (s) => s.readyState === WebSocket.OPEN,
  );
/**
 * Short-lived TURN credentials from our own /api/turn (Cloudflare), fetched once at startup and refreshed before they expire.
 * Rooms opened before they arrive use only the static VITE_TURN_* servers; the join retry reopens with them later.
 */
type IceServer = {
  urls: string | string[];
  username?: string;
  credential?: string;
};
let fetchedTurn: IceServer[] | null = null;
function loadTurn() {
  if (typeof fetch === "undefined" || typeof window === "undefined") return;
  fetch("/api/turn", { cache: "no-store" })
    .then((r) => (r.ok ? r.json() : null))
    .then((d: { iceServers?: IceServer[]; ttl?: number } | null) => {
      if (d?.iceServers?.length) fetchedTurn = d.iceServers;
      if (d?.ttl) setTimeout(loadTurn, Math.max(60, d.ttl - 600) * 1000);
    })
    .catch(() => {});
}
loadTurn();

/** Typed, game-agnostic Trystero wrapper. One data channel ("m") carries every typed message. */
export function openRoom(
  code: string,
  onMsg: (e: Env, from: string) => void,
  onJoin: (id: string) => void,
  onLeave: (id: string) => void,
): Room {
  const turnUrls = ((import.meta.env.VITE_TURN_URL as string | undefined) ?? "")
    .split(",")
    .map((u) => u.trim())
    .filter(Boolean);
  const turnConfig = turnUrls.length
    ? [
        {
          urls: turnUrls,
          username: import.meta.env.VITE_TURN_USER as string,
          credential: import.meta.env.VITE_TURN_PASS as string,
        },
      ]
    : [];
  if (fetchedTurn?.length)
    turnConfig.push(
      ...fetchedTurn.map((s) => ({
        urls: Array.isArray(s.urls) ? s.urls : [s.urls],
        username: s.username ?? "",
        credential: s.credential ?? "",
      })),
    );
  const config: JoinRoomConfig = {
    appId: (import.meta.env.VITE_APP_ID as string) || "lucky-debt-hub-v1",
    relayConfig: { urls: RELAY_URLS },
    turnConfig,
  };
  const room = joinRoom(config, "ld-" + code);
  const action = room.makeAction("m");
  action.onMessage = (e, { peerId }) => onMsg(e as unknown as Env, peerId);
  room.onPeerJoin = onJoin;
  room.onPeerLeave = onLeave;
  return {
    send: (e, to) => {
      void action.send(e as never, to ? { target: to } : undefined);
    },
    leave: () => {
      void room.leave();
    },
    linkTypes: async () => {
      const peers = (room as { getPeers?: () => Record<string, RTCPeerConnection> }).getPeers?.() ?? {};
      const out: Record<string, LinkType> = {};
      await Promise.all(Object.entries(peers).map(async ([id, pc]) => { out[id] = await linkType(pc); }));
      return out;
    },
  };
}

/**
 * How a peer connection actually travels, from the browser's own stats for the selected route:
 * "local" = same network, "direct" = straight over the internet (STUN), "relay" = through a TURN server (uses TURN data).
 */
export type LinkType = "local" | "direct" | "relay" | "connecting";
async function linkType(pc: RTCPeerConnection): Promise<LinkType> {
  try {
    const stats = await pc.getStats();
    let pair: RTCIceCandidatePairStats | undefined;
    stats.forEach((s) => {
      if (s.type === "transport" && s.selectedCandidatePairId) pair = stats.get(s.selectedCandidatePairId);
    });
    if (!pair) stats.forEach((s) => { if (s.type === "candidate-pair" && s.state === "succeeded" && (s.nominated || s.selected)) pair ??= s; });
    if (!pair) return "connecting";
    const kind = (id?: string) => (id ? (stats.get(id) as { candidateType?: string } | undefined)?.candidateType : undefined);
    const a = kind(pair.localCandidateId), b = kind(pair.remoteCandidateId);
    if (a === "relay" || b === "relay") return "relay";
    if (a === "host" && b === "host") return "local";
    return "direct";
  } catch {
    return "connecting";
  }
}
