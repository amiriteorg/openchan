import sharp from 'sharp';
import { seedVariant } from './proxy';
import { turn } from './turns';
import { GRID_WIDTH, archiveResized, gridOrigin } from '../src/lib/gridImage';
import type { ImageQuality, IndexedImage } from '../src/types';
import { look } from './look';
import { USER_AGENT, readCapped, safeFetch } from './util';
import { aiFromBytes, aiVerdict } from '../src/lib/ai';

/**
 * Image quality probe for the local index.
 *
 * Downloads each indexed image once (bounded), then measures what metadata
 * can't tell us: the real pixel size, sharpness (variance of the Laplacian),
 * compression (bits per pixel), colourfulness, flat-graphic vs photo, alpha,
 * a 64-bit perceptual hash for near-duplicate collapse, and a dominant
 * colour. From that it derives a 0–100 score, a tier and plain tags
 * ("4k", "sharp", "graphic", "blue", "panorama"…) that search can filter on.
 */

const MAX_BYTES = 30 * 1024 * 1024;

async function download(url: string, referer?: string): Promise<Buffer> {
  const res = await safeFetch(url, {
    headers: { 'User-Agent': USER_AGENT, Accept: 'image/avif,image/webp,image/*,*/*;q=0.5', ...(referer ? { Referer: referer } : {}) },
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok || !res.body) {
    await res.body?.cancel().catch(() => {}); // free the connection
    throw new Error(`HTTP ${res.status}`);
  }
  const len = Number(res.headers.get('content-length') || 0);
  if (len > MAX_BYTES) {
    await res.body.cancel().catch(() => {});
    throw new Error('too large');
  }
  return readCapped(res, MAX_BYTES);
}

function laplacianVariance(px: Buffer, w: number, h: number): number {
  let sum = 0;
  let sum2 = 0;
  let n = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const v = px[i - w] + px[i + w] + px[i - 1] + px[i + 1] - 4 * px[i];
      sum += v;
      sum2 += v * v;
      n++;
    }
  }
  if (!n) return 0;
  const mean = sum / n;
  return sum2 / n - mean * mean;
}

function dhash(px: Buffer): string {
  // px: 9x8 greyscale
  let bits = 0n;
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      bits = (bits << 1n) | (px[y * 9 + x] > px[y * 9 + x + 1] ? 1n : 0n);
    }
  }
  return bits.toString(16).padStart(16, '0');
}

export function hamming(a: string, b: string): number {
  let x = BigInt(`0x${a}`) ^ BigInt(`0x${b}`);
  let c = 0;
  while (x) {
    c += Number(x & 1n);
    x >>= 1n;
  }
  return c;
}

function hueName(r: number, g: number, b: number): string {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2 / 255;
  const s = max === min ? 0 : (max - min) / (255 - Math.abs(max + min - 255));
  if (l < 0.14) return 'black';
  if (l > 0.9 && s < 0.25) return 'white';
  if (s < 0.16) return 'grey';
  let h = 0;
  const d = max - min;
  if (max === r) h = ((g - b) / d) % 6;
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  h = (h * 60 + 360) % 360;
  if ((h < 40 || h > 330) && l < 0.42 && s < 0.6 && h < 40) return 'brown';
  if (h < 15 || h >= 345) return 'red';
  if (h < 40) return 'orange';
  if (h < 66) return 'yellow';
  if (h < 160) return 'green';
  if (h < 190) return 'teal';
  if (h < 255) return 'blue';
  if (h < 290) return 'purple';
  return 'pink';
}

/**
 * What to download to judge a picture. Usually the file itself; but Openverse's
 * own image endpoint is throttled (use the Flickr / Wikimedia original it points
 * to), and archive.org originals are 5–8 MB (judge a 1600 px copy from its IIIF
 * server, and keep the real size from archive.org's metadata).
 */
export function probeSource(item: Pick<IndexedImage, 'fullUrl' | 'thumbUrl' | 'originalUrl' | 'source' | 'width' | 'height'>): { url: string; derivative: boolean } {
  const url = item.fullUrl || item.thumbUrl || '';
  if (item.source === 'openverse' && item.originalUrl && /(^|\.)(staticflickr\.com|upload\.wikimedia\.org)$/.test(hostOf(item.originalUrl)))
    return { url: item.originalUrl, derivative: false };
  const resized = archiveResized(url, 1600);
  if (resized !== url && Number(item.width) > 0 && Number(item.height) > 0) return { url: resized, derivative: true };
  return { url, derivative: false };
}
const hostOf = (u: string) => {
  try {
    return new URL(u).hostname;
  } catch {
    return '';
  }
};

export async function analyze(
  item: Pick<IndexedImage, 'fullUrl' | 'thumbUrl' | 'referer' | 'source' | 'originalUrl' | 'width' | 'height'>,
): Promise<ImageQuality> {
  const { url, derivative } = probeSource(item);
  if (!url || !/^https?:/.test(url)) throw new Error('no remote url');
  const buf = await download(url, item.referer);
  const img = sharp(buf, { failOn: 'none', animated: false, limitInputPixels: 268_000_000 });
  const meta = await img.metadata();
  const fileW = meta.autoOrient?.width ?? meta.width ?? 0;
  const fileH = meta.autoOrient?.height ?? meta.height ?? 0;
  if (!fileW || !fileH) throw new Error('not an image');
  // a resized copy was judged: the picture's real size is the source's
  const width = derivative ? Number(item.width) : fileW;
  const height = derivative ? Number(item.height) : fileH;
  // we hold the picture now: leave its grid tile in the image cache for later
  const grid = gridOrigin(item);
  void seedVariant(grid.url, grid.any, buf, `image/${meta.format ?? 'jpeg'}`, GRID_WIDTH).catch(() => false);

  // a fresh pipeline per copy, not base.clone(): sharp's clone() deep-copies its options,
  // the downloaded file included, on the API's thread (a tenth of its time on production)
  const base = () => sharp(buf, { failOn: 'none', animated: false, limitInputPixels: 268_000_000 }).rotate();
  const [grey, small, hashPx, stats] = await Promise.all([
    turn(2, () => base().resize(512, 512, { fit: 'inside', withoutEnlargement: true }).greyscale().raw().toBuffer({ resolveWithObject: true })),
    turn(2, () => base().resize(96, 96, { fit: 'inside' }).removeAlpha().raw().toBuffer({ resolveWithObject: true })),
    turn(2, () => base().resize(9, 8, { fit: 'fill' }).greyscale().raw().toBuffer()),
    turn(2, () => base().stats()),
  ]);

  // sharpness: Laplacian variance on a ≤512 px greyscale copy
  const sharpness = laplacianVariance(grey.data, grey.info.width, grey.info.height);

  // colourfulness (Hasler & Süsstrunk) + flat-colour count on a 96 px copy
  let sumRg = 0, sumYb = 0, sumRg2 = 0, sumYb2 = 0, lum = 0;
  const palette = new Set<number>();
  const n = small.info.width * small.info.height;
  for (let i = 0; i < n; i++) {
    const r = small.data[i * 3], g = small.data[i * 3 + 1], b = small.data[i * 3 + 2];
    const rg = r - g;
    const yb = 0.5 * (r + g) - b;
    sumRg += rg; sumYb += yb; sumRg2 += rg * rg; sumYb2 += yb * yb;
    lum += 0.2126 * r + 0.7152 * g + 0.0722 * b;
    palette.add(((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3));
  }
  const mRg = sumRg / n, mYb = sumYb / n;
  const sdRg = Math.sqrt(Math.max(0, sumRg2 / n - mRg * mRg));
  const sdYb = Math.sqrt(Math.max(0, sumYb2 / n - mYb * mYb));
  const colorfulness = Math.sqrt(sdRg ** 2 + sdYb ** 2) + 0.3 * Math.sqrt(mRg ** 2 + mYb ** 2);
  const brightness = lum / n / 255;
  const uniqueColors = palette.size;
  const graphic = uniqueColors < Math.min(600, n * 0.12);

  const bytes = buf.length;
  const bpp = (bytes * 8) / (fileW * fileH);
  const longEdge = Math.max(width, height);
  const dom = stats.dominant ?? { r: 128, g: 128, b: 128 };
  const hasAlpha = !!meta.hasAlpha && !stats.isOpaque;

  // score: resolution 0–45, sharpness 0–35, compression 0–20
  const resScore = Math.max(0, Math.min(45, (Math.log2(Math.max(longEdge, 200) / 200) / Math.log2(4000 / 200)) * 45));
  const sharpScore = graphic ? 30 : Math.max(0, Math.min(35, (Math.log10(Math.max(sharpness, 1)) / Math.log10(1500)) * 35));
  const lossy = meta.format === 'jpeg' || meta.format === 'webp' || meta.format === 'heif' || meta.format === 'avif';
  const compScore = !lossy ? 20 : bpp >= 1.2 ? 20 : bpp >= 0.6 ? 15 : bpp >= 0.3 ? 9 : 4;
  const score = Math.round(resScore + sharpScore + compScore);
  const tier = score >= 80 ? 'excellent' : score >= 62 ? 'good' : score >= 42 ? 'fair' : 'poor';

  // AI evidence from the file itself (C2PA/IPTC/EXIF/PNG text), camera EXIF against
  const exifAscii = meta.exif ? Buffer.from(meta.exif).toString('latin1') : undefined;
  const evidence = aiFromBytes(buf, exifAscii);
  const ai = aiVerdict({ bytesSignals: evidence.signals, camera: evidence.camera, width, height });

  const seen = await look(buf.length < 6_000_000 ? buf : await turn(2, () => base().resize(512, 512, { fit: 'inside' }).jpeg().toBuffer()));

  const ar = width / height;
  const tags = [
    ai.verdict === 'ai' ? 'ai-generated' : '',
    longEdge >= 3840 ? '4k' : longEdge >= 2560 ? '2k' : longEdge >= 1920 ? 'full hd' : longEdge >= 1200 ? 'hd' : 'low-res',
    graphic ? 'graphic' : 'photo',
    !graphic && sharpness < 40 ? 'blurry' : !graphic && sharpness > 600 ? 'sharp' : '',
    ar > 2.2 ? 'panorama' : ar > 1.08 ? 'landscape' : ar < 0.5 ? 'tall' : ar < 0.92 ? 'portrait' : 'square',
    colorfulness < 9 ? 'monochrome' : colorfulness > 70 ? 'vivid' : '',
    brightness < 0.25 ? 'dark' : brightness > 0.78 ? 'light' : '',
    hasAlpha ? 'transparent' : '',
    hueName(dom.r, dom.g, dom.b),
  ].filter(Boolean);

  return {
    width,
    height,
    bytes,
    format: meta.format ?? 'unknown',
    bpp: Math.round(bpp * 100) / 100,
    sharpness: Math.round(sharpness),
    colorfulness: Math.round(colorfulness),
    brightness: Math.round(brightness * 100) / 100,
    graphic,
    hasAlpha,
    dhash: dhash(hashPx),
    dominant: `#${[dom.r, dom.g, dom.b].map((c) => c.toString(16).padStart(2, '0')).join('')}`,
    score,
    tier,
    tags,
    ai,
    look: seen ? { a: Math.round(seen.a * 100) / 100, j: Math.round(seen.j * 100) / 100 } : undefined,
    at: Date.now(),
  };
}
