import { hashImage } from './visualdup';

/**
 * Reverse image search. The browser shrinks the picture to 9×8 greys and turns them
 * into 64 bits, the same fingerprint the server made of every picture it checked.
 * Only those bits are sent (as the search "match:<16 hex digits>").
 */
const shown = new Map<string, string>();
/** the picture someone just gave, to show beside its results (this page load only) */
export const matchedFile = (q: string) => shown.get(q);

export async function matchFile(file: Blob): Promise<string> {
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.src = url;
  try {
    await img.decode();
  } catch {
    URL.revokeObjectURL(url);
    throw new Error('That file isn’t a picture this browser can open.');
  }
  // down in halves: one jump from 4000 px to 9 skips most pixels and gives another fingerprint
  let src: HTMLImageElement | HTMLCanvasElement = img;
  let w = img.naturalWidth || 512;
  let h = img.naturalHeight || 512;
  if (Math.max(w, h) > 2048) {
    const k = 2048 / Math.max(w, h);
    (w *= k), (h *= k);
  }
  do {
    w = Math.max(18, Math.round(w / 2));
    h = Math.max(16, Math.round(h / 2));
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d')!;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(src, 0, 0, w, h);
    src = c;
  } while (w > 18 || h > 16);
  const hash = hashImage(src);
  if (hash === null) {
    URL.revokeObjectURL(url);
    throw new Error('That picture is too plain to tell apart from others.');
  }
  const q = `match:${hash.toString(16).padStart(16, '0')}`;
  shown.set(q, url);
  return q;
}

/** Paste or drop a picture anywhere outside a form: find where it's from. */
export function installMatch(go: (q: string) => void, failed: (message: string) => void) {
  const run = (f: File) => void matchFile(f).then(go, (e: Error) => failed(e.message));
  const busy = (t: EventTarget | null) => !!(t as HTMLElement | null)?.closest?.('input, textarea, [contenteditable], .composer, .modal, .sheet, .excalidraw, .pen');
  const picture = (d: DataTransfer | null) => [...(d?.files ?? [])].find((f) => f.type.startsWith('image/'));
  const skip = () => /^#\/(canvas|pen|t)\b/.test(location.hash) || !!document.querySelector('.modal, .sheet');
  addEventListener('paste', (e) => {
    const f = picture(e.clipboardData);
    if (!f || busy(e.target) || skip()) return;
    e.preventDefault();
    run(f);
  });
  addEventListener('dragover', (e) => {
    if (e.dataTransfer?.types.includes('Files') && !busy(e.target) && !skip()) e.preventDefault();
  });
  addEventListener('drop', (e) => {
    if (busy(e.target) || skip()) return;
    const f = picture(e.dataTransfer);
    if (!f) return;
    e.preventDefault();
    run(f);
  });
}
