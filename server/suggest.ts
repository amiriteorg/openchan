import { matureTextScore } from '../src/lib/webCrawl';
import type { WebImage } from '../src/types';
import { queryTerms, termIn, wordsOf } from './rerank';

/**
 * Words worth offering back to a person searching: search suggestions as they
 * type, and "related" refinements under a results page. Both come from tags,
 * which are noisy (licence marks, upload categories, glued hashtags), so only
 * short, readable tags pass.
 */

const NOISE = /^(pd|cc|uploads?|files?|licen[cs]e|category|categories|photos?|images?|media|flickr|wikimedia|commons|museum|archive|fediverse|forum|social|pics|general|wallpaper|design reference|metropolitan museum|europeana|openverse|bluesky|mastodon|pixelfed|lemmy|misskey|self-published|own work|unknown|untitled|public domain|no known|nara|loc|smithsonian|featured picture|quality image|gender unknown|(fe)?male subject|multiple subjects)\b/;
const DERIVED = new Set(['4k', '2k', 'full hd', 'hd', 'low-res', 'graphic', 'photo', 'blurry', 'sharp', 'panorama', 'landscape', 'tall', 'portrait', 'square', 'monochrome', 'vivid', 'dark', 'light', 'transparent', 'wide', 'high-res']);

const INSTITUTION = /\b(museum|museu|library|archives?|institute|centre|center|collection|aggregator|university|repository|foundation|heritage|national)\b/;

/** Upload categories sites file things under ("cars-vehicles"), not words anyone searches. */
const FILED_UNDER = new Set([
  'animals-pets', 'art-abstract', 'cars-vehicles', 'characters-creatures', 'cultural-heritage-history', 'electronics-gadgets', 'fashion-style',
  'food-drink', 'furniture-home', 'nature-plants', 'news-politics', 'places-travel', 'science-technology', 'sports-fitness', 'weapons-military',
]);
/** What our adapters put on everything from one source: it says where a picture is from, not what it shows. */
const STAMPS: Partial<Record<WebImage['source'], readonly string[]>> = {
  sketchfab: ['3d model'],
  artstation: ['digital art', 'illustration', '3d'],
  coub: ['loop'],
  scryfall: ['fantasy art', 'illustration', 'creature', 'instant', 'sorcery', 'enchantment', 'artifact', 'land'],
  rumsey: ['map'],
  fourchan: ['imageboard'],
  desuarchive: ['imageboard'],
  openchan: ['imageboard', 'openchan'],
};

export function readableTag(raw: string): string | null {
  const t = raw.toLowerCase().trim().replace(/\s+/g, ' ');
  if (t.length < 3 || t.length > 28) return null;
  if (/[:_/=|#@\\[\]{}()<>'"]/.test(t)) return null;
  if (NOISE.test(t) || DERIVED.has(t) || FILED_UNDER.has(t) || INSTITUTION.test(t)) return null;
  const words = t.split(' ');
  // ("oil paint paint": a museum's material list run together)
  if (words.length > 3 || new Set(words).size < words.length) return null;
  // glued hashtags ("architecturephotography") read badly
  if (words.length === 1 && t.length > 16) return null;
  // numbers only as decades or the usual design shorthands
  for (const w of words) if (/\d/.test(w) && !/^(1[5-9]|20)\d0s$|^(3d|2d|y2k|35mm|120mm)$/.test(w)) return null;
  if (!/\p{L}/u.test(t)) return null;
  return t;
}

/**
 * Tags that recur across a page of results and aren't the query itself:
 * "mid century chair" → eames, teak, danish modern, upholstery…
 */
/** Too broad to narrow anything, or the name of who holds the picture rather than what it shows. */
const BROAD = new Set([
  'art', 'design', 'photo', 'photography', 'image', 'picture', 'vintage', 'film', 'print', 'prints', 'textures', 'texture', 'nature',
  'architecture', 'illustration', 'graphic', 'graphics', 'color', 'colour', 'dark', 'space', 'posters', 'poster', 'interiors', 'fashion',
  'typography', 'branding', 'packaging', 'streetwear', 'ui', 'web design', '3d', 'beautiful', 'cool', 'new', 'old', 'love', 'instagood',
  'photooftheday', 'picoftheday', 'artwork', 'artist', 'drawing', 'painting', 'prints and drawing', 'prints and drawings', 'paper fiber product',
  'united states', 'great britain', 'england', 'europe', 'america', 'american', 'north and central america', 'object', 'objects', 'item',
  'male', 'female', 'inorganic material', 'organic material', 'european decorative arts', 'decorative arts', 'decorative', 'plant material', 'animal material',
]);
const WORDISH = new Set(['the', 'and', 'for', 'with', 'from', 'this', 'that', 'are', 'was', 'his', 'her', 'its', 'our', 'your', 'my', 'me', 'one', 'two', 'aug', 'jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'sep', 'oct', 'nov', 'dec', 'img', 'dsc', 'sony', 'canon', 'nikon', 'fuji', 'iphone']);
const COLOURS = new Set(['black', 'white', 'grey', 'gray', 'brown', 'red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'pink', 'blackandwhite', 'black and white', 'bw', 'monochrome']);

/** Some sources "tag" a post with the words of its caption: those tags say nothing new. */
function captionTags(it: WebImage): boolean {
  const tags = (it.tags ?? []).slice(0, 4).map((t) => t.toLowerCase());
  if (tags.length < 3) return false;
  const words = new Set(wordsOf(it.title || ''));
  return tags.every((t) => words.has(t));
}

export function relatedTerms(results: WebImage[], query: string, max = 10): { label: string; q: string }[] {
  const terms = queryTerms(query);
  const glued = terms.join('');
  const latin = !/[^\p{Script=Latin}\d\s'&.,-]/u.test(query);
  // a tag counts once per author: forty uploads from one account are one opinion
  const voices = new Map<string, Set<string>>();
  for (const it of results.slice(0, 160)) {
    if (captionTags(it)) continue;
    const who = `${it.source}|${(it.creator || it.via || it.id).toLowerCase()}`;
    for (const raw of it.tags ?? []) {
      const t = readableTag(raw);
      if (!t || STAMPS[it.source]?.includes(t) || BROAD.has(t) || COLOURS.has(t) || WORDISH.has(t) || INSTITUTION.test(t)) continue;
      if (latin && /[^\p{Script=Latin}\d\s'&.,-]/u.test(t)) continue;
      let set = voices.get(t);
      if (!set) voices.set(t, (set = new Set()));
      set.add(who);
    }
  }
  const counts = new Map([...voices.entries()].map(([t, v]) => [t, v.size]));
  const out: string[] = [];
  const taken = new Set<string>();
  for (const [t, n] of [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))) {
    if (n < 3) break;
    const words = wordsOf(t);
    // the query itself, or only its words
    if (words.every((w) => terms.some((q) => termIn(q, [w])))) continue;
    // or the query as a hashtag ("redbicycle")
    if (terms.length > 1 && termIn(glued, [words.join('')])) continue;
    // one spelling per word ("chair" / "chairs")
    const key = words.map((w) => w.replace(/(es|s)$/, '')).join(' ');
    if (taken.has(key)) continue;
    taken.add(key);
    out.push(t);
    if (out.length >= max) break;
  }
  return out.map((label) => ({ label, q: refine(query, label) }));
}

/** What a refinement chip searches for: the tag on its own if it already carries the query's words, else the query narrowed by it. */
export function refine(query: string, tag: string): string {
  const terms = queryTerms(query);
  const words = wordsOf(tag);
  if (terms.length && terms.some((q) => termIn(q, words))) return tag;
  return `${query.trim()} ${tag}`;
}

/**
 * With 18+ off, suggestions carry no adult word (hard or soft): they appear
 * unasked, as you type. With 18+ on, nothing is held back (the API skips this).
 */
const EXTRA_ADULT = /\b(nsfw|nude|nudes|nudity|nudis\w*|naked|porn\w*|hentai|xxx|sex\w*|erotic\w*|lewd|fetish\w*|onlyfans|boobs?|tits?|nipples?|genitals?|ecchi|r18|18\+)\b/i;
export function safeSuggestion(text: string): boolean {
  return !EXTRA_ADULT.test(text) && matureTextScore(text) === 0;
}

/** Too generic to steer a crawl: every source answers "people" or "metal" with anything at all. */
const VAGUE = new Set([
  'people', 'person', 'man', 'woman', 'men', 'women', 'metal', 'wood', 'paper', 'glass', 'stone', 'water', 'light', 'day', 'night',
  'view', 'views', 'background', 'detail', 'details', 'collection', 'museum', 'archive', 'archives', 'library', 'public', 'domain',
  'social', 'fediverse', 'forum', 'misc', 'other', 'general', 'various', 'untitled', 'unknown', 'images', 'photos', 'pictures',
  'free', 'stock', 'wallpaper', 'wallpapers', 'digital', 'original', 'small', 'large', 'big', 'little', 'top', 'side', 'front', 'back',
  'inspiration', 'aesthetic', 'mood', 'vibes', 'openup', 'travel', 'life', 'world', 'thing', 'things', 'stuff',
]);

/** A tag worth searching every source for: specific, readable, not a colour or a format word, safe for work. */
export function crawlableTag(raw: string): string | null {
  const t = readableTag(raw);
  if (!t || !safeSuggestion(t)) return null;
  const words = t.split(' ');
  if (words.some((w) => WORDISH.has(w))) return null;
  if (BROAD.has(t) || COLOURS.has(t) || VAGUE.has(t) || DERIVED.has(t)) return null;
  // one short word is rarely a subject ("art", "car" pass the other checks but say little);
  // three words or more is usually a provider's name or a cut-off label
  if ((words.length === 1 && t.length < 4) || words.length > 2 || t.length >= 26) return null;
  return t;
}
