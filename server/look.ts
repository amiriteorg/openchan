import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';

/**
 * How a picture looks, judged on this machine by a small open vision model (CLIP ViT-B/32,
 * 8-bit, about 10 ms a picture) with two sets of weights on top (server/lookHeads.json):
 * LAION's aesthetic predictor, and descriptions of what isn't really a picture (a page of
 * text, a chart, a logo, a screenshot, an empty page).
 *
 * File size and sharpness (quality.ts) can't tell a good picture from a sharp scan of a blank
 * page. This can, roughly. It orders pictures; it never decides a subject or a viewpoint isn't
 * welcome, and sources are compared with themselves (foryou.ts), so none is pushed out.
 *
 * Optional: without the model file or onnxruntime-node everything works as before.
 */
export interface Look {
  /** appeal, about 2 (poor) to 8 (striking) */
  a: number;
  /** how sure it is a text page, chart, logo, screenshot or blank, 0–1 */
  j: number;
  /** how sure it is explicit, 0–1 */
  n: number;
  /** what it looks like: 512 numbers, a unit vector × 254 */
  v: Int8Array;
}

const here = path.dirname(fileURLToPath(import.meta.url));
export const lookModel = () =>
  process.env.OPENCHAN_LOOK_MODEL || path.join(process.env.OPENCHAN_DATA_DIR || path.join(process.cwd(), 'data'), 'models', 'clip-vit-b32-vision-q8.onnx');

let worker: Worker | null = null;
let off = false;
let failures = 0;
let seq = 0;
const jobs = new Map<number, (l: Look | null) => void>();
export const lookStats = { looked: 0, failed: 0 };

function start(): Worker | null {
  if (worker || off) return worker;
  const model = lookModel();
  if (process.env.OPENCHAN_LOOK === '0' || !fs.existsSync(model)) {
    off = true;
    return null;
  }
  const w = new Worker(new URL('./lookWorker.ts', import.meta.url), { workerData: { model, heads: path.join(here, 'lookHeads.json') } });
  w.unref();
  w.on('message', (m: { ready?: true; id: number; r?: Look; error?: string }) => {
    if (m.ready) return;
    const done = jobs.get(m.id);
    jobs.delete(m.id);
    if (m.r) lookStats.looked++;
    else lookStats.failed++;
    done?.(m.r ?? null);
  });
  const down = (err?: unknown) => {
    if (worker !== w) return;
    worker = null;
    if (err) console.error('[look] stopped:', err instanceof Error ? err.message : err);
    // a model or library that won't load isn't tried for ever
    if (++failures >= 3) off = true;
    for (const done of jobs.values()) done(null);
    jobs.clear();
  };
  w.on('error', down);
  w.on('exit', () => down());
  worker = w;
  return w;
}

export const canLook = () => !!start();

/** null when there's no model, or the file isn't a picture it can read. */
export function look(buf: Buffer): Promise<Look | null> {
  const w = start();
  if (!w || jobs.size > 200) return Promise.resolve(null);
  const id = ++seq;
  const copy = new Uint8Array(buf); // the cache keeps the original
  return new Promise((resolve) => {
    jobs.set(id, resolve);
    w.postMessage({ id, buf: copy }, [copy.buffer]);
  });
}

/** How alike two pictures look: 1 the same, about 0.5 unrelated. */
export function alike(a: Int8Array, b: Int8Array): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s / 64_516;
}

/** One number to order by: appeal, less what makes it not much of a picture. */
export const appeal = (l: Pick<Look, 'a' | 'j'>) => l.a - 3 * l.j * l.j;
