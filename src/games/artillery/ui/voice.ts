/** Soldier voice lines via the browser's speech synthesis (per-class pitch / rate). Silent when unsupported or muted. */
import { getVol } from "../../../utils/sound";
import type { ClassId } from "../core/classes";

const KEY = "artillery:voice";
export const voiceOn = () => { try { return localStorage.getItem(KEY) !== "off"; } catch { return true; } };
export const setVoiceOn = (on: boolean) => { try { localStorage.setItem(KEY, on ? "on" : "off"); } catch { /* blocked */ } if (!on) stopVoice(); };

const TONE: Record<ClassId, [pitch: number, rate: number]> = {
  operator: [1.0, 1.05], pilot: [0.8, 1.1], spotter: [1.1, 0.95], shield: [0.6, 0.9],
  incinerator: [0.7, 1.0], engineer: [0.9, 1.0], chemist: [1.25, 1.05], signal: [1.35, 1.15],
};

export const LINES = {
  turn: ["Moving out.", "On it.", "Ready.", "Locked and loaded.", "My turn."],
  hit: ["Direct hit!", "Got 'em!", "Target down!", "Bullseye!"],
  hurt: ["Argh!", "I'm hit!", "Medic!", "That stung!"],
  ko: ["Man down!", "Enemy down!", "Scratch one!"],
  pickup: ["Supplies!", "Just what I needed.", "Nice drop."],
  ult: {
    drone: "Drone away!", gunship: "Gunship inbound!", artillery: "Fire for effect!", cover: "Cover up!",
    flame: "Burn it down!", turret: "Sentry online!", toxic: "Gas, gas, gas!", emp: "Jamming signals!",
  } as Record<string, string>,
};
export const pick = <T,>(xs: readonly T[]) => xs[Math.floor(Math.random() * xs.length)];

let last = 0;
/** Speak a line. `prio` interrupts whatever is playing; otherwise it is skipped while another line is still going. */
export function say(text: string, cls: ClassId | null = null, prio = false) {
  if (!voiceOn() || getVol() <= 0 || typeof window === "undefined" || !("speechSynthesis" in window)) return;
  const s = window.speechSynthesis, now = performance.now();
  if (!prio && (s.speaking || now - last < 900)) return;
  last = now;
  s.cancel();
  const u = new SpeechSynthesisUtterance(text);
  const [pitch, rate] = cls ? TONE[cls] : [0.75, 0.95];
  u.pitch = pitch; u.rate = rate; u.volume = Math.min(1, getVol() * 1.4);
  s.speak(u);
}
export function stopVoice() { try { window.speechSynthesis?.cancel(); } catch { /* none */ } }
