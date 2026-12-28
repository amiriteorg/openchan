import type { WebImage, IndexedImage } from '../src/types';
import { aiVerdict, type AiVerdict } from '../src/lib/ai';
import { keysOf } from '../src/lib/dedupe';
import { coverage, queryTerms, termIn, wordsOf } from './rerank';
import { hit, ruleNum, ruleOn, ruleWords } from './rules';
import { hasMediaIntent, isSpam, isTextScreenshot, itemTopicScore, MEDIA_SOURCES, topicScore, type Topic } from '../src/lib/categories';

/**
 * The bar every result must clear before it reaches a feed:
 *  - no spam, ads or screenshots of text posts
 *  - no images known to be small, and nothing the quality probe rated poor or blurry
 *  - for topic feeds, the text must say it's on topic (or it comes from a channel
 *    curated for the topic); for free text, at least one query word must appear
 *  - no source repeating the same caption more than twice (bot accounts)
 */

export type DropReason = 'spam' | 'text-shot' | 'small' | 'low-quality' | 'off-topic' | 'repeat' | 'ai' | 'cross-post' | 'same-post' | 'series' | 'excluded';

/** Sources where one post can carry several images: the feed shows one tile per post. */
const MULTI_IMAGE_POSTS = new Set(['mastodon', 'pixelfed', 'bluesky', 'misskey', 'lemmy', 'inaturalist']);

/** Everything that makes two results "the same": id, image keys, and the post they came from. */
/** Personal captions: a numbered series from one author shows once. Museums are excluded. */
const SERIES_SOURCES = new Set([...MULTI_IMAGE_POSTS, 'arena', 'flickr']);
export function seriesKey(it: WebImage): string | null {
  if (!SERIES_SOURCES.has(it.source)) return null;
  const norm = (it.title || '')
    .toLowerCase()
    .replace(/\.(jpe?g|png|gif|webp)$/, '')
    .replace(/\b(part|pt|no|nr|vol|volume|of|#)\b/g, ' ')
    .replace(/[\d#]+/g, ' ')
    .replace(/[^\p{L}]+/gu, ' ')
    .trim();
  if (norm.length < 8) return null;
  return `${it.source}|${it.via || it.creator || ''}|${norm.slice(0, 50)}`;
}

export function identityKeys(it: WebImage): string[] {
  const keys = [it.id, ...keysOf(it)];
  if (MULTI_IMAGE_POSTS.has(it.source) && it.pageUrl) keys.push(`post:${it.pageUrl}`);
  return keys;
}

const KEYWORD_SOURCES_TRUSTED_FOR_VISUAL = new Set(['met', 'cleveland', 'artic', 'vam', 'europeana', 'wellcome', 'nasa', 'flickr', 'wikimedia', 'archive', 'wallhaven', 'polyhaven', 'openverse']);
const STOP = new Set(['the', 'and', 'for', 'with', 'of', 'in', 'on', 'a', 'an', 'to', 'by', 'from', 'at']);
export const MIN_LONG_EDGE = 600;
export const MIN_QUALITY = 45;

export function textOf(it: WebImage): string {
  return [it.title, it.description, (it.tags ?? []).join(' '), it.via, it.creator].filter(Boolean).join(' ');
}

const hostOf = (it: WebImage) => (it.source === 'web' ? (it.sourceName || '').toLowerCase().replace(/^www\./, '') : undefined);

export function relevanceScore(it: WebImage, topic?: Topic): number {
  if (!topic) return 0;
  return topicScore(topic, textOf(it), hostOf(it));
}

/** File evidence (quality probe) + what the poster/source says + shape. */
/** Museums, archives, cameras and catalogues: there, 1024 × 1024 is only a size (Instagram's old square, a scan), not a hint. */
const SIZE_SAYS_NOTHING = new Set<string>([
  'polyhaven', 'openverse', 'flickr', 'nasa', 'inaturalist', 'wikimedia', 'met', 'cleveland', 'artic', 'vam', 'europeana', 'wellcome', 'mia', 'nga',
  'archive', 'wikiart', 'rumsey', 'scryfall', 'sketchfab', 'openi', 'coub', 'peertube',
]);
export function itemAi(it: WebImage): AiVerdict {
  const sized = !SIZE_SAYS_NOTHING.has(it.source);
  const q = (it as IndexedImage).quality;
  const fromFile = q?.ai;
  const v = aiVerdict({
    text: textOf(it),
    tags: it.tags,
    bytesSignals: fromFile?.verdict === 'ai' ? fromFile.signals : [],
    camera: fromFile?.verdict === 'camera',
    width: sized ? Number(it.width) || undefined : undefined,
    height: sized ? Number(it.height) || undefined : undefined,
  });
  return v.verdict;
}

/**
 * What the feed leaves out. This is about noise, never about viewpoint:
 * openchan does not hide political, violent, cruel or unpopular material
 * (see "What it shows" in the README). Sexual material is behind the 18+
 * switch and other warned material is shown blurred (src/lib/warnings.ts),
 * both decided at the source adapters, not dropped here.
 * Don't add filters by subject or opinion to this function.
 */
export function gate(
  items: WebImage[],
  opts: {
    topic?: Topic;
    query: string;
    hideAi?: boolean;
    keepOrder?: boolean;
    /** words the searcher ruled out ("kitchen -spider") */
    exclude?: string[];
    /** phrases the searcher put in quotes: said word for word */
    phrases?: string[];
  },
) {
  const dropped: Record<DropReason, number> = { spam: 0, 'text-shot': 0, small: 0, 'low-quality': 0, 'off-topic': 0, repeat: 0, ai: 0, 'cross-post': 0, 'same-post': 0, series: 0, excluded: 0 };
  const exclude = (opts.exclude ?? []).filter(Boolean);
  const phrases = (opts.phrases ?? []).filter(Boolean);
  const minCover = ruleNum('match-strength') / 100;
  const series = new Set<string>();
  const crossPosts = new Set<string>();
  const posts = new Set<string>();
  // content words only (decades/numbers alone don't make a match), plural-folded
  const tokens = queryTerms(opts.query).filter((t) => !STOP.has(t) && !/^\d+s?$/.test(t));
  const captions = new Map<string, number>();
  const kept: WebImage[] = [];
  for (const it of items) {
    const text = textOf(it);
    if (exclude.length || phrases.length) {
      const words = wordsOf(text);
      const set = new Set(words);
      const flat = words.join(' ');
      if (exclude.some((w) => termIn(w, set)) || phrases.some((p) => !flat.includes(p))) {
        dropped.excluded++;
        continue;
      }
    }
    if (ruleOn('spam') && (isSpam(text) || spamWords(text))) {
      dropped.spam++;
      hit('spam');
      continue;
    }
    if (ruleOn('text-shots') && isTextScreenshot(text)) {
      dropped['text-shot']++;
      hit('text-shots');
      continue;
    }
    const q = (it as IndexedImage).quality;
    if (q && (q.score < ruleNum('min-quality') || (ruleOn('drop-blurry') && q.tags.includes('blurry')))) {
      dropped['low-quality']++;
      hit(q.score < ruleNum('min-quality') ? 'min-quality' : 'drop-blurry');
      continue;
    }
    const edge = Math.max(Number(it.width) || 0, Number(it.height) || 0);
    // board posts, and medical figures (Open-i serves 512 px only), are judged by what they show
    if (edge > 0 && edge < ruleNum('min-size') && it.source !== 'openchan' && it.source !== 'openi') {
      hit('min-size');
      dropped.small++;
      continue;
    }
    // music / podcast / TV / book catalogues match titles, not pictures
    if (MEDIA_SOURCES.has(it.source) && (opts.topic ? !opts.topic.sources.includes(it.source) : !hasMediaIntent(opts.query))) {
      dropped['off-topic']++;
      continue;
    }
    if (opts.topic) {
      const t = opts.topic;
      const onTopic =
        // stored topic labels can't vouch for themselves (they may come from an older, looser tagger)
        // (a broad word alone, half weight, still gets in: it's ranked below the clear matches)
        itemTopicScore(t, it, hostOf(it), 'indexedAt' in it || !!(it as { indexed?: boolean }).indexed) >= 0.5 ||
        (it.source === 'arena' && !!t.arena?.some((ch) => it.via === `#${ch}`)) ||
        (!!t.visual && KEYWORD_SOURCES_TRUSTED_FOR_VISUAL.has(it.source)) ||
        it.source === 'polyhaven';
      if (!onTopic) {
        dropped['off-topic']++;
        continue;
      }
    } else if (tokens.length && ruleOn('match-words')) {
      // enough of the query, said where it counts: a word in the title or tags fully,
      // the description 70%, a place or account name a quarter (server/rerank.ts coverage)
      if (coverage(it, tokens).score < minCover) {
        dropped['off-topic']++;
        hit('match-words');
        continue;
      }
    }
    const cap = `${it.source}|${(it.title || '').toLowerCase().replace(/\s+/g, ' ').slice(0, 60)}`;
    const n = (captions.get(cap) ?? 0) + 1;
    captions.set(cap, n);
    // bot networks repeating one caption across accounts (social sources only;
    // museums legitimately reuse titles like "Fashion plate")
    if (ruleOn('bot-repeats') && n > 2 && (it.title || '').length > 12 && SERIES_SOURCES.has(it.source)) {
      dropped.repeat++;
      hit('bot-repeats');
      continue;
    }
    // one tile per post: a 4-image post is one entry, not four
    if (ruleOn('one-per-post') && MULTI_IMAGE_POSTS.has(it.source) && it.pageUrl) {
      if (posts.has(it.pageUrl)) {
        dropped['same-post']++;
        hit('one-per-post');
        continue;
      }
      posts.add(it.pageUrl);
    }
    // a numbered series ("Part 2 of 3", "lettering_07") shows its first image only
    const sk = seriesKey(it);
    if (sk && ruleOn('series-once')) {
      if (series.has(sk)) {
        dropped.series++;
        hit('series-once');
        continue;
      }
      series.add(sk);
    }
    // the same post shared to several platforms: same caption, same shape
    const caption = (it.title || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    const w = Number(it.width) || 0;
    const h = Number(it.height) || 0;
    if (caption.length >= 16 && w && h && ruleOn('cross-posts')) {
      const k = `${caption.slice(0, 60)}|${(w / h).toFixed(2)}`;
      if (crossPosts.has(k)) {
        dropped['cross-post']++;
        hit('cross-posts');
        continue;
      }
      crossPosts.add(k);
    }
    const ai = itemAi(it);
    if (opts.hideAi && ai === 'ai') {
      dropped.ai++;
      continue;
    }
    kept.push(ai === 'unknown' ? it : { ...it, ai });
  }
  return { kept: opts.keepOrder ? kept : rank(kept, opts.topic, tokens), dropped };
}

/**
 * Order by how strongly a result is on topic and how good it measurably is,
 * without losing the source variety of the interleave: results fall into
 * three tiers and keep their interleaved order inside each tier.
 */
export function rank(items: WebImage[], topic: Topic | undefined, tokens: string[]): WebImage[] {
  const tiers: WebImage[][] = [[], [], []];
  for (const it of items) {
    const text = textOf(it).toLowerCase();
    let s = topic
      ? Math.min(3, topicScore(topic, text, hostOf(it))) + (it.source === 'arena' && topic.arena?.some((ch) => it.via === `#${ch}`) ? 2 : 0)
      : tokens.length
        ? coverage(it, tokens).score * Math.min(tokens.length, 3) * 1.5
        : 0;
    const q = (it as IndexedImage).quality;
    if (q) s += (q.score - 60) / 20;
    const edge = Math.max(Number(it.width) || 0, Number(it.height) || 0);
    if (edge >= 1600) s += 0.5;
    if (it.ai === 'likely') s -= 0.5;
    tiers[s >= 3 ? 0 : s >= 1.5 ? 1 : 2].push(it);
  }
  return tiers.flat();
}

/** The admin's own spam phrases (Rules → More spam phrases). */
let spamCache: { key: string; re: RegExp | null } = { key: '', re: null };
function spamWords(text: string): boolean {
  const words = ruleWords('spam-words');
  const key = words.join('\u0000');
  if (key !== spamCache.key) {
    const esc = words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    spamCache = { key, re: esc.length ? new RegExp(`\\b(${esc.join('|')})\\b`, 'i') : null };
  }
  return !!spamCache.re?.test(text);
}
