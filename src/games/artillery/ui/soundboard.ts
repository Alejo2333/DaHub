/**
 * Soundboard: every audio file in ../soundboard is listed automatically (drop files in, rebuild / dev-reload).
 * Only players whose soldiers are all dead may play them; the host relays the request so everyone hears it.
 */
import { getVol } from "../../../utils/sound";

const FILES = import.meta.glob("../soundboard/*.{mp3,wav,ogg,m4a,webm,MP3,WAV,OGG,M4A,WEBM}", { eager: true, query: "?url", import: "default" }) as Record<string, string>;
const urls = new Map<string, string>();
for (const [path, url] of Object.entries(FILES)) urls.set(path.split("/").pop()!.replace(/\.\w+$/, ""), url);

/** Sound names (file names without extension), sorted. */
export const SOUNDS: readonly string[] = [...urls.keys()].sort((a, b) => a.localeCompare(b));
export const label = (n: string) => n.replace(/_[A-Za-z0-9]{5,8}$/, "").replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

/** Where a sound happens relative to the camera: dx in world px (+ = right), distance in world px. Same shape as ui/sfx.ts. */
export interface Place { dx: number; dist: number }

let ctx: AudioContext | null = null;
function audioCtx(): AudioContext | null {
  try {
    ctx ??= new AudioContext();
    if (ctx.state === "suspended") void ctx.resume();
    return ctx;
  } catch { return null; }
}

const playing = new Set<HTMLAudioElement>();
/**
 * Play a soundboard sound for this client. With `at` it is spatial (positional): panned toward the soldier who played it
 * and quieter the farther they are from the camera (same curve as ui/sfx.ts). Without `at` it is centred at full volume.
 * At most 3 clips overlap; the host rate-limits players.
 */
export function playSound(name: string, at?: Place) {
  const url = urls.get(name);
  if (!url || getVol() <= 0) return;
  try {
    if (playing.size >= 3) { const first = playing.values().next().value!; first.pause(); playing.delete(first); }
    const a = new Audio(url);
    const vol = Math.min(1, getVol());
    const c = audioCtx();
    if (c) {
      const fall = at ? Math.max(0.15, 1 - at.dist / 2400) : 1;
      const src = c.createMediaElementSource(a), pan = c.createStereoPanner(), gain = c.createGain();
      pan.pan.value = at ? Math.max(-1, Math.min(1, at.dx / 900)) : 0;
      gain.gain.value = vol * fall;
      src.connect(pan).connect(gain).connect(c.destination);
      a.onended = () => { playing.delete(a); src.disconnect(); };
    } else {
      a.volume = vol; // no Web Audio: plain, centred
      a.onended = () => playing.delete(a);
    }
    playing.add(a);
    void a.play().catch(() => playing.delete(a));
  } catch { /* audio blocked */ }
}
const TAUNT_KEY = "artillery:taunt";
export interface Taunt { kill?: string; death?: string }
export const loadTaunt = (): Taunt => { try { const t = JSON.parse(localStorage.getItem(TAUNT_KEY) ?? "{}"); return { kill: SOUNDS.includes(t.kill) ? t.kill : undefined, death: SOUNDS.includes(t.death) ? t.death : undefined }; } catch { return {}; } };
export const saveTaunt = (t: Taunt) => { try { localStorage.setItem(TAUNT_KEY, JSON.stringify(t)); } catch { /* blocked */ } };
