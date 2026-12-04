import { memo, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import Avatar from "../../../app/Avatar";
import ChatBox from "../../../app/ChatBox";
import { isHost, leave, returnToLobby, selfId, sendAction } from "../../../multiplayer/party";
import { useApp } from "../../../stores/app";
import { SOUNDS, SOUND_COOLDOWN, soundLabel } from "../../fermil-cards/soundboard";
import { DICE_MS, HOP_MS, JUMP_MS, MAX_SEATS, addWin, type SlAction, type SlSeat, type SlState } from "..";
import { LAST, RULE_INFO, SIZE, TURN_SECS, cellXY, snakeCurve, type Board, type Rules } from "../board";
import { boardSfx } from "./boardAudio";
import "./snakesLadders.css";
import headUrl from "./assets/ferdinand-head.png";

/** Size of the snake-head face on the board, in SVG units (a square is 100). Matches the image's 240x315 aspect. */
const HEAD_W = 62, HEAD_H = 81;

const send = (a: SlAction) => sendAction(a);
const U = 100; // SVG units per square
const TILE = ["#f3d9a6", "#e9a58f", "#f2e3b8", "#9fc7a6", "#f0c97a", "#9db9d9"];
const SNAKE_SKINS: [string, string, string][] = [
  ["#5aa83c", "#2f6b1f", "#e7e08a"], ["#d2532f", "#7a2412", "#f3c27a"], ["#8a6a3a", "#4a3418", "#e6cf9a"],
  ["#7a54b8", "#3e2470", "#d8c4f2"], ["#2f8f8a", "#174f4c", "#c6efe4"], ["#c99a2a", "#6a4a0a", "#f6e2a2"],
];
const wiggleOf = (i: number) => (i % 2 ? 1 : -1) * (0.8 + (i % 3) * 0.25);

// ---------- board drawing ----------
const BoardArt = memo(function BoardArt({ board }: { board: Board }) {
  const tiles = [];
  for (let n = 1; n <= LAST; n++) {
    const { x, y } = cellXY(n), row = Math.floor((n - 1) / SIZE), col = Math.floor(x);
    const fill = n === LAST ? "#f6c445" : n === 1 ? "#cfe8b8" : TILE[(row * 3 + col) % TILE.length];
    tiles.push(
      <g key={n}>
        <rect x={(x - 0.5) * U} y={(y - 0.5) * U} width={U} height={U} fill={fill} />
        <text x={(x - 0.5) * U + 8} y={(y - 0.5) * U + 24} className="sl-num">{n}</text>
      </g>,
    );
  }
  return (
    <g>
      <defs>
        <filter id="sl-paper" x="0" y="0" width="100%" height="100%">
          <feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="3" seed="4" />
          <feColorMatrix values="0 0 0 0 0.35  0 0 0 0 0.25  0 0 0 0 0.12  0 0 0 0.28 0" />
          <feComposite in2="SourceGraphic" operator="in" />
        </filter>
        <filter id="sl-shadow" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="6" /></filter>
        <linearGradient id="sl-wood" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#6b4220" /><stop offset=".4" stopColor="#b07a40" /><stop offset=".6" stopColor="#c48a4c" /><stop offset="1" stopColor="#6b4220" />
        </linearGradient>
        <radialGradient id="sl-vignette" cx=".5" cy=".5" r=".75"><stop offset=".6" stopColor="#000" stopOpacity="0" /><stop offset="1" stopColor="#3a2008" stopOpacity=".35" /></radialGradient>
      </defs>
      {tiles}
      {/* Grid lines and a printed-paper feel. */}
      {Array.from({ length: SIZE + 1 }, (_, i) => <g key={i} stroke="#5a3a1a" strokeOpacity=".35" strokeWidth="2"><line x1={i * U} y1={0} x2={i * U} y2={SIZE * U} /><line x1={0} y1={i * U} x2={SIZE * U} y2={i * U} /></g>)}
      <rect width={SIZE * U} height={SIZE * U} fill="#fff" filter="url(#sl-paper)" />
      <rect width={SIZE * U} height={SIZE * U} fill="url(#sl-vignette)" />
      <text x={cellXY(LAST).x * U} y={cellXY(LAST).y * U + 22} className="sl-crown">★</text>
      <text x={cellXY(1).x * U} y={cellXY(1).y * U + 30} className="sl-start">START</text>
      {board.ladders.map(([a, b], i) => <Ladder key={`l${i}`} from={a} to={b} />)}
      {board.snakes.map(([a, b], i) => <Snake key={`s${i}`} from={a} to={b} i={i} />)}
      {/* The faces cover the head squares' numbers, so repeat those on top. */}
      {board.snakes.map(([a]) => { const { x, y } = cellXY(a); return <text key={`n${a}`} x={(x - 0.5) * U + 8} y={(y - 0.5) * U + 24} className="sl-num sl-num-top">{a}</text>; })}
    </g>
  );
});

function Ladder({ from, to }: { from: number; to: number }) {
  const a = cellXY(from), b = cellXY(to);
  const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy);
  const nx = (-dy / len) * 0.2, ny = (dx / len) * 0.2;
  const rungs = Math.floor(len / 0.38);
  const rail = (s: number) => ({ x1: (a.x + nx * s) * U, y1: (a.y + ny * s) * U, x2: (b.x + nx * s) * U, y2: (b.y + ny * s) * U });
  return (
    <g>
      <g transform="translate(10 14)" opacity=".35" filter="url(#sl-shadow)" stroke="#000" strokeWidth="12" strokeLinecap="round">
        <line {...rail(1)} /><line {...rail(-1)} />
      </g>
      {Array.from({ length: rungs }, (_, k) => {
        const t = (k + 0.7) / (rungs + 0.4), cx = a.x + dx * t, cy = a.y + dy * t;
        return <line key={k} x1={(cx + nx) * U} y1={(cy + ny) * U} x2={(cx - nx) * U} y2={(cy - ny) * U} stroke="#9a6430" strokeWidth="8" strokeLinecap="round" />;
      })}
      {[1, -1].map((s) => (
        <g key={s}>
          <line {...rail(s)} stroke="#5a3414" strokeWidth="13" strokeLinecap="round" />
          <line {...rail(s)} stroke="#c48a4c" strokeWidth="8" strokeLinecap="round" />
          <line {...rail(s)} stroke="#e8b878" strokeWidth="2.5" strokeLinecap="round" opacity=".8" />
        </g>
      ))}
    </g>
  );
}

function Snake({ from, to, i }: { from: number; to: number; i: number }) {
  const pts = useMemo(() => snakeCurve(from, to, wiggleOf(i)), [from, to, i]);
  const [skin, dark, belly] = SNAKE_SKINS[i % SNAKE_SKINS.length];
  const n = pts.length - 1;
  const width = (k: number) => 30 - 22 * Math.pow(k / n, 1.3) + (k < 3 ? -6 + k * 2 : 0);
  const segs = [];
  for (let k = 0; k < n; k++) {
    const [x1, y1] = pts[k], [x2, y2] = pts[k + 1];
    const band = Math.floor(k / 3) % 2 === 0;
    segs.push(<line key={k} x1={x1 * U} y1={y1 * U} x2={x2 * U} y2={y2 * U} stroke={band ? skin : dark} strokeWidth={width(k)} strokeLinecap="round" />);
  }
  const d = "M" + pts.map(([x, y]) => `${(x * U).toFixed(1)} ${(y * U).toFixed(1)}`).join(" L");
  const [hx, hy] = pts[0], [nx2, ny2] = pts[2];
  const ang = (Math.atan2(hy - ny2, hx - nx2) * 180) / Math.PI;
  return (
    <g className="sl-snake">
      <path d={d} transform="translate(10 14)" stroke="#000" strokeOpacity=".3" strokeWidth="26" fill="none" strokeLinecap="round" filter="url(#sl-shadow)" />
      {segs}
      {/* Belly sheen and scale dots down the back. */}
      <path d={d} stroke={belly} strokeOpacity=".45" strokeWidth="5" fill="none" strokeLinecap="round" transform="translate(-3 -3)" />
      <path d={d} stroke={dark} strokeOpacity=".55" strokeWidth="4" strokeDasharray="2 12" fill="none" strokeLinecap="round" />
      <g transform={`translate(${hx * U} ${hy * U}) rotate(${ang})`}>
        <path d="M 30 0 L 54 -6 M 30 0 L 54 6" stroke="#c0182a" strokeWidth="3.5" strokeLinecap="round" className="sl-tongue" />
        <ellipse cx="0" cy="0" rx="24" ry="18" fill={dark} />
        <ellipse cx="2" cy="0" rx="21" ry="15" fill={skin} />
      </g>
      {/* Ferdinand's face as the head, always kept upright. */}
      <g transform={`translate(${hx * U} ${hy * U})`}>
        <ellipse cx="6" cy="34" rx="30" ry="9" fill="#000" opacity=".3" filter="url(#sl-shadow)" />
        <image href={headUrl} x={-HEAD_W / 2} y={-HEAD_H * 0.55} width={HEAD_W} height={HEAD_H} className="sl-head" />
      </g>
    </g>
  );
}

// ---------- pawn animation ----------
type P = { x: number; y: number; lift: number };
interface Seg { dur: number; at: (t: number) => P }
const xy = (n: number): P => ({ ...cellXY(n), lift: 0 });
const lerp = (a: P, b: P, t: number): P => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, lift: 0 });
const ease = (t: number) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);

/** Positions of every pawn, animating the last move step by step, then the climb or slide, then any bump. */
function usePawns(st: SlState | null) {
  const [pos, setPos] = useState<Record<string, P>>({});
  const anim = useRef<{ id: string; segs: Seg[]; start: number; bumped: string | null; bumpFrom: P | null } | null>(null);
  const seen = useRef(-1);
  const stRef = useRef(st);
  stRef.current = st;

  useEffect(() => {
    if (!st) return;
    if (seen.current === -1 || !st.last) { seen.current = st.seq; return; }
    if (st.seq === seen.current) return;
    seen.current = st.seq;
    const m = st.last, segs: Seg[] = [];
    let prev = xy(m.from);
    segs.push({ dur: DICE_MS, at: () => xy(m.from) });
    if (m.forfeit) {
      const a = prev, b = xy(m.to);
      segs.push({ dur: 700, at: (t) => lerp(a, b, ease(t)) });
    }
    m.steps.forEach((n) => {
      const a = prev, b = xy(n);
      segs.push({ dur: HOP_MS, at: (t) => ({ ...lerp(a, b, t), lift: Math.sin(t * Math.PI) * 0.35 }) });
      segs.push({ dur: 0, at: () => b }); // marks a landed hop, for the tap sound
      prev = b;
    });
    if (m.via === "ladder") {
      const a = xy(m.landed), b = xy(m.to);
      segs.push({ dur: JUMP_MS, at: (t) => ({ ...lerp(a, b, ease(t)), lift: 0.15 }) });
    } else if (m.via === "snake") {
      const i = st.board.snakes.findIndex(([s, e]) => s === m.landed && e === m.to);
      const pts = snakeCurve(m.landed, m.to, wiggleOf(i));
      segs.push({ dur: JUMP_MS, at: (t) => { const f = ease(t) * (pts.length - 1), k = Math.min(pts.length - 2, Math.floor(f)), r = f - k; return { x: pts[k][0] + (pts[k + 1][0] - pts[k][0]) * r, y: pts[k][1] + (pts[k + 1][1] - pts[k][1]) * r, lift: 0.1 }; } });
    }
    anim.current = { id: m.by, segs, start: performance.now(), bumped: m.bumped, bumpFrom: m.bumped ? xy(m.to) : null };
  }, [st?.seq]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    let raf = 0, lastHop = -1;
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      const s = stRef.current;
      if (!s) return;
      const out: Record<string, P> = {};
      for (const seat of s.seats) out[seat.id] = xy(seat.pos);
      const a = anim.current;
      if (a) {
        let t = now - a.start, done = true, hop = 0;
        for (const seg of a.segs) {
          if (seg.dur === 0) { hop++; continue; }
          if (t < seg.dur) { out[a.id] = seg.at(t / seg.dur); done = false; break; }
          t -= seg.dur;
        }
        if (hop !== lastHop && !done && hop > 0) { lastHop = hop; boardSfx.hop(hop); }
        // The bumped pawn waits on its square until the mover arrives, then is sent home.
        if (a.bumped && a.bumpFrom) {
          if (!done) out[a.bumped] = a.bumpFrom;
          else if (t < 600) out[a.bumped] = { ...lerp(a.bumpFrom, xy(0), ease(t / 600)), lift: Math.sin((t / 600) * Math.PI) * 0.8 };
        }
        if (done && (!a.bumped || t >= 600)) { anim.current = null; lastHop = -1; }
      }
      setPos(out);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);
  return { pos, animating: !!anim.current };
}

// ---------- the die ----------
const PIPS: Record<number, number[]> = { 1: [5], 2: [1, 9], 3: [1, 5, 9], 4: [1, 3, 7, 9], 5: [1, 3, 5, 7, 9], 6: [1, 3, 4, 6, 7, 9] };
const FACE_ROT: Record<number, string> = { 1: "rotateX(0deg) rotateY(0deg)", 2: "rotateY(-90deg)", 3: "rotateX(-90deg)", 4: "rotateX(90deg)", 5: "rotateY(90deg)", 6: "rotateY(180deg)" };
function Die({ value, rolling, live, onRoll }: { value: number; rolling: boolean; live: boolean; onRoll: () => void }) {
  return (
    <button className={`sl-die-wrap ${live ? "sl-die-live" : ""}`} onClick={onRoll} disabled={!live} aria-label={live ? "Roll the die" : `Die showing ${value}`}>
      <div className={`sl-die ${rolling ? "sl-rolling" : ""}`} style={{ transform: rolling ? undefined : `rotateX(-22deg) rotateY(28deg) ${FACE_ROT[value]}` }}>
        {[1, 2, 3, 4, 5, 6].map((f) => (
          <div key={f} className={`sl-face sl-f${f}`}>{Array.from({ length: 9 }, (_, k) => <i key={k} className={PIPS[f].includes(k + 1) ? "on" : ""} />)}</div>
        ))}
      </div>
      <span className="sl-die-shadow" />
    </button>
  );
}

export default function SnakesLadders() {
  const st = useApp((s) => s.gameState as SlState | null);
  const host = isHost();
  const { pos } = usePawns(st);
  const [now, setNow] = useState(Date.now());
  const [rolling, setRolling] = useState(false);
  const [splash, setSplash] = useState<{ key: number; text: string; tone: string } | null>(null);
  const [panel, setPanel] = useState<"none" | "sounds">("none");
  const [soundReady, setSoundReady] = useState(0);
  const offset = useRef(0);
  useEffect(() => { if (st) offset.current = st.hn - Date.now(); }, [st?.hn]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 200); return () => clearInterval(t); }, []);

  const nameOf = (id: string | null) => st?.seats.find((s) => s.id === id)?.name ?? "Someone";
  const show = (text: string, tone: string, delay: number) => setTimeout(() => setSplash({ key: Date.now() + Math.random(), text, tone }), delay);

  // React to each roll: tumble the die, then call out ladders, snakes, sixes and bumps when the pawn gets there.
  const seq = st?.seq ?? 0, prevSeq = useRef(seq);
  useEffect(() => {
    if (!st?.last || seq === prevSeq.current) { prevSeq.current = seq; return; }
    prevSeq.current = seq;
    const m = st.last, who = m.by === selfId ? "You" : nameOf(m.by);
    setRolling(true); boardSfx.dice();
    const t1 = setTimeout(() => setRolling(false), DICE_MS - 50);
    const arrive = DICE_MS + m.steps.length * HOP_MS;
    const timers = [t1];
    if (m.forfeit) timers.push(show("Three sixes! Back you go", "red", DICE_MS));
    else if (m.roll === 6 && st.rules.sixAgain && st.phase === "playing" && !st.winner) timers.push(setTimeout(() => boardSfx.six(), DICE_MS), show("Six! Roll again", "gold", DICE_MS));
    if (m.via === "ladder") timers.push(setTimeout(() => boardSfx.ladder(), arrive), show(`${who} climbed a ladder!`, "green", arrive));
    if (m.via === "snake") timers.push(setTimeout(() => boardSfx.snake(), arrive), show(`${who} got bitten!`, "red", arrive));
    if (m.bumped) timers.push(setTimeout(() => boardSfx.bump(), arrive + (m.via ? JUMP_MS : 0)), show(`${nameOf(m.bumped)} bumped home!`, "blue", arrive + (m.via ? JUMP_MS : 0) + 200));
    if (m.bounced) timers.push(show("Bounced back!", "blue", arrive - 200));
    return () => timers.forEach(clearTimeout);
  }, [seq]); // eslint-disable-line react-hooks/exhaustive-deps

  const myTurn = !!st && st.phase === "playing" && st.seats[st.turn]?.id === selfId;
  const busy = !!st && st.busyUntil > now + offset.current;
  const canRoll = myTurn && !busy && !st?.winner;
  const prevCan = useRef(false);
  useEffect(() => { if (canRoll && !prevCan.current) boardSfx.turn(); prevCan.current = canRoll; }, [canRoll]);
  const phase = st?.phase;
  useEffect(() => { if (phase === "over" && st?.winner) { boardSfx.win(); if (st.winner === selfId) addWin(); } }, [phase]); // eslint-disable-line react-hooks/exhaustive-deps

  const roll = () => { if (canRoll) send({ t: "ROLL" }); };
  const cooldown = Math.max(0, Math.ceil((soundReady - now) / 1000));
  const keys = useRef({ roll });
  keys.current = { roll };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const a = document.activeElement;
      if (a instanceof HTMLInputElement || a instanceof HTMLTextAreaElement || e.repeat) return;
      if (e.key === " " || e.key === "Enter" && a === document.body) { e.preventDefault(); keys.current.roll(); }
      else if (e.key.toLowerCase() === "b") setPanel((p) => (p === "sounds" ? "none" : "sounds"));
      else if (e.key === "Escape") setPanel("none");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  if (!st) return null;
  const turnSeat = st.seats[st.turn];
  const left = Math.max(0, st.turnEnds - (now + offset.current));
  const total = st.rules.turnSec * 1000;
  const exit = () => { if (window.confirm("Leave the game? If you are the host, this ends it for everyone.")) { leave(); history.replaceState(null, "", "/"); } };
  // Pawns sharing a square huddle together.
  const huddle = (s: SlSeat) => {
    const p = pos[s.id] ?? xy(s.pos);
    const same = st.seats.filter((o) => { const q = pos[o.id] ?? xy(o.pos); return Math.abs(q.x - p.x) < 0.05 && Math.abs(q.y - p.y) < 0.05; });
    const k = same.indexOf(s), n = same.length;
    const off = n > 1 ? { dx: Math.cos((k / n) * Math.PI * 2) * 0.2, dy: Math.sin((k / n) * Math.PI * 2) * 0.2 } : { dx: 0, dy: 0 };
    return { x: p.x + off.dx, y: p.y + off.dy, lift: p.lift };
  };
  const ordered = [...st.seats].sort((a, b) => b.pos - a.pos);

  return (
    <div className="game-root sl-root">
      <header className="sl-top">
        <div className="sl-title"><b>Snakes &amp; Ferdinand</b><span>{st.rules.randomBoard ? "Random board" : "Classic board"}</span></div>
        <div className="sl-chips">{RULE_INFO.filter((r) => st.rules[r.key]).map((r) => <span key={r.key} title={r.desc}>{r.name}</span>)}</div>
        <div className="sl-actions">
          {SOUNDS.length > 0 && <button className="sl-btn" title="Soundboard (B)" onClick={() => setPanel(panel === "sounds" ? "none" : "sounds")}>🔊{cooldown ? ` ${cooldown}s` : ""}</button>}
          {host && <button className="sl-btn" onClick={() => { if (window.confirm("Return everyone to the lobby?")) returnToLobby(); }}>Lobby</button>}
          <button className="sl-btn" onClick={exit}>Leave</button>
        </div>
      </header>

      <main className="sl-main">
        <div className="sl-board-frame">
          <svg className="sl-board" viewBox={`-90 0 ${SIZE * U + 90} ${SIZE * U}`} role="img" aria-label="Game board">
            <BoardArt board={st.board} />
            {st.seats.map((s) => {
              const p = huddle(s);
              const turn = turnSeat?.id === s.id && st.phase === "playing";
              return (
                <g key={s.id} transform={`translate(${p.x * U} ${p.y * U})`} className={`sl-pawn ${turn ? "sl-pawn-turn" : ""}`}>
                  <ellipse cx="0" cy="22" rx={22 - p.lift * 10} ry={8 - p.lift * 3} fill="#000" opacity={0.35 - p.lift * 0.2} />
                  <g transform={`translate(0 ${-p.lift * 70})`}>
                    {turn && <circle cx="0" cy="4" r="30" fill="none" stroke="#fff" strokeWidth="3" strokeDasharray="6 6" className="sl-halo" />}
                    <path d="M -17 20 Q -19 6 -8 -2 Q -14 -8 -12 -18 A 12 12 0 1 1 12 -18 Q 14 -8 8 -2 Q 19 6 17 20 Z" fill={s.color} stroke="#0008" strokeWidth="2" />
                    <ellipse cx="-4" cy="-24" rx="4" ry="6" fill="#fff" opacity=".45" />
                    <path d="M -10 14 Q -10 4 -3 0" stroke="#fff" strokeOpacity=".35" strokeWidth="3" fill="none" strokeLinecap="round" />
                    <ellipse cx="0" cy="20" rx="17" ry="4" fill="#0004" />
                  </g>
                </g>
              );
            })}
          </svg>
          {splash && <div key={splash.key} className={`sl-splash sl-splash-${splash.tone}`} onAnimationEnd={() => setSplash(null)}>{splash.text}</div>}
        </div>

        <aside className="sl-side">
          <section className="sl-dice-box">
            <Die value={st.last?.roll ?? 1} rolling={rolling} live={canRoll} onRoll={roll} />
            <p className="sl-status" aria-live="polite">
              {st.phase !== "playing" ? "" : st.winner ? `${nameOf(st.winner)} is home!` : canRoll ? "Your roll! Click the die or press Space" : myTurn ? "…" : `${turnSeat?.name ?? ""} is rolling`}
            </p>
            {st.phase === "playing" && !st.winner && <div className="sl-timer"><i style={{ width: `${(left / total) * 100}%` }} /></div>}
          </section>
          <ol className="sl-players">
            {ordered.map((s) => (
              <li key={s.id} className={`${turnSeat?.id === s.id && st.phase === "playing" ? "sl-on" : ""} ${s.id === selfId ? "sl-me" : ""}`}>
                <span className="sl-dot" style={{ background: s.color }} />
                <Avatar id={s.id} name={s.name} size={26} />
                <b>{s.name}{s.id === selfId && " (you)"}{s.bot && <em> bot</em>}</b>
                <span className="sl-sq">{s.pos === 0 ? "Start" : s.pos}</span>
                <span className="sl-prog"><i style={{ width: `${s.pos}%`, background: s.color }} /></span>
              </li>
            ))}
          </ol>
          <div className="sl-log">{st.log.slice(-5).map((l, i) => <p key={`${st.seq}-${i}-${l}`}>{l}</p>)}</div>
        </aside>
      </main>

      {panel === "sounds" && (
        <div className="sl-pop">
          <h3>Soundboard <span>{cooldown ? `ready in ${cooldown}s` : "plays for everyone"}</span></h3>
          <div className="sl-sound-grid">{SOUNDS.map((n) => <button key={n} disabled={cooldown > 0} onClick={() => { send({ t: "SOUND", name: n }); setSoundReady(Date.now() + SOUND_COOLDOWN); }}>{soundLabel(n)}</button>)}</div>
        </div>
      )}
      {st.phase === "setup" && <Setup st={st} host={host} />}
      {st.phase === "over" && (
        <div className="modal-backdrop sl-backdrop">
          <div className="modal sl-modal">
            <div className="sl-trophy" aria-hidden="true">🏆</div>
            <h2>{st.winner === selfId ? "You win!" : `${nameOf(st.winner)} wins!`}</h2>
            <ol className="sl-final">{ordered.map((s, i) => <li key={s.id}><span>{i + 1}</span><span className="sl-dot" style={{ background: s.color }} /><b>{s.name}</b><span>{s.pos === 0 ? "Start" : `Square ${s.pos}`}</span></li>)}</ol>
            {host ? <div className="sl-modal-actions"><button className="btn-primary" onClick={() => send({ t: "NEW_GAME" })}>Play again</button><button className="btn-ghost" onClick={returnToLobby}>Lobby</button></div> : <p className="modal-wait">Waiting for the host…</p>}
          </div>
        </div>
      )}
      <ChatBox variant="game" />
    </div>
  );
}

function Setup({ st, host }: { st: SlState; host: boolean }) {
  const r = st.rules;
  const set = (patch: Partial<Rules>) => send({ t: "RULES", rules: { ...r, ...patch } });
  const bots = st.seats.filter((s) => s.bot).length;
  return (
    <div className="modal-backdrop sl-backdrop">
      <div className="modal sl-modal sl-setup">
        <h2>House rules</h2>
        <p className="modal-sub">{host ? "Pick how this game plays, then start." : "The host is setting up the game…"}</p>
        <div className="sl-rules">
          {RULE_INFO.map((info) => {
            const on = r[info.key], blocked = info.key === "threeSixes" && !r.sixAgain;
            return (
              <label key={info.key} className={`sl-rule ${on && !blocked ? "sl-rule-on" : ""} ${blocked ? "sl-rule-off" : ""}`}>
                <input type="checkbox" checked={on} disabled={!host || blocked} onChange={(e) => set({ [info.key]: e.target.checked } as Partial<Rules>)} />
                <span className="sl-switch" />
                <span><b>{info.name}</b><small>{blocked ? "Needs \"Six rolls again\"." : info.desc}</small></span>
              </label>
            );
          })}
        </div>
        <div className="sl-options">
          <div><span>Turn time</span>{TURN_SECS.map((t) => <button key={t} disabled={!host} className={r.turnSec === t ? "sl-opt-on" : ""} onClick={() => set({ turnSec: t })}>{t}s</button>)}</div>
          <div><span>Bots</span>
            <button disabled={!host || bots === 0 || st.seats.length <= 2} onClick={() => send({ t: "REMOVE_BOT" })}>−</button>
            <b className="sl-bots">{bots}</b>
            <button disabled={!host || st.seats.length >= MAX_SEATS} onClick={() => send({ t: "ADD_BOT" })}>+</button>
          </div>
        </div>
        <ul className="sl-seat-list">{st.seats.map((s) => <li key={s.id} style={{ ["--c" as string]: s.color } as CSSProperties}><span className="sl-dot" style={{ background: s.color }} />{s.name}{s.bot && <em> bot</em>}</li>)}</ul>
        {host ? <button className="btn-primary" disabled={st.seats.length < 2} onClick={() => send({ t: "START" })}>Start the game</button> : <p className="modal-wait">Waiting for the host to start…</p>}
      </div>
    </div>
  );
}
