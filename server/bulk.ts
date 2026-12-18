import type { WebImage, WebSourceId } from '../src/types';
import { TOPICS, isSpam, isTextScreenshot } from '../src/lib/categories';
import { indexStore } from './indexStore';
import { getSourceInfos, runSources } from './sources';
import { bulkVocabulary } from './bulkVocab';
import { textOf } from './relevance';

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
  { id: 'openverse', gap: 5000, pages: 10, perPage: 20 },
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
  lastError?: string;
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
      lanes: [...this.lanes.values()].map((l) => ({ ...l, query: this.vocab[l.qi] ?? null })),
    };
  }

  start(opts: { target?: number } = {}): { ok: boolean; message?: string } {
    if (this.running) return { ok: false, message: 'Bulk crawl already running' };
    this.target = Math.min(Math.max(Number(opts.target) || 1_000_000, 1000), 1_500_000);
    this.vocab = bulkVocabulary();
    this.running = true;
    this.stopRequested = false;
    this.startedAt = Date.now();
    this.startSize = indexStore.size;
    this.lanes.clear();
    indexStore.setMeta('bulk:wanted', { running: true, target: this.target });
    const enabled = new Set(getSourceInfos().filter((s) => s.enabled).map((s) => s.id));
    const labels = new Map(getSourceInfos().map((s) => [s.id, s.label]));
    for (const def of LANES) {
      if (!enabled.has(def.id)) continue;
      const cur = indexStore.getMeta<Cursor>(`bulk:${def.id}`) ?? { qi: 0, page: 1 };
      const lane: LaneState = {
        id: def.id, label: labels.get(def.id) ?? def.id, qi: cur.qi, page: cur.page,
        requests: 0, found: 0, added: 0, errors: 0, backoffUntil: 0, done: cur.qi >= this.vocab.length,
      };
      this.lanes.set(def.id, lane);
      void this.runLane(def, lane);
    }
    void this.runSocial();
    return { ok: true };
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
      const query = this.vocab[lane.qi];
      if (!query) {
        lane.done = true;
        break;
      }
      lane.requests++;
      let advance = false;
      try {
        const [out] = await runSources(query, lane.page, {
          mature: false,
          sourceIds: [def.id],
          perPage: def.perPage || undefined,
        });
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
      }
      if (advance) {
        lane.qi++;
        lane.page = 1;
      }
      indexStore.setMeta(`bulk:${def.id}`, { qi: lane.qi, page: lane.page } satisfies Cursor);
      if (lane.qi >= this.vocab.length) lane.done = true;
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
          const outs = await runSources(topic.id, 1, { mature: false, topic, sourceIds: SOCIAL });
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
