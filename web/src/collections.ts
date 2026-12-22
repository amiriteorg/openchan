import type { Collection, Pin } from './api';
import { collectionsStore, samePin, signals } from './state';

const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

export function createCollection(name: string, pins: Pin[] = []): Collection {
  const now = Date.now();
  const c: Collection = { id: uid(), name: name.trim().slice(0, 60) || 'Untitled', pins, created: now, updated: now };
  collectionsStore.set([c, ...collectionsStore.get()]);
  return c;
}

export function updateCollection(id: string, fn: (c: Collection) => Collection) {
  collectionsStore.set(collectionsStore.get().map((c) => (c.id === id ? { ...fn(c), updated: Date.now() } : c)));
}

export function toggleInCollection(id: string, pin: Pin) {
  if (!collectionsStore.get().find((c) => c.id === id)?.pins.some((p) => samePin(p, pin))) signals.note(pin, 'collect');
  updateCollection(id, (c) => ({
    ...c,
    pins: c.pins.some((p) => samePin(p, pin)) ? c.pins.filter((p) => !samePin(p, pin)) : [pin, ...c.pins].slice(0, 500),
  }));
}

export function deleteCollection(id: string) {
  collectionsStore.set(collectionsStore.get().filter((c) => c.id !== id));
}

/* ---------------- colour palette (k-means on thumbnails) ---------------- */

function load(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

const hex = (c: number[]) => `#${c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;

/** A 32 px copy, decoded and shrunk away from the page's own thread (a full tile took 10–40 ms on a phone). */
async function small(src: string): Promise<CanvasImageSource> {
  try {
    const r = await fetch(src);
    if (r.ok) return await createImageBitmap(await r.blob(), { resizeWidth: 32, resizeHeight: 32, resizeQuality: 'medium' });
  } catch {
    /* an SVG, or a browser without it: the ordinary way */
  }
  return load(src);
}

/** Dominant colours across a set of images (same-origin thumbs only, so canvas isn't tainted). */
export async function paletteOf(pins: Pin[], k = 6): Promise<string[]> {
  const px: number[][] = [];
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 32;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  await Promise.all(
    pins.slice(0, 24).map(async (p) => {
      try {
        const img = await small(p.thumb);
        ctx.clearRect(0, 0, 32, 32);
        ctx.drawImage(img, 0, 0, 32, 32);
        const d = ctx.getImageData(0, 0, 32, 32).data;
        for (let i = 0; i < d.length; i += 16) if (d[i + 3] > 200) px.push([d[i], d[i + 1], d[i + 2]]);
      } catch {
        /* skip */
      }
    }),
  );
  if (px.length < k) return [];
  let centers = Array.from({ length: k }, (_, i) => px[Math.floor((i / k) * px.length)]);
  for (let iter = 0; iter < 8; iter++) {
    const sums = centers.map(() => [0, 0, 0, 0]);
    for (const p of px) {
      let best = 0;
      let bd = Infinity;
      centers.forEach((c, j) => {
        const d = (c[0] - p[0]) ** 2 + (c[1] - p[1]) ** 2 + (c[2] - p[2]) ** 2;
        if (d < bd) (bd = d), (best = j);
      });
      const s = sums[best];
      s[0] += p[0];
      s[1] += p[1];
      s[2] += p[2];
      s[3]++;
    }
    centers = sums.map((s, j) => (s[3] ? [s[0] / s[3], s[1] / s[3], s[2] / s[3]] : centers[j]));
  }
  const lum = (c: number[]) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  return centers.sort((a, b) => lum(a) - lum(b)).map(hex);
}

/* ---------------- moodboard export (PNG collage) ---------------- */

export async function exportCollage(c: Collection, palette: string[]): Promise<Blob> {
  const W = 2400;
  const pad = 48;
  const gap = 16;
  const cols = c.pins.length > 8 ? 4 : 3;
  const colW = (W - pad * 2 - gap * (cols - 1)) / cols;
  const imgs = await Promise.all(c.pins.slice(0, 36).map((p) => load(p.full).catch(() => load(p.thumb)).catch(() => null)));
  const heights = new Array(cols).fill(0);
  const placed: { img: HTMLImageElement; x: number; y: number; w: number; h: number }[] = [];
  for (const img of imgs) {
    if (!img) continue;
    const col = heights.indexOf(Math.min(...heights));
    const h = colW * (img.naturalHeight / img.naturalWidth);
    placed.push({ img, x: pad + col * (colW + gap), y: heights[col], w: colW, h });
    heights[col] += h + gap;
  }
  const head = 160;
  const foot = palette.length ? 150 : 40;
  const H = Math.round(head + Math.max(...heights, 0) + foot);
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = '#0f0f10';
  ctx.font = '800 64px ui-sans-serif, -apple-system, Segoe UI, Inter, sans-serif';
  ctx.fillText(c.name, pad, 100);
  ctx.fillStyle = '#6e6e73';
  ctx.font = '500 26px ui-sans-serif, -apple-system, Segoe UI, Inter, sans-serif';
  ctx.fillText(`${c.pins.length} images · openchan.app`, pad, 140);
  for (const p of placed) {
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(p.x, head + p.y, p.w, p.h, 14);
    ctx.clip();
    ctx.drawImage(p.img, p.x, head + p.y, p.w, p.h);
    ctx.restore();
  }
  palette.forEach((col, i) => {
    const sw = (W - pad * 2 - gap * (palette.length - 1)) / palette.length;
    const x = pad + i * (sw + gap);
    const y = H - foot + 20;
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.roundRect(x, y, sw, 70, 12);
    ctx.fill();
    ctx.fillStyle = '#6e6e73';
    ctx.font = '500 22px ui-monospace, Menlo, monospace';
    ctx.fillText(col.toUpperCase(), x, y + 100);
  });
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('export failed'))), 'image/png'));
}

/** Original-resolution URL for a pin (drops the proxy's resize so you get the source file). */
export function originalUrl(p: Pin): string {
  if (p.orig) return p.orig;
  if (p.full.startsWith('/api/img?')) {
    const u = new URL(p.full, location.origin);
    u.searchParams.delete('w');
    u.searchParams.delete('q');
    u.searchParams.delete('f');
    return u.pathname + u.search;
  }
  return p.full;
}

/** Save the original image to the device. */
/** Fetch the original. With `asFile` the caller gets a File (to share) and nothing is downloaded. */
export async function downloadPin(p: Pin, asFile = false): Promise<File | void> {
  signals.note(p, 'download');
  const res = await fetch(originalUrl(p));
  if (!res.ok) throw new Error(`Download failed (${res.status})`);
  const blob = await res.blob();
  const ext = (blob.type.split('/')[1] || 'jpg').replace('jpeg', 'jpg').replace('svg+xml', 'svg');
  const name = (p.title || 'openchan-image').replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'openchan-image';
  if (asFile) return new File([blob], `${name}.${ext}`, { type: blob.type || 'image/jpeg' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${name}.${ext}`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

/** Turn pins into File objects for posting (same-origin URLs only). */
export async function pinsToFiles(pins: Pin[]): Promise<File[]> {
  const out: File[] = [];
  for (const [i, p] of pins.slice(0, 4).entries()) {
    try {
      const res = await fetch(p.full);
      if (!res.ok) continue;
      const blob = await res.blob();
      if (!blob.type.startsWith('image/')) continue;
      const ext = blob.type.split('/')[1]?.replace('jpeg', 'jpg') || 'jpg';
      const name = (p.title || `image-${i + 1}`).replace(/[^\w-]+/g, '-').slice(0, 40) || `image-${i + 1}`;
      out.push(new File([blob], `${name}.${ext}`, { type: blob.type }));
    } catch {
      /* skip */
    }
  }
  return out;
}
