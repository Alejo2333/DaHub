import { selfId, sendAction as sendPartyAction } from "../../../multiplayer/party";
import type { ArtilleryAction } from "..";

export function sendAction(a: ArtilleryAction): void {
  sendPartyAction<ArtilleryAction>(a);
}

/** This player's id as the host knows it (the same id the host passes to onAction as the sender). */
export function useSelfId(): string | null {
  return selfId;
}
