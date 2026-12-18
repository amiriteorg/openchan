import { useSyncExternalStore } from 'react';
import type { Analysis, ColorFamily, SavedImage, WebImage } from '../types';

/* ------------------------------------------------------------------ */
/* Color math                                                          */
/* ------------------------------------------------------------------ */

export function hexToRgb(hex: string): [number, number, number] {
  let h = hex.replace('#', '').trim();
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  const n = parseInt(h.slice(0, 6), 16);
  if (!Number.isFinite(n)) return [128, 128, 128];
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function rgbToHex(r: number, g: number, b: number): string {
  const to = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return `#${to(r)}${to(g)}${to(b)}`;
}

export function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h: number;
  if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) * 60;
  else if (max === gn) h = ((bn - rn) / d + 2) * 60;
  else h = ((rn - gn) / d + 4) * 60;
  return [h, s, l];
}

function luminance(r: number, g: number, b: number): number {
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

export function readableInk(hex: string): string {
  const [r, g, b] = hexToRgb(hex);
  return luminance(r, g, b) > 0.58 ? '#16161a' : '#f5f2ea';
}

export const FAMILIES: { id: ColorFamily; label: string; color: string }[] = [
  { id: 'red', label: 'Red', color: '#e5484d' },
  { id: 'orange', label: 'Orange', color: '#f76b15' },
  { id: 'yellow', label: 'Yellow', color: '#e8b420' },
  { id: 'green', label: 'Green', color: '#3fa45b' },
  { id: 'teal', label: 'Teal', color: '#12a594' },
  { id: 'blue', label: 'Blue', color: '#3b82f6' },
  { id: 'purple', label: 'Purple', color: '#8e5bd8' },
  { id: 'pink', label: 'Pink', color: '#e35a9b' },
  { id: 'neutral', label: 'Neutral', color: '#a8a29e' },
];

const FAMILY_ORDER: ColorFamily[] = [
  'red',
  'orange',
  'yellow',
  'green',
  'teal',
  'blue',
  'purple',
  'pink',
  'neutral',
];

export function familyOfHue(h: number): ColorFamily {
  if (h < 0) return 'neutral';
  if (h < 16 || h >= 344) return 'red';
  if (h < 42) return 'orange';
  if (h < 66) return 'yellow';
  if (h < 162) return 'green';
  if (h < 192) return 'teal';
  if (h < 252) return 'blue';
  if (h < 292) return 'purple';
  return 'pink';
}

export function familyLabel(f: ColorFamily): string {
  return FAMILIES.find((x) => x.id === f)?.label ?? 'Neutral';
}

export function colorOrder(f: ColorFamily): number {
  return FAMILY_ORDER.indexOf(f);
}

/* ------------------------------------------------------------------ */
/* Pixel analysis (client-side, no model needed)                       */
/* ------------------------------------------------------------------ */

type Cluster = { r: number; g: number; b: number; n: number };

function kmeans(pixels: [number, number, number][], k: number): Cluster[] {
  if (!pixels.length) return [];
  // Deterministic seeding: most colourful pixel first, then farthest-point.
  const seedIdx: number[] = [];
  let bestSat = -1;
  let bestIdx = 0;
  for (let i = 0; i < pixels.length; i++) {
    const [r, g, b] = pixels[i];
    const [, s, l] = rgbToHsl(r, g, b);
    const score = s * (1 - Math.abs(l - 0.5) * 0.6);
    if (score > bestSat) {
      bestSat = score;
      bestIdx = i;
    }
  }
  seedIdx.push(bestIdx);
  while (seedIdx.length < Math.min(k, pixels.length)) {
    let far = -1;
    let farIdx = 0;
    for (let i = 0; i < pixels.length; i++) {
      const p = pixels[i];
      let minD = Infinity;
      for (const si of seedIdx) {
        const c = pixels[si];
        const d = (p[0] - c[0]) ** 2 + (p[1] - c[1]) ** 2 + (p[2] - c[2]) ** 2;
        if (d < minD) minD = d;
      }
      if (minD > far) {
        far = minD;
        farIdx = i;
      }
    }
    seedIdx.push(farIdx);
  }
  let centers = seedIdx.map((i) => [...pixels[i]] as [number, number, number]);
  const assign = new Int32Array(pixels.length);
  for (let iter = 0; iter < 9; iter++) {
    let moved = false;
    for (let i = 0; i < pixels.length; i++) {
      const p = pixels[i];
      let best = 0;
      let bestD = Infinity;
      for (let c = 0; c < centers.length; c++) {
        const q = centers[c];
        const d = (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2 + (p[2] - q[2]) ** 2;
        if (d < bestD) {
          bestD = d;
          best = c;
        }
      }
      if (assign[i] !== best) {
        assign[i] = best;
        moved = true;
      }
    }
    if (!moved && iter > 0) break;
    const sums = centers.map(() => [0, 0, 0, 0]);
    for (let i = 0; i < pixels.length; i++) {
      const c = assign[i];
      const p = pixels[i];
      sums[c][0] += p[0];
      sums[c][1] += p[1];
      sums[c][2] += p[2];
      sums[c][3]++;
    }
    centers = centers.map((old, c) => {
      const s = sums[c];
      if (!s[3]) return old;
      return [s[0] / s[3], s[1] / s[3], s[2] / s[3]];
    });
  }
  const clusters: Cluster[] = centers.map((c, idx) => {
    let n = 0;
    for (let i = 0; i < pixels.length; i++) if (assign[i] === idx) n++;
    return { r: c[0], g: c[1], b: c[2], n };
  });
  return clusters.filter((c) => c.n > 0).sort((a, b) => b.n - a.n);
}

export function analyzePixels(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  aspect?: number,
): Analysis {
  const pixels: [number, number, number][] = [];
  let sumL = 0;
  let sumS = 0;
  let count = 0;
  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3];
    if (a < 100) continue;
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    pixels.push([r, g, b]);
    sumL += luminance(r, g, b);
    sumS += rgbToHsl(r, g, b)[1];
    count++;
  }
  const fallbackPalette = ['#1b1b21', '#3d3d46', '#6f6f7a', '#a9a7a1', '#e9e4d8'];
  if (!count) {
    return {
      palette: fallbackPalette,
      dominant: fallbackPalette[0],
      family: 'neutral',
      hue: -1,
      lightness: 0.5,
      saturation: 0,
      contrast: 0,
      tags: ['muted'],
      aspect: aspect ?? width / Math.max(1, height),
    };
  }
  // Subsample for speed if a large canvas was passed in.
  let sample = pixels;
  if (pixels.length > 2200) {
    const step = Math.ceil(pixels.length / 1600);
    sample = pixels.filter((_, idx) => idx % step === 0);
  }
  const clusters = kmeans(sample, 5);
  const total = sample.length;
  const kept = clusters.filter((c) => c.n / total >= 0.025);
  const picked = (kept.length >= 2 ? kept : clusters).slice(0, 5);
  const palette = picked.map((c) => rgbToHex(c.r, c.g, c.b));

  const avgL = sumL / count;
  const avgS = sumS / count;
  let varL = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 100) continue;
    const l = luminance(data[i], data[i + 1], data[i + 2]);
    varL += (l - avgL) ** 2;
  }
  const contrast = Math.min(1, Math.sqrt(varL / count) * 2.6);

  // Salient hue: the most colourful significant cluster.
  let best: { hue: number; sat: number; score: number } | null = null;
  for (const c of picked) {
    const share = c.n / total;
    const [h, s, l] = rgbToHsl(c.r, c.g, c.b);
    // Very light or very dark pixels carry little hue information.
    const lWeight = l > 0.86 || l < 0.1 ? 0.45 : 1;
    if (share < 0.055) continue;
    const score = s * lWeight * Math.sqrt(share);
    if (!best || score > best.score) best = { hue: h, sat: s, score };
  }
  const colorful = best && best.sat >= 0.2 && avgS >= 0.1;
  const family: ColorFamily = colorful ? familyOfHue(best!.hue) : 'neutral';
  const hue = colorful ? best!.hue : -1;

  const tags: string[] = [];
  if (avgS < 0.13) tags.push('monochrome');
  if (avgL < 0.26 && avgS < 0.24) tags.push('noir');
  if (avgL > 0.72 && avgS > 0.16 && avgS < 0.62) tags.push('pastel');
  if (avgS > 0.7 && avgL > 0.32) tags.push('electric');
  else if (avgS > 0.52) tags.push('vibrant');
  if (avgL < 0.34) tags.push('moody');
  else if (avgL > 0.7) tags.push('airy');
  if (avgS < 0.25) tags.push('muted');
  if (contrast > 0.42) tags.push('high contrast');
  if (family !== 'neutral') {
    if (['red', 'orange', 'yellow', 'pink'].includes(family)) tags.push('warm');
    else if (['teal', 'blue', 'purple'].includes(family)) tags.push('cool');
  }
  if (['orange', 'yellow'].includes(family) && avgS < 0.55 && avgL < 0.62) tags.push('earthy');

  return {
    palette,
    dominant: palette[0] ?? fallbackPalette[0],
    family,
    hue,
    lightness: avgL,
    saturation: avgS,
    contrast,
    tags: [...new Set(tags)].slice(0, 5),
    aspect: aspect ?? width / Math.max(1, height),
  };
}

/* ------------------------------------------------------------------ */
/* Tiny external store so cards can analyze independently              */
/* ------------------------------------------------------------------ */

interface AnalysisState {
  byId: Record<string, Analysis>;
  version: number;
}

let state: AnalysisState = { byId: {}, version: 0 };
const listeners = new Set<() => void>();

function emit() {
  listeners.forEach((fn) => fn());
}

export function subscribeAnalysis(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function getAnalysis(id: string | undefined): Analysis | undefined {
  return id ? state.byId[id] : undefined;
}

export function putAnalysis(id: string, analysis: Analysis) {
  state = { byId: { ...state.byId, [id]: analysis }, version: state.version + 1 };
  emit();
}

export function useAnalysis(id: string | undefined): Analysis | undefined {
  return useSyncExternalStore(
    subscribeAnalysis,
    () => (id ? state.byId[id] : undefined),
    () => undefined,
  );
}

export function useAnalysisVersion(): number {
  return useSyncExternalStore(
    subscribeAnalysis,
    () => state.version,
    () => 0,
  );
}

const ANALYSIS_SIZE = 40;

export function analyzeElement(id: string, img: HTMLImageElement): Analysis | null {
  try {
    const nw = img.naturalWidth;
    const nh = img.naturalHeight;
    if (!nw || !nh) return null;
    const aspect = nw / nh;
    const existing = state.byId[id];
    if (existing && existing.aspect === aspect) return existing;
    const canvas = document.createElement('canvas');
    canvas.width = ANALYSIS_SIZE;
    canvas.height = ANALYSIS_SIZE;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, ANALYSIS_SIZE, ANALYSIS_SIZE);
    const { data } = ctx.getImageData(0, 0, ANALYSIS_SIZE, ANALYSIS_SIZE);
    const analysis = analyzePixels(data, ANALYSIS_SIZE, ANALYSIS_SIZE, aspect);
    putAnalysis(id, analysis);
    return analysis;
  } catch {
    return null;
  }
}

export async function analyzeSrc(id: string, src: string): Promise<Analysis | null> {
  if (!src) return null;
  const existing = state.byId[id];
  if (existing) return existing;
  return new Promise((resolve) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      resolve(analyzeElement(id, img));
    };
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

/* ------------------------------------------------------------------ */
/* Insight fallback for feed filtering / sorting                       */
/* ------------------------------------------------------------------ */

export interface Insight {
  family: ColorFamily;
  hue: number;
  aspect: number;
  lightness: number;
  analyzed: boolean;
  tags: string[];
  palette: string[];
}

export function insightFor(
  image: Pick<WebImage, 'id' | 'width' | 'height' | 'palette'>,
  analysisBy?: Record<string, Analysis>,
): Insight {
  const a = analysisBy?.[image.id] ?? state.byId[image.id];
  if (a) {
    return {
      family: a.family,
      hue: a.hue,
      aspect: a.aspect ?? (image.width && image.height ? image.width / image.height : 1),
      lightness: a.lightness,
      analyzed: true,
      tags: a.tags,
      palette: a.palette,
    };
  }
  let aspect = 4 / 3;
  if (image.width && image.height) aspect = image.width / image.height;
  let family: ColorFamily = 'neutral';
  let hue = -1;
  let lightness = 0.5;
  if (image.palette && image.palette.length) {
    let bestScore = 0;
    for (const hex of image.palette) {
      const [r, g, b] = hexToRgb(hex);
      const [h, s, l] = rgbToHsl(r, g, b);
      const score = s * (l > 0.1 && l < 0.9 ? 1 : 0.4);
      if (score > bestScore && s >= 0.22) {
        bestScore = score;
        hue = h;
        family = familyOfHue(h);
      }
      if (hex === image.palette[0]) lightness = l;
    }
  }
  return {
    family,
    hue,
    aspect,
    lightness,
    analyzed: false,
    tags: [],
    palette: image.palette ?? [],
  };
}

/**
 * Combine visual analysis tags with structural / quality tags so saved images
 * are searchable by orientation, dominant colour family and resolution.
 */
export function autoTagsFor(
  image: { width?: number; height?: number },
  analysis?: Analysis | null,
): string[] {
  const out = [...(analysis?.tags ?? [])];
  const add = (t: string) => {
    if (!t || out.includes(t)) return;
    out.push(t);
  };
  const w = Number(image.width) || 0;
  const h = Number(image.height) || 0;
  const aspect = analysis?.aspect ?? (w > 0 && h > 0 ? w / h : 0);
  if (aspect > 0) {
    if (aspect <= 0.72) add('tall');
    else if (aspect >= 1.6) add('wide');
    else if (aspect >= 0.94 && aspect <= 1.06) add('square');
  }
  if (analysis && analysis.family !== 'neutral' && analysis.hue >= 0) add(analysis.family);
  const edge = Math.max(w, h);
  if (edge > 0) {
    if (edge >= 1920) add('high-res');
    else if (edge < 700) add('low-res');
  }
  return out.slice(0, 9);
}

export function tagsForSaved(image: SavedImage): { custom: string[]; auto: string[]; source: string[] } {
  const custom = image.customTags ?? [];
  const auto = image.autoTags ?? [];
  const customLower = new Set(custom.map((t) => t.toLowerCase()));
  const autoLower = new Set(auto.map((t) => t.toLowerCase()));
  const source = (image.tags ?? []).filter(
    (t) => !customLower.has(t.toLowerCase()) && !autoLower.has(t.toLowerCase()),
  );
  return { custom, auto, source };
}

export function allTagsOf(image: SavedImage): string[] {
  const { custom, auto, source } = tagsForSaved(image);
  return [...custom, ...auto, ...source];
}
