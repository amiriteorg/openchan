import type { WebImage } from '../src/types';
import { TOPICS, isSpam } from '../src/lib/categories';
import { bulkVocabulary } from './bulkVocab';

/**
 * Are.na, API v3 (v2 was retired). Reading public channels needs no key; a
 * personal token (ARENA_TOKEN) lifts the limit to 120 reads a minute. Search
 * is a paid feature, so the bulk crawler walks the channel graph instead:
 * a channel's contents, the channels nested in it, and the channels it is
 * connected to, following only channels whose names sound like design work.
 */

export const ARENA_API = 'https://api.are.na/v3';

export function arenaHeaders(): Record<string, string> {
  // Are.na refuses browser-like agents on the API; a plain one is fine
  const h: Record<string, string> = { 'User-Agent': 'openchan-server', Accept: 'application/json' };
  if (process.env.ARENA_TOKEN) h.Authorization = `Bearer ${process.env.ARENA_TOKEN}`;
  return h;
}

interface V3Version {
  src?: string;
  src_2x?: string;
  width?: number | string | null;
  height?: number | string | null;
}

export interface V3Block {
  id: number;
  type: string;
  title?: string | null;
  slug?: string;
  description?: { markdown?: string } | string | null;
  created_at?: string;
  source?: { url?: string } | null;
  user?: { name?: string; slug?: string } | null;
  owner?: { name?: string; slug?: string } | null;
  visibility?: string;
  counts?: { blocks?: number; channels?: number; contents?: number };
  image?: {
    alt_text?: string | null;
    width?: number | null;
    height?: number | null;
    src?: string;
    content_type?: string;
    small?: V3Version;
    medium?: V3Version;
    large?: V3Version;
  } | null;
}

export interface V3Page {
  data?: V3Block[];
  meta?: { has_more_pages?: boolean; total_count?: number; next_page?: number | null };
}

const FILENAME = /^[\w\-. ]*\.(jpe?g|png|gif|webp|avif|heic)$|^(img|dsc|screenshot|screen shot|tumblr)[_\- ]?\w*/i;
const HASHY = /^[a-z0-9_\-]{16,}$/i;
const ADULT_TITLE = /\b(nsfw|nude|nudes|nudity|naked|porn|erotic|erotica|sexy|lewd|hentai|fetish|kink|lingerie|boudoir|18\+)\b/i;

/** Channel titles worth following: they name a craft, a subject or a style. */
let words: Set<string> | null = null;
const GENERIC = new Set([
  'the', 'and', 'for', 'with', 'from', 'your', 'this', 'that', 'into', 'over', 'stuff', 'things', 'thing', 'misc',
  'random', 'cool', 'nice', 'good', 'great', 'best', 'new', 'old', 'my', 'our', 'other', 'more', 'just', 'some',
  'images', 'image', 'pics', 'pictures', 'photos', 'saved', 'archive', 'collection', 'channel', 'blocks',
]);

function relevantWords(): Set<string> {
  if (words) return words;
  const w = new Set<string>();
  const add = (s: string) => {
    for (const t of s.toLowerCase().split(/[^a-z0-9]+/)) if (t.length >= 3 && !GENERIC.has(t)) w.add(t);
  };
  for (const q of bulkVocabulary()) add(q);
  for (const t of TOPICS) {
    add(t.id);
    for (const term of t.terms) add(term);
    for (const tag of t.tags) add(tag);
  }
  for (const extra of [
    'moodboard', 'reference', 'references', 'inspo', 'inspiration', 'aesthetic', 'aesthetics', 'visual', 'visuals',
    'graphic', 'graphics', 'layout', 'layouts', 'grid', 'grids', 'type', 'typo', 'typography', 'lettering', 'ui', 'ux',
    'web', 'website', 'websites', 'interface', 'interfaces', 'brand', 'branding', 'identity', 'logo', 'logos', 'poster',
    'posters', 'print', 'editorial', 'book', 'books', 'zine', 'zines', 'packaging', 'fashion', 'garment', 'textile',
    'textiles', 'pattern', 'patterns', 'architecture', 'architectural', 'interior', 'interiors', 'furniture', 'object',
    'objects', 'product', 'products', 'industrial', 'photography', 'photo', 'film', 'stills', 'colour', 'color',
    'palette', 'texture', 'textures', 'material', 'materials', 'sculpture', 'painting', 'drawing', 'drawings',
    'illustration', 'collage', 'art', 'design', 'designs', 'designer', 'craft', 'ceramics', 'exhibition', 'signage',
    'wayfinding', 'space', 'spaces', 'landscape', 'garden', 'gardens', 'motion', 'render', 'renders', '3d',
  ]) w.add(extra);
  words = w;
  return w;
}

export function channelRelevant(title: string): boolean {
  const t = title.toLowerCase();
  if (!t || ADULT_TITLE.test(t) || isSpam(t)) return false;
  const w = relevantWords();
  return t.split(/[^a-z0-9]+/).some((tok) => tok.length >= 2 && w.has(tok));
}

const num = (v: unknown) => (typeof v === 'number' ? v : typeof v === 'string' && v ? Number(v) : undefined);

function plain(s: string): string {
  return s
    .replace(/<[^>]+>/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[#*_`>]+/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function cut(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s;
}

/** Turn a v3 image block into an index item, labelled with the channel it came from. */
export function arenaImage(b: V3Block, channel: { slug: string; title: string }, query: string): WebImage | null {
  const img = b.image;
  if (b.type !== 'Image' || !img?.src) return null;
  const desc = typeof b.description === 'string' ? b.description : b.description?.markdown ?? '';
  let title = (b.title ?? '').trim();
  if (!title || FILENAME.test(title) || HASHY.test(title)) title = (img.alt_text ?? '').trim();
  const channelTitle = channel.title.trim();
  if (!title) title = channelTitle;
  const tags = [...new Set([channelTitle.toLowerCase(), 'design reference'].filter(Boolean))].slice(0, 6);
  const thumb = img.medium?.src || img.large?.src || img.small?.src || img.src;
  return {
    id: `arena:${b.id}`,
    source: 'arena',
    sourceName: 'Are.na',
    via: channelTitle,
    nativeId: String(b.id),
    title: cut(plain(title), 90) || 'Are.na block',
    creator: b.user?.name || undefined,
    date: b.created_at,
    license: 'Collected on Are.na — see original source',
    pageUrl: b.source?.url || `https://www.are.na/block/${b.id}`,
    thumbUrl: thumb,
    fullUrl: img.large?.src || img.src,
    originalUrl: img.src,
    width: num(img.width),
    height: num(img.height),
    description: cut(plain(desc), 240) || undefined,
    tags,
    sourceQuery: query,
  };
}

/** Channel references found in a page: nested channels in contents, or the channels a channel is connected to. */
export function channelsIn(page: V3Page): { slug: string; title: string; blocks: number }[] {
  const out: { slug: string; title: string; blocks: number }[] = [];
  for (const c of page.data ?? []) {
    if (c.type !== 'Channel' || !c.slug || c.visibility === 'private') continue;
    const blocks = c.counts?.blocks ?? 0;
    if (blocks < 12) continue;
    const title = (c.title ?? '').trim();
    if (!channelRelevant(title)) continue;
    out.push({ slug: c.slug, title, blocks });
  }
  return out;
}
