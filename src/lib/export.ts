import type {
  Board,
  CanvasItem,
  Connector,
  FrameItem,
  ImageItem,
  NoteItem,
  SavedImage,
  SwatchItem,
  TextItem,
} from '../types';
import {
  FONT_STACKS,
  aspectRatio,
  backgroundOf,
  boundingBox,
  connectorGeometry,
  noteInk,
} from './boards';
import { allTagsOf, readableInk } from './colors';
import { imageSrc, loadImageElement } from './image';
import { downloadBlob, slugify, truncateText } from './utils';

/* ------------------------------------------------------------------ */
/* Canvas helpers                                                      */
/* ------------------------------------------------------------------ */

function rgba(hex: string, alpha: number): string {
  const h = hex.replace('#', '');
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
  const n = parseInt(full.slice(0, 6), 16);
  if (!Number.isFinite(n)) return `rgba(0,0,0,${alpha})`;
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function wrapLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
): string[] {
  const out: string[] = [];
  const paragraphs = text.split('\n');
  for (const para of paragraphs) {
    if (!para.trim()) {
      out.push('');
      continue;
    }
    const words = para.split(/\s+/);
    let line = '';
    for (const word of words) {
      const test = line ? `${line} ${word}` : word;
      if (ctx.measureText(test).width <= maxWidth || !line) {
        line = test;
      } else {
        out.push(line);
        line = word;
      }
    }
    if (line) out.push(line);
  }
  return out;
}

async function ensureFonts() {
  try {
    await Promise.all([
      document.fonts.load('400 40px "Instrument Serif"'),
      document.fonts.load('italic 400 40px "Instrument Serif"'),
      document.fonts.load('400 16px "Inter Variable"'),
      document.fonts.load('600 16px "Inter Variable"'),
      document.fonts.load('500 16px "JetBrains Mono Variable"'),
      document.fonts.load('600 26px "Caveat Variable"'),
    ]);
    await document.fonts.ready;
  } catch {
    // fonts are best-effort
  }
}

const imageCache = new Map<string, HTMLImageElement | null>();

async function loadExportImage(image: SavedImage | undefined): Promise<HTMLImageElement | null> {
  if (!image) return null;
  if (imageCache.has(image.id)) return imageCache.get(image.id) ?? null;
  const src = imageSrc(image, 'thumb');
  if (!src) {
    imageCache.set(image.id, null);
    return null;
  }
  try {
    const el = await loadImageElement(src);
    imageCache.set(image.id, el);
    return el;
  } catch {
    // one retry with full variant
    try {
      const el = await loadImageElement(imageSrc(image, 'full'));
      imageCache.set(image.id, el);
      return el;
    } catch {
      imageCache.set(image.id, null);
      return null;
    }
  }
}

function drawImageFitted(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  x: number,
  y: number,
  w: number,
  h: number,
  fit: 'cover' | 'contain',
  radius: number,
) {
  ctx.save();
  roundRect(ctx, x, y, w, h, radius);
  ctx.clip();
  const iw = img.naturalWidth || img.width || 1;
  const ih = img.naturalHeight || img.height || 1;
  if (fit === 'cover') {
    const s = Math.max(w / iw, h / ih);
    const sw = w / s;
    const sh = h / s;
    const sx = (iw - sw) / 2;
    const sy = (ih - sh) / 2;
    ctx.drawImage(img, sx, sy, sw, sh, x, y, w, h);
  } else {
    ctx.fillStyle = '#141417';
    ctx.fillRect(x, y, w, h);
    const s = Math.min(w / iw, h / ih);
    const dw = iw * s;
    const dh = ih * s;
    ctx.drawImage(img, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
  }
  ctx.restore();
}

function drawPlaceholder(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
  label = 'Image unavailable',
) {
  ctx.save();
  roundRect(ctx, x, y, w, h, radius);
  ctx.fillStyle = '#1b1b20';
  ctx.fill();
  ctx.fillStyle = 'rgba(255,255,255,0.3)';
  ctx.font = '500 13px "JetBrains Mono Variable", monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  if (w > 80) ctx.fillText(label, x + w / 2, y + h / 2);
  ctx.restore();
}

function drawConnectors(
  ctx: CanvasRenderingContext2D,
  connectors: Connector[],
  items: CanvasItem[],
  bgFill: string,
) {
  const byId = new Map(items.map((i) => [i.id, i]));
  for (const c of connectors) {
    const a = byId.get(c.from);
    const b = byId.get(c.to);
    if (!a || !b) continue;
    const g = connectorGeometry(a, b);
    ctx.save();
    ctx.strokeStyle = c.color;
    ctx.lineWidth = 2.6;
    ctx.lineCap = 'round';
    if (c.style === 'dashed') ctx.setLineDash([8, 7]);
    ctx.beginPath();
    ctx.moveTo(g.x1, g.y1);
    ctx.bezierCurveTo(g.c1x, g.c1y, g.c2x, g.c2y, g.x2, g.y2);
    ctx.stroke();
    ctx.setLineDash([]);
    if (c.style === 'arrow') {
      const size = 12;
      const ang = g.endAngle;
      const bx = g.x2 - Math.cos(ang) * size;
      const by = g.y2 - Math.sin(ang) * size;
      const px = Math.cos(ang + Math.PI / 2) * (size * 0.55);
      const py = Math.sin(ang + Math.PI / 2) * (size * 0.55);
      ctx.fillStyle = c.color;
      ctx.beginPath();
      ctx.moveTo(g.x2, g.y2);
      ctx.lineTo(bx + px, by + py);
      ctx.lineTo(bx - px, by - py);
      ctx.closePath();
      ctx.fill();
    }
    if (c.label) {
      ctx.font = '600 14px "Inter Variable", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineJoin = 'round';
      ctx.strokeStyle = bgFill;
      ctx.lineWidth = 6;
      ctx.strokeText(c.label, g.midX, g.midY);
      ctx.fillStyle = c.color;
      ctx.fillText(c.label, g.midX, g.midY);
    }
    ctx.restore();
  }
}

/* ------------------------------------------------------------------ */
/* Moodboard PNG                                                       */
/* ------------------------------------------------------------------ */

function drawItem(
  ctx: CanvasRenderingContext2D,
  item: CanvasItem,
  images: Record<string, SavedImage>,
  loaded: Map<string, HTMLImageElement | null>,
  bgFill: string,
) {
  ctx.save();
  ctx.translate(item.x + item.w / 2, item.y + item.h / 2);
  if (item.rotation) ctx.rotate((item.rotation * Math.PI) / 180);
  ctx.translate(-item.w / 2, -item.h / 2);
  const w = item.w;
  const h = item.h;

  if (item.kind === 'frame') {
    const f = item as FrameItem;
    roundRect(ctx, 0, 0, w, h, 18);
    ctx.fillStyle = rgba(f.color, 0.07);
    ctx.fill();
    ctx.strokeStyle = rgba(f.color, 0.65);
    ctx.lineWidth = 1.6;
    ctx.stroke();
    ctx.fillStyle = f.color;
    ctx.font = '600 12px "JetBrains Mono Variable", monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText((f.title || 'SECTION').toUpperCase(), 16, 14);
  } else if (item.kind === 'image') {
    const it = item as ImageItem;
    const img = loaded.get(it.imageId) ?? null;
    const radius = it.radius ?? 12;
    if (it.caption) {
      const capH = 36;
      roundRect(ctx, 0, 0, w, h, radius);
      ctx.fillStyle = '#f4f0e6';
      ctx.fill();
      ctx.save();
      roundRect(ctx, 0, 0, w, h, radius);
      ctx.clip();
      if (img) {
        roundRect(ctx, 0, 0, w, h - capH, radius);
        ctx.clip();
        drawImageFitted(ctx, img, 0, 0, w, h - capH, it.fit, 0);
      } else {
        drawPlaceholder(ctx, 0, 0, w, h - capH, 0);
      }
      ctx.restore();
      ctx.fillStyle = '#1c1a16';
      ctx.font = '500 19px "Caveat Variable", cursive';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const lines = wrapLines(ctx, it.caption, Math.max(20, w - 20));
      ctx.fillText(truncateText(lines[0] ?? '', 60), w / 2, h - capH / 2 + 1);
    } else if (img) {
      drawImageFitted(ctx, img, 0, 0, w, h, it.fit, radius);
    } else {
      drawPlaceholder(ctx, 0, 0, w, h, radius);
      void images;
    }
  } else if (item.kind === 'note') {
    const n = item as NoteItem;
    ctx.shadowColor = 'rgba(0,0,0,0.28)';
    ctx.shadowBlur = 22;
    ctx.shadowOffsetY = 9;
    roundRect(ctx, 0, 0, w, h, 6);
    ctx.fillStyle = n.color;
    ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;
    const ink = noteInk(n.color);
    ctx.fillStyle = ink;
    ctx.font = '500 27px "Caveat Variable", cursive';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const lines = wrapLines(ctx, n.text || '', Math.max(30, w - 32));
    const lh = 27;
    const total = lines.length * lh;
    const startY = h / 2 - total / 2 + lh / 2;
    lines.forEach((line, i) => {
      ctx.fillText(line, w / 2, startY + i * lh);
    });
  } else if (item.kind === 'text') {
    const t = item as TextItem;
    ctx.fillStyle = t.color;
    const font = t.font === 'serif' ? FONT_STACKS.serif : t.font === 'mono' ? FONT_STACKS.mono : FONT_STACKS.sans;
    ctx.font = `${t.weight} ${t.size}px ${font}`;
    ctx.textBaseline = 'top';
    ctx.textAlign = t.align === 'center' ? 'center' : t.align === 'right' ? 'right' : 'left';
    const x = t.align === 'center' ? w / 2 : t.align === 'right' ? w : 0;
    const lh = t.size * 1.04;
    const lines = wrapLines(ctx, t.text || '', Math.max(20, w));
    lines.forEach((line, i) => {
      ctx.fillText(line, x, i * lh);
    });
  } else if (item.kind === 'swatch') {
    const s = item as SwatchItem;
    const colors = s.colors.length ? s.colors : ['#ff5a2c'];
    ctx.save();
    roundRect(ctx, 0, 0, w, h, 12);
    ctx.clip();
    const drawBlock = (hex: string, x: number, y: number, bw: number, bh: number) => {
      ctx.fillStyle = hex;
      ctx.fillRect(x, y, bw, bh);
      if (s.showHex && bw >= 38 && bh >= 24) {
        ctx.fillStyle = readableInk(hex);
        ctx.font = '500 10px "JetBrains Mono Variable", monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(hex.replace('#', '').toUpperCase(), x + bw / 2, y + bh - 12);
      }
    };
    if (s.layout === 'stack') {
      const bh = h / colors.length;
      colors.forEach((c, i) => drawBlock(c, 0, i * bh, w, bh));
    } else if (s.layout === 'grid') {
      const cols = 2;
      const rows = Math.ceil(colors.length / cols);
      const bw = w / cols;
      const bh = h / rows;
      colors.forEach((c, i) => drawBlock(c, (i % cols) * bw, Math.floor(i / cols) * bh, bw, bh));
    } else {
      const bw = w / colors.length;
      colors.forEach((c, i) => drawBlock(c, i * bw, 0, bw, h));
    }
    ctx.restore();
  }
  ctx.restore();
}

export async function exportMoodboardPng(board: Board, images: Record<string, SavedImage>) {
  if (!board.items.length) throw new Error('Add something to the canvas first');
  await ensureFonts();
  const bg = backgroundOf(board.bg);
  const pad = 72;
  const box = boundingBox(board.items)!;
  const worldW = box.w + pad * 2;
  const worldH = box.h + pad * 2;
  const scale = Math.max(0.3, Math.min(2, 4096 / Math.max(worldW, worldH)));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(worldW * scale);
  canvas.height = Math.round(worldH * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Could not create export canvas');

  ctx.fillStyle = bg.fill;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.save();
  ctx.scale(scale, scale);
  ctx.translate(-box.x + pad, -box.y + pad);

  // Pattern
  if (bg.pattern === 'dots') {
    ctx.fillStyle = bg.patternColor;
    const step = 24;
    const startX = Math.floor((box.x - pad) / step) * step;
    const startY = Math.floor((box.y - pad) / step) * step;
    for (let x = startX; x < box.x + box.w + pad; x += step) {
      for (let y = startY; y < box.y + box.h + pad; y += step) {
        ctx.beginPath();
        ctx.arc(x, y, 1.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  } else if (bg.pattern === 'grid') {
    ctx.strokeStyle = bg.patternColor;
    ctx.lineWidth = 1.2;
    const step = 32;
    const startX = Math.floor((box.x - pad) / step) * step;
    const startY = Math.floor((box.y - pad) / step) * step;
    ctx.beginPath();
    for (let x = startX; x < box.x + box.w + pad; x += step) {
      ctx.moveTo(x, box.y - pad);
      ctx.lineTo(x, box.y + box.h + pad);
    }
    for (let y = startY; y < box.y + box.h + pad; y += step) {
      ctx.moveTo(box.x - pad, y);
      ctx.lineTo(box.x + box.w + pad, y);
    }
    ctx.stroke();
  }

  // Preload images used on canvas
  const needed = new Set<string>();
  for (const it of board.items) if (it.kind === 'image') needed.add(it.imageId);
  const loaded = new Map<string, HTMLImageElement | null>();
  await Promise.all(
    [...needed].map(async (id) => {
      loaded.set(id, await loadExportImage(images[id]));
    }),
  );

  const sorted = [...board.items].sort((a, b) => a.z - b.z);
  const frames = sorted.filter((i) => i.kind === 'frame');
  const rest = sorted.filter((i) => i.kind !== 'frame');
  for (const it of [...frames, ...rest]) drawItem(ctx, it, images, loaded, bg.fill);
  drawConnectors(ctx, board.connectors, board.items, bg.fill);
  ctx.restore();

  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('Export failed');
  downloadBlob(blob, `${slugify(board.name)}-moodboard.png`);
}

/* ------------------------------------------------------------------ */
/* Storyboard sheet PNG                                                */
/* ------------------------------------------------------------------ */

export async function exportStoryboardPng(board: Board, images: Record<string, SavedImage>) {
  if (!board.shots.some((s) => s.imageId)) throw new Error('Add at least one frame first');
  await ensureFonts();
  const W = 1600;
  const PAD = 72;
  const ratio = aspectRatio(board.aspect);
  const cols = 2;
  const gutter = 36;
  const cellW = (W - PAD * 2 - gutter) / cols;
  let frameW = cellW;
  let frameH = frameW / ratio;
  if (frameH > 560) {
    frameH = 560;
    frameW = frameH * ratio;
  }
  const loaded = new Map<string, HTMLImageElement | null>();
  await Promise.all(
    board.shots.map(async (s) => {
      if (s.imageId) loaded.set(s.imageId, await loadExportImage(images[s.imageId]));
    }),
  );

  // measure cells
  const measure = document.createElement('canvas').getContext('2d')!;
  const cells = board.shots.map((shot, idx) => {
    measure.font = '600 22px "Inter Variable", sans-serif';
    const titleLines = shot.title.trim()
      ? wrapLines(measure, shot.title.trim(), cellW - 4).slice(0, 2)
      : [`Frame ${String(idx + 1).padStart(2, '0')}`];
    measure.font = '400 15px "Inter Variable", sans-serif';
    const actionLines = shot.action.trim()
      ? wrapLines(measure, shot.action.trim(), cellW - 4).slice(0, 3)
      : [];
    const textH = titleLines.length * 28 + (actionLines.length ? 6 + actionLines.length * 21 : 0) + 30;
    return { shot, idx, titleLines, actionLines, frameH: frameH, textH };
  });

  const rows: (typeof cells)[] = [];
  for (let i = 0; i < cells.length; i += cols) rows.push(cells.slice(i, i + cols));
  const headerH = 250;
  const rowGap = 44;
  const rowHeights = rows.map(
    (row) => Math.max(...row.map((c) => frameH + 22 + c.textH + 10)),
  );
  const totalH = headerH + rowHeights.reduce((a, b) => a + b, 0) + rowGap * Math.max(0, rows.length - 1) + 96 + PAD;

  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = Math.min(9000, Math.round(totalH));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Could not create export canvas');

  // Paper
  ctx.fillStyle = '#f3eee3';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Header
  ctx.fillStyle = '#ff5a2c';
  ctx.font = '600 13px "JetBrains Mono Variable", monospace';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillText('MOSAIC  /  STORYBOARD', PAD, PAD);
  ctx.fillStyle = '#1b1915';
  ctx.font = '400 64px "Instrument Serif", Georgia, serif';
  const title = wrapLines(ctx, board.name || 'Untitled storyboard', W - PAD * 2 - 280).slice(0, 2);
  title.forEach((line, i) => ctx.fillText(line, PAD, PAD + 30 + i * 64));
  let headerY = PAD + 30 + title.length * 64 + 10;
  if (board.description.trim()) {
    ctx.fillStyle = '#615b50';
    ctx.font = '400 17px "Inter Variable", sans-serif';
    const desc = wrapLines(ctx, board.description.trim(), W - PAD * 2 - 300).slice(0, 2);
    desc.forEach((line, i) => ctx.fillText(line, PAD, headerY + i * 25));
    headerY += desc.length * 25;
  }
  const runtime = board.shots.reduce((sum, s) => sum + (s.duration || 0), 0);
  ctx.textAlign = 'right';
  ctx.fillStyle = '#1b1915';
  ctx.font = '400 34px "Instrument Serif", Georgia, serif';
  ctx.fillText(`${board.shots.length} ${board.shots.length === 1 ? 'frame' : 'frames'}`, W - PAD, PAD + 34);
  ctx.fillStyle = '#7d766a';
  ctx.font = '500 12px "JetBrains Mono Variable", monospace';
  ctx.fillText(`${runtime}s runtime  ·  ${board.aspect}`, W - PAD, PAD + 86);
  ctx.fillText(new Date().toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }), W - PAD, PAD + 108);

  ctx.strokeStyle = 'rgba(27,25,21,0.16)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(PAD, headerH - 18);
  ctx.lineTo(W - PAD, headerH - 18);
  ctx.stroke();

  // Cells
  let y = headerH;
  rows.forEach((row, ri) => {
    row.forEach((cell, ci) => {
      const cellX = PAD + ci * (cellW + gutter);
      const fx = cellX + (cellW - frameW) / 2;
      const fy = y;
      ctx.save();
      roundRect(ctx, fx, fy, frameW, frameH, 14);
      ctx.clip();
      ctx.fillStyle = '#141417';
      ctx.fillRect(fx, fy, frameW, frameH);
      const img = cell.shot.imageId ? loaded.get(cell.shot.imageId) : null;
      if (img) {
        const iw = img.naturalWidth || 1;
        const ih = img.naturalHeight || 1;
        const s = Math.max(frameW / iw, frameH / ih);
        const sw = frameW / s;
        const sh = frameH / s;
        ctx.drawImage(img, (iw - sw) / 2, (ih - sh) / 2, sw, sh, fx, fy, frameW, frameH);
      } else {
        ctx.strokeStyle = 'rgba(255,255,255,0.14)';
        ctx.setLineDash([8, 8]);
        ctx.lineWidth = 2;
        roundRect(ctx, fx + 14, fy + 14, frameW - 28, frameH - 28, 10);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = 'rgba(255,255,255,0.35)';
        ctx.font = '500 13px "JetBrains Mono Variable", monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('NO FRAME', fx + frameW / 2, fy + frameH / 2);
      }
      ctx.restore();
      // number chip
      const num = String(cell.idx + 1).padStart(2, '0');
      ctx.fillStyle = '#ff5a2c';
      roundRect(ctx, fx + 14, fy + 14, 42, 30, 8);
      ctx.fill();
      ctx.fillStyle = '#1a0b05';
      ctx.font = '700 14px "JetBrains Mono Variable", monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(num, fx + 35, fy + 30);

      // Text under frame
      let ty = fy + frameH + 18;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillStyle = '#ff5a2c';
      ctx.font = '600 11px "JetBrains Mono Variable", monospace';
      ctx.fillText(`SHOT ${num}`, cellX, ty + 3);
      ctx.fillStyle = '#1b1915';
      ctx.font = '600 22px "Inter Variable", sans-serif';
      cell.titleLines.forEach((line, i) => {
        ctx.fillText(line, cellX + 68, ty + i * 28);
      });
      let ay = ty + cell.titleLines.length * 28 + 4;
      if (cell.actionLines.length) {
        ctx.fillStyle = '#5f594f';
        ctx.font = '400 15px "Inter Variable", sans-serif';
        cell.actionLines.forEach((line, i) => ctx.fillText(line, cellX, ay + i * 21));
        ay += cell.actionLines.length * 21 + 4;
      }
      ctx.fillStyle = '#8a8376';
      ctx.font = '500 11px "JetBrains Mono Variable", monospace';
      const metaParts = [cell.shot.camera.trim(), `${cell.shot.duration || 0}s`].filter(Boolean);
      ctx.fillText(metaParts.join('   ·   ').toUpperCase(), cellX, ay + 4);
    });
    y += rowHeights[ri] + rowGap;
  });

  // Footer
  ctx.fillStyle = '#8a8376';
  ctx.font = '500 11px "JetBrains Mono Variable", monospace';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillText('MADE WITH MOSAIC — IMAGES CREDITED AT THEIR SOURCES', PAD, y + 12);

  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('Export failed');
  downloadBlob(blob, `${slugify(board.name)}-storyboard.png`);
}

/* ------------------------------------------------------------------ */
/* Imageboard contact sheet PNG                                        */
/* ------------------------------------------------------------------ */

export async function exportImageboardPng(board: Board, images: Record<string, SavedImage>) {
  const list = board.imageIds.map((id) => images[id]).filter((x): x is SavedImage => !!x);
  if (!list.length) throw new Error('Add some images to the board first');
  await ensureFonts();
  const W = 1600;
  const PAD = 72;
  const cols = 3;
  const gap = 26;
  const tileW = (W - PAD * 2 - gap * (cols - 1)) / cols;
  const tileH = Math.round(tileW * 1.06);
  const captionH = 62;
  const rows = Math.ceil(list.length / cols);
  const headerH = 240;
  const rowH = tileH + captionH + 30;
  const totalH = headerH + rows * rowH + 40;

  const loaded = new Map<string, HTMLImageElement | null>();
  await Promise.all(
    list.map(async (img) => {
      loaded.set(img.id, await loadExportImage(img));
    }),
  );

  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = Math.min(9000, totalH);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Could not create export canvas');
  ctx.fillStyle = '#f3eee3';
  ctx.fillRect(0, 0, W, canvas.height);

  ctx.fillStyle = '#ff5a2c';
  ctx.font = '600 13px "JetBrains Mono Variable", monospace';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillText('MOSAIC  /  IMAGEBOARD', PAD, PAD);
  ctx.fillStyle = '#1b1915';
  ctx.font = '400 64px "Instrument Serif", Georgia, serif';
  const title = wrapLines(ctx, board.name || 'Untitled imageboard', W - PAD * 2 - 280).slice(0, 2);
  title.forEach((line, i) => ctx.fillText(line, PAD, PAD + 30 + i * 64));
  // tag cloud
  const counts = new Map<string, number>();
  for (const img of list) for (const t of allTagsOf(img)) counts.set(t, (counts.get(t) ?? 0) + 1);
  const topTags = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8);
  ctx.fillStyle = '#6c665b';
  ctx.font = '500 13px "JetBrains Mono Variable", monospace';
  ctx.fillText(
    `${list.length} IMAGES   ·   ${topTags.map(([t]) => `#${t}`).join('  ')}`.toUpperCase(),
    PAD,
    PAD + 30 + title.length * 64 + 14,
  );
  ctx.textAlign = 'right';
  ctx.fillStyle = '#7d766a';
  ctx.font = '500 12px "JetBrains Mono Variable", monospace';
  ctx.fillText('CONTACT SHEET', W - PAD, PAD + 14);
  ctx.fillText(new Date().toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }), W - PAD, PAD + 36);

  ctx.strokeStyle = 'rgba(27,25,21,0.16)';
  ctx.beginPath();
  ctx.moveTo(PAD, headerH - 18);
  ctx.lineTo(W - PAD, headerH - 18);
  ctx.stroke();

  list.forEach((img, i) => {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const x = PAD + col * (tileW + gap);
    const y = headerH + row * rowH;
    const el = loaded.get(img.id) ?? null;
    if (el) {
      ctx.save();
      roundRect(ctx, x, y, tileW, tileH, 12);
      ctx.clip();
      ctx.fillStyle = '#141417';
      ctx.fillRect(x, y, tileW, tileH);
      const iw = el.naturalWidth || 1;
      const ih = el.naturalHeight || 1;
      const s = Math.max(tileW / iw, tileH / ih);
      const sw = tileW / s;
      const sh = tileH / s;
      ctx.drawImage(el, (iw - sw) / 2, (ih - sh) / 2, sw, sh, x, y, tileW, tileH);
      ctx.restore();
    } else {
      drawPlaceholder(ctx, x, y, tileW, tileH, 12);
    }
    // palette strip
    const pal = img.palette ?? [];
    if (pal.length) {
      const sw = 14;
      pal.slice(0, 5).forEach((hex, pi) => {
        ctx.fillStyle = hex;
        roundRect(ctx, x + pi * (sw + 4), y + tileH + 14, sw, sw, 3);
        ctx.fill();
      });
    }
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = '#1b1915';
    ctx.font = '600 18px "Inter Variable", sans-serif';
    ctx.fillText(truncateText(img.title, 46), x + (pal.length ? 5 * 18 + 10 : 0), y + tileH + 11);
    ctx.fillStyle = '#8a8376';
    ctx.font = '500 11px "JetBrains Mono Variable", monospace';
    ctx.fillText(
      `${img.sourceName}${img.creator ? ` — ${img.creator}` : ''}`.toUpperCase(),
      x,
      y + tileH + 40,
    );
  });

  ctx.fillStyle = '#8a8376';
  ctx.font = '500 11px "JetBrains Mono Variable", monospace';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillText('MADE WITH MOSAIC — IMAGES CREDITED AT THEIR SOURCES', PAD, headerH + rows * rowH + 14);

  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('Export failed');
  downloadBlob(blob, `${slugify(board.name)}-imageboard.png`);
}
