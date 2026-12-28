import type { WebImage, WebSourceId } from '../src/types';
import { TOPICS, isSpam, isTextScreenshot } from '../src/lib/categories';
import { adultIndex, indexStore, type IndexStore } from './indexStore';
import { judge } from '../src/lib/contentTags';
import { ARENA_CHANNELS, getSourceInfos, runSources } from './sources';
import { ARENA_API, arenaHeaders, arenaImage, channelsIn, type V3Page } from './arena';
import { classifyWebImageMature } from '../src/lib/webCrawl';
import { fetchJson, withDeadline } from './util';
import { adultWalks, mainWalks, type Walk } from './walks';

/** Longest a lane waits on one request before treating it as hung and moving on. */
const LANE_DEADLINE_MS = 90_000;
import { adultVocabulary, bulkVocabulary } from './bulkVocab';
import { textOf } from './relevance';
import { adminSettings, extraInstances, lanePaused } from './adminSettings';
import { crawlableTag } from './suggest';
import { hit, ruleNum, ruleOn } from './rules';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Bulk crawler: fills the index from every keyword source, one lane per source.
 *
 * Each lane walks the vocabulary × pages at its own polite pace, backs off on
 * rate limits and errors, and keeps its cursor in the database, so a restart
 * picks up where it stopped. Social/hashtag sources get their own lane that
 * revisits the creative topics every half hour (their timelines refresh).
 *
 * Safe for work only: sources run with mature=false and anything the 18+
 * classifier flags is dropped before it reaches the index.
 */

interface LaneDef {
  id: WebSourceId;
  /** minimum gap between requests, ms */
  gap: number;
  pages: number;
  perPage: number;
}

/** Keyword sources that paginate. Gaps sit well under each API's published limits. */
const LANES: LaneDef[] = [
  { id: 'wikimedia', gap: 5000, pages: 12, perPage: 30 },
  // Openverse stops at 240 results a query: four pages of 50
  { id: 'openverse', gap: 15000, pages: 4, perPage: 50 },
  { id: 'europeana', gap: 3000, pages: 10, perPage: 100 },
  { id: 'artic', gap: 1200, pages: 10, perPage: 100 },
  { id: 'cleveland', gap: 1200, pages: 10, perPage: 100 },
  { id: 'vam', gap: 1500, pages: 10, perPage: 100 },
  { id: 'wellcome', gap: 1200, pages: 10, perPage: 100 },
  { id: 'nasa', gap: 1500, pages: 10, perPage: 100 },
  { id: 'openi', gap: 2500, pages: 4, perPage: 0 },
  { id: 'archive', gap: 2500, pages: 6, perPage: 50 },
  { id: 'wallhaven', gap: 1800, pages: 8, perPage: 24 },
  { id: 'met', gap: 4000, pages: 6, perPage: 0 },
  { id: 'lemmy', gap: 3000, pages: 5, perPage: 50 },
  { id: 'bluesky', gap: 3000, pages: 5, perPage: 100 },
  { id: 'flickr', gap: 3000, pages: 1, perPage: 0 },
  { id: 'polyhaven', gap: 3000, pages: 3, perPage: 0 },
  { id: 'pexels', gap: 20_000, pages: 3, perPage: 0 },
  { id: 'pixabay', gap: 4000, pages: 3, perPage: 0 },
  { id: 'unsplash', gap: 75_000, pages: 1, perPage: 0 },
  // illustration boards (safe-rated only here; the 18+ crawl reads their rated posts)
  // (not Danbooru: its host is on the adult list, so all of it is 18+ and the 18+ crawl reads it)
  { id: 'safebooru', gap: 2500, pages: 5, perPage: 100 },
  { id: 'konachan', gap: 3000, pages: 3, perPage: 100 },
  // nature records: iNaturalist asks for about one request a second at most; this is far below
  { id: 'inaturalist', gap: 15_000, pages: 2, perPage: 100 },
  // corners: a museum, painting and 3D archives, concept art, fandom boards, a 4chan archive
  { id: 'mia', gap: 1500, pages: 5, perPage: 100 },
  // 400 requests an hour is all WikiArt gives for free: 240 here, the rest for people searching
  { id: 'wikiart', gap: 15_000, pages: 4, perPage: 0 },
  { id: 'sketchfab', gap: 2000, pages: 8, perPage: 24 },
  { id: 'artstation', gap: 3000, pages: 5, perPage: 50 },
  // one operator for both, and it blocks an address that asks often: a request every 15 s each
  { id: 'derpibooru', gap: 15_000, pages: 3, perPage: 50 },
  { id: 'furbooru', gap: 15_000, pages: 3, perPage: 50 },
  { id: 'desuarchive', gap: 8000, pages: 10, perPage: 0 },
  // keyed: a lane only runs once the key is set in Admin → Sources
  // Scryfall asks for at most 10 requests a second; DeviantArt's feeds are read gently
  { id: 'scryfall', gap: 4000, pages: 3, perPage: 58 },
  { id: 'deviantart', gap: 6000, pages: 4, perPage: 60 },
  { id: 'rumsey', gap: 8000, pages: 4, perPage: 50 },
  { id: 'digitalnz', gap: 1500, pages: 10, perPage: 100 },
  { id: 'smithsonian', gap: 4000, pages: 5, perPage: 100 },
];

/** How often finished lanes get new terms, how many at a time, and from how many of the index's top tags. */
const GROW_CHECK_MS = 10 * 60_000;
const GROW_BATCH = 1500;
const GROW_POOL = 40_000;

const SOCIAL: WebSourceId[] = ['mastodon', 'pixelfed', 'misskey', 'bluesky', 'lemmy', 'arena'];
const SOCIAL_ROUND_MS = 30 * 60 * 1000;
const MIN_SIDE = 500;

/** Are.na channel walk: pages of 100 per channel, how deep to follow links, how big the to-do list may grow. */
const ARENA_PAGES = 20;
const ARENA_DEPTH = 5;
const ARENA_QUEUE_MAX = 100_000;

interface Cursor {
  qi: number;
  page: number;
}

interface LaneState {
  id: string;
  label: string;
  qi: number;
  page: number;
  requests: number;
  found: number;
  added: number;
  errors: number;
  backoffUntil: number;
  /** held in the admin panel */
  paused?: boolean;
  /** set while a request is out: a stuck lane shows how long it's been waiting */
  inflightSince?: number;
  lastError?: string;
  /** what the lane is reading now, when it isn't a vocabulary term */
  current?: string;
  done: boolean;
}

/** Light quality bar before indexing; the full gate still runs when a feed is built. */
export function worthIndexing(it: WebImage): boolean {
  if (it.mature) return false;
  return worthIndexingAny(it);
}

/** The same bar, adult or not (the 18+ crawl). */
export function worthIndexingAny(it: WebImage): boolean {
  const text = textOf(it);
  if (isSpam(text) || isTextScreenshot(text)) return false;
  const w = Number(it.width) || 0;
  const h = Number(it.height) || 0;
  if (w && h && Math.max(w, h) < MIN_SIDE) return false;
  return true;
}

/**
 * A crawl profile: the main (safe-for-work) index, or the separate 18+ index,
 * each with its own database, lanes, vocabulary and cursors.
 */
interface CrawlProfile {
  name: 'main' | 'adult';
  store: IndexStore;
  mature: boolean;
  lanes: LaneDef[];
  vocab: () => string[];
  /** the hashtag round and the Are.na channel walk (main only) */
  social: boolean;
  /** grow the vocabulary from the index's own tags (main only) */
  grows: boolean;
  defaultTarget: number;
  /** whole boards read in id order, no vocabulary needed (server/walks.ts) */
  walks?: () => Walk[];
  /** at its size limit the crawl goes on, slower: the weakest old pictures make room (IndexStore.pruneOldest) */
  renews?: boolean;
}

/** Where a walk is: just older than `before`; `fresh` while re-reading the newest posts after a finished walk. */
interface WalkCursor {
  before?: number;
  done?: boolean;
  doneAt?: number;
  fresh?: boolean;
}
/** A finished walk reads the newest posts again this often (until it reaches ones it has). */
const WALK_REFRESH_MS = 6 * 3_600_000;

class BulkCrawler {
  private readonly profile: CrawlProfile;
  constructor(profile: CrawlProfile) {
    this.profile = profile;
    this.target = profile.defaultTarget;
  }
  private get store(): IndexStore {
    return this.profile.store;
  }
  private running = false;
  private stopRequested = false;
  private target = 1_000_000;
  private startedAt: number | null = null;
  private startSize = 0;
  private lanes = new Map<string, LaneState>();
  private vocab: string[] = [];
  private socialRounds = 0;
  private sleepers = new Set<() => void>();

  /** A goal never goes past the index cap (the crawl would only churn: add one, drop the oldest). */
  private clampTarget(n: unknown): number {
    return Math.min(Math.max(Math.round(Number(n)) || this.profile.defaultTarget, 1000), ruleNum(this.store.capRule));
  }

  getState() {
    const size = this.store.size;
    const elapsedH = this.startedAt ? (Date.now() - this.startedAt) / 3_600_000 : 0;
    const rate = elapsedH > 0.02 ? Math.round((size - this.startSize) / elapsedH) : null;
    return {
      running: this.running,
      target: this.target,
      cap: ruleNum(this.store.capRule),
      diskLow: diskLow(),
      size,
      startedAt: this.startedAt,
      addedThisRun: size - this.startSize,
      perHour: rate,
      etaHours: rate && rate > 0 ? Math.round(((this.target - size) / rate) * 10) / 10 : null,
      vocabulary: this.vocab.length || this.fullVocab().length,
      socialRounds: this.socialRounds,
      lanes: [...this.lanes.values()].map(({ current, ...l }) => ({ ...l, query: current ?? this.vocab[l.qi] ?? null })),
    };
  }

  /** A new index goal from the admin panel: kept for the next start, or applied now (lanes restart). */
  setTarget(n: number): number {
    const t = this.clampTarget(n);
    this.target = t;
    this.store.setMeta('bulk:wanted', { running: this.running, target: t });
    if (this.running) {
      this.stop();
      const again = () => (this.running ? setTimeout(again, 500) : this.start({ target: t }));
      setTimeout(again, 500);
    }
    return t;
  }

  start(opts: { target?: number } = {}): { ok: boolean; message?: string } {
    if (this.running) return { ok: false, message: 'Bulk crawl already running' };
    if (diskLow()) return { ok: false, message: `Less than ${ruleNum('disk-reserve')} GB free on disk: raise the space or lower Keep free on disk in Rules` };
    this.target = this.clampTarget(opts.target);
    this.vocab = this.fullVocab();
    this.running = true;
    this.stopRequested = false;
    this.startedAt = Date.now();
    this.startSize = this.store.size;
    this.lanes.clear();
    this.store.setMeta('bulk:wanted', { running: true, target: this.target });
    this.ensureLanes();
    for (const w of this.profile.walks?.() ?? []) void this.runWalk(w);
    if (this.profile.social) {
      void this.runSocial();
      void this.runArena();
    }
    // lanes that finish get new terms from the index: checked now and then for as long as the crawl runs
    // (a lane that ran dry between two grows used to wait for another lane to finish before it got any)
    const tick = () => {
      if (!this.running) return;
      if ([...this.lanes.values()].some((l) => l.done && !l.id.startsWith('walk:'))) void this.growVocab();
      setTimeout(tick, GROW_CHECK_MS).unref?.();
    };
    setTimeout(tick, 60_000).unref?.();
    return { ok: true };
  }

  /** The built-in vocabulary, then the admin's own terms (appended, so cursors stay put). */
  private fullVocab(): string[] {
    const base = this.profile.vocab();
    const seen = new Set(base.map((q) => q.toLowerCase()));
    // auto terms saved before the stricter filter are dropped here (once), the rest keep their order
    const saved = this.store.getMeta<string[]>('bulk:autoVocab') ?? [];
    const auto = saved.filter((t) => crawlableTag(t) === t.toLowerCase());
    if (auto.length !== saved.length) this.store.setMeta('bulk:autoVocab', auto);
    const mine = this.profile.name === 'adult' ? (adminSettings().adultVocab ?? []) : adminSettings().vocab;
    const extra = [...mine, ...(this.profile.grows ? auto : [])];
    return [...base, ...extra.filter((q) => !seen.has(q.toLowerCase()) && (seen.add(q.toLowerCase()), true))];
  }

  private lastGrow = 0;
  /**
   * The vocabulary grows from the index itself: when lanes run out of terms,
   * the index's most common subject tags that haven't been searched yet become
   * the next ones (safe-for-work only, like the rest of the bulk crawl). Kept,
   * append-only, so every lane's cursor stays where it was.
   */
  async growVocab() {
    if (!this.profile.grows || !ruleOn('grow-vocabulary') || !this.running || Date.now() - this.lastGrow < GROW_CHECK_MS - 5000) return;
    this.lastGrow = Date.now();
    const seen = new Set(this.vocab.map((q) => q.toLowerCase()));
    const fresh: string[] = [];
    for (const { tag } of await this.store.topTagsAsync(GROW_POOL).catch(() => [])) {
      const t = crawlableTag(tag);
      if (!t || seen.has(t)) continue;
      seen.add(t);
      fresh.push(t);
      if (fresh.length >= GROW_BATCH) break;
    }
    if (!fresh.length) return;
    this.store.setMeta('bulk:autoVocab', [...(this.store.getMeta<string[]>('bulk:autoVocab') ?? []), ...fresh]);
    this.extendVocab();
  }

  /** New terms from the admin panel: lanes that had finished pick them up at once. */
  extendVocab() {
    if (!this.running) return;
    this.vocab = this.fullVocab();
    for (const def of this.profile.lanes) {
      const lane = this.lanes.get(def.id);
      if (lane?.done && lane.qi < this.vocab.length) {
        lane.done = false;
        void this.runLane(def, lane);
      }
    }
  }

  /** A lane for every enabled keyword source (a source that just got its API key joins a running crawl). */
  ensureLanes() {
    if (!this.running) return;
    const enabled = new Set(getSourceInfos().filter((s) => s.enabled).map((s) => s.id));
    const labels = new Map(getSourceInfos().map((s) => [s.id, s.label]));
    for (const def of this.profile.lanes) {
      if (!enabled.has(def.id) || this.lanes.has(def.id)) continue;
      const cur = this.store.getMeta<Cursor>(`bulk:${def.id}`) ?? { qi: 0, page: 1 };
      const lane: LaneState = {
        id: def.id, label: labels.get(def.id) ?? def.id, qi: cur.qi, page: cur.page,
        requests: 0, found: 0, added: 0, errors: 0, backoffUntil: 0, done: cur.qi >= this.vocab.length,
      };
      this.lanes.set(def.id, lane);
      void this.runLane(def, lane);
    }
  }

  /** New Are.na channels from the admin panel: to the front of the walk. */
  addArenaChannels(slugs: string[]) {
    this.store.queuePush('arena', slugs.map((slug) => ({ key: slug, title: slug.replace(/-/g, ' '), depth: 0, weight: 2_000_000 })));
  }

  stop() {
    this.stopRequested = true;
    this.store.setMeta('bulk:wanted', { running: false, target: this.target });
    for (const wake of this.sleepers) wake();
  }

  /** Resume after a restart if a crawl was running. */
  resume() {
    const wanted = this.store.getMeta<{ running: boolean; target: number }>('bulk:wanted');
    if (wanted?.target) this.target = this.clampTarget(wanted.target);
    if (wanted?.running) this.start({ target: wanted.target });
  }

  private sleep(ms: number) {
    return new Promise<void>((resolve) => {
      const wake = () => {
        clearTimeout(t);
        this.sleepers.delete(wake);
        resolve();
      };
      const t = setTimeout(wake, ms);
      this.sleepers.add(wake);
    });
  }

  private get full() {
    if (diskLow()) {
      hit('disk-reserve');
      return true;
    }
    return !this.profile.renews && this.atCap;
  }
  private get atCap() {
    return this.store.size >= Math.min(this.target, ruleNum(this.store.capRule));
  }
  /** Renewing a full index is no hurry: a quarter of the pace, so its writes don't slow searches. */
  private get pace() {
    return this.profile.renews && this.atCap ? 4 : 1;
  }

  /**
   * Walk Are.na's channel graph: read each channel's images, queue the channels
   * nested in it and the channels it is connected to (design-sounding names only),
   * shallowest and biggest first. One request at a time, well under the API limit.
   */
  private async runArena() {
    const counts = this.store.queueCounts('arena');
    const lane: LaneState = {
      id: 'arena', label: 'Are.na channels', qi: counts.done, page: 1, requests: 0, found: 0, added: 0, errors: 0,
      backoffUntil: 0, done: false,
    };
    this.lanes.set('arena', lane);
    this.store.queuePush(
      'arena',
      [
        ...ARENA_CHANNELS.map((c) => ({ key: c.slug, title: c.slug.replace(/-/g, ' '), depth: 0, weight: 1_000_000 })),
        ...extraInstances('arena').map((slug) => ({ key: slug, title: slug.replace(/-/g, ' '), depth: 0, weight: 2_000_000 })),
      ],
    );
    const gap = process.env.ARENA_TOKEN ? 1500 : 5000;
    let failing = { key: '', n: 0 };
    while (!this.stopRequested && !this.full) {
      await this.sleep(Math.max(gap * this.pace, lane.backoffUntil - Date.now()));
      if (this.stopRequested) break;
      const ch = this.store.queueNext('arena');
      if (!ch) {
        lane.done = true;
        break;
      }
      lane.current = ch.page > 0 ? `${ch.title} · page ${ch.page}` : `${ch.title} · links`;
      lane.page = Math.max(ch.page, 1);
      lane.requests++;
      const follow = (found: { slug: string; title: string; blocks: number }[]) => {
        if (ch.depth + 1 > ARENA_DEPTH || this.store.queueCounts('arena').todo > ARENA_QUEUE_MAX) return;
        this.store.queuePush(
          'arena',
          found.map((c) => ({ key: c.slug, title: c.title, depth: ch.depth + 1, weight: c.blocks })),
        );
      };
      try {
        if (ch.page > 0) {
          const data = await withDeadline(
            fetchJson<V3Page>(`${ARENA_API}/channels/${encodeURIComponent(ch.key)}/contents?per=100&page=${ch.page}`, {
              timeout: 15_000,
              headers: arenaHeaders(),
            }),
            LANE_DEADLINE_MS,
            'arena',
          );
          const items: WebImage[] = [];
          for (const b of data.data ?? []) {
            const it = arenaImage(b, { slug: ch.key, title: ch.title }, ch.title);
            if (it && !classifyWebImageMature(it)) items.push(it);
          }
          lane.found += items.length;
          lane.added += await this.ingest(items, ch.title, ch.page);
          follow(channelsIn(data));
          const more = data.meta?.has_more_pages && ch.page < ARENA_PAGES;
          this.store.queueUpdate('arena', ch.key, more ? ch.page + 1 : 0, false);
        } else {
          const data = await withDeadline(
            fetchJson<V3Page>(`${ARENA_API}/channels/${encodeURIComponent(ch.key)}/connections?per=100`, {
              timeout: 15_000,
              headers: arenaHeaders(),
            }),
            LANE_DEADLINE_MS,
            'arena',
          );
          follow(channelsIn(data));
          this.store.queueUpdate('arena', ch.key, 0, true);
          lane.qi++;
        }
        lane.lastError = undefined;
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'error';
        lane.errors++;
        lane.lastError = msg;
        failing = failing.key === ch.key ? { key: ch.key, n: failing.n + 1 } : { key: ch.key, n: 1 };
        // gone or private, or a page that keeps failing on Are.na's side: skip the channel
        if (/HTTP (401|403|404|410)/.test(msg) || failing.n >= 3) {
          this.store.queueUpdate('arena', ch.key, 0, true);
          lane.qi++;
        } else {
          const wait = /HTTP 429/.test(msg) ? 5 * 60_000 : 60_000;
          lane.backoffUntil = Date.now() + Math.min(wait * Math.min(lane.errors, 4), 30 * 60_000);
        }
      }
    }
    this.maybeFinish();
  }

  /**
   * Into the index on its writer thread: which pictures qualify is decided here, the
   * tagging, judging and writing happen there, off the API's thread.
   */
  private async ingest(items: WebImage[], query: string, page: number): Promise<number> {
    const adult = this.profile.mature;
    const keep: WebImage[] = [];
    for (const raw of items) {
      let it = raw;
      if (adult) {
        // the 18+ index keeps only what is adult (the main crawl has the rest), never anything near minors
        const v = judge({ ...it, queries: [query] });
        if (!v.mature) continue;
        if (v.forbidden) {
          hit('minors');
          continue;
        }
        it = { ...it, mature: true };
        if (!worthIndexingAny(it)) continue;
      } else if (!worthIndexing(it)) continue;
      keep.push(it);
    }
    return this.store.addMany(keep, query, page);
  }

  private async runLane(def: LaneDef, lane: LaneState) {
    while (!this.stopRequested && !lane.done && !this.full) {
      const wait = Math.max(def.gap * this.pace, lane.backoffUntil - Date.now());
      await this.sleep(wait);
      if (this.stopRequested) break;
      // paused in the admin panel: hold the cursor, check again shortly
      lane.paused = lanePaused(this.profile.name === 'adult' ? `adult:${def.id}` : def.id);
      if (lane.paused) {
        await this.sleep(5000);
        continue;
      }
      // a cursor saved under an older page size may point past the last page
      if (lane.page > def.pages) {
        lane.qi++;
        lane.page = 1;
      }
      const query = this.vocab[lane.qi];
      if (!query) {
        lane.done = true;
        break;
      }
      lane.requests++;
      let advance = false;
      try {
        lane.inflightSince = Date.now();
        // every adapter has its own timeouts; this is the backstop if one never settles
        const [out] = await withDeadline(
          runSources(query, lane.page, {
            mature: this.profile.mature,
            sourceIds: [def.id],
            perPage: def.perPage || undefined,
          }),
          LANE_DEADLINE_MS,
          def.id,
        );
        if (!out) {
          advance = true;
        } else if (out.error) {
          lane.errors++;
          lane.lastError = out.error;
          const backoff = out.error === 'rate limited' ? 10 * 60_000 : out.error === 'timed out' ? 60_000 : 3 * 60_000;
          lane.backoffUntil = Date.now() + Math.min(backoff * Math.min(lane.errors, 4), 30 * 60_000);
          // a query that keeps failing on its own (bad characters, empty result shape) shouldn't block the lane
          if (out.error !== 'rate limited' && lane.errors % 3 === 0) advance = true;
        } else {
          const added = await this.ingest(out.items, query, lane.page);
          lane.found += out.items.length;
          lane.added += added;
          lane.lastError = undefined;
          // next page only while the source keeps giving us new pictures
          const exhausted = out.items.length === 0 || (added === 0 && lane.page > 1) || lane.page >= def.pages;
          if (exhausted) advance = true;
          else lane.page++;
        }
      } catch (err) {
        lane.errors++;
        lane.lastError = err instanceof Error ? err.message : 'error';
        lane.backoffUntil = Date.now() + 60_000;
      } finally {
        lane.inflightSince = undefined;
      }
      if (advance) {
        lane.qi++;
        lane.page = 1;
      }
      this.store.noteMeta(`bulk:${def.id}`, { qi: lane.qi, page: lane.page } satisfies Cursor);
      if (lane.qi >= this.vocab.length) {
        lane.done = true;
        // out of terms: grow the vocabulary from the index (this lane restarts with the rest)
        setTimeout(() => void this.growVocab(), 1000);
      }
    }
    this.maybeFinish();
  }

  /** Read a whole board newest to oldest (server/walks.ts), then keep up with its new posts. */
  private async runWalk(w: Walk) {
    const metaKey = `walk:${w.id}`;
    let cur = this.store.getMeta<WalkCursor>(metaKey) ?? {};
    const lane: LaneState = {
      id: w.id, label: w.label, qi: 0, page: 1, requests: 0, found: 0, added: 0, errors: 0, backoffUntil: 0, done: false,
    };
    this.lanes.set(w.id, lane);
    const show = () => {
      lane.current = cur.done ? 'read to the end · new posts later' : cur.fresh ? 'newest posts' : cur.before ? `posts before #${cur.before}` : 'from the newest';
    };
    show();
    while (!this.stopRequested && !this.full) {
      await this.sleep(Math.max(w.gap, lane.backoffUntil - Date.now()));
      if (this.stopRequested) break;
      lane.paused = lanePaused(this.profile.name === 'adult' ? `adult:${w.id}` : w.id);
      if (lane.paused) {
        await this.sleep(5000);
        continue;
      }
      if (cur.done) {
        // read to the end: from the top again now and then, for what's new
        if (Date.now() - (cur.doneAt ?? 0) < WALK_REFRESH_MS) {
          await this.sleep(60_000);
          continue;
        }
        cur = { fresh: true };
      }
      lane.requests++;
      try {
        lane.inflightSince = Date.now();
        const out = await withDeadline(w.step(cur.before), LANE_DEADLINE_MS, w.id);
        const added = out.items.length ? await this.ingest(out.items, '', lane.page) : 0;
        lane.found += out.items.length;
        lane.added += added;
        lane.page++;
        lane.qi++;
        lane.lastError = undefined;
        lane.errors = Math.max(0, lane.errors - 1);
        // the end of the board, or (re-reading the newest) back among posts we have
        if (!out.next || (cur.fresh && added === 0 && out.items.length > 0)) cur = { done: true, doneAt: Date.now() };
        else cur = { ...cur, before: out.next };
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'error';
        lane.errors++;
        lane.lastError = msg;
        const wait = /HTTP 429/.test(msg) ? 10 * 60_000 : /timeout|timed out/.test(msg) ? 60_000 : 3 * 60_000;
        lane.backoffUntil = Date.now() + Math.min(wait * Math.min(lane.errors, 4), 30 * 60_000);
      } finally {
        lane.inflightSince = undefined;
      }
      this.store.noteMeta(metaKey, cur);
      show();
    }
  }

  /** Hashtag timelines and Are.na channels: revisit every creative topic each round. */
  private async runSocial() {
    while (!this.stopRequested && !this.full) {
      const roundStart = Date.now();
      for (const topic of TOPICS) {
        if (this.stopRequested) break;
        try {
          const outs = await withDeadline(runSources(topic.id, 1, { mature: false, topic, sourceIds: SOCIAL }), LANE_DEADLINE_MS * 2, 'social');
          for (const o of outs) {
            const lane = this.lanes.get(`social:${o.id}`) ?? {
              id: `social:${o.id}`, label: `${o.label} (topics)`, qi: 0, page: 1, requests: 0, found: 0, added: 0, errors: 0, backoffUntil: 0, done: false,
            };
            this.lanes.set(lane.id, lane);
            lane.requests++;
            if (o.error) {
              lane.errors++;
              lane.lastError = o.error;
              continue;
            }
            lane.found += o.items.length;
            lane.added += await this.ingest(o.items, topic.id, 1);
          }
        } catch {
          // next topic
        }
        await this.sleep(8_000);
      }
      this.socialRounds++;
      await this.sleep(Math.max(60_000, SOCIAL_ROUND_MS - (Date.now() - roundStart)));
    }
  }

  private maybeFinish() {
    const keyword = [...this.lanes.values()].filter((l) => !l.id.startsWith('social:') && !l.id.startsWith('walk:'));
    // walks never run out (they keep up with new posts): a crawl with walks ends only when stopped or full
    const outOfWords = keyword.every((l) => l.done) && !this.profile.walks;
    if (this.stopRequested || this.full || outOfWords) {
      if (this.full || outOfWords) this.store.setMeta('bulk:wanted', { running: false, target: this.target });
      this.stopRequested = true;
      this.running = false;
      for (const wake of this.sleepers) wake();
    }
  }
}

/** Free space on the data disk is under the admin's reserve (checked at most once a minute). */
let diskAt = 0;
let diskWasLow = false;
export function diskLow(): boolean {
  if (Date.now() - diskAt < 60_000) return diskWasLow;
  diskAt = Date.now();
  try {
    const s = fs.statfsSync(process.env.OPENCHAN_DATA_DIR || path.join(process.cwd(), 'data'));
    diskWasLow = s.bavail * s.bsize < ruleNum('disk-reserve') * 1024 ** 3;
  } catch {
    diskWasLow = false;
  }
  return diskWasLow;
}

export const bulkCrawler = new BulkCrawler({
  name: 'main',
  store: indexStore,
  mature: false,
  lanes: LANES,
  vocab: bulkVocabulary,
  social: true,
  grows: true,
  defaultTarget: 15_000_000,
  walks: mainWalks,
  renews: true,
});

/**
 * The 18+ crawl: a parallel run into its own database (data/index-adult.db),
 * started from the admin panel. Sources that rate or label adult material,
 * asked with the 18+ flag; only what they (or the classifier) mark adult is
 * kept, and nothing touching minors (src/lib/minors.ts). Search reads it only
 * when 18+ is on.
 */
const ADULT_LANES: LaneDef[] = [
  { id: 'danbooru', gap: 2500, pages: 5, perPage: 200 },
  { id: 'e621', gap: 3000, pages: 5, perPage: 75 },
  { id: 'yandere', gap: 6000, pages: 5, perPage: 100 },
  { id: 'redgifs', gap: 8000, pages: 10, perPage: 80 },
  { id: 'xbooru', gap: 3000, pages: 5, perPage: 100 },
  { id: 'gelbooru', gap: 2000, pages: 10, perPage: 100 },
  { id: 'rule34', gap: 2000, pages: 10, perPage: 100 },
  { id: 'wallhaven', gap: 2500, pages: 5, perPage: 24 },
  { id: 'openverse', gap: 20_000, pages: 4, perPage: 50 },
  { id: 'bluesky', gap: 5000, pages: 3, perPage: 100 },
  { id: 'lemmy', gap: 5000, pages: 3, perPage: 50 },
  { id: 'wikimedia', gap: 8000, pages: 6, perPage: 30 },
  { id: 'archive', gap: 4000, pages: 4, perPage: 50 },
];
export const adultCrawler = new BulkCrawler({
  name: 'adult',
  store: adultIndex,
  mature: true,
  lanes: ADULT_LANES,
  vocab: adultVocabulary,
  social: false,
  grows: false,
  defaultTarget: 5_000_000,
  walks: adultWalks,
});
