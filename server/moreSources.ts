/**
 * Sources added with moving pictures: 4chan (read-only JSON API), PeerTube (via
 * SepiaSearch), iNaturalist, two Moebooru boorus (yande.re, Konachan), Safebooru,
 * e621/e926 and Coub. Each adapter only parses a public, keyless API; the
 * registry and the runner live in sources.ts.
 *
 * Moving pictures follow WebImage's media fields: thumbUrl / fullUrl stay a still
 * poster, the playable file goes in streamUrl (relayed by /api/stream, never stored).
 */
import type { StreamAlt, WebImage } from '../src/types';
import type { RunOpts, SourceResult } from './sources';
import { judge } from '../src/lib/contentTags';
import { minorRisk } from '../src/lib/minors';
import { probeStream } from './stream';
import { USER_AGENT, cleanTags, fetchJson, keywordsOf, safeFetch, stripHtml, truncate } from './util';

type Adapter = (query: string, page: number, opts: RunOpts) => Promise<SourceResult>;

const per = (opts: RunOpts | undefined, normal: number, max: number) => (opts?.perPage ? Math.min(opts.perPage, max) : normal);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** MIME type from a file name or URL path. */
export function mimeOf(url: string): string | undefined {
  const ext = /\.([a-z0-9]{2,5})(?:[?#]|$)/i.exec(url)?.[1]?.toLowerCase();
  switch (ext) {
    case 'mp4':
    case 'm4v':
      return 'video/mp4';
    case 'webm':
      return 'video/webm';
    case 'ogv':
    case 'ogg':
      return 'video/ogg';
    case 'mov':
      return 'video/quicktime';
    case 'm3u8':
      return 'application/vnd.apple.mpegurl';
    case 'gif':
      return 'image/gif';
    default:
      return undefined;
  }
}

/** Boorus tag clips that have sound; the rest are silent loops, which play like GIFs. */
const movingKind = (tags: string[] | string): 'gif' | 'video' =>
  (Array.isArray(tags) ? tags : tags.split(/\s+/)).some((t) => t === 'sound' || t === 'has_audio' || t === 'audible_music') ? 'video' : 'gif';

/* ------------------------------------------------------------------ */
/* 4chan (a.4cdn.org: catalogs and threads; i.4cdn.org: files)          */
/* ------------------------------------------------------------------ */

/*
 * The API asks for at most one request a second, catalogs no more than every
 * ten seconds, and If-Modified-Since. There is no search: every board's catalog
 * is kept in memory (refreshed at most every ten minutes, one request at a time,
 * only while people search) and matched locally; the best two threads are read
 * in full for all their files.
 */
const CHAN_API = 'https://a.4cdn.org';
const CHAN_FILES = 'https://i.4cdn.org';
const CHAN_GAP_MS = 1100;
const CATALOG_TTL_MS = 10 * 60_000;
const THREAD_TTL_MS = 5 * 60_000;

export interface ChanBoardInfo {
  board: string;
  title: string;
  ws_board: number;
}

export interface ChanApiPost {
  no: number;
  resto?: number;
  time?: number;
  name?: string;
  sub?: string;
  com?: string;
  filename?: string;
  ext?: string;
  tim?: number;
  w?: number;
  h?: number;
  fsize?: number;
  md5?: string;
  spoiler?: number;
  filedeleted?: number;
  replies?: number;
  images?: number;
  last_replies?: ChanApiPost[];
}

/** worksafe and 18+ boards as of December 2026, for when boards.json can't be read */
const CHAN_FALLBACK: ChanBoardInfo[] = [
  ...'a adv an biz c cgl ck cm co diy fa fit g gd his int jp k lgbt lit m mu n news o out p po pw sci sp tg toy trv tv v vg vm vmg vp vr vrpg vst vt w wsg wsr x xs'
    .split(' ')
    .map((board) => ({ board, title: `/${board}/`, ws_board: 1 })),
  ...'aco b bant d e gif h hc hm hr i ic pol r r9k s s4s soc t trash u wg y'.split(' ').map((board) => ({ board, title: `/${board}/`, ws_board: 0 })),
];
/** Flash and text-only boards: nothing to show */
const CHAN_SKIP = new Set(['f', 'qst', 'vip']);

let chanNextSlot = 0;
/** One request at a time, at least CHAN_GAP_MS apart, across every 4chan call. */
async function chanGet<T>(path: string, lastModified?: string): Promise<{ data?: T; lastModified?: string; notModified?: boolean }> {
  const now = Date.now();
  const at = Math.max(now, chanNextSlot);
  chanNextSlot = at + CHAN_GAP_MS;
  if (at > now) await sleep(at - now);
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(new Error('timeout')), 8000);
  try {
    const res = await fetch(`${CHAN_API}${path}`, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json', ...(lastModified ? { 'If-Modified-Since': lastModified } : {}) },
      signal: ctl.signal,
    });
    if (res.status === 304) return { notModified: true, lastModified };
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      throw new Error(`HTTP ${res.status}`);
    }
    return { data: (await res.json()) as T, lastModified: res.headers.get('last-modified') ?? undefined };
  } finally {
    clearTimeout(timer);
  }
}

let chanBoardList: { at: number; boards: ChanBoardInfo[] } | null = null;
async function chanBoards(): Promise<ChanBoardInfo[]> {
  if (chanBoardList && Date.now() - chanBoardList.at < 24 * 3600_000) return chanBoardList.boards;
  try {
    const r = await chanGet<{ boards?: ChanBoardInfo[] }>('/boards.json');
    const boards = (r.data?.boards ?? []).filter((b) => b.board && !CHAN_SKIP.has(b.board));
    if (boards.length) chanBoardList = { at: Date.now(), boards };
  } catch {
    // fall through to the last good list or the built-in one
  }
  if (!chanBoardList) chanBoardList = { at: Date.now() - 23 * 3600_000, boards: CHAN_FALLBACK };
  return chanBoardList.boards;
}

const catalogs = new Map<string, { at: number; lastModified?: string; threads: ChanApiPost[] }>();
const catalogQueue: string[] = [];
let catalogPumping = false;

function wantCatalogs(boards: string[]) {
  const now = Date.now();
  for (const b of boards) {
    const c = catalogs.get(b);
    if ((!c || now - c.at > CATALOG_TTL_MS) && !catalogQueue.includes(b)) catalogQueue.push(b);
  }
  if (!catalogPumping) void pumpCatalogs();
}

async function pumpCatalogs() {
  catalogPumping = true;
  try {
    while (catalogQueue.length) {
      const board = catalogQueue.shift()!;
      const prev = catalogs.get(board);
      try {
        const r = await chanGet<{ threads?: ChanApiPost[] }[]>(`/${board}/catalog.json`, prev?.lastModified);
        if (r.notModified && prev) prev.at = Date.now();
        else if (r.data) catalogs.set(board, { at: Date.now(), lastModified: r.lastModified, threads: r.data.flatMap((p) => p.threads ?? []) });
      } catch {
        // a board that fails is asked again on a later search
        if (prev) prev.at = Date.now() - CATALOG_TTL_MS + 60_000;
      }
    }
  } finally {
    catalogPumping = false;
  }
}

const threads = new Map<string, { at: number; posts: ChanApiPost[] }>();
async function chanThread(board: string, no: number): Promise<ChanApiPost[] | null> {
  const key = `${board}/${no}`;
  const hit = threads.get(key);
  if (hit && Date.now() - hit.at < THREAD_TTL_MS) return hit.posts;
  try {
    const r = await chanGet<{ posts?: ChanApiPost[] }>(`/${board}/thread/${no}.json`);
    const posts = r.data?.posts ?? [];
    threads.set(key, { at: Date.now(), posts });
    if (threads.size > 300) threads.delete(threads.keys().next().value as string);
    return posts;
  } catch {
    return hit?.posts ?? null;
  }
}

/** 4chan comment HTML → plain text, without >>12345 reply links. */
export function chanText(com: string | undefined): string {
  return stripHtml((com ?? '').replace(/<br\s*\/?>/gi, ' ').replace(/<a [^>]*class="quotelink"[^>]*>[^<]*<\/a>/gi, ' '))
    .replace(/>>\d+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** One post's file as a WebImage (null for posts without a picture or clip). */
export function chanItem(board: ChanBoardInfo, thread: ChanApiPost, p: ChanApiPost, query: string): WebImage | null {
  if (!p.tim || !p.ext || p.filedeleted) return null;
  const ext = p.ext.toLowerCase();
  const moving = ext === '.webm' || ext === '.mp4' ? 'video' : ext === '.gif' ? 'gif' : undefined;
  if (!moving && !/^\.(jpe?g|png|webp)$/.test(ext)) return null;
  const file = `${CHAN_FILES}/${board.board}/${p.tim}${ext}`;
  const thumb = `${CHAN_FILES}/${board.board}/${p.tim}s.jpg`;
  const threadNo = thread.no;
  const subject = chanText(thread.sub);
  const opText = chanText(thread.com);
  const own = chanText(p.com);
  const title = truncate(own || subject || opText || p.filename || `/${board.board}/ ${p.no}`, 90);
  const context = `${subject} ${opText}`;
  return {
    id: `fourchan:${board.board}:${p.no}`,
    source: 'fourchan',
    sourceName: '4chan',
    via: `/${board.board}/`,
    nativeId: `${board.board}/${p.no}`,
    title,
    creator: p.name && p.name !== 'Anonymous' ? truncate(stripHtml(p.name), 40) : undefined,
    date: p.time ? new Date(p.time * 1000).toISOString() : undefined,
    license: 'Posted anonymously on 4chan — check rights',
    pageUrl: `https://boards.4chan.org/${board.board}/thread/${threadNo}#p${p.no}`,
    thumbUrl: moving ? thumb : file,
    fullUrl: moving ? thumb : file,
    originalUrl: file,
    width: p.w,
    height: p.h,
    description: truncate(own && own !== title ? own : subject ? opText : '', 240) || undefined,
    tags: cleanTags([board.title, ...keywordsOf(`${subject} ${own}`, 4), ...keywordsOf(context, 2), 'imageboard'], 8),
    mature: board.ws_board ? undefined : true,
    warning: p.spoiler ? 'Spoiler' : undefined,
    media: moving,
    streamUrl: moving ? file : undefined,
    streamType: moving ? mimeOf(file) : undefined,
    sourceQuery: query,
  };
}

/** the word on its own or as a plural ("cat", "cats" — not "catalog") */
const wordRe = (w: string) => new RegExp(`(^|[^\\p{L}\\p{N}])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(s|es)?(?![\\p{L}\\p{N}])`, 'iu');

/** A thread's words, worked out once: every search reads every thread of 70-odd catalogs. */
const threadText = new WeakMap<ChanApiPost, { text: string; subject: string; low: string }>();
function textOfThread(t: ChanApiPost) {
  let x = threadText.get(t);
  if (!x) {
    const subject = chanText(t.sub);
    const text = `${subject} ${chanText(t.com)} ${t.filename ?? ''}`;
    threadText.set(t, (x = { text, subject, low: text.toLowerCase() }));
  }
  return x;
}

/** Threads whose subject, comment or file name mention the query, best first. */
export function matchThreads(
  words: string[],
  boards: { info: ChanBoardInfo; threads: ChanApiPost[] }[],
): { info: ChanBoardInfo; thread: ChanApiPost; score: number }[] {
  if (!words.length) return [];
  const res = words.map((w) => ({ re: wordRe(w), low: w.toLowerCase() }));
  const need = words.length <= 2 ? words.length : Math.ceil(words.length * 0.66);
  const hits: { info: ChanBoardInfo; thread: ChanApiPost; score: number }[] = [];
  for (const { info, threads: list } of boards)
    for (const t of list) {
      const { text, subject, low } = textOfThread(t);
      // the cheap test first: nearly every thread has none of the words
      const n = res.filter((r) => low.includes(r.low) && r.re.test(text)).length;
      if (n < need) continue;
      // the subject naming it beats a passing mention; busy threads with many files first
      const inSubject = res.filter((r) => r.re.test(subject)).length;
      hits.push({ info, thread: t, score: n * 10 + inSubject * 6 + Math.log2(1 + (t.images ?? 0)) });
    }
  return hits.sort((a, b) => b.score - a.score);
}

export const fourchan: Adapter = async (query, page, opts) => {
  const all = await chanBoards();
  const boards = all.filter((b) => b.ws_board || opts.mature);
  wantCatalogs(boards.map((b) => b.board));
  // a cold start: give the queue a moment to bring the first catalogs in
  const ready = () => boards.filter((b) => catalogs.has(b.board)).length;
  for (let waited = 0; ready() < 3 && waited < 2500; waited += 250) await sleep(250);
  const words = keywordsOf(query, 4).map((w) => w.toLowerCase());
  const hits = matchThreads(
    words,
    boards.flatMap((info) => {
      const c = catalogs.get(info.board);
      return c ? [{ info, threads: c.threads }] : [];
    }),
  );
  // the two best threads in full (all their files). The queue spaces requests a second apart, so
  // a search doesn't wait on it: what isn't read yet comes from the catalog now, in full next time.
  const full = new Map<string, ChanApiPost[]>();
  await Promise.race([
    Promise.all(
      hits.slice(0, 2).map(async (h) => {
        const posts = await chanThread(h.info.board, h.thread.no);
        if (posts) full.set(`${h.info.board}/${h.thread.no}`, posts);
      }),
    ),
    sleep(400),
  ]);
  const items: WebImage[] = [];
  const seen = new Set<string>();
  for (const h of hits.slice(0, 40)) {
    const posts = full.get(`${h.info.board}/${h.thread.no}`) ?? [h.thread, ...(h.thread.last_replies ?? [])];
    for (const p of posts) {
      const it = chanItem(h.info, h.thread, p, query);
      if (!it || (p.md5 && seen.has(p.md5))) continue;
      if (p.md5) seen.add(p.md5);
      items.push(it);
    }
  }
  const size = per(opts, 40, 100);
  return { items: items.slice((page - 1) * size, page * size), total: items.length };
};

/** tests: drop the in-memory catalogs */
export function resetChanCache() {
  catalogs.clear();
  threads.clear();
  catalogQueue.length = 0;
  chanBoardList = null;
}
/** tests: seed a catalog */
export function seedChanCatalog(board: string, list: ChanApiPost[], boards?: ChanBoardInfo[]) {
  catalogs.set(board, { at: Date.now(), threads: list });
  if (boards) chanBoardList = { at: Date.now(), boards };
}

/* ------------------------------------------------------------------ */
/* PeerTube (federated video, searched through SepiaSearch)             */
/* ------------------------------------------------------------------ */

export interface SepiaVideo {
  uuid: string;
  name?: string;
  url?: string;
  description?: string | null;
  truncatedDescription?: string | null;
  duration?: number;
  nsfw?: boolean;
  isLive?: boolean;
  publishedAt?: string;
  tags?: string[];
  thumbnailPath?: string;
  previewPath?: string;
  aspectRatio?: number | null;
  licence?: { id?: number | null; label?: string };
  account?: { displayName?: string; name?: string; host?: string };
  channel?: { displayName?: string };
}

export interface PeerTubeFile { resolution?: { id?: number }; fileUrl?: string; hasAudio?: boolean }
export interface PeerTubeDetail {
  state?: { id?: number };
  files?: PeerTubeFile[];
  streamingPlaylists?: { playlistUrl?: string; files?: PeerTubeFile[] }[];
}

const HLS_TYPE = 'application/vnd.apple.mpegurl';
/** some instances list object-storage paths missing a slash ("streaming-playlistshls") */
const repairPeerTubeUrl = (u: string) => u.replace('/streaming-playlistshls/', '/streaming-playlists/hls/');

/**
 * Every way a PeerTube video can be played, best first: the HLS playlist (it adapts to
 * the connection, and newer instances keep the sound in a track of its own there), then
 * the whole-file MP4s from 720p down, then the larger ones. Files without sound are left out.
 */
export function peertubeStreams(d: PeerTubeDetail): StreamAlt[] {
  const out: StreamAlt[] = [];
  const seen = new Set<string>();
  const add = (url: string | undefined, type: string, height?: number) => {
    if (!url || !/^https?:\/\//i.test(url)) return;
    const u = repairPeerTubeUrl(url);
    if (seen.has(u)) return;
    seen.add(u);
    out.push(height ? { url: u, type, height } : { url: u, type });
  };
  for (const p of d.streamingPlaylists ?? []) add(p.playlistUrl, HLS_TYPE);
  const files = [...(d.files ?? []), ...(d.streamingPlaylists ?? []).flatMap((p) => p.files ?? [])].filter(
    (f) => f.fileUrl && f.hasAudio !== false && (f.resolution?.id ?? 0) > 0,
  );
  const res = (f: PeerTubeFile) => f.resolution?.id ?? 0;
  const near = files.filter((f) => res(f) <= 720).sort((a, b) => res(b) - res(a));
  const big = files.filter((f) => res(f) > 720 && res(f) <= 2160).sort((a, b) => res(a) - res(b));
  // one file per size: the whole-file MP4 (listed first) over the HLS fragment of the same height
  const heights = new Set<number>();
  for (const f of [...near, ...big]) {
    if (heights.has(res(f))) continue;
    heights.add(res(f));
    add(f.fileUrl, 'video/mp4', res(f));
  }
  return out;
}

/** The first way to play it (kept for callers that want one). */
export function peertubeStream(d: PeerTubeDetail): { url: string; type: string } | null {
  const [first] = peertubeStreams(d);
  return first ? { url: first.url, type: first.type } : null;
}

export function peertubeItem(v: SepiaVideo, stream: StreamAlt, query: string, alts: StreamAlt[] = []): WebImage | null {
  if (!v.url) return null;
  let origin: string;
  try {
    origin = new URL(v.url).origin;
  } catch {
    return null;
  }
  const still = v.previewPath || v.thumbnailPath;
  if (!still) return null;
  const poster = `${origin}${still}`;
  const aspect = v.aspectRatio && v.aspectRatio > 0 ? v.aspectRatio : 16 / 9;
  const desc = stripHtml(v.truncatedDescription || v.description || '');
  const verdict = judge({ title: v.name ?? '', description: desc, tags: v.tags ?? [] });
  const licence = v.licence?.label && v.licence.id ? `${v.licence.label} (PeerTube)` : 'PeerTube — check the licence';
  return {
    id: `peertube:${v.uuid}`,
    source: 'peertube',
    sourceName: 'PeerTube',
    via: v.account?.host,
    nativeId: v.uuid,
    title: truncate(stripHtml(v.name ?? '') || 'Video', 90),
    creator: v.channel?.displayName || v.account?.displayName || v.account?.name || undefined,
    date: v.publishedAt,
    license: licence,
    pageUrl: v.url,
    thumbUrl: poster,
    fullUrl: poster,
    width: 1280,
    height: Math.round(1280 / aspect),
    description: truncate(desc, 240) || undefined,
    tags: cleanTags([...(v.tags ?? []), ...keywordsOf(v.name ?? '', 3), 'video'], 8),
    mature: v.nsfw || verdict.mature || undefined,
    warning: verdict.warning,
    media: 'video',
    streamUrl: stream.url,
    streamType: stream.type,
    streamHeight: stream.height,
    streamAlts: alts.length ? alts.slice(0, 6) : undefined,
    duration: v.duration || undefined,
    sourceQuery: query,
  };
}

export const peertube: Adapter = async (query, page, opts) => {
  const count = per(opts, 12, 30);
  const params = new URLSearchParams({
    search: query,
    start: String((page - 1) * count),
    count: String(count),
    nsfw: opts.mature ? 'both' : 'false',
    isLive: 'false',
    sort: '-match',
  });
  const data = await fetchJson<{ total?: number; data?: SepiaVideo[] }>(`https://sepiasearch.org/api/v1/search/videos?${params.toString()}`, { timeout: 5000 });
  // the playable file lives on each video's own instance
  const items = await Promise.all(
    (data.data ?? []).map(async (v) => {
      if (!v.url || v.isLive) return null;
      try {
        const origin = new URL(v.url).origin;
        // instances are other people's servers: the guarded fetch refuses private addresses
        const res = await safeFetch(`${origin}/api/v1/videos/${encodeURIComponent(v.uuid)}`, {
          headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
          signal: AbortSignal.timeout(3500),
        });
        if (!res.ok) {
          await res.body?.cancel().catch(() => {});
          return null;
        }
        const d = (await res.json()) as PeerTubeDetail;
        if (d.state?.id && d.state.id !== 1) return null; // still transcoding, or waiting to go live
        const streams = peertubeStreams(d);
        // instances list files they no longer serve (moved storage, embed-only hosts): ask for
        // two bytes of the first choice, then of the next, the way the relay will
        for (let i = 0; i < Math.min(2, streams.length); i++) {
          if (await probeStream(streams[i].url, v.url)) return peertubeItem(v, streams[i], query, streams.slice(i + 1));
        }
        return null;
      } catch {
        return null;
      }
    }),
  );
  return { items: items.filter((x): x is WebImage => !!x), total: data.total };
};

/* ------------------------------------------------------------------ */
/* iNaturalist (research-grade observations with openly licensed photos) */
/* ------------------------------------------------------------------ */

export interface InatObservation {
  id: number;
  uri?: string;
  observed_on?: string;
  place_guess?: string;
  description?: string | null;
  user?: { login?: string; name?: string | null };
  taxon?: { name?: string; preferred_common_name?: string; iconic_taxon_name?: string; ancestors?: { name?: string }[] };
  photos?: { id?: number; url?: string; license_code?: string | null; attribution?: string; original_dimensions?: { width?: number; height?: number } }[];
}

const INAT_LICENCES: Record<string, string> = {
  cc0: 'CC0',
  'cc-by': 'CC BY',
  'cc-by-sa': 'CC BY-SA',
  'cc-by-nc': 'CC BY-NC',
  'cc-by-nc-sa': 'CC BY-NC-SA',
  'cc-by-nd': 'CC BY-ND',
  'cc-by-nc-nd': 'CC BY-NC-ND',
};

export function inatItems(obs: InatObservation[], query: string): WebImage[] {
  const items: WebImage[] = [];
  for (const o of obs) {
    (o.photos ?? []).slice(0, 2).forEach((p, i) => {
      if (!p.url || !p.license_code || !INAT_LICENCES[p.license_code]) return;
      const size = (s: string) => p.url!.replace(/\/square\.(jpe?g|png)/i, `/${s}.$1`);
      const common = o.taxon?.preferred_common_name;
      const sci = o.taxon?.name;
      const title = common && sci ? `${common} (${sci})` : common || sci || 'Observation';
      items.push({
        id: `inaturalist:${o.id}:${p.id ?? i}`,
        source: 'inaturalist',
        sourceName: 'iNaturalist',
        via: o.place_guess ? truncate(o.place_guess, 50) : undefined,
        nativeId: `${o.id}:${p.id ?? i}`,
        title: truncate(title, 90),
        creator: o.user?.name || o.user?.login || undefined,
        date: o.observed_on,
        license: INAT_LICENCES[p.license_code],
        licenseUrl: `https://creativecommons.org/${p.license_code === 'cc0' ? 'publicdomain/zero/1.0' : `licenses/${p.license_code.replace(/^cc-/, '')}/4.0`}/`,
        pageUrl: o.uri || `https://www.inaturalist.org/observations/${o.id}`,
        thumbUrl: size('medium'),
        fullUrl: size('large'),
        originalUrl: size('original'),
        width: p.original_dimensions?.width,
        height: p.original_dimensions?.height,
        // the observer's notes only: the place is `via`, and neither says what the picture shows
        description: truncate(stripHtml(o.description ?? ''), 240) || undefined,
        tags: cleanTags([common ?? '', sci ?? '', o.taxon?.iconic_taxon_name ?? '', 'nature', 'wildlife'], 7),
        sourceQuery: query,
      });
    });
  }
  return items;
}

export const inaturalist: Adapter = async (query, page, opts) => {
  const params = new URLSearchParams({
    q: query,
    photos: 'true',
    quality_grade: 'research',
    photo_license: Object.keys(INAT_LICENCES).join(','),
    order_by: 'votes',
    per_page: String(per(opts, 20, 100)),
    page: String(page),
  });
  const data = await fetchJson<{ total_results?: number; results?: InatObservation[] }>(`https://api.inaturalist.org/v1/observations?${params.toString()}`, {
    timeout: 7000,
  });
  return { items: inatItems(data.results ?? [], query), total: data.total_results };
};

/* ------------------------------------------------------------------ */
/* Boorus: Moebooru (yande.re, Konachan), Safebooru, e621 / e926        */
/* ------------------------------------------------------------------ */

export interface MoebooruPost {
  id: number;
  tags?: string;
  rating?: string;
  author?: string;
  source?: string;
  file_url?: string;
  file_ext?: string;
  sample_url?: string;
  jpeg_url?: string;
  preview_url?: string;
  width?: number;
  height?: number;
  created_at?: number;
}

/** booru bookkeeping tags: no use as a title or a search */
const BOORU_META = /^(\d+(girl|boy|other)s?|solo|absurdres|highres|incredibly_absurdres|hi_res|absurd_res|lowres|commentary.*|.*_commentary|translat.*|official_art|tagme|artist_request|source_request|bad_id|bad_pixiv_id|md5_mismatch|jpeg_artifacts|resized|upscaled|.*_filesize|animated|animated_gif|video|sound|webm|mp4)$/;
const tagWords = (s: string, n: number) =>
  s
    .split(/\s+/)
    .filter((t) => t && !BOORU_META.test(t))
    .slice(0, n)
    .map((t) => t.replace(/_/g, ' '));

export function moebooruItems(
  site: { id: 'yandere' | 'konachan'; label: string; host: string },
  posts: MoebooruPost[],
  query: string,
): WebImage[] {
  const items: WebImage[] = [];
  for (const p of posts) {
    if (!p.id || !p.file_url) continue;
    const tags = (p.tags ?? '').replace(/_/g, ' ');
    // nothing sexual near minors, ever (src/lib/minors.ts)
    if (p.rating !== 's' && minorRisk(tags)) continue;
    const gif = (p.file_ext ?? '').toLowerCase() === 'gif';
    const still = p.sample_url || p.jpeg_url || p.file_url;
    const kept = tagWords(p.tags ?? '', 12);
    items.push({
      id: `${site.id}:${p.id}`,
      source: site.id,
      sourceName: site.label,
      via: p.author || undefined,
      nativeId: String(p.id),
      title: kept.slice(0, 4).join(', ') || `Post ${p.id}`,
      creator: p.author || undefined,
      date: p.created_at ? new Date(p.created_at * 1000).toISOString().slice(0, 10) : undefined,
      license: 'Artwork — check source and artist terms',
      licenseUrl: p.source && /^https?:/.test(p.source) ? p.source : undefined,
      pageUrl: `https://${site.host}/post/show/${p.id}`,
      thumbUrl: gif ? p.preview_url || still : still,
      fullUrl: gif ? p.preview_url || still : p.jpeg_url || still,
      originalUrl: p.file_url,
      width: p.width,
      height: p.height,
      tags: cleanTags([...kept, 'illustration'], 8),
      mature: p.rating && p.rating !== 's' ? true : undefined,
      media: gif ? 'gif' : undefined,
      streamUrl: gif ? p.file_url : undefined,
      streamType: gif ? 'image/gif' : undefined,
      sourceQuery: query,
    });
  }
  return items;
}

const moebooru =
  (id: 'yandere' | 'konachan', label: string, sfwHost: string | null, adultHost: string): Adapter =>
  async (query, page, opts) => {
    // a site on the adult-host list (src/lib/webCrawl.ts) is 18+ whatever it rates a post: don't ask it otherwise
    if (!opts.mature && !sfwHost) return { items: [] };
    const host = opts.mature || !sfwHost ? adultHost : sfwHost;
    const tags = query.trim().toLowerCase().replace(/\s+/g, '_');
    const params = new URLSearchParams({ tags: `${tags}${opts.mature ? '' : ' rating:s'}`, limit: String(per(opts, 20, 100)), page: String(page) });
    const posts = await fetchJson<MoebooruPost[]>(`https://${host}/post.json?${params.toString()}`, { timeout: 6000 });
    return { items: moebooruItems({ id, label, host }, Array.isArray(posts) ? posts : [], query) };
  };

export const yandere = moebooru('yandere', 'yande.re', null, 'yande.re');
export const konachan = moebooru('konachan', 'Konachan', 'konachan.net', 'konachan.com');

export interface GelbooruPost {
  id: number;
  file_url?: string;
  sample_url?: string;
  preview_url?: string;
  image?: string;
  width?: number;
  height?: number;
  tags?: string;
  rating?: string;
  owner?: string;
  source?: string;
  sample?: boolean | number;
}

export function safebooruItems(posts: GelbooruPost[], query: string): WebImage[] {
  const items: WebImage[] = [];
  for (const p of posts) {
    if (!p.id || !p.file_url) continue;
    const ext = (/\.([a-z0-9]+)$/i.exec(p.image || p.file_url)?.[1] ?? '').toLowerCase();
    const moving = ext === 'gif' ? 'gif' : ext === 'mp4' || ext === 'webm' ? movingKind(p.tags ?? '') : undefined;
    const still = moving ? p.preview_url : p.sample && p.sample_url ? p.sample_url : p.file_url;
    if (!still) continue;
    const kept = tagWords(p.tags ?? '', 12);
    items.push({
      id: `safebooru:${p.id}`,
      source: 'safebooru',
      sourceName: 'Safebooru',
      nativeId: String(p.id),
      title: kept.slice(0, 4).join(', ') || `Post ${p.id}`,
      license: 'Artwork — check source and artist terms',
      licenseUrl: p.source && /^https?:/.test(p.source) ? p.source : undefined,
      pageUrl: `https://safebooru.org/index.php?page=post&s=view&id=${p.id}`,
      thumbUrl: still,
      fullUrl: moving ? still : p.file_url,
      originalUrl: p.file_url,
      width: p.width,
      height: p.height,
      tags: cleanTags([...kept, 'illustration'], 8),
      media: moving,
      streamUrl: moving ? p.file_url : undefined,
      streamType: moving ? mimeOf(p.file_url) : undefined,
      sourceQuery: query,
    });
  }
  return items;
}

export const safebooru: Adapter = async (query, page, opts) => {
  const params = new URLSearchParams({
    page: 'dapi',
    s: 'post',
    q: 'index',
    json: '1',
    tags: query.trim().toLowerCase().replace(/\s+/g, '_'),
    limit: String(per(opts, 20, 100)),
    pid: String(page - 1),
  });
  const posts = await fetchJson<GelbooruPost[] | ''>(`https://safebooru.org/index.php?${params.toString()}`, { timeout: 6000 }).catch((e) => {
    // an empty result is an empty body, not JSON
    if (e instanceof SyntaxError) return [] as GelbooruPost[];
    throw e;
  });
  return { items: safebooruItems(Array.isArray(posts) ? posts : [], query) };
};

export interface E621Post {
  id: number;
  created_at?: string;
  rating?: string;
  description?: string;
  sources?: string[];
  tags?: string[] | Record<string, string[]>;
  files?: {
    meta?: { ext?: string; duration?: number | null };
    original?: { url?: string | null; width?: number; height?: number };
    preview?: { url?: string | null; jpg?: string | null; webp?: string | null; width?: number; height?: number };
    sample?: { url?: string | null; jpg?: string | null; has?: boolean; width?: number; height?: number };
  };
  file?: { url?: string | null; ext?: string; width?: number; height?: number };
  preview?: { url?: string | null };
  sample?: { url?: string | null; has?: boolean };
  duration?: number | null;
}

export function e621Items(host: string, posts: E621Post[], query: string): WebImage[] {
  const items: WebImage[] = [];
  for (const p of posts) {
    // two shapes in the wild: files{original,preview,sample} and the older file/preview/sample
    const original = p.files?.original?.url ?? p.file?.url;
    if (!p.id || !original) continue;
    const ext = (p.files?.meta?.ext ?? p.file?.ext ?? /\.([a-z0-9]+)$/i.exec(original)?.[1] ?? '').toLowerCase();
    const tagList = Array.isArray(p.tags) ? p.tags : Object.values(p.tags ?? {}).flat();
    const words = tagList.join(' ').replace(/_/g, ' ');
    if (p.rating !== 's' && minorRisk(words)) continue;
    const moving = ext === 'gif' ? 'gif' : ext === 'webm' || ext === 'mp4' ? movingKind(tagList) : undefined;
    const sampleStill = p.files?.sample?.jpg ?? (p.sample?.has ? p.sample.url : undefined);
    const preview = p.files?.preview?.jpg ?? p.files?.preview?.url ?? p.preview?.url;
    // a gif's or clip's "sample" may be the moving file itself: keep posters to jpg/png/webp
    const isStill = (u: string | null | undefined): u is string => !!u && /\.(jpe?g|png|webp)(\?|$)/i.test(u);
    const poster = moving ? [sampleStill, preview].find(isStill) : isStill(sampleStill) ? sampleStill : original;
    if (!poster) continue;
    const width = p.files?.original?.width ?? p.file?.width;
    const height = p.files?.original?.height ?? p.file?.height;
    const kept = tagWords(tagList.filter((t) => t !== 'digital_media_(artwork)').join(' '), 12);
    items.push({
      id: `e621:${p.id}`,
      source: 'e621',
      sourceName: host === 'e621.net' ? 'e621' : 'e926',
      nativeId: String(p.id),
      title: kept.slice(0, 4).join(', ') || `Post ${p.id}`,
      date: p.created_at?.slice(0, 10),
      license: 'Artwork — check source and artist terms',
      licenseUrl: p.sources?.find((s) => /^https?:/.test(s)),
      pageUrl: `https://${host}/posts/${p.id}`,
      thumbUrl: poster,
      fullUrl: moving ? poster : isStill(sampleStill) && (width ?? 0) > 2400 ? sampleStill : original,
      originalUrl: original,
      width,
      height,
      description: truncate(stripHtml(p.description ?? ''), 240) || undefined,
      tags: cleanTags([...kept, 'illustration'], 8),
      mature: p.rating && p.rating !== 's' ? true : undefined,
      media: moving,
      streamUrl: moving ? original : undefined,
      streamType: moving ? mimeOf(original) : undefined,
      duration: (p.files?.meta?.duration ?? p.duration) || undefined,
      sourceQuery: query,
    });
  }
  return items;
}

export const e621: Adapter = async (query, page, opts) => {
  // both e621.net and its safe-only twin e926.net are on the adult-host list (src/lib/webCrawl.ts),
  // so everything from them is 18+: only asked with 18+ on
  if (!opts.mature) return { items: [] };
  const host = 'e621.net';
  const params = new URLSearchParams({ tags: query.trim().toLowerCase().replace(/\s+/g, '_'), limit: String(per(opts, 20, 75)), page: String(page) });
  // the API answered { posts: [...] } until late 2026; now a bare array
  const data = await fetchJson<E621Post[] | { posts?: E621Post[] }>(`https://${host}/posts.json?${params.toString()}`, { timeout: 6000 });
  // posts on e621's anonymous blacklist come with no file URL (e621Items skips them)
  return { items: e621Items(host, Array.isArray(data) ? data : data.posts ?? [], query) };
};

/* ------------------------------------------------------------------ */
/* Coub (looping clips; the silent loop plays like a GIF)               */
/* ------------------------------------------------------------------ */

export interface Coub {
  id: number;
  permalink?: string;
  title?: string;
  duration?: number;
  not_safe_for_work?: boolean;
  age_restricted?: boolean;
  created_at?: string;
  tags?: { title?: string }[];
  channel?: { title?: string };
  picture?: string;
  dimensions?: { big?: [number, number]; med?: [number, number] };
  file_versions?: { html5?: { video?: { high?: { url?: string }; med?: { url?: string } } }; mobile?: { video?: string } };
}

export function coubItems(coubs: Coub[], query: string): WebImage[] {
  const items: WebImage[] = [];
  for (const c of coubs) {
    const loop = c.file_versions?.html5?.video?.med?.url || c.file_versions?.mobile?.video || c.file_versions?.html5?.video?.high?.url;
    if (!c.permalink || !loop || !c.picture) continue;
    const [w, h] = c.dimensions?.big ?? c.dimensions?.med ?? [];
    const title = stripHtml(c.title ?? '') || 'Coub';
    const verdict = judge({ title, tags: (c.tags ?? []).map((t) => t.title ?? '') });
    items.push({
      id: `coub:${c.permalink}`,
      source: 'coub',
      sourceName: 'Coub',
      via: c.channel?.title,
      nativeId: c.permalink,
      title: truncate(title, 90),
      creator: c.channel?.title,
      date: c.created_at,
      license: 'Coub — check source',
      pageUrl: `https://coub.com/view/${c.permalink}`,
      thumbUrl: c.picture,
      fullUrl: c.picture,
      width: w,
      height: h,
      tags: cleanTags([...(c.tags ?? []).map((t) => t.title ?? '').slice(0, 5), 'loop'], 7),
      mature: c.not_safe_for_work || c.age_restricted || verdict.mature || undefined,
      warning: verdict.warning,
      media: 'gif',
      streamUrl: loop,
      streamType: 'video/mp4',
      duration: c.duration || undefined,
      sourceQuery: query,
    });
  }
  return items;
}

export const coub: Adapter = async (query, page, opts) => {
  const params = new URLSearchParams({ q: query, page: String(page), per_page: String(per(opts, 20, 25)) });
  const data = await fetchJson<{ total_pages?: number; coubs?: Coub[] }>(`https://coub.com/api/v2/search/coubs?${params.toString()}`, { timeout: 6000 });
  return { items: coubItems(data.coubs ?? [], query) };
};
