import { useEffect, useRef, useState, type CSSProperties } from "react";
import { CONFIG } from "../config";
import { spawnCharacters } from "../core/character";
import { decodeMask, encodeMask, hashMask, MAX_COLOR_CHARS, terrainFromCustom, type CustomMap } from "../core/custommap";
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

export default function MapEditor({ onClose, onUse, onTest, canUse = true }: { onClose: () => void; onUse: (m: CustomMap) => void; onTest: (m: CustomMap) => void; canUse?: boolean }) {
  const view = useRef<HTMLCanvasElement>(null);
  const art = useRef<HTMLCanvasElement>(document.createElement("canvas"));
  const mask = useRef(new Uint8Array(W * H));
  /** PNG being placed: drag to move, handles to resize, Enter / ✔ to stamp it into the terrain. */
  const [place, setPlace] = useState<{ img: HTMLImageElement; x: number; y: number; w: number; h: number } | null>(null);
  const raw = useRef<HTMLCanvasElement | null>(null); // the PNG at its own size
  const keyed = useRef<HTMLCanvasElement | null>(null); // ... with the keyed colour removed (what gets stamped)
  const gesture = useRef<{ mode: string; sx: number; sy: number; r: { x: number; y: number; w: number; h: number } } | null>(null);
  const [dragOver, setDragOver] = useState(false);
  /** Undo / redo history: mask (RLE, small) + a copy of the artwork canvas. */
  type Snap = { mask: string; art: HTMLCanvasElement };
  const undoStack = useRef<Snap[]>([]), redoStack = useRef<Snap[]>([]);
  const HISTORY = 20;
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

  useEffect(() => { art.current.width = W; art.current.height = H; startFrom("valley", false); void listMaps().then(setSaved); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  function snapshot(): Snap {
    const c = document.createElement("canvas"); c.width = W; c.height = H;
    c.getContext("2d")!.drawImage(art.current, 0, 0);
    return { mask: encodeMask(mask.current), art: c };
  }
  function restore(sn: Snap) {
    const m = decodeMask(sn.mask); if (m) mask.current.set(m);
    const c = art.current.getContext("2d")!; c.clearRect(0, 0, W, H); c.drawImage(sn.art, 0, 0);
    setSpawns([]); redraw();
  }
  /** Call before any change to the terrain. */
  function pushUndo() {
    undoStack.current.push(snapshot());
    if (undoStack.current.length > HISTORY) undoStack.current.shift();
    redoStack.current = [];
  }
  function undo() { const sn = undoStack.current.pop(); if (!sn) return; redoStack.current.push(snapshot()); restore(sn); setMsg("Undone."); }
  function redo() { const sn = redoStack.current.pop(); if (!sn) return; undoStack.current.push(snapshot()); restore(sn); setMsg("Redone."); }
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || !(e.ctrlKey || e.metaKey)) return;
      const key = e.key.toLowerCase();
      if (key === "z" && !e.shiftKey) { e.preventDefault(); undo(); }
      else if (key === "y" || (key === "z" && e.shiftKey)) { e.preventDefault(); redo(); }
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  });

  /** Start from a generated battlefield (its look becomes editable artwork). */
  function startFrom(id: MapId, record = true) {
    if (record) pushUndo();
    const t = Terrain.generate(Math.floor(Math.random() * 1e9), id);
    mask.current.set(t.mask);
    art.current.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(t.toRGBA()), W, H), 0, 0);
    setTheme(id); setWater(t.waterLevel); setSpawns([]); redraw();
  }
  function clearAll() {
    pushUndo();
    mask.current.fill(AIR);
    art.current.getContext("2d")!.clearRect(0, 0, W, H);
    setSpawns([]); redraw();
  }

  const isKeyed = (r: number, g: number, b: number, k: [number, number, number] | null, t: number) => !!k && Math.abs(r - k[0]) + Math.abs(g - k[1]) + Math.abs(b - k[2]) <= t * 3;
  const guess = (r: number, g: number, b: number) => {
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), lum = (r + g + b) / 3, sat = mx ? (mx - mn) / mx : 0;
    return lum < 55 ? ROCK : sat < 0.12 && lum > 90 && lum < 225 ? CONCRETE : SOIL;
  };

  /** Load a PNG as a placeable layer, fitted to the map (bottom-aligned). */
  /** Several images: place them one after another (the next one appears when the current one is applied or cancelled). */
  const queue = useRef<File[]>([]);
  const [batch, setBatch] = useState({ n: 0, of: 0 });
  function placeFiles(files: FileList | File[] | null | undefined) {
    const list = Array.from(files ?? []).filter((f) => f.type.startsWith("image/"));
    if (!list.length) { setMsg("No images there."); return; }
    queue.current = list.slice(1);
    setBatch({ n: 1, of: list.length });
    startPlacing(list[0]);
  }
  /** Current image done (applied or cancelled): bring in the next queued one. */
  function nextQueued() {
    const f = queue.current.shift();
    if (f) { setBatch((b) => ({ n: b.n + 1, of: b.of })); startPlacing(f); }
    else setBatch({ n: 0, of: 0 });
  }
  function cancelPlace() { setPlace(null); setMsg(""); nextQueued(); }
  function startPlacing(file: File) {
    if (!file.type.startsWith("image/")) { setMsg("That isn't an image."); return; }
    const url = URL.createObjectURL(file), img = new Image();
    img.onload = () => {
      const c = document.createElement("canvas"); c.width = img.width; c.height = img.height;
      c.getContext("2d")!.drawImage(img, 0, 0);
      raw.current = c;
      const k = Math.min(W / img.width, H / img.height), w = img.width * k, h = img.height * k;
      setKey(null); setTool("brush");
      setPlace({ img, x: (W - w) / 2, y: H - h, w, h });
      URL.revokeObjectURL(url);
      setMsg(`Placing ${img.width}×${img.height}: drag to move, drag the handles to resize (corners keep the shape, hold Shift to stretch). Enter / ✔ to apply, Esc to cancel.`);
    };
    img.src = url;
  }
  // rebuild the keyed copy when the image, key or tolerance changes
  useEffect(() => {
    const r = raw.current;
    if (!place || !r) { keyed.current = null; redraw(); return; }
    const c = document.createElement("canvas"); c.width = r.width; c.height = r.height;
    const x = c.getContext("2d")!, d = r.getContext("2d")!.getImageData(0, 0, r.width, r.height);
    for (let i = 0; i < d.data.length; i += 4) if (isKeyed(d.data[i], d.data[i + 1], d.data[i + 2], key, tol)) d.data[i + 3] = 0;
    x.putImageData(d, 0, 0);
    keyed.current = c;
    redraw();
  }, [place?.img, key, tol]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Stamp the placed PNG into the terrain: its opaque pixels become ground (colour kept, material guessed); the rest is untouched. */
  function applyPlace() {
    if (!place || !keyed.current) return;
    pushUndo();
    const t = document.createElement("canvas"); t.width = W; t.height = H;
    const tx = t.getContext("2d")!;
    tx.drawImage(keyed.current, place.x, place.y, place.w, place.h);
    const x0 = Math.max(0, Math.floor(place.x)), y0 = Math.max(0, Math.floor(place.y));
    const x1 = Math.min(W, Math.ceil(place.x + place.w)), y1 = Math.min(H, Math.ceil(place.y + place.h));
    if (x1 > x0 && y1 > y0) {
      const sd = tx.getImageData(x0, y0, x1 - x0, y1 - y0).data, ac = art.current.getContext("2d")!, ad = ac.getImageData(x0, y0, x1 - x0, y1 - y0), m = mask.current;
      for (let yy = 0; yy < y1 - y0; yy++) for (let xx = 0; xx < x1 - x0; xx++) {
        const i = (yy * (x1 - x0) + xx) * 4;
        if (sd[i + 3] < 128) continue;
        ad.data[i] = sd[i]; ad.data[i + 1] = sd[i + 1]; ad.data[i + 2] = sd[i + 2]; ad.data[i + 3] = 255;
        m[(y0 + yy) * W + x0 + xx] = guess(sd[i], sd[i + 1], sd[i + 2]);
      }
      ac.putImageData(ad, x0, y0);
    }
    setPlace(null); setSpawns([]); setMsg(queue.current.length ? "Image stamped. Next image…" : "Image stamped into the terrain. Drop more, or paint over it."); redraw();
    nextQueued();
  }
  useEffect(() => {
    if (!place) return;
    const k = (e: KeyboardEvent) => { if (e.key === "Enter") applyPlace(); else if (e.key === "Escape") cancelPlace(); };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }); // re-bound each render so applyPlace sees the latest placement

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
    if (place && keyed.current) {
      const r = { x: place.x * k, y: place.y * k, w: place.w * k, h: place.h * k };
      ctx.globalAlpha = 0.92; ctx.drawImage(keyed.current, r.x, r.y, r.w, r.h); ctx.globalAlpha = 1;
      ctx.setLineDash([6, 4]); ctx.strokeStyle = "#ffd84d"; ctx.lineWidth = 2; ctx.strokeRect(r.x, r.y, r.w, r.h); ctx.setLineDash([]);
      for (const [hx, hy] of handles(place)) { ctx.fillStyle = "#ffd84d"; ctx.strokeStyle = "#1b1b1b"; ctx.lineWidth = 1.5; ctx.fillRect(hx * k - 6, hy * k - 6, 12, 12); ctx.strokeRect(hx * k - 6, hy * k - 6, 12, 12); }
      ctx.font = "bold 13px system-ui"; ctx.fillStyle = "#fff"; ctx.strokeStyle = "rgba(0,0,0,0.7)"; ctx.lineWidth = 3;
      const label = `${Math.round(place.w)}×${Math.round(place.h)}`; ctx.strokeText(label, r.x + 6, r.y - 8); ctx.fillText(label, r.x + 6, r.y - 8);
    }
  }, [tick, theme, water, spawns, place]);

  const toWorld = (e: React.PointerEvent<HTMLCanvasElement>) => { const r = e.currentTarget.getBoundingClientRect(); return { x: ((e.clientX - r.left) / r.width) * W, y: ((e.clientY - r.top) / r.height) * H }; };
  /** Handle points of a placement box: corners then edge midpoints, named to match HANDLE_MODES. */
  const handles = (r: { x: number; y: number; w: number; h: number }) => [
    [r.x, r.y], [r.x + r.w, r.y], [r.x, r.y + r.h], [r.x + r.w, r.y + r.h],
    [r.x + r.w / 2, r.y], [r.x + r.w / 2, r.y + r.h], [r.x, r.y + r.h / 2], [r.x + r.w, r.y + r.h / 2],
  ] as const;
  const HANDLE_MODES = ["nw", "ne", "sw", "se", "n", "s", "w", "e"];
  const down = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const p = toWorld(e);
    if (tool === "pick") {
      if (!place || !raw.current) { setMsg("Drop or import a PNG first, then pick its background colour."); return; }
      const ix = Math.floor(((p.x - place.x) / place.w) * raw.current.width), iy = Math.floor(((p.y - place.y) / place.h) * raw.current.height);
      if (ix < 0 || iy < 0 || ix >= raw.current.width || iy >= raw.current.height) { setMsg("Click inside the image to pick its background colour."); return; }
      const d = raw.current.getContext("2d")!.getImageData(ix, iy, 1, 1).data;
      setKey([d[0], d[1], d[2]]); setTool("brush");
      return;
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    if (place) {
      const tolW = (12 * W) / e.currentTarget.getBoundingClientRect().width; // 12 screen px in world units
      const hi = handles(place).findIndex(([hx, hy]) => Math.abs(p.x - hx) <= tolW && Math.abs(p.y - hy) <= tolW);
      const inside = p.x >= place.x && p.x <= place.x + place.w && p.y >= place.y && p.y <= place.y + place.h;
      if (hi >= 0 || inside) gesture.current = { mode: hi >= 0 ? HANDLE_MODES[hi] : "move", sx: p.x, sy: p.y, r: { x: place.x, y: place.y, w: place.w, h: place.h } };
      return;
    }
    pushUndo(); // one undo step per brush / eraser stroke
    gesture.current = { mode: "paint", sx: p.x, sy: p.y, r: { x: 0, y: 0, w: 0, h: 0 } };
    paint(p.x, p.y);
  };
  const move = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!(e.buttons & 1) || tool === "pick") return;
    const p = toWorld(e);
    const g = gesture.current;
    if (place && g) {
      const dx = p.x - g.sx, dy = p.y - g.sy, r = { ...g.r }, m = g.mode, min = 16;
      if (m === "move") { r.x += dx; r.y += dy; }
      else {
        if (m.includes("w")) { r.x = Math.min(g.r.x + g.r.w - min, g.r.x + dx); r.w = g.r.x + g.r.w - r.x; }
        if (m.includes("e")) r.w = Math.max(min, g.r.w + dx);
        if (m.includes("n")) { r.y = Math.min(g.r.y + g.r.h - min, g.r.y + dy); r.h = g.r.y + g.r.h - r.y; }
        if (m.includes("s")) r.h = Math.max(min, g.r.h + dy);
        if (m.length === 2 && !e.shiftKey) { // corner: keep the image's shape unless Shift is held
          const aspect = g.r.w / g.r.h, w = Math.max(r.w, r.h * aspect), h = w / aspect;
          if (m.includes("w")) r.x = g.r.x + g.r.w - w;
          if (m.includes("n")) r.y = g.r.y + g.r.h - h;
          r.w = w; r.h = h;
        }
      }
      setPlace({ ...place, ...r });
      return;
    }
    if (!place && gesture.current?.mode === "paint") paint(p.x, p.y);
  };
  const up = () => { gesture.current = null; };
  const onDrop = (e: React.DragEvent) => { e.preventDefault(); setDragOver(false); placeFiles(e.dataTransfer.files); };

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
    pushUndo();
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
        <button style={{ ...btn, opacity: undoStack.current.length ? 1 : 0.4 }} disabled={!undoStack.current.length} onClick={undo} title="Undo (Ctrl+Z)">↶ Undo</button>
        <button style={{ ...btn, opacity: redoStack.current.length ? 1 : 0.4 }} disabled={!redoStack.current.length} onClick={redo} title="Redo (Ctrl+Y / Ctrl+Shift+Z)">↷ Redo</button>
        <span style={{ width: 1, height: 22, background: "rgba(255,255,255,0.2)" }} />
        <button style={on(tool === "brush")} onClick={() => setTool("brush")}>🖌️ Brush</button>
        <button style={on(tool === "erase")} onClick={() => setTool("erase")}>🧽 Erase</button>
        {MATS.map((m) => <button key={m.id} style={on(mat === m.id && tool === "brush")} onClick={() => { setMat(m.id); setTool("brush"); const p = MAPS[theme].palette; const c = m.id === SOIL ? p.soil1 : m.id === ROCK ? p.rock : p.concrete; setColor(`#${c.map((v) => v.toString(16).padStart(2, "0")).join("")}`); }}>{m.name}</button>)}
        <input type="color" value={color} onChange={(e) => setColor(e.target.value)} title="Paint colour" />
        <label style={{ fontSize: 13 }}>Size <input type="range" min={4} max={120} value={size} onChange={(e) => setSize(Number(e.target.value))} /></label>
        <span style={{ width: 1, height: 22, background: "rgba(255,255,255,0.2)" }} />
        <label style={btn}>📥 Import PNGs (or drop them on the map)<input type="file" accept="image/*" multiple hidden onChange={(e) => { placeFiles(e.target.files); e.target.value = ""; }} /></label>
        <button style={on(tool === "pick")} onClick={() => setTool("pick")}>💧 Key out colour</button>
        <label style={{ fontSize: 13 }}>Tolerance <input type="range" min={0} max={120} value={tol} onChange={(e) => setTol(Number(e.target.value))} /></label>
        {key && <span style={{ width: 18, height: 18, borderRadius: 4, background: `rgb(${key.join(",")})`, border: "1px solid #fff" }} title="Keyed-out colour" />}
      </div>
      {place && (
        <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap", marginBottom: 8, padding: "6px 8px", borderRadius: 8, background: "rgba(255,216,77,0.12)", border: "1px solid rgba(255,216,77,0.4)" }}>
          <b style={{ fontSize: 13, color: "#ffd84d" }}>Placing image{batch.of > 1 ? ` ${batch.n} of ${batch.of}` : ""}</b>
          <button style={btn} onClick={() => setPlace({ ...place, x: 0, y: 0, w: W, h: H })}>⤢ Stretch to map</button>
          <button style={btn} onClick={() => { const k = Math.min(W / place.img.width, H / place.img.height), w = place.img.width * k, h = place.img.height * k; setPlace({ ...place, x: (W - w) / 2, y: H - h, w, h }); }}>⊡ Fit</button>
          <button style={btn} onClick={() => setPlace({ ...place, w: place.img.width, h: place.img.height })}>1:1</button>
          <span style={{ marginLeft: "auto", display: "flex", gap: 6 }}>
            <button style={{ ...btn, background: "#2f9e44", fontWeight: 700 }} onClick={applyPlace}>✔ Apply (Enter)</button>
            <button style={btn} onClick={cancelPlace}>✕ {batch.of > 1 && batch.n < batch.of ? "Skip" : "Cancel"} (Esc)</button>
            {batch.of > 1 && batch.n < batch.of && <button style={btn} onClick={() => { queue.current = []; setBatch({ n: 0, of: 0 }); setPlace(null); setMsg(""); }}>Cancel all</button>}
          </span>
        </div>
      )}
      <div onDragOver={(e) => { e.preventDefault(); setDragOver(true); }} onDragLeave={() => setDragOver(false)} onDrop={onDrop} style={{ position: "relative" }}>
        <canvas ref={view} width={1600} height={500} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}
          style={{ width: "100%", aspectRatio: "16 / 5", display: "block", borderRadius: 10, cursor: tool === "pick" ? "copy" : place ? "move" : "crosshair", touchAction: "none", border: "1px solid rgba(255,255,255,0.15)" }} />
        {dragOver && <div style={{ position: "absolute", inset: 0, display: "grid", placeItems: "center", borderRadius: 10, border: "3px dashed #ffd84d", background: "rgba(0,0,0,0.45)", fontSize: 20, fontWeight: 800, pointerEvents: "none" }}>📥 Drop PNGs to place them</div>}
      </div>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center", marginTop: 8 }}>
        <span style={{ fontSize: 13, opacity: 0.8 }}>Start from:</span>
        {MAP_IDS.map((id) => <button key={id} style={btn} onClick={() => startFrom(id)}>{MAPS[id].emoji}</button>)}
        <button style={btn} onClick={clearAll}>Blank</button>
        <span style={{ marginLeft: "auto", display: "flex", gap: 6, flexWrap: "wrap" }}>
          <button style={btn} onClick={checkSpawns}>👥 Check spawns</button>
          <button style={btn} onClick={exportPng}>📤 Export PNG</button>
          <button style={btn} onClick={() => void save()}>💾 Save</button>
          <button style={btn} onClick={() => onTest(build())}>▶ Test hot-seat</button>
          <button style={{ ...btn, background: canUse ? "#2f9e44" : "#555", fontWeight: 700, cursor: canUse ? "pointer" : "not-allowed" }} disabled={!canUse} title={canUse ? "" : "Only the host can change the map"} onClick={() => onUse(build())}>✔ Use in lobby (everyone){canUse ? "" : " · host only"}</button>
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
      <div style={{ marginTop: 12, fontSize: 12, opacity: 0.65 }}>Paint where soldiers stand; anything below the water line is a hazard. Rock and concrete resist blasts. Drop or import a PNG, then move / resize it and apply: it keeps its colours, and transparent pixels (or the keyed colour) leave the map underneath untouched. Use “Blank” first to build a map from images only.</div>
    </div>
  );
}
