import { useRef, useState, type CSSProperties, type MutableRefObject, type ReactNode } from "react";
import type { PlayerInput } from "../core/match";
import type { Controls } from "./Battlefield";

/**
 * On-screen controls for phones / tablets. Left: a joystick (left / right walk, push up = jump, hold up = jetpack thrust).
 * Right: FIRE (hold to charge), ULT, jetpack, grapple, weapon, pass, emote, and fine angle / power buttons.
 * Aiming by dragging from your soldier and pinch-zoom work on the battlefield itself.
 */
export default function TouchControls({ controls }: { controls: MutableRefObject<Controls | null> }) {
  const c = () => controls.current;
  const pad = useRef<HTMLDivElement>(null);
  const [knob, setKnob] = useState({ x: 0, y: 0 });
  const upHeld = useRef(false);

  const stick = (e: React.PointerEvent) => {
    const r = pad.current!.getBoundingClientRect(), R = r.width / 2;
    let x = e.clientX - r.left - R, y = e.clientY - r.top - R;
    const d = Math.hypot(x, y); if (d > R) { x = (x / d) * R; y = (y / d) * R; }
    setKnob({ x, y });
    c()?.held("left", x < -R * 0.3); c()?.held("right", x > R * 0.3);
    const up = y < -R * 0.5;
    if (up && !upHeld.current) c()?.jump();
    upHeld.current = up; c()?.held("up", up);
  };
  const release = () => { setKnob({ x: 0, y: 0 }); for (const k of ["left", "right", "up"] as const) c()?.held(k, false); upHeld.current = false; };

  const B = ({ label, onDown, onUp, style, hold }: { label: ReactNode; onDown: () => void; onUp?: () => void; style?: CSSProperties; hold?: keyof PlayerInput }) => (
    <button
      onPointerDown={(e) => { e.preventDefault(); (e.target as HTMLElement).setPointerCapture(e.pointerId); if (hold) c()?.held(hold, true); onDown(); }}
      onPointerUp={() => { if (hold) c()?.held(hold, false); onUp?.(); }}
      onPointerCancel={() => { if (hold) c()?.held(hold, false); onUp?.(); }}
      onContextMenu={(e) => e.preventDefault()}
      style={{ width: 52, height: 52, borderRadius: 26, border: "2px solid rgba(255,255,255,0.35)", background: "rgba(10,14,12,0.55)", color: "#fff", fontSize: 18, fontWeight: 800, touchAction: "none", userSelect: "none", ...style }}
    >{label}</button>
  );
  const noop = () => {};

  return (
    <>
      <div ref={pad} onPointerDown={(e) => { (e.target as HTMLElement).setPointerCapture(e.pointerId); stick(e); }} onPointerMove={(e) => e.buttons && stick(e)} onPointerUp={release} onPointerCancel={release}
        style={{ position: "absolute", left: 18, bottom: 150, width: 130, height: 130, borderRadius: 65, background: "rgba(10,14,12,0.35)", border: "2px solid rgba(255,255,255,0.25)", touchAction: "none", zIndex: 5 }}>
        <div style={{ position: "absolute", left: 65 - 28 + knob.x, top: 65 - 28 + knob.y, width: 56, height: 56, borderRadius: 28, background: "rgba(255,255,255,0.35)", pointerEvents: "none" }} />
      </div>
      <div style={{ position: "absolute", right: 14, bottom: 150, display: "grid", gridTemplateColumns: "repeat(3, 52px)", gap: 8, zIndex: 5 }}>
        <B label="▲" onDown={noop} hold="angleUp" />
        <B label="+" onDown={noop} hold="powerUp" />
        <B label="🔥" onDown={() => c()?.fireDown()} onUp={() => c()?.fireUp()} style={{ background: "rgba(200,40,44,0.8)", width: 52 }} />
        <B label="▼" onDown={noop} hold="angleDown" />
        <B label="−" onDown={noop} hold="powerDown" />
        <B label="U" onDown={() => c()?.ult()} style={{ background: "rgba(120,80,220,0.75)" }} />
        <B label="🚀" onDown={() => c()?.util("jet")} />
        <B label="🪝" onDown={() => c()?.util("grapple")} />
        <B label="⟳" onDown={() => c()?.cycleWeapon()} />
        <B label="💬" onDown={() => c()?.toggleEmotes()} />
        <B label="⏭" onDown={() => c()?.pass()} style={{ fontSize: 15 }} />
        <B label="?" onDown={() => c()?.toggleHelp()} />
      </div>
    </>
  );
}
