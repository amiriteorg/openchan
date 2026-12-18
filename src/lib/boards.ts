import type {
  AspectId,
  Board,
  BoardKind,
  CanvasItem,
  Connector,
  FrameItem,
  ImageItem,
  NoteItem,
  SavedImage,
  Shot,
  SwatchItem,
  TextItem,
} from '../types';
import { uid } from './utils';

export const BRAND = '#ff5a2c';
export const ACCENT = '#ff5a2c';

export interface BackgroundPreset {
  id: string;
  label: string;
  fill: string;
  pattern: 'dots' | 'grid' | 'none';
  patternColor: string;
  ink: string;
  mute: string;
}

export const BACKGROUNDS: BackgroundPreset[] = [
  {
    id: 'ink',
    label: 'Ink',
    fill: '#0e0e11',
    pattern: 'dots',
    patternColor: 'rgba(255,255,255,0.13)',
    ink: '#f3f0e8',
    mute: '#98958d',
  },
  {
    id: 'slate',
    label: 'Slate',
    fill: '#171b22',
    pattern: 'grid',
    patternColor: 'rgba(255,255,255,0.07)',
    ink: '#eef1f6',
    mute: '#93a0b4',
  },
  {
    id: 'blueprint',
    label: 'Blueprint',
    fill: '#0f2a44',
    pattern: 'grid',
    patternColor: 'rgba(160,210,255,0.17)',
    ink: '#eaf4ff',
    mute: '#9bb8d6',
  },
  {
    id: 'paper',
    label: 'Paper',
    fill: '#f3eee3',
    pattern: 'none',
    patternColor: 'rgba(0,0,0,0.06)',
    ink: '#1b1915',
    mute: '#746e63',
  },
  {
    id: 'graph',
    label: 'Graph',
    fill: '#f6f3ec',
    pattern: 'grid',
    patternColor: 'rgba(25,22,18,0.09)',
    ink: '#1b1915',
    mute: '#716b61',
  },
  {
    id: 'sand',
    label: 'Sand',
    fill: '#e9dfcd',
    pattern: 'dots',
    patternColor: 'rgba(72,48,22,0.16)',
    ink: '#241c12',
    mute: '#7b6a54',
  },
];

export function backgroundOf(id: string): BackgroundPreset {
  return BACKGROUNDS.find((b) => b.id === id) ?? BACKGROUNDS[0];
}

export const NOTE_COLORS: { id: string; value: string; ink: string; label: string }[] = [
  { id: 'butter', value: '#f4e07c', ink: '#2b2306', label: 'Butter' },
  { id: 'rose', value: '#f2b6c1', ink: '#3a121c', label: 'Rose' },
  { id: 'mint', value: '#b6e3c6', ink: '#0e2a1a', label: 'Mint' },
  { id: 'sky', value: '#a6d2f2', ink: '#0d2235', label: 'Sky' },
  { id: 'lilac', value: '#cbbcf0', ink: '#1e1238', label: 'Lilac' },
  { id: 'coral', value: '#ff9169', ink: '#37130a', label: 'Coral' },
  { id: 'cream', value: '#f3ecdc', ink: '#26221a', label: 'Cream' },
  { id: 'ink', value: '#1c1c22', ink: '#f3f0e8', label: 'Ink' },
];

export function noteInk(hex: string): string {
  return NOTE_COLORS.find((c) => c.value.toLowerCase() === hex.toLowerCase())?.ink ?? '#1b1915';
}

export const TEXT_COLORS = [
  '#f3f0e8',
  '#16161a',
  BRAND,
  '#f2cf4a',
  '#7fb0ff',
  '#8fd8a9',
  '#f39ac0',
  '#9c988f',
];

export const CONNECTOR_COLORS = [BRAND, '#f3f0e8', '#16161a', '#6aa8ff', '#7ed6a6', '#f2cf4a'];

export const ASPECTS: { id: AspectId; label: string; ratio: number }[] = [
  { id: '16:9', label: '16:9 — Widescreen', ratio: 16 / 9 },
  { id: '2.39:1', label: '2.39:1 — Scope', ratio: 2.39 },
  { id: '3:2', label: '3:2 — Photo', ratio: 3 / 2 },
  { id: '4:3', label: '4:3 — Classic', ratio: 4 / 3 },
  { id: '1:1', label: '1:1 — Square', ratio: 1 },
  { id: '9:16', label: '9:16 — Vertical', ratio: 9 / 16 },
];

export function aspectRatio(id: AspectId): number {
  return ASPECTS.find((a) => a.id === id)?.ratio ?? 16 / 9;
}

export const FONT_STACKS = {
  serif: '"Instrument Serif", Georgia, "Times New Roman", serif',
  sans: '"Inter Variable", "Inter", system-ui, -apple-system, sans-serif',
  mono: '"JetBrains Mono Variable", "JetBrains Mono", ui-monospace, monospace',
  hand: '"Caveat Variable", "Caveat", "Comic Sans MS", cursive',
  sansName: 'sans',
} as const;

export const BOARD_KIND_META: Record<
  BoardKind,
  { label: string; plural: string; blurb: string; icon: 'canvas' | 'film' | 'grid' }
> = {
  moodboard: {
    label: 'Moodboard',
    plural: 'Moodboards',
    blurb: 'A freeform canvas for images, notes, swatches and arrows.',
    icon: 'canvas',
  },
  storyboard: {
    label: 'Storyboard',
    plural: 'Storyboards',
    blurb: 'Numbered frames in sequence with camera notes and a present mode.',
    icon: 'film',
  },
  imageboard: {
    label: 'Imageboard',
    plural: 'Imageboards',
    blurb: 'A tagged, sortable grid — your reference wall.',
    icon: 'grid',
  },
};

/* ------------------------------------------------------------------ */
/* Factories                                                           */
/* ------------------------------------------------------------------ */

export function newShot(imageId?: string): Shot {
  return {
    id: uid('s'),
    imageId,
    title: '',
    action: '',
    camera: '',
    duration: 3,
  };
}

export function defaultBoard(kind: BoardKind, name?: string): Board {
  const t = Date.now();
  const defaultNames: Record<BoardKind, string> = {
    moodboard: 'Untitled moodboard',
    storyboard: 'Untitled storyboard',
    imageboard: 'Untitled imageboard',
  };
  const board: Board = {
    id: uid('b'),
    kind,
    name: name?.trim() || defaultNames[kind],
    description: '',
    createdAt: t,
    updatedAt: t,
    imageIds: [],
    items: [],
    connectors: [],
    bg: 'ink',
    shots: [],
    aspect: '16:9',
    columns: 4,
  };
  if (kind === 'storyboard') board.shots = [newShot()];
  return board;
}

export function newImageItem(
  imageId: string,
  x: number,
  y: number,
  w: number,
  h: number,
  z: number,
): ImageItem {
  return {
    id: uid('it'),
    kind: 'image',
    imageId,
    x,
    y,
    w,
    h,
    rotation: 0,
    z,
    fit: 'cover',
    radius: 12,
  };
}

export function newNoteItem(x: number, y: number, z: number, bgInk: string, text = ''): NoteItem {
  const w = 220;
  const h = 180;
  return {
    id: uid('it'),
    kind: 'note',
    x: x - w / 2,
    y: y - h / 2,
    w,
    h,
    rotation: (Math.random() * 5 - 2.5) * 1,
    z,
    text,
    color: bgInk === '#1b1915' || bgInk === '#241c12' ? '#f3ecdc' : '#f4e07c',
  };
}

export function newTextItem(x: number, y: number, z: number, ink: string, text = 'Big idea'): TextItem {
  return {
    id: uid('it'),
    kind: 'text',
    x: x - 180,
    y: y - 30,
    w: 360,
    h: 76,
    rotation: 0,
    z,
    text,
    size: 44,
    color: ink,
    font: 'serif',
    weight: 400,
    align: 'left',
  };
}

export function newSwatchItem(
  x: number,
  y: number,
  z: number,
  colors: string[],
  showHex = true,
): SwatchItem {
  const n = Math.max(1, Math.min(colors.length, 6));
  return {
    id: uid('it'),
    kind: 'swatch',
    x: x - (n * 92) / 2,
    y: y - 66,
    w: n * 92,
    h: 132,
    rotation: 0,
    z,
    colors: colors.length ? colors.slice(0, 6) : ['#ff5a2c', '#f3ecdc', '#16161a'],
    showHex,
    layout: 'row',
  };
}

export function newFrameItem(x: number, y: number, z: number, color = BRAND): FrameItem {
  return {
    id: uid('it'),
    kind: 'frame',
    x,
    y,
    w: 520,
    h: 420,
    rotation: 0,
    z,
    title: 'SECTION',
    color,
  };
}

export function newConnector(from: string, to: string, color = BRAND, style: Connector['style'] = 'arrow'): Connector {
  return { id: uid('cn'), from, to, style, color };
}

/* ------------------------------------------------------------------ */
/* Board content helpers                                               */
/* ------------------------------------------------------------------ */

export function boardImageIds(board: Board): string[] {
  if (board.kind === 'imageboard') return [...board.imageIds];
  if (board.kind === 'storyboard') {
    return board.shots.map((s) => s.imageId).filter((x): x is string => !!x);
  }
  return board.items
    .filter((i): i is ImageItem => i.kind === 'image')
    .sort((a, b) => a.z - b.z)
    .map((i) => i.imageId);
}

export function boardImageCount(board: Board): number {
  if (board.kind === 'imageboard') return board.imageIds.length;
  if (board.kind === 'storyboard') return board.shots.filter((s) => !!s.imageId).length;
  return board.items.filter((i) => i.kind === 'image').length;
}

export function boardSummary(board: Board): string {
  if (board.kind === 'storyboard') {
    const shots = board.shots.length;
    const filled = board.shots.filter((s) => !!s.imageId).length;
    return `${shots} ${shots === 1 ? 'frame' : 'frames'} · ${filled} filled`;
  }
  if (board.kind === 'imageboard') {
    return `${board.imageIds.length} ${board.imageIds.length === 1 ? 'image' : 'images'}`;
  }
  const imgs = boardImageCount(board);
  const others = board.items.length - imgs;
  const parts = [`${imgs} ${imgs === 1 ? 'image' : 'images'}`];
  if (others > 0) parts.push(`${others} ${others === 1 ? 'element' : 'elements'}`);
  return parts.join(' · ');
}

/** Images inside a board for previews, in visual order. */
export function boardPreviewImages(board: Board, limit: number, images: Record<string, SavedImage>): SavedImage[] {
  const ids = boardImageIds(board);
  const out: SavedImage[] = [];
  const seen = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    const img = images[id];
    if (img) out.push(img);
    if (out.length >= limit) break;
  }
  return out;
}

/** Next top z among canvas items. */
export function nextZ(items: CanvasItem[]): number {
  return items.reduce((m, i) => Math.max(m, i.z), 0) + 1;
}

/** Size a new image item so its long side is ~320 world px, respecting aspect. */
export function imageItemSize(aspect: number): { w: number; h: number } {
  const a = Math.min(Math.max(aspect || 4 / 3, 0.35), 2.8);
  if (a >= 1) {
    return { w: Math.round(330), h: Math.round(Math.min(460, Math.max(150, 330 / a))) };
  }
  return { w: Math.round(Math.min(420, Math.max(140, 330 * a))), h: 330 };
}

export function findDefaultImagePosition(items: CanvasItem[]): { x: number; y: number } {
  const n = items.filter((i) => i.kind === 'image').length;
  return { x: 140 + ((n * 52) % 520), y: 120 + ((n * 38) % 380) };
}

/* ------------------------------------------------------------------ */
/* Geometry                                                            */
/* ------------------------------------------------------------------ */

export interface RectBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface ConnectorGeometry {
  x1: number;
  y1: number;
  c1x: number;
  c1y: number;
  c2x: number;
  c2y: number;
  x2: number;
  y2: number;
  midX: number;
  midY: number;
  endAngle: number;
  path: string;
}

export function connectorGeometry(a: RectBox, b: RectBox): ConnectorGeometry {
  const acx = a.x + a.w / 2;
  const acy = a.y + a.h / 2;
  const bcx = b.x + b.w / 2;
  const bcy = b.y + b.h / 2;
  const dx = bcx - acx;
  const dy = bcy - acy;
  const gap = 6;
  let x1: number;
  let y1: number;
  let x2: number;
  let y2: number;
  let c1x: number;
  let c1y: number;
  let c2x: number;
  let c2y: number;

  if (Math.abs(dx) >= Math.abs(dy)) {
    const dir = dx >= 0 ? 1 : -1;
    // Prefer side anchors; if boxes overlap a lot, anchor at centers' shared edge.
    x1 = dir > 0 ? a.x + a.w + gap : a.x - gap;
    y1 = acy;
    x2 = dir > 0 ? b.x - gap : b.x + b.w + gap;
    y2 = bcy;
    if ((dir > 0 && x2 < x1) || (dir < 0 && x2 > x1)) {
      // Overlapping: start from centers instead.
      x1 = acx;
      x2 = bcx;
    }
    const k = Math.max(36, Math.abs(x2 - x1) * 0.45) * dir;
    c1x = x1 + k;
    c1y = y1;
    c2x = x2 - k;
    c2y = y2;
  } else {
    const dir = dy >= 0 ? 1 : -1;
    x1 = acx;
    y1 = dir > 0 ? a.y + a.h + gap : a.y - gap;
    x2 = bcx;
    y2 = dir > 0 ? b.y - gap : b.y + b.h + gap;
    if ((dir > 0 && y2 < y1) || (dir < 0 && y2 > y1)) {
      y1 = acy;
      y2 = bcy;
    }
    const k = Math.max(36, Math.abs(y2 - y1) * 0.45) * dir;
    c1x = x1;
    c1y = y1 + k;
    c2x = x2;
    c2y = y2 - k;
  }
  const midX = (x1 + 3 * c1x + 3 * c2x + x2) / 8;
  const midY = (y1 + 3 * c1y + 3 * c2y + y2) / 8;
  const endAngle = Math.atan2(y2 - c2y, x2 - c2x);
  const path = `M ${x1} ${y1} C ${c1x} ${c1y}, ${c2x} ${c2y}, ${x2} ${y2}`;
  return { x1, y1, c1x, c1y, c2x, c2y, x2, y2, midX, midY, endAngle, path };
}

export function pointInRect(px: number, py: number, r: RectBox, pad = 0): boolean {
  return px >= r.x - pad && px <= r.x + r.w + pad && py >= r.y - pad && py <= r.y + r.h + pad;
}

export function rectsIntersect(a: RectBox, b: RectBox): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

export function boundingBox(items: { x: number; y: number; w: number; h: number }[]): RectBox | null {
  if (!items.length) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const it of items) {
    minX = Math.min(minX, it.x);
    minY = Math.min(minY, it.y);
    maxX = Math.max(maxX, it.x + it.w);
    maxY = Math.max(maxY, it.y + it.h);
  }
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}
