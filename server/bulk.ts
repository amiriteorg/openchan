import type { WebImage, WebSourceId } from '../src/types';
import { TOPICS, isSpam, isTextScreenshot } from '../src/lib/categories';
import { indexStore } from './indexStore';
import { ARENA_CHANNELS, getSourceInfos, runSources } from './sources';
import { ARENA_API, arenaHeaders, arenaImage, channelsIn, type V3Page } from './arena';
import { classifyWebImageMature } from '../src/lib/webCrawl';
import { fetchJson, withDeadline } from './util';

/** Longest a lane waits on one request before treating it as hung and moving on. */
const LANE_DEADLINE_MS = 90_000;
import { bulkVocabulary } from './bulkVocab';
import { textOf } from './relevance';
import { adminSettings, extraInstances, lanePaused } from './adminSettings';
import { crawlableTag } from './suggest';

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
];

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
  const text = textOf(it);
  if (isSpam(text) || isTextScreenshot(text)) return false;
  const w = Number(it.width) || 0;
  const h = Number(it.height) || 0;
  if (w && h && Math.max(w, h) < MIN_SIDE) return false;
  return true;
}

class BulkCrawler {
  private running = false;
  private stopRequested = false;
  private target = 1_000_000;
  private startedAt: number | null = null;
  private startSize = 0;
  private lanes = new Map<string, LaneState>();
  private vocab: string[] = [];
  private socialRounds = 0;
  private sleepers = new Set<() => void>();

  getState() {
    const size = indexStore.size;
    const elapsedH = this.startedAt ? (Date.now() - this.startedAt) / 3_600_000 : 0;
    const rate = elapsedH > 0.02 ? Math.round((size - this.startSize) / elapsedH) : null;
    return {
      running: this.running,
      target: this.target,
      size,
      startedAt: this.startedAt,
      addedThisRun: size - this.startSize,
      perHour: rate,
      etaHours: rate && rate > 0 ? Math.round(((this.target - size) / rate) * 10) / 10 : null,
      vocabulary: this.vocab.length,
      socialRounds: this.socialRounds,
      lanes: [...this.lanes.values()].map(({ current, ...l }) => ({ ...l, query: current ?? this.vocab[l.qi] ?? null })),
    };
  }

  start(opts: { target?: number } = {}): { ok: boolean; message?: string } {
    if (this.running) return { ok: false, message: 'Bulk crawl already running' };
    this.target = Math.min(Math.max(Number(opts.target) || 1_000_000, 1000), 3_000_000);
    this.vocab = this.fullVocab();
    this.running = true;
    this.stopRequested = false;
    this.startedAt = Date.now();
    this.startSize = indexStore.size;
    this.lanes.clear();
    indexStore.setMeta('bulk:wanted', { running: true, target: this.target });
    this.ensureLanes();
    void this.runSocial();
    void this.runArena();
    // lanes that had already finished get new terms from the index
    if ([...this.lanes.values()].some((l) => l.done)) setTimeout(() => this.growVocab(), 60_000);
    return { ok: true };
  }

  /** The built-in vocabulary, then the admin's own terms (appended, so cursors stay put). */
  private fullVocab(): string[] {
    const base = bulkVocabulary();
    const seen = new Set(base.map((q) => q.toLowerCase()));
    // auto terms saved before the stricter filter are dropped here (once), the rest keep their order
    const saved = indexStore.getMeta<string[]>('bulk:autoVocab') ?? [];
    const auto = saved.filter((t) => crawlableTag(t) === t.toLowerCase());
    if (auto.length !== saved.length) indexStore.setMeta('bulk:autoVocab', auto);
    const extra = [...adminSettings().vocab, ...auto];
    return [...base, ...extra.filter((q) => !seen.has(q.toLowerCase()) && (seen.add(q.toLowerCase()), true))];
  }

  private lastGrow = 0;
  /**
   * The vocabulary grows from the index itself: when lanes run out of terms,
   * the index's most common subject tags that haven't been searched yet become
   * the next ones (safe-for-work only, like the rest of the bulk crawl). Kept,
   * append-only, so every lane's cursor stays where it was.
   */
  growVocab() {
    if (!this.running || Date.now() - this.lastGrow < 30 * 60_000) return;
    this.lastGrow = Date.now();
    const seen = new Set(this.vocab.map((q) => q.toLowerCase()));
    const fresh: string[] = [];
    for (const { tag } of indexStore.topTags(8000)) {
      const t = crawlableTag(tag);
      if (!t || seen.has(t)) continue;
      seen.add(t);
      fresh.push(t);
      if (fresh.length >= 400) break;
    }
    if (!fresh.length) return;
    indexStore.setMeta('bulk:autoVocab', [...(indexStore.getMeta<string[]>('bulk:autoVocab') ?? []), ...fresh]);
    this.extendVocab();
  }

  /** New terms from the admin panel: lanes that had finished pick them up at once. */
  extendVocab() {
    if (!this.running) return;
    this.vocab = this.fullVocab();
    for (const def of LANES) {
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
    for (const def of LANES) {
      if (!enabled.has(def.id) || this.lanes.has(def.id)) continue;
      const cur = indexStore.getMeta<Cursor>(`bulk:${def.id}`) ?? { qi: 0, page: 1 };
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
    indexStore.queuePush('arena', slugs.map((slug) => ({ key: slug, title: slug.replace(/-/g, ' '), depth: 0, weight: 2_000_000 })));
  }

  stop() {
    this.stopRequested = true;
    indexStore.setMeta('bulk:wanted', { running: false, target: this.target });
    for (const wake of this.sleepers) wake();
  }

  /** Resume after a restart if a crawl was running. */
  resume() {
    const wanted = indexStore.getMeta<{ running: boolean; target: number }>('bulk:wanted');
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
    return indexStore.size >= this.target;
  }

  /**
   * Walk Are.na's channel graph: read each channel's images, queue the channels
   * nested in it and the channels it is connected to (design-sounding names only),
   * shallowest and biggest first. One request at a time, well under the API limit.
   */
  private async runArena() {
    const counts = indexStore.queueCounts('arena');
    const lane: LaneState = {
      id: 'arena', label: 'Are.na channels', qi: counts.done, page: 1, requests: 0, found: 0, added: 0, errors: 0,
      backoffUntil: 0, done: false,
    };
    this.lanes.set('arena', lane);
    indexStore.queuePush(
      'arena',
      [
        ...ARENA_CHANNELS.map((c) => ({ key: c.slug, title: c.slug.replace(/-/g, ' '), depth: 0, weight: 1_000_000 })),
        ...extraInstances('arena').map((slug) => ({ key: slug, title: slug.replace(/-/g, ' '), depth: 0, weight: 2_000_000 })),
      ],
    );
    const gap = process.env.ARENA_TOKEN ? 1500 : 5000;
    let failing = { key: '', n: 0 };
    while (!this.stopRequested && !this.full) {
      await this.sleep(Math.max(gap, lane.backoffUntil - Date.now()));
      if (this.stopRequested) break;
      const ch = indexStore.queueNext('arena');
      if (!ch) {
        lane.done = true;
        break;
      }
      lane.current = ch.page > 0 ? `${ch.title} · page ${ch.page}` : `${ch.title} · links`;
      lane.page = Math.max(ch.page, 1);
      lane.requests++;
      const follow = (found: { slug: string; title: string; blocks: number }[]) => {
        if (ch.depth + 1 > ARENA_DEPTH || indexStore.queueCounts('arena').todo > ARENA_QUEUE_MAX) return;
        indexStore.queuePush(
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
          lane.added += this.ingest(items, ch.title, ch.page);
          follow(channelsIn(data));
          const more = data.meta?.has_more_pages && ch.page < ARENA_PAGES;
          indexStore.queueUpdate('arena', ch.key, more ? ch.page + 1 : 0, false);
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
          indexStore.queueUpdate('arena', ch.key, 0, true);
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
          indexStore.queueUpdate('arena', ch.key, 0, true);
          lane.qi++;
        } else {
          const wait = /HTTP 429/.test(msg) ? 5 * 60_000 : 60_000;
          lane.backoffUntil = Date.now() + Math.min(wait * Math.min(lane.errors, 4), 30 * 60_000);
        }
      }
    }
    this.maybeFinish();
  }

  private ingest(items: WebImage[], query: string, page: number): number {
    let added = 0;
    indexStore.transaction(() => {
      for (const it of items) {
        if (!worthIndexing(it)) continue;
        if (indexStore.add(it, query, page)) added++;
      }
    });
    return added;
  }

  private async runLane(def: LaneDef, lane: LaneState) {
    while (!this.stopRequested && !lane.done && !this.full) {
      const wait = Math.max(def.gap, lane.backoffUntil - Date.now());
      await this.sleep(wait);
      if (this.stopRequested) break;
      // paused in the admin panel: hold the cursor, check again shortly
      lane.paused = lanePaused(def.id);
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
            mature: false,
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
          const added = this.ingest(out.items, query, lane.page);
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
      indexStore.setMeta(`bulk:${def.id}`, { qi: lane.qi, page: lane.page } satisfies Cursor);
      if (lane.qi >= this.vocab.length) {
        lane.done = true;
        // out of terms: grow the vocabulary from the index (this lane restarts with the rest)
        setTimeout(() => this.growVocab(), 1000);
      }
    }
    this.maybeFinish();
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
            lane.added += this.ingest(o.items, topic.id, 1);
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
    const keyword = [...this.lanes.values()].filter((l) => !l.id.startsWith('social:'));
    if (this.stopRequested || this.full || keyword.every((l) => l.done)) {
      if (this.full || keyword.every((l) => l.done)) indexStore.setMeta('bulk:wanted', { running: false, target: this.target });
      this.stopRequested = true;
      this.running = false;
      for (const wake of this.sleepers) wake();
    }
  }
}

export const bulkCrawler = new BulkCrawler();
