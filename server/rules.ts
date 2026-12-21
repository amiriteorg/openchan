import { adminSettings, updateSettings } from './adminSettings';
import { setExtraMinorTerms } from '../src/lib/minors';
import { setAdultRules } from '../src/lib/webCrawl';
import { setGraphicRules } from '../src/lib/contentTags';

/*
 * Every rule openchan applies to what it shows, crawls or serves, in one
 * place: what it does in plain words, its setting, and how often it fired.
 * Admin → Rules edits them; the code reads them here. Each can be refined or
 * switched off, except the minors line, which can only be made stricter.
 */

export type RuleKind = 'toggle' | 'number' | 'words' | 'info';
export interface RuleDef {
  id: string;
  group: 'Feed filters' | 'Duplicates' | 'Adult and safety' | 'Ranking' | 'Crawling' | 'Limits';
  label: string;
  /** what happens, plainly */
  what: string;
  kind: RuleKind;
  default?: boolean | number | string[];
  min?: number;
  max?: number;
  unit?: string;
  /** can't be switched off (only made stricter) */
  locked?: boolean;
  /** records how often it fired */
  counts?: boolean;
}

export const RULES: RuleDef[] = [
  // feed filters (server/relevance.ts gate)
  { id: 'spam', group: 'Feed filters', label: 'Spam and ads', what: 'Hides posts that sell something: SEO, “link in bio”, discount codes, crypto drops, agencies offering websites or logos.', kind: 'toggle', default: true, counts: true },
  { id: 'spam-words', group: 'Feed filters', label: 'More spam phrases', what: 'Extra phrases that mark a post as spam, on top of the built-in ones.', kind: 'words', default: [] },
  { id: 'text-shots', group: 'Feed filters', label: 'Screenshots of text', what: 'Hides screenshots of tweets, posts and chats: words, not pictures.', kind: 'toggle', default: true, counts: true },
  { id: 'min-size', group: 'Feed filters', label: 'Smallest picture', what: 'Hides pictures whose long edge is smaller than this (board posts and medical figures excepted).', kind: 'number', default: 600, min: 0, max: 3000, unit: 'px', counts: true },
  { id: 'min-quality', group: 'Feed filters', label: 'Lowest quality score', what: 'Hides checked pictures that score below this (sharpness, resolution, compression; 0 to 100).', kind: 'number', default: 45, min: 0, max: 90, counts: true },
  { id: 'drop-blurry', group: 'Feed filters', label: 'Blurry pictures', what: 'Hides pictures the quality check found blurry.', kind: 'toggle', default: true, counts: true },
  { id: 'match-words', group: 'Feed filters', label: 'Results match the search', what: 'A search only shows pictures whose own words say enough of it (categories use their own word lists). Where a word is found matters: in the title or tags it counts fully, in the description 70%, in the place it was taken or the account that posted it a quarter. For nature records (iNaturalist) the observer’s notes and the place only count a quarter, since the picture shows the species. Searches can rule words out with a minus (kitchen -spider) and ask for a phrase in quotes ("art deco").', kind: 'toggle', default: true, counts: true },
  { id: 'match-strength', group: 'Feed filters', label: 'How much of the search must match', what: 'The share of a search a picture must say, weighted as above. 50%: one word of two in the title or tags, or one word in the description; a place or account name alone never counts. Lower shows more loosely related pictures, higher only close matches.', kind: 'number', default: 50, min: 10, max: 100, unit: '%' },
  // duplicates
  { id: 'bot-repeats', group: 'Duplicates', label: 'Repeated captions', what: 'Hides the third and later posts with the same caption from one social source (bot networks).', kind: 'toggle', default: true, counts: true },
  { id: 'one-per-post', group: 'Duplicates', label: 'One tile per post', what: 'A post with four pictures shows as one tile, not four.', kind: 'toggle', default: true, counts: true },
  { id: 'series-once', group: 'Duplicates', label: 'Numbered series', what: 'Shows only the first of a numbered series (“part 2 of 3”, “lettering_07”).', kind: 'toggle', default: true, counts: true },
  { id: 'cross-posts', group: 'Duplicates', label: 'Cross-posts', what: 'The same post shared to several platforms shows once.', kind: 'toggle', default: true, counts: true },
  // adult and safety
  { id: 'minors', group: 'Adult and safety', label: 'Nothing sexual near minors', what: 'Drops any adult item whose title, tags or text mention minors (loli, shota, child, teen, schoolgirl…), everywhere: live results and both indexes. Always on; you can only add words.', kind: 'toggle', default: true, locked: true, counts: true },
  { id: 'minor-words', group: 'Adult and safety', label: 'More minor-related words', what: 'Extra words that make an adult item forbidden, on top of the built-in list.', kind: 'words', default: [] },
  { id: 'adult-titles', group: 'Adult and safety', label: 'Adult words in titles (18+ off)', what: 'With 18+ off, hides results whose title or tags read as sexual, even when the source didn’t mark them.', kind: 'toggle', default: true, counts: true },
  { id: 'adult-magazines', group: 'Adult and safety', label: 'Adult magazine scans', what: 'Treats scans of men’s magazines (Playboy, Penthouse, Gallery…) as 18+.', kind: 'toggle', default: true },
  { id: 'adult-words', group: 'Adult and safety', label: 'More adult words', what: 'Extra words that mark an item as 18+, on top of the built-in classifier.', kind: 'words', default: [] },
  { id: 'graphic-words', group: 'Adult and safety', label: 'Graphic pictures from their words', what: 'Blurs pictures whose own title, description or tags describe death, injury, violence, surgery and disease, self-harm or animal death, for everyone, under a label (“Graphic: death”, “Medical”). Phrases weigh more than single words (“dead soldiers”, “open wound”), so a “hanging scroll”, “blood pressure” or “Al Gore” never count; paintings, prints and diagrams need twice the evidence.', kind: 'toggle', default: true, counts: true },
  { id: 'graphic-extra', group: 'Adult and safety', label: 'More graphic words', what: 'Extra words or phrases that blur a picture on their own, on top of the built-in ones.', kind: 'words', default: [] },
  { id: 'blur-warned', group: 'Adult and safety', label: 'Warned posts shown blurred', what: 'Posts with a non-sexual content warning (violence, death, politics) show to everyone, blurred with the warning. Off: they go behind 18+ instead.', kind: 'toggle', default: true },
  { id: 'content-sweep', group: 'Adult and safety', label: 'Stored pictures are re-checked', what: 'When these rules change, every picture in both indexes is judged again in the background: adult items near minors are deleted, newly recognised 18+ and graphic pictures are marked, and museum or archive pictures lose an 18+ mark that only our words gave them once the words no longer read as sexual. Sources’ own ratings are never undone.', kind: 'info' },
  { id: 'safe-suggestions', group: 'Adult and safety', label: 'Clean search suggestions', what: 'With 18+ off, search suggestions never offer adult words.', kind: 'toggle', default: true },
  // ranking
  { id: 'design-first', group: 'Ranking', label: 'Design categories: topic first', what: 'In Web design, UI, Typography and the other design categories, how clearly a picture is on topic outweighs its size and sharpness.', kind: 'toggle', default: true },
  // crawling
  { id: 'grow-vocabulary', group: 'Crawling', label: 'Grow the crawl vocabulary', what: 'When crawlers run out of terms, the index’s most common unsearched subject tags become new terms.', kind: 'toggle', default: true },
  // limits
  { id: 'fetch-budget', group: 'Limits', label: 'New pictures per network', what: 'How many pictures the server will fetch fresh from outside per minute for one network (cached pictures are unlimited).', kind: 'number', default: 600, min: 30, max: 10_000, unit: '/min', counts: true },
  { id: 'known-images-only', group: 'Limits', label: 'Only pictures openchan found', what: 'The image proxy fetches outside pictures only if they are in the index or a recent search, so it can’t be used to fetch any address.', kind: 'toggle', default: true, counts: true },
  { id: 'index-cap', group: 'Limits', label: 'Most pictures in the index', what: 'The most pictures the main index keeps (about 3.8 KB each on disk: 15 million is about 57 GB). Past it, the oldest go first, a few hundred at a time; a crawl goal can’t go higher.', kind: 'number', default: 15_000_000, min: 100_000, max: 40_000_000, unit: 'pictures', counts: true },
  { id: 'adult-cap', group: 'Limits', label: 'Most pictures in the 18+ index', what: 'The most pictures the separate 18+ index keeps (about 3 KB each: 5 million is about 15 GB). Past it, the oldest go first; the 18+ crawl goal can’t go higher.', kind: 'number', default: 5_000_000, min: 10_000, max: 20_000_000, unit: 'pictures', counts: true },
  { id: 'image-cache', group: 'Limits', label: 'Image cache size', what: 'Resized pictures kept on disk so feeds open instantly. Past it, the least recently shown go first.', kind: 'number', default: 6, min: 1, max: 200, unit: 'GB' },
  { id: 'disk-reserve', group: 'Limits', label: 'Keep free on disk', what: 'Crawls pause by themselves when free disk space drops below this, so the boards and database never run out of room.', kind: 'number', default: 2, min: 0.5, max: 100, unit: 'GB', counts: true },
  { id: 'video-streams', group: 'Limits', label: 'Videos playing at once', what: 'Videos and GIFs stream from their source through openchan, never stored on the server or the edge. The most that can play at once across everyone (16 per network).', kind: 'number', default: 80, min: 0, max: 2000, unit: 'streams', counts: true },
  { id: 'video-convert', group: 'Limits', label: 'Videos converted at once', what: 'Formats browsers can’t play (MKV, AVI, FLV, WMV…) are converted on the fly while they stream, which costs about one core each. 0 turns it off.', kind: 'number', default: 2, min: 0, max: 8, unit: 'videos', counts: true },
  { id: 'report-limit', group: 'Limits', label: 'Reports per network', what: '6 reports an hour and 30 a day per network (set in the gate).', kind: 'info' },
  { id: 'upload-scan', group: 'Limits', label: 'Upload scanning', what: 'Every board upload is checked against the hash blocklist and refused over 50 megapixels (set in the gate).', kind: 'info' },
];

const BY_ID = new Map(RULES.map((r) => [r.id, r]));

function value(id: string): unknown {
  const r = BY_ID.get(id);
  const v = adminSettings().rules?.[id];
  if (r?.locked && r.kind === 'toggle') return true;
  return v === undefined ? r?.default : v;
}
export const ruleOn = (id: string): boolean => value(id) !== false;
export const ruleNum = (id: string): number => {
  const r = BY_ID.get(id);
  const v = Number(value(id));
  return Number.isFinite(v) ? Math.min(Math.max(v, r?.min ?? -Infinity), r?.max ?? Infinity) : Number(r?.default ?? 0);
};
export const ruleWords = (id: string): string[] => {
  const v = value(id);
  return Array.isArray(v) ? v.map(String) : [];
};

/** Change a rule (or reset it with value undefined). Locked toggles stay on. */
export function setRule(id: string, v: unknown): void {
  const r = BY_ID.get(id);
  if (!r || r.kind === 'info') throw new Error('no such rule');
  updateSettings((x) => {
    x.rules ??= {};
    if (v === undefined) delete x.rules[id];
    else if (r.kind === 'toggle') x.rules[id] = r.locked ? true : !!v;
    else if (r.kind === 'number') x.rules[id] = Math.min(Math.max(Number(v), r.min ?? -Infinity), r.max ?? Infinity);
    else x.rules[id] = (Array.isArray(v) ? v : String(v).split(/[\n,]+/)).map((w) => String(w).trim().toLowerCase()).filter((w) => w.length > 1).slice(0, 500);
  });
  pushRules();
  for (const fn of listeners) fn(id);
}

/* ---------- how often each rule fired: 24 hourly buckets, in memory ---------- */

const HOUR = 3_600_000;
const hits = new Map<string, number[]>();
let hitHour = Math.floor(Date.now() / HOUR);
function rotate() {
  const h = Math.floor(Date.now() / HOUR);
  if (h === hitHour) return;
  const steps = Math.min(24, h - hitHour);
  for (const b of hits.values()) for (let i = 0; i < steps; i++) (b.pop(), b.unshift(0));
  hitHour = h;
}
export function hit(id: string, n = 1) {
  if (!n) return;
  rotate();
  let b = hits.get(id);
  if (!b) hits.set(id, (b = new Array(24).fill(0)));
  b[0] += n;
}
const last24h = (id: string) => {
  rotate();
  return (hits.get(id) ?? []).reduce((a, x) => a + x, 0);
};

/** For the admin panel: every rule, its value, default and hits. */
export function rulesReport() {
  return RULES.map((r) => ({ ...r, value: r.kind === 'info' ? null : value(r.id), customised: adminSettings().rules?.[r.id] !== undefined, hits24h: last24h(r.id) }));
}

/* ---------- rules that live in shared code get their settings pushed in ---------- */

/** After settings were read again from disk (the index writer thread). */
export const refreshRules = () => pushRules();

/** Everything counted so far, and start again (the writer thread hands its counts to the API process). */
export function drainHits(): [string, number][] {
  const out: [string, number][] = [];
  for (const [id, b] of hits) {
    const n = b.reduce((a, x) => a + x, 0);
    if (n) out.push([id, n]);
  }
  hits.clear();
  return out;
}

function pushRules() {
  setExtraMinorTerms(ruleWords('minor-words'));
  setAdultRules({ magazines: ruleOn('adult-magazines'), extraWords: ruleWords('adult-words') });
  setGraphicRules({ on: ruleOn('graphic-words'), extraWords: ruleWords('graphic-extra') });
}
pushRules();

/** Rules whose change means stored pictures should be judged again. */
export const CONTENT_RULES = new Set(['minor-words', 'adult-magazines', 'adult-words', 'graphic-words', 'graphic-extra']);
const listeners: ((id: string) => void)[] = [];
/** Called after a rule changes (the API re-checks stored pictures for content rules). */
export function onRuleChange(fn: (id: string) => void) {
  listeners.push(fn);
}
