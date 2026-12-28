import { imageKey, keysOf } from '../../src/lib/dedupe';
import type { SourceGroupId } from '../../src/lib/sourceGroups';
import { FULL_WIDTH, GRID_WIDTH, GRID_WIDTHS, fullOrigin, gridOrigin, originalOrigin, proxyPath } from '../../src/lib/gridImage';

/* Data layer: one Pin shape for everything the grid shows, whether it comes
   from the open-web search API or from a jschan board. */

export interface Pin {
  id: string;
  thumb: string;
  srcset?: string;
  full: string;
  /** the untouched file, for downloads (the viewer's copy may be resized) */
  orig?: string;
  w?: number;
  h?: number;
  title: string;
  source: string;
  /** external page, or a thread route for board posts */
  href?: string;
  thread?: { board: string; id: number };
  mature?: boolean;
  /** a poster's or labeller's content warning: shown blurred until tapped */
  warn?: string;
  /** width ÷ height, when its source doesn't give a size but the tile's shape is known */
  ratio?: number;
  /** dominant colour (placeholder while loading) and 0–100 quality, when probed */
  color?: string;
  score?: number;
  /** canonical image identities (see src/lib/dedupe.ts) */
  keys?: string[];
  /** 'ai' = evidence of AI generation, 'likely' = generator-sized only */
  ai?: 'ai' | 'likely' | 'camera' | 'unknown';
  /** a few readable subject tags (each one a search) and who made it */
  tags?: string[];
  creator?: string;
  /** the server's 64-bit difference hash (hex), when the picture was probed */
  dh?: string;
  /** moving pictures: 'gif' loops silently for everyone, 'video' only shows with Videos on */
  media?: 'gif' | 'video';
  /** where it plays from: /api/stream (relayed from the source, never stored) or a board's own file */
  stream?: string;
  /** the file's MIME type, when known */
  streamType?: string;
  /** its height in pixels, when known (the quality menu's label) */
  streamH?: number;
  /** other copies of the clip (sizes, formats), best first: the player falls back or switches to them */
  alts?: { stream: string; type: string; h?: number }[];
  /** seconds */
  dur?: number;
  /** For you: why it's here (their interest, next door to one, or something else entirely) */
  why?: { k: 'taste' | 'near' | 'new'; l?: string };
  /** an app's screen: which app (Apps, web/src/apps.tsx) */
  app?: string;
}

export interface Collection {
  id: string;
  name: string;
  /** its canvas, once opened as one (personal: the edit key travels with your synced collections) */
  canvas?: { id: string; key: string };
  note?: string;
  pins: Pin[];
  created: number;
  updated: number;
}

export interface Board {
  _id: string;
  settings: { name: string; description?: string; sfw?: boolean };
}

export interface ChanFile {
  filename: string;
  hash: string;
  thumbextension?: string;
  hasThumb?: boolean;
  spoiler?: boolean;
  mimetype?: string;
  originalFilename?: string;
  sizeString?: string;
  size?: number;
  geometry?: { width?: number; height?: number; thumbwidth?: number; thumbheight?: number };
}

export interface ChanPost {
  board: string;
  postId: number;
  thread?: number | null;
  subject?: string | null;
  name?: string;
  tripcode?: string | null;
  capcode?: string | null;
  message?: string | null;
  nomarkup?: string | null;
  date: string;
  bumped?: string;
  files: ChanFile[];
  replyposts?: number;
  replyfiles?: number;
  sticky?: number;
  locked?: number;
  replies?: ChanPost[];
}

interface WebImage {
  id: string;
  source: string;
  sourceName: string;
  title: string;
  pageUrl: string;
  thumbUrl: string;
  fullUrl: string;
  originalUrl?: string;
  width?: number;
  height?: number;
  ratio?: number;
  mature?: boolean;
  warning?: string;
  quality?: { score: number; tier: string; dominant: string; width?: number; height?: number; dhash?: string };
  ai?: 'ai' | 'likely' | 'camera' | 'unknown';
  tags?: string[];
  creator?: string;
  media?: 'gif' | 'video';
  streamUrl?: string;
  streamSig?: string;
  streamType?: string;
  streamH?: number;
  streamAlts?: { url: string; sig: string; type: string; h?: number }[];
  duration?: number;
  why?: Pin['why'];
}

/** Sources whose images live on arbitrary hosts (fediverse instances, crawls). */


/**
 * A dropped connection or a server that's restarting (502, 503, 504) is asked again, a few
 * times over about ten seconds, before anyone hears of it. Nothing asked through here changes
 * anything on the server, so asking twice is safe.
 */
const AGAIN = [500, 1500, 3000, 5000];
async function json<T>(url: string, init?: RequestInit): Promise<T> {
  for (let i = 0; ; i++) {
    let res: Response | null = null;
    let err: unknown;
    try {
      res = await fetch(url, { ...init, headers: { Accept: 'application/json', ...(init?.headers || {}) } });
    } catch (e) {
      err = e;
    }
    if (res?.ok) return (await res.json()) as T;
    const passing = res ? res.status >= 502 && res.status <= 504 : navigator.onLine !== false && (err as Error)?.name !== 'AbortError' && (err as Error)?.name !== 'TimeoutError';
    if (!passing || i >= AGAIN.length) throw res ? new Error(`HTTP ${res.status}`) : err;
    await new Promise((r) => setTimeout(r, AGAIN[i]));
  }
}

const TAG_NOISE = /^(the|and|of|imageboard|openchan|(?:animals|cars|characters|electronics|food|furniture|nature|news|places|science|sports|weapons)-[a-z]+|art-abstract|fashion-style|cultural-heritage-history|picture|pictures|images|photos|photograph|photographs|pic|img|untitled|misc|other|uncategorized|featured|public domain|fediverse|forum|social|pics|design reference|museum|archive|general|wallpaper|photo|photography|image|art|design|2k|4k|hd|full hd|low-res|sharp|graphic|blurry|vivid|monochrome|dark|light|landscape|portrait|square|tall|wide|panorama|paper fiber product|modern movement|prints and drawings)$|^(pd|cc)[- ]|[:_/=|#]|\d{3,}/;

/** Subject tags worth showing in the viewer: not licence marks, not the caption's own words. */
function pinTags(it: WebImage): string[] | undefined {
  const tags = (it.tags ?? []).map((t) => t.toLowerCase().trim());
  const words = new Set((it.title || '').toLowerCase().split(/[^\p{L}\p{N}]+/u));
  // some sources "tag" a post with its caption's words
  if (tags.length >= 3 && tags.slice(0, 4).every((t) => words.has(t))) return undefined;
  const out: string[] = [];
  for (const t of tags) {
    if (t.length < 3 || t.length > 26 || TAG_NOISE.test(t) || out.includes(t)) continue;
    out.push(t);
    if (out.length >= 6) break;
  }
  return out.length ? out : undefined;
}

function webPin(it: WebImage): Pin {
  const local = it.thumbUrl.startsWith('/');
  const chan = it.source === 'openchan' ? it.pageUrl.match(/^\/(\w+)\/thread\/(\d+)\.html/) : null;
  const grid = gridOrigin(it);
  const big = fullOrigin(it);
  const raw = originalOrigin(it);
  return {
    id: it.id,
    // the server pre-caches exactly these variants (src/lib/gridImage.ts)
    thumb: local ? it.thumbUrl : proxyPath(grid.url, GRID_WIDTH, grid.any),
    srcset: local ? undefined : GRID_WIDTHS.map((w) => `${proxyPath(grid.url, w, grid.any)} ${w}w`).join(', '),
    full: it.fullUrl.startsWith('/') ? it.fullUrl : proxyPath(big.url, FULL_WIDTH, big.any),
    orig: raw.url.startsWith('/') ? raw.url : proxyPath(raw.url, undefined, raw.any),
    // the probe measured the real file; metadata sizes are sometimes a preview's
    w: it.quality?.width || it.width,
    h: it.quality?.height || it.height,
    ...(it.ratio ? { ratio: it.ratio } : {}),
    title: it.title,
    tags: pinTags(it),
    creator: it.creator || undefined,
    source: it.sourceName,
    href: chan ? undefined : it.pageUrl,
    thread: chan ? { board: chan[1], id: Number(chan[2]) } : undefined,
    mature: it.mature,
    warn: it.warning || undefined,
    color: it.quality?.dominant,
    score: it.quality?.score,
    keys: keysOf(it),
    ai: it.ai,
    dh: it.quality?.dhash,
    ...(it.why ? { why: it.why } : {}),
    ...streamOf(it),
  };
}

/** The relay address the server signed for this picture's moving version. */
function streamOf(it: WebImage): Partial<Pin> {
  if (!it.media || !it.streamUrl) return {};
  const local = it.streamUrl.startsWith('/');
  if (!local && !it.streamSig) return {};
  const ref = it.pageUrl && /^https?:/.test(it.pageUrl) ? it.pageUrl : '';
  const relay = (url: string, sig: string) => {
    const p = new URLSearchParams({ url, sig });
    if (ref) p.set('ref', ref);
    return `/api/stream?${p}`;
  };
  const alts = local ? [] : (it.streamAlts ?? []).filter((a) => a.url && a.sig).map((a) => ({ stream: relay(a.url, a.sig), type: a.type, h: a.h }));
  return {
    media: it.media,
    stream: local ? it.streamUrl : relay(it.streamUrl, it.streamSig ?? ''),
    streamType: it.streamType,
    streamH: it.streamH,
    alts: alts.length ? alts : undefined,
    dur: it.duration || undefined,
  };
}

export const fileThumb = (f: ChanFile) =>
  f.spoiler ? '/file/spoiler.png' : f.hasThumb && f.thumbextension ? `/file/thumb/${f.hash}${f.thumbextension}` : `/file/${f.filename}`;

export const isImage = (f: ChanFile) => !f.mimetype || f.mimetype.startsWith('image/');
/** Pictures, GIFs and video go in the viewer; sound, text, PDFs and the rest have their own (filekinds.tsx). */
export const isViewable = (f: ChanFile) => !f.mimetype || /^(image|video)\//.test(f.mimetype);
const isVideo = (f: ChanFile) => !!f.mimetype?.startsWith('video/');

export function postPins(post: ChanPost): Pin[] {
  return post.files.filter(isViewable).map((f, i) => ({
    id: `${post.board}:${post.postId}:${i}`,
    thumb: fileThumb(f),
    full: isImage(f) && f.mimetype !== 'image/gif' ? `/file/${f.filename}` : fileThumb(f),
    // the boards' own uploads: they play from the board, no relay needed
    ...(isVideo(f) || f.mimetype === 'image/gif'
      ? { media: isVideo(f) ? ('video' as const) : ('gif' as const), stream: `/file/${f.filename}`, streamType: f.mimetype }
      : {}),
    w: f.geometry?.width,
    h: f.geometry?.height,
    title: post.subject || post.nomarkup?.split('\n')[0]?.slice(0, 90) || `/${post.board}/ No. ${post.postId}`,
    source: `/${post.board}/`,
    thread: { board: post.board, id: post.thread || post.postId },
    keys: [imageKey(`/file/${f.filename}`) ?? `chan:${f.hash}`],
  }));
}

export interface Filters {
  color?: string;
  shape?: 'portrait' | 'landscape' | 'square';
  hd?: boolean;
  kind?: 'photo' | 'graphic';
  /** one group of sources only (src/lib/sourceGroups.ts) */
  from?: SourceGroupId;
  /** results in another order: newest added, or biggest, first */
  sort?: 'new' | 'large';
  /** Videos is on: clips join the feed (not a filter the row shows; it's a setting) */
  video?: boolean;
}

export const COLOURS: { id: string; hex: string }[] = [
  { id: 'red', hex: '#d8453b' }, { id: 'orange', hex: '#ec8a2f' }, { id: 'yellow', hex: '#ecc94b' }, { id: 'green', hex: '#4a9b5a' },
  { id: 'teal', hex: '#2c9c96' }, { id: 'blue', hex: '#3f6fd8' }, { id: 'purple', hex: '#8a5cc9' }, { id: 'pink', hex: '#e57fb0' },
  { id: 'brown', hex: '#8b5e3c' }, { id: 'black', hex: '#161616' }, { id: 'white', hex: '#f4f4f2' }, { id: 'grey', hex: '#9a9a9a' },
];

export const filtersKey = (f: Filters) => [f.color, f.shape, f.hd ? 'hd' : '', f.kind, f.from, f.sort].filter(Boolean).join('|');

export interface Related {
  label: string;
  q: string;
}

export async function search(q: string, page: number, mature: boolean, showAi = false, f: Filters = {}, fast = false): Promise<Pin[]> {
  return (await searchPage(q, page, mature, showAi, f, fast)).pins;
}

export interface SearchPage {
  pins: Pin[];
  related: Related[];
  /** false: the quick index half of the page (`fast`); the full page is still coming */
  complete: boolean;
  /** like:<id> pages: the picture they start from */
  origin?: Pin;
  /** searches about interfaces, or for an app by name: its screens */
  apps?: AppCard[];
  /** came out short while the server was still looking: ask again in a moment */
  short?: boolean;
  /** the server was still looking: the same page has more in a moment */
  partial?: boolean;
  /** "more like this" has nothing further */
  end?: boolean;
}

/**
 * Pages asked for in the last minute, by address: a topic chip starts its search on
 * touch-down and the feed it opens picks up the same request, already under way.
 */
const pageCache = new Map<string, { at: number; p: Promise<SearchPage> }>();

function filterParams(p: URLSearchParams, mature: boolean, showAi: boolean, f: Filters) {
  if (mature) p.set('mature', '1');
  if (!showAi) p.set('ai', 'hide');
  if (f.color) p.set('color', f.color);
  if (f.shape) p.set('shape', f.shape);
  if (f.hd) p.set('hd', '1');
  if (f.kind) p.set('kind', f.kind);
  if (f.from) p.set('from', f.from);
  if (f.video) p.set('video', '1');
  if (f.sort) p.set('sort', f.sort);
}

/** A results page plus the refinements the server found in it. */
export function searchPage(q: string, page: number, mature: boolean, showAi = false, f: Filters = {}, fast = false): Promise<SearchPage> {
  const p = new URLSearchParams({ q, page: String(page) });
  filterParams(p, mature, showAi, f);
  // fast: the index half of the page only (~0.1 s), painted while live sources answer
  if (fast) p.set('fast', '1');
  const url = `/api/search?${p}`;
  const hit = pageCache.get(url);
  if (hit && Date.now() - hit.at < 60_000) return hit.p;
  const req = json<{ results: WebImage[]; related?: Related[]; complete?: boolean; partial?: boolean; end?: boolean; origin?: WebImage; apps?: AppCard[] }>(url).then((d) => ({
    pins: d.results.filter((r) => r.thumbUrl || r.fullUrl).map(webPin),
    related: d.related ?? [],
    complete: d.complete !== false,
    origin: d.origin ? webPin(d.origin) : undefined,
    apps: d.apps,
    short: !!d.partial && d.results.length < 12,
    partial: !!d.partial,
    end: !!d.end,
  }));
  void req.then((r) => (r.short || (r.partial && q.startsWith('like:'))) && pageCache.get(url)?.p === req && pageCache.delete(url), () => {});
  req.catch(() => pageCache.get(url)?.p === req && pageCache.delete(url));
  pageCache.set(url, { at: Date.now(), p: req });
  while (pageCache.size > 24) pageCache.delete(pageCache.keys().next().value as string);
  return req;
}

/**
 * A page in two steps: the index half at once (`onFirst`), then the whole page. When the
 * server already has the whole page, the first answer is it and there is no second request.
 */
export async function searchInSteps(
  q: string,
  page: number,
  mature: boolean,
  showAi: boolean,
  f: Filters,
  onFirst: (first: SearchPage) => void,
): Promise<SearchPage> {
  // the full page is asked for as soon as it's clear the quick half has work to do, not after it:
  // on a search nobody made lately that's a second saved. An answer the edge holds beats the timer.
  let full: Promise<SearchPage> | null = null;
  let whole = false;
  let arrived!: (v: null) => void;
  const fullIn = new Promise<null>((r) => (arrived = r));
  const askFull = () =>
    (full ??= searchPage(q, page, mature, showAi, f).then((r) => {
      whole = true;
      arrived(null);
      return r;
    }));
  const timer = setTimeout(() => void askFull().catch(() => {}), 180);
  const quick = searchPage(q, page, mature, showAi, f, true).then(
    (first) => {
      clearTimeout(timer);
      if (first.complete) return first;
      if (first.pins.length && !whole) onFirst(first);
      return null;
    },
    // the full request says whether the server is reachable
    () => null,
  );
  // whichever has the whole page first
  const done = await Promise.race([quick, fullIn]);
  return done ?? askFull();
}

/* ---------------- For you (server/foryou.ts) ---------------- */

export interface TasteSeed {
  id: string;
  t: string;
  g?: string[];
  w: number;
}
export interface Interest {
  key: string;
  label: string;
  share: number;
}
export const pinSeed = (p: Pin): { id: string; t: string; g?: string[] } => ({ id: p.id, t: (p.title || '').slice(0, 120), ...(p.tags?.length ? { g: p.tags } : {}) });
export const featureKeyOf = (label: string) => label.toLowerCase().trim();

export async function forYou(
  taste: { seeds: TasteSeed[]; avoid: TasteSeed[]; mute: string[]; mix: number; seen: string[] },
  mature: boolean,
  showAi: boolean,
  f: Filters,
): Promise<{ pins: Pin[]; interests: Interest[] }> {
  const p = new URLSearchParams();
  filterParams(p, mature, showAi, f);
  const d = await json<{ results: WebImage[]; interests: Interest[] }>(`/api/foryou?${p}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...taste, n: 60 }),
    signal: AbortSignal.timeout(25_000),
  });
  return { pins: d.results.map(webPin), interests: d.interests };
}

/* ---------------- app screens (server/apps.ts) ---------------- */

export interface Shot {
  s: string;
  l: string;
  w?: number;
  h?: number;
  pad?: boolean;
}
export interface AppCard {
  id: string;
  platform: 'ios' | 'mac' | 'desktop' | 'web';
  name: string;
  maker: string;
  genre: string;
  icon: string;
  shots: Shot[];
  screens: number;
}
export interface AppFull extends Omit<AppCard, 'screens'> {
  url: string;
  blurb: string;
}
export interface AppList {
  apps: AppCard[];
  total: number;
  genres: { id: string; n: number }[];
  platforms: { id: AppCard['platform']; label: string }[];
}
export function listApps(o: { q?: string; platform?: string; genre?: string; offset?: number }): Promise<AppList> {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v) p.set(k, String(v));
  return json<AppList>(`/api/apps?${p}`);
}
export const getApp = (id: string) => json<{ app: AppFull; like: AppCard[] }>(`/api/apps/${encodeURIComponent(id)}`);
export const shotThumb = (s: Shot) => proxyPath(s.s, GRID_WIDTH);
/** One of an app's screens as a picture: it can be saved, collected, posted and put on a canvas. */
export function shotPin(a: Pick<AppFull, 'id' | 'name' | 'genre' | 'maker' | 'platform'> & { url?: string }, s: Shot, i: number): Pin {
  const [w, h] = s.w && s.h ? [s.w, s.h] : a.platform === 'mac' ? [2880, 1800] : s.pad ? [2048, 2732] : [1290, 2796];
  return {
    id: `app:${a.id}:${i}`,
    thumb: shotThumb(s),
    full: proxyPath(s.l, FULL_WIDTH),
    orig: proxyPath(s.l),
    w,
    h,
    title: `${a.name}, screen ${i + 1}`,
    creator: a.maker,
    source: { ios: 'App Store', mac: 'Mac App Store', desktop: 'Flathub', web: 'WordPress themes' }[a.platform],
    href: a.url,
    tags: [a.genre.toLowerCase(), 'user interface', ...(a.platform === 'web' ? ['web design'] : ['app screen'])],
    app: a.id,
    keys: [`app:${s.l}`],
  };
}

/** Search-box suggestions (tags and earlier searches that start with what's typed). */
const suggestCache = new Map<string, Promise<string[]>>();
export function suggest(q: string, mature = false): Promise<string[]> {
  const k = q.toLowerCase().replace(/\s+/g, ' ').trimStart();
  if (k.trim().length < 2) return Promise.resolve([]);
  const ck = `${mature ? 1 : 0}:${k}`;
  let p = suggestCache.get(ck);
  if (!p) {
    p = json<{ suggestions: { q: string }[] }>(`/api/suggest?q=${encodeURIComponent(k)}${mature ? '&mature=1' : ''}`)
      .then((d) => d.suggestions.map((s) => s.q))
      .catch(() => []);
    suggestCache.set(ck, p);
    if (suggestCache.size > 300) suggestCache.delete(suggestCache.keys().next().value!);
  }
  return p;
}

let boardsCache: Promise<Board[]> | null = null;
export const refreshBoards = () => {
  boardsCache = null;
};
export function boards(): Promise<Board[]> {
  boardsCache ??= json<{ boards: Board[] }>('/boards.json')
    .then((d) => d.boards ?? [])
    .catch((err) => {
      boardsCache = null; // a failed fetch is retried next time, not remembered
      throw err;
    });
  return boardsCache;
}

export async function catalog(board: string): Promise<ChanPost[]> {
  return json<ChanPost[]>(`/${board}/catalog.json`).catch(() => []);
}

export async function allCatalogs(): Promise<ChanPost[]> {
  const bs = await boards();
  const lists = await Promise.all(bs.map((b) => catalog(b._id)));
  return lists.flat().sort((a, b) => Date.parse(b.bumped ?? b.date) - Date.parse(a.bumped ?? a.date));
}

export async function thread(board: string, id: number): Promise<ChanPost> {
  return json<ChanPost>(`/${board}/thread/${id}.json?t=${Date.now()}`);
}

export interface PostResult {
  ok: boolean;
  postId?: number;
  message?: string;
  link?: string;
}

/** Post through jschan's own form endpoint (multipart, JSON reply). */
export async function submitPost(board: string, form: FormData): Promise<PostResult> {
  const res = await fetch(`/forms/board/${board}/post`, {
    method: 'POST',
    body: form,
    headers: { Accept: 'application/json', 'X-Using-XHR': 'true' },
  });
  let body: Record<string, unknown> = {};
  try {
    body = await res.json();
  } catch {
    /* html error page */
  }
  if (res.ok && typeof body.postId === 'number') return { ok: true, postId: body.postId };
  const message =
    (typeof body.message === 'string' && body.message) ||
    (Array.isArray(body.messages) && body.messages.join(' ')) ||
    (typeof body.title === 'string' && body.title) ||
    `Post failed (${res.status})`;
  const link = (body.link as { href?: string } | undefined)?.href;
  return { ok: false, message, link };
}

/* ================================ accounts ================================ */

export interface Me {
  username: string;
  /** an openchan admin (the gate decides) */
  admin?: boolean;
  created: number;
  hasPassword: boolean;
  passkeys: { id: number; name: string; created: number; lastUsed: number | null }[];
}

/** Anubis answered instead of us: the page has to be (re)loaded to solve its check. */
export class ChallengeNeeded extends Error {}

async function authCall<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    credentials: 'same-origin',
    headers: body === undefined ? { Accept: 'application/json' } : { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const type = res.headers.get('content-type') || '';
  if (!type.includes('application/json')) throw new ChallengeNeeded('verification needed');
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `Failed (${res.status})`);
  return data as T;
}

export const auth = {
  me: () => authCall<{ user: Me | null }>('/auth/me').then((d) => d.user),
  register: (username: string, password: string) =>
    authCall<{ user: Me }>('/auth/register', 'POST', { username, password }).then((d) => d.user),
  login: (username: string, password: string) =>
    authCall<{ user: Me }>('/auth/login', 'POST', { username, password }).then((d) => d.user),
  logout: () => authCall('/auth/logout', 'POST', {}),
  setPassword: (current: string, next: string) =>
    authCall<{ user: Me }>('/auth/password', 'POST', { current, new: next }).then((d) => d.user),
  removePasskey: (id: number) => authCall<{ user: Me }>(`/auth/passkey/${id}`, 'DELETE', {}).then((d) => d.user),
  deleteAccount: (username: string) => authCall('/auth/delete', 'POST', { username }),
  createBoard: (b: { uri: string; name: string; description: string }) =>
    authCall<{ uri: string }>('/auth/boards', 'POST', b).then((d) => {
      // jschan caches its board list for ~60 s: show the new board right away
      const created: Board = { _id: d.uri, settings: { name: b.name, description: b.description } };
      boardsCache = json<{ boards: Board[] }>('/boards.json')
        .then((r) => r.boards ?? [])
        .catch(() => [] as Board[])
        .then((list) => (list.some((x) => x._id === d.uri) ? list : [...list, created]));
      return d.uri;
    }),
  getSaved: () => authCall<{ saved: Pin[] }>('/auth/saved').then((d) => d.saved),
  putSaved: (saved: Pin[]) => authCall('/auth/saved', 'PUT', { saved }),
  getCollections: () => authCall<{ collections: Collection[] }>('/auth/collections').then((d) => d.collections),
  putCollections: (collections: Collection[]) => authCall('/auth/collections', 'PUT', { collections }),
};

/* ---- passkeys (WebAuthn JSON ⇄ ArrayBuffer) ---- */

const b64uToBuf = (s: string) => {
  const b = s.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b + '='.repeat((4 - (b.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0)).buffer;
};
const bufToB64u = (b: ArrayBuffer | null | undefined) =>
  b ? btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') : null;

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export const passkeysSupported = () => typeof window !== 'undefined' && !!window.PublicKeyCredential;

export async function passkeyRegister(username: string, name: string): Promise<Me> {
  const { state, options } = await authCall<{ state: string; options: Json }>('/auth/passkey/register/start', 'POST', { username });
  const pk = { ...options.publicKey };
  pk.challenge = b64uToBuf(pk.challenge);
  pk.user = { ...pk.user, id: b64uToBuf(pk.user.id) };
  pk.excludeCredentials = (pk.excludeCredentials || []).map((c: Json) => ({ ...c, id: b64uToBuf(c.id) }));
  const cred = (await navigator.credentials.create({ publicKey: pk })) as PublicKeyCredential | null;
  if (!cred) throw new Error('Passkey setup was cancelled.');
  const r = cred.response as AuthenticatorAttestationResponse;
  const credential = {
    id: cred.id,
    rawId: bufToB64u(cred.rawId),
    type: cred.type,
    response: {
      clientDataJSON: bufToB64u(r.clientDataJSON),
      attestationObject: bufToB64u(r.attestationObject),
      transports: r.getTransports?.() ?? undefined,
    },
    extensions: cred.getClientExtensionResults(),
  };
  return authCall<{ user: Me }>('/auth/passkey/register/finish', 'POST', { state, credential, name }).then((d) => d.user);
}

export async function passkeyLogin(username: string): Promise<Me> {
  const { state, options } = await authCall<{ state: string; options: Json }>('/auth/passkey/login/start', 'POST', { username });
  const pk = { ...options.publicKey };
  pk.challenge = b64uToBuf(pk.challenge);
  pk.allowCredentials = (pk.allowCredentials || []).map((c: Json) => ({ ...c, id: b64uToBuf(c.id) }));
  const cred = (await navigator.credentials.get({ publicKey: pk })) as PublicKeyCredential | null;
  if (!cred) throw new Error('Sign-in was cancelled.');
  const r = cred.response as AuthenticatorAssertionResponse;
  const credential = {
    id: cred.id,
    rawId: bufToB64u(cred.rawId),
    type: cred.type,
    response: {
      authenticatorData: bufToB64u(r.authenticatorData),
      clientDataJSON: bufToB64u(r.clientDataJSON),
      signature: bufToB64u(r.signature),
      userHandle: bufToB64u(r.userHandle),
    },
    extensions: cred.getClientExtensionResults(),
  };
  return authCall<{ user: Me }>('/auth/passkey/login/finish', 'POST', { state, credential }).then((d) => d.user);
}

/** Admin and moderator endpoints (same-origin session cookie). */
export async function adminCall<T = Record<string, unknown>>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method: body === undefined ? 'GET' : 'POST',
    credentials: 'same-origin',
    headers: body === undefined ? { Accept: 'application/json' } : { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error || `Failed (${res.status})`);
  return data;
}
