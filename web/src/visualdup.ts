/**
 * Visual near-duplicate check in the browser. When a tile's thumbnail loads
 * (same-origin, so the canvas isn't tainted) we take a 64-bit difference hash
 * and hide the tile if an already-shown one looks the same. Thumbnails load
 * well ahead of the viewport, so a hidden tile normally never appears.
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
export function hashImage(img: HTMLImageElement): bigint | null {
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
