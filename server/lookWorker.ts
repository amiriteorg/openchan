/**
 * Looks at pictures on a thread of its own (see look.ts): decode, shrink to 224 px, one pass
 * through a small vision model on the CPU. Nothing leaves the machine.
 */
import fs from 'node:fs';
import { parentPort, workerData } from 'node:worker_threads';
import sharp from 'sharp';

const { model, heads: headsFile } = workerData as { model: string; heads: string };
const f32 = (b64: string) => new Float32Array(new Uint8Array(Buffer.from(b64, 'base64')).buffer);
const file = JSON.parse(fs.readFileSync(headsFile, 'utf8')) as { aesthetic: { w: string; b: number }; prompts: { g: string; v: string }[] };
const taste = { w: f32(file.aesthetic.w), b: file.aesthetic.b };
const prompts = file.prompts.map((p) => ({ g: p.g, v: f32(p.v) }));

const ort = await import('onnxruntime-node');
const session = await ort.InferenceSession.create(model, { intraOpNumThreads: 2, interOpNumThreads: 1, graphOptimizationLevel: 'all' });

const MEAN = [0.48145466, 0.4578275, 0.40821073];
const STD = [0.26862954, 0.26130258, 0.27577711];
const SIDE = 224;
const N = SIDE * SIDE;
const dot = (a: Float32Array, b: Float32Array) => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
};

async function look(buf: Uint8Array) {
  const px = await sharp(buf, { failOn: 'none' }).flatten({ background: '#fff' }).resize(SIDE, SIDE, { fit: 'cover' }).toColourspace('srgb').removeAlpha().raw().toBuffer();
  if (px.length !== N * 3) throw new Error('unexpected pixels');
  // one flat colour (a blank page, a missing-image tile): no need to ask
  let sum1 = 0;
  let sum2 = 0;
  for (const y of px) (sum1 += y), (sum2 += y * y);
  const flat = Math.sqrt(Math.max(0, sum2 / px.length - (sum1 / px.length) ** 2)) < 9;
  const x = new Float32Array(N * 3);
  for (let i = 0; i < N; i++) for (let c = 0; c < 3; c++) x[c * N + i] = (px[i * 3 + c] / 255 - MEAN[c]) / STD[c];
  const out = await session.run({ pixel_values: new ort.Tensor('float32', x, [1, 3, SIDE, SIDE]) });
  const raw = out.image_embeds.data as Float32Array;
  const n = Math.sqrt(dot(raw, raw)) || 1;
  const v = Float32Array.from(raw, (y) => y / n);
  // which description fits best, as shares that add up to one
  const share: Record<string, number> = {};
  let sum = 0;
  for (const p of prompts) {
    const e = Math.exp(100 * dot(v, p.v));
    share[p.g] = (share[p.g] ?? 0) + e;
    sum += e;
  }
  const bare = share.bare / sum;
  const fine = share.fine / sum;
  // unit vectors with 512 numbers: none is past ±0.5 in practice but one, which is clipped
  const small = Int8Array.from(v, (y) => Math.max(-127, Math.min(127, Math.round(y * 254))));
  return { a: dot(v, taste.w) + taste.b, j: flat ? 1 : Math.max(0, 1 - fine - bare), n: bare, v: small };
}

parentPort!.postMessage({ ready: true });
parentPort!.on('message', async (m: { id: number; buf: Uint8Array }) => {
  try {
    const r = await look(m.buf);
    parentPort!.postMessage({ id: m.id, r }, [r.v.buffer as ArrayBuffer]);
  } catch (err) {
    parentPort!.postMessage({ id: m.id, error: err instanceof Error ? err.message : String(err) });
  }
});
