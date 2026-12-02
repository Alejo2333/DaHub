import { useEffect, useRef, useState, type CSSProperties } from "react";
import { CONFIG } from "../config";
import { spawnCharacters } from "../core/character";
import { encodeMask, hashMask, MAX_COLOR_CHARS, terrainFromCustom, type CustomMap } from "../core/custommap";
import { AIR, CONCRETE, MAP_IDS, MAPS, ROCK, SOIL, type MapId } from "../core/maps";
import { Terrain } from "../core/terrain";
import { deleteMap, listMaps, saveMap } from "./mapStore";

/**
 * Map creator. Paint terrain (soil / rock / concrete) in any colour, erase, import a PNG (its colours become the terrain art;
 * transparent or keyed-out pixels become air), set the water line and theme, check spawns, save to the browser, export PNG,
 * test in hot-seat or offer it to the lobby.
 */
const W = CONFIG.world.width, H = CONFIG.world.height;
type Tool = "brush" | "erase" | "pick";
const MATS = [{ id: SOIL, name: "Soil" }, { id: ROCK, name: "Rock" }, { id: CONCRETE, name: "Concrete" }] as const;
const btn: CSSProperties = { padding: "6px 10px", borderRadius: 8, border: "1px solid rgba(255,255,255,0.15)", background: "rgba(255,255,255,0.08)", color: "#fff", cursor: "pointer", font: "inherit", fontSize: 13 };
const on = (b: boolean): CSSProperties => (b ? { ...btn, background: "#ffd84d", color: "#1b1b1b", fontWeight: 700 } : btn);

export default function MapEditor({ onClose, onUse, onTest }: { onClose: () => void; onUse: (m: CustomMap) => void; onTest: (m: CustomMap) => void }) {
  const view = useRef<HTMLCanvasElement>(null);
  const art = useRef<HTMLCanvasElement>(document.createElement("canvas"));
  const mask = useRef(new Uint8Array(W * H));
  const src = useRef<ImageData | null>(null); // last imported PNG (for re-keying)
  const [name, setName] = useState("My map");
  const [theme, setTheme] = useState<MapId>("valley");
  const [water, setWater] = useState<number>(CONFIG.world.waterLevel);
  const [tool, setTool] = useState<Tool>("brush");
  const [mat, setMat] = useState<number>(SOIL);
  const [color, setColor] = useState("#6b4a2b");
  const [size, setSize] = useState(28);
  const [key, setKey] = useState<[number, number, number] | null>(null);
  const [tol, setTol] = useState(40);
  const [spawns, setSpawns] = useState<{ x: number; y: number }[]>([]);
  const [saved, setSaved] = useState<CustomMap[]>([]);
  const [msg, setMsg] = useState("");
  const [tick, setTick] = useState(0);
  const redraw = () => setTick((t) => t + 1);

  useEffect(() => { art.current.width = W; art.current.height = H; startFrom("valley"); void listMaps().then(setSaved); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  /** Start from a generated battlefield (its look becomes editable artwork). */
  function startFrom(id: MapId) {
    const t = Terrain.generate(Math.floor(Math.random() * 1e9), id);
    mask.current.set(t.mask);
    art.current.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(t.toRGBA()), W, H), 0, 0);
    setTheme(id); setWater(t.waterLevel); src.current = null; setSpawns([]); redraw();
  }
  function clearAll() {
    mask.current.fill(AIR);
    art.current.getContext("2d")!.clearRect(0, 0, W, H);
    src.current = null; setSpawns([]); redraw();
  }

  /** Turn an image into terrain: alpha / keyed colour = air; material guessed from colour. */
  function applySource(img: ImageData, keyRGB: [number, number, number] | null, tolerance: number) {
    const d = new Uint8ClampedArray(img.data), m = mask.current;
    for (let i = 0; i < W * H; i++) {
      const r = d[i * 4], g = d[i * 4 + 1], b = d[i * 4 + 2], a = d[i * 4 + 3];
      const keyed = keyRGB && Math.abs(r - keyRGB[0]) + Math.abs(g - keyRGB[1]) + Math.abs(b - keyRGB[2]) <= tolerance * 3;
      if (a < 128 || keyed) { m[i] = AIR; d[i * 4 + 3] = 0; continue; }
      const mx = Math.max(r, g, b), mn = Math.min(r, g, b), lum = (r + g + b) / 3, sat = mx ? (mx - mn) / mx : 0;
      m[i] = lum < 55 ? ROCK : sat < 0.12 && lum > 90 && lum < 225 ? CONCRETE : SOIL;
      d[i * 4 + 3] = 255;
    }
    art.current.getContext("2d")!.putImageData(new ImageData(d, W, H), 0, 0);
    redraw();
  }
  function importPng(file: File, fit: boolean) {
    const url = URL.createObjectURL(file), img = new Image();
    img.onload = () => {
      const c = document.createElement("canvas"); c.width = W; c.height = H;
      const x = c.getContext("2d")!;
      if (fit) { const k = Math.min(W / img.width, H / img.height), w = img.width * k, h = img.height * k; x.drawImage(img, (W - w) / 2, H - h, w, h); }
      else x.drawImage(img, 0, 0, W, H);
      src.current = x.getImageData(0, 0, W, H);
      setKey(null);
      applySource(src.current, null, tol);
      URL.revokeObjectURL(url);
      setMsg(`Imported ${img.width}×${img.height}. Tip: use the eyedropper to key out a background colour.`);
    };
    img.src = url;
  }

  /** Paint / erase a disc at world (x, y). */
  function paint(wx: number, wy: number) {
    const r = size, c = art.current.getContext("2d")!, m = mask.current;
    if (tool === "erase") { c.save(); c.globalCompositeOperation = "destination-out"; c.beginPath(); c.arc(wx, wy, r, 0, Math.PI * 2); c.fill(); c.restore(); }
    else { c.fillStyle = color; c.beginPath(); c.arc(wx, wy, r, 0, Math.PI * 2); c.fill(); }
    for (let y = Math.max(0, Math.floor(wy - r)); y <= Math.min(H - 1, wy + r); y++) {
      const half = Math.sqrt(Math.max(0, r * r - (y - wy) ** 2));
      for (let x = Math.max(0, Math.ceil(wx - half)); x <= Math.min(W - 1, wx + half); x++) m[y * W + x] = tool === "erase" ? AIR : mat;
    }
    redraw();
  }

  // draw preview
  useEffect(() => {
    const cv = view.current; if (!cv) return;
    const ctx = cv.getContext("2d")!, T = MAPS[theme], k = cv.width / W;
    const g = ctx.createLinearGradient(0, 0, 0, cv.height); g.addColorStop(0, T.sky[0]); g.addColorStop(0.6, T.sky[1]); g.addColorStop(1, T.sky[2]);
    ctx.fillStyle = g; ctx.fillRect(0, 0, cv.width, cv.height);
    ctx.drawImage(art.current, 0, 0, cv.width, cv.height);
    ctx.fillStyle = T.liquid.mid; ctx.fillRect(0, water * k, cv.width, cv.height);
    ctx.strokeStyle = T.liquid.line; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(0, water * k); ctx.lineTo(cv.width, water * k); ctx.stroke();
    for (const s of spawns) { ctx.fillStyle = "#ff3bd5"; ctx.fillRect(s.x * k - 3, (s.y - 36) * k, 6, 36 * k); }
  }, [tick, theme, water, spawns]);

  const toWorld = (e: React.PointerEvent<HTMLCanvasElement>) => { const r = e.currentTarget.getBoundingClientRect(); return { x: ((e.clientX - r.left) / r.width) * W, y: ((e.clientY - r.top) / r.height) * H }; };
  const down = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const p = toWorld(e);
    if (tool === "pick") {
      const s = src.current, i = (Math.floor(p.y) * W + Math.floor(p.x)) * 4;
      if (!s) { setMsg("Import a PNG first, then pick its background colour."); return; }
      const k: [number, number, number] = [s.data[i], s.data[i + 1], s.data[i + 2]];
      setKey(k); applySource(s, k, tol); setTool("brush");
      return;
    }
    e.currentTarget.setPointerCapture(e.pointerId); paint(p.x, p.y);
  };
  const move = (e: React.PointerEvent<HTMLCanvasElement>) => { if (e.buttons & 1 && tool !== "pick") { const p = toWorld(e); paint(p.x, p.y); } };

  /** Pack the map (mask lossless; artwork as WebP, shrunk if it's too big). */
  function build(): CustomMap {
    let colors = art.current.toDataURL("image/webp", 0.85);
    if (colors.length > MAX_COLOR_CHARS) {
      const c = document.createElement("canvas"); c.width = W / 2; c.height = H / 2;
      c.getContext("2d")!.drawImage(art.current, 0, 0, W / 2, H / 2);
      colors = c.toDataURL("image/webp", 0.75);
    }
    return { name: name.slice(0, 40) || "Custom map", theme, water, mask: encodeMask(mask.current), colors: colors.length <= MAX_COLOR_CHARS ? colors : undefined, hash: hashMask(mask.current) };
  }
  function checkSpawns() {
    const t = terrainFromCustom(build());
    if (!t) return;
    const s = spawnCharacters(t, 1, 8);
    setSpawns(s.map((c) => ({ x: c.x, y: c.y })));
    setMsg(s.length >= 8 ? "Room for 8 soldiers ✔" : s.length >= 2 ? `Only room for ${s.length} soldiers.` : "Not enough standing room: add flat ground above the water.");
  }
  async function save() { const m = build(); await saveMap(m); setSaved(await listMaps()); setMsg(`Saved “${m.name}” in this browser.`); }
  function load(m: CustomMap) {
    const t = terrainFromCustom(m); if (!t) return;
    mask.current.set(t.mask); setName(m.name); setTheme(m.theme); setWater(t.waterLevel);
    const c = art.current.getContext("2d")!; c.clearRect(0, 0, W, H);
    if (m.colors) { const img = new Image(); img.onload = () => { c.drawImage(img, 0, 0, W, H); redraw(); }; img.src = m.colors; }
    else c.putImageData(new ImageData(new Uint8ClampedArray(t.toRGBA()), W, H), 0, 0);
    redraw();
  }
  function exportPng() { const a = document.createElement("a"); a.href = art.current.toDataURL("image/png"); a.download = `${name || "map"}.png`; a.click(); }

  return (
    <div style={{ height: "100%", overflow: "auto", background: "#141814", color: "#fff", fontFamily: "system-ui, sans-serif", padding: 12, boxSizing: "border-box" }}>
      <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", marginBottom: 8 }}>
        <b style={{ fontSize: 18, color: "#ffd84d" }}>🗺️ Map Creator</b>
        <input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} style={{ ...btn, width: 160 }} />
        <select value={theme} onChange={(e) => setTheme(e.target.value as MapId)} style={btn}>{MAP_IDS.map((id) => <option key={id} value={id}>{MAPS[id].emoji} {MAPS[id].name} look</option>)}</select>
        <label style={{ fontSize: 13 }}>Water <input type="range" min={300} max={990} value={water} onChange={(e) => setWater(Number(e.target.value))} /></label>
        <span style={{ marginLeft: "auto", display: "flex", gap: 6 }}>
          <button style={btn} onClick={onClose}>← Back to lobby</button>
        </span>
      </div>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center", marginBottom: 8 }}>
        <button style={on(tool === "brush")} onClick={() => setTool("brush")}>🖌️ Brush</button>
        <button style={on(tool === "erase")} onClick={() => setTool("erase")}>🧽 Erase</button>
        {MATS.map((m) => <button key={m.id} style={on(mat === m.id && tool === "brush")} onClick={() => { setMat(m.id); setTool("brush"); const p = MAPS[theme].palette; const c = m.id === SOIL ? p.soil1 : m.id === ROCK ? p.rock : p.concrete; setColor(`#${c.map((v) => v.toString(16).padStart(2, "0")).join("")}`); }}>{m.name}</button>)}
        <input type="color" value={color} onChange={(e) => setColor(e.target.value)} title="Paint colour" />
        <label style={{ fontSize: 13 }}>Size <input type="range" min={4} max={120} value={size} onChange={(e) => setSize(Number(e.target.value))} /></label>
        <span style={{ width: 1, height: 22, background: "rgba(255,255,255,0.2)" }} />
        <label style={btn}>📥 Import PNG (stretch)<input type="file" accept="image/*" hidden onChange={(e) => e.target.files?.[0] && importPng(e.target.files[0], false)} /></label>
        <label style={btn}>📥 Import PNG (fit)<input type="file" accept="image/*" hidden onChange={(e) => e.target.files?.[0] && importPng(e.target.files[0], true)} /></label>
        <button style={on(tool === "pick")} onClick={() => setTool("pick")}>💧 Key out colour</button>
        <label style={{ fontSize: 13 }}>Tolerance <input type="range" min={0} max={120} value={tol} onChange={(e) => { setTol(Number(e.target.value)); if (src.current) applySource(src.current, key, Number(e.target.value)); }} /></label>
        {key && <span style={{ width: 18, height: 18, borderRadius: 4, background: `rgb(${key.join(",")})`, border: "1px solid #fff" }} title="Keyed-out colour" />}
      </div>
      <canvas ref={view} width={1600} height={500} onPointerDown={down} onPointerMove={move}
        style={{ width: "100%", aspectRatio: "16 / 5", display: "block", borderRadius: 10, cursor: tool === "pick" ? "copy" : "crosshair", touchAction: "none", border: "1px solid rgba(255,255,255,0.15)" }} />
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center", marginTop: 8 }}>
        <span style={{ fontSize: 13, opacity: 0.8 }}>Start from:</span>
        {MAP_IDS.map((id) => <button key={id} style={btn} onClick={() => startFrom(id)}>{MAPS[id].emoji}</button>)}
        <button style={btn} onClick={clearAll}>Blank</button>
        <span style={{ marginLeft: "auto", display: "flex", gap: 6, flexWrap: "wrap" }}>
          <button style={btn} onClick={checkSpawns}>👥 Check spawns</button>
          <button style={btn} onClick={exportPng}>📤 Export PNG</button>
          <button style={btn} onClick={() => void save()}>💾 Save</button>
          <button style={btn} onClick={() => onTest(build())}>▶ Test hot-seat</button>
          <button style={{ ...btn, background: "#2f9e44", fontWeight: 700 }} onClick={() => onUse(build())}>✔ Use in lobby (everyone)</button>
        </span>
      </div>
      {msg && <div style={{ marginTop: 8, fontSize: 13, color: "#c9e6a3" }}>{msg}</div>}
      {saved.length > 0 && (
        <div style={{ marginTop: 12 }}>
          <div style={{ fontSize: 12, letterSpacing: 2, opacity: 0.7, marginBottom: 6 }}>SAVED MAPS</div>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            {saved.map((m) => (
              <span key={m.name} style={{ ...btn, display: "inline-flex", gap: 8, alignItems: "center" }}>
                <span onClick={() => load(m)}>{MAPS[m.theme]?.emoji} {m.name}</span>
                <span onClick={() => void deleteMap(m.name).then(() => listMaps().then(setSaved))} title="Delete" style={{ opacity: 0.6 }}>✕</span>
              </span>
            ))}
          </div>
        </div>
      )}
      <div style={{ marginTop: 12, fontSize: 12, opacity: 0.65 }}>Paint where soldiers stand; anything below the water line is a hazard. Rock and concrete resist blasts. Imported PNGs keep their colours: transparent pixels (or the keyed colour) become sky.</div>
    </div>
  );
}
