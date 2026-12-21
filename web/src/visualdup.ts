/**
 * Visual near-duplicate check in the browser. Probed pictures carry the server's
 * 64-bit difference hash; for the rest, a tile's loaded thumbnail (same-origin, so
 * the canvas isn't tainted) is hashed when the browser is idle — drawing a 720 px
 * picture into a canvas costs 5–20 ms, and doing it in every tile's load handler
 * was most of the feed's main-thread time. Thumbnails load well ahead of the
 * viewport, so a hidden tile normally never appears.
 */

/** dHash from a 9×8 greyscale pixel array (row-major). */
export function dhashFromGrey(px: ArrayLike<number>): bigint {
  let h = 0n;
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) h = (h << 1n) | (px[y * 9 + x] > px[y * 9 + x + 1] ? 1n : 0n);
  return h;
}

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
    const d = ctx.getImageData(0, 0, 9, 8).data;
    const grey = new Array<number>(72);
    for (let i = 0; i < 72; i++) grey[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
    // flat images (solid colour, blank) hash to near-zero and would collide: skip them
    const spread = Math.max(...grey) - Math.min(...grey);
    if (spread < 12) return null;
    return dhashFromGrey(grey);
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
/** Hash a loaded thumbnail when the main thread has nothing better to do. */
export function hashWhenIdle(img: HTMLImageElement, then: (h: bigint | null) => void) {
  idle(() => then(img.isConnected ? hashImage(img) : null));
}

/** One registry per feed: returns true if this image duplicates one already kept. */
export function makeVisualDedupe(threshold = 5) {
  const seen: { id: string; h: bigint }[] = [];
  return (id: string, h: bigint | null): boolean => {
    if (h === null) return false;
    for (const s of seen) if (s.id !== id && hamming(s.h, h) <= threshold) return true;
    seen.push({ id, h });
    return false;
  };
}
