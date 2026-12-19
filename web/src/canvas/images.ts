/**
 * Canvas pictures are references to openchan's own image paths (the proxy and
 * board files), never uploaded bytes. Here: recognise such paths, derive a
 * stable file id from one, and turn it into the data: URL Excalidraw draws.
 */

const FILE_RE = /^\/file\/(thumb\/)?[a-f0-9]{64}\.[a-z0-9]+$/;
const EXCALIDRAW_MIME = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/svg+xml', 'image/bmp', 'image/avif', 'image/x-icon']);

/** Same-origin openchan image path for `raw` (absolute or relative), else null. */
export function openchanSrc(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const s = raw.trim().split(/\r?\n/)[0];
  if (!s || s.length > 2048) return null;
  let u: URL;
  try {
    u = new URL(s, location.origin);
  } catch {
    return null;
  }
  if (u.origin !== location.origin) return null;
  const path = u.pathname + u.search;
  if (u.pathname === '/api/img' && u.search) return path;
  return FILE_RE.test(u.pathname) && !u.search ? u.pathname : null;
}

/** First <img src> in pasted/dropped HTML that is an openchan image. */
export function openchanSrcFromHtml(html: string | null | undefined): string | null {
  if (!html || !html.includes('<img')) return null;
  const doc = new DOMParser().parseFromString(html, 'text/html');
  for (const img of Array.from(doc.images)) {
    const src = openchanSrc(img.getAttribute('src'));
    if (src) return src;
  }
  return null;
}

/** Deterministic id for a src (cyrb53 ×2), so the same picture shares one file. */
export function fileIdFor(src: string): string {
  const h = (str: string, seed: number) => {
    let h1 = 0xdeadbeef ^ seed;
    let h2 = 0x41c6ce57 ^ seed;
    for (let i = 0; i < str.length; i++) {
      const ch = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
  };
  return `oc${h(src, 1)}${h(src, 7)}`;
}

export interface LoadedImage {
  dataURL: string;
  mimeType: string;
  width: number;
  height: number;
}

const cache = new Map<string, Promise<LoadedImage | null>>();

function readDataURL(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

function measure(dataURL: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve({ width: img.naturalWidth || 400, height: img.naturalHeight || 300 });
    img.onerror = () => resolve({ width: 400, height: 300 });
    img.src = dataURL;
  });
}

/** Fetch a same-origin image once and keep it as a data: URL (null if it isn't a usable image). */
export function loadImage(src: string): Promise<LoadedImage | null> {
  let p = cache.get(src);
  if (!p) {
    p = (async () => {
      try {
        const res = await fetch(src, { credentials: 'same-origin' });
        if (!res.ok) return null;
        const blob = await res.blob();
        const mimeType = (blob.type || '').split(';')[0].toLowerCase();
        if (!EXCALIDRAW_MIME.has(mimeType)) return null;
        const dataURL = await readDataURL(blob);
        const size = await measure(dataURL);
        return { dataURL, mimeType, ...size };
      } catch {
        return null;
      }
    })();
    cache.set(src, p);
    // a failure may be transient: let the next attempt retry
    p.then((v) => {
      if (!v) cache.delete(src);
    });
    if (cache.size > 400) cache.delete(cache.keys().next().value!);
  }
  return p;
}

/**
 * Tidy masonry for seed pictures: columns of equal width, each picture into the
 * shortest column. Returns boxes in scene units, top-left at (x0, y0).
 */
export function masonry(sizes: { w?: number; h?: number }[], x0 = 0, y0 = 0, colW = 280, gap = 16): { x: number; y: number; width: number; height: number }[] {
  const cols = Math.max(1, Math.min(5, Math.ceil(Math.sqrt(sizes.length))));
  const heights = new Array<number>(cols).fill(0);
  return sizes.map(({ w, h }) => {
    const ratio = w && h && w > 0 && h > 0 ? Math.min(3, Math.max(0.25, h / w)) : 0.75;
    const height = Math.round(colW * ratio);
    let c = 0;
    for (let i = 1; i < cols; i++) if (heights[i] < heights[c]) c = i;
    const box = { x: x0 + c * (colW + gap), y: y0 + heights[c], width: colW, height };
    heights[c] += height + gap;
    return box;
  });
}
