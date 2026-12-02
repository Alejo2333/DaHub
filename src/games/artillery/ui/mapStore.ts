/** Custom maps: saved in IndexedDB (they can be MBs), plus an in-memory cache of maps received from the host (by hash). */
import { CONFIG } from "../config";
import type { CustomMap } from "../core/custommap";
import type { Terrain } from "../core/terrain";

const DB = "artillery-maps", STORE = "maps";
function db(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: "name" });
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function tx<T>(mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const d = await db();
  return new Promise((res, rej) => { const r = f(d.transaction(STORE, mode).objectStore(STORE)); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
}
export const listMaps = () => tx<CustomMap[]>("readonly", (s) => s.getAll() as IDBRequest<CustomMap[]>).catch(() => [] as CustomMap[]);
export const saveMap = (m: CustomMap) => tx("readwrite", (s) => s.put(m));
export const deleteMap = (name: string) => tx("readwrite", (s) => s.delete(name));

/* ---- maps received over the network ---- */
const cache = new Map<string, CustomMap>();
const subs = new Set<() => void>();
export const cachedMap = (hash: string | undefined | null) => (hash ? cache.get(hash) ?? null : null);
export function cacheMap(m: CustomMap) { cache.set(m.hash, m); subs.forEach((f) => f()); }
export function onMapCached(f: () => void) { subs.add(f); return () => { subs.delete(f); }; }

/** Decode the artwork and paint it onto the terrain (cosmetic; forces one full terrain re-render). */
export function applyColors(t: Terrain, dataUrl: string | undefined): Promise<void> {
  if (!dataUrl) return Promise.resolve();
  return new Promise((res) => {
    const img = new Image();
    img.onload = () => {
      const cv = document.createElement("canvas");
      cv.width = CONFIG.world.width; cv.height = CONFIG.world.height;
      const c = cv.getContext("2d")!;
      c.drawImage(img, 0, 0, cv.width, cv.height);
      t.colors = c.getImageData(0, 0, cv.width, cv.height).data;
      t.version++;
      res();
    };
    img.onerror = () => res();
    img.src = dataUrl;
  });
}
