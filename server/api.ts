import crypto from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import type {
  ImageQuality,
  IndexStartPayload,
  IndexedImage,
  IndexStatusResponse,
  SearchResponse,
  SourceStat,
  WebCrawlOptions,
  WebImage,
  WebSourceId,
} from '../src/types';
import { crawler } from './crawler';
import { adultCrawler, bulkCrawler } from './bulk';
import { adultIndex, indexStore } from './indexStore';
import { fetchAnyImage, fetchProxiedImage, getProxyCacheStats, liveImageWork, prefetchImages, setAnyHostPolicy, tileShape } from './proxy';
import { imageKey } from '../src/lib/dedupe';
import { FULL_WIDTH, GRID_WIDTH, fullOrigin, gridOrigin } from '../src/lib/gridImage';
import { looksMatureText } from '../src/lib/webCrawl';
import { forbiddenAdult } from '../src/lib/minors';
import { tagContent } from '../src/lib/contentTags';
import { startSweep, sweepIfRulesChanged, sweepStatus } from './contentSweep';
import { hit, ruleOn } from './rules';
import { handleAdminApi, noteSourceOutcomes } from './admin';
import { handleCanvasApi } from './canvasApi';
import { itemBlocked, urlBlocked } from './adminSettings';
import { enabledSourceIds, getSourceInfos, interleave, runSources, wikiLegacyStreams } from './sources';
import { handleStream, signStream, streamState } from './stream';
import { analyze as analyzeQuality } from './quality';
import { TOPICS, topicFor } from '../src/lib/categories';
import { answersFor, answersIfAny } from './answers';
import { gate, identityKeys } from './relevance';
import { parseQuery, rerank } from './rerank';
import { inGroup, sourceGroup, type SourceGroupId } from '../src/lib/sourceGroups';
import { featuresOf, likeInPool } from './foryou';
import { adultPool, feedPool, handleForYou, homePool, startPool } from './foryouApi';
import { appStore, lookFor, PLATFORMS, startApps, UI_INTENT, uiWords, type AppEntry } from './apps';
import { handleMcp } from './mcp';
import { handlePens } from './pens';
import { readableTag, relatedTerms, safeSuggestion } from './suggest';

const webHost = (it: WebImage) => (it.source === 'web' ? (it.sourceName || '').toLowerCase().replace(/^www\./, '') : undefined);
import { webCrawler } from './webCrawler';
import { withDeadline } from './util';
import { LikeSession } from './similar';
import { PublicStoreError, publicStore } from './publicStore';

type Next = (err?: unknown) => void;

interface SearchCacheEntry {
  at: number;
  response: SearchResponse;
  ttl?: number;
}

const searchCache = new Map<string, SearchCacheEntry>();
/** the index half of a page, shared by its quick (`fast`) and full requests that arrive together */
const indexHalfCache = new Map<string, { at: number; rows: IndexedImage[] }>();
const inflight = new Map<string, Promise<SearchResponse>>();
const SEARCH_TTL = 10 * 60 * 1000;
/** federated search answers within this budget; slower sources land in the index */
const SEARCH_DEADLINE_MS = Number(process.env.SEARCH_DEADLINE_MS || 2500);
/** The most a page waits for the index's half (it keeps working, and the next ask gets it). */
const INDEX_DEADLINE_MS = Number(process.env.INDEX_DEADLINE_MS || 2000);
const indexHalfInflight = new Map<string, Promise<IndexedImage[]>>();
const SEARCH_CACHE_MAX = 140;

function getSearch(key: string): SearchResponse | undefined {
  const entry = searchCache.get(key);
  if (!entry) return undefined;
  if (Date.now() - entry.at > (entry.ttl ?? SEARCH_TTL)) {
    searchCache.delete(key);
    return undefined;
  }
  return entry.response;
}

function putSearch(key: string, response: SearchResponse, ttl?: number) {
  searchCache.set(key, { at: Date.now(), response, ttl });
  while (searchCache.size > SEARCH_CACHE_MAX) {
    const oldest = searchCache.keys().next().value as string | undefined;
    if (!oldest) break;
    searchCache.delete(oldest);
  }
}

/* ---------------- event-loop lag ---------------- */

/**
 * How long a ready callback waited for the main thread over the last second (95th
 * percentile, ms). Every request is a callback: this is the delay a visitor feels on
 * top of the work itself. Background jobs back off while it's high.
 */
const loopDelay = monitorEventLoopDelay({ resolution: 10 });
loopDelay.enable();
let lagP95 = 0;
setInterval(() => {
  lagP95 = Math.round(loopDelay.percentile(95) / 1e6);
  loopDelay.reset();
}, 1000).unref();
export const loopLag = () => lagP95;

/* ---------------- background quality probe ---------------- */

/**
 * Probe results are written in batches, by the index's writer thread (a commit per
 * picture on this thread, dozens a second when the probe catches up, was a large share
 * of the API's time).
 */
const applyQueue: [string, ImageQuality | null][] = [];
/** probed, not yet written: the queue mustn't hand these out again meanwhile */
const applyPending = new Set<string>();
let applyTimer: NodeJS.Timeout | null = null;
let applying = false;
function queueQuality(id: string, q: ImageQuality | null) {
  applyQueue.push([id, q]);
  applyPending.add(id);
  applyTimer ??= setTimeout(flushQuality, 250);
}
async function flushQuality() {
  applyTimer = null;
  if (applying) return;
  applying = true;
  const batch = applyQueue.splice(0, 200);
  try {
    await indexStore.applyQualityMany(batch);
  } catch (err) {
    console.error('[quality] batch failed', err);
  } finally {
    for (const [id] of batch) applyPending.delete(id);
    applying = false;
    if (applyQueue.length) applyTimer ??= setTimeout(flushQuality, 50);
  }
}

let qualityStarted = false;
const qualityState = { running: false, done: 0, failed: 0, lastAt: 0 };

/**
 * Probes indexed images forever, at a polite pace: CONCURRENCY lanes, never two
 * requests to one host at once, a short gap per host. Items shown in feeds are
 * flagged by search() and go first (see indexStore.prioritize).
 */
function startQualityWorker() {
  if (qualityStarted || process.env.OPENCHAN_QUALITY === '0') return;
  qualityStarted = true;
  const CONCURRENCY = Math.min(Math.max(Number(process.env.OPENCHAN_PROBE_CONCURRENCY) || 28, 1), 40);
  const HOST_GAP = 350;
  // big image CDNs take a few requests at once; everyone else gets one at a time
  const CDN = /(^|\.)(staticflickr\.com|cloudfront\.net|are\.na|archive\.org|wikimedia\.org|europeana\.eu|artic\.edu|clevelandart\.org|vam\.ac\.uk|wellcomecollection\.org|nasa\.gov|wallhaven\.cc|bsky\.app|cdn\.bsky\.app|metmuseum\.org)$/;
  const hostCap = (h: string) => (CDN.test(h) ? 6 : 2);
  const busyHosts = new Map<string, number>();
  const hostFreeAt = new Map<string, number>();
  // a host that keeps failing (403s, timeouts) rests for a while instead of tying up lanes
  const hostFails = new Map<string, number>();
  const inFlight = new Set<string>();
  let queue: IndexedImage[] = [];
  const hostOf = (it: IndexedImage) => {
    try {
      return new URL(it.fullUrl || it.thumbUrl).hostname;
    } catch {
      return '';
    }
  };
  let refilledAt = 0;
  let refilling = false;
  const take = (): IndexedImage | undefined => {
    // refilling reads and parses 400 records: when the backlog is thin (or its hosts are
    // resting) every lane asked for it on every turn, several times a second
    const now0 = Date.now();
    if (!refilling && queue.length < CONCURRENCY * 2 && now0 - refilledAt > (queue.length ? 5000 : 1000)) {
      // read on a reader thread; the lanes carry on with what's queued meanwhile
      refilledAt = now0;
      refilling = true;
      void indexStore
        .nextToProbeAsync(400)
        .then((fresh) => (queue = fresh.filter((it) => !inFlight.has(it.id) && !applyPending.has(it.id))))
        .catch((err) => console.error('[quality] refill failed', err))
        .finally(() => (refilling = false));
    }
    const now = Date.now();
    const i = queue.findIndex((it) => {
      const h = hostOf(it);
      return h && (busyHosts.get(h) ?? 0) < hostCap(h) && (hostFreeAt.get(h) ?? 0) <= now;
    });
    if (i < 0) {
      // every queued host is busy: drop unparseable entries, and resting hosts' pictures
      // (they retry next week), so they don't clog the queue
      queue = queue.filter((it) => {
        const h = hostOf(it);
        if (!h) return false;
        if ((hostFails.get(h) ?? 0) >= 5 && (hostFreeAt.get(h) ?? 0) > now) {
          queueQuality(it.id, null);
          return false;
        }
        return true;
      });
      return undefined;
    }
    return queue.splice(i, 1)[0];
  };
  const lane = async () => {
    for (;;) {
      let it: ReturnType<typeof take>;
      try {
        it = take();
      } catch (err) {
        // a database hiccup mustn't kill the worker (or the process)
        console.error('[quality] take failed', err);
        await new Promise((r) => setTimeout(r, 30_000));
        continue;
      }
      if (!it) {
        await new Promise((r) => setTimeout(r, queue.length ? 250 : 20_000));
        continue;
      }
      // someone is scrolling onto pictures that need resizing: they get the CPU first
      // ...and while visitors' requests are queueing behind the main thread
      while (liveImageWork() > 2 || lagP95 > 80 || applyQueue.length > 60) await new Promise((r) => setTimeout(r, 150 + Math.random() * 150));
      const host = hostOf(it);
      busyHosts.set(host, (busyHosts.get(host) ?? 0) + 1);
      inFlight.add(it.id);
      qualityState.running = true;
      try {
        queueQuality(it.id, await withDeadline(analyzeQuality(it), 60_000, 'probe'));
        qualityState.done++;
        hostFails.delete(host);
      } catch {
        queueQuality(it.id, null);
        qualityState.failed++;
        const f = (hostFails.get(host) ?? 0) + 1;
        hostFails.set(host, f);
        if (hostFails.size > 5000) hostFails.clear();
        if (f === 5) {
          // its queued pictures wait for the weekly retry rather than block the queue
          for (const q of queue) if (hostOf(q) === host) queueQuality(q.id, null);
          queue = queue.filter((q) => hostOf(q) !== host);
        }
      } finally {
        const left = (busyHosts.get(host) ?? 1) - 1;
        if (left > 0) busyHosts.set(host, left);
        else busyHosts.delete(host);
        inFlight.delete(it.id);
        const fails = hostFails.get(host) ?? 0;
        hostFreeAt.set(host, Date.now() + (fails >= 5 ? 10 * 60_000 : hostCap(host) > 1 ? 60 : HOST_GAP));
        if (hostFreeAt.size > 5000) hostFreeAt.clear();
        qualityState.lastAt = Date.now();
      }
    }
  };
  setTimeout(() => {
    for (let i = 0; i < CONCURRENCY; i++) void lane();
    // a bulk crawl that was running before a restart carries on
    bulkCrawler.resume();
    adultCrawler.resume();
    // stored pictures judged again when the content rules changed since the last run
    sweepIfRulesChanged();
    // one-time repair: near-duplicate links made with a broken bit count (fixed in 2026-12)
    if (!indexStore.getMeta('dupeFix1')) {
      const t0 = Date.now();
      void indexStore
        .rebuildDupes()
        .then((n) => indexStore.setMeta('dupeFix1', { at: Date.now(), ms: Date.now() - t0, dupes: n }))
        .catch((err) => console.error('[index] duplicate repair failed', err));
    }
  }, 5_000);
}

/** Topic chips in the web app; prewarmed so they open instantly for everyone. */
const WARM_TOPICS = [
  'web design', 'ui', 'typography', 'posters', 'branding', 'packaging', 'fashion', 'streetwear', 'interiors',
  'architecture', 'illustration', 'photography', '3d', 'textures', 'color', 'art', 'film', 'nature', 'space', 'vintage', 'dark',
];
const WARM_SET = new Set(WARM_TOPICS);
const WARM_TTL = 35 * 60 * 1000;
let prewarmStarted = false;

function startPrewarm() {
  if (prewarmStarted || process.env.OPENCHAN_PREWARM === '0') return;
  prewarmStarted = true;
  let i = 0;
  const tick = async () => {
    const topic = WARM_TOPICS[i++ % WARM_TOPICS.length];
    // the app hides AI images by default, so that's the variant to keep warm
    const key = `${topic}::1::0::0::noai`;
    const entry = searchCache.get(key);
    // refresh when missing or older than ~25 min; nobody waits, so allow slow sources
    if (!entry || Date.now() - entry.at > 25 * 60 * 1000) {
      searchCache.delete(key);
      const r = await search(topic, 1, false, false, 9000, true).catch(() => null);
      // the topic chips are the most-visited pages: keep their pictures cached too
      if (r) warmResultImages(r.results);
    }
  };
  setTimeout(function loop() {
    void tick().finally(() => setTimeout(loop, 20_000));
  }, 8_000);
}

/** Designer filters, applied in the index (SQL) and to live results that carry the data. */
export interface Filters {
  color?: string;
  shape?: 'portrait' | 'landscape' | 'square';
  hd?: boolean;
  kind?: 'photo' | 'graphic';
  /** the viewer turned Videos on (GIFs always come) */
  video?: boolean;
  /** one group of sources only (src/lib/sourceGroups.ts) */
  from?: SourceGroupId;
  /** best match first (the default), newest added first, or biggest first */
  sort?: 'new' | 'large';
}

export const FILTER_COLOURS = ['red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'pink', 'brown', 'black', 'white', 'grey', 'monochrome'];

export function parseFilters(sp: URLSearchParams): Filters {
  const f: Filters = {};
  const color = (sp.get('color') || '').toLowerCase();
  if (FILTER_COLOURS.includes(color)) f.color = color;
  const shape = sp.get('shape');
  if (shape === 'portrait' || shape === 'landscape' || shape === 'square') f.shape = shape;
  if (sp.get('hd') === '1') f.hd = true;
  const kind = sp.get('kind');
  if (kind === 'photo' || kind === 'graphic') f.kind = kind;
  if (sp.get('video') === '1') f.video = true;
  const from = sourceGroup(sp.get('from'));
  if (from) f.from = from.id;
  const sort = sp.get('sort');
  if (sort === 'new' || sort === 'large') f.sort = sort;
  return f;
}

const filterKey = (f: Filters) => {
  const parts = [f.color, f.shape, f.hd ? 'hd' : '', f.kind, f.from ? `from:${f.from}` : '', f.sort ? `sort:${f.sort}` : ''].filter(Boolean);
  return parts.length ? `::f=${parts.join('|')}` : '';
};

const indexFilters = (f: Filters) => ({
  orientation: f.shape,
  minDim: f.hd ? 1600 : undefined,
  allTags: [f.color, f.kind].filter((x): x is string => !!x),
  sources: f.from ? [...(sourceGroup(f.from)?.sources ?? [])] : undefined,
});

export function passesFilters(it: WebImage, f: Filters): boolean {
  if (f.from && !inGroup(f.from, it.source)) return false;
  const w = Number(it.width) || 0;
  const h = Number(it.height) || 0;
  if ((f.hd || f.shape) && !(w && h)) return false;
  if (f.hd && Math.max(w, h) < 1600) return false;
  if (f.shape) {
    const a = w / h;
    if (f.shape === 'portrait' && !(a < 0.92)) return false;
    if (f.shape === 'landscape' && !(a > 1.08)) return false;
    if (f.shape === 'square' && (a < 0.92 || a > 1.08)) return false;
  }
  if (f.color || f.kind) {
    // colour and kind come from the quality probe: unprobed live items can't prove it
    const tags = (it as IndexedImage).quality?.tags;
    if (!tags) return false;
    if (f.color && !tags.includes(f.color)) return false;
    if (f.kind && !tags.includes(f.kind)) return false;
  }
  return true;
}

/** Alternate two ranked lists (live first) so neither crowds the other out. */
const PAGE_FROM_INDEX = 120;

/** Free-text matches from the index: every word first, then pictures that share most of them. */
/**
 * Free-text matches from the index, read as one list that pages cleanly:
 * pictures matching every word, then those matching only some. The second
 * half excludes the first in the query itself, so page 3 never repeats page 1.
 */
export async function indexForQuery(query: string, page: number, mature: boolean, hideAi: boolean, filters: Filters, store = indexStore): Promise<IndexedImage[]> {
  const sort = filters.sort === 'new' ? ('newest' as const) : filters.sort === 'large' ? ('largest' as const) : undefined;
  const base = { q: query, mature, hideAi, ...indexFilters(filters), limit: PAGE_FROM_INDEX, ...(sort ? { sort } : {}) };
  const start = (page - 1) * PAGE_FROM_INDEX;
  const exact = await store.searchAsync({ ...base, offset: start });
  const words = query.split(/[^\p{L}\p{N}]+/u).filter((t) => t.length > 1).length;
  // sorted by date or size, pictures that only half match don't belong among those that do
  if (words < 2 || sort || exact.items.length >= PAGE_FROM_INDEX) return exact.items as IndexedImage[];
  // the looser half ranks far more pictures: a slow one mustn't hold up the exact matches
  const loose = await withDeadline(
    store.searchAsync({ ...base, any: true, notAll: true, offset: Math.max(0, start - exact.total), limit: PAGE_FROM_INDEX - exact.items.length }),
    exact.items.length ? 2500 : 20_000,
    'loose matches',
  ).catch(() => ({ items: [] as IndexedImage[] }));
  const ids = new Set(exact.items.map((i) => i.id));
  return [...exact.items, ...loose.items.filter((i) => !ids.has(i.id))] as IndexedImage[];
}

/**
 * Get the page's images into the cache while the browser is still laying out
 * the grid: every tile at the size phones and retina screens ask for, and the
 * viewer image for the first few (the ones people open).
 */
/**
 * Pictures handed out in recent search results: the any-host image mode only
 * fetches those, or ones in the index (see setAnyHostPolicy in proxy.ts).
 */
const recentImageKeys = new Set<string>();
/** results handed out lately, whole: live ones aren't in the index yet when someone asks for more like them */
const recentItems = new Map<string, WebImage>();
function rememberResultImages(results: WebImage[]) {
  for (const it of results) {
    recentItems.delete(it.id);
    recentItems.set(it.id, it);
  }
  while (recentItems.size > 6000) recentItems.delete(recentItems.keys().next().value as string);
  for (const it of results)
    for (const u of [it.thumbUrl, it.fullUrl, it.originalUrl]) {
      const k = imageKey(u);
      if (!k) continue;
      recentImageKeys.delete(k);
      recentImageKeys.add(k);
    }
  while (recentImageKeys.size > 200_000) recentImageKeys.delete(recentImageKeys.values().next().value as string);
}
setAnyHostPolicy((url) => {
  const k = imageKey(url);
  return !!k && (recentImageKeys.has(k) || indexStore.knowsImage(url) || adultIndex.knowsImage(url));
});

/** a page served again from the cache was warmed the first time: don't queue 244 jobs per hit */
const warmedPages = new WeakMap<object, number>();
function warmResultImages(results: WebImage[], page?: object) {
  rememberResultImages(results);
  if (page) {
    const at = warmedPages.get(page);
    if (at && Date.now() - at < 10 * 60_000) return;
    warmedPages.set(page, Date.now());
  }
  const jobs: { url: string; any: boolean; width: number }[] = [];
  results.slice(0, 30).forEach((it) => jobs.push({ ...gridOrigin(it), width: GRID_WIDTH }));
  results.slice(0, 4).forEach((it) => jobs.push({ ...fullOrigin(it), width: FULL_WIDTH }));
  results.slice(30, 240).forEach((it) => jobs.push({ ...gridOrigin(it), width: GRID_WIDTH }));
  prefetchImages(jobs);
}

/** An app as the lists show it: its first few screens. */
const appCard = (a: AppEntry) => ({ id: a.id, platform: a.platform, name: a.name, maker: a.maker, genre: a.genre, icon: a.icon, shots: a.shots.filter((s) => !s.pad).concat(a.shots.filter((s) => s.pad)).slice(0, 5), screens: a.shots.length });

const warmApps = (list: AppEntry[]) =>
  prefetchImages(list.flatMap((a) => [...appCard(a).shots.slice(0, 3).map((x) => ({ url: x.s, any: false, width: GRID_WIDTH })), ...(a.icon ? [{ url: a.icon, any: false, width: 160 }] : [])]));
/** The front pages of Apps stay ready, a list every half minute. */
let warmTurn = 0;
setInterval(() => {
  if (!appStore.size || lagP95 > 80) return;
  const p = [undefined, ...PLATFORMS.map((x) => x.id)];
  const n = warmTurn++;
  warmApps(appStore.search({ platform: p[n % p.length], limit: 24, offset: 24 * (Math.floor(n / p.length) % 3) }).apps);
}, 30_000).unref();

/** Searches about interfaces, or for an app by name, lead with a row of apps. */
function appsFor(q: string): AppEntry[] {
  if (/^(like|match):/.test(q)) return [];
  const named = appStore.named(q);
  if (named) return [named, ...appStore.search({ platform: named.platform, genre: named.genre, limit: 8 }).apps.filter((a) => a.id !== named.id)].slice(0, 8);
  if (!UI_INTENT.test(q)) return [];
  const w = uiWords(q);
  return appStore.search({ q: w, limit: 10 }).apps;
}

/** What the web app reads of a search result (web/src/api.ts webPin), and nothing else. */
function slimResult(it: WebImage) {
  const q = (it as IndexedImage).quality;
  const legacy = it.media === 'video' && !it.streamAlts && it.streamUrl ? wikiLegacyStreams(it.streamUrl) : null;
  // (indexed when a model's preview was still said to be square)
  if (it.source === 'polyhaven' && /\(model\)$/.test(it.title)) it = { ...it, width: q?.width, height: q?.height };
  if (legacy) it = { ...it, streamType: legacy.type, streamHeight: 360, streamAlts: legacy.alts };
  // its source doesn't say how big it is: at least its shape, from the tile already made
  const shape = !it.width && !q?.width ? tileShape(gridOrigin(it).url) : undefined;
  return {
    id: it.id,
    source: it.source,
    sourceName: it.sourceName,
    title: it.title,
    pageUrl: it.pageUrl,
    thumbUrl: it.thumbUrl,
    fullUrl: it.fullUrl,
    originalUrl: it.originalUrl,
    width: it.width,
    height: it.height,
    ratio: shape ? Math.round((shape[0] / shape[1]) * 1000) / 1000 : undefined,
    creator: it.creator || undefined,
    tags: it.tags?.length ? it.tags.slice(0, 16) : undefined,
    mature: it.mature || undefined,
    warning: it.warning || undefined,
    ai: it.ai,
    media: it.media,
    // the stream relay plays only what openchan handed out: the signature proves it
    streamUrl: it.streamUrl,
    streamSig: it.streamUrl ? signStream(it.streamUrl) : undefined,
    streamType: it.streamType,
    streamH: it.streamHeight,
    // other copies (sizes, formats) the player can fall back or switch to, each signed
    streamAlts: it.streamUrl && it.streamAlts?.length
      ? it.streamAlts.slice(0, 6).map((a) => ({ url: a.url, sig: signStream(a.url), type: a.type, h: a.height }))
      : undefined,
    duration: it.duration,
    quality: q ? { score: q.score, tier: q.tier, dominant: q.dominant, width: q.width, height: q.height, dhash: q.dhash } : undefined,
  };
}

/** Into the index on its writer thread (a page at once on this thread held requests ~0.2 s). */
function addInSlices(items: WebImage[], query: string, page: number) {
  // 4chan's files vanish with their thread (days): they'd fill the index with dead links
  const keep = items.filter((i) => i.source !== 'fourchan');
  return keep.length ? indexStore.addMany(keep, query, page).catch(() => 0) : Promise.resolve(0);
}

/** Open "more like this" pages: each keeps its place, so page 12 follows from page 11. */
const likeSessions = new Map<string, { s: LikeSession; seed: WebImage; at: number }>();
const topicWords = new Set(TOPICS.flatMap((t) => [...t.tags, ...t.terms.filter((x) => !x.includes(' '))]));
async function moreLike(id: string, page: number, mature: boolean, hideAi: boolean, ms: number) {
  const key = `${id}|${mature ? 1 : 0}${hideAi ? 1 : 0}`;
  let open = likeSessions.get(key);
  if (!open || Date.now() - open.s.at > 45 * 60_000) {
    const seed: WebImage | undefined = indexStore.get(id) ?? (mature ? adultIndex.get(id) : undefined) ?? recentItems.get(id);
    if (!seed || (seed.mature && !mature)) return null;
    // an adult picture's likes are mostly in the adult index; everything else's never are
    const stores = seed.mature ? [adultIndex, indexStore] : [indexStore];
    const both = async (ask: (x: typeof indexStore) => Promise<{ items: IndexedImage[] }>) => ({ items: (await Promise.all(stores.map((x) => ask(x).catch(() => ({ items: [] as IndexedImage[] }))))).flatMap((r) => r.items) });
    const base = { mature, hideAi, quick: true };
    open = {
      seed,
      at: Date.now(),
      s: new LikeSession(
        seed,
        {
          total: () => stores[0].size,
          freq: (w) => stores[0].docFreqAsync(w),
          search: (p) => both((x) => x.searchAsync({ ...base, ...p })),
          loose: (x, offset) => both((st) => st.similarAsync(x, { ...base, limit: 110, offset })),
          atHand: (it) => likeInPool(seed.mature ? [homePool, adultPool] : [homePool], [it], () => true, 150),
          known: (w) => topicWords.has(w),
          keys: identityKeys,
        },
        (it) => (mature || !it.mature) && !(hideAi && (it.ai === 'ai' || it.ai === 'likely')) && !(it.mature && forbiddenAdult(it)),
      ),
    };
  }
  open.at = Date.now();
  likeSessions.delete(key);
  likeSessions.set(key, open);
  while (likeSessions.size > 120) likeSessions.delete(likeSessions.keys().next().value as string);
  const r = await open.s.page(page, ms);
  // the next page is worked out while this one is being looked at
  if (page > 1 || r.items.length) setImmediate(() => open!.s.ahead());
  return { ...r, seed: open.seed, terms: open.s.terms };
}

/** live pictures of the searches running right now, source by source (the quick half borrows them) */
const liveSoFar = new Map<string, Awaited<ReturnType<typeof runSources>>>();
/** how many of them make a page worth showing early */
const EARLY_ENOUGH = 16;

/** "more like this" answers that came too late for their page */
const likeLate = new Map<string, Awaited<ReturnType<typeof indexStore.similarAsync>>>();

async function search(
  query: string,
  page: number,
  mature: boolean,
  indexOnly: boolean,
  deadlineMs = SEARCH_DEADLINE_MS,
  hideAi = false,
  filters: Filters = {},
  /** index half only (no live sources): the app paints this first, then appends the full page */
  fast = false,
): Promise<SearchResponse> {
  const norm = query.toLowerCase().replace(/\s+/g, ' ');
  const keyFor = (p: number, idx = indexOnly) =>
    `${norm}::${p}::${mature ? 1 : 0}::${idx ? 1 : 0}${hideAi ? '::noai' : ''}${filterKey(filters)}${filters.video ? '::video' : ''}`;
  // clips only for those who turned Videos on; GIFs for everyone
  const motion = <T extends WebImage>(items: T[]) => (filters.video ? items : items.filter((i) => i.media !== 'video'));
  const key = keyFor(page) + (fast ? '::fast' : '');
  // a finished full page is better than the fast half
  if (fast) {
    const full = getSearch(keyFor(page));
    if (full) return full;
  }
  const cached = getSearch(key);
  if (cached) return cached;
  const pending = inflight.get(key);
  if (pending) return pending;

  const job = (async (): Promise<SearchResponse> => {
    // "More like this": like:<item id>
    if (query.startsWith('like:')) {
      // one picture: a page that goes on for as long as it's read (server/similar.ts)
      const one = query.slice(5).trim();
      if (!/\s/.test(one) && !filterKey(filters)) {
        const found = await moreLike(one, page, mature, hideAi, fast ? 250 : 2200);
        if (found) {
          const kept = motion(serveFilter(gate(found.items, { query: '', hideAi, keepOrder: true }).kept, mature)).map((i) => ({ ...i, indexed: true }));
          const response: SearchResponse = {
            query, page, results: kept, sources: [], indexedCount: kept.length, mature, terms: found.terms,
            // the picture itself heads its page: like:<id> doubles as the picture's own address
            origin: page === 1 ? serveFilter([found.seed], mature)[0] : undefined,
            partial: found.partial || undefined,
            complete: !found.partial,
            end: found.done || undefined,
          };
          putSearch(key, response, found.partial ? 700 : undefined);
          return response;
        }
      }
      const limit = 60;
      const ids = query.slice(5).split(/\s+/).filter(Boolean).slice(0, 40);
      const stored = ids.map((x) => indexStore.get(x)).filter((x): x is IndexedImage => !!x);
      const seeds: WebImage[] = stored.length ? stored : ids.map((x) => (mature ? adultIndex.get(x) : undefined) ?? recentItems.get(x)).filter((x): x is WebImage => !!x && (mature || !x.mature));
      // the index's answer can take many seconds from a cold disk: it gets four, and the pictures in
      // memory fill in for it. It's kept when it does come, so asking again has the whole page
      const opts = { mature, hideAi, ...indexFilters(filters), limit, offset: (page - 1) * limit };
      // not in the index (yet): its own most telling words are searched instead
      const telling = stored.length ? '' : [...homePool.vector(new Map(seeds.flatMap((x) => [...featuresOf(x)])))].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k]) => k).join(' ');
      const work: ReturnType<typeof indexStore.similarAsync> = telling
        ? indexStore.searchAsync({ ...opts, q: telling, any: true }).then((x) => ({ ...x, items: x.items.filter((i) => !ids.includes(i.id)), terms: telling.split(' ') }))
        : indexStore.similarAsync(query.slice(5), opts);
      const late = likeLate.get(key);
      if (late) likeLate.delete(key);
      const found = late ?? (await withDeadline(work, 4000, 'similar').catch(() => null));
      if (!found) void work.then((x) => x.items.length && (likeLate.set(key, x), likeLate.size > 50 && likeLate.delete(likeLate.keys().next().value!)), () => {});
      const r = found ?? { items: [] as IndexedImage[], total: 0, terms: [] as string[] };
      if (page === 1 && r.items.length < limit && seeds.length) {
        const have = new Set(r.items.map((i) => i.id));
        const fk = !!filterKey(filters);
        r.items = [...r.items, ...likeInPool(mature ? [homePool, adultPool] : [homePool], seeds, (i) => !have.has(i.id) && (mature || !i.mature) && (!fk || passesFilters(i, filters)), limit - r.items.length)];
      }
      // the same serving rules as every other page (blur warnings, 18+, the minors check)
      const kept = motion(serveFilter(gate(r.items, { query: '', hideAi, keepOrder: true }).kept, mature)).map((i) => ({ ...i, indexed: true }));
      // the picture itself heads its page: like:<id> doubles as the picture's own address
      const self = page === 1 && ids.length === 1 ? (seeds[0] as IndexedImage | undefined) : undefined;
      const origin = self ? serveFilter([self], mature)[0] : undefined;
      const response: SearchResponse = { query, page, results: kept, sources: [], indexedCount: kept.length, mature, terms: r.terms, origin, partial: !found || undefined };
      putSearch(key, response, found ? undefined : 3000);
      return response;
    }

    // reverse image search: match:<the picture's 64-bit hash>, worked out in the browser
    if (query.startsWith('match:')) {
      const hex = /^match:([0-9a-f]{16})$/i.exec(query)?.[1]?.toLowerCase();
      const found = hex && page === 1
        ? (await Promise.all([indexStore.byHashAsync(hex, { mature }), mature ? adultIndex.byHashAsync(hex, { mature }).catch(() => []) : []])).flat().sort((a, b) => a.d - b.d)
        : [];
      const results = serveFilter(found.map((x) => x.item), mature).slice(0, 60).map((i) => ({ ...i, indexed: true }));
      const response: SearchResponse = { query, page, results, sources: [], indexedCount: results.length, mature };
      putSearch(key, response, 5 * 60_000);
      return response;
    }

    // the search box's own syntax: -word rules a word out, "a phrase" in quotes (server/rerank.ts)
    const pq = parseQuery(query);
    const words = pq.text || query;
    const ruled = { exclude: pq.exclude, phrases: pq.phrases };

    if (indexOnly) {
      const limit = 48;
      const local = await indexStore.searchAsync({
        q: words,
        mature,
        hideAi,
        ...indexFilters(filters),
        limit,
        offset: (page - 1) * limit,
      });
      const response: SearchResponse = {
        query,
        page,
        results: motion(gate(local.items, { query: '', keepOrder: true, ...ruled }).kept),
        sources: [],
        indexedCount: local.items.length,
        mature,
      };
      putSearch(key, response);
      return response;
    }

    let partial = false;
    const topic = topicFor(words);
    // colour and photo/graphic come from our own quality check: live pictures can't pass those
    // filters, so waiting for them would only delay the page; nor do they say when a picture was added
    const liveCanPass = !filters.color && !filters.kind && filters.sort !== 'new';
    // the index's half starts now, alongside the live sources; the quick half and the full page
    // ask the same of it, so it's worked out once (and remembered for a minute)
    const t0 = Date.now();
    const rawKey = keyFor(page, false);
    const memo = indexHalfCache.get(rawKey);
    const indexHalf: Promise<IndexedImage[]> = (() => {
      if (memo && Date.now() - memo.at < 60_000) return Promise.resolve(memo.rows);
      const remember = (rows: IndexedImage[]) => {
        indexHalfCache.set(rawKey, { at: Date.now(), rows });
        while (indexHalfCache.size > 60) indexHalfCache.delete(indexHalfCache.keys().next().value as string);
      };
      // the quick half and the full page asking at once share one computation
      let work = indexHalfInflight.get(rawKey);
      if (!work) {
        work = (async () => {
          let raw: IndexedImage[];
          // sorted by date or size, a topic is searched by its words (its own list is in quality order)
          raw = topic && filters.sort
            ? await indexForQuery(topic.query ?? topic.id, page, mature, hideAi, filters)
            : topic
            ? (await indexStore.searchAsync({
                tag: topic.id,
                mature,
                hideAi,
                ...indexFilters(filters),
                minQuality: 55,
                sort: 'quality',
                limit: PAGE_FROM_INDEX,
                offset: (page - 1) * PAGE_FROM_INDEX,
              })).items
            : await indexForQuery(words, page, mature, hideAi, filters);
          // a topic whose pictures aren't (all) tagged yet: find them by its words too. Topics with
          // their own index words always get half their page that way; others only when tags run short
          if (topic && filters.sort) return raw;
          if (topic?.indexWords) raw = raw.slice(0, PAGE_FROM_INDEX / 2);
          if (topic && raw.length < PAGE_FROM_INDEX / 2 + (topic.indexWords ? 1 : 0)) {
            // a few distinctive words, not every term: an OR over very common words would scan half the index
            const words = topic.indexWords ?? [topic.query ?? topic.id, ...topic.terms.filter((t) => !t.includes(' ')).slice(0, 5)].join(' ');
            const more = (await indexStore.searchAsync({
              q: words,
              any: true,
              mature,
              hideAi,
              ...indexFilters(filters),
              // most pictures aren't quality-checked yet: rank checked ones first rather than requiring it
              sort: 'quality',
              limit: PAGE_FROM_INDEX - raw.length,
              offset: (page - 1) * (topic.indexWords ? PAGE_FROM_INDEX / 2 : PAGE_FROM_INDEX),
            })).items;
            const ids = new Set(raw.map((i) => i.id));
            raw = [...raw, ...more.filter((i) => !ids.has(i.id))];
          }
          return raw;
        })();
        indexHalfInflight.set(rawKey, work);
        void work.then(remember, () => {}).finally(() => indexHalfInflight.delete(rawKey));
      }
      return work;
    })();
    indexHalf.catch(() => {});

    const soFar: Awaited<ReturnType<typeof runSources>> = [];
    if (!fast && liveCanPass) liveSoFar.set(rawKey, soFar);
    const answers = fast || !liveCanPass ? undefined : answersFor(rawKey);
    const outcomes = !answers ? [] : await runSources(words, page, {
      answers,
      onEach: (o) => o.items.length && soFar.push(o),
      mature,
      topic,
      video: !!filters.video,
      // "From": only that group's sources are asked (within a topic's own, when there is one)
      sourceIds: filters.from
        ? (sourceGroup(filters.from)!.sources as readonly string[]).filter((id) => !topic || topic.sources.includes(id as WebSourceId)) as WebSourceId[]
        : undefined,
      // keep search snappy: answer with what arrived; stragglers feed the index
      deadline: deadlineMs,
      // most sources in and a full page to show: go (a background refresh waits for everyone)
      enough: deadlineMs <= SEARCH_DEADLINE_MS ? { share: 0.6, items: 100, after: 1100 } : undefined,
      onLate: (late) => void addInSlices(late.items, words, page),
    }).finally(() => liveSoFar.get(rawKey) === soFar && liveSoFar.delete(rawKey));
    const missed = outcomes.filter((o) => o.error === 'still loading').map((o) => o.id);
    answers?.sentWithout(missed);
    partial = missed.length > 0;
    noteSourceOutcomes(outcomes.map((o) => ({ id: o.id, ms: o.ms, count: o.items.length, error: o.error })));
    const live = interleave(outcomes);
    // what the page before went out without has usually arrived by now: it goes on this one
    const late = answers && page > 1 ? answersIfAny(keyFor(page - 1, false))?.late() ?? [] : [];
    const sources: SourceStat[] = outcomes.map((o) => ({
      id: o.id,
      label: o.label,
      count: o.items.length,
      total: o.total,
      ms: o.ms,
      error: o.error,
    }));

    // Index everything we just fetched so future searches can fall back on it,
    // after the answer has gone out (the page doesn't need it)
    setImmediate(() => void addInSlices(live, words, page));

    // anything already sent on earlier pages of this query (several sources ignore paging)
    const sent = new Set<string>();
    for (let p = 1; p < page; p++) {
      for (const it of searchCache.get(keyFor(p, false))?.response.results ?? []) identityKeys(it).forEach((k) => sent.add(k));
    }
    const unseen = (it: WebImage) => !identityKeys(it).some((k) => sent.has(k));
    const anyFilter = !!filterKey(filters);

    // relevance + quality bar (see server/relevance.ts)
    const gated = gate(late.length ? interleave([...outcomes, ...late]) : live, { topic, query: words, hideAi, keepOrder: true, ...ruled });
    let fresh = gated.kept.filter((it) => unseen(it) && (!anyFilter || passesFilters(it, filters)));

    // the local index (a million crawled pictures, probed for quality) is searched alongside
    let local: WebImage[] = [];
    try {
      // a cold index (its pages not in memory yet) can take seconds: the page goes out with the
      // live half rather than wait, and the index half is ready for the next ask
      // (with a colour filter the index is all there is: an empty page would be a lie, so it waits)
      // (the quick half is only worth sending quickly: past 700 ms the app may as well take the full page)
      const raw = await withDeadline(indexHalf, Math.max(300, t0 + (!liveCanPass ? 9000 : fast ? 700 : INDEX_DEADLINE_MS + 500) - Date.now()), 'index').catch(() => {
        partial = true;
        return [] as IndexedImage[];
      });
      const liveKeys = new Set(fresh.flatMap((i) => identityKeys(i)));
      local = gate(
        raw.filter((i) => unseen(i) && !identityKeys(i).some((k) => liveKeys.has(k)) && (identityKeys(i).forEach((k) => liveKeys.add(k)), true)),
        { topic, query: words, hideAi, keepOrder: true, ...ruled },
      ).kept.map((i) => ({ ...i, indexed: true }));
    } catch {
      // ignore index errors
    }
    // the quick half with a cold index: the full page is being put together at the same moment,
    // so what its first sources brought goes out now instead of nothing
    if (fast && !local.length && partial) {
      for (;;) {
        const early = interleave([...(liveSoFar.get(rawKey) ?? [])]);
        fresh = gate(early, { topic, query: words, hideAi, keepOrder: true, ...ruled }).kept.filter((it) => unseen(it) && (!anyFilter || passesFilters(it, filters)));
        if (fresh.length >= EARLY_ENOUGH || Date.now() - t0 > 1100 || !liveSoFar.has(rawKey)) break;
        await new Promise((r) => setTimeout(r, 60));
      }
      if (fresh.length < EARLY_ENOUGH) fresh = [];
    }

    // 18+ on: the separate adult index joins the page (never otherwise)
    if (mature) {
      try {
        const adultRaw = await withDeadline(
          topic
            ? adultIndex.searchAsync({ tag: topic.id, mature: true, hideAi, ...indexFilters(filters), limit: 60, offset: (page - 1) * 60 }).then((r) => r.items)
            : indexForQuery(words, page, true, hideAi, filters, adultIndex).then((r) => r.slice(0, 60)),
          INDEX_DEADLINE_MS,
          'adult index',
        ).catch(() => {
          partial = true;
          return [] as IndexedImage[];
        });
        const have = new Set([...fresh, ...local].flatMap((i) => identityKeys(i)));
        const adult = gate(
          adultRaw.filter((i) => !identityKeys(i).some((k) => have.has(k)) && !forbiddenAdult(i)),
          { topic, query: words, hideAi, keepOrder: true, ...ruled },
        ).kept.map((i) => ({ ...i, indexed: true }));
        local = [...local, ...adult];
      } catch {
        /* the adult index is optional */
      }
    }

    // keep first paint light: a page is at most 240 images
    // one ordering for live and indexed alike: on-query first, good pictures first, spread out
    // a last check at serving time: the classifier improves, and older index rows keep their old verdict
    const safe = motion(serveFilter([...fresh, ...local], mature));
    const edge = (it: WebImage) => {
      const q = (it as IndexedImage).quality;
      return (q?.width || Number(it.width) || 0) * (q?.height || Number(it.height) || 0);
    };
    const results: WebImage[] = (
      filters.sort === 'new' ? safe
      : filters.sort === 'large' ? [...safe].sort((a, b) => edge(b) - edge(a))
      : rerank(safe, { query: topic ? '' : words, topic, hostOf: webHost })
    ).slice(0, 240);
    // the topics' finds join the home feed's pool (after the answer has gone out). Nobody's own
    // searches do: they'd show up on other people's home pages
    if (topic && !filters.sort) setImmediate(() => feedPool(results.slice(0, 120)));
    const indexedCount = results.filter((r) => (r as { indexed?: boolean }).indexed).length;

    const response: SearchResponse = {
      query,
      page,
      topic: topic?.id,
      filtered: gated.dropped,
      results,
      related: page === 1 && !topic ? relatedTerms(results, words) : undefined,
      sources,
      indexedCount,
      mature,
      // with a colour or photo/graphic filter there are no live sources to wait for
      complete: !fast || !liveCanPass,
      // something was still being looked up: a page that came out short is worth asking for again
      partial: partial || undefined,
    };
    try {
      indexStore.prioritize(results.filter((r) => !(r as IndexedImage).quality).slice(0, 120).map((r) => r.id));
    } catch {
      /* ignore */
    }
    const warm = page === 1 && !mature && !anyFilter && WARM_SET.has(query.toLowerCase().trim());
    putSearch(key, response, warm ? WARM_TTL : partial ? (results.length < 12 ? 1500 : 45_000) : undefined);
    return response;
  })();
  inflight.set(key, job);
  try {
    return await job;
  } finally {
    inflight.delete(key);
  }
}


/* ------------------------------------------------------------------ */
/* Public board helpers (rate buckets + RSS)                           */
/* ------------------------------------------------------------------ */

const rateBuckets = new Map<string, number[]>();

function clientCell(req: IncomingMessage): string {
  const header = req.headers['x-client-cell'];
  const raw = (Array.isArray(header) ? header[0] : header) || req.socket.remoteAddress || 'local';
  // Never store the raw address: a short, process-local hash is enough for a
  // network-cell bucket and disappears on restart.
  return crypto.createHash('sha256').update(`cell:${raw}`).digest('hex').slice(0, 20);
}

/** Public-write rate bucket per network cell. Returns false when over budget. */
function allowWrite(req: IncomingMessage, budgetPerMinute = 20): boolean {
  const key = clientCell(req);
  const now = Date.now();
  const cutoff = now - 60_000;
  const list = (rateBuckets.get(key) ?? []).filter((t) => t > cutoff);
  if (list.length >= budgetPerMinute) {
    rateBuckets.set(key, list);
    return false;
  }
  list.push(now);
  rateBuckets.set(key, list);
  if (rateBuckets.size > 4000) {
    for (const [k, v] of rateBuckets) {
      if (rateBuckets.size <= 2000) break;
      if (!v.length || v[v.length - 1] <= cutoff) rateBuckets.delete(k);
    }
  }
  return true;
}

function xmlEscape(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function requestOrigin(req: IncomingMessage): string {
  const xfHost = req.headers['x-forwarded-host'];
  const host = (Array.isArray(xfHost) ? xfHost[0] : xfHost) || req.headers.host || 'ochan.app';
  const xfProto = req.headers['x-forwarded-proto'];
  const proto = (Array.isArray(xfProto) ? xfProto[0] : xfProto) || 'https';
  return `${proto}://${host}`;
}

function sendXml(res: ServerResponse, status: number, xml: string) {
  corsHeaders(res);
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/rss+xml; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=30, stale-while-revalidate=60');
  res.end(xml);
}

function modKeyOk(req: IncomingMessage): boolean {
  const expected = process.env.OPENCHAN_MOD_KEY;
  if (!expected) return true;
  const supplied = req.headers['x-mod-key'];
  const value = Array.isArray(supplied) ? supplied[0] : supplied;
  return !!value && value === expected;
}

/* ------------------------------------------------------------------ */
/* HTTP helpers                                                        */
/* ------------------------------------------------------------------ */

function corsHeaders(res: ServerResponse) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type,If-None-Match');
  res.setHeader('Access-Control-Expose-Headers', 'ETag,X-Cache,X-Image-Cache');
}

function sendJson(res: ServerResponse, status: number, payload: unknown) {
  const body = JSON.stringify(payload);
  res.statusCode = status;
  corsHeaders(res);
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  // routes that are safe to cache say so before sending; everything else is no-store
  if (!res.hasHeader('Cache-Control')) res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Length', String(Buffer.byteLength(body)));
  res.end(body);
}

function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    let data = '';
    let size = 0;
    let done = false;
    const finish = (value: Record<string, unknown>) => {
      if (done) return;
      done = true;
      resolve(value);
    };
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > 512_000) {
        finish({});
        req.destroy();
        return;
      }
      data += chunk.toString('utf8');
    });
    req.on('end', () => {
      try {
        finish(data ? (JSON.parse(data) as Record<string, unknown>) : {});
      } catch {
        finish({});
      }
    });
    req.on('error', () => finish({}));
  });
}

function configuredKeys(): { env: string; label: string; configured: boolean }[] {
  const has = (k: string) => !!process.env[k];
  return [
    {
      env: 'OPENVERSE_CLIENT_ID',
      label: 'Openverse OAuth (higher search quota)',
      configured: has('OPENVERSE_CLIENT_ID') && has('OPENVERSE_CLIENT_SECRET'),
    },
    {
      env: 'ARENA_TOKEN',
      label: 'Are.na personal token (faster channel crawl)',
      configured: has('ARENA_TOKEN'),
    },
    {
      env: 'WALLHAVEN_API_KEY',
      label: 'Wallhaven (unlocks 18+ wallpapers)',
      configured: has('WALLHAVEN_API_KEY'),
    },
    {
      env: 'EUROPEANA_API_KEY',
      label: 'Europeana (own key — otherwise shared demo key)',
      configured: has('EUROPEANA_API_KEY'),
    },
    { env: 'PEXELS_API_KEY', label: 'Pexels source', configured: has('PEXELS_API_KEY') },
    {
      env: 'UNSPLASH_ACCESS_KEY',
      label: 'Unsplash source',
      configured: has('UNSPLASH_ACCESS_KEY'),
    },
    { env: 'PIXABAY_API_KEY', label: 'Pixabay source', configured: has('PIXABAY_API_KEY') },
    { env: 'GIPHY_API_KEY', label: 'GIPHY source', configured: has('GIPHY_API_KEY') },
    { env: 'TMDB_API_KEY', label: 'TMDB source', configured: has('TMDB_API_KEY') },
  ];
}

function indexStatus(): IndexStatusResponse {
  return {
    stats: indexStore.stats(),
    crawl: crawler.getState(),
    webCrawl: webCrawler.getState(),
    queries: indexStore.getQueries().slice(0, 60),
    configured: configuredKeys(),
  };
}

/* ------------------------------------------------------------------ */
/* Router                                                              */
/* ------------------------------------------------------------------ */

export async function handleApi(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
  startQualityWorker();
  startPrewarm();
  startPool(loopLag, () => getSourceInfos().filter((x) => x.enabled !== false && x.id !== 'fourchan' && x.id !== 'openchan').map((x) => x.id));
  startApps();
  const rawUrl = req.url || '/';
  // the MCP server for AI assistants (server/mcp.ts)
  if (/^\/mcp\/?(\?|$)/.test(rawUrl)) {
    await handleMcp(req, res, clientCell(req), {
      search: (q, page, mature, sp, hideAi) => search(q, page, mature, false, SEARCH_DEADLINE_MS, hideAi, parseFilters(sp)),
      serve: serveFilter,
      lookup: (id) => indexStore.get(id) ?? adultIndex.get(id),
      image: async (target, any, width) => {
        if (urlBlocked(target)) return { ok: false, message: 'removed' };
        const t = { width, format: 'jpeg' as const, quality: 82 };
        return any ? fetchAnyImage(target, undefined, t, clientCell(req)) : fetchProxiedImage(target, t, clientCell(req));
      },
    });
    return true;
  }
  if (!rawUrl.startsWith('/api/')) return false;

  let url: URL;
  try {
    url = new URL(rawUrl, 'http://localhost');
  } catch {
    sendJson(res, 400, { error: 'Bad request' });
    return true;
  }

  const path = url.pathname;
  const method = (req.method || 'GET').toUpperCase();

  if (method === 'OPTIONS') {
    corsHeaders(res);
    res.statusCode = 204;
    res.setHeader('Access-Control-Max-Age', '86400');
    res.end();
    return true;
  }

  // canvases: moodboards and shared thread canvases (the gate sets x-openchan-admin for admins)
  if (path.startsWith('/api/canvas'))
    if (await handleCanvasApi(req, res, url, { cell: clientCell(req), isAdmin: req.headers['x-openchan-admin'] === '1' })) return true;

  if (path.startsWith('/api/pen'))
    if (await handlePens(req, res, url, { cell: clientCell(req), isAdmin: req.headers['x-openchan-admin'] === '1', readJsonBody })) return true;

  // app screens (server/apps.ts)
  if (path === '/api/apps' || path.startsWith('/api/apps/')) {
    res.setHeader('Cache-Control', 'public, max-age=300');
    const id = decodeURIComponent(path.slice('/api/apps/'.length));
    if (id) {
      const app = appStore.get(id);
      if (!app) res.setHeader('Cache-Control', 'no-store');
      const like = app ? appStore.search({ platform: app.platform, genre: app.genre, limit: 13 }).apps.filter((a) => a.id !== app.id).slice(0, 12) : [];
      if (app) prefetchImages(app.shots.map((x) => ({ url: x.s, any: false, width: GRID_WIDTH })));
      sendJson(res, app ? 200 : 404, app ? { app, like: like.map(appCard) } : { error: 'No such app' });
      return true;
    }
    const sp = url.searchParams;
    const o = {
      q: (sp.get('q') || '').slice(0, 80),
      platform: PLATFORMS.find((p) => p.id === sp.get('platform'))?.id,
      genre: sp.get('genre')?.slice(0, 40) || undefined,
      limit: 24,
      offset: Math.min(Math.max(Number(sp.get('offset')) || 0, 0), 5000),
    };
    let r = appStore.search(o);
    // little here for it: ask Apple's search, and show what comes back
    if (o.q && r.total < 8 && !o.offset) {
      await withDeadline(lookFor(o.q, o.platform), 5000, 'app search').catch(() => {});
      r = appStore.search(o);
    }
    sendJson(res, 200, { apps: r.apps.map(appCard), total: r.total, genres: r.genres, platforms: PLATFORMS });
    // these screens, and the next page's: Apple's image server takes a second or two the first time
    warmApps([...r.apps, ...appStore.search({ ...o, offset: o.offset + o.limit }).apps]);
    return true;
  }

  // admin panel (the gate lets only admins reach /api/admin/*) and the public takedown log
  if (await handleAdminApi(req, res, path, { sendJson, readJsonBody })) return true;

  if (path === '/api/health') {
    sendJson(res, 200, {
      ok: true,
      sources: enabledSourceIds(),
      indexSize: indexStore.size,
      publicBoards: publicStore.listBoards().length,
      loopLagMs: lagP95,
      homePool: homePool.size + adultPool.size,
      homeLooked: homePool.lookedCount,
      homeReady: homePool.readyCount,
      apps: appStore.size,
    });
    return true;
  }

  if (path === '/api/sources') {
    sendJson(res, 200, { sources: getSourceInfos() });
    return true;
  }

  if (path === '/api/search') {
    const qRaw = (url.searchParams.get('q') || '').trim();
    // "like:" a set of pictures carries their ids (a collection's worth); words stay short
    const q = qRaw.slice(0, qRaw.startsWith('like:') ? 2400 : 120);
    const pageRaw = parseInt(url.searchParams.get('page') || '1', 10);
    // more like one picture goes on; a search's pages thin out long before this
    const page = Number.isFinite(pageRaw) ? Math.min(Math.max(pageRaw, 1), q.startsWith('like:') ? 60 : 20) : 1;
    const mature = url.searchParams.get('mature') === '1';
    const indexOnly = url.searchParams.get('indexOnly') === '1';
    if (!q) {
      sendJson(res, 400, { error: 'Missing query' });
      return true;
    }
    try {
      const fast = url.searchParams.get('fast') === '1';
      const hideAi = url.searchParams.get('ai') === 'hide';
      const filters = parseFilters(url.searchParams);
      const found = await search(q, page, mature, indexOnly, SEARCH_DEADLINE_MS, hideAi, filters, fast);
      // a takedown applies at once, even to pages still in the search cache
      const results = found.results.some(itemBlocked) ? found.results.filter((r) => !itemBlocked(r)) : found.results;
      // the app reads a handful of fields per picture: descriptions, licences and probe
      // details were 40% of every page (`full=1` keeps them, for older clients and tools)
      const full = url.searchParams.get('full') === '1';
      const origin = found.origin && !itemBlocked(found.origin) ? (full ? found.origin : slimResult(found.origin)) : undefined;
      // the same for everyone who asks: browsers keep it briefly, the edge Worker for a minute
      // (an empty page may be a source hiccup, so that one is asked again)
      // (nor is an unfinished "more like this" page kept: asked again, it has more)
      if ((results.length > 11 && !(found.partial && q.startsWith('like:'))) || (results.length && !found.partial)) res.setHeader('Cache-Control', 'public, max-age=30');
      const apps = page === 1 ? appsFor(q) : [];
      if (apps.length) warmApps(apps);
      sendJson(res, 200, { ...found, origin, results: full ? results : results.map(slimResult), apps: apps.length ? apps.map(appCard) : undefined });
      warmResultImages(results, found);
      // the quick half went out: the full page starts now, so the app's follow-up request
      // joins it in flight instead of starting from zero
      if (fast && found.complete === false) void search(q, page, mature, indexOnly, SEARCH_DEADLINE_MS, hideAi, filters).catch(() => {});
    } catch (err) {
      sendJson(res, 500, { error: err instanceof Error ? err.message : 'Search failed' });
    }
    return true;
  }

  if (path === '/api/foryou') {
    await handleForYou(req, res, url, {
      sendJson,
      readJsonBody,
      allow: allowWrite,
      serve: serveFilter,
      slim: slimResult,
      passes: (it, sp) => {
        const f = parseFilters(sp);
        return !filterKey(f) || passesFilters(it, f);
      },
      warm: warmResultImages,
      topic: async (mature) => {
        const t = WARM_TOPICS[Math.floor(Math.random() * WARM_TOPICS.length)];
        const r = await search(t, 1, mature, false, SEARCH_DEADLINE_MS, true).catch(() => null);
        return r?.results ?? [];
      },
    });
    return true;
  }

  if (path === '/api/index/status') {
    try {
      sendJson(res, 200, indexStatus());
    } catch (err) {
      sendJson(res, 500, { error: err instanceof Error ? err.message : 'Status failed' });
    }
    return true;
  }

  if (path === '/api/index/quality') {
    sendJson(res, 200, { ...indexStore.qualityStats(), dedupe: indexStore.dedupeStats(), worker: qualityState, proxy: getProxyCacheStats(), stream: streamState() });
    return true;
  }

  if (path === '/api/suggest') {
    const q = (url.searchParams.get('q') || '').slice(0, 60);
    try {
      res.setHeader('Cache-Control', 'public, max-age=300');
      // other people's adult searches are only offered to those who switched 18+ on
      const mature = url.searchParams.get('mature') === '1';
      const suggestions = indexStore.suggest(q, readableTag, 8, mature || !ruleOn('safe-suggestions') ? () => true : safeSuggestion);
      // browsers' search-engine suggestions use the OpenSearch shape: [query, [completions]]
      if (url.searchParams.get('format') === 'opensearch') sendJson(res, 200, [q, suggestions.map((x) => x.q)]);
      else sendJson(res, 200, { q, suggestions });
    } catch {
      sendJson(res, 200, { q, suggestions: [] });
    }
    return true;
  }

  if (path === '/api/index/search') {
    try {
      const q = (url.searchParams.get('q') || '').slice(0, 120);
      const mature = url.searchParams.get('mature') === '1';
      const source = url.searchParams.get('source') || undefined;
      const tag = url.searchParams.get('tag') || undefined;
      const query = url.searchParams.get('query') || undefined;
      const orientationRaw = url.searchParams.get('orientation') || '';
      const orientation =
        orientationRaw === 'landscape' || orientationRaw === 'portrait' || orientationRaw === 'square'
          ? orientationRaw
          : undefined;
      const minDimRaw = parseInt(url.searchParams.get('minDim') || '0', 10);
      const minDim = Number.isFinite(minDimRaw) ? Math.min(Math.max(minDimRaw, 0), 8000) : 0;
      const sortRaw = url.searchParams.get('sort') || '';
      const sort =
        sortRaw === 'newest' || sortRaw === 'largest' || sortRaw === 'quality' ? sortRaw : 'relevance';
      const minQuality = Math.min(Math.max(parseInt(url.searchParams.get('minQuality') || '0', 10) || 0, 0), 100);
      const tier = url.searchParams.get('tier') || undefined;
      const limit = parseInt(url.searchParams.get('limit') || '48', 10);
      const offset = parseInt(url.searchParams.get('offset') || '0', 10);
      const result = indexStore.search({
        q,
        mature,
        source,
        tag,
        query,
        orientation,
        minDim: minDim || undefined,
        minQuality: minQuality || undefined,
        tier,
        sort,
        // deep offsets make SQLite rank every match first: cap both
        limit: Number.isFinite(limit) ? Math.min(Math.max(limit, 1), 200) : 48,
        offset: Number.isFinite(offset) ? Math.min(Math.max(offset, 0), 5000) : 0,
      });
      sendJson(res, 200, { ...result, items: serveFilter(result.items, mature) });
    } catch (err) {
      sendJson(res, 500, { error: err instanceof Error ? err.message : 'Index search failed' });
    }
    return true;
  }

  if (path === '/api/index/start') {
    if (method !== 'POST') {
      sendJson(res, 405, { error: 'Use POST' });
      return true;
    }
    const body = await readJsonBody(req);
    const enabled = new Set(enabledSourceIds());
    const rawSources = Array.isArray(body.sources) ? body.sources : undefined;
    const sources = rawSources
      ? (rawSources.filter((s): s is WebSourceId => typeof s === 'string' && enabled.has(s as WebSourceId)))
      : undefined;
    const payload: IndexStartPayload = {
      channels: Array.isArray(body.channels)
        ? body.channels.filter((x): x is string => typeof x === 'string')
        : undefined,
      queries: Array.isArray(body.queries)
        ? body.queries.filter((x): x is string => typeof x === 'string')
        : undefined,
      pages: typeof body.pages === 'number' ? body.pages : Number(body.pages) || 1,
      mature: body.mature === true,
      sources,
    };
    const result = crawler.start(payload);
    if (!result.ok) {
      sendJson(res, 409, { error: result.message || 'Could not start crawl' });
      return true;
    }
    sendJson(res, 200, { ok: true, message: result.message, status: indexStatus() });
    return true;
  }

  if (path === '/api/index/bulk') {
    if (method === 'GET') {
      sendJson(res, 200, { ...bulkCrawler.getState(), quality: indexStore.qualityStats(), worker: qualityState });
      return true;
    }
    if (method !== 'POST') {
      sendJson(res, 405, { error: 'Use GET or POST' });
      return true;
    }
    const body = (await readJsonBody(req)) as { action?: string; target?: number };
    if (body.action === 'stop') bulkCrawler.stop();
    else {
      const r = bulkCrawler.start({ target: body.target });
      if (!r.ok) {
        sendJson(res, 409, { error: r.message });
        return true;
      }
    }
    sendJson(res, 200, bulkCrawler.getState());
    return true;
  }

  if (path === '/api/index/stop') {
    if (method !== 'POST') {
      sendJson(res, 405, { error: 'Use POST' });
      return true;
    }
    crawler.stop();
    sendJson(res, 200, { ok: true, status: indexStatus() });
    return true;
  }

  if (path === '/api/index/clear') {
    if (method !== 'POST') {
      sendJson(res, 405, { error: 'Use POST' });
      return true;
    }
    if (crawler.getState().running || webCrawler.getState().running || bulkCrawler.getState().running) {
      sendJson(res, 409, { error: 'Stop the crawl before clearing the index' });
      return true;
    }
    indexStore.clear();
    sendJson(res, 200, { ok: true, status: indexStatus() });
    return true;
  }

  if (path === '/api/index/retag') {
    if (method !== 'POST') {
      sendJson(res, 405, { error: 'Use POST' });
      return true;
    }
    startSweep('asked from the index page');
    sendJson(res, 200, { ok: true, sweep: sweepStatus(), status: indexStatus() });
    return true;
  }

  if (path === '/api/web/start') {
    if (method !== 'POST') {
      sendJson(res, 405, { error: 'Use POST' });
      return true;
    }
    const body = await readJsonBody(req);
    const optNum = (v: unknown): number | undefined => {
      if (v === undefined || v === null || v === '') return undefined;
      const n = Number(v);
      return Number.isFinite(n) ? n : undefined;
    };
    const payload: WebCrawlOptions = {
      seeds: Array.isArray(body.seeds)
        ? body.seeds.filter((x): x is string => typeof x === 'string')
        : typeof body.seeds === 'string'
          ? body.seeds.split(/[\s,]+/).filter(Boolean)
          : typeof body.seed === 'string'
            ? [body.seed]
            : [],
      maxPages: optNum(body.maxPages),
      maxDepth: optNum(body.maxDepth),
      maxImages: optNum(body.maxImages),
      workers: optNum(body.workers),
      sameSite: body.sameSite !== false,
      mature: body.mature === true,
      respectRobots: body.respectRobots !== false,
    };
    const result = webCrawler.start(payload);
    if (!result.ok) {
      sendJson(res, 409, { error: result.message || 'Could not start web crawl' });
      return true;
    }
    sendJson(res, 200, { ok: true, message: result.message, status: indexStatus() });
    return true;
  }

  if (path === '/api/web/stop') {
    if (method !== 'POST') {
      sendJson(res, 405, { error: 'Use POST' });
      return true;
    }
    webCrawler.stop();
    sendJson(res, 200, { ok: true, status: indexStatus() });
    return true;
  }

  if (path === '/api/web/status') {
    sendJson(res, 200, { webCrawl: webCrawler.getState() });
    return true;
  }

  if (path === '/api/cache/stats') {
    sendJson(res, 200, getProxyCacheStats());
    return true;
  }

  if (path === '/api/stream') {
    const target = url.searchParams.get('url') || '';
    corsHeaders(res);
    if (urlBlocked(target)) {
      res.statusCode = 410;
      res.setHeader('Cache-Control', 'no-store');
      res.end('Removed');
      return true;
    }
    await handleStream(req, res, url.searchParams, clientCell(req));
    return true;
  }

  if (path === '/api/img') {
    const target = url.searchParams.get('url') || '';
    const any = url.searchParams.get('any') === '1';
    const ref = url.searchParams.get('ref') || undefined;
    const wRaw = parseInt(url.searchParams.get('w') || '', 10);
    const qRaw = parseInt(url.searchParams.get('q') || '', 10);
    const fRaw = (url.searchParams.get('f') || '').toLowerCase();
    const width = Number.isFinite(wRaw) ? Math.min(4096, Math.max(32, wRaw)) : undefined;
    const quality = Number.isFinite(qRaw) ? Math.min(95, Math.max(35, qRaw)) : undefined;
    const format: 'webp' | 'jpeg' | 'png' | 'original' | undefined =
      fRaw === 'webp' || fRaw === 'jpeg' || fRaw === 'png' || fRaw === 'original'
        ? fRaw
        : width
          ? 'webp'
          : undefined;
    const transform = width || quality || format ? { width, quality, format } : undefined;
    // taken down: gone, cached copy or not
    if (urlBlocked(target)) {
      res.statusCode = 410;
      res.setHeader('Cache-Control', 'no-store');
      res.end('Removed');
      return true;
    }
    const cell = clientCell(req);
    const result = any
      ? await fetchAnyImage(target, ref, transform, cell)
      : await fetchProxiedImage(target, transform, cell);
    if (!result.ok) {
      res.statusCode = result.status;
      corsHeaders(res);
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      // a dead link stays dead for a while; a slow one may answer soon (the proxy keeps trying)
      res.setHeader('Cache-Control', result.status === 404 ? 'public, max-age=600' : result.status >= 500 ? 'public, max-age=20' : 'no-store');
      res.end(result.message);
      return true;
    }
    corsHeaders(res);
    res.setHeader('ETag', result.etag);
    res.setHeader('X-Cache', result.cache);
    res.setHeader('X-Image-Cache', result.cache);
    res.setHeader(
      'Cache-Control',
      'public, max-age=31536000, immutable, stale-while-revalidate=604800',
    );
    const inm = req.headers['if-none-match'];
    if (inm && inm.replace(/^W\//, '') === result.etag) {
      res.statusCode = 304;
      res.end();
      return true;
    }
    res.statusCode = 200;
    res.setHeader('Content-Type', result.type);
    res.setHeader('Content-Length', String(result.body.byteLength));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    // an SVG opened on its own is a document: no scripts, no forms, no same-origin powers
    if (result.type === 'image/svg+xml') res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:");
    res.end(result.body);
    return true;
  }


  /* ---------------------------------------------------------------- */
  /* Public anonymous boards + feeds + backup                          */
  /* ---------------------------------------------------------------- */

  if (path === '/api/public/boards') {
    if (method === 'GET') {
      sendJson(res, 200, { boards: publicStore.listBoards() });
      return true;
    }
    if (method === 'POST') {
      if (!allowWrite(req, 10)) {
        sendJson(res, 429, { error: 'Slow down — try again in a minute' });
        return true;
      }
      const body = await readJsonBody(req);
      try {
        const board = publicStore.createBoard({
          id: typeof body.id === 'string' ? body.id : undefined,
          title: typeof body.title === 'string' ? body.title : '',
          blurb: typeof body.blurb === 'string' ? body.blurb : undefined,
          rules: typeof body.rules === 'string' ? body.rules : undefined,
          nsfw: body.nsfw === true,
        });
        sendJson(res, 201, { ok: true, board });
      } catch (err) {
        const status = err instanceof PublicStoreError ? err.status : 400;
        sendJson(res, status, { error: err instanceof Error ? err.message : 'Could not create board' });
      }
      return true;
    }
    sendJson(res, 405, { error: 'Use GET or POST' });
    return true;
  }

  if (path === '/api/public/mod') {
    if (method !== 'POST') {
      sendJson(res, 405, { error: 'Use POST' });
      return true;
    }
    if (!modKeyOk(req)) {
      sendJson(res, 401, { error: 'Moderator key required' });
      return true;
    }
    if (!allowWrite(req, 30)) {
      sendJson(res, 429, { error: 'Slow down — try again in a minute' });
      return true;
    }
    const body = await readJsonBody(req);
    try {
      const result = publicStore.modAction({
        boardId: typeof body.boardId === 'string' ? body.boardId : '',
        postId: typeof body.postId === 'string' ? body.postId : '',
        action:
          body.action === 'remove' || body.action === 'restore' || body.action === 'collapse'
            ? body.action
            : 'remove',
        reason: typeof body.reason === 'string' ? body.reason : '',
      });
      sendJson(res, 200, { ok: true, ...result });
    } catch (err) {
      const status = err instanceof PublicStoreError ? err.status : 400;
      sendJson(res, status, { error: err instanceof Error ? err.message : 'Moderation failed' });
    }
    return true;
  }

  if (path === '/api/public/feed.xml') {
    const origin = requestOrigin(req);
    const items = publicStore
      .latestPostsForFeed(40)
      .map(({ board, post }) => {
        const title = post.subject || `${board.title}${post.threadId ? ' reply' : ' thread'}`;
        const link = post.threadId
          ? `${origin}/#/public/${encodeURIComponent(board.id)}/${encodeURIComponent(post.threadId)}`
          : `${origin}/#/public/${encodeURIComponent(board.id)}/${encodeURIComponent(post.id)}`;
        const desc = `${post.body}${post.imageUrl ? `\n\n${post.imageUrl}` : ''}`;
        return `    <item>
      <title>${xmlEscape(title)}</title>
      <link>${xmlEscape(link)}</link>
      <guid isPermaLink="false">${xmlEscape(post.id)}</guid>
      <pubDate>${new Date(post.createdAt).toUTCString()}</pubDate>
      <description>${xmlEscape(desc)}</description>
    </item>`;
      })
      .join('\n');
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel>
    <title>OpenChan — public boards</title>
    <link>${xmlEscape(origin)}/#/public</link>
    <description>Recent anonymous threads and replies across OpenChan public boards.</description>
${items}
</channel></rss>`;
    sendXml(res, 200, xml);
    return true;
  }

  if (path === '/api/public/post/flag') {
    if (method !== 'POST') {
      sendJson(res, 405, { error: 'Use POST' });
      return true;
    }
    if (!allowWrite(req, 60)) {
      sendJson(res, 429, { error: 'Slow down — try again in a minute' });
      return true;
    }
    const body = await readJsonBody(req);
    try {
      const post = publicStore.flagPost(typeof body.postId === 'string' ? body.postId : '');
      sendJson(res, 200, { ok: true, post });
    } catch (err) {
      const status = err instanceof PublicStoreError ? err.status : 400;
      sendJson(res, status, { error: err instanceof Error ? err.message : 'Could not flag post' });
    }
    return true;
  }

  if (path.startsWith('/api/public/board/')) {
    const rest = path.slice('/api/public/board/'.length).split('/').filter(Boolean);
    if (!rest.length) {
      sendJson(res, 404, { error: 'Board not found' });
      return true;
    }
    let boardId = rest[0];
    try {
      boardId = decodeURIComponent(boardId);
    } catch {
      // keep raw
    }
    if (rest.length === 1 && boardId.endsWith('.json')) boardId = boardId.slice(0, -5);
    if (rest.length === 1 && method === 'GET') {
      const allowMature = url.searchParams.get('mature') === '1';
      const catalog = publicStore.getCatalog(boardId, allowMature);
      if (!catalog) {
        sendJson(res, 404, { error: 'Board not found' });
        return true;
      }
      sendJson(res, 200, catalog);
      return true;
    }
    if (rest.length === 2 && rest[1] === 'feed.xml' && method === 'GET') {
      const catalog = publicStore.getCatalog(boardId, true);
      if (!catalog) {
        sendJson(res, 404, { error: 'Board not found' });
        return true;
      }
      const origin = requestOrigin(req);
      const base = `${origin}/#/public/${encodeURIComponent(boardId)}`;
      const items = catalog.threads
        .slice(0, 40)
        .map((t) => {
          const title = t.subject || `${catalog.board.title} thread`;
          const link = `${base}/${encodeURIComponent(t.id)}`;
          const desc = `${t.body}${t.imageUrl ? `\n\n${t.imageUrl}` : ''}`;
          return `    <item>
      <title>${xmlEscape(title)}</title>
      <link>${xmlEscape(link)}</link>
      <guid isPermaLink="false">${xmlEscape(t.id)}</guid>
      <pubDate>${new Date(t.createdAt).toUTCString()}</pubDate>
      <description>${xmlEscape(desc)}</description>
    </item>`;
        })
        .join('\n');
      const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel>
    <title>OpenChan — ${xmlEscape(catalog.board.title)}</title>
    <link>${xmlEscape(base)}</link>
    <description>${xmlEscape(catalog.board.blurb)}</description>
${items}
</channel></rss>`;
      sendXml(res, 200, xml);
      return true;
    }
    if (rest.length === 2 && rest[1] === 'thread' && method === 'POST') {
      if (!allowWrite(req, 12)) {
        sendJson(res, 429, { error: 'Slow down — try again in a minute' });
        return true;
      }
      const body = await readJsonBody(req);
      try {
        const thread = publicStore.createThread(boardId, {
          name: typeof body.name === 'string' ? body.name : undefined,
          subject: typeof body.subject === 'string' ? body.subject : undefined,
          body: typeof body.body === 'string' ? body.body : '',
          imageUrl: typeof body.imageUrl === 'string' ? body.imageUrl : undefined,
          width: Number(body.width) || undefined,
          height: Number(body.height) || undefined,
          tripcode: typeof body.tripcode === 'string' ? body.tripcode : undefined,
        });
        sendJson(res, 201, { ok: true, thread });
      } catch (err) {
        const status = err instanceof PublicStoreError ? err.status : 400;
        sendJson(res, status, { error: err instanceof Error ? err.message : 'Could not create thread' });
      }
      return true;
    }
    if (rest.length === 3 && rest[1] === 'thread') {
      let threadId = rest[2];
      try {
        threadId = decodeURIComponent(threadId);
      } catch {
        // keep raw
      }
      if (method === 'GET') {
        const catalog = publicStore.getCatalog(boardId, true);
        if (!catalog) {
          sendJson(res, 404, { error: 'Board not found' });
          return true;
        }
        const thread = catalog.threads.find((t) => t.id === threadId);
        if (!thread) {
          sendJson(res, 404, { error: 'Thread not found' });
          return true;
        }
        sendJson(res, 200, { board: catalog.board, thread });
        return true;
      }
      if (method === 'POST') {
        if (!allowWrite(req, 30)) {
          sendJson(res, 429, { error: 'Slow down — try again in a minute' });
          return true;
        }
        const body = await readJsonBody(req);
        try {
          const post = publicStore.addReply(boardId, threadId, {
            name: typeof body.name === 'string' ? body.name : undefined,
            body: typeof body.body === 'string' ? body.body : '',
            imageUrl: typeof body.imageUrl === 'string' ? body.imageUrl : undefined,
            width: Number(body.width) || undefined,
            height: Number(body.height) || undefined,
            tripcode: typeof body.tripcode === 'string' ? body.tripcode : undefined,
            sage: body.sage === true,
          });
          sendJson(res, 201, { ok: true, post });
        } catch (err) {
          const status = err instanceof PublicStoreError ? err.status : 400;
          sendJson(res, status, { error: err instanceof Error ? err.message : 'Could not post reply' });
        }
        return true;
      }
    }
    sendJson(res, 404, { error: 'Not found' });
    return true;
  }

  if (path === '/api/backup.json') {
    if (method !== 'GET') {
      sendJson(res, 405, { error: 'Use GET' });
      return true;
    }
    res.statusCode = 200;
    corsHeaders(res);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="openchan-backup.json"');
    res.setHeader('Cache-Control', 'no-store');
    res.end(
      JSON.stringify({
        exportedAt: Date.now(),
        index: indexStore.exportSnapshot(),
        public: publicStore.snapshot(),
      }),
    );
    return true;
  }

  sendJson(res, 404, { error: 'Not found' });
  return true;
}

/** Connect/Express-style middleware wrapper used by the Vite plugin. */
/**
 * The last check before anything is served: today's content rules on every
 * item (index rows keep the verdict they were stored with until the background
 * re-check reaches them). Drops what is forbidden, hides 18+ when the switch is
 * off, and sends warned pictures behind 18+ when blurring is switched off.
 */
function serveFilter<T extends WebImage>(items: T[], mature: boolean): T[] {
  const out: T[] = [];
  for (const raw of items) {
    if (itemBlocked(raw)) continue;
    const t = tagContent(raw);
    if (t.forbidden) {
      hit('minors');
      continue;
    }
    const it = t.item;
    if (!mature && it.mature) continue;
    if (!mature && ruleOn('adult-titles') && looksMatureText(`${it.title} ${(it.tags ?? []).join(' ')}`)) {
      hit('adult-titles');
      continue;
    }
    if (it.warning && !ruleOn('blur-warned')) {
      if (!mature) continue;
      out.push({ ...it, mature: true });
      continue;
    }
    out.push(it);
  }
  return out;
}

export function apiMiddleware(req: IncomingMessage, res: ServerResponse, next: Next) {
  handleApi(req, res)
    .then((handled) => {
      if (!handled) next();
    })
    .catch((err) => {
      if (!res.headersSent) {
        corsHeaders(res);
        res.statusCode = 500;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({ error: err instanceof Error ? err.message : 'Server error' }));
      }
    });
}
