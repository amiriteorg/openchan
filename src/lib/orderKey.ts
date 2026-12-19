/**
 * Excalidraw orders elements by fractional index ("a0", "a0V", "b00"…). A
 * malformed key makes Excalidraw throw on every scene update, so keys from the
 * network are checked (same rules as the fractional-indexing package).
 */
const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const SMALLEST_INTEGER = `A${'0'.repeat(26)}`;

export function isValidOrderKey(key: unknown): key is string {
  if (typeof key !== 'string' || !key || key.length > 200 || key === SMALLEST_INTEGER) return false;
  for (const ch of key) if (!DIGITS.includes(ch)) return false;
  const head = key[0];
  let intLen: number;
  if (head >= 'a' && head <= 'z') intLen = head.charCodeAt(0) - 97 + 2;
  else if (head >= 'A' && head <= 'Z') intLen = 90 - head.charCodeAt(0) + 2;
  else return false;
  if (key.length < intLen) return false;
  const fraction = key.slice(intLen);
  return !fraction.endsWith('0');
}
