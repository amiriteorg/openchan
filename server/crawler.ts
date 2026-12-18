import { CHANNELS } from '../src/lib/channels';
import type {
  CrawlLogEntry,
  CrawlLogLevel,
  CrawlState,
  IndexStartPayload,
  WebSourceId,
} from '../src/types';
import { indexStore } from './indexStore';
import { interleave, runSources } from './sources';

/**
 * Polite source-aware crawler.
 *
 * It walks the paginated public APIs of the configured sources (no arbitrary
 * website scraping, no bypassing of rate limits or robots rules): each job runs
 * one query page through all enabled sources, merges the deduplicated results
 * into the local index, logs its progress, then pauses briefly before the next.
 */

const MAX_LOG = 140;
const JOB_DELAY_MS = 650;

interface Job {
  query: string;
  page: number;
  label: string;
  channelId?: string;
}

class Crawler {
  private running = false;
  private stopRequested = false;
  private jobs: Job[] = [];
  private totalJobs = 0;
  private done = 0;
  private current: string | null = null;
  private startedAt: number | null = null;
  private finishedAt: number | null = null;
  private found = 0;
  private added = 0;
  private errors = 0;
  private mature = false;
  private pages = 1;
  private sources: WebSourceId[] | undefined;
  private log: CrawlLogEntry[] = [];

  getState(): CrawlState {
    return {
      running: this.running,
      totalJobs: this.totalJobs,
      doneJobs: this.done,
      current: this.current,
      startedAt: this.startedAt,
      finishedAt: this.finishedAt,
      found: this.found,
      added: this.added,
      errors: this.errors,
      mature: this.mature,
      pages: this.pages,
      log: this.log.slice(-90),
    };
  }

  private logLine(text: string, level: CrawlLogLevel = 'info') {
    this.log.push({ at: Date.now(), text, level });
    if (this.log.length > MAX_LOG) this.log.shift();
  }

  start(payload: IndexStartPayload): { ok: boolean; message?: string } {
    if (this.running) return { ok: false, message: 'A crawl is already running' };
    const queries: { query: string; label: string; channelId?: string }[] = [];
    const seen = new Set<string>();
    for (const id of payload.channels ?? []) {
      const ch = CHANNELS.find((c) => c.id === id);
      if (!ch) continue;
      const key = ch.query.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      queries.push({ query: ch.query, label: ch.title, channelId: ch.id });
    }
    for (const raw of payload.queries ?? []) {
      const q = String(raw).trim().slice(0, 100);
      if (!q) continue;
      const key = q.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      queries.push({ query: q, label: q.slice(0, 42) });
    }
    if (!queries.length) {
      return { ok: false, message: 'Pick at least one channel or add a custom query' };
    }
    const pages = Math.min(Math.max(Math.round(Number(payload.pages) || 1), 1), 5);
    const jobs: Job[] = [];
    for (const q of queries) {
      for (let p = 1; p <= pages; p++) {
        jobs.push({ query: q.query, page: p, label: q.label, channelId: q.channelId });
      }
    }
    this.jobs = jobs;
    this.totalJobs = jobs.length;
    this.done = 0;
    this.current = null;
    this.startedAt = Date.now();
    this.finishedAt = null;
    this.found = 0;
    this.added = 0;
    this.errors = 0;
    this.mature = !!payload.mature;
    this.pages = pages;
    this.sources = payload.sources && payload.sources.length ? payload.sources : undefined;
    this.stopRequested = false;
    this.running = true;
    this.log = [];
    this.logLine(
      `Crawl started — ${queries.length} ${queries.length === 1 ? 'query' : 'queries'} × ${pages} ${pages === 1 ? 'page' : 'pages'} = ${jobs.length} jobs${this.mature ? ' · 18+ sources included' : ''}`,
      'info',
    );
    if (payload.channels?.length) indexStore.markChannels(payload.channels);
    const total = jobs.length;
    void this.runLoop();
    return { ok: true, message: `Crawling ${total} ${total === 1 ? 'job' : 'jobs'}` };
  }

  stop() {
    if (!this.running) return;
    this.stopRequested = true;
    this.logLine('Stopping after the current job…', 'warn');
  }

  private async runLoop() {
    try {
      while (this.jobs.length && !this.stopRequested) {
        const job = this.jobs.shift()!;
        this.current = `${job.label} · page ${job.page}`;
        try {
          const outcomes = await runSources(job.query, job.page, {
            mature: this.mature,
            sourceIds: this.sources,
          });
          const items = interleave(outcomes);
          let added = 0;
          for (const item of items) {
            if (indexStore.add(item, job.query, job.page)) added++;
          }
          this.done++;
          this.found += items.length;
          this.added += added;
          const errs = outcomes.filter((o) => o.error);
          const okSources = outcomes.filter((o) => !o.error && o.items.length > 0).length;
          this.errors += errs.length;
          this.logLine(
            `“${job.query}” p${job.page} → ${items.length} found, +${added} new · ${okSources} ${okSources === 1 ? 'source' : 'sources'}${
              errs.length
                ? ` · ${errs.length} skipped (${errs
                    .slice(0, 2)
                    .map((e) => `${e.label}: ${e.error}`)
                    .join(', ')})`
                : ''
            }`,
            added > 0 ? 'ok' : 'info',
          );
        } catch (err) {
          this.done++;
          this.errors++;
          this.logLine(
            `“${job.query}” p${job.page} failed — ${err instanceof Error ? err.message : 'unknown error'}`,
            'error',
          );
        }
        this.current = null;
        if (this.jobs.length && !this.stopRequested) {
          await new Promise((r) => setTimeout(r, JOB_DELAY_MS));
        }
      }
      this.finishedAt = Date.now();
      const stopped = this.stopRequested;
      this.logLine(
        stopped
          ? `Crawl stopped — ${this.added} new images added before stopping.`
          : `Crawl complete — ${this.found} found, ${this.added} new images indexed from ${this.done} jobs.`,
        stopped ? 'warn' : 'ok',
      );
    } finally {
      this.running = false;
      this.stopRequested = false;
      this.current = null;
      indexStore.flush();
    }
  }
}

export const crawler = new Crawler();
