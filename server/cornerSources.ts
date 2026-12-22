/**
 * Sources from the corners of the internet: a museum (Mia), a national heritage
 * aggregator (DigitalNZ), WikiArt, Sketchfab and ArtStation, the Philomena
 * boorus (Derpibooru, Furbooru), Gelbooru-style boards (Xbooru keyless; Gelbooru
 * and Rule34.xxx with their keys), RedGifs, a 4chan archive (Desuarchive) and
 * the Smithsonian's open access API (with its key).
 *
 * Each adapter only parses a public API; the registry and the runner live in
 * sources.ts, which also tags every item (src/lib/contentTags.ts) and keeps
 * adult items out of searches with 18+ off. Here a source's own rating sets
 * `mature` first. Moving pictures follow WebImage's media fields (see
 * moreSources.ts): stills in thumbUrl / fullUrl, the clip in streamUrl.
 */
import type { StreamAlt, WebImage } from '../src/types';
import type { RunOpts, SourceResult } from './sources';
import { minorRisk } from '../src/lib/minors';
import { mimeOf } from './moreSources';
import { cleanTags, fetchJson, stripHtml, truncate } from './util';

type Adapter = (query: string, page: number, opts: RunOpts) => Promise<SourceResult>;

const per = (opts: RunOpts | undefined, normal: number, max: number) => (opts?.perPage ? Math.min(opts.perPage, max) : normal);
const words = (q: string) => q.toLowerCase().split(/[^\p{L}\p{N}'-]+/u).filter(Boolean);
const num = (v: unknown): number | undefined => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : undefined;
};

/* ------------------------------------------------------------------ */
/* Mia — Minneapolis Institute of Art                                   */
/* ------------------------------------------------------------------ */

export interface MiaHit {
  _id?: string;
  _source?: {
    id?: number | string;
    title?: string;
    artist?: string;
    dated?: string;
    medium?: string;
    classification?: string;
    object_name?: string;
    department?: string;
    culture?: string;
    country?: string;
    style?: string;
    description?: string;
    creditline?: string;
    rights_type?: string;
    image?: string;
    image_width?: number;
    image_height?: number;
    public_access?: number | string;
    Rights_Image_Display?: string;
  };
}

/** Mia's image server: 800 px and the full file. */
const miaImage = (id: string | number, size: '800' | 'full') => `https://1.api.artsmia.org/${size}/${id}.jpg`;

export function miaItems(hits: MiaHit[], query: string): WebImage[] {
  const items: WebImage[] = [];
  for (const h of hits) {
    const s = h._source;
    const id = s?.id ?? h._id;
    if (!s || id == null || s.image !== 'valid' || !Number(s.public_access)) continue;
    const pd = /public domain/i.test(s.rights_type ?? '');
    // works still in copyright are shown at a limited size only: leave those out
    if (!pd && s.Rights_Image_Display !== 'Full') continue;
    const title = stripHtml(s.title) || s.object_name || 'Untitled';
    items.push({
      id: `mia:${id}`,
      source: 'mia',
      sourceName: 'Mia',
      via: s.department || undefined,
      nativeId: String(id),
      title: truncate(title, 120),
      creator: truncate(stripHtml(s.artist ?? ''), 70) || undefined,
      date: s.dated || undefined,
      license: pd ? 'Public domain' : 'Mia — check rights',
      licenseUrl: pd ? 'https://creativecommons.org/publicdomain/mark/1.0/' : 'https://collections.artsmia.org/info/rights',
      pageUrl: `https://collections.artsmia.org/art/${id}`,
      thumbUrl: miaImage(id, '800'),
      fullUrl: miaImage(id, 'full'),
      originalUrl: miaImage(id, 'full'),
      width: num(s.image_width),
      height: num(s.image_height),
      description: truncate(stripHtml([s.description, s.medium, s.creditline].filter(Boolean).join(' · ')), 280) || undefined,
      tags: cleanTags([s.classification ?? '', s.culture ?? '', s.country ?? '', s.style ?? '', 'museum'], 8),
      sourceQuery: query,
    });
  }
  return items;
}

export const mia: Adapter = async (query, page, opts) => {
  const size = per(opts, 30, 100);
  const params = new URLSearchParams({ size: String(size), from: String((page - 1) * size) });
  const q = `${query.replace(/[/?#:]+/g, ' ').trim()} image:valid`;
  const data = await fetchJson<{ hits?: { total?: { value?: number } | number; hits?: MiaHit[] } }>(
    `https://search.artsmia.org/${encodeURIComponent(q)}?${params.toString()}`,
    { timeout: 7000 },
  );
  const total = data.hits?.total;
  return { items: miaItems(data.hits?.hits ?? [], query), total: typeof total === 'number' ? total : total?.value };
};

/* ------------------------------------------------------------------ */
/* DigitalNZ — New Zealand's libraries, museums and archives           */
/* ------------------------------------------------------------------ */

export interface DnzRecord {
  id: number;
  title?: string;
  description?: string | null;
  creator?: string[];
  display_date?: string | null;
  display_content_partner?: string;
  rights?: string | null;
  rights_url?: string[];
  landing_url?: string | null;
  object_url?: string | null;
  thumbnail_url?: string | null;
  large_thumbnail_url?: string | null;
  subject?: string[];
  category?: string[];
}

export function digitalnzItems(records: DnzRecord[], query: string): WebImage[] {
  const items: WebImage[] = [];
  for (const r of records) {
    const large = r.large_thumbnail_url || r.object_url || r.thumbnail_url;
    if (!r.id || !large || !/^https:/.test(large)) continue;
    const original = r.object_url && /^https:/.test(r.object_url) ? r.object_url : large;
    items.push({
      id: `digitalnz:${r.id}`,
      source: 'digitalnz',
      sourceName: 'DigitalNZ',
      via: r.display_content_partner || undefined,
      nativeId: String(r.id),
      title: truncate(stripHtml(r.title) || 'Untitled', 120),
      creator: truncate((r.creator ?? []).filter(Boolean).join(', '), 70) || undefined,
      date: r.display_date || undefined,
      license: r.rights || 'Check the holding institution',
      licenseUrl: r.rights_url?.find((u) => /^https?:/.test(u)),
      pageUrl: r.landing_url || `https://digitalnz.org/records/${r.id}`,
      thumbUrl: large,
      fullUrl: large,
      originalUrl: original,
      description: truncate(stripHtml(r.description ?? ''), 280) || undefined,
      tags: cleanTags([...(r.subject ?? []).slice(0, 6), 'heritage'], 8),
      sourceQuery: query,
    });
  }
  return items;
}

export const digitalnz: Adapter = async (query, page, opts) => {
  const params = new URLSearchParams({ text: query, page: String(page), per_page: String(per(opts, 30, 100)) });
  params.append('and[category][]', 'Images');
  // keyless works from most addresses, but CloudFront refuses keyless requests from ours (403):
  // a free key (digitalnz.org/developers) goes in a header
  const key = process.env.DIGITALNZ_API_KEY;
  const data = await fetchJson<{ search?: { result_count?: number; results?: DnzRecord[] } }>(
    `https://api.digitalnz.org/records.json?${params.toString()}`,
    { timeout: 8000, headers: key ? { 'Authentication-Token': key } : undefined },
  );
  return { items: digitalnzItems(data.search?.results ?? [], query), total: data.search?.result_count };
};

/* ------------------------------------------------------------------ */
/* WikiArt                                                              */
/* ------------------------------------------------------------------ */

export interface WikiArtPainting {
  id: string;
  title?: string;
  url?: string | null;
  artistUrl?: string;
  artistName?: string;
  completitionYear?: number | null;
  width?: number;
  height?: number;
  image?: string;
}

export function wikiartItems(list: WikiArtPainting[], query: string): WebImage[] {
  const items: WebImage[] = [];
  for (const p of list) {
    if (!p.id || !p.image || !/^https:/.test(p.image)) continue;
    // `…jpg!Large.jpg` is a 750 px copy; without the suffix, the file as uploaded
    const original = p.image.replace(/![A-Za-z0-9]+\.(jpe?g|png)$/i, '');
    const slug = /\/([^/]+?)\.(jpe?g|png|gif)(!|$)/i.exec(original)?.[1];
    const year = p.completitionYear || undefined;
    items.push({
      id: `wikiart:${p.id}`,
      source: 'wikiart',
      sourceName: 'WikiArt',
      nativeId: p.id,
      title: truncate(stripHtml(p.title) || 'Untitled', 120),
      creator: p.artistName || undefined,
      date: year ? String(year) : undefined,
      license: year && year < 1900 ? 'Public domain (artwork); check the photograph' : 'WikiArt — check the artist’s rights',
      pageUrl: p.url && /^https?:/.test(p.url) ? p.url : p.artistUrl && slug ? `https://www.wikiart.org/en/${p.artistUrl}/${slug}` : 'https://www.wikiart.org',
      thumbUrl: p.image,
      fullUrl: p.image,
      originalUrl: original,
      width: num(p.width),
      height: num(p.height),
      tags: cleanTags(['painting', 'art'], 4),
      sourceQuery: query,
    });
  }
  return items;
}

/** WikiArt pages by token: the token for page n is remembered from page n−1. */
const wikiartTokens = new Map<string, string>();
/** Out of its 400 requests an hour it answers 500 ("Free API limit exceeded"): it's left alone for a while. */
let wikiartRestUntil = 0;
export const wikiart: Adapter = async (query, page) => {
  const key = query.toLowerCase().trim();
  let token = '';
  if (page > 1) {
    token = wikiartTokens.get(`${key}|${page}`) ?? '';
    // never asked page n−1 (the crawl starts at 1): nothing to page from
    if (!token) return { items: [] };
  }
  if (Date.now() < wikiartRestUntil) throw new Error('rate limited');
  const params = new URLSearchParams({ term: query });
  if (token) params.set('paginationToken', token);
  const data = await fetchJson<{ data?: WikiArtPainting[]; paginationToken?: string; hasMore?: boolean }>(
    `https://www.wikiart.org/en/api/2/PaintingSearch?${params.toString()}`,
    { timeout: 9000 },
  ).catch((err: unknown) => {
    if (!/HTTP (429|500)/.test(String(err))) throw err;
    wikiartRestUntil = Date.now() + 10 * 60_000;
    throw new Error('rate limited');
  });
  // `hasMore` is always false; a full page (60) and a token mean there is a next one
  if (data.paginationToken && (data.data?.length ?? 0) >= 60) {
    wikiartTokens.set(`${key}|${page + 1}`, decodeURIComponent(data.paginationToken));
    while (wikiartTokens.size > 2000) wikiartTokens.delete(wikiartTokens.keys().next().value as string);
  }
  return { items: wikiartItems(data.data ?? [], query) };
};

/* ------------------------------------------------------------------ */
/* Sketchfab — 3D models (their rendered thumbnails)                    */
/* ------------------------------------------------------------------ */

export interface SketchfabModel {
  uid: string;
  name?: string;
  description?: string;
  viewerUrl?: string;
  publishedAt?: string;
  isAgeRestricted?: boolean;
  license?: { label?: string; url?: string; slug?: string } | null;
  tags?: { name?: string }[];
  categories?: { name?: string }[];
  user?: { username?: string; displayName?: string };
  thumbnails?: { images?: { url?: string; width?: number; height?: number }[] };
}

export function sketchfabItems(models: SketchfabModel[], query: string): WebImage[] {
  const items: WebImage[] = [];
  for (const m of models) {
    const imgs = (m.thumbnails?.images ?? []).filter((i) => i.url && i.width && i.height).sort((a, b) => (a.width ?? 0) - (b.width ?? 0));
    if (!m.uid || !imgs.length) continue;
    const big = [...imgs].reverse().find((i) => (i.width ?? 0) <= 1920) ?? imgs[imgs.length - 1];
    const grid = imgs.find((i) => (i.width ?? 0) >= 720) ?? big;
    items.push({
      id: `sketchfab:${m.uid}`,
      source: 'sketchfab',
      sourceName: 'Sketchfab',
      via: m.categories?.[0]?.name,
      nativeId: m.uid,
      title: truncate(stripHtml(m.name) || '3D model', 120),
      creator: m.user?.displayName || m.user?.username || undefined,
      date: m.publishedAt?.slice(0, 10),
      license: m.license?.label || 'Sketchfab — check the model’s licence',
      licenseUrl: m.license?.url,
      pageUrl: m.viewerUrl || `https://sketchfab.com/3d-models/${m.uid}`,
      thumbUrl: grid.url!,
      fullUrl: big.url!,
      originalUrl: big.url!,
      width: big.width,
      height: big.height,
      description: truncate(stripHtml(m.description ?? ''), 240) || undefined,
      tags: cleanTags([...(m.tags ?? []).map((t) => t.name ?? '').slice(0, 5), ...(m.categories ?? []).map((c) => c.name ?? ''), '3d model'], 8),
      mature: m.isAgeRestricted || undefined,
      sourceQuery: query,
    });
  }
  return items;
}

export const sketchfab: Adapter = async (query, page, opts) => {
  const count = per(opts, 24, 24);
  const params = new URLSearchParams({ type: 'models', q: query, count: String(count), cursor: String((page - 1) * count) });
  const data = await fetchJson<{ results?: SketchfabModel[] }>(`https://api.sketchfab.com/v3/search?${params.toString()}`, { timeout: 7000 });
  return { items: sketchfabItems(data.results ?? [], query) };
};

/* ------------------------------------------------------------------ */
/* ArtStation                                                           */
/* ------------------------------------------------------------------ */

export interface ArtStationProject {
  id: number;
  hash_id?: string;
  url?: string;
  title?: string;
  smaller_square_cover_url?: string;
  hide_as_adult?: boolean;
  is_adult_content?: boolean;
  icons?: { video?: boolean; image?: boolean; model3d?: boolean };
  user?: { username?: string; full_name?: string };
}

/**
 * The cover comes as a square crop; the same picture uncropped (about 1920 px) lives at
 * …/images/<a>/<b>/<c>/large/<file>, without the crop's timestamp folder.
 */
export function artstationLarge(cover: string): string | null {
  const m = /^(https:\/\/cdn[a-z]?\.artstation\.com\/p\/assets\/(?:images|covers)\/images\/\d{3}\/\d{3}\/\d{3}\/)(?:\d+\/)?smaller_square\/(.+)$/.exec(cover);
  return m ? `${m[1]}large/${m[2]}` : null;
}

export function artstationItems(projects: ArtStationProject[], query: string): WebImage[] {
  const items: WebImage[] = [];
  for (const p of projects) {
    const large = p.smaller_square_cover_url ? artstationLarge(p.smaller_square_cover_url) : null;
    if (!p.id || !large) continue;
    items.push({
      id: `artstation:${p.hash_id || p.id}`,
      source: 'artstation',
      sourceName: 'ArtStation',
      nativeId: p.hash_id || String(p.id),
      title: truncate(stripHtml(p.title) || 'Untitled', 120),
      creator: p.user?.full_name || p.user?.username || undefined,
      via: p.user?.username ? `@${p.user.username}` : undefined,
      license: 'ArtStation — all rights reserved by the artist',
      pageUrl: p.url || `https://www.artstation.com/artwork/${p.hash_id}`,
      thumbUrl: large,
      fullUrl: large,
      originalUrl: large,
      tags: cleanTags([p.icons?.model3d ? '3d' : '', 'digital art', 'illustration'], 4),
      mature: p.is_adult_content || p.hide_as_adult || undefined,
      sourceQuery: query,
    });
  }
  return items;
}

export const artstation: Adapter = async (query, page, opts) => {
  const params = new URLSearchParams({ query, page: String(page), per_page: String(per(opts, 30, 50)) });
  const data = await fetchJson<{ total_count?: number; data?: ArtStationProject[] }>(
    `https://www.artstation.com/api/v2/search/projects.json?${params.toString()}`,
    { timeout: 7000 },
  );
  // adult covers only with 18+ on (runSources drops them otherwise; don't spend the slot)
  const items = artstationItems(data.data ?? [], query).filter((i) => opts.mature || !i.mature);
  return { items, total: data.total_count };
};

/* ------------------------------------------------------------------ */
/* Philomena boorus: Derpibooru, Furbooru                               */
/* ------------------------------------------------------------------ */

export interface PhilomenaImage {
  id: number;
  tags?: string[];
  format?: string;
  animated?: boolean;
  width?: number;
  height?: number;
  created_at?: string;
  description?: string;
  source_url?: string | null;
  source_urls?: string[];
  uploader?: string | null;
  duplicate_of?: number | null;
  deletion_reason?: string | null;
  hidden_from_users?: boolean;
  representations?: { thumb?: string; medium?: string; large?: string; tall?: string; full?: string };
}

export interface PhilomenaSite {
  id: 'derpibooru' | 'furbooru';
  label: string;
  host: string;
  /** the site's "Everything" filter: our own query decides what's in */
  everything: number;
}

export const DERPI: PhilomenaSite = { id: 'derpibooru', label: 'Derpibooru', host: 'derpibooru.org', everything: 56027 };
export const FURBOORU: PhilomenaSite = { id: 'furbooru', label: 'Furbooru', host: 'furbooru.org', everything: 2 };

const PHILO_RATINGS = new Set(['safe', 'suggestive', 'questionable', 'explicit', 'semi-grimdark', 'grimdark', 'grotesque']);
const PHILO_ADULT = new Set(['suggestive', 'questionable', 'explicit']);
const PHILO_META = /^(artist|oc|editor|colorist|photographer|prompter|generator|commissioner|spoiler|fanfic|comic|series|species):|^(high res|absurd res|safe|edit|edited screencap|screencap|cropped|derpibooru exclusive|furbooru exclusive|alternate version|source needed|useless source url|commission|digital art|traditional art|oc only|oc)$/;

/** "red car" → tag "red car" or both tags "red" and "car" (Philomena searches tags) */
export function philomenaQuery(query: string, mature: boolean): string {
  const clean = query.toLowerCase().replace(/[(),"\\*!|&-]+/g, ' ').replace(/\s+/g, ' ').trim();
  const parts = clean.split(' ').filter(Boolean);
  const subject = parts.length > 1 ? `(${clean} || (${parts.join(', ')}))` : clean || '*';
  return mature ? `${subject}, (explicit || questionable || suggestive)` : `${subject}, safe`;
}

export function philomenaItems(site: PhilomenaSite, list: PhilomenaImage[], query: string): WebImage[] {
  const items: WebImage[] = [];
  for (const p of list) {
    const r = p.representations;
    if (!p.id || !r?.full || p.duplicate_of || p.deletion_reason || p.hidden_from_users) continue;
    const fmt = (p.format ?? '').toLowerCase();
    // clips and animations are left out: their "thumbnails" are clips too
    if (p.animated || !['jpg', 'jpeg', 'png', 'svg', 'webp'].includes(fmt)) continue;
    const tags = (p.tags ?? []).map((t) => t.replace(/[_-]+/g, ' ').trim());
    const adult = tags.some((t) => PHILO_ADULT.has(t));
    // nothing sexual near minors, ever (src/lib/minors.ts)
    if (adult && minorRisk(tags.join(' '))) continue;
    const graphic = tags.find((t) => t === 'grimdark' || t === 'grotesque');
    const artist = tags.find((t) => t.startsWith('artist:'))?.slice(7);
    const subject = tags.filter((t) => !PHILO_RATINGS.has(t) && !PHILO_META.test(t));
    const still = (u: string | undefined) => (u && /\.(jpe?g|png|webp)$/i.test(u) ? u : undefined);
    const large = still(r.large) ?? still(r.medium) ?? still(r.full);
    const grid = still(r.medium) ?? large;
    if (!large || !grid) continue;
    items.push({
      id: `${site.id}:${p.id}`,
      source: site.id,
      sourceName: site.label,
      nativeId: String(p.id),
      title: truncate(subject.slice(0, 4).join(', ') || `Image ${p.id}`, 120),
      creator: artist || undefined,
      date: p.created_at?.slice(0, 10),
      license: 'Artwork — check source and artist terms',
      licenseUrl: [p.source_url ?? '', ...(p.source_urls ?? [])].find((s) => /^https?:/.test(s)),
      pageUrl: `https://${site.host}/images/${p.id}`,
      thumbUrl: grid,
      fullUrl: large,
      originalUrl: still(r.full) ?? large,
      width: p.width,
      height: p.height,
      description: truncate(stripHtml(p.description ?? ''), 240) || undefined,
      tags: cleanTags([...subject.slice(0, 7), 'illustration'], 8),
      mature: adult || undefined,
      warning: graphic ? `Graphic: ${graphic}` : undefined,
      sourceQuery: query,
    });
  }
  return items;
}

const philomena =
  (site: PhilomenaSite): Adapter =>
  async (query, page, opts) => {
    const params = new URLSearchParams({
      q: philomenaQuery(query, opts.mature),
      per_page: String(per(opts, 30, 50)),
      page: String(page),
      filter_id: String(site.everything),
    });
    const data = await fetchJson<{ total?: number; images?: PhilomenaImage[] }>(`https://${site.host}/api/v1/json/search/images?${params.toString()}`, { timeout: 7000 });
    return { items: philomenaItems(site, data.images ?? [], query), total: data.total };
  };

export const derpibooru = philomena(DERPI);
export const furbooru = philomena(FURBOORU);

/* ------------------------------------------------------------------ */
/* Gelbooru-style boards (the 0.2 "dapi"): Xbooru, Gelbooru, Rule34     */
/* ------------------------------------------------------------------ */

export interface DapiPost {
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
  created_at?: string;
  change?: number;
}

export interface DapiBoard {
  id: 'xbooru' | 'gelbooru' | 'rule34';
  label: string;
  /** where the API answers */
  api: string;
  /** where a post's page is */
  site: string;
  /** env vars of the key pair, for boards that need one */
  keyEnv?: { key: string; user: string };
}

export const XBOORU: DapiBoard = { id: 'xbooru', label: 'Xbooru', api: 'https://xbooru.com', site: 'xbooru.com' };
export const GELBOORU: DapiBoard = { id: 'gelbooru', label: 'Gelbooru', api: 'https://gelbooru.com', site: 'gelbooru.com', keyEnv: { key: 'GELBOORU_API_KEY', user: 'GELBOORU_USER_ID' } };
export const RULE34: DapiBoard = { id: 'rule34', label: 'Rule34', api: 'https://api.rule34.xxx', site: 'rule34.xxx', keyEnv: { key: 'R34_API_KEY', user: 'R34_USER_ID' } };

const DAPI_SAFE = new Set(['s', 'safe', 'g', 'general']);
const DAPI_META = /^(\d+(girl|boy|other)s?|solo|absurdres|highres|lowres|tagme|.*_request|.*commentary.*|translat.*|animated|video|sound|webm|mp4|gif|3d|ai_generated|ai-generated)$/;

/** booru tags are underscore-joined: a gif "has sound" decides gif or clip */
const dapiMoving = (ext: string, tags: string[]): 'gif' | 'video' | undefined =>
  ext === 'gif' ? 'gif' : ext === 'mp4' || ext === 'webm' ? (tags.some((t) => t === 'sound' || t === 'has_audio' || t === 'audible_music') ? 'video' : 'gif') : undefined;

export function dapiItems(board: DapiBoard, posts: DapiPost[], query: string): WebImage[] {
  const items: WebImage[] = [];
  for (const p of posts) {
    if (!p.id || !p.file_url || !/^https?:/.test(p.file_url)) continue;
    const raw = (p.tags ?? '').trim().split(/\s+/).filter(Boolean);
    const text = raw.join(' ').replace(/_/g, ' ');
    const safe = DAPI_SAFE.has((p.rating ?? '').toLowerCase());
    // nothing sexual near minors, ever (src/lib/minors.ts)
    if (!safe && minorRisk(text)) continue;
    const ext = (/\.([a-z0-9]+)(\?|$)/i.exec(p.image || p.file_url)?.[1] ?? '').toLowerCase();
    const moving = dapiMoving(ext, raw);
    const sample = p.sample_url && Number(p.sample) !== 0 && /\.(jpe?g|png|webp)(\?|$)/i.test(p.sample_url) ? p.sample_url : undefined;
    const still = moving ? p.preview_url : sample ?? p.file_url;
    if (!still) continue;
    const kept = raw.filter((t) => !DAPI_META.test(t)).slice(0, 12).map((t) => t.replace(/_/g, ' '));
    items.push({
      id: `${board.id}:${p.id}`,
      source: board.id,
      sourceName: board.label,
      nativeId: String(p.id),
      title: kept.slice(0, 4).join(', ') || `Post ${p.id}`,
      creator: p.owner || undefined,
      date: p.change ? new Date(p.change * 1000).toISOString().slice(0, 10) : undefined,
      license: 'Artwork — check source and artist terms',
      licenseUrl: p.source && /^https?:/.test(p.source) ? p.source : undefined,
      pageUrl: `https://${board.site}/index.php?page=post&s=view&id=${p.id}`,
      thumbUrl: still,
      fullUrl: moving ? still : p.file_url,
      originalUrl: p.file_url,
      width: num(p.width),
      height: num(p.height),
      tags: cleanTags(kept.slice(0, 8), 8),
      mature: safe ? undefined : true,
      media: moving,
      streamUrl: moving ? p.file_url : undefined,
      streamType: moving ? mimeOf(p.file_url) : undefined,
      sourceQuery: query,
    });
  }
  return items;
}

export const dapiBoard =
  (board: DapiBoard): Adapter =>
  async (query, page, opts) => {
    // adult boards: asked only with 18+ on (their hosts are on the adult list anyway)
    if (!opts.mature) return { items: [] };
    const params = new URLSearchParams({
      page: 'dapi',
      s: 'post',
      q: 'index',
      json: '1',
      tags: query.trim().toLowerCase().replace(/\s+/g, '_'),
      limit: String(per(opts, 30, 100)),
      pid: String(page - 1),
    });
    if (board.keyEnv) {
      const key = process.env[board.keyEnv.key];
      const user = process.env[board.keyEnv.user];
      if (!key || !user) return { items: [] };
      params.set('api_key', key);
      params.set('user_id', user);
    }
    const data = await fetchJson<DapiPost[] | { post?: DapiPost[] } | ''>(`${board.api}/index.php?${params.toString()}`, { timeout: 7000 }).catch((e) => {
      // an empty result is an empty body, not JSON
      if (e instanceof SyntaxError) return [] as DapiPost[];
      throw e;
    });
    const posts = Array.isArray(data) ? data : data && typeof data === 'object' ? data.post ?? [] : [];
    return { items: dapiItems(board, posts, query) };
  };

export const xbooru = dapiBoard(XBOORU);
export const gelbooru = dapiBoard(GELBOORU);
export const rule34 = dapiBoard(RULE34);

/* ------------------------------------------------------------------ */
/* RedGifs (18+ clips and loops, streamed by the relay)                 */
/* ------------------------------------------------------------------ */

export interface RedGif {
  id: string;
  createDate?: number;
  description?: string | null;
  duration?: number;
  hasAudio?: boolean;
  width?: number;
  height?: number;
  tags?: string[];
  niches?: string[];
  userName?: string;
  published?: boolean;
  cta?: unknown;
  urls?: { hd?: string; sd?: string; poster?: string; thumbnail?: string };
}

export function redgifsItems(gifs: RedGif[], query: string): WebImage[] {
  const items: WebImage[] = [];
  for (const g of gifs) {
    const u = g.urls;
    const clip = u?.hd || u?.sd;
    const poster = u?.poster || u?.thumbnail;
    // promoted posts carry a call to action: an ad, not a result
    if (!g.id || !clip || !poster || g.cta || g.published === false) continue;
    const tags = (g.tags ?? []).filter(Boolean);
    const text = `${g.description ?? ''} ${tags.join(' ')} ${(g.niches ?? []).join(' ')}`.replace(/[-_]+/g, ' ');
    // nothing sexual near minors, ever (src/lib/minors.ts)
    if (minorRisk(text)) continue;
    const alts: StreamAlt[] = u?.hd && u?.sd && u.sd !== u.hd ? [{ url: u.sd, type: 'video/mp4' }] : [];
    const desc = truncate(stripHtml(g.description ?? ''), 240);
    items.push({
      id: `redgifs:${g.id}`,
      source: 'redgifs',
      sourceName: 'RedGifs',
      via: g.userName ? `@${g.userName}` : undefined,
      nativeId: g.id,
      title: truncate(desc || tags.slice(0, 4).join(', ') || 'Clip', 120),
      creator: g.userName || undefined,
      date: g.createDate ? new Date(g.createDate * 1000).toISOString().slice(0, 10) : undefined,
      license: 'RedGifs — check the creator’s terms',
      pageUrl: `https://www.redgifs.com/watch/${g.id}`,
      thumbUrl: u?.thumbnail || poster,
      fullUrl: poster,
      width: num(g.width),
      height: num(g.height),
      description: desc || undefined,
      tags: cleanTags(tags.slice(0, 7), 8),
      mature: true,
      ai: tags.some((t) => /^ai[ -]generated$/i.test(t)) ? 'ai' : undefined,
      media: g.hasAudio ? 'video' : 'gif',
      streamUrl: clip,
      streamType: 'video/mp4',
      streamHeight: num(Math.min(Number(g.width) || 0, Number(g.height) || 0)),
      streamAlts: alts.length ? alts : undefined,
      duration: num(g.duration),
      sourceQuery: query,
    });
  }
  return items;
}

/** The temporary token is tied to our address and user agent; it lasts about a day. */
let redgifsToken: { token: string; exp: number } | null = null;
export function tokenExpiry(token: string): number {
  try {
    const body = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')) as { exp?: number };
    return body.exp ? body.exp * 1000 : Date.now() + 3600_000;
  } catch {
    return Date.now() + 3600_000;
  }
}
async function redgifsAuth(fresh = false): Promise<string> {
  if (!fresh && redgifsToken && redgifsToken.exp - Date.now() > 5 * 60_000) return redgifsToken.token;
  const data = await fetchJson<{ token?: string }>('https://api.redgifs.com/v2/auth/temporary', { timeout: 6000 });
  if (!data.token) throw new Error('RedGifs: no token');
  redgifsToken = { token: data.token, exp: tokenExpiry(data.token) };
  return data.token;
}

export const redgifs: Adapter = async (query, page, opts) => {
  if (!opts.mature) return { items: [] };
  // `query` searches; `search_text` is accepted but ignored (every search got the same top list)
  const params = new URLSearchParams({ query, order: 'top', count: String(per(opts, 30, 80)), page: String(page) });
  const url = `https://api.redgifs.com/v2/gifs/search?${params.toString()}`;
  const ask = async (fresh: boolean) => fetchJson<{ total?: number; gifs?: RedGif[] }>(url, { timeout: 7000, headers: { Authorization: `Bearer ${await redgifsAuth(fresh)}` } });
  const data = await ask(false).catch((e) => {
    if (e instanceof Error && /HTTP 401/.test(e.message)) return ask(true);
    throw e;
  });
  return { items: redgifsItems(data.gifs ?? [], query), total: data.total };
};

/* ------------------------------------------------------------------ */
/* Desuarchive (a FoolFuuka archive of 4chan: the files stay)           */
/* ------------------------------------------------------------------ */

/** safe-for-work boards it archives (no /aco/, /d/, /trash/, /r9k/, /b/…) */
export const DESU_BOARDS = ['a', 'an', 'c', 'cgl', 'co', 'fit', 'g', 'his', 'k', 'm', 'mlp', 'mu', 'tg', 'vr', 'wsg'];

export interface FuukaPost {
  num?: string;
  thread_num?: string;
  timestamp?: number;
  title?: string | null;
  comment_sanitized?: string | null;
  board?: { shortname?: string; name?: string };
  media?: {
    media_link?: string | null;
    remote_media_link?: string | null;
    thumb_link?: string | null;
    media_w?: string | number;
    media_h?: string | number;
    media_filename?: string | null;
    banned?: string | number;
    spoiler?: string | number;
  } | null;
}

/** a post's own words: quote links, links and greentext arrows out */
export function fuukaText(comment: string | null | undefined): string {
  return (comment ?? '')
    .replace(/>>\d+/g, ' ')
    .replace(/>>>\/\w+\/\d*/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/^>+/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function desuItems(posts: FuukaPost[], query: string): WebImage[] {
  const items: WebImage[] = [];
  for (const p of posts) {
    const m = p.media;
    const board = p.board?.shortname;
    const file = m?.media_link || m?.remote_media_link;
    if (!p.num || !board || !DESU_BOARDS.includes(board) || !m || !file || Number(m.banned) === 1) continue;
    const ext = (/\.([a-z0-9]+)(\?|$)/i.exec(file)?.[1] ?? '').toLowerCase();
    const moving = ext === 'gif' ? 'gif' : ext === 'webm' || ext === 'mp4' ? 'video' : undefined;
    const still = moving ? m.thumb_link : file;
    if (!still || !/^https:/.test(still)) continue;
    const text = fuukaText(p.comment_sanitized);
    const name = (m.media_filename ?? '').replace(/\.[a-z0-9]+$/i, '');
    const title = stripHtml(p.title ?? '') || truncate(text.split(/(?<=[.!?])\s/)[0] ?? '', 100) || name || `/${board}/ post`;
    items.push({
      id: `desuarchive:${board}:${p.num}`,
      source: 'desuarchive',
      sourceName: 'Desuarchive',
      via: `/${board}/`,
      nativeId: `${board}:${p.num}`,
      title: truncate(title, 120),
      date: p.timestamp ? new Date(p.timestamp * 1000).toISOString().slice(0, 10) : undefined,
      license: 'Posted anonymously on 4chan — rights unknown',
      pageUrl: `https://desuarchive.org/${board}/thread/${p.thread_num || p.num}/#${p.num}`,
      thumbUrl: still,
      fullUrl: still,
      originalUrl: file,
      width: num(m.media_w),
      height: num(m.media_h),
      description: truncate(text, 240) || undefined,
      tags: cleanTags([p.board?.name ?? '', 'imageboard'], 4),
      warning: Number(m.spoiler) === 1 ? 'Spoiler' : undefined,
      media: moving,
      streamUrl: moving ? file : undefined,
      streamType: moving ? mimeOf(file) : undefined,
      sourceQuery: query,
    });
  }
  return items;
}

export const desuarchive: Adapter = async (query, page) => {
  // FoolFuuka stops at 5000 results (200 pages of 25)
  if (page > 200) return { items: [] };
  const params = new URLSearchParams({ text: query, boards: DESU_BOARDS.join('.'), page: String(page), filter: 'text' });
  const data = await fetchJson<{ '0'?: { posts?: FuukaPost[] }; meta?: { total_found?: number }; error?: string }>(
    `https://desuarchive.org/_/api/chan/search/?${params.toString()}`,
    { timeout: 9000 },
  );
  // "no results" comes back as an error message
  if (data.error) return { items: [] };
  return { items: desuItems(data['0']?.posts ?? [], query), total: data.meta?.total_found };
};

/* ------------------------------------------------------------------ */
/* Smithsonian Open Access (needs an api.data.gov key)                  */
/* ------------------------------------------------------------------ */

export interface SiRow {
  id?: string;
  title?: string;
  unitCode?: string;
  content?: {
    descriptiveNonRepeating?: {
      record_ID?: string;
      record_link?: string;
      data_source?: string;
      guid?: string;
      online_media?: {
        media?: {
          type?: string;
          content?: string;
          thumbnail?: string;
          idsId?: string;
          usage?: { access?: string };
          resources?: { label?: string; url?: string; width?: number; height?: number }[];
        }[];
      };
    };
    indexedStructured?: { date?: string[]; topic?: string[]; object_type?: string[]; name?: string[] | { content?: string }[] };
    freetext?: { name?: { content?: string }[]; date?: { content?: string }[]; notes?: { content?: string }[] };
  };
}

/** the delivery service resizes: `max` is the long edge */
const siSized = (url: string, max: number) => (/ids\.si\.edu\/ids\/deliveryService/.test(url) ? `${url.replace(/&max=\d+/, '')}&max=${max}` : url);

export function smithsonianItems(rows: SiRow[], query: string): WebImage[] {
  const items: WebImage[] = [];
  for (const r of rows) {
    const d = r.content?.descriptiveNonRepeating;
    const media = (d?.online_media?.media ?? []).find((m) => m.type === 'Images' && m.content && m.usage?.access === 'CC0');
    if (!r.id || !media?.content || !/^https:/.test(media.content)) continue;
    const hi = media.resources?.find((x) => /high-resolution jpeg/i.test(x.label ?? '') && x.url);
    const free = r.content?.freetext;
    const tags = [...(r.content?.indexedStructured?.topic ?? []), ...(r.content?.indexedStructured?.object_type ?? [])];
    items.push({
      id: `smithsonian:${r.id}`,
      source: 'smithsonian',
      sourceName: 'Smithsonian',
      via: d?.data_source || r.unitCode || undefined,
      nativeId: r.id,
      title: truncate(stripHtml(r.title) || 'Untitled', 120),
      creator: truncate(stripHtml(free?.name?.[0]?.content ?? ''), 70) || undefined,
      date: free?.date?.[0]?.content || r.content?.indexedStructured?.date?.[0] || undefined,
      license: 'Public domain (CC0)',
      licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
      pageUrl: d?.record_link || d?.guid || `https://collections.si.edu/search/detail/${d?.record_ID ?? r.id}`,
      thumbUrl: siSized(media.content, 800),
      fullUrl: siSized(media.content, 1600),
      originalUrl: hi?.url || media.content,
      width: num(hi?.width),
      height: num(hi?.height),
      description: truncate(stripHtml((free?.notes ?? []).map((n) => n.content).join(' ')), 280) || undefined,
      tags: cleanTags([...tags.slice(0, 6), 'museum'], 8),
      sourceQuery: query,
    });
  }
  return items;
}

export const smithsonian: Adapter = async (query, page, opts) => {
  const key = process.env.SMITHSONIAN_API_KEY;
  if (!key) return { items: [] };
  const rows = per(opts, 30, 100);
  const q = `${words(query).join(' ') || query} AND online_media_type:Images AND media_usage:CC0`;
  const params = new URLSearchParams({ q, rows: String(rows), start: String((page - 1) * rows), api_key: key });
  const data = await fetchJson<{ response?: { rows?: SiRow[]; rowCount?: number } }>(`https://api.si.edu/openaccess/api/v1.0/search?${params.toString()}`, { timeout: 9000 });
  return { items: smithsonianItems(data.response?.rows ?? [], query), total: data.response?.rowCount };
};
