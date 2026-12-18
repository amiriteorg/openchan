import { apiUrl } from './apiBase';
import { getUpload } from './uploads';

export interface ImageLike {
  id: string;
  thumbUrl?: string;
  fullUrl?: string;
  uploaded?: boolean;
  source?: string;
  referer?: string;
}

export function proxiedUrl(
  url: string,
  opts: { any?: boolean; referer?: string; w?: number; q?: number; f?: 'webp' | 'jpeg' | 'png' } = {},
): string {
  let out = `/api/img?url=${encodeURIComponent(url)}`;
  if (opts.any) out += '&any=1';
  if (opts.referer) out += `&ref=${encodeURIComponent(opts.referer)}`;
  if (opts.w) out += `&w=${Math.round(opts.w)}`;
  if (opts.q) out += `&q=${Math.round(opts.q)}`;
  if (opts.f) out += `&f=${opts.f}`;
  return apiUrl(out);
}

function rawImageUrl(image: ImageLike, variant: 'thumb' | 'full'): string {
  return variant === 'full'
    ? image.fullUrl || image.thumbUrl || ''
    : image.thumbUrl || image.fullUrl || '';
}

/** Default proxy widths: grid thumbnails stay small and fast, lightbox gets room to shine. */
export const THUMB_PROXY_WIDTH = 480;
export const FULL_PROXY_WIDTH = 1600;

/** Resolve a displayable src for any image (remote → same-origin proxy, upload → data URL). */
export function imageSrc(image: ImageLike | undefined, variant: 'thumb' | 'full' = 'thumb'): string {
  if (!image) return '';
  if (image.uploaded) return getUpload(image.id) ?? '';
  const raw = rawImageUrl(image, variant);
  if (!raw) return '';
  if (raw.startsWith('data:') || raw.startsWith('blob:') || raw.startsWith('/')) return raw;
  return proxiedUrl(raw, {
    any: image.source === 'web',
    referer: image.referer,
    w: variant === 'full' ? FULL_PROXY_WIDTH : THUMB_PROXY_WIDTH,
  });
}

/**
 * Responsive srcset for masonry/grid images. The proxy resizes and encodes to
 * WebP per width, so a phone loads ~2x fewer bytes than a 4K desktop tile.
 */
export function imageSrcSet(
  image: ImageLike | undefined,
  variant: 'thumb' | 'full' = 'thumb',
): string | undefined {
  if (!image || image.uploaded) return undefined;
  const raw = rawImageUrl(image, variant);
  if (!raw || raw.startsWith('data:') || raw.startsWith('blob:') || raw.startsWith('/')) {
    return undefined;
  }
  const widths =
    variant === 'full' ? [480, 720, 960, 1280, 1600, 2048] : [240, 360, 480, 640, 800, 1080];
  return widths
    .map(
      (w) =>
        `${proxiedUrl(raw, { any: image.source === 'web', referer: image.referer, w })} ${w}w`,
    )
    .join(', ');
}

export function hasImageSource(image: ImageLike | undefined): boolean {
  if (!image) return false;
  if (image.uploaded) return !!getUpload(image.id);
  return !!(image.thumbUrl || image.fullUrl);
}

/** Pixel area of an image when its dimensions are known, otherwise 0. */
export function imagePixels(image: { width?: number; height?: number }): number {
  const w = Number(image.width) || 0;
  const h = Number(image.height) || 0;
  return w > 0 && h > 0 ? w * h : 0;
}

/** Long edge (px) when dimensions are known, otherwise 0. */
export function longEdgeOf(image: { width?: number; height?: number }): number {
  const w = Number(image.width) || 0;
  const h = Number(image.height) || 0;
  return Math.max(w, h);
}

export interface QualityInfo {
  /** Short label like “HD”, “Full HD”, “4K”. */
  label: string;
  /** Human resolution label, e.g. “2.1 MP”. */
  megapixels: string;
  tier: 'low' | 'web' | 'hd' | 'fhd' | 'qhd' | 'uhd';
  /** 0–100 rough quality score for sorting / display. */
  score: number;
}

/** Classify an image’s resolution for quality badges, filters and sorting. */
export function qualityFor(image: { width?: number; height?: number }): QualityInfo | null {
  const w = Number(image.width) || 0;
  const h = Number(image.height) || 0;
  if (w <= 0 || h <= 0) return null;
  const edge = Math.max(w, h);
  const mp = (w * h) / 1_000_000;
  const megapixels = mp >= 10 ? `${Math.round(mp)} MP` : `${mp.toFixed(1)} MP`;
  let label = 'Low-res';
  let tier: QualityInfo['tier'] = 'low';
  if (edge >= 3840) {
    label = '4K';
    tier = 'uhd';
  } else if (edge >= 2560) {
    label = '2K+';
    tier = 'qhd';
  } else if (edge >= 1920) {
    label = 'Full HD';
    tier = 'fhd';
  } else if (edge >= 1280) {
    label = 'HD';
    tier = 'hd';
  } else if (edge >= 800) {
    label = 'Web';
    tier = 'web';
  }
  // Score blends long edge and megapixels, capped at 100.
  const score = Math.min(100, Math.round(Math.log2(Math.max(1, edge)) * 6 + Math.min(20, mp * 2)));
  return { label, megapixels, tier, score };
}

const MAX_UPLOAD_BYTES = 30 * 1024 * 1024;
const MAX_DIMENSION = 2600;

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Could not read file'));
    reader.readAsDataURL(file);
  });
}

function loadHtmlImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not decode image'));
    img.src = src;
  });
}

export interface ProcessedUpload {
  dataUrl: string;
  width: number;
  height: number;
}

/** Read, validate and (when huge) downscale an uploaded image. */
export async function processUploadFile(file: File): Promise<ProcessedUpload> {
  if (!file.type.startsWith('image/')) {
    throw new Error('Only image files can be uploaded');
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    throw new Error('Image is larger than 30 MB');
  }
  const original = await readFileAsDataUrl(file);
  if (file.type === 'image/gif' || file.type === 'image/svg+xml') {
    let width = 0;
    let height = 0;
    try {
      const img = await loadHtmlImage(original);
      width = img.naturalWidth || 600;
      height = img.naturalHeight || 600;
    } catch {
      width = 600;
      height = 600;
    }
    return { dataUrl: original, width, height };
  }
  let img: HTMLImageElement;
  try {
    img = await loadHtmlImage(original);
  } catch {
    throw new Error('Could not decode that image');
  }
  const w = img.naturalWidth || 1;
  const h = img.naturalHeight || 1;
  const tooBig = w > MAX_DIMENSION || h > MAX_DIMENSION || original.length > 3_200_000;
  if (!tooBig) {
    return { dataUrl: original, width: w, height: h };
  }
  const scale = Math.min(1, MAX_DIMENSION / Math.max(w, h));
  const cw = Math.max(1, Math.round(w * scale));
  const ch = Math.max(1, Math.round(h * scale));
  const canvas = document.createElement('canvas');
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext('2d');
  if (!ctx) return { dataUrl: original, width: w, height: h };
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, cw, ch);
  let out = canvas.toDataURL('image/webp', 0.9);
  if (!out.startsWith('data:image/webp')) out = canvas.toDataURL('image/jpeg', 0.9);
  return { dataUrl: out, width: cw, height: ch };
}

export function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Image failed to load'));
    img.src = src;
  });
}
