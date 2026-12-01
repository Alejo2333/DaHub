import { useEffect, useState } from "react";
import { leave } from "../../../multiplayer/party";
import { useApp } from "../../../stores/app";
import type { ArtilleryState } from "..";
import Battlefield from "./Battlefield";
import { sendAction, useSelfId } from "./hostBridge";

/** Host-bound screen: reads the state the host published, renders it, sends intents. Never mutates state. */
export default function Artillery() {
  const state = useApp((s) => s.gameState as ArtilleryState | null);
  const selfId = useSelfId();
  const stage = state?.stage;
  const [practice, setPractice] = useState(false); // hot-seat sandbox on this machine only (no host involved)

  // Join the lobby (host de-duplicates). Re-send while in the lobby so a late/missed JOIN still lands.
  useEffect(() => {
    if (!state || stage !== "lobby") return;
    sendAction({ t: "JOIN", id: selfId ?? undefined });
    const t = setInterval(() => sendAction({ t: "JOIN", id: selfId ?? undefined }), 3000);
    return () => clearInterval(t);
  }, [stage, selfId, !!state]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!state) return null;
  const exit = () => {
    leave();
    history.replaceState(null, "", "/");
  };
  return (
    <section style={{ position: "relative", width: "100%", height: "100vh" }}>
      {practice ? (
        <Battlefield mode="local" seed={state.seed} />
      ) : state.stage === "lobby" ? (
        <Lobby state={state} selfId={selfId} onPractice={() => setPractice(true)} />
      ) : (
        <Battlefield key={state.seed} mode="net" seed={state.seed} snapshot={state.match} selfId={selfId} send={sendAction} />
      )}
      <button onClick={exit} className="btn-ghost" style={{ position: "absolute", top: 8, right: 8 }}>
        Leave
      </button>
    </section>
  );
}

function Lobby({ state, selfId, onPractice }: { state: ArtilleryState; selfId: string | null; onPractice: () => void }) {
  const joined = selfId ? state.lobby.includes(selfId) : state.lobby.length > 0;
  return (
    <div style={{ height: "100%", display: "grid", placeItems: "center", background: "linear-gradient(#4fb6f5,#d9f2ff)" }}>
      <div style={{ background: "rgba(0,0,0,0.6)", color: "#fff", padding: 24, borderRadius: 14, minWidth: 280, textAlign: "center", fontFamily: "sans-serif" }}>
        <h2 style={{ margin: "0 0 8px" }}>Artillery</h2>
        <p style={{ margin: "0 0 12px", opacity: 0.85 }}>
          {state.lobby.length} player{state.lobby.length === 1 ? "" : "s"} in the lobby
          {state.lobby.length < 2 ? " — start alone to play against the AI" : ""}
        </p>
        <button
          className="btn"
          disabled={!joined}
          onClick={() => sendAction({ t: "START" })}
          style={{ padding: "10px 22px", fontSize: 16, fontWeight: 700 }}
        >
          {joined ? "Start match" : "Joining…"}
        </button>
        <div style={{ marginTop: 10 }}>
          <button className="btn-ghost" onClick={onPractice}>Hot-seat practice (this screen only)</button>
        </div>
      </div>
    </div>
  );
}
