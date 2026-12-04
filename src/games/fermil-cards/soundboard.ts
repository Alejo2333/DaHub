/**
 * Soundboard clips: every audio file in ./soundboard plus the shared clips in the Artillery soundboard folder.
 * Lives outside ui/ because the host checks names against this list.
 */
import { getVol } from "../../utils/sound";

const OWN = import.meta.glob("./soundboard/*.{mp3,wav,ogg,m4a,webm,MP3,WAV,OGG,M4A,WEBM}", { eager: true, query: "?url", import: "default" }) as Record<string, string>;
const SHARED = import.meta.glob("../artillery/soundboard/*.{mp3,wav,ogg,m4a,webm,MP3,WAV,OGG,M4A,WEBM}", { eager: true, query: "?url", import: "default" }) as Record<string, string>;
const urls = new Map<string, string>();
for (const [path, url] of Object.entries({ ...SHARED, ...OWN })) urls.set(path.split("/").pop()!.replace(/\.\w+$/, ""), url);

export const SOUNDS: readonly string[] = [...urls.keys()].sort((a, b) => a.localeCompare(b));
export const SOUND_COOLDOWN = 8000;
export const soundLabel = (n: string) => n.replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

const playing = new Set<HTMLAudioElement>();
export function playSound(name: string) {
  const url = urls.get(name);
  if (!url || getVol() <= 0) return;
  try {
    // Never more than three clips at once; the oldest gets cut off.
    if (playing.size >= 3) { const first = playing.values().next().value!; first.pause(); playing.delete(first); }
    const a = new Audio(url);
    a.volume = Math.min(1, getVol());
    a.onended = () => playing.delete(a);
    playing.add(a);
    void a.play().catch(() => playing.delete(a));
  } catch { /* audio blocked */ }
}
