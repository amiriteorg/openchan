import type { IncomingMessage, ServerResponse } from 'node:http';
import { gridOrigin } from '../src/lib/gridImage';
import type { IndexedImage, WebImage } from '../src/types';
import { forYou, Pool, poolFile, seenHash, type ForYouRequest, type Seed } from './foryou';
import { adultIndex, indexStore } from './indexStore';
import { canLook, look } from './look';
import { liveImageWork, readyTile } from './proxy';
import { gate } from './relevance';

/**
 * Keeps the home feed's pool of candidates fresh, and answers POST /api/foryou.
 * The request carries the visitor's own signals (their browser keeps them); they
 * are used for this answer and not stored or logged.
 */

export const homePool = new Pool(Number(process.env.OPENCHAN_POOL || 30_000));
export const adultPool = new Pool(Number(process.env.OPENCHAN_ADULT_POOL || 6_000));

/** Pictures one of the topic pages just found: fresh, checked by the gate, already in memory. */
export function feedPool(items: WebImage[]) {
  for (const it of items) put(it.mature ? adultPool : homePool, it);
}

/* A picture joins, then its tile is fetched into the image cache at a gentle pace. What can't
 * be fetched leaves again: nobody gets a dead tile, and what shows, shows at once. */
const waiting: { pool: Pool; it: WebImage }[] = [];
let lanes = 0;
function put(pool: Pool, it: WebImage) {
  if (!pool.add(it) || pool.entries.get(it.id)?.ready) return;
  waiting.push({ pool, it });
  // more than can be fetched soon: the oldest wait for their next turn in the sample
  if (waiting.length > 4000) waiting.splice(0, 500);
  while (lanes < 6 && lanes < waiting.length) void lane();
}
async function lane() {
  lanes++;
  try {
    for (let w = waiting.pop(); w; w = waiting.pop()) {
      while (liveImageWork() > 2) await new Promise((r) => setTimeout(r, 200));
      const g = gridOrigin(w.it);
      const tile = /^https?:/.test(g.url) ? await readyTile(g.url, g.any) : null;
      w.pool.settle(w.it.id, !!tile);
      if (tile && canLook()) {
        const l = await look(tile);
        if (l) w.pool.looked(w.it.id, l);
      }
    }
  } finally {
    lanes--;
  }
}
/** Pictures that joined before they could be looked at: a few at a time while nothing else waits. */
async function lookBack(pool: Pool) {
  if (!canLook()) return;
  const batch = pool.unseen(160)[Symbol.iterator]();
  const some = async () => {
    for (const e of batch) {
      while (liveImageWork() > 2) await new Promise((r) => setTimeout(r, 200));
      const g = gridOrigin(e.it);
      const tile = await readyTile(g.url, g.any);
      if (!tile) {
        pool.drop(e.it.id);
        continue;
      }
      const l = await look(tile);
      if (l) pool.looked(e.it.id, l);
    }
  };
  await Promise.all(Array.from({ length: 8 }, some));
}
const clean = (items: IndexedImage[]) => gate(items, { query: '', hideAi: false, keepOrder: true }).kept;

/** Kept across restarts, unless there's hardly anything to keep. */
export async function savePools() {
  if (homePool.size > 300) await homePool.save(poolFile());
  if (adultPool.size > 100) await adultPool.save(poolFile(true));
}

let started = false;
/** `lag`: how busy the main thread is; the pool waits while visitors do. */
export function startPool(lag: () => number, sources: () => string[]) {
  if (started || process.env.OPENCHAN_FORYOU === '0') return;
  started = true;
  const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms).unref());
  void (async () => {
    for (let i = 0; ; i++) {
      await wait(homePool.unlooked ? 700 : 30_000);
      if (lag() < 80) await lookBack(i % 5 === 4 ? adultPool : homePool).catch(() => {});
    }
  })();
  void (async () => {
    const t0 = Date.now();
    const n = await homePool.load(poolFile());
    const a = await adultPool.load(poolFile(true));
    if (n || a) console.log(`[foryou] pool restored: ${n} + ${a} pictures in ${Date.now() - t0} ms`);
    let i = 0;
    // the first save comes a minute and a half in, then every 20 (and on shutdown)
    let saved = Date.now() - 18.5 * 60_000;
    for (;;) {
      try {
        if (lag() < 80) {
          const list = sources();
          // half the draws from one source in turn (small ones get their say), half from anywhere
          const source = i % 2 ? undefined : list[(i / 2) % Math.max(1, list.length)];
          for (const it of clean(await indexStore.sampleAsync({ n: 24, source }))) put(homePool, it);
          if (i % 5 === 0) for (const it of clean(await adultIndex.sampleAsync({ n: 24, mature: true }))) put(adultPool, it);
          i++;
        }
        if (Date.now() - saved > 20 * 60_000 && homePool.size > 300) {
          saved = Date.now();
          await savePools();
        }
      } catch (err) {
        console.error('[foryou] pool refresh failed', err instanceof Error ? err.message : err);
        await wait(30_000);
      }
      // quick while it fills, then a slow turnover
      await wait(waiting.length > 600 ? 4000 :  homePool.size < homePool.cap * 0.6 ? 1500 : 12_000);
    }
  })();
}

/* ---------------- interests the pool knows little about ---------------- */

const lookedUp = new Map<string, number>();
let looking: Promise<void> = Promise.resolve();
/** Find more of a niche interest in the index, one lookup at a time, each at most twice an hour. */
function deepen(terms: string[]): Promise<void> {
  for (const t of terms.slice(0, 3)) {
    if (Date.now() - (lookedUp.get(t) ?? 0) < 30 * 60_000) continue;
    lookedUp.set(t, Date.now());
    if (lookedUp.size > 2000) lookedUp.delete(lookedUp.keys().next().value!);
    looking = looking.then(async () => {
      const r = await indexStore.searchAsync({ q: t, any: true, hideAi: true, limit: 80 }).catch(() => null);
      for (const it of clean((r?.items ?? []) as IndexedImage[])) put(homePool, it);
    });
  }
  return looking;
}

/* ---------------- the request ---------------- */

const str = (v: unknown, n: number) => (typeof v === 'string' ? v.slice(0, n) : '');
function seeds(v: unknown, max: number): Seed[] {
  if (!Array.isArray(v)) return [];
  const out: Seed[] = [];
  for (const x of v.slice(0, max) as Record<string, unknown>[]) {
    if (!x || typeof x !== 'object') continue;
    const w = Number(x.w);
    out.push({
      id: str(x.id, 300),
      title: str(x.t, 160),
      tags: Array.isArray(x.g) ? x.g.slice(0, 12).map((t) => str(t, 40)).filter(Boolean) : [],
      w: Number.isFinite(w) ? Math.min(Math.max(w, 0.05), 10) : 1,
    });
  }
  return out;
}

export function parseForYou(b: Record<string, unknown>): Omit<ForYouRequest, 'ok' | 'hideAi'> {
  const n = Math.round(Number(b.n));
  const mix = Number(b.mix);
  return {
    seeds: seeds(b.seeds, 90),
    avoid: seeds(b.avoid, 40),
    mute: Array.isArray(b.mute) ? b.mute.slice(0, 60).map((x) => str(x, 40)).filter(Boolean) : [],
    seen: new Set(Array.isArray(b.seen) ? b.seen.slice(0, 4000).map((x) => str(x, 8)) : []),
    mix: mix === 0 || mix === 2 ? mix : 1,
    n: Number.isFinite(n) ? Math.min(Math.max(n, 12), 90) : 60,
  };
}

export interface ForYouDeps {
  sendJson: (res: ServerResponse, status: number, payload: unknown) => void;
  readJsonBody: (req: IncomingMessage) => Promise<Record<string, unknown>>;
  allow: (req: IncomingMessage, perMinute: number) => boolean;
  /** today's content rules (18+, minors, blur) on what goes out */
  serve: <T extends WebImage>(items: T[], mature: boolean) => T[];
  slim: (it: WebImage) => object;
  passes: (it: WebImage, sp: URLSearchParams) => boolean;
  warm: (items: WebImage[]) => void;
  /** one of the topic pages, for the minutes after a first start when the pool is still small */
  topic: (mature: boolean) => Promise<WebImage[]>;
}

export async function handleForYou(req: IncomingMessage, res: ServerResponse, url: URL, d: ForYouDeps): Promise<void> {
  if (req.method !== 'POST') return d.sendJson(res, 405, { error: 'Use POST' });
  if (!d.allow(req, 60)) return d.sendJson(res, 429, { error: 'Slow down.' });
  const sp = url.searchParams;
  const mature = sp.get('mature') === '1';
  const video = sp.get('video') === '1';
  const ask: ForYouRequest = {
    ...parseForYou(await d.readJsonBody(req)),
    hideAi: sp.get('ai') === 'hide',
    ok: (it) => (video || it.media !== 'video') && (mature || !it.mature) && d.passes(it, sp),
  };
  let page = forYou(homePool, ask, mature ? adultPool : undefined);
  if (page.thin.length) {
    // a niche interest (its new pictures aren't fetched yet, so they come on the pages after this
    // one): worth a short wait the first time, ready in memory from then on
    const more = deepen(page.thin);
    const size = homePool.size;
    await Promise.race([more, new Promise((r) => setTimeout(r, 900))]);
    if (homePool.size !== size || page.items.length < ask.n) page = forYou(homePool, ask, mature ? adultPool : undefined);
  }
  const why = new Map(page.items.map((x) => [x.it.id, x.why]));
  let items: WebImage[] = page.items.map((x) => x.it);
  if (items.length < ask.n * 0.6) {
    const lists = await Promise.all([d.topic(mature), d.topic(mature), d.topic(mature)]);
    const seen = (it: WebImage) => ask.seen.has(seenHash(it.id)) || !ask.ok(it as IndexedImage);
    for (let i = 0; i < 60 && items.length < ask.n; i++)
      for (const l of lists) {
        const it = l[i];
        if (!it || why.has(it.id) || seen(it)) continue;
        why.set(it.id, { k: 'new' });
        items.push(it);
      }
    items = items.slice(0, ask.n);
  }
  const out = d.serve(items, mature);
  d.sendJson(res, 200, { results: out.map((it) => ({ ...d.slim(it), why: why.get(it.id) })), interests: page.interests, pool: homePool.size });
  d.warm(out);
}

