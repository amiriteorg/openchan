/**
 * Visual near-duplicate check in the browser. Probed pictures carry the server's
 * 64-bit difference hash; for the rest, a tile's loaded thumbnail (same-origin, so
 * the canvas isn't tainted) is hashed in a worker (hashWorker.ts): drawing a 720 px
 * picture into a canvas decodes it again, 5–20 ms each on the main thread, which was
 * most of what a scroll cost. Thumbnails load well ahead of the viewport, so a hidden
 * tile normally never appears.
 */

import { bitsOf, dhashOf } from './dhash';

export { bitsOf as dhashFromGrey };

export function hamming(a: bigint, b: bigint): number {
  let x = a ^ b;
  let n = 0;
  while (x) {
    n += Number(x & 1n);
    x >>= 1n;
  }
  return n;
}

let canvas: HTMLCanvasElement | null = null;
export function hashImage(img: HTMLImageElement | HTMLCanvasElement): bigint | null {
  try {
    canvas ??= document.createElement('canvas');
    canvas.width = 9;
    canvas.height = 8;
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    ctx.drawImage(img, 0, 0, 9, 8);
    return dhashOf(ctx.getImageData(0, 0, 9, 8).data);
  } catch {
    return null;
  }
}

/** The server's hex hash; flat pictures (blank, one colour) hash to almost nothing and would all collide. */
export function serverHash(hex: string | undefined): bigint | null {
  if (!hex || !/^[0-9a-f]{1,16}$/i.test(hex)) return null;
  const h = BigInt(`0x${hex}`);
  let bits = 0;
  for (let x = h; x; x &= x - 1n) bits++;
  return bits < 6 || bits > 58 ? null : h;
}

type Idle = (cb: () => void) => void;
const idle: Idle =
  typeof requestIdleCallback === 'function' ? (cb) => void requestIdleCallback(cb, { timeout: 1500 }) : (cb) => void setTimeout(cb, 60);
let worker: Worker | null | undefined;
let seq = 0;
const asked = new Map<number, (h: bigint | null) => void>();
function hasher(): Worker | null {
  if (worker !== undefined) return worker;
  worker = null;
  if (typeof Worker !== 'function' || typeof OffscreenCanvas !== 'function' || typeof createImageBitmap !== 'function') return null;
  try {
    const w = new Worker(new URL('./hashWorker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (e: MessageEvent<{ id: number; h: string | null }>) => {
      asked.get(e.data.id)?.(e.data.h === null ? null : BigInt(`0x${e.data.h}`));
      asked.delete(e.data.id);
    };
    // no worker after all (an old browser): the rest are hashed here
    w.onerror = () => {
      worker = null;
      for (const f of asked.values()) f(null);
      asked.clear();
    };
    worker = w;
  } catch {
    /* hashed here, when idle */
  }
  return worker;
}

/** Fingerprint a loaded thumbnail: in the worker, or here when the main thread has nothing better to do. */
export function hashWhenIdle(img: HTMLImageElement, then: (h: bigint | null) => void) {
  const w = hasher();
  if (!w) return idle(() => then(img.isConnected ? hashImage(img) : null));
  asked.set(++seq, then);
  w.postMessage({ id: seq, url: img.currentSrc || img.src });
}

const bits32 = (x: number) => {
  x -= (x >>> 1) & 0x55555555;
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
};

/**
 * One registry per feed: returns true if this image duplicates one already kept. Every new
 * picture is compared with all of them, so the hashes are kept as pairs of plain integers
 * (as BigInts, a thousand pictures cost a scroll two seconds on a slow machine).
 */
export function makeVisualDedupe(threshold = 5) {
  const ids: string[] = [];
  const halves: number[] = [];
  return (id: string, h: bigint | null): boolean => {
    if (h === null) return false;
    const hi = Number(h >> 32n) | 0;
    const lo = Number(h & 0xffffffffn) | 0;
    for (let i = 0; i < ids.length; i++) if (bits32(halves[2 * i] ^ hi) + bits32(halves[2 * i + 1] ^ lo) <= threshold && ids[i] !== id) return true;
    ids.push(id);
    halves.push(hi, lo);
    return false;
  };
}
