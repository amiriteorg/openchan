import type { IndexedImage, WebImage } from '../src/types';
import { DERIVED_TAGS, SIMILAR_SKIP_TAGS, SIMILAR_STOP, type SearchParams } from './indexStore';

/*
 * "More like this", for as long as someone keeps scrolling.
 *
 * Finding: the picture's main words are searched together, two at a time ("brutalist
 * building"), beside the looser any-of-its-words search. Ranking: every picture found is
 * compared with the first one, by how much of its subject they share, and a little by
 * colour and by being a photo or a drawing. Going on: when a search runs dry, the best
 * matches so far are searched from in turn, still ranked against the first picture too,
 * so the page drifts outwards slowly instead of ending.
 */

export const LIKE_PAGE = 48;

/** "vases" and "vase" are one word */
const stem = (w: string) => (w.length > 4 && w.endsWith('s') && !/(ss|us|is)$/.test(w) ? w.slice(0, -1) : w);
/** caption furniture that isn't a subject: dates, credits, booru bookkeeping */
const FILLER = new Set('amp quot nbsp https http www com all day days old name artist artists dec jan feb mar apr jun jul aug sep oct nov december january february march april june july august september october november monday tuesday wednesday thursday friday saturday sunday today year years made making work works great good best nice love little big first last another lucky enough one two three four five many much life collection model set size sizes sources social film copy original use used using page number series simple background commentary request highres absurdres'.split(' '));
const split = (text: string) => text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2 && !SIMILAR_STOP.has(w) && !FILLER.has(w) && !/\d/.test(w));
const subjectTags = (it: WebImage) => (it.tags ?? []).map((t) => t.toLowerCase()).filter((t) => !DERIVED_TAGS.has(t) && !SIMILAR_SKIP_TAGS.has(t) && !/[:_/=]|^pd\b|^cc\b/.test(t));

export interface Word {
  /** as written, for searching */
  raw: string;
  weight: number;
}
/** What a picture is about: stem → how telling the word is. */
export type Subject = Map<string, Word>;

export function wordsToWeigh(it: WebImage): string[] {
  const out = new Set([...split(it.title || '').slice(0, 24), ...subjectTags(it).slice(0, 20).flatMap(split)]);
  if (out.size < 3) for (const w of split((it.description || '').slice(0, 300))) out.add(w);
  return [...out].slice(0, 60);
}

/**
 * The title says what it is; tags add where, who with and which camera. A word both of
 * them say counts most, a word a handful of pictures use (a street, a handle) hardly at all.
 * `known`: words people browse by (the topics' own).
 */
export function subjectOf(it: WebImage, freq: Map<string, number>, total: number, known: (w: string) => boolean = () => false): Subject {
  const title = split(it.title || '').slice(0, 24);
  const tags = new Set(subjectTags(it).slice(0, 20).flatMap(split).map(stem));
  const inTitle = new Set(title.map(stem));
  const long = title.length > 8;
  const out: Subject = new Map();
  const put = (raw: string, place: number) => {
    const k = stem(raw);
    const df = freq.get(raw) ?? 0;
    const rare = Math.min(7, Math.log((total + 1) / (df + 1)));
    const weight = Math.max(0, rare) * place * (df < 12 ? 0.2 : df < 200 ? 0.4 : df < 1000 ? 0.7 : 1) * (known(k) || known(raw) ? 1.35 : 1);
    if (weight > (out.get(k)?.weight ?? 0)) out.set(k, { raw, weight });
  };
  title.forEach((w, i) => put(w, (tags.has(stem(w)) ? 1.6 : long ? 0.75 : 1.2) * Math.max(0.7, 1 - i * 0.04)));
  for (const t of subjectTags(it).slice(0, 20)) for (const w of split(t)) if (!inTitle.has(stem(w))) put(w, 0.5);
  if (out.size < 3) for (const w of split((it.description || '').slice(0, 300))) put(w, 0.5);
  return new Map([...out].sort((a, b) => b[1].weight - a[1].weight).slice(0, 14));
}

/** The searches worth making: the main words, two by two. */
export function pairsOf(s: Subject): string[] {
  const top = [...s.values()].slice(0, 4).map((w) => w.raw);
  return [[0, 1], [0, 2], [1, 2], [0, 3]].filter(([a, b]) => top[a] && top[b]).map(([a, b]) => `${top[a]} ${top[b]}`);
}

const rgb = (hex?: string) => {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex ?? '');
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [n >> 16, (n >> 8) & 255, n & 255];
};

/** 0–1 and a little: how much of `subject` this picture shares, and whether it looks the part. */
export function likeness(subject: Subject, seed: WebImage, it: WebImage): number {
  const words = [...split(it.title || ''), ...(it.tags ?? []).slice(0, 40).flatMap((t) => split(t.toLowerCase()))].map(stem);
  const has = new Set(words);
  let got = 0;
  let all = 0;
  let hits = 0;
  let i = 0;
  for (const [k, w] of subject) {
    // the long tail of its words can only add, not count against a match on the main ones
    if (i < 5) all += w.weight;
    if (has.has(k)) {
      got += i < 5 ? w.weight : w.weight * 0.35;
      hits++;
    }
    i++;
  }
  if (!hits || !all) return 0;
  let s = Math.min(1, got / all);
  // one shared word is a coincidence as often as not, a little less so when it's the main one
  if (hits === 1 && subject.size > 2) s *= has.has(subject.keys().next().value as string) ? 0.75 : 0.55;
  // a wall of hashtags matches everything a bit
  if (has.size > 45) s *= 0.8;
  const a = (seed as IndexedImage).quality;
  const b = (it as IndexedImage).quality;
  if (a && b) {
    s += a.graphic === b.graphic ? 0.05 : -0.07;
    const x = rgb(a.dominant);
    const y = rgb(b.dominant);
    if (x && y) s += 0.08 * Math.max(0, 1 - Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]) / 160);
    s *= 0.85 + (0.15 * b.score) / 100;
  } else s *= 0.92;
  return Math.max(0, s);
}

/** What the session needs from the index (tests bring their own). */
export interface LikeIndex {
  total: () => number;
  freq: (words: string[]) => Promise<Map<string, number>>;
  search: (p: SearchParams) => Promise<{ items: WebImage[] }>;
  /** the looser search: any of the picture's distinctive words */
  loose: (id: string, offset: number) => Promise<{ items: WebImage[] }>;
  known?: (w: string) => boolean;
  /** pictures already in memory that may be like it, at once */
  atHand?: (it: WebImage) => WebImage[];
  /** two entries for one picture? (crops, copies, other sizes) */
  keys: (it: WebImage) => string[];
}

const FLOOR = 0.16;
/** sure enough to go out before every search has answered */
const SURE = 0.5;
type Found = { it: WebImage; s: number };

/** One picture's "more like this", growing as it's read. */
export class LikeSession {
  private sent: WebImage[] = [];
  private pool = new Map<string, Found>();
  private seen = new Set<string>();
  private subject: Subject | null = null;
  private expanded = new Set<string>();
  /** how often a title was used: forty stills of one series aren't forty finds */
  private titles = new Map<string, number>();
  private sources = new Map<string, number>();
  private step = 0;
  /** found so far (the pool shrinks as pages go out, so its size says nothing about that) */
  private found = 0;
  /** searches not answered yet, those of rounds that stopped waiting included */
  private pending = 0;
  private dryRuns = 0;
  private gathering: Promise<void> | null = null;
  readonly at = Date.now();
  /** longest a round waits for its slowest search (ms) */
  patience = 3000;

  private seed: WebImage;
  private index: LikeIndex;
  private ok: (it: WebImage) => boolean;

  constructor(seed: WebImage, index: LikeIndex, ok: (it: WebImage) => boolean) {
    this.seed = seed;
    this.index = index;
    this.ok = ok;
    for (const k of [seed.id, ...index.keys(seed)]) this.seen.add(k);
  }

  /** nothing more to be had */
  get done() {
    return this.dryRuns >= 3 && !this.pool.size;
  }
  get terms(): string[] {
    return this.subject ? [...this.subject.values()].slice(0, 6).map((w) => w.raw) : [];
  }

  private add(items: WebImage[], subject: Subject, seed: WebImage, near: number) {
    for (const it of items) {
      if (this.seen.has(it.id) || !this.ok(it)) continue;
      const own = likeness(this.subject!, this.seed, it);
      // from a neighbour's search: like the neighbour, and still something of the first picture
      const s = near === 1 ? own : near * (0.65 * likeness(subject, seed, it) + 0.35 * own);
      if (s < FLOOR * near) continue;
      const had = this.pool.get(it.id);
      if (!had) this.found++;
      if (!had || had.s < s) this.pool.set(it.id, { it, s });
    }
  }

  private async about(it: WebImage): Promise<Subject> {
    return subjectOf(it, await this.index.freq(wordsToWeigh(it)), this.index.total(), this.index.known);
  }

  /** One round of searches: deeper from the first picture, then outwards from its best matches. */
  private gather(): Promise<void> {
    return (this.gathering ??= (async () => {
      const before = this.found;
      const step = this.step++;
      this.subject ??= await this.about(this.seed);
      if (!step && this.index.atHand) this.add(this.index.atHand(this.seed), this.subject, this.seed, 1);
      const count = <T>(work: Promise<T>) => (this.pending++, work.finally(() => this.pending--));
      const run = async (seed: WebImage, subject: Subject, offset: number, near: number) => {
        const jobs: Promise<unknown>[] = pairsOf(subject).slice(0, near === 1 ? 4 : 2).map((q) =>
          count(this.index.search({ q, limit: 90, offset, sort: 'relevance' }).then((r) => this.add(r.items, subject, seed, near))),
        );
        // one search stuck on a cold disk doesn't hold the round up; what it finds still joins later
        const patiently = (work: Promise<unknown>) => Promise.race([work, new Promise<void>((r) => setTimeout(r, this.patience).unref())]);
        await patiently(Promise.allSettled(jobs));
        // any-of-its-words ranks a great many pictures: only when the exact searches fell short
        if (!jobs.length || (near === 1 && this.pool.size < LIKE_PAGE * 1.3)) await patiently(count(this.index.loose(seed.id, offset).then((r) => this.add(r.items, subject, seed, near))).catch(() => {}));
      };
      if (step < 3) await run(this.seed, this.subject, step * 90, 1);
      // the first picture's own words are used up (or were never enough): its matches take over
      if (step >= 3 || this.found - before < 20) {
        const next = [...this.sent, ...[...this.pool.values()].sort((a, b) => b.s - a.s).map((f) => f.it)].filter((it) => !this.expanded.has(it.id)).slice(0, 3);
        const near = Math.max(0.35, 0.85 - this.expanded.size * 0.02);
        await Promise.allSettled(
          next.map(async (it) => {
            this.expanded.add(it.id);
            await run(it, await this.about(it), 0, near);
          }),
        );
        if (!next.length && !this.pending) this.dryRuns = 3;
        // nothing to go on from yet: give the searches still out a moment
        else if (!next.length) await new Promise((r) => setTimeout(r, Math.min(100, this.patience)));
      }
      // searches still out: nothing found yet isn't the same as nothing
      if (this.found > before) this.dryRuns = 0;
      else if (!this.pending) this.dryRuns++;
    })().finally(() => (this.gathering = null)));
  }

  private take(n: number, least = 0) {
    const ranked = [...this.pool.values()].sort((a, b) => b.s - a.s);
    for (const f of ranked) {
      if (n <= 0 || f.s < least) break;
      // the same words over and over, or one site filling the page, wait their turn
      const title = split(f.it.title || '').slice(0, 5).join(' ');
      const src = f.it.source;
      const again = title ? (this.titles.get(title) ?? 0) : 0;
      if (again >= 2 + Math.floor(this.sent.length / 100)) continue;
      if ((this.sources.get(src) ?? 0) > 14 + this.sent.length * 0.45) continue;
      this.pool.delete(f.it.id);
      const keys = [f.it.id, ...this.index.keys(f.it)];
      if (keys.some((k) => this.seen.has(k))) continue;
      for (const k of keys) this.seen.add(k);
      this.titles.set(title, again + 1);
      this.sources.set(src, (this.sources.get(src) ?? 0) + 1);
      this.sent.push(f.it);
      n--;
    }
  }

  /**
   * Page `n`, from 1. Waits up to `ms` for a full one, then goes with what there is
   * (`partial`: the searches carry on, so asking again soon gives more).
   */
  async page(n: number, ms: number): Promise<{ items: WebImage[]; partial: boolean; done: boolean }> {
    const from = (n - 1) * LIKE_PAGE;
    const need = n * LIKE_PAGE;
    const until = Date.now() + ms;
    let late = false;
    while (this.sent.length < need && !this.done && !late) {
      // enough to choose from: the best of a crowd, not the first that came
      if (this.step && this.pool.size >= (need - this.sent.length) * 1.3) {
        const had = this.sent.length;
        this.take(need - this.sent.length);
        if (this.sent.length > had) continue;
      }
      if (this.step > 60) break;
      const left = until - Date.now();
      const rounds = this.dryRuns;
      // the searches answer one by one: a page's worth in is a page, whatever the slowest is doing
      const enough = async () => {
        const round = this.step;
        while (this.gathering && this.step <= round + 1 && Date.now() < until) {
          await new Promise((r) => setTimeout(r, 40));
          if (this.pool.size >= (need - this.sent.length) * 1.3) return false;
        }
        return Date.now() >= until;
      };
      const round = this.gather().then(() => false);
      late = left <= 0 || (await Promise.race([round, enough()]));
      if (!late && this.dryRuns > rounds && this.dryRuns >= 2) break;
    }
    // out of time: only the sure ones go now, the rest are ranked once everything is in
    if (this.sent.length < need) this.take(need - this.sent.length, late ? SURE : 0);
    const items = this.sent.slice(from, need);
    return { items, partial: late && items.length < LIKE_PAGE, done: this.done && this.sent.length <= need };
  }

  /** Have the next page's candidates ready before it's asked for. */
  ahead() {
    if (!this.done && !this.gathering && this.pool.size < LIKE_PAGE * 2 && this.step < 60) void this.gather().catch(() => {});
  }
}
