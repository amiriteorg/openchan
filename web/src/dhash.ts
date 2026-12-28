/** dHash of a 9×8 RGBA picture; null when it's flat (solid colour, blank): those all hash alike. */
export function dhashOf(d: ArrayLike<number>): bigint | null {
  const grey = new Array<number>(72);
  for (let i = 0; i < 72; i++) grey[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
  if (Math.max(...grey) - Math.min(...grey) < 12) return null;
  return bitsOf(grey);
}

/** dHash from a 9×8 greyscale pixel array (row-major). */
export function bitsOf(px: ArrayLike<number>): bigint {
  let h = 0n;
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) h = (h << 1n) | (px[y * 9 + x] > px[y * 9 + x + 1] ? 1n : 0n);
  return h;
}
