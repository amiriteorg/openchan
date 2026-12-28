import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { createGunzip, createGzip } from 'node:zlib';
import { TOPICS } from '../src/lib/categories';
import type { IndexedImage, WebImage } from '../src/types';
import { alike, appeal, type Look } from './look';
import { identityKeys, itemAi } from './relevance';
import { COLOUR_WORDS, seriesGroup, wordsOf } from './rerank';
import { readableTag } from './suggest';

/**
 * "For you", without the bubble and without a file on anyone.
 *
 * What someone likes lives in their own browser (web/src/taste.ts). Each request
 * brings a short list of pictures they saved, opened or hid; the answer is worked
 * out from it and forgotten. Nothing here is written down per person.
 *
 * Three ideas:
 *  - Several interests, not one average. Seeds are grouped into clusters, and each
 *    is matched on its own (a mean of "brutalism" and "orchids" is neither).
 *  - The bubble guard is arithmetic, not a hope: one interest never fills more than
 *    a quarter of a page, and a share of every page (by the visitor's own dial) comes
 *    from outside everything they've shown interest in, spread over topics and sources.
 *  - No disk on the way. Candidates sit in memory (a rolling sample of the index plus
 *    whatever searches just found), so a page takes milliseconds however slow storage is.
 */

/* ---------------- features ---------------- */

const STOP = new Set([
  'the', 'and', 'for', 'with', 'from', 'this', 'that', 'into', 'are', 'was', 'his', 'her', 'their', 'our', 'your', 'untitled', 'image', 'images', 'photo',
  'photos', 'picture', 'pictures', 'view', 'new', 'one', 'two', 'three', 'part', 'detail', 'object', 'example', 'file', 'jpg', 'png', 'gif', 'img', 'dsc',
  'here', 'there', 'when', 'which', 'have', 'has', 'been', 'being', 'also', 'other', 'than', 'then', 'them', 'they', 'these', 'those', 'just', 'like',
  'what', 'about', 'some', 'very', 'more', 'most', 'will', 'would', 'could', 'should', 'only', 'over', 'after', 'before', 'under', 'between', 'made',
  'make', 'today', 'still', 'first', 'last', 'back', 'good', 'great', 'best', 'love', 'time', 'year', 'years', 'day', 'des', 'les', 'der', 'die', 'das',
  'und', 'von', 'del', 'por', 'una', 'het', 'een', 'http', 'https', 'www', 'com', 'org', 'side', 'front', 'left', 'right', 'number', 'series', 'final',
  'work', 'version', 'commission', 'digital', 'design reference', 'digital art', 'highres', 'solo', 'absurdres', 'commentary',
]);
const TOPIC_IDS = new Set<string>(TOPICS.map((t) => t.id));

/** One spelling per word: chair / chairs. */
const stem = (w: string) => (w.length > 4 ? w.replace(/(?<=[^s])s$/, '') : w);
export const featureKey = (label: string) => label.toLowerCase().split(' ').map(stem).join(' ');

export interface Taggable {
  title?: string;
  tags?: string[];
  creator?: string;
  source?: string;
}

/** What a picture is about: tags count fully, topics and title words half. Key → [weight, readable form]. */
export function featuresOf(it: Taggable): Map<string, [number, string]> {
  const out = new Map<string, [number, string]>();
  const put = (label: string, w: number) => {
    const k = featureKey(label);
    const had = out.get(k);
    if (!had || had[0] < w) out.set(k, [w, had?.[1] ?? label]);
  };
  const titleWords = new Set(wordsOf(it.title ?? ''));
  const tags = (it.tags ?? []).map((t) => t.toLowerCase().trim());
  // some sources "tag" a post with its caption's own words: those are title words, not tags
  const caption = tags.length >= 3 && tags.slice(0, 4).every((t) => titleWords.has(t));
  let n = 0;
  for (const raw of tags) {
    if (TOPIC_IDS.has(raw)) {
      put(raw, 0.5);
      continue;
    }
    const t = readableTag(raw);
    if (!t || STOP.has(t) || COLOUR_WORDS.has(t)) continue;
    put(t, caption ? 0.5 : 1);
    if (++n >= 14) break;
  }
  n = 0;
  for (const w of titleWords) {
    if (w.length < 4 || STOP.has(w) || /\d/.test(w) || COLOUR_WORDS.has(w)) continue;
    put(w, 0.5);
    if (++n >= 8) break;
  }
  return out;
}

/** A short, stable stand-in for a picture's id: what the browser sends for "already seen". */
export function seenHash(id: string): string {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36);
}

/* ---------------- the pool ---------------- */

interface Entry {
  it: IndexedImage;
  hash: string;
  f: Map<string, [number, string]>;
  norm: number;
  topic: string | null;
  score: number;
  at: number;
  ai: string;
  /** its tile is in the image cache: shows at once, and is known to work */
  ready: boolean;
  /** how it looks (look.ts), once it's been looked at */
  look?: Look;
  /** where that puts it, 0–1: half among its own source's pictures, half among all */
  rank?: number;
  /** asked for once already: a tile that can't be judged isn't fetched again and again */
  tried?: boolean;
}

/** Surely a page of text, a chart, a logo, a screenshot or blank: worth finding, not worth offering unasked. */
const NOT_A_PICTURE = 0.85;
/** Explicit by the look of it on a source that rates its own (paintings of nudes in museums aren't meant). */
const EXPLICIT = 0.9;
const COLLECTIONS = new Set(['met', 'cleveland', 'artic', 'vam', 'europeana', 'wellcome', 'mia', 'nga', 'wikiart', 'rumsey', 'archive', 'wikimedia']);
/** Closer than this, two pictures look like the same thing twice. */
const TWINS = 0.9;

const KEEP: (keyof IndexedImage)[] = [
  'id', 'source', 'sourceName', 'via', 'nativeId', 'title', 'creator', 'license', 'pageUrl', 'thumbUrl', 'fullUrl', 'originalUrl', 'width', 'height', 'tags',
  'mature', 'warning', 'warnedByWords', 'referer', 'ai', 'media', 'streamUrl', 'streamType', 'streamHeight', 'streamAlts', 'duration', 'indexedAt',
];
function trim(it: WebImage): IndexedImage {
  const o: Record<string, unknown> = {};
  for (const k of KEEP) if ((it as IndexedImage)[k] !== undefined) o[k] = (it as IndexedImage)[k];
  if (it.description) o.description = it.description.slice(0, 280);
  const q = (it as IndexedImage).quality;
  if (q) o.quality = { score: q.score, tier: q.tier, dominant: q.dominant, width: q.width, height: q.height, dhash: q.dhash, tags: q.tags, ai: q.ai };
  o.queries = [];
  return o as unknown as IndexedImage;
}

export class Pool {
  readonly entries = new Map<string, Entry>();
  private postings = new Map<string, Map<Entry, number>>();
  private bySource = new Map<string, Set<Entry>>();
  readonly cap: number;
  /** no source holds more than this share, whatever it sends */
  private sourceShare = 0.09;

  constructor(cap: number) {
    this.cap = cap;
  }
  get size() {
    return this.entries.size;
  }
  countOf(source: string) {
    return this.bySource.get(source)?.size ?? 0;
  }

  idf(feature: string): number {
    const df = this.postings.get(feature)?.size ?? 0;
    return Math.log(1 + this.entries.size / (df + 1));
  }

  /** Good enough to show someone who didn't ask for it? */
  static worthy(it: WebImage): boolean {
    if (!it.thumbUrl && !it.fullUrl) return false;
    // board threads and 4chan files come and go; the home feed adds board posts itself
    if (it.source === 'openchan' || it.source === 'fourchan') return false;
    const q = (it as IndexedImage).quality;
    if (q) return q.score >= 58 && !q.tags?.includes('blurry');
    return Math.max(Number(it.width) || 0, Number(it.height) || 0) >= 1000;
  }

  add(raw: WebImage, ready = false, look?: Look): boolean {
    if (!Pool.worthy(raw)) return false;
    const old = this.entries.get(raw.id);
    if (old) this.remove(old);
    ready ||= !!old?.ready;
    look ??= old?.look;
    const f = featuresOf(raw);
    if (!f.size) return false;
    const it = trim(raw);
    const q = it.quality;
    const topic = (raw.tags ?? []).find((t) => TOPIC_IDS.has(t.toLowerCase()))?.toLowerCase() ?? null;
    let n2 = 0;
    for (const [k, [w]] of f) n2 += (w * this.idf(k)) ** 2;
    const e: Entry = { it, hash: seenHash(it.id), f, norm: Math.sqrt(n2) || 1, topic, score: q?.score ?? 60, at: Date.now(), ai: itemAi(it), ready };
    if (look) this.placed(e, look);
    if (ready) this.readyCount++;
    this.entries.set(it.id, e);
    for (const [k, [w]] of f) {
      let p = this.postings.get(k);
      if (!p) this.postings.set(k, (p = new Map()));
      p.set(e, w);
    }
    let s = this.bySource.get(it.source);
    if (!s) this.bySource.set(it.source, (s = new Set()));
    s.add(e);
    // a source over its share, then the largest one, gives up a picture: the least of its oldest few
    if (s.size > Math.max(20, this.cap * this.sourceShare)) this.remove(this.weakest(s));
    if (this.entries.size > this.cap) {
      let big = s;
      for (const x of this.bySource.values()) if (x.size > big.size) big = x;
      this.remove(this.weakest(big));
    }
    return true;
  }

  /** Of the 24 that have been here longest, the one that looks least; the oldest while none has been looked at. */
  private weakest(set: Set<Entry>): Entry {
    let worst: Entry | undefined;
    let n = 0;
    for (const e of set) {
      if (!worst || (e.look && appeal(e.look) < (worst.look ? appeal(worst.look) : 4.5))) worst = e;
      if (++n >= 24) break;
    }
    return worst!;
  }

  /* where a picture stands: sources are compared with themselves first, so a source of plain
   * records (herbarium sheets, 3D models) still gets its best ones shown */
  private ladder = new Map<string, number[]>();
  private ladderAt = 0;
  private climb() {
    if (Date.now() - this.ladderAt < 60_000) return;
    this.ladderAt = Date.now();
    this.ladder.clear();
    const all: number[] = [];
    for (const [source, set] of this.bySource) {
      const list: number[] = [];
      for (const e of set) if (e.look) list.push(appeal(e.look));
      all.push(...list);
      this.ladder.set(source, list.sort((a, b) => a - b));
    }
    this.ladder.set('', all.sort((a, b) => a - b));
    for (const e of this.entries.values()) if (e.look) e.rank = this.standing(e.it.source, appeal(e.look));
  }
  private standing(source: string, x: number): number {
    const at = (list: number[] | undefined) => {
      if (!list || list.length < 8) return undefined;
      let lo = 0;
      let hi = list.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (list[mid] < x) lo = mid + 1;
        else hi = mid;
      }
      return lo / list.length;
    };
    const everyone = at(this.ladder.get('')) ?? 0.5;
    return ((at(this.ladder.get(source)) ?? everyone) + everyone) / 2;
  }
  private placed(e: Entry, look: Look) {
    if (!e.look) this.lookedCount++;
    e.look = look;
    e.rank = this.standing(e.it.source, appeal(look));
  }
  /** Its tile can't be fetched any more: gone from the pool. */
  drop(id: string) {
    const e = this.entries.get(id);
    if (e) this.remove(e);
  }
  lookedCount = 0;
  looked(id: string, look: Look) {
    const e = this.entries.get(id);
    if (e) this.placed(e, look);
  }
  /** Pictures nobody has looked at yet (from before the model was here). */
  unseen(n: number): Entry[] {
    const out: Entry[] = [];
    for (const e of this.entries.values()) {
      if (!e.ready || e.look || e.tried) continue;
      e.tried = true;
      if (out.push(e) >= n) break;
    }
    return out;
  }
  /** Whether any are left for unseen(). */
  get unlooked(): boolean {
    for (const e of this.entries.values()) if (e.ready && !e.look && !e.tried) return true;
    return false;
  }
  /** Brings the standings up to date (at most once a minute). */
  refresh() {
    this.climb();
  }

  readyCount = 0;
  /** The tile was fetched (or can't be: then nobody should be shown it). */
  settle(id: string, ok: boolean) {
    const e = this.entries.get(id);
    if (!e || e.ready) return;
    if (!ok) return this.remove(e);
    e.ready = true;
    this.readyCount++;
  }
  /** Once there are enough, only pictures known to work are shown. */
  get choosy() {
    return this.readyCount >= 1200;
  }

  private remove(e: Entry) {
    if (e.ready) this.readyCount--;
    if (e.look) this.lookedCount--;
    this.entries.delete(e.it.id);
    this.bySource.get(e.it.source)?.delete(e);
    for (const k of e.f.keys()) {
      const p = this.postings.get(k);
      p?.delete(e);
      if (p && !p.size) this.postings.delete(k);
    }
  }

  /** Cosine of every picture that shares a word with `v` (words nearly everything has are skipped). */
  match(v: Map<string, number>): Map<Entry, number> {
    const acc = new Map<Entry, number>();
    let n2 = 0;
    for (const x of v.values()) n2 += x * x;
    const norm = Math.sqrt(n2) || 1;
    for (const [k, x] of v) {
      const p = this.postings.get(k);
      if (!p || p.size > Math.max(50, this.entries.size * 0.15)) continue;
      const idf = this.idf(k);
      for (const [e, w] of p) acc.set(e, (acc.get(e) ?? 0) + (x * w * idf) / (norm * e.norm));
    }
    return acc;
  }

  vector(f: Map<string, [number, string]>): Map<string, number> {
    const v = new Map<string, number>();
    for (const [k, [w]] of f) v.set(k, w * this.idf(k));
    return v;
  }

  /** In slices (one picture a line, gzipped), so saving 30,000 pictures never holds the thread. */
  async save(file: string): Promise<void> {
    const tmp = `${file}.${Date.now().toString(36)}.tmp`;
    const gz = createGzip({ level: 4 });
    const out = fs.createWriteStream(tmp);
    const done = new Promise<void>((res, rej) => (out.on('finish', res), out.on('error', rej), gz.on('error', rej)));
    gz.pipe(out);
    let i = 0;
    for (const e of [...this.entries.values()]) {
      const l = e.look && { a: +e.look.a.toFixed(2), j: +e.look.j.toFixed(2), n: +e.look.n.toFixed(2), v: Buffer.from(e.look.v).toString('base64') };
      gz.write(`${JSON.stringify(e.ready ? { ...e.it, ready: 1, look: l } : e.it)}\n`);
      if (++i % 200 === 0) await new Promise((r) => setTimeout(r, 5));
    }
    gz.end();
    await done;
    fs.renameSync(tmp, file);
  }

  async load(file: string): Promise<number> {
    if (!fs.existsSync(file)) return 0;
    const lines = readline.createInterface({ input: fs.createReadStream(file).pipe(createGunzip()) });
    let n = 0;
    try {
      for await (const line of lines) {
        if (line) {
          const { look: l, ...it } = JSON.parse(line) as IndexedImage & { ready?: 1; look?: { a: number; j: number; n: number; v: string } };
          this.add(it, it.ready === 1, l && { ...l, v: new Int8Array(Buffer.from(l.v, 'base64')) });
        }
        if (++n % 200 === 0) await new Promise((r) => setTimeout(r, 4));
      }
    } catch (err) {
      console.error('[foryou] saved pool cut short', err instanceof Error ? err.message : err);
    }
    return this.size;
  }
}

/* ---------------- one visitor's page ---------------- */

export interface Seed extends Taggable {
  id: string;
  /** how strong a sign of interest, already faded by age */
  w: number;
}

/** 0 familiar, 1 balanced, 2 surprising: share of a page from their interests, next door to them, and from elsewhere. */
export const MIXES = [
  { taste: 0.65, near: 0.15 },
  { taste: 0.45, near: 0.2 },
  { taste: 0.2, near: 0.2 },
] as const;
/** the most of a page one interest may fill, on any setting */
export const CLUSTER_CAP = 0.25;

export interface ForYouRequest {
  seeds: Seed[];
  avoid: Seed[];
  /** interests they removed: never counted again */
  mute: string[];
  seen: Set<string>;
  mix: 0 | 1 | 2;
  n: number;
  /** filters, 18+, AI and Videos, decided by the caller */
  ok: (it: IndexedImage) => boolean;
  hideAi: boolean;
  rand?: () => number;
}

export type Why = { k: 'taste' | 'near' | 'new'; l?: string };
export interface ForYouPage {
  items: { it: IndexedImage; why: Why }[];
  interests: { key: string; label: string; share: number }[];
  /** interests the pool has little for: the caller may look them up in the index */
  thin: string[];
}

interface Cluster {
  v: Map<string, number>;
  names: Map<string, string>;
  weight: number;
  /** what the pictures behind it look like, where they're known */
  looks: Int8Array[];
}

const cosine = (a: Map<string, number>, b: Map<string, number>) => {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (const [k, x] of a) (na += x * x), (dot += x * (b.get(k) ?? 0));
  for (const x of b.values()) nb += x * x;
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
};

/** Seeds that share distinctive words form one interest; the strongest eight count. */
export function interestsOf(pools: Pool[], seeds: Seed[], mute: Set<string>): Cluster[] {
  const pool = pools[0];
  const clusters: Cluster[] = [];
  for (const s of [...seeds].sort((a, b) => b.w - a.w)) {
    // the pool's own copy knows all of a picture's tags; the browser keeps six
    const known = pools.map((p) => p.entries.get(s.id)).find(Boolean);
    const f = new Map(known ? known.f : featuresOf(s));
    // removing an interest drops everything that spoke for it, not just the word
    if (!f.size || [...f.keys()].some((k) => mute.has(k))) continue;
    const v = pool.vector(f);
    let best: Cluster | null = null;
    let bestSim = 0.22;
    for (const c of clusters) {
      const sim = cosine(v, c.v);
      if (sim > bestSim) (best = c), (bestSim = sim);
    }
    if (!best) clusters.push((best = { v: new Map(), names: new Map(), weight: 0, looks: [] }));
    if (known?.look && best.looks.length < 6) best.looks.push(known.look.v);
    let norm = 0;
    for (const x of v.values()) norm += x * x;
    norm = Math.sqrt(norm) || 1;
    for (const [k, x] of v) {
      best.v.set(k, (best.v.get(k) ?? 0) + (s.w * x) / norm);
      if (!best.names.has(k)) best.names.set(k, f.get(k)![1]);
    }
    best.weight += s.w;
  }
  const top = clusters.sort((a, b) => b.weight - a.weight).slice(0, 8);
  for (const c of top) c.v = new Map([...c.v].sort((a, b) => b[1] - a[1]).slice(0, 14));
  return top;
}

/** Pictures in memory like these ones, closest first: "more like this" without waiting for the disk. */
export function likeInPool(pools: Pool[], seeds: (Taggable & { id: string })[], ok: (it: IndexedImage) => boolean, n = 60): IndexedImage[] {
  const ids = new Set(seeds.map((x) => x.id));
  const best = new Map<Entry, number>();
  for (const c of interestsOf(pools, seeds.map((x) => ({ ...x, w: 1 })), new Set()))
    for (const p of pools) for (const [e, sim] of p.match(c.v)) if (sim >= 0.26 && !ids.has(e.it.id) && ok(e.it)) best.set(e, Math.max(best.get(e) ?? 0, sim * (0.8 + e.score / 500)));
  return [...best].sort((a, b) => b[1] - a[1]).slice(0, n).map(([e]) => e.it);
}

/** The interest's name: its strongest word that isn't as broad as "art". */
function nameOf(c: Cluster): { key: string; label: string } {
  const list = [...c.v].filter(([k]) => !TOPIC_IDS.has(k));
  const key = (list[0] ?? [...c.v][0])[0];
  return { key, label: c.names.get(key) ?? key };
}

export function forYou(pool: Pool, req: ForYouRequest, extra?: Pool): ForYouPage {
  const rand = req.rand ?? Math.random;
  const pools = extra ? [pool, extra] : [pool];
  const mute = new Set(req.mute.map(featureKey));
  const avoided = new Set(req.avoid.map((s) => s.id));
  const seeded = new Set(req.seeds.map((s) => s.id));
  const choosy = pool.choosy;
  const mature = !!extra;
  // plenty have been looked at: only those (after an update the rest catch up within the hour)
  const judged = pool.lookedCount >= 1500;
  for (const p of pools) p.refresh();
  /** 0–1, how good it looks; half-way when nobody has looked */
  const looksGood = (e: Entry) => e.rank ?? 0.45;
  const allowed = (e: Entry) =>
    (e.ready || !choosy) &&
    (e.look || !judged) &&
    !(e.look && (e.look.j > NOT_A_PICTURE || (!mature && e.look.n > EXPLICIT && !COLLECTIONS.has(e.it.source)))) &&
    !req.seen.has(e.hash) && !avoided.has(e.it.id) && !seeded.has(e.it.id) && !(req.hideAi && (e.ai === 'ai' || e.ai === 'likely')) && req.ok(e.it);

  // what they asked for less of: a gentle push down, never a ban on a subject
  const dislike = new Map<Entry, number>();
  for (const s of req.avoid.slice(0, 40)) {
    const known = pools.map((p) => p.entries.get(s.id)).find(Boolean);
    const v = pool.vector(known ? known.f : featuresOf(s));
    for (const p of pools) for (const [e, sim] of p.match(v)) if (sim > 0.2) dislike.set(e, Math.max(dislike.get(e) ?? 0, sim * Math.min(1, s.w / 4)));
  }
  const push = (e: Entry) => Math.max(0.05, 1 - 1.4 * (dislike.get(e) ?? 0));

  const clusters = interestsOf(pools, req.seeds, mute);
  const familiar = new Set<Entry>();
  const familiarTopics = new Map<string, number>();
  const lanes = clusters.map((c) => {
    const close: { e: Entry; s: number }[] = [];
    const near: { e: Entry; s: number }[] = [];
    for (const p of pools)
      for (const [e, sim] of p.match(c.v)) {
        if (sim > 0.12) familiar.add(e);
        if (sim < 0.12 || !allowed(e)) continue;
        // the more it looks like what they liked, and the better it looks, the sooner
        let like = 0;
        if (e.look) for (const v of c.looks) like = Math.max(like, alike(e.look.v, v));
        const s = (0.35 + 0.15 * (e.score / 100) + 0.5 * looksGood(e)) * (1 + Math.max(0, Math.min(0.6, (like - 0.55) * 2))) * (0.7 + 0.6 * rand()) * push(e);
        if (sim >= 0.24) close.push({ e, s: sim * s });
        // shares something, isn't the same thing: the next street over
        else near.push({ e, s: (0.6 + sim) * s });
      }
    close.sort((a, b) => b.s - a.s);
    near.sort((a, b) => b.s - a.s);
    for (const { e } of close.slice(0, 80)) if (e.topic) familiarTopics.set(e.topic, (familiarTopics.get(e.topic) ?? 0) + 1);
    return { c, name: nameOf(c), close: close.map((x) => x.e), near: near.map((x) => x.e), took: 0, tookNear: 0 };
  });

  // everything else, laid out by topic and then source: each turn takes from another corner
  const corners = new Map<string, Entry[]>();
  for (const p of pools)
    for (const e of p.entries.values()) {
      if (familiar.has(e)) continue;
      const key = `${e.topic ?? '~'}|${e.it.source}`;
      const list = corners.get(key);
      if (list) list.push(e);
      else corners.set(key, [e]);
    }
  const topicCorners = new Map<string, Entry[][]>();
  for (const [key, list] of corners) {
    const t = key.slice(0, key.indexOf('|'));
    const l = topicCorners.get(t);
    if (l) l.push(list);
    else topicCorners.set(t, [list]);
  }
  const topicOrder = [...topicCorners.keys()]
    // topics their interests already cover come round less often
    .map((t) => ({ t, o: rand() + Math.min(1, (familiarTopics.get(t) ?? 0) / 60) }))
    .sort((a, b) => a.o - b.o)
    .map((x) => x.t);
  let turn = 0;
  const wild = (): Entry | undefined => {
    for (let tries = 0; tries < 60 && topicOrder.length; tries++) {
      const groups = topicCorners.get(topicOrder[turn++ % topicOrder.length])!;
      const list = groups[Math.floor(rand() * groups.length)];
      // best of a handful: good pictures, still a different set every time
      let best: Entry | undefined;
      let bestS = -1;
      // (one turn in eight takes what comes: the feed should be good, not smooth)
      const tries = turn % 8 === 0 ? 1 : 7;
      for (let i = 0; i < tries; i++) {
        const e = list[Math.floor(rand() * list.length)];
        const s = e ? (0.25 * e.score + 75 * looksGood(e)) * push(e) * (e.ready ? 1 : 0.7) : -1;
        if (e && s > bestS && fits(e) && allowed(e)) (best = e), (bestS = s);
      }
      if (best) return best;
    }
    return undefined;
  };

  /* spread: one author twice, one series once, one source at most a fifth of the page */
  const used = new Set<Entry>();
  const keys = new Set<string>();
  const authors = new Map<string, number>();
  const sources = new Map<string, number>();
  const groups = new Set<string>();
  const recent: string[] = [];
  /** the last dozen on the page: no two of the same thing near each other */
  const looks: Int8Array[] = [];
  const authorOf = (e: Entry) => (e.it.creator ? `${e.it.source}|${e.it.creator.toLowerCase()}` : null);
  const maxSource = Math.max(3, Math.ceil(req.n * 0.2));
  const fits = (e: Entry): boolean => {
    if (used.has(e)) return false;
    const a = authorOf(e);
    if (a && (authors.get(a) ?? 0) >= 2) return false;
    if ((sources.get(e.it.source) ?? 0) >= maxSource) return false;
    const g = seriesGroup(e.it);
    if (g && groups.has(g)) return false;
    if (recent.length >= 2 && recent.slice(-2).every((s) => s === e.it.source)) return false;
    if (e.look && looks.some((v) => alike(v, e.look!.v) > TWINS)) return false;
    return !identityKeys(e.it).some((k) => keys.has(k));
  };
  const take = (e: Entry) => {
    used.add(e);
    identityKeys(e.it).forEach((k) => keys.add(k));
    const a = authorOf(e);
    if (a) authors.set(a, (authors.get(a) ?? 0) + 1);
    sources.set(e.it.source, (sources.get(e.it.source) ?? 0) + 1);
    const g = seriesGroup(e.it);
    if (g) groups.add(g);
    recent.push(e.it.source);
    if (e.look && looks.push(e.look.v) > 12) looks.shift();
  };

  const mix = MIXES[req.mix] ?? MIXES[1];
  const cap = Math.max(1, Math.floor(req.n * CLUSTER_CAP));
  const total = lanes.reduce((a, l) => a + Math.sqrt(l.c.weight), 0) || 1;
  // few interests can't fill the taste share between them: the rest goes to the unknown
  const tasteShare = Math.min(mix.taste, (lanes.length * cap) / req.n);
  const nearShare = Math.min(mix.near, lanes.length * 0.07);
  const pickFrom = (list: Entry[]): Entry | undefined => list.find(fits);

  const items: ForYouPage['items'] = [];
  const got = { taste: 0, near: 0, new: 0 };
  while (items.length < req.n) {
    const pos = items.length + 1;
    // whichever part of the mix is furthest behind its share goes next
    const order = ([['taste', tasteShare], ['near', nearShare], ['new', 1 - tasteShare - nearShare]] as const)
      .map(([k, share]) => ({ k, d: share * pos - got[k] }))
      .sort((a, b) => b.d - a.d);
    let picked: { e: Entry; why: Why } | undefined;
    for (const { k } of order) {
      if (k === 'new') {
        const e = wild();
        if (e) picked = { e, why: { k: 'new', l: e.topic ?? undefined } };
      } else {
        const byNeed = lanes
          .filter((l) => (k === 'taste' ? l.took + l.tookNear < cap : l.took + l.tookNear < cap && l.near.length > 0))
          .map((l) => ({ l, d: (Math.sqrt(l.c.weight) / total) * (got[k] + 1) - (k === 'taste' ? l.took : l.tookNear) }))
          .sort((a, b) => b.d - a.d);
        for (const { l } of byNeed) {
          const e = pickFrom(k === 'taste' ? l.close : l.near);
          if (!e) continue;
          if (k === 'taste') l.took++;
          else l.tookNear++;
          picked = { e, why: { k, l: l.name.label } };
          break;
        }
      }
      if (picked) {
        got[k]++;
        break;
      }
    }
    if (!picked) break;
    take(picked.e);
    items.push({ it: picked.e.it, why: picked.why });
  }

  return {
    items,
    interests: lanes.map((l) => ({ ...l.name, share: Math.round((Math.sqrt(l.c.weight) / total) * 100) / 100 })),
    thin: lanes.filter((l) => l.close.length < 24).map((l) => [l.name.label, ...[...l.c.v.keys()].filter((k) => k !== l.name.key && !TOPIC_IDS.has(k)).slice(0, 1).map((k) => l.c.names.get(k) ?? k)].join(' ')),
  };
}

export const poolFile = (adult = false) =>
  path.join(process.env.OPENCHAN_DATA_DIR || path.join(process.cwd(), 'data'), adult ? 'foryou-adult.ndjson.gz' : 'foryou.ndjson.gz');
