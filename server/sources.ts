import type { SourceInfo, StreamAlt, WebImage, WebSourceId } from '../src/types';
import { judge, tagContent } from '../src/lib/contentTags';
import { fromContentWarning, fromLabels } from '../src/lib/warnings';
import { minorRisk } from '../src/lib/minors';
import { hit, ruleOn } from './rules';
import { extraInstances, sourceDisabled } from './adminSettings';
import { keysOf } from '../src/lib/dedupe';
import { hasMediaIntent, MEDIA_SOURCES, type Topic } from '../src/lib/categories';
import {
  USER_AGENT,
  cleanTag,
  cleanTags,
  fetchJson,
  hostOf,
  keywordsOf,
  stripHtml,
  titleCase,
  truncate,
  uniq,
} from './util';
import { ARENA_API, arenaHeaders, arenaImage, type V3Block, type V3Page } from './arena';
import { coub, e621, fourchan, inaturalist, konachan, mimeOf, peertube, safebooru, yandere } from './moreSources';
import type { Answers } from './answers';
import { deviantart, rumsey, scryfall } from './galleries';
import { artstation, derpibooru, desuarchive, digitalnz, furbooru, gelbooru, mia, redgifs, rule34, sketchfab, smithsonian, wikiart, xbooru } from './cornerSources';

export interface RunOpts {
  mature: boolean;
  /** set when the query is one of the creative topics: hashtags, channels, instances */
  topic?: Topic;
  /** bulk crawls ask for bigger pages; adapters clamp to what the API allows */
  perPage?: number;
  /** the viewer turned Videos on: video-only sources run and adapters may ask for clips (GIFs come regardless) */
  video?: boolean;
}

const per = (opts: RunOpts | undefined, normal: number, max: number) => (opts?.perPage ? Math.min(opts.perPage, max) : normal);

/** Sources that search by hashtag/channel (they read opts.topic) rather than by keyword. */
const TOPIC_NATIVE = new Set(['mastodon', 'pixelfed', 'misskey', 'bluesky', 'arena']);

export interface SourceResult {
  items: WebImage[];
  total?: number;
}

type Adapter = (query: string, page: number, opts: RunOpts) => Promise<SourceResult>;

interface SourceDef {
  id: WebSourceId;
  label: string;
  blurb: string;
  homepage: string;
  /** When set, the source only runs if this env var is present. */
  requiresKey?: string;
  /** True when the source can return mature items under the 18+ flag. */
  matureCapable?: boolean;
  /** too slow for a live search (seconds per request): only the crawler asks it, by name */
  crawlOnly?: boolean;
  /** returns only clips: asked only when Videos is on (opts.video) */
  videoOnly?: boolean;
  /** has no search to ask: its pictures come from the index (server/walks.ts) */
  indexOnly?: boolean;
  adapter: Adapter;
}

/* ------------------------------------------------------------------ */
/* OpenChan boards (jschan, same origin)                               */
/* ------------------------------------------------------------------ */

const JSCHAN_URL = (process.env.JSCHAN_URL || 'http://127.0.0.1:4180').replace(/\/+$/, '');

interface JsBoard { _id: string; settings: { name: string; sfw?: boolean; description?: string }; tags?: string[] }
interface JsFile { filename: string; hash: string; thumbextension?: string; hasThumb?: boolean; spoiler?: boolean;
  geometry?: { width?: number; height?: number } }
interface JsThread { board: string; postId: number; subject?: string | null; nomarkup?: string | null; name?: string;
  date: string; bumped?: string; files: JsFile[]; replyposts?: number }

let chanCache: { at: number; items: { board: JsBoard; thread: JsThread }[] } | null = null;

async function chanThreads(): Promise<{ board: JsBoard; thread: JsThread }[]> {
  if (chanCache && Date.now() - chanCache.at < 20_000) return chanCache.items;
  const headers = { 'x-forwarded-host': 'openchan.app' };
  const { boards } = await fetchJson<{ boards: JsBoard[] }>(`${JSCHAN_URL}/boards.json`, { timeout: 4000, headers });
  const lists = await Promise.all(
    (boards ?? []).map(async (board) => {
      const threads = await fetchJson<JsThread[]>(`${JSCHAN_URL}/${board._id}/catalog.json`, { timeout: 4000, headers }).catch(
        () => [] as JsThread[],
      );
      return threads.map((thread) => ({ board, thread }));
    }),
  );
  const items = lists.flat();
  chanCache = { at: Date.now(), items };
  return items;
}

const openchanBoards: Adapter = async (query, page) => {
  if (page > 1) return { items: [] };
  const words = query.toLowerCase().split(/\s+/).filter((w) => w.length > 1);
  const all = await chanThreads();
  const items: WebImage[] = [];
  for (const { board, thread: t } of all) {
    const f = t.files?.[0];
    if (!f || f.spoiler) continue;
    const hay = `${board._id} ${board.settings.name} ${board.settings.description ?? ''} ${t.subject ?? ''} ${t.nomarkup ?? ''}`.toLowerCase();
    if (words.length && !words.some((w) => hay.includes(w))) continue;
    const thumb = f.hasThumb && f.thumbextension ? `/file/thumb/${f.hash}${f.thumbextension}` : `/file/${f.filename}`;
    const adult = /nsfw|18\+|adult|porn/i.test(`${board._id} ${board.settings.name} ${(board.tags ?? []).join(' ')}`);
    items.push({
      id: `openchan:${t.board}:${t.postId}`,
      source: 'openchan',
      sourceName: `OpenChan /${t.board}/`,
      nativeId: `${t.board}/${t.postId}`,
      title: truncate(t.subject || (t.nomarkup ?? '').split('\n')[0] || `/${t.board}/ No. ${t.postId}`, 90),
      creator: t.name || 'Anonymous',
      date: t.date,
      license: 'Posted anonymously on OpenChan',
      pageUrl: `/${t.board}/thread/${t.postId}.html`,
      thumbUrl: thumb,
      fullUrl: `/file/${f.filename}`,
      width: f.geometry?.width,
      height: f.geometry?.height,
      description: truncate(t.nomarkup ?? '', 240),
      tags: uniq(['openchan', 'imageboard', t.board, ...keywordsOf(`${t.subject ?? ''} ${t.nomarkup ?? ''}`, 8)]),
      mature: adult || undefined,
      sourceQuery: query,
    });
  }
  items.sort((a, b) => Date.parse(b.date ?? '') - Date.parse(a.date ?? ''));
  return { items: items.slice(0, 40), total: items.length };
};

/* ------------------------------------------------------------------ */
/* Bluesky (public search, image posts)                                */
/* ------------------------------------------------------------------ */


interface BskyImage { thumb?: string; fullsize?: string; alt?: string; aspectRatio?: { width?: number; height?: number } }
/** an image set, a video (HLS playlist + poster), or a link card (GIF services post .gif links) */
interface BskyEmbed {
  $type?: string;
  images?: BskyImage[];
  playlist?: string;
  thumbnail?: string;
  alt?: string;
  presentation?: string;
  aspectRatio?: { width?: number; height?: number };
  external?: { uri?: string; title?: string; description?: string; thumb?: string };
}
export interface BskyPost {
  uri: string;
  author?: { handle?: string; displayName?: string; labels?: { val: string }[] };
  record?: { text?: string; createdAt?: string };
  embed?: BskyEmbed & { media?: BskyEmbed };
  labels?: { val: string }[];
  likeCount?: number;
}

/** A post's clip (video embed, also inside a quote) or GIF link card, with its still poster. */
export function bskyMoving(post: BskyPost): { media: 'gif' | 'video'; url: string; type: string; poster: string; alt: string; width?: number; height?: number } | null {
  const e = post.embed;
  const video = e?.playlist ? e : e?.media?.playlist ? e.media : undefined;
  if (video?.playlist && video.thumbnail)
    return {
      // Bluesky's own GIF uploads are silent loops posted as video with presentation 'gif'
      media: video.presentation === 'gif' ? 'gif' : 'video',
      url: video.playlist,
      type: 'application/vnd.apple.mpegurl',
      poster: video.thumbnail,
      alt: video.alt ?? '',
      width: video.aspectRatio?.width,
      height: video.aspectRatio?.height,
    };
  const ext = e?.external ?? e?.media?.external;
  if (ext?.uri && ext.thumb) {
    let u: URL;
    try {
      u = new URL(ext.uri);
    } catch {
      return null;
    }
    if (!/\.gif$/i.test(u.pathname)) return null;
    // GIF services put the size in the link (Tenor, Klipy: ?hh=…&ww=…)
    const ww = parseInt(u.searchParams.get('ww') ?? '', 10) || undefined;
    const hh = parseInt(u.searchParams.get('hh') ?? '', 10) || undefined;
    const alt = (ext.description ?? '').replace(/^Alt:\s*/i, '') || ext.title || '';
    return { media: 'gif', url: ext.uri, type: 'image/gif', poster: ext.thumb, alt, width: ww, height: hh };
  }
  return null;
}

const bluesky: Adapter = async (query, page, opts) => {
  const limit = per(opts, 50, 100);
  // topics: hashtag searches return far more relevant image posts than plain text
  const queries = opts.topic ? opts.topic.tags.slice(0, 3).map((t) => `#${t}`) : [query];
  const pages = await Promise.all(
    queries.map((q) => {
      const params = new URLSearchParams({ q, limit: String(limit), sort: 'top' });
      if (page > 1) params.set('cursor', String((page - 1) * limit));
      return fetchJson<{ posts?: BskyPost[] }>(`https://api.bsky.app/xrpc/app.bsky.feed.searchPosts?${params.toString()}`, {
        timeout: 6000,
      }).catch(() => ({ posts: [] as BskyPost[] }));
    }),
  );
  const seenPost = new Set<string>();
  const data = { posts: pages.flatMap((p) => p.posts ?? []).filter((p) => !seenPost.has(p.uri) && (seenPost.add(p.uri), true)) };
  const items: WebImage[] = [];
  for (const post of data.posts ?? []) {
    const images = post.embed?.images ?? post.embed?.media?.images ?? [];
    const moving = images.length ? null : bskyMoving(post);
    if (!images.length && !moving) continue;
    const labels = [...(post.labels ?? []), ...(post.author?.labels ?? [])].map((l) => l.val);
    const warn = fromLabels(labels);
    const adult = !!warn.mature;
    if (adult && !opts.mature) continue;
    const rkey = post.uri.split('/').pop() ?? '';
    const handle = post.author?.handle ?? 'unknown';
    const text = (post.record?.text ?? '').replace(/\s+/g, ' ').trim();
    if (moving) {
      items.push({
        id: `bluesky:${rkey}:0`,
        source: 'bluesky',
        sourceName: 'Bluesky',
        via: `@${handle}`,
        nativeId: `${rkey}:0`,
        title: truncate(moving.alt || text || `Post by @${handle}`, 90),
        creator: post.author?.displayName || `@${handle}`,
        date: post.record?.createdAt,
        license: 'Shared on Bluesky — credit the poster',
        pageUrl: `https://bsky.app/profile/${handle}/post/${rkey}`,
        thumbUrl: moving.poster,
        fullUrl: moving.poster,
        width: moving.width,
        height: moving.height,
        description: truncate(text, 240) || undefined,
        tags: cleanTags([...keywordsOf(`${moving.alt} ${text}`, 6), 'social'], 8),
        mature: adult || undefined,
        warning: warn.warning,
        media: moving.media,
        streamUrl: moving.url,
        streamType: moving.type,
        sourceQuery: query,
      });
      continue;
    }
    images.slice(0, 4).forEach((img, i) => {
      if (!img.fullsize && !img.thumb) return;
      items.push({
        id: `bluesky:${rkey}:${i}`,
        source: 'bluesky',
        sourceName: 'Bluesky',
        via: `@${handle}`,
        nativeId: `${rkey}:${i}`,
        title: truncate(img.alt || text || `Post by @${handle}`, 90),
        creator: post.author?.displayName || `@${handle}`,
        date: post.record?.createdAt,
        license: 'Shared on Bluesky — credit the poster',
        pageUrl: `https://bsky.app/profile/${handle}/post/${rkey}`,
        thumbUrl: img.fullsize || img.thumb || '',
        fullUrl: img.fullsize || img.thumb || '',
        width: img.aspectRatio?.width,
        height: img.aspectRatio?.height,
        description: truncate(text, 240) || undefined,
        tags: cleanTags([...keywordsOf(`${img.alt ?? ''} ${text}`, 6), 'social'], 8),
        mature: adult || undefined,
        warning: warn.warning,
        sourceQuery: query,
      });
    });
  }
  return { items };
};

/* ------------------------------------------------------------------ */
/* Are.na (curated public design channels)                             */
/* ------------------------------------------------------------------ */

/** Public channels checked to exist; search needs auth, channels don't. */
export const ARENA_CHANNELS: { slug: string; topics: string[] }[] = [
  { slug: 'moodboard', topics: ['moodboard', 'mood', 'inspiration', 'aesthetic'] },
  { slug: 'posters', topics: ['poster', 'posters', 'print', 'graphic design', 'gig poster'] },
  { slug: 'editorial-design', topics: ['editorial', 'magazine', 'layout', 'book design', 'typography'] },
  { slug: 'ui-design', topics: ['ui', 'interface', 'app design', 'web design', 'product design', 'dashboard'] },
  { slug: 'color', topics: ['color', 'colour', 'palette', 'gradient'] },
  { slug: 'streetwear', topics: ['streetwear', 'fashion', 'outfit', 'style', 'clothing'] },
  { slug: 'architecture', topics: ['architecture', 'building', 'interior', 'interiors'] },
  { slug: 'logos', topics: ['logo', 'logos', 'branding', 'identity', 'mark'] },
  { slug: 'identity', topics: ['identity', 'branding', 'brand'] },
  { slug: 'branding', topics: ['branding', 'brand', 'packaging'] },
  { slug: '3d', topics: ['3d', 'render', 'cgi', 'motion'] },
  { slug: 'poster-design', topics: ['poster', 'posters'] },
  { slug: 'typefaces', topics: ['typography', 'typeface', 'font', 'fonts'] },
  { slug: 'type-specimens', topics: ['typography', 'specimen', 'type'] },
  { slug: 'swiss-design', topics: ['swiss', 'poster', 'typography', 'grid'] },
  { slug: 'editorial', topics: ['editorial', 'magazine', 'layout'] },
  { slug: 'interior-inspiration', topics: ['interior', 'interiors', 'furniture'] },
  { slug: 'drawings', topics: ['drawing', 'drawings', 'illustration', 'sketch'] },
  { slug: 'exhibition-design', topics: ['exhibition', 'signage', 'wayfinding', 'branding'] },
  { slug: 'materials', topics: ['material', 'materials', 'texture'] },
];

const arenaCache = new Map<string, { at: number; blocks: V3Block[] }>();

async function arenaChannel(slug: string): Promise<V3Block[]> {
  const hit = arenaCache.get(slug);
  if (hit && Date.now() - hit.at < 6 * 3600_000) return hit.blocks;
  const blocks: V3Block[] = [];
  for (let page = 1; page <= 3; page++) {
    const data = await fetchJson<V3Page>(`${ARENA_API}/channels/${slug}/contents?per=100&page=${page}`, {
      timeout: 8000,
      headers: arenaHeaders(),
    }).catch(() => ({ data: [] }) as V3Page);
    blocks.push(...(data.data ?? []).filter((b) => b.type === 'Image' && b.image?.src));
    if (!data.meta?.has_more_pages) break;
  }
  // don't pin an outage for six hours
  if (blocks.length) arenaCache.set(slug, { at: Date.now(), blocks });
  return blocks;
}

const arena: Adapter = async (query, page, opts) => {
  if (page > 2) return { items: [] };
  const q = query.toLowerCase();
  const tokens = keywordsOf(q, 6);
  const channels = opts.topic
    ? ARENA_CHANNELS.filter((c) => opts.topic!.arena?.includes(c.slug))
    : ARENA_CHANNELS.filter((c) => c.topics.some((t) => q.includes(t) || tokens.includes(t)));
  if (opts.topic && !channels.length) return { items: [] };
  // topical channels come back whole; otherwise match block text across all of them
  const pool = channels.length ? channels : ARENA_CHANNELS;
  const lists = await Promise.all(pool.map(async (c) => ({ c, blocks: await arenaChannel(c.slug) })));
  const items: WebImage[] = [];
  for (const { c, blocks } of lists) {
    const label = { slug: c.slug, title: c.slug.replace(/-/g, ' ') };
    for (const b of blocks) {
      const it = arenaImage(b, label, query);
      if (!it) continue;
      if (!channels.length && !tokens.some((t) => `${it.title} ${it.description ?? ''}`.toLowerCase().includes(t))) continue;
      it.tags = cleanTags([label.title, ...c.topics.slice(0, 2), 'design reference'], 6);
      items.push(it);
    }
  }
  const per = 30;
  return { items: items.slice((page - 1) * per, page * per), total: items.length };
};

/* ------------------------------------------------------------------ */
/* Wellcome Collection (IIIF, mostly public domain)                     */
/* ------------------------------------------------------------------ */

interface WellcomeImage {
  id: string;
  aspectRatio?: number;
  thumbnail?: { url?: string };
  locations?: { url?: string; license?: { label?: string; url?: string } }[];
  source?: { id?: string; title?: string };
}

const wellcome: Adapter = async (query, page, opts) => {
  const params = new URLSearchParams({ query, page: String(page), pageSize: String(per(opts, 24, 100)) });
  const data = await fetchJson<{ results?: WellcomeImage[]; totalResults?: number }>(
    `https://api.wellcomecollection.org/catalogue/v2/images?${params.toString()}`,
  );
  const items: WebImage[] = [];
  for (const r of data.results ?? []) {
    const info = r.thumbnail?.url || r.locations?.[0]?.url;
    if (!info || !info.endsWith('/info.json')) continue;
    const base = info.replace(/\/info\.json$/, '');
    const ar = r.aspectRatio && r.aspectRatio > 0 ? r.aspectRatio : 1;
    const lic = r.locations?.[0]?.license;
    items.push({
      id: `wellcome:${r.id}`,
      source: 'wellcome',
      sourceName: 'Wellcome Collection',
      nativeId: r.id,
      title: truncate(stripHtml(r.source?.title ?? '') || 'Untitled', 90),
      license: lic?.label || 'Wellcome Collection — check terms',
      licenseUrl: lic?.url,
      pageUrl: r.source?.id ? `https://wellcomecollection.org/works/${r.source.id}/images?id=${r.id}` : 'https://wellcomecollection.org',
      thumbUrl: `${base}/full/640,/0/default.jpg`,
      fullUrl: `${base}/full/1600,/0/default.jpg`,
      // IIIF only gives the aspect ratio here; the quality probe fills real pixels later
      width: ar >= 1 ? 1600 : Math.round(1600 * ar),
      height: ar >= 1 ? Math.round(1600 / ar) : 1600,
      tags: cleanTags(['museum', 'archive', ...keywordsOf(r.source?.title ?? '', 4)], 6),
      sourceQuery: query,
    });
  }
  return { items, total: data.totalResults };
};

/* ------------------------------------------------------------------ */
/* Poly Haven (CC0 textures, HDRIs, models)                            */
/* ------------------------------------------------------------------ */

interface PolyAsset { type: number; name: string; tags?: string[]; categories?: string[]; max_resolution?: number[]; authors?: Record<string, string> }
let polyCache: { at: number; assets: [string, PolyAsset][] } | null = null;

const polyhaven: Adapter = async (query, page) => {
  if (!polyCache || Date.now() - polyCache.at > 24 * 3600_000) {
    const data = await fetchJson<Record<string, PolyAsset>>('https://api.polyhaven.com/assets', { timeout: 10000 });
    polyCache = { at: Date.now(), assets: Object.entries(data) };
  }
  const tokens = keywordsOf(query, 6).filter((t) => !['texture', 'textures', 'material', 'materials'].includes(t));
  const wantsAny = /\b(texture|material|hdri|pbr|3d|surface)s?\b/i.test(query);
  const KIND = ['hdri', 'texture', 'model'];
  const hits = polyCache.assets.filter(([id, a]) => {
    const hay = `${id} ${a.name} ${(a.tags ?? []).join(' ')} ${(a.categories ?? []).join(' ')}`.toLowerCase();
    return tokens.length ? tokens.every((t) => hay.includes(t)) : wantsAny;
  });
  const per = 24;
  const items: WebImage[] = hits.slice((page - 1) * per, page * per).map(([id, a]) => {
    const kind = KIND[a.type] ?? 'asset';
    // a model's preview is as tall or wide as the model: its size isn't given, so none is claimed
    const [w, h] = kind === 'hdri' ? [2048, 1024] : kind === 'texture' ? [1024, 1024] : [undefined, undefined];
    return {
      id: `polyhaven:${id}`,
      source: 'polyhaven',
      sourceName: 'Poly Haven',
      nativeId: id,
      title: `${a.name} (${kind})`,
      creator: Object.keys(a.authors ?? {}).join(', ') || undefined,
      license: 'CC0',
      licenseUrl: 'https://polyhaven.com/license',
      pageUrl: `https://polyhaven.com/a/${id}`,
      thumbUrl: kind === 'hdri' ? `https://cdn.polyhaven.com/asset_img/primary/${id}.png?height=720` : `https://cdn.polyhaven.com/asset_img/thumbs/${id}.png?width=640&height=640`,
      fullUrl: `https://cdn.polyhaven.com/asset_img/primary/${id}.png?height=1200`,
      width: w,
      height: h,
      tags: cleanTags([kind, ...(a.categories ?? []), ...(a.tags ?? [])], 8),
      sourceQuery: query,
    };
  });
  return { items, total: hits.length };
};

/* ------------------------------------------------------------------ */
/* Fediverse: Mastodon, Pixelfed (ActivityPub), Lemmy, Misskey          */
/* ------------------------------------------------------------------ */

/** "web design" → "webdesign"; hashtags are single tokens. */
function hashtagOf(query: string): string {
  return query.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '').slice(0, 60);
}

interface MastoMedia { type: string; url?: string; preview_url?: string; remote_url?: string | null; description?: string | null; meta?: { original?: { width?: number; height?: number; duration?: number } } }
export interface MastoStatus {
  id: string;
  url?: string | null;
  uri?: string;
  sensitive?: boolean;
  spoiler_text?: string;
  created_at?: string;
  content?: string;
  account?: { acct?: string; display_name?: string };
  media_attachments?: MastoMedia[];
  tags?: { name: string }[];
}

export function mastoItems(source: 'mastodon' | 'pixelfed', label: string, statuses: MastoStatus[], query: string, mature: boolean): WebImage[] {
  const items: WebImage[] = [];
  for (const s of statuses) {
    const warn = fromContentWarning(!!s.sensitive, s.spoiler_text);
    if (warn.mature && !mature) continue;
    const text = stripHtml(s.content ?? '');
    (s.media_attachments ?? []).forEach((m, i) => {
      if (!(m.url || m.remote_url)) return;
      // gifv: a GIF the instance turned into a silent looping mp4; video: a clip. Both need a still poster.
      const moving = m.type === 'gifv' ? 'gif' : m.type === 'video' ? 'video' : undefined;
      if (m.type !== 'image' && !(moving && m.preview_url)) return;
      // the instance's own copy plays more reliably than the remote original
      const file = m.url || m.remote_url || '';
      const full = moving ? m.preview_url! : file;
      const acct = s.account?.acct ?? 'unknown';
      items.push({
        id: `${source}:${s.uri || s.id}:${i}`,
        source,
        sourceName: label,
        via: `@${acct}`,
        nativeId: `${s.id}:${i}`,
        title: truncate(stripHtml(m.description ?? '') || text || `Post by @${acct}`, 90),
        creator: s.account?.display_name || `@${acct}`,
        date: s.created_at,
        license: 'Shared on the fediverse — credit the poster',
        pageUrl: s.url || s.uri || '',
        originalUrl: m.remote_url || m.url || undefined,
        thumbUrl: m.preview_url || full,
        fullUrl: full,
        width: m.meta?.original?.width,
        height: m.meta?.original?.height,
        description: truncate(text, 240) || undefined,
        tags: cleanTags([...(s.tags ?? []).map((x) => x.name), 'fediverse'], 8),
        mature: warn.mature || undefined,
        warning: warn.warning,
        media: moving,
        streamUrl: moving ? file : undefined,
        streamType: moving ? mimeOf(file) ?? 'video/mp4' : undefined,
        duration: moving === 'video' ? m.meta?.original?.duration || undefined : undefined,
        sourceQuery: query,
      });
    });
  }
  return items;
}

/** Big general instances whose public tag timelines are open and fast. */
const MASTODON_INSTANCES = ['mastodon.social', 'mastodon.online', 'mas.to'];

const mastodon: Adapter = async (query, page, opts) => {
  if (page > 1) return { items: [] };
  const tags = opts.topic ? opts.topic.tags.slice(0, 2) : [hashtagOf(query)].filter(Boolean);
  if (!tags.length) return { items: [] };
  // big instances × first two hashtags, plus the topic's specialist instances
  const jobs: [string, string][] = [];
  for (const host of MASTODON_INSTANCES.slice(0, 2)) for (const tag of tags) jobs.push([host, tag]);
  // instances added in the admin panel: one tag each, so they never crowd out the big ones
  for (const host of extraInstances('mastodon').slice(0, 6)) jobs.push([host, tags[0]]);
  for (const host of opts.topic?.instances ?? []) jobs.push([host, tags[0]]);
  if (!opts.topic) jobs.push([MASTODON_INSTANCES[2], tags[0]]);
  const lists = await Promise.all(
    jobs.slice(0, 7).map(([host, tag]) =>
      fetchJson<MastoStatus[]>(`https://${host}/api/v1/timelines/tag/${encodeURIComponent(tag)}?only_media=true&limit=40`, { timeout: 4500 }).catch(
        () => [] as MastoStatus[],
      ),
    ),
  );
  // the same federated post shows up on several instances: dedupe by its canonical uri
  const seen = new Set<string>();
  const statuses = lists.flat().filter((s) => {
    const k = s.uri || s.url || s.id;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  return { items: mastoItems('mastodon', 'Mastodon', statuses, query, opts.mature) };
};

const pixelfed: Adapter = async (query, page, opts) => {
  if (page > 1) return { items: [] };
  const tag = opts.topic ? opts.topic.tags[0] : hashtagOf(query);
  if (!tag) return { items: [] };
  // pixelfed.social plus any instances added in the admin panel; a slow or broken one is skipped
  const hosts = ['pixelfed.social', ...extraInstances('pixelfed').slice(0, 4)];
  const pages = await Promise.allSettled(
    hosts.map((h) =>
      fetchJson<{ tags?: { status?: MastoStatus }[] }>(`https://${h}/api/pixelfed/v2/discover/tag?hashtag=${encodeURIComponent(tag)}`, { timeout: 5000 }),
    ),
  );
  const ok = pages.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
  if (!ok.length) {
    const why = (pages[0] as PromiseRejectedResult).reason;
    // a tag nobody has used is a 404: nothing found, not a fault
    if (/HTTP 404/.test(String(why))) return { items: [] };
    throw why;
  }
  const statuses = ok.flatMap((d) => (d.tags ?? []).map((x) => x.status)).filter((s): s is MastoStatus => !!s);
  return { items: mastoItems('pixelfed', 'Pixelfed', statuses, query, opts.mature) };
};

interface LemmyPostView {
  post: { id: number; name: string; url?: string; thumbnail_url?: string; nsfw?: boolean; ap_id?: string; body?: string; published?: string; url_content_type?: string };
  community?: { name?: string; title?: string };
  creator?: { name?: string };
}

const IMAGE_URL = /\.(jpe?g|png|webp|gif|avif)(\?|$)|\/pictrs\/image\//i;

const lemmy: Adapter = async (query, page, opts) => {
  const params = new URLSearchParams({ q: query, type_: 'Posts', sort: 'TopAll', limit: String(per(opts, 40, 50)), page: String(page) });
  const hosts = ['lemmy.ml', ...extraInstances('lemmy').slice(0, 4)];
  const pages = await Promise.allSettled(
    hosts.map((h) => fetchJson<{ posts?: LemmyPostView[] }>(`https://${h}/api/v3/search?${params.toString()}`, { timeout: 5000 })),
  );
  const ok = pages.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
  if (!ok.length) throw (pages[0] as PromiseRejectedResult).reason;
  const data = { posts: ok.flatMap((d) => d.posts ?? []) };
  const items: WebImage[] = [];
  for (const v of data.posts ?? []) {
    const p = v.post;
    const type = (p.url_content_type ?? '').toLowerCase();
    const isImage = type.startsWith('image/') || (p.url && IMAGE_URL.test(p.url));
    const fileType = p.url ? (type.startsWith('video/') || type === 'image/gif' ? type : mimeOf(p.url)) : undefined;
    // a direct clip or GIF needs Lemmy's still thumbnail as its poster
    // (a GIF without one stays a plain picture, as before)
    const moving = fileType === 'image/gif' && p.thumbnail_url ? 'gif' : fileType?.startsWith('video/') ? 'video' : undefined;
    if (!p.url || (!isImage && !moving) || (moving && !p.thumbnail_url)) continue;
    if (p.nsfw && !opts.mature) continue;
    items.push({
      id: `lemmy:${p.ap_id || p.id}`,
      source: 'lemmy',
      sourceName: 'Lemmy',
      via: v.community?.name ? `!${v.community.name}` : undefined,
      nativeId: String(p.id),
      title: truncate(p.name, 90),
      creator: v.creator?.name,
      date: p.published,
      license: 'Posted on Lemmy — credit the poster',
      pageUrl: p.ap_id || `https://lemmy.ml/post/${p.id}`,
      thumbUrl: p.thumbnail_url || p.url,
      fullUrl: moving ? p.thumbnail_url! : p.url,
      originalUrl: moving ? p.url : undefined,
      description: truncate(stripHtml(p.body ?? ''), 240) || undefined,
      tags: cleanTags([v.community?.name ?? '', 'forum', 'fediverse'], 6),
      mature: p.nsfw || undefined,
      media: moving,
      streamUrl: moving ? p.url : undefined,
      streamType: moving ? fileType : undefined,
      sourceQuery: query,
    });
  }
  return { items };
};

interface MisskeyNote {
  id: string;
  createdAt?: string;
  text?: string | null;
  cw?: string | null;
  uri?: string;
  user?: { username?: string; host?: string | null; name?: string | null };
  files?: { type: string; url: string; thumbnailUrl?: string | null; isSensitive?: boolean; comment?: string | null; properties?: { width?: number; height?: number } }[];
}

const misskey: Adapter = async (query, page, opts) => {
  if (page > 1) return { items: [] };
  const tag = opts.topic ? opts.topic.tags[0] : hashtagOf(query);
  if (!tag) return { items: [] };
  const res = await fetch('https://misskey.io/api/notes/search-by-tag', {
    method: 'POST',
    headers: { 'User-Agent': USER_AGENT, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ tag, limit: 40, withFiles: true }),
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const notes = (await res.json()) as MisskeyNote[];
  const items: WebImage[] = [];
  for (const n of notes) {
    const handle = n.user?.username ? `@${n.user.username}${n.user.host ? `@${n.user.host}` : ''}` : '@unknown';
    (n.files ?? []).forEach((f, i) => {
      const moving = f.type === 'image/gif' ? 'gif' : f.type.startsWith('video/') ? 'video' : undefined;
      if (!f.type.startsWith('image/') && !moving) return;
      // clips need the still thumbnail Misskey renders for them
      if (moving === 'video' && !f.thumbnailUrl) return;
      const still = moving ? f.thumbnailUrl || f.url : f.url;
      const warn = fromContentWarning(!!f.isSensitive || !!n.cw, n.cw);
      const adult = !!warn.mature;
      if (adult && !opts.mature) return;
      items.push({
        id: `misskey:${n.uri || n.id}:${i}`,
        source: 'misskey',
        sourceName: 'Misskey',
        via: handle,
        nativeId: `${n.id}:${i}`,
        title: truncate(f.comment || n.text || `Note by ${handle}`, 90),
        creator: n.user?.name || handle,
        date: n.createdAt,
        license: 'Shared on the fediverse — credit the poster',
        pageUrl: n.uri || `https://misskey.io/notes/${n.id}`,
        thumbUrl: f.thumbnailUrl || f.url,
        fullUrl: still,
        originalUrl: moving ? f.url : undefined,
        width: f.properties?.width,
        height: f.properties?.height,
        description: truncate(n.text ?? '', 240) || undefined,
        tags: cleanTags([tag, 'fediverse'], 6),
        mature: adult || undefined,
        warning: warn.warning,
        media: moving,
        streamUrl: moving ? f.url : undefined,
        streamType: moving ? f.type : undefined,
        sourceQuery: query,
      });
    });
  }
  return { items };
};

/* ------------------------------------------------------------------ */
/* Openverse                                                           */
/* ------------------------------------------------------------------ */

let ovToken: { token: string; expiresAt: number } | null = null;

export async function openverseToken(): Promise<string | null> {
  const id = process.env.OPENVERSE_CLIENT_ID;
  const secret = process.env.OPENVERSE_CLIENT_SECRET;
  if (!id || !secret) return null;
  if (ovToken && Date.now() < ovToken.expiresAt - 60_000) return ovToken.token;
  try {
    const res = await fetch('https://api.openverse.org/v1/auth_tokens/token/', {
      method: 'POST',
      headers: {
        'User-Agent': USER_AGENT,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        client_id: id,
        client_secret: secret,
        grant_type: 'client_credentials',
      }),
      signal: AbortSignal.timeout(7000),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { access_token?: string; expires_in?: number };
    if (!data.access_token) return null;
    ovToken = {
      token: data.access_token,
      expiresAt: Date.now() + (data.expires_in ?? 3600) * 1000,
    };
    return ovToken.token;
  } catch {
    return null;
  }
}

function openverseLicense(r: Record<string, unknown>): string {
  const lic = String(r.license ?? '').toLowerCase();
  const ver = String(r.license_version ?? '').trim();
  if (!lic) return 'See source';
  if (lic === 'cc0') return 'CC0 1.0';
  if (lic === 'pdm') return 'Public Domain Mark';
  if (lic === 'sampling+' || lic === 'nc-sampling+') return `CC ${lic.toUpperCase()}`;
  return `CC ${lic.toUpperCase()}${ver ? ` ${ver}` : ''}`;
}

const openverse: Adapter = async (query, page, opts) => {
  const token = await openverseToken();
  const params = new URLSearchParams({
    q: query,
    page: String(page),
    // signed-in clients may ask for bigger pages
    page_size: String(token ? per(opts, 20, 50) : 20),
    mature: String(opts.mature),
  });
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  let data: { result_count?: number; results?: Record<string, unknown>[] };
  try {
    data = await fetchJson(`https://api.openverse.org/v1/images/?${params.toString()}`, {
      headers,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (msg.includes('429')) throw new Error('rate limited');
    throw err;
  }
  const items: WebImage[] = [];
  for (const r of data.results ?? []) {
    const id = String(r.id ?? '');
    if (!id) continue;
    const thumbEndpoint = `https://api.openverse.org/v1/images/${id}/thumb/`;
    const thumbUrl = typeof r.thumbnail === 'string' && r.thumbnail ? r.thumbnail : thumbEndpoint;
    const original = typeof r.url === 'string' ? r.url : '';
    const provider = typeof r.provider === 'string' ? r.provider : '';
    const tags = cleanTags(
      Array.isArray(r.tags) ? (r.tags as { name?: string }[]).map((t) => t?.name ?? '') : [],
      8,
    );
    items.push({
      id: `openverse:${id}`,
      source: 'openverse',
      sourceName: 'Openverse',
      via: provider ? titleCase(provider) : undefined,
      nativeId: id,
      title: stripHtml(r.title) || 'Untitled',
      creator: stripHtml(r.creator) || undefined,
      license: openverseLicense(r),
      licenseUrl: typeof r.license_url === 'string' ? r.license_url : undefined,
      pageUrl: String(r.foreign_landing_url || original || 'https://openverse.org'),
      thumbUrl,
      fullUrl: thumbUrl,
      originalUrl: original || undefined,
      width: typeof r.width === 'number' ? r.width : undefined,
      height: typeof r.height === 'number' ? r.height : undefined,
      tags,
      mature: r.mature === true ? true : undefined,
      sourceQuery: query,
    });
  }
  return { items, total: data.result_count };
};

/* ------------------------------------------------------------------ */
/* Wikimedia Commons                                                   */
/* ------------------------------------------------------------------ */

interface WikiResponse {
  error?: { code?: string; info?: string };
  query?: {
    pages?: Record<
      string,
      {
        pageid: number;
        title: string;
        index?: number;
        imageinfo?: {
          url?: string;
          thumburl?: string;
          width?: number;
          height?: number;
          mime?: string;
          responsiveUrls?: Record<string, string>;
          extmetadata?: Record<string, { value?: string }>;
        }[];
        /** prop=videoinfo: the same, plus length and the browser-ready transcodes */
        videoinfo?: {
          url?: string;
          thumburl?: string;
          width?: number;
          height?: number;
          mime?: string;
          duration?: number;
          extmetadata?: Record<string, { value?: string }>;
          derivatives?: WikiDerivative[];
        }[];
      }
    >;
  };
}

interface WikiDerivative { src?: string; type?: string; width?: number; height?: number; transcodekey?: string }

/**
 * Commons transcodes every clip: VP9 WebM at several sizes (Chrome, Firefox, Edge, newer
 * Safari) and a 360p MPEG-4 Part 2 .mov (older iPhones; Chrome can't decode it). All of
 * them go along, best first (WebM up to 720p, smaller ones, the .mov, then the upload
 * itself), each with its codecs: the browser picks the first it can play.
 */
export function wikiVideoStream(
  derivatives: WikiDerivative[] | undefined,
  original: string | undefined,
  mime: string | undefined,
): (StreamAlt & { alts: StreamAlt[] }) | null {
  const ok = (derivatives ?? []).filter((d) => d.src && d.type && (d.height ?? 0) > 0);
  const h = (d: WikiDerivative) => d.height ?? 0;
  const webm = ok.filter((d) => /webm/i.test(d.type!));
  const list: StreamAlt[] = [
    ...webm.filter((d) => h(d) <= 720).sort((x, y) => h(y) - h(x)),
    ...ok.filter((d) => /mp4|quicktime/i.test(d.type!)).sort((x, y) => h(y) - h(x)),
    ...webm.filter((d) => h(d) > 720 && h(d) <= 1080),
  ].map((d) => ({ url: d.src!, type: d.type!, height: h(d) }));
  if (original) list.push({ url: original, type: mime === 'application/ogg' ? 'video/ogg' : mime || mimeOf(original) || 'video/webm' });
  const [first, ...alts] = list;
  return first ? { ...first, alts: alts.slice(0, 6) } : null;
}

/**
 * Clips indexed before alternatives were kept point at the 360p MPEG-4 .mov (Chrome and
 * Firefox can't decode it). Its VP9 siblings sit beside it on Commons under known names;
 * the .mov keeps its real codec so browsers that can't play it pass it by.
 */
export function wikiLegacyStreams(url: string): { type: string; alts: StreamAlt[] } | null {
  const m = url.match(/^(https:\/\/upload\.wikimedia\.org\/wikipedia\/commons\/transcoded\/.+)\.360p\.mpeg4\.mov$/);
  if (!m) return null;
  const vp9 = 'video/webm; codecs="vp9, opus"';
  return {
    type: 'video/quicktime; codecs="mp4v.20.8"',
    alts: [
      { url: `${m[1]}.480p.vp9.webm`, type: vp9, height: 480 },
      { url: `${m[1]}.240p.vp9.webm`, type: vp9, height: 240 },
    ],
  };
}

const WIKI_NOISE =
  /(cc[- ]by|cc[- ]by[- ]sa|creative commons|self-published|gfdl|public domain|license|files with|pages with|uploaded|photographs by|images by|media needing|needing cleanup|wikipedia|wikidata|originally uploaded|derivative|retouched|taken with|created with|scans from|from flickr|flickr images|flickr albums|review needed|unidentified|possibly|featured pictures|quality images|media of|files from|files by|photographs taken|images from|photos by|media from|screenshots)/i;

let wikiCooldownUntil = 0;

export async function wikimediaRequest(params: URLSearchParams): Promise<WikiResponse> {
  if (Date.now() < wikiCooldownUntil) {
    throw new Error('rate limited');
  }
  const url = `https://commons.wikimedia.org/w/api.php?${params.toString()}`;
  for (let attempt = 0; attempt < 2; attempt++) {
    let res: Response;
    try {
      res = await fetch(url, {
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
        signal: AbortSignal.timeout(8000),
      });
    } catch (err) {
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, 350));
        continue;
      }
      throw err;
    }
    if (res.status === 429) {
      const retryAfter = parseInt(res.headers.get('retry-after') || '30', 10);
      wikiCooldownUntil = Date.now() + Math.min(Math.max(retryAfter, 10), 90) * 1000;
      throw new Error('rate limited');
    }
    if (!res.ok) {
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, 350));
        continue;
      }
      throw new Error(`HTTP ${res.status}`);
    }
    const text = await res.text();
    let data: WikiResponse;
    try {
      data = JSON.parse(text) as WikiResponse;
    } catch {
      throw new Error('unexpected response');
    }
    const code = data.error?.code ?? '';
    if (code.includes('too-busy') || code.includes('ratelimit') || code.includes('timeout')) {
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, 450));
        continue;
      }
      throw new Error('search busy — try again');
    }
    if (data.error) throw new Error(data.error.code || 'wikimedia error');
    return data;
  }
  throw new Error('search busy — try again');
}

const wikimedia: Adapter = async (query, page, opts) => {
  const limit = per(opts, 16, 50);
  const params = new URLSearchParams({
    action: 'query',
    generator: 'search',
    // Leading filetype: keeps CirrusSearch happy and filters out non-bitmap files.
    gsrsearch: `filetype:bitmap ${query}`,
    gsrnamespace: '6',
    gsrlimit: String(limit),
    prop: 'imageinfo',
    iiprop: 'url|size|mime|extmetadata',
    iiurlwidth: '640',
    format: 'json',
    origin: '*',
  });
  if (page > 1) params.set('gsroffset', String((page - 1) * limit));
  // Videos on: Commons clips too (webm/ogv, with browser-ready transcodes), in the same call's time
  const videoParams = new URLSearchParams(params);
  videoParams.set('gsrsearch', `filetype:video ${query}`);
  videoParams.set('gsrlimit', String(Math.min(limit, 12)));
  if (page > 1) videoParams.set('gsroffset', String((page - 1) * Math.min(limit, 12)));
  videoParams.set('prop', 'videoinfo');
  videoParams.delete('iiprop');
  videoParams.delete('iiurlwidth');
  videoParams.set('viprop', 'url|size|mime|extmetadata|derivatives');
  videoParams.set('viurlwidth', '640');
  const [data, vdata] = await Promise.all([
    wikimediaRequest(params),
    opts.video ? wikimediaRequest(videoParams).catch(() => ({}) as WikiResponse) : Promise.resolve({} as WikiResponse),
  ]);
  const byIndex = (a: { index?: number }, b: { index?: number }) => (a.index ?? 0) - (b.index ?? 0);
  return { items: wikimediaItems([...Object.values(data.query?.pages ?? {}).sort(byIndex), ...Object.values(vdata.query?.pages ?? {}).sort(byIndex)], query) };
};

type WikiPage = NonNullable<NonNullable<WikiResponse['query']>['pages']>[string];
/** `also`: tags every one of them gets ("featured picture") */
export function wikimediaItems(pages: WikiPage[], query: string, also: string[] = []): WebImage[] {
  const items: WebImage[] = [];
  for (const p of pages) {
    const vi = p.videoinfo?.[0];
    const ii = p.imageinfo?.[0] ?? vi;
    if (!ii || !ii.thumburl) continue;
    const mime = ii.mime ?? '';
    const clip = vi ? wikiVideoStream(vi.derivatives, vi.url, vi.mime) : null;
    if (vi ? !clip : !/^image\/(jpeg|png|webp|gif)$/.test(mime)) continue;
    // Commons GIFs are nearly all animations: the file plays, the thumbnail is the still
    const gif = mime === 'image/gif' && !!ii.url;
    const meta = ii.extmetadata ?? {};
    const val = (key: string) => stripHtml(meta[key]?.value ?? '');
    const rawTitle = p.title.replace(/^File:/, '');
    const displayTitle = rawTitle.replace(/\.[a-z0-9]{2,5}$/i, '').replace(/_/g, ' ');
    const categories = (meta.Categories?.value ?? '')
      .split('|')
      .map((c) => c.trim())
      .filter((c) => c && !WIKI_NOISE.test(c));
    const tags = cleanTags([...also, ...categories, ...keywordsOf(displayTitle, 3)], 7 + also.length);
    const license = val('LicenseShortName') || 'See source';
    // Commons categories are curated ("Nude women in art", "Corpses in Ukraine"):
    // judge on all of them, not just the seven kept as tags
    const verdict = judge({ title: displayTitle, description: val('ImageDescription'), tags: categories });
    items.push({
      id: `wikimedia:${p.pageid}`,
      source: 'wikimedia',
      sourceName: 'Wikimedia Commons',
      nativeId: String(p.pageid),
      title: displayTitle || 'Untitled',
      creator: truncate(val('Artist'), 70) || undefined,
      date: truncate(val('DateTimeOriginal') || val('DateTime'), 32) || undefined,
      license,
      licenseUrl: meta.LicenseUrl?.value || undefined,
      pageUrl: `https://commons.wikimedia.org/?curid=${p.pageid}`,
      thumbUrl: ii.thumburl,
      fullUrl: (!vi && p.imageinfo?.[0]?.responsiveUrls?.['2']) || ii.thumburl,
      originalUrl: ii.url,
      width: ii.width,
      height: ii.height,
      description: truncate(val('ImageDescription'), 280) || undefined,
      tags,
      sourceQuery: query,
      mature: verdict.mature || undefined,
      warning: verdict.warning,
      media: clip ? 'video' : gif ? 'gif' : undefined,
      streamUrl: clip ? clip.url : gif ? ii.url : undefined,
      streamType: clip ? clip.type : gif ? 'image/gif' : undefined,
      streamHeight: clip?.height,
      streamAlts: clip?.alts.length ? clip.alts : undefined,
      duration: vi?.duration ? Math.round(vi.duration) : undefined,
    });
  }
  return items;
}

/* ------------------------------------------------------------------ */
/* Europeana                                                           */
/* ------------------------------------------------------------------ */

interface EuropeanaItem {
  id?: string;
  title?: string[];
  dcCreator?: string[];
  dcDescription?: string[];
  edmPreview?: string[];
  edmIsShownAt?: string[];
  edmIsShownBy?: string[];
  guid?: string;
  link?: string;
  dataProvider?: string[];
  provider?: string[];
  rights?: string[];
  year?: string[];
  type?: string;
}

const EU_DEMO_KEY = 'api2demo';
let euCooldownUntil = 0;

function rightsLabel(url: string | undefined): string {
  if (!url) return 'See source';
  const u = url.toLowerCase();
  if (u.includes('publicdomain/zero')) return 'CC0 1.0';
  if (u.includes('publicdomain/mark')) return 'Public Domain Mark';
  const m = u.match(/creativecommons\.org\/(?:licenses|publicdomain)\/([a-z-]+)(?:\/(\d(?:\.\d)?))?/);
  if (m) {
    const code = m[1].toUpperCase();
    return `CC ${code}${m[2] ? ` ${m[2]}` : ''}`;
  }
  return 'Open licence — see source';
}

interface EuropeanaResponse {
  success?: boolean;
  totalResults?: number;
  items?: EuropeanaItem[];
  error?: string;
}

async function europeanaFetch(
  key: string,
  searchQuery: string,
  page: number,
  limit: number,
): Promise<EuropeanaResponse> {
  const params = new URLSearchParams({
    wskey: key,
    query: searchQuery,
    rows: String(limit),
    media: 'true',
    reusability: 'open',
    qf: 'TYPE:IMAGE',
    profile: 'standard',
  });
  // Europeana rejects start=0 ("cannot be negative"), so only send it for later pages.
  if (page > 1) params.set('start', String((page - 1) * limit));
  const res = await fetch(`https://api.europeana.eu/record/v2/search.json?${params.toString()}`, {
    headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
    signal: AbortSignal.timeout(8000),
  });
  if (res.status === 429) {
    const retryAfter = parseInt(res.headers.get('retry-after') || '60', 10);
    euCooldownUntil = Date.now() + Math.min(Math.max(retryAfter, 20), 180) * 1000;
    throw new Error('rate limited');
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = (await res.json()) as EuropeanaResponse;
  if (data.success === false) throw new Error(data.error || 'europeana error');
  return data;
}

const europeana: Adapter = async (query, page, opts) => {
  if (Date.now() < euCooldownUntil) throw new Error('rate limited');
  const key = process.env.EUROPEANA_API_KEY || EU_DEMO_KEY;
  const limit = per(opts, 20, 100);
  let data = await europeanaFetch(key, query, page, limit);
  const tokens = query.split(/\s+/).filter((t) => t.length > 1);
  // Europeana's default operator is AND; for sparse multi-word queries fall back to OR.
  if (page === 1 && tokens.length > 1 && (data.items?.length ?? 0) < 3 && (data.totalResults ?? 0) < 3) {
    try {
      const alt = await europeanaFetch(key, tokens.join(' OR '), 1, limit);
      if ((alt.items?.length ?? 0) > (data.items?.length ?? 0)) data = alt;
    } catch {
      // keep the original response
    }
  }
  const items: WebImage[] = [];
  for (const it of data.items ?? []) {
    if (it.type && it.type !== 'IMAGE') continue;
    const preview = it.edmPreview?.[0];
    if (!preview) continue;
    const id = String(it.id ?? it.guid ?? preview);
    const title = stripHtml(it.title?.[0] ?? '') || 'Untitled';
    const provider = it.provider?.[0] ?? '';
    const dataProvider = it.dataProvider?.[0] ?? '';
    const rights = it.rights?.[0];
    items.push({
      id: `europeana:${id}`,
      source: 'europeana',
      sourceName: 'Europeana',
      via: truncate(dataProvider || provider, 40) || undefined,
      nativeId: id,
      title,
      creator: truncate(stripHtml(it.dcCreator?.[0] || dataProvider || provider), 70) || undefined,
      date: it.year?.[0] || undefined,
      license: rightsLabel(rights),
      licenseUrl: rights,
      pageUrl: it.edmIsShownAt?.[0] || it.guid || it.link || 'https://www.europeana.eu',
      thumbUrl: preview,
      fullUrl: preview,
      originalUrl: it.edmIsShownBy?.[0] || preview,
      description: truncate(stripHtml(it.dcDescription?.[0] ?? ''), 280) || undefined,
      tags: cleanTags([provider, dataProvider, ...keywordsOf(title, 3), 'archive'], 7),
      sourceQuery: query,
    });
  }
  return { items, total: data.totalResults };
};

/* ------------------------------------------------------------------ */
/* Cleveland Museum of Art                                             */
/* ------------------------------------------------------------------ */

interface CmaArtwork {
  id: number;
  accession_number?: string;
  title?: string;
  creation_date?: string;
  culture?: string[];
  technique?: string;
  type?: string;
  department?: string;
  collection?: string;
  url?: string;
  description?: string;
  did_you_know?: string;
  tombstone?: string;
  artists_tags?: string[];
  creators?: { description?: string }[];
  images?: {
    web?: { url?: string; width?: string; height?: string };
    print?: { url?: string; width?: string; height?: string; filesize?: string };
  } | null;
}

const cleveland: Adapter = async (query, page, opts) => {
  const limit = per(opts, 16, 100);
  const params = new URLSearchParams({
    q: query,
    limit: String(limit),
    skip: String((page - 1) * limit),
    cc0: '1',
    has_image: '1',
  });
  const data = await fetchJson<{ data?: CmaArtwork[]; info?: { total?: number } }>(
    `https://openaccess-api.clevelandart.org/api/artworks/?${params.toString()}`,
  );
  const items: WebImage[] = [];
  for (const a of data.data ?? []) {
    const web = a.images?.web;
    const print = a.images?.print;
    if (!web?.url) continue;
    const printSize = parseInt(print?.filesize ?? '0', 10);
    const fullUrl = print?.url && printSize > 0 && printSize < 4_500_000 ? print.url : web.url;
    const tags = cleanTags(
      [
        a.type ?? '',
        ...(a.technique ? a.technique.split(/[;,]/) : []),
        ...(a.culture ?? []),
        a.department ?? '',
        ...(a.artists_tags ?? []),
        'museum',
      ],
      8,
    );
    items.push({
      id: `cleveland:${a.id}`,
      source: 'cleveland',
      sourceName: 'Cleveland Museum of Art',
      nativeId: String(a.id),
      title: stripHtml(a.title) || 'Untitled',
      creator: truncate(stripHtml(a.creators?.[0]?.description), 70) || undefined,
      date: a.creation_date || undefined,
      license: 'CC0 1.0',
      licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
      pageUrl: a.url || 'https://www.clevelandart.org/art/collection',
      thumbUrl: web.url,
      fullUrl,
      originalUrl: print?.url || web.url,
      width: parseInt(web.width ?? '0', 10) || undefined,
      height: parseInt(web.height ?? '0', 10) || undefined,
      description:
        truncate(stripHtml(a.description || a.did_you_know || a.tombstone), 280) || undefined,
      tags,
      sourceQuery: query,
    });
  }
  return { items, total: data.info?.total };
};

/* ------------------------------------------------------------------ */
/* The Met                                                             */
/* ------------------------------------------------------------------ */

interface MetObject {
  objectID: number;
  title?: string;
  primaryImage?: string;
  primaryImageSmall?: string;
  artistDisplayName?: string;
  objectDate?: string;
  classification?: string;
  medium?: string;
  culture?: string;
  period?: string;
  department?: string;
  creditLine?: string;
  isPublicDomain?: boolean;
  objectURL?: string;
  tags?: { term?: string }[];
}

const met: Adapter = async (query, page) => {
  const want = 10;
  const candidates = 28;
  // the old /v1/search (every id at once) was retired on 2026-10-01; v1.1 pages with offset + limit
  const params = new URLSearchParams({
    q: query,
    hasImages: 'true',
    limit: String(candidates),
    offset: String((page - 1) * candidates),
  });
  const search = await fetchJson<{ total?: number; objectIDs?: number[] }>(
    `https://collectionapi.metmuseum.org/public/collection/v1.1/search?${params.toString()}`,
  );
  const ids = (search.objectIDs ?? []).slice(0, candidates);
  const one = async (id: number): Promise<MetObject | null> => {
    try {
      const res = await fetch(`https://collectionapi.metmuseum.org/public/collection/v1/objects/${id}`, {
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
        signal: AbortSignal.timeout(4000),
      });
      if (!res.ok) return null;
      return (await res.json()) as MetObject;
    } catch {
      return null;
    }
  };
  // a few at a time, and only until a page is full: 28 at once tripped the Met's firewall (403s)
  const objects: (MetObject | null)[] = [];
  for (let i = 0; i < ids.length && objects.filter((o) => o?.primaryImageSmall).length < want; i += 7) {
    objects.push(...(await Promise.all(ids.slice(i, i + 7).map(one))));
  }
  const items: WebImage[] = [];
  for (const o of objects) {
    if (!o || !o.primaryImageSmall) continue;
    if (items.length >= want) break;
    const tags = cleanTags(
      [o.classification ?? '', o.culture ?? '', ...(o.tags ?? []).map((t) => t?.term ?? ''), 'museum'],
      8,
    );
    const description = [o.medium, o.creditLine].filter(Boolean).join(' · ');
    items.push({
      id: `met:${o.objectID}`,
      source: 'met',
      sourceName: 'The Met',
      nativeId: String(o.objectID),
      title: stripHtml(o.title) || 'Untitled',
      creator: truncate(stripHtml(o.artistDisplayName || o.culture), 70) || undefined,
      date: o.objectDate || undefined,
      license: o.isPublicDomain ? 'Public domain (CC0)' : 'Met Open Access — check terms',
      licenseUrl: o.isPublicDomain
        ? 'https://creativecommons.org/publicdomain/zero/1.0/'
        : 'https://www.metmuseum.org/about-the-met/policies-and-documents/open-access',
      pageUrl: o.objectURL || `https://www.metmuseum.org/art/collection/search/${o.objectID}`,
      thumbUrl: o.primaryImageSmall,
      fullUrl: o.primaryImage || o.primaryImageSmall,
      originalUrl: o.primaryImage || o.primaryImageSmall,
      description: description ? truncate(stripHtml(description), 280) : undefined,
      tags,
      sourceQuery: query,
    });
  }
  return { items, total: search.total };
};

/* ------------------------------------------------------------------ */
/* NASA                                                                */
/* ------------------------------------------------------------------ */

interface NasaLink {
  href?: string;
  rel?: string;
  render?: string;
  width?: number;
  height?: number;
}

/* ------------------------------------------------------------------ */
/* Open-i (US National Library of Medicine): clinical photographs        */
/* ------------------------------------------------------------------ */

interface OpenIItem {
  uid?: string;
  title?: string;
  imgLarge?: string;
  imgThumb?: string;
  image?: { caption?: string } | string;
  pmcid?: string;
  journal_title?: string;
  MeSH?: { major?: string[] };
}

/** Medicine as it looks: clinical photographs (and X-rays when asked) from open-access papers. */
const openi: Adapter = async (query, page) => {
  const per = 30;
  const params = new URLSearchParams({ query, m: String((page - 1) * per + 1), n: String(page * per), it: 'ph,xg' });
  const data = await fetchJson<{ list?: OpenIItem[] }>(`https://openi.nlm.nih.gov/api/search?${params.toString()}`, { timeout: 30_000 });
  const items: WebImage[] = [];
  for (const r of data.list ?? []) {
    if (!r.imgLarge || !r.uid) continue;
    const caption = typeof r.image === 'object' ? stripHtml(r.image?.caption ?? '') : '';
    const full = `https://openi.nlm.nih.gov${r.imgLarge}`;
    items.push({
      id: `openi:${r.imgLarge.split('/').pop()}`,
      source: 'openi',
      sourceName: 'Open-i (NLM)',
      nativeId: r.uid,
      title: truncate(caption || stripHtml(r.title ?? '') || 'Clinical image', 120),
      description: truncate(stripHtml(r.title ?? ''), 240) || undefined,
      creator: r.journal_title || undefined,
      license: 'Open-access paper (PubMed Central) — check the article licence',
      pageUrl: r.pmcid ? `https://pmc.ncbi.nlm.nih.gov/articles/PMC${r.pmcid}/` : `https://openi.nlm.nih.gov/`,
      thumbUrl: full,
      fullUrl: full,
      width: 512,
      tags: cleanTags([...(r.MeSH?.major ?? []).slice(0, 5), 'medical', 'clinical photograph'], 7),
      sourceQuery: query,
    });
  }
  return { items };
};

/** A NASA clip's files are listed in its collection.json: the web-sized mp4 first. */
/** Every mp4 NASA keeps for a video, the medium one first, the original last; over https. */
export function nasaClips(files: string[]): string[] {
  const mp4 = files.filter((f) => /\.mp4$/i.test(f));
  const order = ['~medium.mp4', '~mobile.mp4', '~large.mp4', '~small.mp4', '~preview.mp4', '~orig.mp4'];
  const rank = (f: string) => {
    const i = order.findIndex((s) => f.endsWith(s));
    return i < 0 ? order.length - 1 : i;
  };
  return [...mp4].sort((a, b) => rank(a) - rank(b)).map((f) => f.replace(/^http:/, 'https:'));
}
export const nasaClip = (files: string[]): string | null => nasaClips(files)[0] ?? null;

async function nasaVideos(query: string, page: number): Promise<WebImage[]> {
  const params = new URLSearchParams({ q: query, media_type: 'video', page: String(page), page_size: '8' });
  const data = await fetchJson<{
    collection?: { items?: { href?: string; data?: { nasa_id?: string; title?: string; description?: string; keywords?: string[]; center?: string; date_created?: string }[]; links?: NasaLink[] }[] };
  }>(`https://images-api.nasa.gov/search?${params.toString()}`);
  const out = await Promise.all(
    (data.collection?.items ?? []).map(async (it): Promise<WebImage | null> => {
      const d = it.data?.[0];
      if (!d?.nasa_id || !it.href) return null;
      const stills = (it.links ?? []).filter((l) => l.href && l.render === 'image').sort((a, b) => (b.width ?? 0) - (a.width ?? 0));
      const poster = stills[0];
      if (!poster?.href) return null;
      const files = await fetchJson<string[]>(it.href.replace(/^http:/, 'https:').replace(/ /g, '%20'), { timeout: 3500 }).catch(() => [] as string[]);
      const [clip, ...others] = nasaClips(Array.isArray(files) ? files : []);
      if (!clip) return null;
      const description = stripHtml(d.description ?? '');
      return {
        id: `nasa:${d.nasa_id}`,
        source: 'nasa',
        sourceName: 'NASA',
        nativeId: d.nasa_id,
        title: stripHtml(d.title) || 'Untitled',
        creator: truncate(stripHtml(d.center || 'NASA'), 70) || undefined,
        date: d.date_created ? d.date_created.slice(0, 10) : undefined,
        license: 'Public domain (NASA)',
        licenseUrl: 'https://www.nasa.gov/nasa-brand-center/images-and-media/',
        pageUrl: `https://images.nasa.gov/details/${encodeURIComponent(d.nasa_id)}`,
        thumbUrl: poster.href,
        fullUrl: poster.href,
        width: poster.width,
        height: poster.height,
        description: description ? truncate(description, 280) : undefined,
        tags: cleanTags([...(d.keywords ?? []), 'space', 'video'], 8),
        media: 'video',
        streamUrl: clip,
        streamAlts: others.length ? others.slice(0, 4).map((url) => ({ url, type: 'video/mp4' })) : undefined,
        streamType: 'video/mp4',
        sourceQuery: query,
      };
    }),
  );
  return out.filter((x): x is WebImage => !!x);
}

const nasa: Adapter = async (query, page, opts) => {
  const clips = opts.video ? nasaVideos(query, page).catch(() => [] as WebImage[]) : Promise.resolve([] as WebImage[]);
  const params = new URLSearchParams({
    q: query,
    media_type: 'image',
    page: String(page),
    page_size: String(per(opts, 14, 100)),
  });
  const data = await fetchJson<{
    collection?: {
      metadata?: { total_hits?: number };
      items?: {
        data?: {
          nasa_id?: string;
          title?: string;
          description?: string;
          keywords?: string[];
          secondary_creator?: string;
          center?: string;
          date_created?: string;
        }[];
        links?: NasaLink[];
      }[];
    };
  }>(`https://images-api.nasa.gov/search?${params.toString()}`);
  const items: WebImage[] = [];
  for (const it of data.collection?.items ?? []) {
    const d = it.data?.[0];
    if (!d || !d.nasa_id) continue;
    const links = (it.links ?? []).filter((l) => !!l.href && (!l.render || l.render === 'image'));
    if (!links.length) continue;
    const sorted = [...links].sort((a, b) => (a.width ?? 0) - (b.width ?? 0));
    const thumb =
      sorted.find((l) => (l.width ?? 0) >= 500 && (l.width ?? 0) <= 900) ??
      sorted.find((l) => (l.width ?? 0) >= 400) ??
      sorted[sorted.length - 1];
    const full =
      [...sorted].reverse().find((l) => (l.width ?? 0) <= 2400 && (l.width ?? 0) >= 900) ?? thumb;
    if (!thumb?.href) continue;
    const description = stripHtml(d.description ?? '');
    items.push({
      id: `nasa:${d.nasa_id}`,
      source: 'nasa',
      sourceName: 'NASA',
      nativeId: d.nasa_id,
      // many NASA titles are bare photo IDs (KSC-2014-2743): use the caption's first sentence instead
      title:
        /^[A-Z]{2,6}[-_ ]?\d/.test(stripHtml(d.title)) && description
          ? truncate(description.split(/(?<=\.)\s/)[0], 90)
          : stripHtml(d.title) || 'Untitled',
      creator: truncate(stripHtml(d.secondary_creator || d.center || 'NASA'), 70) || undefined,
      date: d.date_created ? d.date_created.slice(0, 10) : undefined,
      license: 'Public domain (NASA)',
      licenseUrl: 'https://www.nasa.gov/nasa-brand-center/images-and-media/',
      pageUrl: `https://images.nasa.gov/details/${encodeURIComponent(d.nasa_id)}`,
      thumbUrl: thumb.href,
      fullUrl: full?.href || thumb.href,
      originalUrl: full?.href || thumb.href,
      width: thumb.width,
      height: thumb.height,
      description: description ? truncate(description, 280) : undefined,
      tags: cleanTags([...(d.keywords ?? []), 'space'], 8),
      sourceQuery: query,
    });
  }
  return { items: [...items, ...(await clips)], total: data.collection?.metadata?.total_hits };
};

/* ------------------------------------------------------------------ */
/* Open Library (book covers)                                          */
/* ------------------------------------------------------------------ */

const openlibrary: Adapter = async (query, page) => {
  const params = new URLSearchParams({
    q: query,
    page: String(page),
    limit: '18',
    fields: 'key,title,author_name,cover_i,first_publish_year,subject,language',
  });
  const data = await fetchJson<{
    numFound?: number;
    docs?: {
      key?: string;
      title?: string;
      author_name?: string[];
      cover_i?: number;
      first_publish_year?: number;
      subject?: string[];
    }[];
  }>(`https://openlibrary.org/search.json?${params.toString()}`);
  const items: WebImage[] = [];
  const seenTitles = new Set<string>();
  for (const d of data.docs ?? []) {
    if (!d.cover_i || !d.key) continue;
    const title = stripHtml(d.title) || 'Untitled';
    const dedupeKey = `${title}|${d.author_name?.[0] ?? ''}`;
    if (seenTitles.has(dedupeKey)) continue;
    seenTitles.add(dedupeKey);
    const coverUrl = `https://covers.openlibrary.org/b/id/${d.cover_i}-L.jpg`;
    const subjects = (d.subject ?? [])
      .map(cleanTag)
      .filter(
        (s) =>
          s.length > 2 &&
          s.length <= 26 &&
          !/^(fiction|juvenile|accessible book|protected daisy|in library|internet archive|open library|large type books|reading level|study and teaching|translations|nonfiction|general|miscellanea|bibliography|criticism and interpretation)/.test(
            s,
          ),
      );
    items.push({
      id: `openlibrary:${d.cover_i}`,
      source: 'openlibrary',
      sourceName: 'Book Covers',
      via: 'Open Library',
      nativeId: String(d.cover_i),
      title,
      creator: d.author_name?.[0] ? truncate(stripHtml(d.author_name[0]), 60) : undefined,
      date: d.first_publish_year ? String(d.first_publish_year) : undefined,
      license: 'Book cover — check source',
      licenseUrl: 'https://openlibrary.org/help/faq/covers',
      pageUrl: `https://openlibrary.org${d.key}`,
      thumbUrl: coverUrl,
      fullUrl: coverUrl,
      originalUrl: coverUrl,
      tags: cleanTags([...subjects.slice(0, 6), 'book cover', 'graphic design'], 8),
      sourceQuery: query,
    });
  }
  return { items, total: data.numFound };
};

/* ------------------------------------------------------------------ */
/* TVMaze (TV posters)                                                 */
/* ------------------------------------------------------------------ */

interface TvMazeShow {
  id: number;
  url?: string;
  name?: string;
  language?: string;
  genres?: string[];
  premiered?: string;
  summary?: string;
  image?: { medium?: string; original?: string } | null;
  network?: { name?: string } | null;
  webChannel?: { name?: string } | null;
}

const tvmaze: Adapter = async (query, page) => {
  if (page > 1) return { items: [] };
  const data = await fetchJson<{ show?: TvMazeShow }[]>(
    `https://api.tvmaze.com/search/shows?q=${encodeURIComponent(query)}`,
  );
  const items: WebImage[] = [];
  for (const entry of data ?? []) {
    const s = entry.show;
    if (!s) continue;
    const url = s.image?.original || s.image?.medium;
    if (!url) continue;
    items.push({
      id: `tvmaze:${s.id}`,
      source: 'tvmaze',
      sourceName: 'TVMaze',
      nativeId: String(s.id),
      title: stripHtml(s.name) || 'Untitled',
      creator: truncate(stripHtml(s.network?.name || s.webChannel?.name || ''), 60) || undefined,
      date: s.premiered || undefined,
      license: 'TV artwork — check source',
      licenseUrl: 'https://www.tvmaze.com/api',
      pageUrl: s.url || `https://www.tvmaze.com/shows/${s.id}`,
      thumbUrl: url,
      fullUrl: url,
      originalUrl: url,
      description: truncate(stripHtml(s.summary ?? ''), 280) || undefined,
      tags: cleanTags([...(s.genres ?? []), 'tv', 'poster', s.language ?? ''], 8),
      sourceQuery: query,
    });
  }
  return { items };
};

/* ------------------------------------------------------------------ */
/* Deezer (album covers)                                               */
/* ------------------------------------------------------------------ */

interface DeezerAlbum {
  id: number;
  title?: string;
  link?: string;
  cover?: string;
  cover_big?: string;
  cover_xl?: string;
  artist?: { name?: string };
}

const deezer: Adapter = async (query, page) => {
  const limit = 20;
  const params = new URLSearchParams({
    q: query,
    limit: String(limit),
    index: String((page - 1) * limit),
  });
  const data = await fetchJson<{ data?: DeezerAlbum[]; total?: number; error?: { message?: string } }>(
    `https://api.deezer.com/search/album?${params.toString()}`,
  );
  if (data.error) throw new Error(data.error.message || 'deezer error');
  const items: WebImage[] = [];
  for (const a of data.data ?? []) {
    const cover = a.cover_xl || a.cover_big || a.cover;
    if (!cover || !a.id) continue;
    items.push({
      id: `deezer:${a.id}`,
      source: 'deezer',
      sourceName: 'Album Covers',
      via: 'Deezer',
      nativeId: String(a.id),
      title: stripHtml(a.title) || 'Untitled',
      creator: truncate(stripHtml(a.artist?.name ?? ''), 60) || undefined,
      license: 'Album artwork — check source',
      licenseUrl: 'https://www.deezer.com/legal/cgu',
      pageUrl: a.link || `https://www.deezer.com/album/${a.id}`,
      thumbUrl: cover,
      fullUrl: cover,
      originalUrl: cover,
      tags: cleanTags(['album cover', 'music', ...keywordsOf(query, 3)], 6),
      sourceQuery: query,
    });
  }
  return { items, total: data.total };
};

/* ------------------------------------------------------------------ */
/* Podcasts (Apple / iTunes podcast artwork)                           */
/* ------------------------------------------------------------------ */

interface ItunesItem {
  collectionId?: number;
  trackId?: number;
  collectionName?: string;
  trackName?: string;
  artistName?: string;
  artworkUrl600?: string;
  artworkUrl100?: string;
  primaryGenreName?: string;
  releaseDate?: string;
  collectionViewUrl?: string;
  trackViewUrl?: string;
}

const podcasts: Adapter = async (query, page) => {
  if (page > 1) return { items: [] };
  const params = new URLSearchParams({
    term: query,
    media: 'podcast',
    entity: 'podcast',
    limit: '24',
    country: 'US',
  });
  const data = await fetchJson<{ results?: ItunesItem[] }>(
    `https://itunes.apple.com/search?${params.toString()}`,
  );
  const items: WebImage[] = [];
  for (const r of data.results ?? []) {
    const artwork =
      r.artworkUrl600 ||
      (r.artworkUrl100 ? r.artworkUrl100.replace(/100x100bb\.(jpg|png)/i, '600x600bb.$1') : '');
    if (!artwork) continue;
    const id = r.collectionId ?? r.trackId;
    if (!id) continue;
    items.push({
      id: `podcasts:${id}`,
      source: 'podcasts',
      sourceName: 'Podcast Art',
      via: 'Apple Podcasts',
      nativeId: String(id),
      title: stripHtml(r.collectionName || r.trackName || '') || 'Untitled',
      creator: truncate(stripHtml(r.artistName ?? ''), 60) || undefined,
      date: r.releaseDate ? r.releaseDate.slice(0, 10) : undefined,
      license: 'Podcast artwork — check source',
      licenseUrl: 'https://podcasts.apple.com',
      pageUrl: r.collectionViewUrl || r.trackViewUrl || 'https://podcasts.apple.com',
      thumbUrl: artwork,
      fullUrl: artwork,
      originalUrl: artwork,
      tags: cleanTags(['podcast art', r.primaryGenreName ?? '', ...keywordsOf(query, 2)], 6),
      sourceQuery: query,
    });
  }
  return { items };
};

/* ------------------------------------------------------------------ */
/* Wallhaven (safe by default; 18+ needs WALLHAVEN_API_KEY)            */
/* ------------------------------------------------------------------ */

const wallhaven: Adapter = async (query, page, opts) => {
  const key = process.env.WALLHAVEN_API_KEY;
  const unlockNsfw = opts.mature && !!key;
  const params = new URLSearchParams({
    q: query,
    categories: '111',
    purity: unlockNsfw ? '111' : '100',
    sorting: 'relevance',
    order: 'desc',
    page: String(page),
  });
  if (key) params.set('apikey', key);
  const data = await fetchJson<{
    data?: {
      id: string;
      url?: string;
      category?: string;
      purity?: string;
      dimension_x?: number;
      dimension_y?: number;
      created_at?: string;
      colors?: string[];
      path?: string;
      thumbs?: { large?: string; original?: string; small?: string };
    }[];
    meta?: { total?: number; last_page?: number };
  }>(`https://wallhaven.cc/api/v1/search?${params.toString()}`);
  const items: WebImage[] = [];
  for (const w of data.data ?? []) {
    const thumbUrl = w.thumbs?.original || w.thumbs?.large || w.thumbs?.small;
    if (!thumbUrl) continue;
    const tags = cleanTags(['wallpaper', w.category ?? '', ...keywordsOf(query, 4)], 6);
    items.push({
      id: `wallhaven:${w.id}`,
      source: 'wallhaven',
      sourceName: 'Wallhaven',
      nativeId: w.id,
      title: w.category ? `${titleCase(w.category)} wallpaper` : 'Wallpaper',
      creator: 'Wallhaven community',
      date: w.created_at ? w.created_at.slice(0, 10) : undefined,
      license: 'Wallhaven — check source',
      licenseUrl: 'https://wallhaven.cc/faq',
      pageUrl: w.url || `https://wallhaven.cc/w/${w.id}`,
      thumbUrl,
      fullUrl: w.thumbs?.original || w.thumbs?.large || thumbUrl,
      originalUrl: w.path,
      width: w.dimension_x,
      height: w.dimension_y,
      tags,
      palette: Array.isArray(w.colors) && w.colors.length ? w.colors.slice(0, 6) : undefined,
      mature: w.purity && w.purity !== 'sfw' ? true : undefined,
      sourceQuery: query,
    });
  }
  return { items, total: data.meta?.total };
};

/* ------------------------------------------------------------------ */
/* Flickr public feed (live uploads)                                   */
/* ------------------------------------------------------------------ */

const flickr: Adapter = async (query, page) => {
  if (page > 1) return { items: [] };
  const words = query
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 1)
    .slice(0, 4);
  if (!words.length) return { items: [] };
  const params = new URLSearchParams({
    tags: words.join(','),
    tagmode: 'any',
    format: 'json',
    nojsoncallback: '1',
  });
  const data = await fetchJson<{
    items?: {
      title?: string;
      link?: string;
      media?: { m?: string };
      author?: string;
      published?: string;
      tags?: string;
    }[];
  }>(`https://www.flickr.com/services/feeds/photos_public.gne?${params.toString()}`);
  const items: WebImage[] = [];
  const seen = new Set<string>();
  for (const it of (data.items ?? []).slice(0, 12)) {
    const m = it.media?.m;
    if (!m || !it.link) continue;
    const bUrl = m.replace(/_m\.jpg$/, '_b.jpg');
    const match = it.link.match(/\/photos\/[^/]+\/(\d+)/);
    const photoId = match?.[1] || it.link;
    if (seen.has(photoId)) continue;
    seen.add(photoId);
    const authorMatch = it.author?.match(/"(.+)"/);
    const creator =
      authorMatch?.[1] ||
      it.author?.replace(/^nobody@flickr\.com\s*/i, '').replace(/[()"]/g, '');
    const tags = cleanTags((it.tags ?? '').split(/\s+/), 8);
    items.push({
      id: `flickr:${photoId}`,
      source: 'flickr',
      sourceName: 'Flickr Live',
      via: 'Flickr',
      nativeId: photoId,
      title: stripHtml(it.title) || 'Untitled',
      creator: creator ? truncate(creator.trim(), 60) : undefined,
      date: it.published ? it.published.slice(0, 10) : undefined,
      license: 'Flickr — check license at source',
      pageUrl: it.link,
      thumbUrl: bUrl,
      fullUrl: bUrl,
      originalUrl: m,
      tags: tags.length ? tags : keywordsOf(query, 4),
      sourceQuery: query,
    });
  }
  return { items };
};

/* ------------------------------------------------------------------ */
/* Art Institute of Chicago (keyless, IIIF images)                     */
/* ------------------------------------------------------------------ */

interface ArticArtwork {
  id?: number;
  title?: string;
  image_id?: string | null;
  artist_display?: string;
  date_display?: string;
  is_public_domain?: boolean;
  medium_display?: string;
  place_of_origin?: string;
  term_titles?: string[];
  classification_title?: string;
  thumbnail?: { width?: number; height?: number };
}

const artic: Adapter = async (query, page, opts) => {
  const limit = per(opts, 18, 100);
  const params = new URLSearchParams({
    q: query,
    page: String(page),
    limit: String(limit),
    fields:
      'id,title,image_id,artist_display,date_display,is_public_domain,thumbnail,medium_display,place_of_origin,term_titles,classification_title',
  });
  const data = await fetchJson<{
    data?: ArticArtwork[];
    pagination?: { total?: number };
  }>(`https://api.artic.edu/api/v1/artworks/search?${params.toString()}`, {
    headers: {
      Accept: 'application/json',
      'AIC-User-Agent': 'OpenChan (open visual research studio)',
    },
  });
  const items: WebImage[] = [];
  for (const a of data.data ?? []) {
    if (!a.id || !a.image_id) continue;
    const base = `https://www.artic.edu/iiif/2/${a.image_id}/full`;
    const thumbUrl = `${base}/843,/0/default.jpg`;
    const fullUrl = `${base}/1686,/0/default.jpg`;
    const tags = cleanTags(
      [
        ...(a.term_titles ?? []),
        a.classification_title ?? '',
        'museum',
        'art',
      ],
      8,
    );
    items.push({
      id: `artic:${a.id}`,
      source: 'artic',
      sourceName: 'Art Institute of Chicago',
      nativeId: String(a.id),
      title: stripHtml(a.title) || 'Untitled',
      creator: truncate(stripHtml(a.artist_display ?? ''), 70) || undefined,
      date: a.date_display || undefined,
      license: a.is_public_domain ? 'Public domain (CC0)' : 'Art Institute of Chicago — check terms',
      licenseUrl: 'https://www.artic.edu/open-access/open-access-images',
      pageUrl: `https://www.artic.edu/artworks/${a.id}`,
      thumbUrl,
      fullUrl,
      originalUrl: fullUrl,
      width: a.thumbnail?.width,
      height: a.thumbnail?.height,
      description: truncate(stripHtml(a.medium_display ?? ''), 220) || undefined,
      tags,
      sourceQuery: query,
    });
  }
  return { items, total: data.pagination?.total };
};

/* ------------------------------------------------------------------ */
/* Victoria & Albert Museum (keyless, IIIF images)                      */
/* ------------------------------------------------------------------ */

interface VamRecord {
  systemNumber?: string;
  _primaryTitle?: string;
  _primaryImageId?: string;
  _primaryDate?: string;
  _primaryPlace?: string;
  objectType?: string;
  _primaryMaker?: { name?: string } | string;
  _images?: { _iiif_image_base_url?: string; _primary_thumbnail?: string };
}

const vam: Adapter = async (query, page, opts) => {
  const limit = per(opts, 18, 100);
  const params = new URLSearchParams({
    q: query,
    images_exist: '1',
    page: String(page),
    page_size: String(limit),
  });
  const data = await fetchJson<{
    info?: { record_count?: number };
    records?: VamRecord[];
  }>(`https://api.vam.ac.uk/v2/objects/search?${params.toString()}`, {
    headers: { Accept: 'application/json' },
  });
  const items: WebImage[] = [];
  for (const r of data.records ?? []) {
    if (!r.systemNumber || !r._primaryImageId) continue;
    const base =
      r._images?._iiif_image_base_url ||
      `https://framemark.vam.ac.uk/collections/${r._primaryImageId}/`;
    const normalisedBase = base.endsWith('/') ? base : `${base}/`;
    const thumbUrl = `${normalisedBase}full/600,/0/default.jpg`;
    const fullUrl = `${normalisedBase}full/1200,/0/default.jpg`;
    const maker =
      typeof r._primaryMaker === 'string' ? r._primaryMaker : r._primaryMaker?.name ?? '';
    const title = stripHtml(r._primaryTitle ?? '') || 'Untitled';
    const tags = cleanTags(
      [
        r.objectType ?? '',
        r._primaryPlace ?? '',
        ...keywordsOf(title, 3),
        'museum',
        'design',
      ],
      8,
    );
    items.push({
      id: `vam:${r.systemNumber}`,
      source: 'vam',
      sourceName: 'V&A Collections',
      nativeId: r.systemNumber,
      title,
      creator: truncate(stripHtml(maker), 70) || undefined,
      date: r._primaryDate || undefined,
      license: 'V&A open access — check terms',
      licenseUrl: 'https://www.vam.ac.uk/info/ways-to-reuse-collection-images',
      pageUrl: `https://collections.vam.ac.uk/item/${r.systemNumber}/`,
      thumbUrl,
      fullUrl,
      originalUrl: fullUrl,
      tags,
      sourceQuery: query,
    });
  }
  return { items, total: data.info?.record_count };
};

/* ------------------------------------------------------------------ */
/* Internet Archive (keyless, deep historical image archive)            */
/* ------------------------------------------------------------------ */

interface ArchiveDoc {
  identifier?: string;
  title?: string;
  creator?: string | string[];
  date?: string;
  description?: string | string[];
  subject?: string | string[];
}

interface ArchiveMeta {
  metadata?: {
    title?: string | string[];
    creator?: string | string[];
    date?: string;
    description?: string | string[];
    subject?: string | string[];
    licenseurl?: string;
  };
  files?: {
    name?: string;
    width?: string | number;
    height?: string | number;
    size?: string | number;
    format?: string;
    source?: string;
    length?: string | number;
  }[];
}

/** "1860.56" or "31:00" or "1:02:03" → seconds */
function archiveLength(v: string | number | undefined): number | undefined {
  if (v == null) return undefined;
  const parts = String(v).split(':').map(Number);
  if (parts.some((n) => !Number.isFinite(n))) return undefined;
  const s = parts.reduce((acc, n) => acc * 60 + n, 0);
  return s > 0 ? Math.round(s) : undefined;
}

/** A movie item's browser-ready file: the H.264 derivative, else any mp4, else Ogg / WebM. */
export function archiveClip(
  files: ArchiveMeta['files'],
): { name: string; type: string; others: { name: string; type: string; height?: number }[]; seconds?: number; width?: number; height?: number } | null {
  const list = (files ?? []).filter((f) => !!f.name);
  const f =
    list.find((x) => /^h\.264$/i.test(x.format ?? '') && /\.mp4$/i.test(x.name!)) ??
    list.find((x) => /\.mp4$/i.test(x.name!) && !/\.thumbs\//.test(x.name!)) ??
    list.find((x) => /\.(ogv|webm)$/i.test(x.name!));
  if (!f?.name) return null;
  // the other playable copies, in case this one is gone or won't decode here
  const others = list.filter((x) => x !== f && /\.(mp4|ogv|webm)$/i.test(x.name!) && !/\.thumbs\//.test(x.name!)).slice(0, 3);
  return {
    name: f.name,
    others: others.map((x) => ({ name: x.name!, type: mimeOf(x.name!) ?? 'video/mp4', height: parseInt(String(x.height ?? ''), 10) || undefined })),
    type: mimeOf(f.name) ?? 'video/mp4',
    seconds: archiveLength(f.length),
    width: parseInt(String(f.width ?? ''), 10) || undefined,
    height: parseInt(String(f.height ?? ''), 10) || undefined,
  };
}

const archiveFile = (id: string, name: string) => `https://archive.org/download/${encodeURIComponent(id)}/${name.split('/').map(encodeURIComponent).join('/')}`;

/** Videos on: films, newsreels and home movies (TV news captures are lending-only, so left out). */
async function archiveMovies(query: string, page: number): Promise<WebImage[]> {
  const params = new URLSearchParams({
    q: `title:(${query}) AND mediatype:movies AND -collection:tvnews AND -collection:tvarchive`,
    rows: '6',
    page: String(page),
    output: 'json',
  });
  params.append('sort[]', 'downloads desc');
  for (const f of ['identifier', 'title', 'creator', 'date', 'description', 'subject']) params.append('fl[]', f);
  const data = await fetchJson<{ response?: { docs?: ArchiveDoc[] } }>(`https://archive.org/advancedsearch.php?${params.toString()}`);
  const out = await Promise.all(
    (data.response?.docs ?? []).map(async (doc): Promise<WebImage | null> => {
      const id = doc.identifier;
      if (!id) return null;
      const meta = await fetchJson<ArchiveMeta>(`https://archive.org/metadata/${encodeURIComponent(id)}`, { timeout: 4500 }).catch(() => null);
      const clip = archiveClip(meta?.files);
      if (!clip) return null;
      const m = meta?.metadata ?? {};
      const title = stripHtml(firstString(m.title) || doc.title || '') || 'Untitled';
      const subjectRaw = m.subject ?? doc.subject;
      const subjects = Array.isArray(subjectRaw) ? subjectRaw : typeof subjectRaw === 'string' ? subjectRaw.split(/[;,]/) : [];
      const description = truncate(stripHtml(firstString(m.description) || firstString(doc.description)), 220);
      const verdict = judge({ title, description, tags: subjects });
      const poster = `https://archive.org/services/img/${encodeURIComponent(id)}`;
      return {
        id: `archive:${id}`,
        source: 'archive',
        sourceName: 'Internet Archive',
        nativeId: id,
        title,
        creator: truncate(stripHtml(firstString(m.creator) || firstString(doc.creator)), 70) || undefined,
        date: (m.date || doc.date || '').slice(0, 24) || undefined,
        license: m.licenseurl ? 'Open licence at source' : 'Internet Archive — check item terms',
        licenseUrl: m.licenseurl || `https://archive.org/details/${id}`,
        pageUrl: `https://archive.org/details/${id}`,
        thumbUrl: poster,
        fullUrl: poster,
        width: clip.width ?? 640,
        height: clip.height ?? 480,
        description: description || undefined,
        tags: cleanTags([...subjects.slice(0, 5), ...keywordsOf(title, 3), 'film', 'archive'], 8),
        mature: verdict.mature || undefined,
        warning: verdict.warning,
        media: 'video',
        streamUrl: archiveFile(id, clip.name),
        streamType: clip.type,
        streamHeight: clip.height,
        streamAlts: clip.others.length ? clip.others.map((o) => ({ url: archiveFile(id, o.name), type: o.type, height: o.height })) : undefined,
        duration: clip.seconds,
        sourceQuery: query,
      };
    }),
  );
  return out.filter((x): x is WebImage => !!x);
}

function firstString(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0] ?? '';
  return value ?? '';
}

const archive: Adapter = async (query, page, opts) => {
  const clips = opts.video ? archiveMovies(query, page).catch(() => [] as WebImage[]) : Promise.resolve([] as WebImage[]);
  const limit = per(opts, 12, 50);
  const params = new URLSearchParams({
    q: `${query} AND mediatype:image`,
    rows: String(limit),
    page: String(page),
    output: 'json',
  });
  for (const f of ['identifier', 'title', 'creator', 'date', 'description', 'subject']) {
    params.append('fl[]', f);
  }
  const data = await fetchJson<{
    response?: { numFound?: number; docs?: ArchiveDoc[] };
  }>(`https://archive.org/advancedsearch.php?${params.toString()}`);
  const docs = data.response?.docs ?? [];
  const results = await Promise.all(
    docs.map(async (doc): Promise<WebImage | null> => {
      const identifier = doc.identifier;
      if (!identifier) return null;
      let meta: ArchiveMeta | null = null;
      try {
        meta = await fetchJson<ArchiveMeta>(
          `https://archive.org/metadata/${encodeURIComponent(identifier)}`,
          { timeout: 4500 },
        );
      } catch {
        meta = null;
      }
      const files = (meta?.files ?? []).filter(
        (f) =>
          !!f.name &&
          /\.(jpe?g|png|webp)$/i.test(f.name) &&
          !/thumb|__ia_thumb/i.test(f.name),
      );
      files.sort((a, b) => {
        const area = (f: (typeof files)[number]) =>
          (parseInt(String(f.width ?? '0'), 10) || 0) *
          (parseInt(String(f.height ?? '0'), 10) || 0);
        return area(b) - area(a);
      });
      const chosen =
        files.find((f) => {
          const bytes = parseInt(String(f.size ?? '0'), 10) || 0;
          return bytes > 0 && bytes < 7_500_000;
        }) ?? files[0];
      const imageUrl = chosen?.name
        ? `https://archive.org/download/${encodeURIComponent(identifier)}/${encodeURIComponent(chosen.name)}`
        : `https://archive.org/services/img/${encodeURIComponent(identifier)}`;
      const m = meta?.metadata ?? {};
      const title = stripHtml(firstString(m.title) || doc.title || '') || 'Untitled';
      const creator = truncate(stripHtml(firstString(m.creator) || firstString(doc.creator)), 70);
      const description = truncate(
        stripHtml(firstString(m.description) || firstString(doc.description)),
        220,
      );
      const subjectRaw = m.subject ?? doc.subject;
      const subjectList = Array.isArray(subjectRaw)
        ? subjectRaw
        : typeof subjectRaw === 'string'
          ? subjectRaw.split(/[;,]/)
          : [];
      const tags = cleanTags(
        [...subjectList.slice(0, 5), ...keywordsOf(title, 3), 'archive'],
        8,
      );
      const width = parseInt(String(chosen?.width ?? '0'), 10) || undefined;
      const height = parseInt(String(chosen?.height ?? '0'), 10) || undefined;
      const date = (m.date || doc.date || '').slice(0, 24) || undefined;
      return {
        id: `archive:${identifier}`,
        source: 'archive',
        sourceName: 'Internet Archive',
        nativeId: identifier,
        title,
        creator: creator || undefined,
        date,
        license: m.licenseurl ? 'Open licence at source' : 'Internet Archive — check item terms',
        licenseUrl: m.licenseurl || `https://archive.org/details/${identifier}`,
        pageUrl: `https://archive.org/details/${identifier}`,
        thumbUrl: imageUrl,
        fullUrl: imageUrl,
        originalUrl: imageUrl,
        width,
        height,
        description: description || undefined,
        tags,
        sourceQuery: query,
      };
    }),
  );
  return {
    items: [...results.filter((x): x is WebImage => !!x), ...(await clips)],
    total: data.response?.numFound,
  };
};

/* ------------------------------------------------------------------ */
/* Danbooru (keyless, huge tagged illustration index)                   */
/* ------------------------------------------------------------------ */

export interface DanbooruPost {
  id?: number;
  file_url?: string;
  large_file_url?: string;
  preview_file_url?: string;
  image_width?: number;
  image_height?: number;
  rating?: string;
  tag_string_artist?: string;
  tag_string_general?: string;
  tag_string_character?: string;
  tag_string_meta?: string;
  tag_string_copyright?: string;
  source?: string;
  created_at?: string;
  file_ext?: string;
  media_asset?: { duration?: number | null; variants?: { type?: string; url?: string; width?: number; height?: number; file_ext?: string }[] };
}

/** A Danbooru post's still poster and, for GIFs, clips and ugoira, the file that moves. */
export function danbooruMedia(p: DanbooruPost): { still?: string; media?: 'gif' | 'video'; url?: string; type?: string } {
  const ext = (p.file_ext ?? '').toLowerCase();
  const variants = p.media_asset?.variants ?? [];
  const still = (variants.find((v) => v.type === '720x720') ?? variants.find((v) => v.type === '360x360'))?.url ?? p.preview_file_url;
  if (ext === 'gif' && p.file_url) return { still, media: 'gif', url: p.file_url, type: 'image/gif' };
  // ugoira (frame zips) come with a webm sample; they are silent
  if (ext === 'zip') {
    const webm = variants.find((v) => v.type === 'sample' && v.file_ext === 'webm')?.url;
    return webm ? { still, media: 'gif', url: webm, type: 'video/webm' } : {};
  }
  if ((ext === 'mp4' || ext === 'webm') && p.file_url) {
    const sound = /(^|\s)(sound|audible_music|voice_acting)(\s|$)/.test(p.tag_string_meta ?? '');
    return { still, media: sound ? 'video' : 'gif', url: p.file_url, type: ext === 'mp4' ? 'video/mp4' : 'video/webm' };
  }
  return {};
}

const danbooru: Adapter = async (query, page, opts) => {
  const limit = per(opts, 20, 200);
  const rating = opts.mature ? '' : ' rating:general';
  // a search is one tag (words joined the booru way): anonymous searches allow two, the rating is one
  const params = new URLSearchParams({
    tags: `${query.trim().toLowerCase().replace(/\s+/g, '_')}${rating}`.trim(),
    limit: String(limit),
    page: String(page),
  });
  const data = await fetchJson<DanbooruPost[] | { success?: boolean; message?: string }>(
    `https://danbooru.donmai.us/posts.json?${params.toString()}`,
  );
  return { items: danbooruItems(Array.isArray(data) ? data : [], query) };
};

/** Danbooru posts as results (the search and the 18+ crawl's walk share it). */
export function danbooruItems(posts: DanbooruPost[], query: string): WebImage[] {
  const items: WebImage[] = [];
  for (const p of posts) {
    if (!p.id) continue;
    // every tag, not just the few kept: nothing sexual near minors, ever (src/lib/minors.ts)
    const allTags = [p.tag_string_general, p.tag_string_character, p.tag_string_copyright, p.tag_string_meta].join(' ').replace(/_/g, ' ');
    if (p.rating && p.rating !== 'g' && minorRisk(allTags)) continue;
    const moving = danbooruMedia(p);
    // a clip's or GIF's "large file" is the moving file itself: the grid gets the still poster
    if (['mp4', 'webm', 'zip', 'gif'].includes((p.file_ext ?? '').toLowerCase()) && !(moving.media && moving.still)) continue;
    const preview = moving.media ? moving.still! : p.large_file_url || p.file_url || p.preview_file_url;
    if (!preview) continue;
    const full = moving.media ? moving.still! : p.file_url || preview;
    const artist = (p.tag_string_artist ?? '').replace(/_/g, ' ').trim();
    const tags = cleanTags(
      [
        ...(p.tag_string_general ?? '').split(/\s+/).slice(0, 14).map((t) => t.replace(/_/g, ' ')),
        ...(p.tag_string_character ?? '').split(/\s+/).slice(0, 3).map((t) => t.replace(/_/g, ' ')),
        // meta tags carry ai-generated / ai-assisted
        ...(p.tag_string_meta ?? '').split(/\s+/).filter((t) => /^ai[-_]/.test(t)),
        'illustration',
      ],
      8,
    );
    const isMature = !!p.rating && p.rating !== 'g';
    items.push({
      id: `danbooru:${p.id}`,
      source: 'danbooru',
      sourceName: 'Danbooru',
      via: artist || 'Danbooru',
      nativeId: String(p.id),
      title: tags.slice(0, 4).join(', ') || `Post ${p.id}`,
      creator: truncate(artist, 60) || undefined,
      date: p.created_at ? p.created_at.slice(0, 10) : undefined,
      license: 'Artwork — check source and artist terms',
      licenseUrl: `https://danbooru.donmai.us/posts/${p.id}`,
      pageUrl: `https://danbooru.donmai.us/posts/${p.id}`,
      thumbUrl: preview,
      fullUrl: full,
      originalUrl: moving.url ?? full,
      width: p.image_width,
      height: p.image_height,
      tags,
      mature: isMature ? true : undefined,
      media: moving.media,
      streamUrl: moving.url,
      streamType: moving.type,
      duration: moving.media && p.media_asset?.duration ? Math.round(p.media_asset.duration * 10) / 10 : undefined,
      sourceQuery: query,
    });
  }
  return items;
}

/* ------------------------------------------------------------------ */
/* Apple Music artwork (iTunes Search API, keyless)                     */
/* ------------------------------------------------------------------ */

const itunes: Adapter = async (query, page) => {
  const limit = 24;
  const params = new URLSearchParams({
    term: query,
    media: 'music',
    entity: 'album',
    limit: String(limit),
    offset: String((page - 1) * limit),
    country: 'US',
  });
  const data = await fetchJson<{ results?: ItunesItem[] }>(
    `https://itunes.apple.com/search?${params.toString()}`,
  );
  const items: WebImage[] = [];
  for (const r of data.results ?? []) {
    const art = r.artworkUrl600 || r.artworkUrl100;
    if (!art) continue;
    const id = r.collectionId ?? r.trackId;
    if (!id) continue;
    const thumbUrl = art.replace(/\/\d+x\d+bb\.(jpg|png)$/i, '/600x600bb.$1');
    const fullUrl = art.replace(/\/\d+x\d+bb\.(jpg|png)$/i, '/1200x1200bb.$1');
    items.push({
      id: `itunes:${id}`,
      source: 'itunes',
      sourceName: 'Apple Music Art',
      via: 'iTunes',
      nativeId: String(id),
      title: stripHtml(r.collectionName || r.trackName || '') || 'Untitled',
      creator: truncate(stripHtml(r.artistName ?? ''), 60) || undefined,
      date: r.releaseDate ? r.releaseDate.slice(0, 10) : undefined,
      license: 'Album artwork — check source',
      licenseUrl: r.collectionViewUrl || 'https://music.apple.com',
      pageUrl: r.collectionViewUrl || 'https://music.apple.com',
      thumbUrl,
      fullUrl,
      originalUrl: fullUrl,
      tags: cleanTags(['album cover', 'music', r.primaryGenreName ?? '', ...keywordsOf(query, 2)], 6),
      sourceQuery: query,
    });
  }
  return { items };
};

/* ------------------------------------------------------------------ */
/* Optional keyed sources                                              */
/* ------------------------------------------------------------------ */

interface PexelsVideo {
  id: number;
  url?: string;
  image?: string;
  duration?: number;
  width?: number;
  height?: number;
  user?: { name?: string };
  video_files?: { link?: string; quality?: string; file_type?: string; width?: number; height?: number }[];
}

export function pexelsVideoItems(videos: PexelsVideo[], query: string): WebImage[] {
  const items: WebImage[] = [];
  for (const v of videos) {
    const files = (v.video_files ?? []).filter((f) => f.link && f.file_type === 'video/mp4');
    files.sort((a, b) => (b.height ?? 0) - (a.height ?? 0));
    const f = files.find((x) => Math.min(x.width ?? 0, x.height ?? 0) <= 720) ?? files[files.length - 1];
    if (!f?.link || !v.image) continue;
    items.push({
      id: `pexels:video:${v.id}`,
      source: 'pexels',
      sourceName: 'Pexels',
      nativeId: `video:${v.id}`,
      title: `${titleCase(query)} video`,
      creator: v.user?.name || undefined,
      license: 'Pexels License',
      licenseUrl: 'https://www.pexels.com/license/',
      pageUrl: v.url || `https://www.pexels.com/video/${v.id}/`,
      thumbUrl: v.image,
      fullUrl: v.image,
      width: v.width,
      height: v.height,
      tags: cleanTags([...keywordsOf(query, 3), 'stock video'], 6),
      media: 'video',
      streamUrl: f.link,
      streamType: 'video/mp4',
      duration: v.duration || undefined,
      sourceQuery: query,
    });
  }
  return items;
}

const pexels: Adapter = async (query, page, opts) => {
  const key = process.env.PEXELS_API_KEY;
  if (!key) return { items: [] };
  const clips = opts.video
    ? fetchJson<{ videos?: PexelsVideo[] }>(`https://api.pexels.com/videos/search?${new URLSearchParams({ query, per_page: '8', page: String(page) })}`, {
        headers: { Authorization: key },
      })
        .then((d) => pexelsVideoItems(d.videos ?? [], query))
        .catch(() => [] as WebImage[])
    : Promise.resolve([] as WebImage[]);
  const params = new URLSearchParams({ query, per_page: '20', page: String(page) });
  const data = await fetchJson<{
    total_results?: number;
    photos?: {
      id: number;
      width?: number;
      height?: number;
      photographer?: string;
      alt?: string;
      url?: string;
      src?: { original?: string; large2x?: string; large?: string; medium?: string };
    }[];
  }>(`https://api.pexels.com/v1/search?${params.toString()}`, {
    headers: { Authorization: key },
  });
  const items: WebImage[] = [];
  for (const p of data.photos ?? []) {
    const thumb = p.src?.large || p.src?.medium || p.src?.large2x;
    if (!thumb) continue;
    items.push({
      id: `pexels:${p.id}`,
      source: 'pexels',
      sourceName: 'Pexels',
      nativeId: String(p.id),
      title: truncate(stripHtml(p.alt ?? '') || `${titleCase(query)} photo`, 80),
      creator: p.photographer || undefined,
      license: 'Pexels License',
      licenseUrl: 'https://www.pexels.com/license/',
      pageUrl: p.url || `https://www.pexels.com/photo/${p.id}/`,
      thumbUrl: thumb,
      fullUrl: p.src?.large2x || p.src?.original || thumb,
      originalUrl: p.src?.original || thumb,
      width: p.width,
      height: p.height,
      tags: cleanTags([...keywordsOf(query, 3), ...keywordsOf(p.alt ?? '', 3), 'stock photo'], 7),
      sourceQuery: query,
    });
  }
  return { items: [...items, ...(await clips)], total: data.total_results };
};

const unsplash: Adapter = async (query, page) => {
  const key = process.env.UNSPLASH_ACCESS_KEY;
  if (!key) return { items: [] };
  const params = new URLSearchParams({ query, per_page: '20', page: String(page) });
  const data = await fetchJson<{
    total?: number;
    results?: {
      id: string;
      width?: number;
      height?: number;
      description?: string | null;
      alt_description?: string | null;
      user?: { name?: string };
      links?: { html?: string };
      urls?: { regular?: string; full?: string; raw?: string; small?: string };
      tags?: { title?: string }[];
    }[];
  }>(`https://api.unsplash.com/search/photos?${params.toString()}`, {
    headers: { Authorization: `Client-ID ${key}` },
  });
  const items: WebImage[] = [];
  for (const p of data.results ?? []) {
    const thumb = p.urls?.regular || p.urls?.small || p.urls?.full;
    if (!thumb) continue;
    items.push({
      id: `unsplash:${p.id}`,
      source: 'unsplash',
      sourceName: 'Unsplash',
      nativeId: p.id,
      title:
        truncate(stripHtml(p.description || p.alt_description || '') || `${titleCase(query)} photo`, 80),
      creator: p.user?.name || undefined,
      license: 'Unsplash License',
      licenseUrl: 'https://unsplash.com/license',
      pageUrl: p.links?.html || `https://unsplash.com/photos/${p.id}`,
      thumbUrl: thumb,
      fullUrl: p.urls?.full || p.urls?.raw || thumb,
      originalUrl: p.urls?.raw || thumb,
      width: p.width,
      height: p.height,
      tags: cleanTags(
        [...(p.tags ?? []).map((t) => t.title ?? ''), ...keywordsOf(query, 3)],
        7,
      ),
      sourceQuery: query,
    });
  }
  return { items, total: data.total };
};

interface PixabayVideo {
  id: number;
  pageURL?: string;
  tags?: string;
  duration?: number;
  user?: string;
  videos?: Record<'large' | 'medium' | 'small' | 'tiny', { url?: string; width?: number; height?: number; thumbnail?: string } | undefined>;
}

export function pixabayVideoItems(hits: PixabayVideo[], query: string): WebImage[] {
  const items: WebImage[] = [];
  for (const h of hits) {
    const v = h.videos;
    const file = [v?.medium, v?.small, v?.large, v?.tiny].find((x) => x?.url);
    const poster = v?.medium?.thumbnail || v?.large?.thumbnail || v?.small?.thumbnail;
    if (!file?.url || !poster) continue;
    items.push({
      id: `pixabay:video:${h.id}`,
      source: 'pixabay',
      sourceName: 'Pixabay',
      nativeId: `video:${h.id}`,
      title: truncate(titleCase((h.tags ?? '').split(',')[0] || query), 60),
      creator: h.user || undefined,
      license: 'Pixabay Content License',
      licenseUrl: 'https://pixabay.com/service/license-summary/',
      pageUrl: h.pageURL || `https://pixabay.com/videos/id-${h.id}/`,
      thumbUrl: poster,
      fullUrl: poster,
      width: file.width,
      height: file.height,
      tags: cleanTags([...(h.tags ?? '').split(','), 'stock video'], 8),
      media: 'video',
      streamUrl: file.url,
      streamType: 'video/mp4',
      duration: h.duration || undefined,
      sourceQuery: query,
    });
  }
  return items;
}

const pixabay: Adapter = async (query, page, opts) => {
  const key = process.env.PIXABAY_API_KEY;
  if (!key) return { items: [] };
  const clips = opts.video
    ? fetchJson<{ hits?: PixabayVideo[] }>(
        `https://pixabay.com/api/videos/?${new URLSearchParams({ key, q: query, per_page: '8', page: String(page), safesearch: String(!opts.mature) })}`,
      )
        .then((d) => pixabayVideoItems(d.hits ?? [], query))
        .catch(() => [] as WebImage[])
    : Promise.resolve([] as WebImage[]);
  const params = new URLSearchParams({
    key,
    q: query,
    per_page: '20',
    page: String(page),
    image_type: 'photo',
    safesearch: String(!opts.mature),
  });
  const data = await fetchJson<{
    totalHits?: number;
    hits?: {
      id: number;
      pageURL?: string;
      tags?: string;
      previewURL?: string;
      webformatURL?: string;
      largeImageURL?: string;
      imageWidth?: number;
      imageHeight?: number;
      user?: string;
    }[];
  }>(`https://pixabay.com/api/?${params.toString()}`);
  const items: WebImage[] = [];
  for (const p of data.hits ?? []) {
    const thumb = p.webformatURL || p.previewURL;
    if (!thumb) continue;
    items.push({
      id: `pixabay:${p.id}`,
      source: 'pixabay',
      sourceName: 'Pixabay',
      nativeId: String(p.id),
      title: truncate(titleCase((p.tags ?? '').split(',')[0] || query), 60),
      creator: p.user || undefined,
      license: 'Pixabay Content License',
      licenseUrl: 'https://pixabay.com/service/license-summary/',
      pageUrl: p.pageURL || `https://pixabay.com/photos/id-${p.id}/`,
      thumbUrl: thumb,
      fullUrl: p.largeImageURL || thumb,
      originalUrl: p.largeImageURL || thumb,
      width: p.imageWidth,
      height: p.imageHeight,
      tags: cleanTags([...(p.tags ?? '').split(','), ...keywordsOf(query, 2)], 8),
      sourceQuery: query,
    });
  }
  return { items: [...items, ...(await clips)], total: data.totalHits };
};

const giphy: Adapter = async (query, page, opts) => {
  const key = process.env.GIPHY_API_KEY;
  if (!key) return { items: [] };
  const limit = 20;
  const params = new URLSearchParams({
    api_key: key,
    q: query,
    limit: String(limit),
    offset: String((page - 1) * limit),
    rating: opts.mature ? 'r' : 'pg-13',
  });
  const data = await fetchJson<{
    total_count?: number;
    data?: {
      id: string;
      title?: string;
      url?: string;
      username?: string;
      rating?: string;
      images?: Record<string, { url?: string; width?: string; height?: string; mp4?: string }>;
    }[];
  }>(`https://api.giphy.com/v1/gifs/search?${params.toString()}`);
  const items: WebImage[] = [];
  for (const g of data.data ?? []) {
    // stills for the grid; the mp4 rendition plays (a tenth of the GIF's weight)
    const still = g.images?.original_still || g.images?.fixed_width_still || g.images?.downsized_still;
    const loop = g.images?.original?.mp4 || g.images?.fixed_width?.mp4 || g.images?.downsized_small?.mp4;
    const img = still?.url ? still : g.images?.fixed_width || g.images?.downsized_medium || g.images?.original;
    const full = still?.url ? still : g.images?.downsized_large || g.images?.original || img;
    if (!img?.url) continue;
    items.push({
      id: `giphy:${g.id}`,
      source: 'giphy',
      sourceName: 'GIPHY',
      nativeId: g.id,
      title: stripHtml(g.title) || 'GIF',
      creator: g.username || undefined,
      license: 'GIPHY — check source',
      licenseUrl: 'https://support.giphy.com/hc/en-us/articles/360020027752-GIPHY-User-Terms-of-Service',
      pageUrl: g.url || `https://giphy.com/gifs/${g.id}`,
      thumbUrl: img.url,
      fullUrl: full?.url || img.url,
      originalUrl: full?.url || img.url,
      width: parseInt(img.width ?? '0', 10) || undefined,
      height: parseInt(img.height ?? '0', 10) || undefined,
      tags: cleanTags([...keywordsOf(query, 3), 'gif', 'motion'], 6),
      mature: g.rating === 'r' ? true : undefined,
      media: still?.url ? 'gif' : undefined,
      streamUrl: still?.url ? loop || g.images?.original?.url : undefined,
      streamType: still?.url ? (loop ? 'video/mp4' : 'image/gif') : undefined,
      sourceQuery: query,
    });
  }
  return { items, total: data.total_count };
};

const tmdb: Adapter = async (query, page, opts) => {
  const key = process.env.TMDB_API_KEY;
  if (!key) return { items: [] };
  const params = new URLSearchParams({
    api_key: key,
    query,
    page: String(page),
    include_adult: String(opts.mature),
    language: 'en-US',
  });
  const data = await fetchJson<{
    total_results?: number;
    total_pages?: number;
    results?: {
      id: number;
      title?: string;
      original_title?: string;
      overview?: string;
      poster_path?: string | null;
      backdrop_path?: string | null;
      release_date?: string;
      adult?: boolean;
      vote_average?: number;
    }[];
  }>(`https://api.themoviedb.org/3/search/movie?${params.toString()}`);
  const items: WebImage[] = [];
  for (const m of data.results ?? []) {
    const path = m.poster_path || m.backdrop_path;
    if (!path) continue;
    const thumb = `https://image.tmdb.org/t/p/w500${path}`;
    const full = `https://image.tmdb.org/t/p/w780${path}`;
    const title = stripHtml(m.title || m.original_title || '') || 'Untitled';
    items.push({
      id: `tmdb:${m.id}`,
      source: 'tmdb',
      sourceName: 'TMDB',
      nativeId: String(m.id),
      title,
      creator: m.release_date ? m.release_date.slice(0, 4) : undefined,
      date: m.release_date || undefined,
      license: 'Film artwork — check source',
      licenseUrl: 'https://www.themoviedb.org/documentation/api/terms-of-use',
      pageUrl: `https://www.themoviedb.org/movie/${m.id}`,
      thumbUrl: thumb,
      fullUrl: full,
      originalUrl: full,
      description: truncate(stripHtml(m.overview ?? ''), 280) || undefined,
      tags: cleanTags(['movie poster', 'film', ...keywordsOf(title, 3)], 7),
      mature: m.adult ? true : undefined,
      sourceQuery: query,
    });
  }
  return { items, total: data.total_results };
};

/* ------------------------------------------------------------------ */
/* Registry + runner                                                   */
/* ------------------------------------------------------------------ */

const SOURCE_DEFS: SourceDef[] = [
  {
    id: 'mastodon',
    label: 'Mastodon',
    blurb: 'Public hashtag timelines from large Mastodon instances (ActivityPub).',
    homepage: 'https://joinmastodon.org',
    matureCapable: true,
    adapter: mastodon,
  },
  {
    id: 'pixelfed',
    label: 'Pixelfed',
    blurb: 'Federated photo sharing — photography, fashion, street.',
    homepage: 'https://pixelfed.org',
    matureCapable: true,
    adapter: pixelfed,
  },
  {
    id: 'lemmy',
    label: 'Lemmy',
    blurb: 'Image posts from federated Lemmy forums.',
    homepage: 'https://join-lemmy.org',
    matureCapable: true,
    adapter: lemmy,
  },
  {
    id: 'misskey',
    label: 'Misskey',
    blurb: 'Hashtag search on Misskey.io (federated).',
    homepage: 'https://misskey-hub.net',
    matureCapable: true,
    adapter: misskey,
  },
  {
    id: 'bluesky',
    label: 'Bluesky',
    blurb: 'Image posts from the Bluesky public search — designers, photographers, fashion.',
    homepage: 'https://bsky.app',
    matureCapable: true,
    adapter: bluesky,
  },
  {
    id: 'arena',
    label: 'Are.na',
    blurb: 'Curated public Are.na channels: moodboards, posters, editorial, UI, streetwear, logos.',
    homepage: 'https://www.are.na',
    adapter: arena,
  },
  {
    id: 'wellcome',
    label: 'Wellcome Collection',
    blurb: 'Medical history, botany, prints and ephemera — mostly public domain, IIIF.',
    homepage: 'https://wellcomecollection.org',
    adapter: wellcome,
  },
  {
    id: 'polyhaven',
    label: 'Poly Haven',
    blurb: 'CC0 textures, HDRIs and 3D models for design and rendering.',
    homepage: 'https://polyhaven.com',
    adapter: polyhaven,
  },
  {
    id: 'openchan',
    label: 'OpenChan boards',
    blurb: "Images posted to OpenChan's own anonymous boards.",
    homepage: '/boards.html',
    adapter: openchanBoards,
  },
  {
    id: 'openverse',
    label: 'Openverse',
    blurb: 'CC-licensed photos, art and media from across the open web.',
    homepage: 'https://openverse.org',
    matureCapable: true,
    adapter: openverse,
  },
  {
    id: 'wikimedia',
    label: 'Wikimedia Commons',
    blurb: 'Photographs, archival scans and diagrams from the Commons.',
    homepage: 'https://commons.wikimedia.org',
    adapter: wikimedia,
  },
  {
    id: 'europeana',
    label: 'Europeana',
    blurb: 'Open-licence photographs, posters and objects from European museums and archives.',
    homepage: 'https://www.europeana.eu',
    adapter: europeana,
  },
  {
    id: 'wallhaven',
    label: 'Wallhaven',
    blurb: 'Digital art, illustration and wallpapers (SFW; 18+ unlock needs WALLHAVEN_API_KEY).',
    homepage: 'https://wallhaven.cc',
    matureCapable: true,
    adapter: wallhaven,
  },
  {
    id: 'flickr',
    label: 'Flickr Live',
    blurb: 'Fresh public uploads straight from the Flickr photo feed.',
    homepage: 'https://www.flickr.com/explore',
    adapter: flickr,
  },
  {
    id: 'cleveland',
    label: 'Cleveland Museum of Art',
    blurb: 'Open-access CC0 artworks, prints and objects.',
    homepage: 'https://www.clevelandart.org/art/collection',
    adapter: cleveland,
  },
  {
    id: 'met',
    label: 'The Met',
    blurb: 'Open-access art and artifacts from the Metropolitan Museum.',
    homepage: 'https://www.metmuseum.org/art/collection',
    adapter: met,
  },
  {
    id: 'openi',
    label: 'Open-i (medicine)',
    blurb: 'Clinical photographs and X-rays from open-access medical papers (US National Library of Medicine).',
    homepage: 'https://openi.nlm.nih.gov',
    crawlOnly: true,
    adapter: openi,
  },
  {
    id: 'nasa',
    label: 'NASA',
    blurb: 'Space, Earth science and mission imagery from NASA.',
    homepage: 'https://images.nasa.gov',
    adapter: nasa,
  },
  {
    id: 'openlibrary',
    label: 'Book Covers',
    blurb: 'Vintage and modern book covers from the Open Library.',
    homepage: 'https://openlibrary.org/explore',
    adapter: openlibrary,
  },
  {
    id: 'tvmaze',
    label: 'TVMaze',
    blurb: 'TV series posters and key art — crime shows, dramas and more.',
    homepage: 'https://www.tvmaze.com',
    adapter: tvmaze,
  },
  {
    id: 'deezer',
    label: 'Album Covers',
    blurb: 'Record sleeves and album artwork via Deezer.',
    homepage: 'https://www.deezer.com',
    adapter: deezer,
  },
  {
    id: 'podcasts',
    label: 'Podcast Art',
    blurb: 'Cover art from podcasts via Apple Podcasts.',
    homepage: 'https://podcasts.apple.com',
    adapter: podcasts,
  },
  {
    id: 'artic',
    label: 'Art Institute of Chicago',
    blurb: '133k artworks from the Art Institute of Chicago — paintings, prints, photography and design.',
    homepage: 'https://www.artic.edu/collection',
    adapter: artic,
  },
  {
    id: 'vam',
    label: 'V&A Collections',
    blurb: 'The Victoria and Albert Museum — design, fashion, posters, illustration and photography.',
    homepage: 'https://collections.vam.ac.uk',
    adapter: vam,
  },
  {
    id: 'archive',
    label: 'Internet Archive',
    blurb: 'Deep historical images, scanned books, lithographs and vernacular photography.',
    homepage: 'https://archive.org',
    adapter: archive,
  },
  {
    id: 'danbooru',
    label: 'Danbooru',
    blurb: 'Millions of tagged illustrations and anime art — SFW by default, 18+ optional.',
    homepage: 'https://danbooru.donmai.us',
    matureCapable: true,
    adapter: danbooru,
  },
  {
    id: 'itunes',
    label: 'Apple Music Art',
    blurb: 'Album covers and record artwork via the iTunes catalogue.',
    homepage: 'https://music.apple.com',
    adapter: itunes,
  },
  {
    id: 'pexels',
    label: 'Pexels',
    blurb: 'Free stock photography — add PEXELS_API_KEY to enable.',
    homepage: 'https://www.pexels.com',
    requiresKey: 'PEXELS_API_KEY',
    adapter: pexels,
  },
  {
    id: 'unsplash',
    label: 'Unsplash',
    blurb: 'Community photography — add UNSPLASH_ACCESS_KEY to enable.',
    homepage: 'https://unsplash.com',
    requiresKey: 'UNSPLASH_ACCESS_KEY',
    adapter: unsplash,
  },
  {
    id: 'pixabay',
    label: 'Pixabay',
    blurb: 'Free photos and illustrations — add PIXABAY_API_KEY to enable.',
    homepage: 'https://pixabay.com',
    requiresKey: 'PIXABAY_API_KEY',
    adapter: pixabay,
  },
  {
    id: 'giphy',
    label: 'GIPHY',
    blurb: 'GIFs and stickers — add GIPHY_API_KEY to enable.',
    homepage: 'https://giphy.com',
    requiresKey: 'GIPHY_API_KEY',
    matureCapable: true,
    adapter: giphy,
  },
  {
    id: 'tmdb',
    label: 'TMDB',
    blurb: 'Movie posters and backdrops — add TMDB_API_KEY to enable.',
    homepage: 'https://www.themoviedb.org',
    requiresKey: 'TMDB_API_KEY',
    matureCapable: true,
    adapter: tmdb,
  },
  {
    id: 'fourchan',
    label: '4chan',
    blurb: 'Anonymous imageboard threads: pictures, GIFs and webms, raw. 18+ boards only with 18+ on.',
    homepage: 'https://www.4chan.org',
    matureCapable: true,
    adapter: fourchan,
  },
  {
    id: 'peertube',
    label: 'PeerTube',
    blurb: 'Federated, open video from thousands of independent PeerTube instances (via SepiaSearch).',
    homepage: 'https://sepiasearch.org',
    matureCapable: true,
    videoOnly: true,
    adapter: peertube,
  },
  {
    id: 'inaturalist',
    label: 'iNaturalist',
    blurb: 'Research-grade wildlife and plant observations with openly licensed photos.',
    homepage: 'https://www.inaturalist.org',
    adapter: inaturalist,
  },
  {
    id: 'yandere',
    label: 'yande.re',
    blurb: 'High-resolution illustration and magazine scans. 18+ only (an adult host).',
    homepage: 'https://yande.re',
    matureCapable: true,
    adapter: yandere,
  },
  {
    id: 'konachan',
    label: 'Konachan',
    blurb: 'Anime wallpapers and illustration — safe-rated by default, 18+ optional.',
    homepage: 'https://konachan.net',
    matureCapable: true,
    adapter: konachan,
  },
  {
    id: 'safebooru',
    label: 'Safebooru',
    blurb: 'A large safe-for-work tagged illustration booru, GIFs included.',
    homepage: 'https://safebooru.org',
    adapter: safebooru,
  },
  {
    id: 'e621',
    label: 'e621',
    blurb: 'Tagged furry and creature art, GIFs and clips. 18+ only (an adult host).',
    homepage: 'https://e621.net',
    matureCapable: true,
    adapter: e621,
  },
  {
    id: 'coub',
    label: 'Coub',
    blurb: 'Short looping clips, played silent like GIFs.',
    homepage: 'https://coub.com',
    matureCapable: true,
    adapter: coub,
  },
  {
    id: 'mia',
    label: 'Mia',
    blurb: 'Minneapolis Institute of Art: public-domain paintings, prints, photographs and objects.',
    homepage: 'https://collections.artsmia.org',
    adapter: mia,
  },
  {
    id: 'digitalnz',
    label: 'DigitalNZ',
    blurb: "New Zealand's libraries, museums and archives: historic photographs, posters and ephemera — add DIGITALNZ_API_KEY to enable.",
    homepage: 'https://digitalnz.org',
    requiresKey: 'DIGITALNZ_API_KEY',
    adapter: digitalnz,
  },
  {
    id: 'wikiart',
    label: 'WikiArt',
    blurb: 'Paintings across art history, from the old masters to the contemporary.',
    homepage: 'https://www.wikiart.org',
    adapter: wikiart,
  },
  {
    id: 'sketchfab',
    label: 'Sketchfab',
    blurb: 'Rendered previews of 3D models: characters, scans, architecture and props.',
    homepage: 'https://sketchfab.com',
    matureCapable: true,
    adapter: sketchfab,
  },
  {
    id: 'artstation',
    label: 'ArtStation',
    blurb: 'Concept art, illustration and 3D from working artists.',
    homepage: 'https://www.artstation.com',
    matureCapable: true,
    adapter: artstation,
  },
  {
    id: 'derpibooru',
    label: 'Derpibooru',
    blurb: 'A big tagged booru of pony fan art — safe by default, 18+ optional.',
    homepage: 'https://derpibooru.org',
    matureCapable: true,
    adapter: derpibooru,
  },
  {
    id: 'furbooru',
    label: 'Furbooru',
    blurb: 'Tagged furry art — safe by default, 18+ optional.',
    homepage: 'https://furbooru.org',
    matureCapable: true,
    adapter: furbooru,
  },
  {
    id: 'xbooru',
    label: 'Xbooru',
    blurb: 'Hentai and adult illustration. 18+ only (an adult host).',
    homepage: 'https://xbooru.com',
    matureCapable: true,
    adapter: xbooru,
  },
  {
    id: 'gelbooru',
    label: 'Gelbooru',
    blurb: 'A very large tagged anime booru. 18+ only — add GELBOORU_API_KEY and GELBOORU_USER_ID to enable.',
    homepage: 'https://gelbooru.com',
    requiresKey: 'GELBOORU_API_KEY',
    matureCapable: true,
    adapter: gelbooru,
  },
  {
    id: 'rule34',
    label: 'Rule34',
    blurb: 'Adult fan art of everything. 18+ only — add R34_API_KEY and R34_USER_ID to enable.',
    homepage: 'https://rule34.xxx',
    requiresKey: 'R34_API_KEY',
    matureCapable: true,
    adapter: rule34,
  },
  {
    id: 'redgifs',
    label: 'RedGifs',
    blurb: 'Adult clips and loops, streamed through openchan. 18+ only.',
    homepage: 'https://www.redgifs.com',
    matureCapable: true,
    adapter: redgifs,
  },
  {
    id: 'desuarchive',
    label: 'Desuarchive',
    blurb: 'A 4chan archive whose files stay: /a/, /co/, /g/, /k/, /tg/, /wsg/ and more safe-for-work boards.',
    homepage: 'https://desuarchive.org',
    adapter: desuarchive,
  },
  {
    id: 'smithsonian',
    label: 'Smithsonian',
    blurb: "CC0 images from the Smithsonian's museums — add SMITHSONIAN_API_KEY (api.data.gov) to enable.",
    homepage: 'https://www.si.edu/openaccess',
    requiresKey: 'SMITHSONIAN_API_KEY',
    adapter: smithsonian,
  },
  {
    id: 'scryfall',
    label: 'Scryfall',
    blurb: 'Fantasy illustration: the painting on every Magic card, credited to its artist.',
    homepage: 'https://scryfall.com',
    adapter: scryfall,
  },
  {
    id: 'deviantart',
    label: 'DeviantArt',
    blurb: 'Art of every kind from the largest artist community, through its public feeds.',
    homepage: 'https://www.deviantart.com',
    matureCapable: true,
    adapter: deviantart,
  },
  {
    id: 'rumsey',
    label: 'David Rumsey Maps',
    blurb: 'Historical maps, atlases and globes from the 16th to the 21st century.',
    homepage: 'https://www.davidrumsey.com',
    crawlOnly: true, // its search takes 1 to 10 s
    adapter: rumsey,
  },
  {
    id: 'nga',
    label: 'National Gallery of Art',
    blurb: 'Paintings, prints, drawings and photographs, CC0. Read from the gallery\u2019s open data into the index.',
    homepage: 'https://www.nga.gov',
    indexOnly: true,
    adapter: async () => ({ items: [] }),
  },
];

export function isSourceEnabled(def: SourceDef): boolean {
  return !sourceDisabled(def.id) && (!def.requiresKey || !!process.env[def.requiresKey]);
}

export function getSourceInfos(): SourceInfo[] {
  return SOURCE_DEFS.map((d) => {
    const enabled = isSourceEnabled(d);
    return {
      id: d.id,
      label: d.label,
      blurb: d.blurb,
      homepage: d.homepage,
      enabled,
      matureCapable: !!d.matureCapable,
      requiresKey: d.requiresKey,
      keyConfigured: d.requiresKey ? enabled : undefined,
    };
  });
}

export function enabledSourceIds(): WebSourceId[] {
  return SOURCE_DEFS.filter(isSourceEnabled).map((d) => d.id);
}

export interface SourceOutcome {
  id: WebSourceId;
  label: string;
  items: WebImage[];
  total?: number;
  ms: number;
  error?: string;
}

export async function runSources(
  query: string,
  page: number,
  opts: {
    mature?: boolean;
    sourceIds?: WebSourceId[];
    topic?: Topic;
    perPage?: number;
    /** Videos is on: clips are wanted, and video-only sources run */
    video?: boolean;
    /** answer after this many ms with whatever arrived; late sources go to onLate */
    deadline?: number;
    onLate?: (outcome: SourceOutcome) => void;
    /** answer sooner: once this share of the sources gave this many pictures, `after` ms at the earliest */
    enough?: { share: number; items: number; after: number };
    /** told of each source as it answers */
    onEach?: (outcome: SourceOutcome) => void;
    /** what these sources already said to this very page (server/answers.ts): not asked twice */
    answers?: Answers;
  } = {},
): Promise<SourceOutcome[]> {
  const runOpts: RunOpts = { mature: !!opts.mature, topic: opts.topic, perPage: opts.perPage, video: !!opts.video };
  const wanted = opts.sourceIds ? new Set(opts.sourceIds) : opts.topic ? new Set(opts.topic.sources) : null;
  const media = hasMediaIntent(query);
  const defs = SOURCE_DEFS.filter(
    (d) =>
      isSourceEnabled(d) &&
      !d.indexOnly &&
      (!wanted || wanted.has(d.id)) &&
      (!d.crawlOnly || !!opts.sourceIds?.includes(d.id)) &&
      (!d.videoOnly || !!opts.video) &&
      // music / podcast / TV / book catalogues only answer media questions
      (!MEDIA_SOURCES.has(d.id) || media || (opts.topic?.sources.includes(d.id) ?? false)),
  );
  const run = (def: SourceDef) =>
    (async (): Promise<SourceOutcome> => {
      const start = Date.now();
      try {
        // keyword sources get the topic's search phrase; hashtag/channel sources read opts.topic
        const q = opts.topic && !TOPIC_NATIVE.has(def.id) ? opts.topic.query ?? query : query;
        const res = await def.adapter(q, page, runOpts);
        const items: WebImage[] = [];
        for (const raw of res.items) {
          const t = tagContent(raw);
          if (t.forbidden) {
            hit('minors');
            continue;
          }
          if (t.item.warning && !raw.warning) hit('graphic-words');
          const it = t.item;
          if (it.mature && !runOpts.mature) continue;
          // Rules → "Warned posts shown blurred" off: warned posts go behind 18+ instead
          if (it.warning && !ruleOn('blur-warned')) {
            if (!runOpts.mature) continue;
            items.push({ ...it, mature: true });
            continue;
          }
          items.push(it);
        }
        const outcome = { id: def.id, label: def.label, items, total: res.total, ms: Date.now() - start };
        opts.onEach?.(outcome);
        return outcome;
      } catch (err) {
        const raw = err instanceof Error ? err.message : 'unavailable';
        let message = raw;
        if (/timeout|aborted/i.test(raw)) message = 'timed out';
        else if (/fetch failed|ECONN|ENOTFOUND|HTTP 5/i.test(raw)) message = 'source unreachable';
        else if (/HTTP 429/.test(raw)) message = 'rate limited';
        return {
          id: def.id,
          label: def.label,
          items: [],
          ms: Date.now() - start,
          error: message,
        };
      }
    })();
  if (!opts.deadline) return Promise.all(defs.map(run));
  // One cut-off for the page: the deadline, or sooner once most sources have answered with
  // plenty to show. The few slow ones used to cost every page the full wait.
  let cut!: () => void;
  const over = new Promise<void>((resolve) => (cut = resolve));
  const timer = setTimeout(cut, opts.deadline);
  const t0 = Date.now();
  let answered = 0;
  let found = 0;
  let early: NodeJS.Timeout | undefined;
  const enough = () => {
    const e = opts.enough;
    if (!e || early || answered < defs.length * e.share || found < e.items) return;
    early = setTimeout(cut, Math.max(0, t0 + e.after - Date.now()));
  };
  const outcomes = await Promise.all(
    defs.map((def) => {
      const start = Date.now();
      const before = opts.answers?.get(def.id);
      const job = before ?? run(def);
      if (before) void before.then((o) => !o.error && opts.onEach?.(o));
      else opts.answers?.set(def.id, job);
      let done = false;
      void job.then((o) => {
        done = true;
        answered++;
        found += o.items.length;
        enough();
      });
      return Promise.race([
        job,
        over.then((): SourceOutcome => {
          // (one picked up from before is already spoken for)
          if (!done && !before) void job.then((late) => opts.onLate?.(late));
          return { id: def.id, label: def.label, items: [], ms: Date.now() - start, error: 'still loading' };
        }),
      ]);
    }),
  );
  clearTimeout(timer);
  clearTimeout(early);
  return outcomes;
}

/** Round-robin interleave so every source gets airtime on page one. */
export function interleave(outcomes: SourceOutcome[]): WebImage[] {
  const out: WebImage[] = [];
  const seen = new Set<string>();
  const cursors = outcomes.map(() => 0);
  let remaining = true;
  while (remaining) {
    remaining = false;
    for (let i = 0; i < outcomes.length; i++) {
      const list = outcomes[i].items;
      while (cursors[i] < list.length) {
        const item = list[cursors[i]++];
        // same picture from two sources / sizes / federated copies → keep the first
        const keys = [item.id, ...keysOf(item)];
        if (keys.some((k) => seen.has(k))) continue;
        for (const k of keys) seen.add(k);
        out.push(item);
        remaining = true;
        break;
      }
      if (cursors[i] < outcomes[i].items.length) remaining = true;
    }
  }
  return out;
}

export { hostOf };
