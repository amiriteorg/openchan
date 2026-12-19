import type { IndexedImage, WebImage } from '../src/types';
import { itemTopicScore, topicScore, type Topic } from '../src/lib/categories';
import { ruleOn } from './rules';

/**
 * One ordering for a results page, live and indexed alike.
 *
 * A result earns its place by (1) saying what was asked, as a phrase, in its
 * title, in its tags, or at least word by word; (2) being a good picture,
 * measured where we have a probe and guessed from its size where we don't;
 * (3) not being forum talk. Then the page is spread out so one source, one
 * account or one numbered series never fills a screen.
 */

const STOP = new Set(['the', 'and', 'for', 'with', 'of', 'in', 'on', 'a', 'an', 'to', 'by', 'from', 'at', 'or', 'as', 'is']);

export const COLOUR_WORDS = new Set(['black', 'white', 'grey', 'gray', 'brown', 'red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'pink']);

/** Content words of a query, lowercased (decades and numbers kept: "1960s poster"). */
export function queryTerms(q: string): string[] {
  return q
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((t) => t.length > 1 && !STOP.has(t))
    .slice(0, 8);
}

/** The spellings one query word stands for: plural and singular, "brutalist" ~ "brutalism". */
export function termForms(term: string): { exact: string[]; prefix?: string } {
  const exact = new Set([term]);
  if (/^\d/.test(term)) return { exact: [...exact] };
  exact.add(`${term}s`);
  exact.add(`${term}es`);
  if (term.length > 3 && term.endsWith('s')) exact.add(term.slice(0, -1));
  if (term.length > 4 && term.endsWith('es')) exact.add(term.slice(0, -2));
  if (term.length > 4 && term.endsWith('ies')) exact.add(`${term.slice(0, -3)}y`);
  if (term.length > 3 && term.endsWith('y')) exact.add(`${term.slice(0, -1)}ies`);
  return { exact: [...exact], prefix: term.length >= 7 ? term.slice(0, -2) : undefined };
}

export function wordsOf(text: string): string[] {
  return text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

export function termIn(term: string, words: Set<string> | string[]): boolean {
  const set = words instanceof Set ? words : new Set(words);
  const f = termForms(term);
  if (f.exact.some((w) => set.has(w))) return true;
  if (f.prefix) for (const w of set) if (w.startsWith(f.prefix)) return true;
  return false;
}

/** Social posts that are a question or a thread, not a picture. */
const CHATTER = /\?\s*$|^\s*(help|thoughts|anyone|any idea|what|why|how|does|do you|is there|is it|looking for|need|psa|question|discussion|request)\b/i;
const SOCIAL = new Set(['lemmy', 'mastodon', 'bluesky', 'misskey', 'pixelfed', 'reddit', 'tumblr']);

export interface RerankContext {
  query: string;
  topic?: Topic;
  /** host of a web result, for topic scoring */
  hostOf?: (it: WebImage) => string | undefined;
}

function longEdge(it: WebImage): number {
  const q = (it as IndexedImage).quality;
  return Math.max(q?.width || 0, q?.height || 0, Number(it.width) || 0, Number(it.height) || 0);
}

function fullText(it: WebImage): string {
  return [it.title, it.description, (it.tags ?? []).join(' '), it.via, it.creator].filter(Boolean).join(' ').toLowerCase();
}

/** How well one result answers the query (higher is better; roughly −5…12). */
export function scoreResult(it: WebImage, ctx: RerankContext, terms = queryTerms(ctx.query)): number {
  let s = 0;
  const title = (it.title || '').toLowerCase();
  const text = fullText(it);
  if (terms.length) {
    const textWords = new Set(wordsOf(text));
    const titleWords = new Set(wordsOf(title));
    const matched = terms.filter((t) => termIn(t, textWords)).length;
    s += (3 * matched) / terms.length;
    if (terms.length > 1) {
      if (matched === terms.length) s += 1;
      if (terms.every((t) => termIn(t, titleWords))) s += 1.5;
      const phrase = terms.join(' ');
      const flatTitle = wordsOf(title).join(' ');
      const flatText = wordsOf(text).join(' ');
      if (flatTitle.includes(phrase)) s += 2.5;
      else if (flatText.includes(phrase) || text.includes(terms.join(''))) s += 1.5;
    } else if (termIn(terms[0], titleWords)) s += 0.8;
    const tags = new Set((it.tags ?? []).map((t) => t.toLowerCase()));
    if (tags.has(terms.join(' ')) || tags.has(terms.join(''))) s += 1;
    // a colour query is about the picture's colour, not the word
    const colours = terms.filter((t) => COLOUR_WORDS.has(t));
    const q = (it as IndexedImage).quality;
    if (colours.length && q?.tags) {
      for (const c of colours) if (q.tags.includes(c === 'gray' ? 'grey' : c)) s += terms.length === 1 ? 3 : 1.5;
    }
  }
  // a design discipline: how clearly a picture is about it leads, how big or sharp it is follows
  // (otherwise a 6000 px museum scan of a glass flask outranks a real packaging design)
  const design = !!ctx.topic?.design && ruleOn('design-first');
  if (ctx.topic) {
    // index rows carry topic labels our own tagger added: they can't vouch for themselves
    const indexed = 'indexedAt' in it || !!(it as { indexed?: boolean }).indexed;
    const fit = itemTopicScore(ctx.topic, it, ctx.hostOf?.(it), indexed);
    s += design ? 1.6 * Math.min(4, fit) : Math.min(3, fit);
    if (it.source === 'arena' && ctx.topic.arena?.some((ch) => it.via === `#${ch}`)) s += 2;
  }

  // the picture itself
  const q = (it as IndexedImage).quality;
  const edge = longEdge(it);
  const pic = design ? 0.5 : 1;
  if (q) {
    s += (pic * (q.score - 60)) / 15;
    if (q.tier === 'excellent') s += 0.4 * pic;
    if (q.tags?.includes('low-res')) s -= 0.6;
  }
  if (edge >= 2400) s += 0.7 * pic;
  else if (edge >= 1600) s += 0.4 * pic;
  else if (edge >= 1000) s += 0.1 * pic;
  else if (edge === 0) s -= 0.4;
  else if (edge < 800) s -= 0.5;
  if (it.ai === 'likely') s -= 0.7;

  // talk, not pictures
  if (SOCIAL.has(it.source) && CHATTER.test(it.title || '')) s -= 3;
  if (it.source === 'lemmy') s -= 0.8;
  return s;
}

/** Items that read as one series: same source, same author, same opening words. */
export function seriesGroup(it: WebImage): string | null {
  const words = wordsOf((it.title || '').replace(/\d+/g, ' ')).filter((w) => !STOP.has(w));
  if (words.length < 3) return null;
  return `${it.source}|${(it.creator || it.via || '').toLowerCase()}|${words.slice(0, 3).join(' ')}`;
}

/**
 * Best first, then spread: each pick is the highest remaining score after a
 * penalty for its source showing up in the last few picks, and for repeating
 * a series or an author already on the page.
 */
export function rerank<T extends WebImage>(items: T[], ctx: RerankContext): T[] {
  const terms = queryTerms(ctx.query);
  const scored = items.map((it, i) => ({ it, s: scoreResult(it, ctx, terms), i }));
  scored.sort((a, b) => b.s - a.s || a.i - b.i);
  const out: T[] = [];
  const recent: string[] = [];
  const groups = new Map<string, number>();
  const authors = new Map<string, number>();
  const WINDOW = 24;
  const authorKey = (it: WebImage) => (it.creator || it.via ? `${it.source}|${(it.creator || it.via || '').toLowerCase()}` : null);
  while (scored.length) {
    let best = 0;
    let bestScore = -Infinity;
    for (let k = 0; k < Math.min(WINDOW, scored.length); k++) {
      const { it, s } = scored[k];
      let eff = s;
      eff -= 0.7 * recent.filter((r) => r === it.source).length;
      const g = seriesGroup(it);
      if (g) eff -= 2 * (groups.get(g) ?? 0);
      const a = authorKey(it);
      if (a) eff -= 0.5 * Math.max(0, (authors.get(a) ?? 0) - 1);
      if (eff > bestScore) {
        bestScore = eff;
        best = k;
      }
    }
    const [{ it }] = scored.splice(best, 1);
    out.push(it);
    recent.push(it.source);
    if (recent.length > 5) recent.shift();
    const g = seriesGroup(it);
    if (g) groups.set(g, (groups.get(g) ?? 0) + 1);
    const a = authorKey(it);
    if (a) authors.set(a, (authors.get(a) ?? 0) + 1);
  }
  return out;
}
