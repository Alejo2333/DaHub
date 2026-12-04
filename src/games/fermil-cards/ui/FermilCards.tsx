import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import Avatar from "../../../app/Avatar";
import ChatBox from "../../../app/ChatBox";
import { isHost, leave, returnToLobby, selfId, sendAction } from "../../../multiplayer/party";
import { useApp } from "../../../stores/app";
import { CHALLENGE_MS, MAX_SEATS, addWin, useFx, useHand, type Fx, type LcAction, type LcState, type Seat } from "..";
import { CARD_STYLES, COLORS, RULE_INFO, TARGETS, TURN_SECS, identical, legal, valueLabel, type Card as CardT, type Color, type Rules } from "../rules";
import { PICTURES, pictureFor } from "../pictures";
import { SOUNDS, SOUND_COOLDOWN, soundLabel } from "../soundboard";
import { cardSfx } from "./cardAudio";
import "./fermilCards.css";

const send = (a: LcAction) => sendAction(a);
const ORDER: Record<string, number> = { red: 0, yellow: 1, green: 2, blue: 3, wild: 4 };
const VORDER = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9", "skip", "rev", "d2", "wild", "wd4"];
const byColor = (a: CardT, b: CardT) => ORDER[a.c] - ORDER[b.c] || VORDER.indexOf(a.v) - VORDER.indexOf(b.v);
const byValue = (a: CardT, b: CardT) => VORDER.indexOf(a.v) - VORDER.indexOf(b.v) || ORDER[a.c] - ORDER[b.c];
/** Stable pseudo-random number per card, for the messy discard pile. */
const jitter = (id: number, k: number) => { let x = (id * 2654435761 + k * 40503) >>> 0; x ^= x >>> 13; x = Math.imul(x, 1274126177) >>> 0; return (x % 1000) / 1000 - 0.5; };
const rect = (sel: string) => document.querySelector(sel)?.getBoundingClientRect() ?? null;

// ---------- cards ----------
function Symbol({ card, small }: { card: CardT; small?: boolean }) {
  if (card.c === "wild") return <span className={`fc-wheel ${small ? "fc-wheel-sm" : ""}`}>{card.v === "wd4" && !small && <b>+4</b>}</span>;
  const label = card.v === "skip" ? "⊘" : card.v === "rev" ? "⇄" : card.v === "d2" ? "+2" : card.v;
  const underline = !small && (card.v === "6" || card.v === "9");
  return <span className={`fc-sym ${card.v === "skip" || card.v === "rev" ? "fc-glyph" : ""} ${underline ? "fc-under" : ""}`}>{label}</span>;
}
/** This round's picture seed (LcState.pic), or null when the host chose normal cards. */
const PicSeed = createContext<number | null>(null);

export function Card({ card, playable, onClick, className = "", style }: { card: CardT; playable?: boolean; onClick?: () => void; className?: string; style?: CSSProperties }) {
  const name = card.c === "wild" ? valueLabel[card.v] : `${card.c} ${valueLabel[card.v]}`;
  const Tag = onClick ? "button" : "div";
  const seed = useContext(PicSeed);
  const pic = seed === null ? null : pictureFor(card.id, seed);
  if (pic) {
    // Picture card: the ID photo framed in the card's colour, with the value in two corner badges.
    const mark = card.c === "wild" ? <span className="fc-sym">{card.v === "wd4" ? "+4" : "W"}</span> : <Symbol card={card} small />;
    return (
      <Tag className={`fc-card fc-${card.c} fc-pic-card ${playable ? "fc-playable" : ""} ${className}`} onClick={onClick} style={style} aria-label={name} title={name}>
        <span className="fc-ink">
          <img className="fc-pic" src={pic} alt="" draggable={false} decoding="async" />
          <span className="fc-corner fc-tl fc-badge">{mark}</span>
          <span className="fc-corner fc-br fc-badge">{mark}</span>
        </span>
      </Tag>
    );
  }
  return (
    <Tag className={`fc-card fc-${card.c} ${playable ? "fc-playable" : ""} ${className}`} onClick={onClick} style={style} aria-label={name} title={name}>
      <span className="fc-ink">
        <span className="fc-corner fc-tl"><Symbol card={card} small /></span>
        <span className="fc-face"><Symbol card={card} /></span>
        <span className="fc-corner fc-br"><Symbol card={card} small /></span>
      </span>
    </Tag>
  );
}
const Back = ({ className = "", style }: { className?: string; style?: CSSProperties }) => (
  <div className={`fc-card fc-back ${className}`} style={style}><span className="fc-ink"><span className="fc-mono">FC</span></span></div>
);

// ---------- flying cards (deals, draws, swaps) ----------
function flyBacks(from: DOMRect | null, to: DOMRect | null, n: number, delay = 0, step = 70) {
  const layer = document.querySelector(".fc-fly-layer");
  if (!from || !to || !layer) return;
  for (let i = 0; i < Math.min(n, 10); i++) {
    const el = document.createElement("div");
    el.className = "fc-card fc-back fc-flying";
    el.innerHTML = '<span class="fc-ink"><span class="fc-mono">FC</span></span>';
    const w = 64, h = 95;
    el.style.left = `${from.left + from.width / 2 - w / 2}px`;
    el.style.top = `${from.top + from.height / 2 - h / 2}px`;
    layer.appendChild(el);
    const dx = to.left + to.width / 2 - (from.left + from.width / 2), dy = to.top + to.height / 2 - (from.top + from.height / 2);
    const spin = (Math.random() - 0.5) * 60;
    const a = el.animate(
      [
        { transform: "translate(0,0) rotate(0deg) scale(1)", opacity: 1 },
        { transform: `translate(${dx * 0.5}px, ${dy * 0.5 - 40}px) rotate(${spin / 2}deg) scale(1.08)`, opacity: 1, offset: 0.5 },
        { transform: `translate(${dx}px, ${dy}px) rotate(${spin}deg) scale(.7)`, opacity: 0.2 },
      ],
      { duration: 420, delay: delay + i * step, easing: "cubic-bezier(.3,.7,.4,1)", fill: "backwards" },
    );
    a.onfinish = () => el.remove();
  }
}
const seatSel = (id: string) => (id === selfId ? ".fc-hand" : `[data-seat="${CSS.escape(id)}"]`);

export default function FermilCards() {
  const st = useApp((s) => s.gameState as LcState | null);
  const hand = useHand();
  const fxList = useFx((s) => s.list);
  const host = isHost();
  const [picking, setPicking] = useState<CardT | null>(null);
  const [swapFor, setSwapFor] = useState<{ card: CardT; color?: Color } | null>(null);
  const [sortMode, setSortMode] = useState<"color" | "value">("color");
  const [panel, setPanel] = useState<"none" | "sounds" | "scores">("none");
  const [splash, setSplash] = useState<{ key: number; text: string; tone: string } | null>(null);
  const [soundReady, setSoundReady] = useState(0);
  const [now, setNow] = useState(Date.now());
  const offset = useRef(0);
  const lastSync = useRef(0);
  const seen = useRef(0);

  useEffect(() => { if (st) offset.current = st.hn - Date.now(); }, [st?.hn]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 200); return () => clearInterval(t); }, []);

  const me = st?.seats.find((s) => s.id === selfId);
  // Ask for our hand whenever our copy is behind the host's version of it.
  useEffect(() => {
    if (!me || me.hv === hand.hv || st?.phase === "setup") return;
    const t = setTimeout(() => { if (Date.now() - lastSync.current > 600) { lastSync.current = Date.now(); send({ t: "SYNC" }); } }, hand.hv < 0 ? 0 : 400);
    return () => clearTimeout(t);
  }, [me?.hv, hand.hv, st?.phase]); // eslint-disable-line react-hooks/exhaustive-deps

  const nameOf = useCallback((id: string) => st?.seats.find((s) => s.id === id)?.name ?? "Someone", [st?.seats]);
  const show = (text: string, tone = "gold") => setSplash({ key: Date.now() + Math.random(), text, tone });

  // Host cues: animate and play sounds.
  useEffect(() => {
    for (const { uid, fx } of fxList) {
      if (uid <= seen.current) continue;
      seen.current = uid;
      handleFx(fx);
    }
  }, [fxList]); // eslint-disable-line react-hooks/exhaustive-deps
  function handleFx(fx: Fx) {
    const seats = useApp.getState().gameState as LcState | null;
    if (!seats) return;
    switch (fx.k) {
      case "deal": {
        cardSfx.shuffle(); cardSfx.deal(seats.seats.length * 7);
        seats.seats.forEach((s, i) => flyBacks(rect(".fc-deck"), rect(seatSel(s.id)), 7, 1900 + i * 70, 70 * seats.seats.length));
        break;
      }
      case "draw": cardSfx.slide(fx.n); flyBacks(rect(".fc-deck"), rect(seatSel(fx.id)), fx.n); break;
      case "skip": show(fx.id === selfId ? "You're skipped!" : `${nameOf(fx.id)} skipped`, fx.id === selfId ? "red" : "gold"); break;
      case "reverse": cardSfx.swoosh(); show("Reverse!", "gold"); break;
      case "stack": show(`Stack +${fx.n}`, "red"); break;
      case "swap": cardSfx.swoosh(); flyBacks(rect(seatSel(fx.a)), rect(seatSel(fx.b)), 4); flyBacks(rect(seatSel(fx.b)), rect(seatSel(fx.a)), 4, 60); show(`${nameOf(fx.a)} ⇄ ${nameOf(fx.b)}`, "blue"); break;
      case "rotate": cardSfx.swoosh(); show("Pass your hands!", "blue"); break;
      case "caught": cardSfx.bad(); show(fx.id === selfId ? "Caught! +2" : `${nameOf(fx.id)} caught! +2`, "red"); break;
      case "jump": cardSfx.slap(true); show(`${fx.id === selfId ? "You" : nameOf(fx.id)} jumped in!`, "green"); break;
      case "call": cardSfx.call(); show(`${fx.id === selfId ? "You" : nameOf(fx.id)}: Last card!`, "gold"); break;
      case "challenge": cardSfx.bad(); show(fx.guilty ? "Bluff caught!" : "Fair +4! Draw 6", fx.guilty ? "green" : "red"); break;
      case "wild": break;
    }
  }

  const myTurn = !!st && st.phase === "playing" && st.seats[st.turn]?.id === selfId;
  const prevTurn = useRef(false);
  useEffect(() => { if (myTurn && !prevTurn.current) cardSfx.turn(); prevTurn.current = myTurn; }, [myTurn]);
  const seq = st?.seq ?? 0;
  const prevSeq = useRef(seq);
  useEffect(() => { if (seq > prevSeq.current && st?.lastBy) cardSfx.slap(st.top.v === "wd4" || st.top.v === "d2"); prevSeq.current = seq; }, [seq]); // eslint-disable-line react-hooks/exhaustive-deps
  const phase = st?.phase;
  useEffect(() => {
    if (!st) return;
    if (phase === "matchOver" && st.winner === selfId) { cardSfx.win(); addWin(); }
    else if (phase === "roundOver" && st.roundWinner === selfId) cardSfx.win();
    else if (phase === "roundOver" || phase === "matchOver") cardSfx.bad();
  }, [phase]); // eslint-disable-line react-hooks/exhaustive-deps

  // Where the top card flew in from, so it lands from the right seat.
  const [from, setFrom] = useState({ x: 0, y: -200 });
  useLayoutEffect(() => {
    if (!st?.lastBy) return;
    const a = rect(seatSel(st.lastBy)), b = rect(".fc-discard");
    if (a && b) setFrom({ x: a.left + a.width / 2 - (b.left + b.width / 2), y: a.top + a.height / 2 - (b.top + b.height / 2) });
  }, [seq]); // eslint-disable-line react-hooks/exhaustive-deps

  const sorted = useMemo(() => [...hand.cards].sort(sortMode === "color" ? byColor : byValue), [hand.cards, sortMode]);

  const canPlayNow = (c: CardT) => !!st && myTurn && !st.challenge && legal(c, st.top, st.color, hand.cards, { pending: st.pending, pendingType: st.pendingType, freeWd4: st.rules.challenge && !st.rules.stack }) && (!st.drawn || c.id === hand.drawn);
  const canJump = (c: CardT) => !!st && st.phase === "playing" && st.rules.jumpIn && !myTurn && !st.pending && !st.challenge && identical(c, st.top);
  const finish = (card: CardT, color?: Color) => {
    if (st?.rules.sevenO && card.v === "7" && hand.cards.length > 1) { setSwapFor({ card, color }); return; }
    send(canJump(card) ? { t: "JUMP", id: card.id } : { t: "PLAY", id: card.id, color });
  };
  const playCard = (c: CardT) => {
    if (canJump(c)) { finish(c); return; }
    if (!canPlayNow(c)) return;
    if (c.c === "wild") { setPicking(c); return; }
    finish(c);
  };
  const canCall = !!me && st?.phase === "playing" && me.count <= 2 && me.count > 0 && !me.called;
  const cooldown = Math.max(0, Math.ceil((soundReady - now) / 1000));
  const playSb = (n: string) => { if (cooldown) return; send({ t: "SOUND", name: n }); setSoundReady(Date.now() + SOUND_COOLDOWN); };

  // Keyboard shortcuts.
  const keyState = useRef({ myTurn, st, canCall });
  keyState.current = { myTurn, st, canCall };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const a = document.activeElement;
      if (a instanceof HTMLInputElement || a instanceof HTMLTextAreaElement || e.repeat) return;
      const { myTurn: mt, st: s, canCall: cc } = keyState.current;
      const k = e.key.toLowerCase();
      if (k === "d" && mt && s && !s.drawn && !s.challenge) send({ t: "DRAW" });
      else if (k === "p" && mt && s?.drawn) send({ t: "PASS" });
      else if (k === "l" && cc) send({ t: "CALL" });
      else if (k === "b") setPanel((p) => (p === "sounds" ? "none" : "sounds"));
      else if (k === "s") setPanel((p) => (p === "scores" ? "none" : "scores"));
      else if (k === "escape") { setPanel("none"); setPicking(null); setSwapFor(null); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  if (!st) return null;
  const myIdx = Math.max(0, st.seats.findIndex((s) => s.id === selfId));
  // Opponents in play order, from the seat after you, placed around the far side of the table.
  const others = st.seats.map((_, k) => st.seats[(myIdx + 1 + k) % st.seats.length]).filter((s) => s.id !== selfId);
  const turnSeat = st.seats[st.turn];
  const total = st.challenge ? CHALLENGE_MS : st.rules.turnSec * 1000;
  const left = Math.max(0, st.turnEnds - (now + offset.current));
  const exit = () => { if (window.confirm("Leave the game? If you are the host, this ends it for everyone.")) { leave(); history.replaceState(null, "", "/"); } };
  const ranking = [...st.seats].sort((a, b) => b.score - a.score);
  const activeRules = RULE_INFO.filter((r) => st.rules[r.key]);
  const deckLayers = Math.min(14, Math.ceil(st.deck / 8));
  const victim = st.challenge?.victim === selfId;

  return (
    <PicSeed.Provider value={st.rules.cards === "pictures" ? st.pic : null}>
    <div className="game-root fc-root">
      <div className="fc-room" aria-hidden="true" />
      <header className="fc-top">
        <div className="fc-badge-round">
          <b>{st.phase === "setup" ? "New match" : `Round ${st.round}`}</b>
          <span>First to {st.rules.target}</span>
        </div>
        <div className="fc-rule-chips">{activeRules.map((r) => <span key={r.key} title={r.desc}>{r.name}</span>)}</div>
        <div className="fc-top-actions">
          {SOUNDS.length > 0 && <button className="fc-btn" title="Soundboard (B)" onClick={() => setPanel(panel === "sounds" ? "none" : "sounds")}>🔊{cooldown ? ` ${cooldown}s` : ""}</button>}
          <button className="fc-btn" title="Scores (S)" onClick={() => setPanel(panel === "scores" ? "none" : "scores")}>🏆</button>
          {host && <button className="fc-btn" onClick={() => { if (window.confirm("Return everyone to the lobby?")) returnToLobby(); }}>Lobby</button>}
          <button className="fc-btn" onClick={exit}>Leave</button>
        </div>
      </header>

      {/* The table: a felt oval in perspective with a wooden rail. */}
      <div className="fc-stage">
        <div className="fc-table">
          <div className="fc-rail" />
          <div className="fc-felt">
            <div className="fc-lamp" />
            <div className={`fc-ring ${st.dir === -1 ? "fc-ccw" : ""}`} />
            <div className="fc-mark">FERMIL</div>
          </div>
        </div>

        <div className="fc-piles">
          <button className={`fc-deck ${myTurn && !st.drawn && !st.challenge ? "fc-deck-live" : ""}`} onClick={() => myTurn && !st.drawn && !st.challenge && send({ t: "DRAW" })} disabled={!myTurn || st.drawn || !!st.challenge} aria-label={st.pending && myTurn ? `Take the stack: draw ${st.pending}` : `Draw a card (${st.deck} left)`}>
            {Array.from({ length: deckLayers }, (_, i) => <Back key={i} className="fc-layer" style={{ transform: `translate(${-i * 0.6}px, ${-i * 1.1}px)` }} />)}
            <span className="fc-count">{st.deck}</span>
            {myTurn && st.pending > 0 && <span className="fc-take">Take +{st.pending}</span>}
          </button>
          <div className={`fc-discard fc-glow-${st.color}`}>
            {st.pile.slice(0, -1).map((c) => <Card key={c.id} card={c} className="fc-under-card" style={{ transform: `translate(${jitter(c.id, 1) * 18}px, ${jitter(c.id, 2) * 14}px) rotate(${jitter(c.id, 3) * 50}deg)` }} />)}
            {st.phase !== "setup" && <Card key={st.seq} card={st.top} className="fc-top-card" style={{ ["--fx" as string]: `${from.x}px`, ["--fy" as string]: `${from.y}px`, ["--r" as string]: `${jitter(st.top.id, 3) * 24}deg` }} />}
          </div>
          <div className={`fc-color-chip fc-${st.color}`} title={`Colour in play: ${st.color}`}><span>{st.color}</span></div>
          {st.pending > 0 && <div className="fc-pending" aria-live="polite">+{st.pending}</div>}
        </div>

        {others.map((s, k) => {
          const a = Math.PI + ((k + 1) * Math.PI) / (others.length + 1);
          const pos = { left: `${50 + Math.cos(a) * 43}%`, top: `${47 + Math.sin(a) * 37}%` };
          return <SeatView key={s.id} s={s} style={pos} turn={turnSeat?.id === s.id && st.phase === "playing"} pct={left / total} vulnerable={st.vulnerable === s.id} deciding={st.challenge?.victim === s.id} />;
        })}

        {splash && <div key={splash.key} className={`fc-splash fc-splash-${splash.tone}`} onAnimationEnd={() => setSplash(null)}>{splash.text}</div>}
        <p className="fc-status" aria-live="polite">
          {st.phase !== "playing" ? "" : victim ? "You were hit with a +4!" : myTurn ? (st.pending ? `Stack another draw card or take +${st.pending}` : st.drawn ? "Play the card you drew, or pass" : "Your turn") : st.challenge ? `${nameOf(st.challenge.victim)} is deciding…` : `${turnSeat?.name ?? ""}'s turn`}
        </p>
      </div>

      <aside className="fc-log" aria-label="What happened">
        {st.log.slice(-5).map((l, i) => <p key={`${st.seq}-${i}-${l}`}>{l}</p>)}
      </aside>

      {/* Your seat: plaque, buttons and the hand, fanned like you're holding it. */}
      <section className={`fc-me ${myTurn ? "fc-me-turn" : ""}`}>
        <div className="fc-me-bar">
          {me && <span className={`fc-plaque-avatar ${myTurn ? "fc-on" : ""}`} style={{ ["--pct" as string]: `${(left / total) * 360}deg` }}><Avatar id={me.id} name={me.name} size={34} /></span>}
          <div className="fc-me-name"><b>{me?.name ?? "Spectating"}</b><span>{me?.score ?? 0} pts · {hand.cards.length} cards</span></div>
          <div className="fc-buttons">
            {canCall && <button className="fc-call" onClick={() => send({ t: "CALL" })}>Last card! <kbd>L</kbd></button>}
            {me?.called && me.count === 1 && <span className="fc-tag">Last card</span>}
            {myTurn && st.drawn && <button className="fc-btn" onClick={() => send({ t: "PASS" })}>Pass <kbd>P</kbd></button>}
            {hand.cards.length > 1 && <button className="fc-btn fc-sort" onClick={() => setSortMode(sortMode === "color" ? "value" : "color")} title="Sort your hand">Sort: {sortMode}</button>}
          </div>
        </div>
        <div className="fc-hand" data-seat={selfId} style={{ ["--n" as string]: Math.max(1, sorted.length) }}>
          {sorted.map((c, i) => {
            const n = sorted.length, mid = (n - 1) / 2, spread = Math.min(5, 50 / Math.max(n, 1));
            const ok = canPlayNow(c), jump = canJump(c);
            return (
              <Card key={c.id} card={c} playable={ok || jump} onClick={() => playCard(c)}
                className={`${jump ? "fc-jumpable" : ""} ${hand.drawn === c.id && myTurn ? "fc-new" : ""} ${myTurn && !ok ? "fc-dim" : ""}`}
                style={{ ["--rot" as string]: `${(i - mid) * spread}deg`, ["--arc" as string]: `${Math.abs(i - mid) ** 2 * 0.9}px`, ["--i" as string]: i, zIndex: i }} />
            );
          })}
        </div>
      </section>

      <div className="fc-fly-layer" aria-hidden="true" />

      {/* ---------- dialogs ---------- */}
      {picking && (
        <Dialog title="Choose a colour" onClose={() => setPicking(null)}>
          <div className="fc-swatches">
            {COLORS.map((c) => <button key={c} className={`fc-swatch fc-${c}`} onClick={() => { const card = picking; setPicking(null); finish(card, c); }}>{c}</button>)}
          </div>
        </Dialog>
      )}
      {swapFor && (
        <Dialog title="Swap hands with…" onClose={() => setSwapFor(null)}>
          <div className="fc-targets">
            {st.seats.filter((s) => s.id !== selfId).map((s) => (
              <button key={s.id} className="fc-target" onClick={() => { const { card, color } = swapFor; setSwapFor(null); send(canJump(card) ? { t: "JUMP", id: card.id } : { t: "PLAY", id: card.id, color, target: s.id }); }}>
                <Avatar id={s.id} name={s.name} size={30} /><b>{s.name}</b><span>{s.count} cards</span>
              </button>
            ))}
          </div>
        </Dialog>
      )}
      {victim && st.challenge && (
        <Dialog title={`${nameOf(st.challenge.from)} hit you with a +4`}>
          <p className="fc-dialog-sub">Think they had a {st.pile.length > 1 ? st.pile[st.pile.length - 2].c : "matching"} card? Challenge it. If they bluffed, they draw 4. If not, you draw 6.</p>
          <div className="fc-timer"><i style={{ width: `${(left / CHALLENGE_MS) * 100}%` }} /></div>
          <div className="fc-dialog-actions">
            <button className="fc-btn fc-btn-big" onClick={() => send({ t: "ACCEPT" })}>Accept, draw 4</button>
            <button className="fc-call fc-btn-big" onClick={() => send({ t: "CHALLENGE" })}>Challenge!</button>
          </div>
        </Dialog>
      )}
      {panel === "sounds" && (
        <div className="fc-pop fc-pop-sounds">
          <h3>Soundboard <span>{cooldown ? `ready in ${cooldown}s` : "plays for everyone"}</span></h3>
          <div className="fc-sound-grid">{SOUNDS.map((n) => <button key={n} disabled={cooldown > 0} onClick={() => playSb(n)}>{soundLabel(n)}</button>)}</div>
        </div>
      )}
      {panel === "scores" && (
        <div className="fc-pop fc-pop-scores">
          <h3>Scores <span>first to {st.rules.target}</span></h3>
          <Scores st={st} ranking={ranking} />
        </div>
      )}

      {st.phase === "setup" && <Setup st={st} host={host} />}
      {(st.phase === "roundOver" || st.phase === "matchOver") && (
        <div className="modal-backdrop fc-backdrop">
          <div className="modal fc-modal">
            <div className="fc-trophy" aria-hidden="true">{st.phase === "matchOver" ? "🏆" : "🃏"}</div>
            <h2>{st.phase === "matchOver" ? `${nameOf(st.winner ?? "")} wins the match!` : `${nameOf(st.roundWinner ?? "")} wins round ${st.round}`}</h2>
            {st.phase === "roundOver" && <p className="modal-sub">+{st.roundPoints} points from the cards left in everyone's hands</p>}
            <Scores st={st} ranking={ranking} />
            {host ? (
              st.phase === "roundOver"
                ? <button className="btn-primary" onClick={() => send({ t: "NEXT_ROUND" })}>Deal the next round</button>
                : <div className="fc-dialog-actions"><button className="btn-primary" onClick={() => send({ t: "NEW_MATCH" })}>New match</button><button className="btn-ghost" onClick={returnToLobby}>Lobby</button></div>
            ) : <p className="modal-wait">Waiting for the host…</p>}
          </div>
        </div>
      )}
      <ChatBox variant="game" />
    </div>
    </PicSeed.Provider>
  );
}

function Scores({ st, ranking }: { st: LcState; ranking: Seat[] }) {
  return (
    <ol className="fc-scores">
      {ranking.map((s, i) => (
        <li key={s.id} className={s.id === selfId ? "fc-you" : ""}>
          <span className="fc-rank">{i + 1}</span>
          <Avatar id={s.id} name={s.name} size={24} />
          <b>{s.name}{s.id === selfId && " (you)"}{s.bot && <em> bot</em>}</b>
          <span className="fc-bar"><i style={{ width: `${Math.min(100, (s.score / st.rules.target) * 100)}%` }} /></span>
          <span className="fc-pts">{s.score}</span>
        </li>
      ))}
    </ol>
  );
}

function Dialog({ title, children, onClose }: { title: string; children: React.ReactNode; onClose?: () => void }) {
  return (
    <div className="fc-dialog-back" onClick={onClose}>
      <div className="fc-dialog" role="dialog" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <h3>{title}</h3>
        {children}
      </div>
    </div>
  );
}

/** Before the deal: the host picks house rules and the number of bots. */
function Setup({ st, host }: { st: LcState; host: boolean }) {
  const r = st.rules;
  const set = (patch: Partial<Rules>) => send({ t: "RULES", rules: { ...r, ...patch } });
  const bots = st.seats.filter((s) => s.bot).length;
  return (
    <div className="modal-backdrop fc-backdrop">
      <div className="modal fc-modal fc-setup">
        <h2>House rules</h2>
        <p className="modal-sub">{host ? "Pick how this table plays, then deal." : "The host is setting up the table…"}</p>
        <div className="fc-rules">
          {RULE_INFO.map((info) => {
            const on = r[info.key], blocked = info.key === "challenge" && r.stack;
            return (
              <label key={info.key} className={`fc-rule ${on ? "fc-rule-on" : ""} ${blocked ? "fc-rule-off" : ""}`}>
                <input type="checkbox" checked={on} disabled={!host || blocked} onChange={(e) => set({ [info.key]: e.target.checked } as Partial<Rules>)} />
                <span className="fc-switch" />
                <span><b>{info.name}</b><small>{blocked ? "Not available with stacking." : info.desc}</small></span>
              </label>
            );
          })}
        </div>
        <div className="fc-options">
          <div><span>Play to</span>{TARGETS.map((t) => <button key={t} disabled={!host} className={r.target === t ? "fc-opt-on" : ""} onClick={() => set({ target: t })}>{t}</button>)}</div>
          {PICTURES.length > 0 && <div><span>Cards</span>{CARD_STYLES.map((c) => <button key={c.key} disabled={!host} className={r.cards === c.key ? "fc-opt-on" : ""} onClick={() => set({ cards: c.key })}>{c.name}</button>)}</div>}
          <div><span>Turn time</span>{TURN_SECS.map((t) => <button key={t} disabled={!host} className={r.turnSec === t ? "fc-opt-on" : ""} onClick={() => set({ turnSec: t })}>{t}s</button>)}</div>
          <div><span>Bots</span>
            <button disabled={!host || bots === 0 || st.seats.length <= 2} onClick={() => send({ t: "REMOVE_BOT" })}>−</button>
            <b className="fc-bots">{bots}</b>
            <button disabled={!host || st.seats.length >= MAX_SEATS} onClick={() => send({ t: "ADD_BOT" })}>+</button>
          </div>
        </div>
        <ul className="fc-seat-list">{st.seats.map((s) => <li key={s.id}><Avatar id={s.id} name={s.name} size={22} />{s.name}{s.bot && <em> bot</em>}</li>)}</ul>
        {host ? <button className="btn-primary" disabled={st.seats.length < 2} onClick={() => send({ t: "DEAL" })}>Shuffle and deal</button> : <p className="modal-wait">Waiting for the host to deal…</p>}
      </div>
    </div>
  );
}

function SeatView({ s, style, turn, pct, vulnerable, deciding }: { s: Seat; style: CSSProperties; turn: boolean; pct: number; vulnerable: boolean; deciding: boolean }) {
  const fan = Math.min(s.count, 14);
  return (
    <div className={`fc-seat ${turn ? "fc-seat-turn" : ""}`} style={style} data-seat={s.id}>
      <div className="fc-seat-fan" aria-hidden="true">
        {Array.from({ length: fan }, (_, i) => <Back key={i} className="fc-mini" style={{ transform: `rotate(${(i - (fan - 1) / 2) * 7}deg)` }} />)}
      </div>
      <div className="fc-plaque">
        <span className={`fc-plaque-avatar ${turn ? "fc-on" : ""}`} style={{ ["--pct" as string]: `${pct * 360}deg` }}><Avatar id={s.id} name={s.name} size={36} /></span>
        <div>
          <b>{s.name}{s.bot && <em> bot</em>}</b>
          <span>{s.count} {s.count === 1 ? "card" : "cards"} · {s.score} pts</span>
        </div>
      </div>
      {s.count === 1 && s.called && <span className="fc-tag">Last card</span>}
      {deciding && <span className="fc-tag fc-tag-red">Deciding…</span>}
      {vulnerable && <button className="fc-catch" onClick={() => send({ t: "CATCH", target: s.id })}>Catch!</button>}
    </div>
  );
}
