import type { WebImage, IndexedImage } from '../src/types';
import { hasMediaIntent, isSpam, isTextScreenshot, MEDIA_SOURCES, topicScore, type Topic } from '../src/lib/categories';

/**
 * The bar every result must clear before it reaches a feed:
 *  - no spam, ads or screenshots of text posts
 *  - no images known to be small, and nothing the quality probe rated poor or blurry
 *  - for topic feeds, the text must say it's on topic (or it comes from a channel
 *    curated for the topic); for free text, at least one query word must appear
 *  - no source repeating the same caption more than twice (bot accounts)
 */

export type DropReason = 'spam' | 'text-shot' | 'small' | 'low-quality' | 'off-topic' | 'repeat';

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

export function gate(items: WebImage[], opts: { topic?: Topic; query: string }) {
  const dropped: Record<DropReason, number> = { spam: 0, 'text-shot': 0, small: 0, 'low-quality': 0, 'off-topic': 0, repeat: 0 };
  // content words only (decades/numbers alone don't make a match), plural-folded
  const stem = (w: string) => (w.length > 3 ? w.replace(/(es|s)$/, '') : w);
  const tokens = opts.query
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((t) => t.length > 1 && !STOP.has(t) && !/^\d+s?$/.test(t))
    .map(stem);
  const captions = new Map<string, number>();
  const kept: WebImage[] = [];
  for (const it of items) {
    const text = textOf(it);
    if (isSpam(text)) {
      dropped.spam++;
      continue;
    }
    if (isTextScreenshot(text)) {
      dropped['text-shot']++;
      continue;
    }
    const q = (it as IndexedImage).quality;
    if (q && (q.score < MIN_QUALITY || q.tags.includes('blurry'))) {
      dropped['low-quality']++;
      continue;
    }
    const edge = Math.max(Number(it.width) || 0, Number(it.height) || 0);
    if (edge > 0 && edge < MIN_LONG_EDGE && it.source !== 'openchan') {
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
        topicScore(t, text, hostOf(it)) >= 1 ||
        (it.source === 'arena' && !!t.arena?.some((ch) => it.via === `#${ch}`)) ||
        (!!t.visual && KEYWORD_SOURCES_TRUSTED_FOR_VISUAL.has(it.source)) ||
        it.source === 'polyhaven';
      if (!onTopic) {
        dropped['off-topic']++;
        continue;
      }
    } else if (tokens.length) {
      const low = text.toLowerCase();
      if (!tokens.some((tok) => low.includes(tok))) {
        dropped['off-topic']++;
        continue;
      }
    }
    const cap = `${it.source}|${(it.title || '').toLowerCase().replace(/\s+/g, ' ').slice(0, 60)}`;
    const n = (captions.get(cap) ?? 0) + 1;
    captions.set(cap, n);
    if (n > 2 && (it.title || '').length > 12) {
      dropped.repeat++;
      continue;
    }
    kept.push(it);
  }
  return { kept, dropped };
}
