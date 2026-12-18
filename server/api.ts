import crypto from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type {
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
import { bulkCrawler } from './bulk';
import { indexStore } from './indexStore';
import { fetchAnyImage, fetchProxiedImage, getProxyCacheStats } from './proxy';
import { enabledSourceIds, getSourceInfos, interleave, runSources } from './sources';
import { analyze as analyzeQuality } from './quality';
import { keysOf } from '../src/lib/dedupe';
import { topicFor } from '../src/lib/categories';
import { gate, identityKeys } from './relevance';
import { webCrawler } from './webCrawler';
import { PublicStoreError, publicStore } from './publicStore';

type Next = (err?: unknown) => void;

interface SearchCacheEntry {
  at: number;
  response: SearchResponse;
  ttl?: number;
}

const searchCache = new Map<string, SearchCacheEntry>();
const inflight = new Map<string, Promise<SearchResponse>>();
const SEARCH_TTL = 10 * 60 * 1000;
/** federated search answers within this budget; slower sources land in the index */
const SEARCH_DEADLINE_MS = Number(process.env.SEARCH_DEADLINE_MS || 2500);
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

/* ---------------- background quality probe ---------------- */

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
  const CONCURRENCY = Math.min(Math.max(Number(process.env.OPENCHAN_PROBE_CONCURRENCY) || 6, 1), 16);
  const HOST_GAP = 350;
  const busyHosts = new Set<string>();
  const hostFreeAt = new Map<string, number>();
  const inFlight = new Set<string>();
  let queue: IndexedImage[] = [];
  const hostOf = (it: IndexedImage) => {
    try {
      return new URL(it.fullUrl || it.thumbUrl).hostname;
    } catch {
      return '';
    }
  };
  const take = (): IndexedImage | undefined => {
    if (queue.length < CONCURRENCY * 4) {
      queue = indexStore.nextToProbe(400).filter((it) => !inFlight.has(it.id));
    }
    const now = Date.now();
    const i = queue.findIndex((it) => {
      const h = hostOf(it);
      return h && !busyHosts.has(h) && (hostFreeAt.get(h) ?? 0) <= now;
    });
    if (i < 0) {
      // every queued host is busy: drop unparseable entries so they don't clog the queue
      queue = queue.filter((it) => hostOf(it));
      return undefined;
    }
    return queue.splice(i, 1)[0];
  };
  const lane = async () => {
    for (;;) {
      const it = take();
      if (!it) {
        await new Promise((r) => setTimeout(r, queue.length ? 250 : 20_000));
        continue;
      }
      const host = hostOf(it);
      busyHosts.add(host);
      inFlight.add(it.id);
      qualityState.running = true;
      try {
        indexStore.applyQuality(it.id, await analyzeQuality(it));
        qualityState.done++;
      } catch {
        indexStore.applyQuality(it.id, null);
        qualityState.failed++;
      } finally {
        busyHosts.delete(host);
        inFlight.delete(it.id);
        hostFreeAt.set(host, Date.now() + HOST_GAP);
        if (hostFreeAt.size > 5000) hostFreeAt.clear();
        qualityState.lastAt = Date.now();
      }
    }
  };
  setTimeout(() => {
    for (let i = 0; i < CONCURRENCY; i++) void lane();
    // a bulk crawl that was running before a restart carries on
    bulkCrawler.resume();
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
      await search(topic, 1, false, false, 9000, true).catch(() => {});
    }
  };
  setTimeout(function loop() {
    void tick().finally(() => setTimeout(loop, 20_000));
  }, 8_000);
}

async function search(
  query: string,
  page: number,
  mature: boolean,
  indexOnly: boolean,
  deadlineMs = SEARCH_DEADLINE_MS,
  hideAi = false,
): Promise<SearchResponse> {
  const key = `${query.toLowerCase().replace(/\s+/g, ' ')}::${page}::${mature ? 1 : 0}::${indexOnly ? 1 : 0}${hideAi ? '::noai' : ''}`;
  const cached = getSearch(key);
  if (cached) return cached;
  const pending = inflight.get(key);
  if (pending) return pending;

  const job = (async (): Promise<SearchResponse> => {
    if (indexOnly) {
      const limit = 48;
      const local = indexStore.search({
        q: query,
        mature,
        limit,
        offset: (page - 1) * limit,
      });
      const response: SearchResponse = {
        query,
        page,
        results: local.items,
        sources: [],
        indexedCount: local.items.length,
        mature,
      };
      putSearch(key, response);
      return response;
    }

    let partial = false;
    const topic = topicFor(query);
    const outcomes = await runSources(query, page, {
      mature,
      topic,
      // keep search snappy: answer with what arrived; stragglers feed the index
      deadline: deadlineMs,
      onLate: (late) => {
        try {
          indexStore.transaction(() => {
            for (const item of late.items) indexStore.add(item, query, page);
          });
        } catch {
          /* ignore */
        }
      },
    });
    partial = outcomes.some((o) => o.error === 'still loading');
    const live = interleave(outcomes);
    const sources: SourceStat[] = outcomes.map((o) => ({
      id: o.id,
      label: o.label,
      count: o.items.length,
      total: o.total,
      ms: o.ms,
      error: o.error,
    }));

    // Index everything we just fetched so future searches can fall back on it.
    try {
      indexStore.transaction(() => {
        for (const item of live) indexStore.add(item, query, page);
      });
    } catch {
      // never let indexing break search
    }

    // relevance + quality bar (see server/relevance.ts)
    const gated = gate(live, { topic, query, hideAi });
    let fresh = gated.kept;
    // later pages: drop anything already sent on earlier pages of this query
    // (several sources ignore paging and resend page one)
    if (page > 1) {
      const sent = new Set<string>();
      for (let p = 1; p < page; p++) {
        const prev = searchCache.get(`${query.toLowerCase().replace(/\s+/g, ' ')}::${p}::${mature ? 1 : 0}::0${hideAi ? '::noai' : ''}`);
        for (const it of prev?.response.results ?? []) identityKeys(it).forEach((k) => sent.add(k));
      }
      if (sent.size) fresh = fresh.filter((it) => !identityKeys(it).some((k) => sent.has(k)));
    }
    // keep first paint light: a page is at most 240 images
    let results: WebImage[] = fresh.slice(0, 240);
    let indexedCount = 0;
    if (page > 1 && topic) {
      // hashtag/channel sources only have one page: deeper topic pages come from the index
      try {
        const sent = new Set(results.flatMap((i) => identityKeys(i)));
        for (let p = 1; p < page; p++) {
          const prev = searchCache.get(`${query.toLowerCase().replace(/\s+/g, ' ')}::${p}::${mature ? 1 : 0}::0${hideAi ? '::noai' : ''}`);
          for (const it of prev?.response.results ?? []) identityKeys(it).forEach((k) => sent.add(k));
        }
        const more = indexStore.search({ tag: topic.id, mature, hideAi, minQuality: 55, sort: 'quality', limit: 120, offset: (page - 2) * 120 });
        const extra = gate(more.items.filter((i) => !identityKeys(i).some((k) => sent.has(k))), { topic, query, hideAi }).kept.map((i) => ({ ...i, indexed: true }));
        results = [...results, ...extra].slice(0, 240);
        indexedCount = extra.length;
      } catch {
        /* ignore */
      }
    }
    if (page === 1) {
      try {
        // the local index (crawled galleries, earlier searches, probed quality) tops page one up;
        // topic feeds draw from items tagged with the topic and a good quality score
        const local = topic
          ? indexStore.search({ tag: topic.id, mature, hideAi, minQuality: 55, sort: 'quality', limit: results.length < 80 ? 80 : 36 })
          : indexStore.search({ q: query, mature, hideAi, limit: 36 });
        const seen = new Set(results.flatMap((i) => identityKeys(i)));
        const extra = gate(
          local.items.filter((i) => !identityKeys(i).some((k) => seen.has(k)) && (identityKeys(i).forEach((k) => seen.add(k)), true)),
          { topic, query, hideAi },
        ).kept.map((i) => ({ ...i, indexed: true }));
        if (extra.length) {
          results = [...results, ...extra].slice(0, 280);
          indexedCount = extra.length;
        }
      } catch {
        // ignore index errors
      }
    }

    const response: SearchResponse = {
      query,
      page,
      topic: topic?.id,
      filtered: gated.dropped,
      results,
      sources,
      indexedCount,
      mature,
    };
    try {
      indexStore.prioritize(results.filter((r) => !(r as IndexedImage).quality).slice(0, 120).map((r) => r.id));
    } catch {
      /* ignore */
    }
    const warm = page === 1 && !mature && WARM_SET.has(query.toLowerCase().trim());
    putSearch(key, response, warm ? WARM_TTL : partial ? 45_000 : undefined);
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
  res.setHeader('Cache-Control', 'no-store');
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
  const rawUrl = req.url || '/';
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

  if (path === '/api/health') {
    sendJson(res, 200, {
      ok: true,
      sources: enabledSourceIds(),
      indexSize: indexStore.size,
      publicBoards: publicStore.listBoards().length,
    });
    return true;
  }

  if (path === '/api/sources') {
    sendJson(res, 200, { sources: getSourceInfos() });
    return true;
  }

  if (path === '/api/search') {
    const q = (url.searchParams.get('q') || '').trim().slice(0, 120);
    const pageRaw = parseInt(url.searchParams.get('page') || '1', 10);
    const page = Number.isFinite(pageRaw) ? Math.min(Math.max(pageRaw, 1), 20) : 1;
    const mature = url.searchParams.get('mature') === '1';
    const indexOnly = url.searchParams.get('indexOnly') === '1';
    if (!q) {
      sendJson(res, 400, { error: 'Missing query' });
      return true;
    }
    try {
      const response = await search(q, page, mature, indexOnly, SEARCH_DEADLINE_MS, url.searchParams.get('ai') === 'hide');
      sendJson(res, 200, response);
    } catch (err) {
      sendJson(res, 500, { error: err instanceof Error ? err.message : 'Search failed' });
    }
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
    sendJson(res, 200, { ...indexStore.qualityStats(), dedupe: indexStore.dedupeStats(), worker: qualityState, proxy: getProxyCacheStats() });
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
        limit: Number.isFinite(limit) ? limit : 48,
        offset: Number.isFinite(offset) ? offset : 0,
      });
      sendJson(res, 200, result);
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
    const result = indexStore.retagMature();
    sendJson(res, 200, { ok: true, ...result, status: indexStatus() });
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
    const result = any
      ? await fetchAnyImage(target, ref, transform)
      : await fetchProxiedImage(target, transform);
    if (!result.ok) {
      res.statusCode = result.status;
      corsHeaders(res);
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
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

export function openchanApiPlugin() {
  return {
    name: 'openchan-api',
    configResolved() {
      // Warm the index from disk as soon as the dev/preview server starts.
      try {
        void indexStore.size;
      } catch {
        // ignore
      }
    },
    configureServer(server: { middlewares: { use: (fn: typeof apiMiddleware) => void } }) {
      server.middlewares.use(apiMiddleware);
    },
    configurePreviewServer(server: { middlewares: { use: (fn: typeof apiMiddleware) => void } }) {
      server.middlewares.use(apiMiddleware);
    },
  };
}
