import { queryTerms, termForms } from './rerank';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { Worker } from 'node:worker_threads';
import { ReaderPool, type CountMethod } from './indexReader';
import { WriterClient } from './indexWriter';
import type {
  ImageQuality,
  IndexSearchResponse,
  IndexStats,
  IndexedImage,
  SourceId,
  WebImage,
} from '../src/types';
import { judge, tagContent, UNRATED_SOURCES, CONTENT_RULES_VERSION, OWN_WARNING_LABELS } from '../src/lib/contentTags';
import { getSourceInfos } from './sources';
import { imageKey, keysOf } from '../src/lib/dedupe';
import { itemBlocked } from './adminSettings';
import { hit, ruleNum } from './rules';
import { categorizeItem, TOPICS } from '../src/lib/categories';
import { itemAi } from './relevance';

export interface SweepState {
  running: boolean;
  startedAt: number;
  finishedAt?: number;
  checked: number;
  total: number;
  /** adult items near minors, deleted */
  removed: number;
  /** newly marked 18+ */
  mature: number;
  /** 18+ marks taken back (unrated sources whose words no longer read as sexual) */
  unmarked: number;
  /** newly given a blur warning */
  warned: number;
  /** blur warnings we gave from words that today's words no longer support */
  unwarned: number;
}

/**
 * Local, persistent index of normalized image metadata, in SQLite.
 *
 * Items arrive from live searches and from the crawlers. Nothing is re-hosted:
 * only metadata, tags and links are stored. Built to hold a million rows:
 *
 *   items      one row per picture, the full record as JSON plus the columns we filter on
 *   fts        FTS5 over title / tags / queries / creator / source / description
 *   item_tags  tag → item, with the quality score so "best of a topic" is an index walk
 *   keys       canonical image keys (same picture under another id or URL)
 *   dh         dHash split in five bands: two hashes within 4 bits share a band
 *   tag_counts kept incrementally so the tag cloud never scans the table
 */

/** Add creative-topic tags ("web design", "typography"…) from the item's own text. */
function withTopics<T extends { title?: string; description?: string; tags?: string[]; via?: string; source?: string; sourceName?: string }>(it: T): T {
  const host = it.source === 'web' ? (it.sourceName || '').toLowerCase() : undefined;
  const topics = categorizeItem(it, host);
  if (!topics.length) return it;
  const tags = it.tags ?? [];
  const add = topics.slice(0, 3).filter((t) => !tags.includes(t));
  return add.length ? { ...it, tags: [...tags, ...add].slice(0, 24) } : it;
}

const MAX_QUERIES = 20_000;
/** Tags that appear on nearly everything and add noise to the tag cloud. */
const IGNORED_TOP_TAGS = new Set(['web crawl']);
export const DERIVED_TAGS = new Set(['4k', '2k', 'full hd', 'hd', 'low-res', 'graphic', 'photo', 'blurry', 'sharp', 'panorama', 'landscape', 'tall', 'portrait', 'square', 'monochrome', 'vivid', 'dark', 'light', 'transparent', 'black', 'white', 'grey', 'brown', 'red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'pink', 'wide', 'high-res']);
/** dHash bands (bit widths add to 64). Five bands: hamming ≤ 4 ⇒ one band is identical. */
const BANDS = [13, 13, 13, 13, 12];

function dataDir(): string {
  return process.env.OPENCHAN_DATA_DIR || path.join(process.cwd(), 'data');
}

function normalizeQueryKey(q: string): string {
  return q.toLowerCase().replace(/\s+/g, ' ').trim();
}

function tokenize(q: string): string[] {
  const all = q
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((t) => t.length > 1)
    .slice(0, 8);
  // "art of the poster": the little words would have to match too
  const content = queryTerms(q);
  return content.length ? content : all;
}

/**
 * One query word as an FTS5 expression: the word and its plural/singular, and
 * for long words a prefix ("brutalist" finds "brutalism") — but never a bare
 * prefix on short words, so "red" doesn't find "Redlands".
 */
const COVER_INDEX = 'CREATE INDEX IF NOT EXISTS items_cover ON items(rid, mature, dupe, ai, qscore, tier, w, h, indexed_at, source)';

/** A reader thread gave up on a query (it was replaced): running it again inline would stall the API. */
const slowReader = (err: unknown) => err instanceof Error && err.message === 'reader timed out';

/** A word in at least this many pictures takes the quick path in search(). */
export const COMMON_DOCS = 40_000;

export function ftsTerm(token: string): string {
  const f = termForms(token.replace(/"/g, ''));
  const parts = f.exact.map((w) => `"${w}"`);
  if (f.prefix) parts.push(`"${f.prefix}"*`);
  return parts.length === 1 ? parts[0] : `(${parts.join(' OR ')})`;
}

function bands(hex: string): number[] {
  let x: bigint;
  try {
    x = BigInt(`0x${hex}`);
  } catch {
    return [];
  }
  const out: number[] = [];
  let shift = 0n;
  for (const w of BANDS) {
    out.push(Number((x >> shift) & ((1n << BigInt(w)) - 1n)));
    shift += BigInt(w);
  }
  return out;
}

export function hamming(a: string, b: string): number {
  let x = BigInt(`0x${a}`) ^ BigInt(`0x${b}`);
  let c = 0;
  while (x) {
    c++;
    x &= x - 1n; // clear the lowest set bit
  }
  return c;
}

/** probe state: 0 = never probed, 1 = probed before AI evidence existed, 2 = done */
function probeState(it: IndexedImage): number {
  return it.quality ? (it.quality.ai ? 2 : 1) : 0;
}

function probeable(it: IndexedImage): number {
  return it.source !== 'upload' && /^https?:/.test(it.fullUrl || it.thumbUrl || '') ? 1 : 0;
}

type Row = { rid: number; data: string };

export interface QueueRow {
  key: string;
  title: string;
  depth: number;
  weight?: number;
}

export interface QueueEntry {
  key: string;
  title: string;
  depth: number;
  weight: number;
  page: number;
}

export interface SearchParams {
  q?: string;
  /** match every word as a prefix (the fallback when the precise words find nothing) */
  prefix?: boolean;
  /** rank every match, not just the text index's best few thousand (see search()) */
  exhaustive?: boolean;
  /** with `any`: only pictures that match some words but not all (the "all" ones were on earlier pages) */
  notAll?: boolean;
  /** (inside search) a common word's title matches ran short: say it anywhere */
  wide?: boolean;
  mature?: boolean;
  source?: string;
  /** any of these sources (the search filter "From") */
  sources?: string[];
  tag?: string;
  query?: string;
  orientation?: 'landscape' | 'portrait' | 'square';
  minDim?: number;
  minQuality?: number;
  tier?: string;
  includeDupes?: boolean;
  /** hide items whose own file carried AI-generation evidence */
  hideAi?: boolean;
  /** every one of these tags is required (colour, "photo"/"graphic"…) */
  allTags?: string[];
  /** only the best matches at hand: no counting, no second look when they're few (server/similar.ts) */
  quick?: boolean;
  /** match any word instead of all of them */
  any?: boolean;
  /** ranked a little higher when the item carries this tag (e.g. the same dominant colour) */
  boostTag?: string;
  sort?: 'relevance' | 'newest' | 'largest' | 'quality';
  limit?: number;
  offset?: number;
}

export class IndexStore {
  private db: DatabaseSync | null = null;
  private file: string | null;
  private stmts = new Map<string, StatementSync>();
  private dedupedOnLoad = 0;
  private statsCache: { at: number; stats: IndexStats } | null = null;
  private countCache: { at: number; n: number } | null = null;

  /** `file` = path of the SQLite database, or ':memory:' for tests. */
  private readOnly: boolean;
  private readers: ReaderPool | null = null;

  /** the writer thread's own connection: writes, but no schema work and no threads of its own */
  private writerConn: boolean;
  private writer: WriterClient | null = null;

  /**
   * `readOnly`: a reader thread's connection (no schema work, no writes, no threads of its own).
   * `writer`: the writer thread's connection.
   */
  constructor(file?: string, opts: { readOnly?: boolean; readers?: number; writer?: boolean } = {}) {
    this.file = file ?? null;
    this.readOnly = !!opts.readOnly;
    this.writerConn = !!opts.writer;
    this.readerCount = opts.readers ?? 3;
  }
  private readerCount: number;

  private get dbFile() {
    return this.file ?? path.join(dataDir(), 'index.db');
  }

  /** The Rules limit this index keeps to: the 18+ index has its own. */
  get capRule(): 'index-cap' | 'adult-cap' {
    return /index-adult/.test(path.basename(this.dbFile)) ? 'adult-cap' : 'index-cap';
  }

  ensureLoaded(): DatabaseSync {
    if (this.db) return this.db;
    const file = this.dbFile;
    if (this.readOnly) {
      const ro = new DatabaseSync(file, { readOnly: true });
      // a big page cache of its own and no mmap: on production the files sit on virtiofs, whose
      // pages the guest kernel hardly keeps (under 1 GB cached with 10 GB free), so mmap reads
      // went back to the host page by page; SQLite's own cache keeps the text index's hot pages
      const cacheKb = Number(process.env.OPENCHAN_READER_CACHE_MB || 768) * 1024;
      ro.exec(`PRAGMA cache_size = -${cacheKb}; PRAGMA mmap_size = 0; PRAGMA temp_store = MEMORY; PRAGMA busy_timeout = 2000;`);
      this.db = ro;
      return ro;
    }
    if (this.writerConn) {
      const wdb = new DatabaseSync(file);
      // the API process made the schema and runs the checkpoints; this side only writes rows
      wdb.exec(
        'PRAGMA synchronous = NORMAL; PRAGMA temp_store = MEMORY; PRAGMA cache_size = -65536; PRAGMA mmap_size = 2147418112; PRAGMA busy_timeout = 10000; PRAGMA wal_autocheckpoint = 0;',
      );
      this.db = wdb;
      return wdb;
    }
    if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
    const db = new DatabaseSync(file);
    this.db = db;
    db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA temp_store = MEMORY;
      PRAGMA cache_size = -131072;
      PRAGMA mmap_size = 2147418112;
      PRAGMA busy_timeout = 3000;
      PRAGMA journal_size_limit = 134217728;
      CREATE TABLE IF NOT EXISTS items (
        rid INTEGER PRIMARY KEY,
        id TEXT NOT NULL UNIQUE,
        data TEXT NOT NULL,
        source TEXT NOT NULL,
        mature INTEGER NOT NULL DEFAULT 0,
        dupe INTEGER NOT NULL DEFAULT 0,
        ai INTEGER NOT NULL DEFAULT 0,
        qscore REAL,
        tier TEXT,
        w INTEGER NOT NULL DEFAULT 0,
        h INTEGER NOT NULL DEFAULT 0,
        indexed_at INTEGER NOT NULL,
        probe INTEGER NOT NULL DEFAULT 0,
        probeable INTEGER NOT NULL DEFAULT 1,
        failed_at INTEGER,
        prio INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS items_indexed ON items(indexed_at);
      CREATE INDEX IF NOT EXISTS items_quality ON items(qscore);
      CREATE INDEX IF NOT EXISTS items_source ON items(source, indexed_at);
      CREATE INDEX IF NOT EXISTS items_probe ON items(probe, probeable, prio, rid);
      -- per-source probe queue: lets the quality worker draw from every source at once
      CREATE INDEX IF NOT EXISTS items_probe_src ON items(source, probe, probeable, prio, rid);
      -- narrow copy of the status columns: counting 2M rows reads this, not the wide rows
      CREATE INDEX IF NOT EXISTS items_stats ON items(probe, failed_at, dupe, ai, tier);
      CREATE VIRTUAL TABLE IF NOT EXISTS fts USING fts5(
        title, tags, queries, creator, source, description,
        content='', contentless_delete=1, tokenize='unicode61 remove_diacritics 2'
      );
      CREATE TABLE IF NOT EXISTS item_tags (
        tag TEXT NOT NULL, q REAL NOT NULL DEFAULT -1, rid INTEGER NOT NULL,
        PRIMARY KEY (tag, rid)
      ) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS item_tags_q ON item_tags(tag, q DESC);
      CREATE INDEX IF NOT EXISTS item_tags_rid ON item_tags(rid);
      CREATE TABLE IF NOT EXISTS tag_counts (tag TEXT PRIMARY KEY, n INTEGER NOT NULL) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS item_queries (qkey TEXT NOT NULL, rid INTEGER NOT NULL, PRIMARY KEY (qkey, rid)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS keys (k TEXT PRIMARY KEY, rid INTEGER NOT NULL) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS keys_rid ON keys(rid);
      CREATE TABLE IF NOT EXISTS dh (band INTEGER NOT NULL, val INTEGER NOT NULL, rid INTEGER NOT NULL, PRIMARY KEY (band, val, rid)) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS dh_rid ON dh(rid);
      CREATE INDEX IF NOT EXISTS item_queries_rid ON item_queries(rid);
      CREATE TABLE IF NOT EXISTS queries (qkey TEXT PRIMARY KEY, query TEXT NOT NULL, count INTEGER NOT NULL, page_mask INTEGER NOT NULL, at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS queries_at ON queries(at);
      CREATE TABLE IF NOT EXISTS channels (id TEXT PRIMARY KEY) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS crawl_queue (
        src TEXT NOT NULL, key TEXT NOT NULL, title TEXT NOT NULL, depth INTEGER NOT NULL,
        weight INTEGER NOT NULL DEFAULT 0, state INTEGER NOT NULL DEFAULT 0, page INTEGER NOT NULL DEFAULT 1,
        PRIMARY KEY (src, key)
      ) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS crawl_queue_next ON crawl_queue (src, state, depth, weight DESC);
      CREATE VIRTUAL TABLE IF NOT EXISTS fts_v USING fts5vocab(fts, 'row');
    `);
    // everything a search filters and orders by, without the 4 KB record: the record's columns
    // after `data` sit on its overflow pages, so a filter on mature or dupe read the whole picture
    // record for every candidate (thousands of random reads a search). Built here while the index
    // is small; a big existing one is given it out of band (the build reads every record and holds
    // writes meanwhile: docs/server.md)
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'items_cover'").get()) {
      const n = (db.prepare('SELECT count(*) AS n FROM (SELECT 1 FROM items LIMIT 200001)').get() as { n: number }).n;
      if (n <= 200_000) db.exec(COVER_INDEX);
      else console.error('[index] no items_cover index on a big index: searches read whole records until it is built');
    }
    if (file !== ':memory:') this.importLegacyJson();
    if (file !== ':memory:' && process.env.OPENCHAN_CHECKPOINTER !== '0') this.startCheckpointer(file);
    if (file !== ':memory:' && this.readerCount > 0 && process.env.OPENCHAN_READERS !== '0') {
      this.readers = new ReaderPool(file, this.readerCount);
      this.readers.warm();
    }
    if (file !== ':memory:' && process.env.OPENCHAN_WRITER !== '0') {
      // the thread's own count (it tracks its inserts and prunes) replaces ours
      this.writer = new WriterClient(file, (n) => (this.countCache = { at: Date.now(), n }));
      this.writer.start();
    }
    if (!this.getMeta('prioTopics1')) {
      // one-time: unprobed pictures that belong to a feed topic get probed before the long tail
      const ids = TOPICS.map((t) => t.id);
      db.prepare(
        `UPDATE items SET prio = max(prio, 1) WHERE probe = 0 AND rid IN (SELECT rid FROM item_tags WHERE tag IN (${ids.map(() => '?').join(',')}))`,
      ).run(...ids);
      this.setMeta('prioTopics1', Date.now());
    }
    return db;
  }

  private checkpointer: Worker | null = null;

  /**
   * Start the write-ahead log over when it has grown past `limit` bytes. Called on the
   * writer thread, between its jobs: the checkpoint thread's PASSIVE copies everything
   * back but can't reset the log while a writer is always busy (it grew to 4 GB with the
   * crawls running, and every read and write slowed down). The writer itself holding the
   * lock, the reset only has to wait for the searches running at that moment.
   */
  truncateWalIfBig(limit = 256 * 1024 * 1024): { before: number; after: number; ms: number } | null {
    if (!this.file || this.file === ':memory:') return null;
    let before = 0;
    try {
      before = fs.statSync(`${this.file}-wal`).size;
    } catch {
      return null;
    }
    if (before < limit) return null;
    const t0 = performance.now();
    const db = this.ensureLoaded();
    try {
      // it holds the write lock while it waits for reads to end: behind a long count that was 13 s,
      // and the API's own small writes waited too. So it gives up soon, unless the log is huge
      db.exec(`PRAGMA busy_timeout = ${before > 1.5 * 1024 ** 3 ? 10_000 : 1500}`);
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    } catch {
      /* busy: next time */
    } finally {
      db.exec('PRAGMA busy_timeout = 10000');
    }
    let after = before;
    try {
      after = fs.statSync(`${this.file}-wal`).size;
    } catch {
      after = 0;
    }
    return { before, after, ms: Math.round(performance.now() - t0) };
  }

  /**
   * Copies the write-ahead log back into the database on a thread of its own. SQLite
   * otherwise does it inside whichever COMMIT crosses 1000 pages, on the main thread:
   * random writes into a 17 GB file, while searches wait behind it.
   */
  private startCheckpointer(file: string) {
    const db = this.db!;
    try {
      const w = new Worker(
        `const { DatabaseSync } = require('node:sqlite');
         const { workerData } = require('node:worker_threads');
         const db = new DatabaseSync(workerData.file);
         db.exec('PRAGMA busy_timeout = 5000');
         setInterval(() => { try { db.exec('PRAGMA wal_checkpoint(PASSIVE)'); } catch {} }, 4000);`,
        { eval: true, workerData: { file } },
      );
      w.unref();
      const fallback = () => {
        if (this.checkpointer !== w) return;
        this.checkpointer = null;
        try {
          if (this.db === db) db.exec('PRAGMA wal_autocheckpoint = 1000');
        } catch {
          /* closed */
        }
      };
      w.on('error', (err) => {
        console.error('[index] checkpoint thread failed; checkpointing inline again', err);
        fallback();
      });
      w.on('exit', fallback);
      db.exec('PRAGMA wal_autocheckpoint = 0');
      this.checkpointer = w;
    } catch (err) {
      console.error('[index] no checkpoint thread', err);
    }
  }

  private st(sql: string): StatementSync {
    let s = this.stmts.get(sql);
    if (!s) {
      s = this.ensureLoaded().prepare(sql);
      this.stmts.set(sql, s);
    }
    return s;
  }

  /** Run several writes in one transaction (much faster for bulk adds). */
  transaction<T>(fn: () => T): T {
    const db = this.ensureLoaded();
    if (db.isTransaction) return fn();
    // IMMEDIATE: take the write lock up front (waiting for the writer thread if it holds it).
    // A deferred BEGIN that reads first fails outright when the other side wrote meanwhile.
    db.exec('BEGIN IMMEDIATE');
    try {
      const out = fn();
      db.exec('COMMIT');
      return out;
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  /* ---------------- meta (crawler cursors etc.) ---------------- */

  getMeta<T>(k: string): T | undefined {
    const noted = this.notes.get(k);
    const row = noted !== undefined ? { v: noted } : (this.st('SELECT v FROM meta WHERE k = ?').get(k) as { v: string } | undefined);
    if (!row) return undefined;
    try {
      return JSON.parse(row.v) as T;
    } catch {
      return undefined;
    }
  }

  setMeta(k: string, v: unknown) {
    this.lenient(() => this.st('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(k, JSON.stringify(v)));
  }

  /**
   * A crawl cursor, written after every request: if the writer thread holds the database
   * it's skipped at once (the next request writes it again) instead of holding the API's
   * thread for the full busy wait. Dozens of lanes waiting up to 3 s each stalled every search.
   */
  noteMeta(k: string, v: unknown) {
    // kept here and written together every few seconds: one short write instead of one per request
    this.notes.set(k, JSON.stringify(v));
    this.noteTimer ??= setTimeout(() => this.flushNotes(), 5000);
    this.noteTimer.unref?.();
  }
  private notes = new Map<string, string>();
  private noteTimer: ReturnType<typeof setTimeout> | undefined;
  flushNotes() {
    this.noteTimer = undefined;
    if (!this.notes.size) return;
    const batch = [...this.notes];
    this.notes.clear();
    let ok = false;
    this.lenient(() => {
      this.transaction(() => {
        const st = this.st('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v');
        for (const [k, v] of batch) st.run(k, v);
      });
      ok = true;
    }, true);
    // busy: kept for the next round (unless a newer value came meanwhile)
    if (!ok) {
      for (const [k, v] of batch) if (!this.notes.has(k)) this.notes.set(k, v);
      this.noteTimer = setTimeout(() => this.flushNotes(), 5000);
      this.noteTimer.unref?.();
    }
  }

  /**
   * Bookkeeping writes (crawl cursors, queue positions) that the next round writes again
   * anyway: if the writer thread holds the database past the wait, skip it rather than
   * throw into a crawl lane and stop it.
   */
  private lenient(fn: () => void, quick = false) {
    const db = quick && !this.writerConn && !this.readOnly ? this.db : null;
    db?.exec('PRAGMA busy_timeout = 25');
    try {
      fn();
    } catch (err) {
      if ((err as { errcode?: number }).errcode !== 5) throw err;
      if (!quick) console.error('[index] busy, bookkeeping write skipped');
    } finally {
      db?.exec('PRAGMA busy_timeout = 3000');
    }
  }

  /* ---------------- crawl queue (graph crawlers such as Are.na channels) ---------------- */

  /** Add places to visit; ones already queued (or visited) are left alone. Returns how many were new. */
  queuePush(src: string, rows: QueueRow[]): number {
    let added = 0;
    const ins = this.st(
      'INSERT OR IGNORE INTO crawl_queue (src, key, title, depth, weight) VALUES (?, ?, ?, ?, ?)',
    );
    this.transaction(() => {
      for (const r of rows) added += Number(ins.run(src, r.key, r.title, r.depth, Math.round(r.weight ?? 0)).changes);
    });
    return added;
  }

  /** The next unvisited place: shallowest first, then the biggest. */
  queueNext(src: string): QueueEntry | undefined {
    return this.st(
      'SELECT key, title, depth, weight, page FROM crawl_queue WHERE src = ? AND state = 0 ORDER BY depth, weight DESC LIMIT 1',
    ).get(src) as QueueEntry | undefined;
  }

  queueUpdate(src: string, key: string, page: number, done: boolean) {
    this.lenient(() => this.st('UPDATE crawl_queue SET page = ?, state = ? WHERE src = ? AND key = ?').run(page, done ? 1 : 0, src, key), true);
  }

  queueCounts(src: string): { todo: number; done: number } {
    const rows = this.st('SELECT state, count(*) AS n FROM crawl_queue WHERE src = ? GROUP BY state').all(src) as {
      state: number;
      n: number;
    }[];
    return {
      todo: rows.find((r) => r.state === 0)?.n ?? 0,
      done: rows.find((r) => r.state === 1)?.n ?? 0,
    };
  }

  /* ---------------- one-time import of data/index.json ---------------- */

  private importLegacyJson() {
    const legacy = path.join(path.dirname(this.dbFile), 'index.json');
    if (!fs.existsSync(legacy) || this.getMeta('legacyImported')) return;
    try {
      const raw = JSON.parse(fs.readFileSync(legacy, 'utf8')) as {
        items?: IndexedImage[];
        queries?: { query: string; count: number; pageMask: number; at: number }[];
        crawledChannels?: string[];
      };
      this.transaction(() => {
        for (const it of raw.items ?? []) {
          if (!it || typeof it.id !== 'string' || !it.thumbUrl) continue;
          if (!this.insertImported(it)) this.dedupedOnLoad++;
        }
        for (const q of raw.queries ?? []) {
          if (q && typeof q.query === 'string') {
            this.st('INSERT OR REPLACE INTO queries (qkey, query, count, page_mask, at) VALUES (?, ?, ?, ?, ?)').run(
              normalizeQueryKey(q.query), q.query, Number(q.count) || 0, Number(q.pageMask) || 0, Number(q.at) || Date.now(),
            );
          }
        }
        for (const c of raw.crawledChannels ?? []) if (typeof c === 'string') this.st('INSERT OR IGNORE INTO channels (id) VALUES (?)').run(c);
        this.setMeta('legacyImported', Date.now());
      });
      fs.renameSync(legacy, `${legacy}.imported`);
    } catch {
      // unreadable legacy file: leave it alone, start from the database
    }
  }

  /** Import keeps the stored record (quality, dupe links) as it was. */
  private insertImported(raw: IndexedImage): boolean {
    const t = tagContent(withTopics({ ...raw, queries: Array.isArray(raw.queries) ? raw.queries : [] }));
    if (t.forbidden) return (hit('minors'), false);
    const it = t.item;
    if (this.ridOf(it.id) !== undefined) return false;
    const dup = this.findByKeys(it);
    if (dup) {
      this.mergeInto(dup, it);
      return false;
    }
    this.insert(it);
    if (it.quality?.dhash) this.indexHash(this.ridOf(it.id)!, it.quality.dhash);
    return true;
  }

  /* ---------------- row helpers ---------------- */

  private ridOf(id: string): number | undefined {
    const r = this.st('SELECT rid FROM items WHERE id = ?').get(id) as { rid: number } | undefined;
    return r?.rid;
  }

  private load(rid: number): IndexedImage | undefined {
    const r = this.st('SELECT data FROM items WHERE rid = ?').get(rid) as { data: string } | undefined;
    return r ? (JSON.parse(r.data) as IndexedImage) : undefined;
  }

  get(id: string): IndexedImage | undefined {
    const r = this.st('SELECT data FROM items WHERE id = ?').get(id) as { data: string } | undefined;
    return r ? (JSON.parse(r.data) as IndexedImage) : undefined;
  }

  private ftsRow(it: IndexedImage): string[] {
    return [
      it.title || '',
      (it.tags ?? []).join(' · '),
      (it.queries ?? []).join(' · '),
      it.creator || '',
      it.sourceName || '',
      (it.description || '').slice(0, 600),
    ];
  }

  private insert(it: IndexedImage): number {
    const q = it.quality;
    const res = this.st(
      `INSERT INTO items (id, data, source, mature, dupe, ai, qscore, tier, w, h, indexed_at, probe, probeable, failed_at, prio)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      it.id, JSON.stringify(it), it.source, it.mature ? 1 : 0, it.dupeOf ? 1 : 0, aiFlag(it),
      q ? q.score : null, q ? q.tier : null, Number(it.width) || 0, Number(it.height) || 0,
      it.indexedAt || Date.now(), probeState(it), probeable(it), it.probeFailedAt ?? null,
      (it.tags ?? []).some((t) => TOPIC_ID_SET.has(t)) ? 1 : 0,
    );
    const rid = Number(res.lastInsertRowid);
    this.st('INSERT INTO fts (rowid, title, tags, queries, creator, source, description) VALUES (?, ?, ?, ?, ?, ?, ?)').run(rid, ...this.ftsRow(it));
    this.setTags(rid, [], it.tags ?? [], q?.score ?? -1);
    for (const qq of it.queries ?? []) this.st('INSERT OR IGNORE INTO item_queries (qkey, rid) VALUES (?, ?)').run(normalizeQueryKey(qq), rid);
    for (const k of keysOf(it)) this.st('INSERT OR IGNORE INTO keys (k, rid) VALUES (?, ?)').run(k, rid);
    // kept in step instead of re-counted: count(*) over millions of rows took ~100 ms, and
    // the bulk crawl asks after every batch
    if (this.countCache) this.countCache.n++;
    return rid;
  }

  /** Rewrite a stored item (JSON, filter columns, FTS row, tags). */
  private update(rid: number, before: IndexedImage, it: IndexedImage) {
    const q = it.quality;
    this.st(
      `UPDATE items SET data = ?, mature = ?, dupe = ?, ai = ?, qscore = ?, tier = ?, w = ?, h = ?, probe = ?, probeable = ?, failed_at = ? WHERE rid = ?`,
    ).run(
      JSON.stringify(it), it.mature ? 1 : 0, it.dupeOf ? 1 : 0, aiFlag(it), q ? q.score : null, q ? q.tier : null,
      Number(it.width) || 0, Number(it.height) || 0, probeState(it), probeable(it), it.probeFailedAt ?? null, rid,
    );
    const a = this.ftsRow(before);
    const b = this.ftsRow(it);
    if (a.some((v, i) => v !== b[i])) {
      this.st('DELETE FROM fts WHERE rowid = ?').run(rid);
      this.st('INSERT INTO fts (rowid, title, tags, queries, creator, source, description) VALUES (?, ?, ?, ?, ?, ?, ?)').run(rid, ...b);
    }
    const qBefore = before.quality?.score ?? -1;
    const qAfter = q?.score ?? -1;
    this.setTags(rid, before.tags ?? [], it.tags ?? [], qAfter, qBefore !== qAfter);
    const now = new Set((it.queries ?? []).map(normalizeQueryKey));
    for (const k of now) this.st('INSERT OR IGNORE INTO item_queries (qkey, rid) VALUES (?, ?)').run(k, rid);
    // the searches it no longer lists (it keeps its last ten) go too: a source's default results
    // came back for 30,000 crawl terms, and removing one of those pictures rewrote 100 MB
    for (const qq of before.queries ?? []) {
      const k = normalizeQueryKey(qq);
      if (!now.has(k)) this.st('DELETE FROM item_queries WHERE qkey = ? AND rid = ?').run(k, rid);
    }
  }

  private setTags(rid: number, before: string[], after: string[], q: number, rescore = false) {
    const a = new Set(before.map((t) => t.toLowerCase()));
    const b = new Set(after.map((t) => t.toLowerCase()));
    for (const t of a) {
      if (b.has(t)) continue;
      this.st('DELETE FROM item_tags WHERE tag = ? AND rid = ?').run(t, rid);
      this.st('UPDATE tag_counts SET n = n - 1 WHERE tag = ?').run(t);
    }
    for (const t of b) {
      if (a.has(t)) {
        if (rescore) this.st('UPDATE item_tags SET q = ? WHERE tag = ? AND rid = ?').run(q, t, rid);
        continue;
      }
      this.st('INSERT OR IGNORE INTO item_tags (tag, q, rid) VALUES (?, ?, ?)').run(t, q, rid);
      this.st('INSERT INTO tag_counts (tag, n) VALUES (?, 1) ON CONFLICT(tag) DO UPDATE SET n = n + 1').run(t);
    }
  }

  private remove(rid: number) {
    const it = this.load(rid);
    if (!it) return;
    this.setTags(rid, it.tags ?? [], [], -1);
    this.st('DELETE FROM fts WHERE rowid = ?').run(rid);
    this.st('DELETE FROM item_queries WHERE rid = ?').run(rid);
    this.st('DELETE FROM keys WHERE rid = ?').run(rid);
    this.st('DELETE FROM dh WHERE rid = ?').run(rid);
    this.st('DELETE FROM items WHERE rid = ?').run(rid);
    if (this.countCache) this.countCache.n--;
  }

  private findByKeys(item: { originalUrl?: string; fullUrl?: string; thumbUrl?: string }): { rid: number; item: IndexedImage } | undefined {
    for (const k of keysOf(item)) {
      const r = this.st('SELECT rid FROM keys WHERE k = ?').get(k) as { rid: number } | undefined;
      const hit = r ? this.load(r.rid) : undefined;
      if (r && hit) return { rid: r.rid, item: hit };
    }
    return undefined;
  }

  /** Fold a duplicate's queries/metadata into the copy we keep. */
  private mergeInto(keep: { rid: number; item: IndexedImage }, dup: { queries?: string[]; tags?: string[]; width?: number; height?: number; description?: string; mature?: boolean }) {
    const before = keep.item;
    const next: IndexedImage = { ...before, queries: [...(before.queries ?? [])] };
    for (const q of dup.queries ?? []) if (!next.queries.some((x) => x.toLowerCase() === q.toLowerCase())) next.queries.push(q);
    next.queries = next.queries.slice(-10);
    if (!next.description && dup.description) next.description = dup.description;
    if ((!next.width || (dup.width ?? 0) > next.width) && dup.width && dup.height && !next.quality) {
      next.width = dup.width;
      next.height = dup.height;
    }
    if (dup.mature) next.mature = true;
    // the merged text can change the verdict (a description arrives, a copy was rated)
    const t = tagContent(next);
    if (t.forbidden) {
      hit('minors');
      this.remove(keep.rid);
      return;
    }
    if (JSON.stringify(t.item) !== JSON.stringify(before)) this.update(keep.rid, before, t.item);
  }

  private indexHash(rid: number, hex: string) {
    bands(hex).forEach((v, band) => this.st('INSERT OR IGNORE INTO dh (band, val, rid) VALUES (?, ?, ?)').run(band, v, rid));
  }

  /* ---------------- public API ---------------- */

  /**
   * Re-judge every stored picture with today's rules (contentTags.ts), a slice
   * at a time so searches never wait: drops adult items near minors, marks
   * newly recognised 18+ items, adds blur warnings. For sources that never
   * rate their own pictures (museums, archives), an 18+ mark that came only
   * from our words is also taken back when the words no longer say so.
   */
  /**
   * Judge every stored picture again (server/contentSweep.ts). Reading a 25 GB table
   * is disk work: on the writer thread when there is one, a batch at a time between
   * its other jobs, so the API's thread never waits on it.
   */
  async sweep(opts: { unmark?: boolean; resume?: boolean; onProgress?: (s: SweepState) => void } = {}): Promise<SweepState> {
    this.ensureLoaded();
    if (this.writer) {
      const st0: SweepState = { running: true, startedAt: Date.now(), checked: 0, total: this.size, removed: 0, mature: 0, unmarked: 0, warned: 0, unwarned: 0 };
      this.sweepState = st0;
      try {
        const st = await this.writer.run<SweepState>('sweep', { unmark: opts.unmark, resume: opts.resume }, (p) => {
          this.sweepState = p as SweepState;
          opts.onProgress?.(p as SweepState);
        });
        this.sweepState = st;
        this.statsCache = null;
        return st;
      } catch (err) {
        console.error('[index] writer sweep failed, sweeping here:', err instanceof Error ? err.message : err);
      }
    }
    const st: SweepState = { running: true, startedAt: Date.now(), checked: 0, total: this.size, removed: 0, mature: 0, unmarked: 0, warned: 0, unwarned: 0 };
    this.sweepState = st;
    let after = 0;
    try {
      for (;;) {
        const next = this.sweepBatch(after, st, opts);
        if (next === null) break;
        after = next;
        opts.onProgress?.(st);
        await new Promise<void>((r) => setTimeout(r, 15));
      }
    } finally {
      this.finishSweep(st);
    }
    return st;
  }

  /** One batch of the sweep, from just past `after`: the last rid it read, or null at the end. */
  sweepBatch(after: number, st: SweepState, opts: { unmark?: boolean } = {}): number | null {
    const rows = this.st('SELECT rid, data FROM items WHERE rid > ? ORDER BY rid LIMIT 200').all(after) as Row[];
    if (!rows.length) return null;
    this.transaction(() => {
      for (const r of rows) {
        after = r.rid;
        st.checked++;
        const it = JSON.parse(r.data) as IndexedImage;
        let next: IndexedImage = it;
        let forbidden = false;
        // warnings stored before they were marked as ours: our labels, or a source that never warns
        if (it.warning && !it.warnedByWords && (UNRATED_SOURCES.has(it.source) || OWN_WARNING_LABELS.has(it.warning))) next = { ...it, warnedByWords: true };
        if (opts.unmark !== false && it.mature && UNRATED_SOURCES.has(it.source)) {
          // our own earlier verdict: judge afresh
          const fresh = judge({ ...next, mature: undefined, tags: (it.tags ?? []).filter((t) => t !== 'nsfw' && t !== 'adult') });
          forbidden = fresh.forbidden;
          if (!fresh.mature && !forbidden) {
            next = { ...next, mature: undefined, tags: (it.tags ?? []).filter((t) => t !== 'nsfw' && t !== 'adult') };
            st.unmarked++;
          }
        }
        const t = tagContent(next);
        if (forbidden || t.forbidden) {
          this.remove(r.rid);
          st.removed++;
          continue;
        }
        if (t.item.mature && !it.mature) st.mature++;
        if (t.item.warning && !it.warning) st.warned++;
        if (!t.item.warning && it.warning) st.unwarned++;
        if (t.item !== it) this.update(r.rid, it, t.item);
      }
    });
    return after;
  }

  finishSweep(st: SweepState) {
    st.running = false;
    st.finishedAt = Date.now();
    this.statsCache = null;
    if (st.removed) hit('minors', st.removed);
    if (st.warned) hit('graphic-words', st.warned);
    this.setMeta('contentSweep', { ...st, version: CONTENT_RULES_VERSION });
  }

  sweepState: SweepState | null = null;

  /** The last finished sweep (kept in the database). */
  lastSweep(): (SweepState & { version?: number }) | undefined {
    return this.getMeta('contentSweep');
  }

  /** Add or merge a web image into the index. Returns true when it was new. */
  add(item: WebImage, query: string, page = 1): boolean {
    this.ensureLoaded();
    if (!item || typeof item.id !== 'string' || !item.thumbUrl) return false;
    // taken down: never (re)indexed; adult material near minors: never, in any index
    if (itemBlocked(item)) return false;
    const q = query.trim();
    {
      // judged with the search that found it: adult results of a search near minors never stay
      const t = tagContent({ ...item, queries: q ? [q] : [] });
      if (t.forbidden) {
        hit('minors');
        return false;
      }
      if (t.changed) item = { ...item, mature: t.item.mature, tags: t.item.tags, warning: t.item.warning, warnedByWords: t.item.warnedByWords };
    }
    return this.transaction(() => {
      const rid = this.ridOf(item.id);
      if (rid === undefined) {
        // the same picture under another id (other source, size variant, federated copy)
        const dup = this.findByKeys(item);
        if (dup) {
          this.mergeInto(dup, { ...item, queries: q ? [q] : [] });
          return false;
        }
        // past the cap the oldest go, a few hundred at a time (never one long stall)
        const cap = ruleNum(this.capRule);
        if (this.size > cap) {
          const n = Math.min(this.size - cap + 20, 300);
          this.pruneOldest(n);
          hit(this.capRule, n);
        }
        const entry: IndexedImage = {
          ...withTopics(item),
          indexed: true,
          mature: item.mature === true ? true : undefined,
          queries: q ? [q] : [],
          indexedAt: Date.now(),
        };
        this.insert(entry);
        if (q) this.touchQuery(q, 1, page);
        return true;
      }
      const existing = this.load(rid)!;
      const next: IndexedImage = { ...existing, queries: [...(existing.queries ?? [])] };
      let changed = false;
      if (q && !next.queries.some((x) => x.toLowerCase() === q.toLowerCase())) {
        next.queries = [...next.queries, q].slice(-10);
        changed = true;
      }
      if (item.mature && !next.mature) {
        next.mature = true;
        changed = true;
      }
      if (!next.description && item.description) {
        next.description = item.description;
        changed = true;
      }
      if ((!next.tags || next.tags.length === 0) && item.tags?.length) {
        next.tags = item.tags;
        changed = true;
      }
      if (!next.width && item.width) {
        next.width = item.width;
        next.height = item.height;
        changed = true;
      }
      if (item.warning && (!next.warning || (next.warnedByWords && !item.warnedByWords))) {
        // a poster's or labeller's warning replaces one we read from words
        next.warning = item.warning;
        next.warnedByWords = item.warnedByWords;
        changed = true;
      }
      if (changed) {
        const t = tagContent(next);
        if (t.forbidden) {
          hit('minors');
          this.remove(rid);
          return false;
        }
        this.update(rid, existing, t.item);
        this.touchQuery(q, 0, page);
      }
      return false;
    });
  }

  private touchQuery(query: string, added: number, page: number) {
    const trimmed = query.trim();
    if (!trimmed) return;
    const pageBit = 1 << Math.min(Math.max(page - 1, 0), 29);
    const res = this.st('UPDATE queries SET count = count + ?, page_mask = page_mask | ?, at = ?, query = ? WHERE qkey = ?').run(
      added, pageBit, Date.now(), trimmed, normalizeQueryKey(trimmed),
    );
    if (Number(res.changes) > 0) return;
    this.st('INSERT INTO queries (qkey, query, count, page_mask, at) VALUES (?, ?, ?, ?, ?)').run(
      normalizeQueryKey(trimmed), trimmed, added, pageBit, Date.now(),
    );
    if (Math.random() < 0.01) {
      this.st('DELETE FROM queries WHERE qkey IN (SELECT qkey FROM queries ORDER BY at DESC LIMIT -1 OFFSET ?)').run(MAX_QUERIES);
    }
  }

  /**
   * Room for new pictures: from the oldest stretch of the index the weakest go first (copies, then
   * poor ones), so a full index gets better as it renews instead of only younger.
   */
  private pruneOldest(count: number) {
    const cover = this.hasCover() ? 'INDEXED BY items_cover' : '';
    const rows = this.st(
      `SELECT i.rid AS rid FROM (SELECT rid FROM items ORDER BY indexed_at LIMIT ?) o CROSS JOIN items i ${cover} ON i.rid = o.rid
       ORDER BY i.dupe DESC, coalesce(i.qscore, 55), i.rid LIMIT ?`,
    ).all(count * 6, count) as { rid: number }[];
    for (const r of rows) this.remove(r.rid);
  }

  dedupeStats() {
    return { keys: this.counted('keys', 'countKeys', () => this.countKeys(), 0), collapsedOnLoad: this.dedupedOnLoad };
  }
  countKeys(): number {
    this.ensureLoaded();
    return (this.st('SELECT count(*) AS n FROM keys').get() as { n: number }).n;
  }

  private counts = new Map<string, { at: number; value: unknown; busy?: boolean }>();
  /**
   * A count over the whole index for the status pages: the last one at once (`none` until there
   * is one), a new one worked out on a thread of its own when it's over five minutes old.
   */
  private counted<T>(key: string, method: CountMethod, here: () => T, none: T): T {
    this.ensureLoaded();
    const had = this.counts.get(key);
    if (had && (had.busy || Date.now() - had.at < 300_000)) return had.value as T;
    // a small index, or a thread's own copy: simply counted
    if (!this.readers) {
      const value = here();
      this.counts.set(key, { at: Date.now(), value });
      return value;
    }
    const entry = { at: had?.at ?? 0, value: had?.value ?? none, busy: true };
    this.counts.set(key, entry);
    void this.readers.count<T>(method).then(
      (value) => this.counts.set(key, { at: Date.now(), value }),
      () => this.counts.set(key, { ...entry, at: Date.now() - 240_000, busy: false }),
    );
    return entry.value as T;
  }

  markChannels(ids: string[]) {
    this.ensureLoaded();
    for (const id of ids) this.st('INSERT OR IGNORE INTO channels (id) VALUES (?)').run(id);
  }

  /** Iterate every item in insertion order (for backups/streams). */
  *iterate(batch = 1000): Generator<IndexedImage> {
    let after = 0;
    for (;;) {
      const rows = this.st('SELECT rid, data FROM items WHERE rid > ? ORDER BY rid LIMIT ?').all(after, batch) as Row[];
      if (!rows.length) return;
      for (const r of rows) {
        after = r.rid;
        yield JSON.parse(r.data) as IndexedImage;
      }
    }
  }

  /** Plain snapshot of the queries/channels; items are streamed separately (see iterate). */
  exportSnapshot(maxItems = 50_000): {
    version: number;
    savedAt: number;
    items: IndexedImage[];
    queries: { query: string; count: number; pageMask: number; at: number }[];
    crawledChannels: string[];
    truncated: boolean;
  } {
    this.ensureLoaded();
    const items: IndexedImage[] = [];
    for (const it of this.iterate()) {
      if (items.length >= maxItems) break;
      items.push(it);
    }
    return {
      version: 2,
      savedAt: Date.now(),
      items,
      queries: (this.st('SELECT query, count, page_mask AS pageMask, at FROM queries').all() as { query: string; count: number; pageMask: number; at: number }[]).map((q) => ({ ...q })),
      crawledChannels: (this.st('SELECT id FROM channels').all() as { id: string }[]).map((r) => r.id),
      truncated: this.size > items.length,
    };
  }

  get size(): number {
    this.ensureLoaded();
    const now = Date.now();
    // inserts and deletes keep the count current; a recount now and then catches rolled-back batches
    if (this.countCache && now - this.countCache.at < 10 * 60_000) return this.countCache.n;
    const n = (this.st('SELECT count(*) AS n FROM items').get() as { n: number }).n;
    this.countCache = { at: now, n };
    return n;
  }

  has(id: string): boolean {
    this.ensureLoaded();
    return this.ridOf(id) !== undefined;
  }

  clear() {
    const db = this.ensureLoaded();
    db.exec(`DELETE FROM items; DELETE FROM fts; DELETE FROM item_tags; DELETE FROM tag_counts; DELETE FROM item_queries;
             DELETE FROM keys; DELETE FROM dh; DELETE FROM queries; DELETE FROM channels;`);
    this.statsCache = null;
    this.counts.delete('quality');
    this.countCache = null;
  }

  /** add() for a batch, on the writer thread when there is one; inline (in slices) otherwise. Resolves to how many were new. */
  async addMany(items: WebImage[], query: string, page = 1): Promise<number> {
    if (!items.length) return 0;
    this.ensureLoaded();
    if (this.writer) {
      try {
        return await this.writer.run<number>('add', { items, query, page });
      } catch (err) {
        console.error('[index] writer add failed, adding inline:', err instanceof Error ? err.message : err);
      }
    }
    let added = 0;
    for (let i = 0; i < items.length; i += 16) {
      if (i) await new Promise((r) => setImmediate(r));
      try {
        this.transaction(() => {
          for (const it of items.slice(i, i + 16)) if (this.add(it, query, page)) added++;
        });
      } catch {
        // one bad batch mustn't stop the rest
      }
    }
    return added;
  }

  /** applyQuality() for a batch, on the writer thread when there is one. */
  async applyQualityMany(batch: [string, ImageQuality | null][]): Promise<void> {
    if (!batch.length) return;
    this.ensureLoaded();
    if (this.writer) {
      try {
        await this.writer.run('quality', batch);
        return;
      } catch (err) {
        console.error('[index] writer quality failed, writing inline:', err instanceof Error ? err.message : err);
      }
    }
    this.transaction(() => {
      for (const [id, q] of batch) {
        try {
          this.applyQuality(id, q);
        } catch (err) {
          console.error('[quality] could not record', id, err instanceof Error ? err.message : err);
        }
      }
    });
  }

  /** nextToProbe() on a reader thread (it reads a few hundred records across every source). */
  async nextToProbeAsync(n: number): Promise<IndexedImage[]> {
    this.ensureLoaded();
    if (this.readers) {
      try {
        return await this.readers.run<IndexedImage[]>('nextToProbe', [n]);
      } catch (err) {
        // a query that took 20 s on its own thread would hold the API's thread as long: not here
        if (slowReader(err)) return [];
        console.error('[index] reader nextToProbe failed, inline:', err instanceof Error ? err.message : err);
      }
    }
    return this.nextToProbe(n);
  }

  /** search() on a reader thread when there is one (the event loop stays free); inline otherwise. */
  async searchAsync(params: SearchParams): Promise<IndexSearchResponse> {
    this.ensureLoaded();
    if (this.readers) {
      try {
        return await this.readers.run<IndexSearchResponse>('search', [params], 30_000);
      } catch (err) {
        // a runaway query (its thread was replaced): never rerun here, where it would freeze every
        // visitor (pages don't wait this long anyway: server/api.ts INDEX_DEADLINE_MS)
        if (slowReader(err)) return { items: [], total: 0 };
        console.error('[index] reader search failed, searching inline:', err instanceof Error ? err.message : err);
      }
    }
    return this.search(params);
  }

  async similarAsync(id: string, params: Parameters<IndexStore['similar']>[1] = {}): Promise<ReturnType<IndexStore['similar']>> {
    this.ensureLoaded();
    if (this.readers) {
      try {
        return await this.readers.run<ReturnType<IndexStore['similar']>>('similar', [id, params]);
      } catch (err) {
        if (slowReader(err)) return { items: [], total: 0, terms: [] };
        console.error('[index] reader similar failed, inline:', err instanceof Error ? err.message : err);
      }
    }
    return this.similar(id, params);
  }

  search(params: SearchParams): IndexSearchResponse {
    this.ensureLoaded();
    const limit = Math.min(Math.max(params.limit ?? 48, 1), 120);
    const offset = Math.max(params.offset ?? 0, 0);
    const tokens = tokenize(params.q ?? '');
    const sort = params.sort || 'relevance';

    const where: string[] = [];
    const args: (string | number)[] = [];
    if (!params.mature) where.push('i.mature = 0');
    if (!params.includeDupes) where.push('i.dupe = 0');
    if (params.hideAi) where.push('i.ai = 0');
    const minQuality = Math.max(0, Number(params.minQuality) || 0);
    if (minQuality > 0) {
      where.push('i.qscore >= ?');
      args.push(minQuality);
    }
    // filter tags (colour, photo/graphic): placed per plan below, after we know what drives the walk
    const filterTags = [...new Set((params.allTags ?? []).filter(Boolean).map((t) => t.toLowerCase()))];
    if (params.tier) {
      where.push('i.tier = ?');
      args.push(params.tier);
    }
    if (params.source) {
      where.push('i.source = ?');
      args.push(params.source);
    }
    if (params.sources?.length) {
      where.push(`i.source IN (${params.sources.map(() => '?').join(',')})`);
      args.push(...params.sources);
    }
    if (params.query) {
      where.push('i.rid IN (SELECT rid FROM item_queries WHERE qkey = ?)');
      args.push(normalizeQueryKey(params.query));
    }
    const minDim = Math.max(0, Number(params.minDim) || 0);
    if (minDim > 0) {
      where.push('max(i.w, i.h) >= ?');
      args.push(minDim);
    }
    if (params.orientation) {
      where.push('i.w > 0 AND i.h > 0');
      if (params.orientation === 'landscape') where.push('i.w > i.h * 1.08');
      if (params.orientation === 'portrait') where.push('i.w < i.h * 0.92');
      if (params.orientation === 'square') where.push('i.w >= i.h * 0.92 AND i.w <= i.h * 1.08');
    }

    const tag = params.tag ? params.tag.toLowerCase() : null;
    const quality = 'coalesce(i.qscore, 50)';
    let pool = 0;
    let common = false;
    let loose = false;
    let from: string;
    let order: string;
    const fromArgs: (string | number)[] = [];
    const orderArgs: (string | number)[] = [];
    if (tokens.length) {
      // every token must match (prefix), weighted by column; quality nudges the order.
      // Ranked by relevance: the text index picks its best few thousand first, and only those
      // rows are read. Joining every match (80,000 for a few common words) read that many
      // 3 KB records off disk: seconds per page.
      pool = (sort === 'relevance' || sort === 'newest' || sort === 'largest') && !params.exhaustive ? Math.min(6000, Math.max(1500, (offset + limit) * 4)) : 0;
      // a very common word ("portrait": 1.5 million pictures) makes the text index score every
      // match before it can pick the best (seconds, and more as the index grows): take the newest
      // few thousand that say it in their title instead, best pictures first
      common = !!pool && !params.any && !params.prefix && this.isCommon(tokens);
      // newest first: the text index hands its matches out newest row first by itself
      const newest = !!pool && sort === 'newest';
      loose = !!pool && !!params.any && !!params.notAll && !params.prefix && tokens.length > 1;
      if (common || newest || loose) from = `(SELECT rowid AS r, 0 AS b FROM fts WHERE fts MATCH ? ORDER BY rowid DESC LIMIT ${pool}) c JOIN items i ON i.rid = c.r`;
      else if (pool) from = `(SELECT rowid AS r, bm25(fts, 7.0, 4.0, 4.5, 2.5, 0.8, 0.6) AS b FROM fts WHERE fts MATCH ? ORDER BY b LIMIT ${pool}) c JOIN items i ON i.rid = c.r`;
      else {
        from = 'fts JOIN items i ON i.rid = fts.rowid';
        where.unshift('fts MATCH ?');
      }
      // precise words first; a half-typed word ("typo") falls back to a prefix match below
      const terms = params.prefix ? tokens.map((t) => `"${t.replace(/"/g, '')}"*`) : tokens.map(ftsTerm);
      const match = loose ? this.looseMatch(tokens) : params.any && params.notAll && terms.length > 1 ? `(${terms.join(' OR ')}) NOT (${terms.join(' AND ')})` : terms.join(params.any ? ' OR ' : ' AND ');
      fromArgs.push(common && !params.wide ? `{title}: (${match})` : match);
      // per candidate, a point lookup in the tag index (never the whole list of a common tag)
      for (const t of tag ? [tag, ...filterTags] : filterTags) {
        where.push('EXISTS (SELECT 1 FROM item_tags x WHERE x.tag = ? AND x.rid = i.rid)');
        args.push(t);
      }
      const boost = params.boostTag ? ' + (CASE WHEN EXISTS (SELECT 1 FROM item_tags b WHERE b.tag = ? AND b.rid = i.rid) THEN 1.5 ELSE 0 END)' : '';
      const text = pool ? '-c.b' : '-bm25(fts, 7.0, 4.0, 4.5, 2.5, 0.8, 0.6)';
      const rel = `(${text} + (${quality} - 50) / 25.0 + (CASE WHEN i.w > 0 THEN 0.3 ELSE 0 END)${boost})`;
      if (params.boostTag && (sort === 'relevance' || sort === 'quality')) orderArgs.push(params.boostTag.toLowerCase());
      order =
        sort === 'quality' ? `i.qscore DESC NULLS LAST, ${rel} DESC`
        : sort === 'largest' ? 'i.w * i.h DESC, i.indexed_at DESC'
        : sort === 'newest' ? (pool ? 'i.rid DESC' : 'i.indexed_at DESC')
        : `${rel} DESC, i.indexed_at DESC`;
    } else if (tag) {
      // walk the topic's tag list in quality order: stops as soon as the page is full. Filter tags
      // are checked in the small tag index before a (large) item row is read
      const joins = filterTags.map((_, k) => ` CROSS JOIN item_tags f${k}`).join('');
      from = `item_tags t${joins} CROSS JOIN items i`;
      where.unshift(['t.tag = ?', ...filterTags.map((_, k) => `f${k}.tag = ? AND f${k}.rid = t.rid`), 'i.rid = t.rid'].join(' AND '));
      fromArgs.push(tag, ...filterTags);
      order =
        sort === 'quality' || sort === 'relevance' ? 't.q DESC, i.indexed_at DESC'
        : sort === 'largest' ? 'i.w * i.h DESC, i.indexed_at DESC'
        : 'i.indexed_at DESC';
    } else {
      from = 'items i';
      for (const t of filterTags) {
        where.push('EXISTS (SELECT 1 FROM item_tags x WHERE x.tag = ? AND x.rid = i.rid)');
        args.push(t);
      }
      order =
        sort === 'quality' ? 'i.qscore DESC NULLS LAST, i.indexed_at DESC'
        : sort === 'largest' ? 'i.w * i.h DESC, i.indexed_at DESC'
        : 'i.indexed_at DESC';
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const allArgs = [...fromArgs, ...args];
    let rows: Row[];
    let total: number;
    try {
      // text searches pick their page from the slim index first, then read just that page's records
      const cover = tokens.length && this.hasCover() ? from.replace(' JOIN items i ON ', ' JOIN items i INDEXED BY items_cover ON ') : null;
      if (cover) {
        from = cover;
        const ids = (this.st(`SELECT i.rid FROM ${from} ${whereSql} ORDER BY ${order} LIMIT ? OFFSET ?`).all(...allArgs, ...orderArgs, limit, offset) as { rid: number }[]).map((r) => r.rid);
        const byRid = new Map(
          ids.length
            ? (this.db!.prepare(`SELECT rid, data FROM items WHERE rid IN (${ids.map(() => '?').join(',')})`).all(...ids) as Row[]).map((r) => [r.rid, r])
            : [],
        );
        rows = ids.map((rid) => byRid.get(rid)).filter((r): r is Row => !!r);
      } else rows = this.st(`SELECT i.rid, i.data FROM ${from} ${whereSql} ORDER BY ${order} LIMIT ? OFFSET ?`).all(...allArgs, ...orderArgs, limit, offset) as Row[];
      if (params.quick || loose) total = offset + rows.length;
      else if (!tokens.length && tag && rows.length === limit) {
        // a full page of a topic: counting walked the whole topic (seconds, with a colour filter)
        // and nothing pages a topic by its total: say "more than this page"
        total = offset + rows.length + limit;
      } else {
        // counting a million rows exactly is wasted work: cap it
        total = (this.st(`SELECT count(*) AS n FROM (SELECT 1 FROM ${from} ${whereSql} LIMIT 10000)`).get(...allArgs) as { n: number }).n;
      }
      // the best few thousand ran out under the filters (18+, duplicates, AI, colour…) while
      // the words match more: rank them all after all
      if (pool && rows.length < limit && !params.quick) {
        // (a common word's title-only pool came up short: its matches elsewhere, ranked, after all)
        // (then the newest that say it anywhere: ranking all of them took seconds)
        if (common) return params.wide ? this.asResponse(rows, total, offset) : this.search({ ...params, wide: true });
        // what only half matches fills a page's last places: what there is will do
        if (loose) return this.asResponse(rows, total, offset);
        const more = (this.st(`SELECT count(*) AS n FROM (SELECT 1 FROM fts WHERE fts MATCH ? LIMIT ${pool + 1})`).get(fromArgs[0]) as { n: number }).n;
        if (more > pool) return this.search({ ...params, exhaustive: true });
      }
    } catch (err) {
      console.error('[index] search failed:', err instanceof Error ? err.message : err, JSON.stringify(params).slice(0, 300));
      return { items: [], total: 0 };
    }
    // nothing for the precise words (on any page, not just the first): fall back to prefixes
    if (!rows.length && tokens.length && !params.prefix && !params.quick && (offset === 0 || total === 0)) return this.search({ ...params, prefix: true });
    return this.asResponse(rows, total, offset);
  }
  private asResponse(rows: Row[], total: number, offset: number): IndexSearchResponse {
    return {
      items: rows.map((r) => ({ ...(JSON.parse(r.data) as IndexedImage), indexed: true })),
      total: Math.max(total, offset + rows.length),
    };
  }

  /**
   * Search-box suggestions for what's been typed: tags in the index that start
   * with it (most pictures first), then earlier searches that start with it.
   */
  /**
   * Completions for what's being typed: index tags, then searches made often
   * enough (5+ times) to be common words rather than one person's query.
   * `allow` vets every candidate as a whole (the 18+ filter).
   */
  suggest(prefix: string, clean: (t: string) => string | null, limit = 8, allow: (text: string) => boolean = () => true): { q: string; n: number }[] {
    this.ensureLoaded();
    const p = prefix.toLowerCase().replace(/\s+/g, ' ').trimStart();
    if (p.trim().length < 2) return [];
    const hi = `${p}\uffff`;
    const tags = this.st('SELECT tag, n FROM tag_counts WHERE tag >= ? AND tag < ? AND n >= 3 LIMIT 4000').all(p, hi) as { tag: string; n: number }[];
    const out = new Map<string, number>();
    for (const r of tags.sort((a, b) => b.n - a.n)) {
      const t = clean(r.tag);
      if (t && !out.has(t) && allow(t)) out.set(t, r.n);
      if (out.size >= limit * 2) break;
    }
    const key = normalizeQueryKey(p);
    const qs = this.st('SELECT query, count FROM queries WHERE qkey >= ? AND qkey < ? AND count >= 5 ORDER BY count DESC LIMIT 20').all(key, `${key}\uffff`) as { query: string; count: number }[];
    for (const r of qs) {
      const q = r.query.toLowerCase().trim();
      if (q.length <= 40 && !q.startsWith('like:') && !out.has(q) && clean(q.split(' ').slice(0, 3).join(' ')) && allow(q)) out.set(q, r.count);
    }
    // "japanesegarden" is "japanese garden" glued: keep the spaced one
    const spaced = new Set([...out.keys()].filter((k) => k.includes(' ')).map((k) => k.replace(/\s+/g, '')));
    return [...out.entries()]
      .filter(([q]) => q.includes(' ') || !spaced.has(q))
      .sort((a, b) => b[1] - a[1])
      .slice(0, limit)
      .map(([q, n]) => ({ q, n }));
  }

  /** Whether this database has the slim search index yet (built once on an existing database). */
  private coverAt = 0;
  private cover = false;
  private hasCover(): boolean {
    if (Date.now() - this.coverAt > 600_000) {
      this.coverAt = Date.now();
      try {
        this.cover = !!this.st("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'items_cover'").get();
      } catch {
        this.cover = false;
      }
    }
    return this.cover;
  }

  /** Words in so many pictures that ranking all their matches is slow (see search()). */
  private commonCache = new Map<string, { at: number; n: number }>();
  isCommon(tokens: string[]): boolean {
    if (!tokens.length) return false;
    const cap = this.commonDocs ?? COMMON_DOCS;
    return this.matchCount(tokens.map(ftsTerm).join(' AND '), cap) >= cap;
  }
  /**
   * How many pictures match, counted no further than `cap`. Counting stops early, where the
   * text index's own word counts read a common word's whole list (0.1–0.4 s from cold).
   */
  private matchCount(match: string, cap: number): number {
    const key = `${cap}|${match}`;
    let c = this.commonCache.get(key);
    if (!c || Date.now() - c.at > 3_600_000) {
      const n = (this.st('SELECT count(*) AS n FROM (SELECT rowid FROM fts WHERE fts MATCH ? LIMIT ?)').get(match, cap) as { n: number }).n;
      c = { at: Date.now(), n };
      this.commonCache.set(key, c);
      if (this.commonCache.size > 5000) this.commonCache.delete(this.commonCache.keys().next().value as string);
    }
    return c.n;
  }
  /**
   * The match for pictures that say only part of a search. Ranking everything that says "yellow"
   * or "umbrella" took 4–13 s at 15 million pictures, for a page's last few places. So: with two
   * words, the rarer one in the title or tags; with more, any two of them together.
   */
  private looseMatch(tokens: string[]): string {
    const terms = tokens.slice(0, 5).map(ftsTerm);
    const all = tokens.map(ftsTerm).join(' AND ');
    if (terms.length > 2) {
      const pairs = terms.flatMap((a, i) => terms.slice(i + 1).map((b) => `(${a} AND ${b})`));
      return `(${pairs.join(' OR ')}) NOT (${all})`;
    }
    const cap = this.commonDocs ?? COMMON_DOCS;
    const by = terms.map((t) => ({ t, n: this.matchCount(t, cap) })).sort((x, y) => x.n - y.n);
    const pick = by.filter((x) => x.n < cap);
    return `({title tags}: (${(pick.length ? pick : by.slice(0, 1)).map((x) => x.t).join(' OR ')})) NOT (${all})`;
  }
  /** tests lower the bar */
  commonDocs?: number;

  /** How many items contain each word (from the full-text index itself). */
  docFreq(terms: string[]): Map<string, number> {
    this.ensureLoaded();
    const out = new Map<string, number>();
    for (const t of terms) {
      const r = this.st('SELECT doc FROM fts_v WHERE term = ?').get(t) as { doc: number } | undefined;
      out.set(t, r?.doc ?? 0);
    }
    return out;
  }

  private freqCache = new Map<string, number>();
  /** docFreq() on a reader thread, remembered: how common a word is hardly changes in a day. */
  async docFreqAsync(terms: string[]): Promise<Map<string, number>> {
    this.ensureLoaded();
    const ask = terms.filter((t) => !this.freqCache.has(t));
    if (ask.length) {
      const got = this.readers ? await this.readers.run<Map<string, number>>('docFreq', [ask], 8000).catch(() => null) : this.docFreq(ask);
      if (got) {
        if (this.freqCache.size > 60_000) this.freqCache.clear();
        for (const [w, n] of got) this.freqCache.set(w, n);
      }
    }
    return new Map(terms.map((t) => [t, this.freqCache.get(t) ?? 0]));
  }

  /**
   * "More like this": the item's most distinctive words (its tags and title,
   * neither too rare nor too common across the index), matched as an OR query
   * and ranked by relevance and quality, with a nudge for the same dominant colour.
   */
  /**
   * Pictures like one picture, or like a set of them (ids separated by spaces: a
   * collection, someone's saves). With several, words they share lead.
   */
  similar(id: string, params: Omit<SearchParams, 'q' | 'any' | 'boostTag' | 'sort'> = {}): IndexSearchResponse & { terms: string[] } {
    const ids = [...new Set(id.split(/\s+/).filter(Boolean))].slice(0, 40);
    const seeds = ids.map((x) => this.get(x)).filter((x): x is IndexedImage => !!x);
    if (!seeds.length) return { items: [], total: 0, terms: [] };
    /** word → how many of the pictures use it */
    const shared = new Map<string, number>();
    for (const it of seeds) {
      const words = new Set<string>();
      const add = (text: string) => {
        for (const w of text.toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
          if (w.length > 2 && !SIMILAR_STOP.has(w) && !/\d/.test(w)) words.add(w);
        }
      };
      for (const t of it.tags ?? []) if (!DERIVED_TAGS.has(t) && !SIMILAR_SKIP_TAGS.has(t)) add(t);
      add(it.title || '');
      if (words.size < 3) add((it.description || '').slice(0, 300));
      for (const w of words) shared.set(w, (shared.get(w) ?? 0) + 1);
    }
    const n = Math.max(this.size, 1);
    const freq = this.docFreq([...shared.keys()]);
    // the rarest words, but only as many as keep the match set small: ranking every picture
    // that says "building" or "house" (hundreds of thousands) took seconds per page.
    // Several pictures: what they have in common first (one caption's odd word isn't the set)
    // ranked by how many of the pictures say it and how rare it is (shared × idf)
    const idf = (w: string) => Math.log(n / Math.max(1, freq.get(w) ?? 1));
    const ranked = [...shared.keys()]
      .filter((w) => {
        const d = freq.get(w) ?? 0;
        return d >= 3 && d <= n * 0.08 && (seeds.length < 4 || (shared.get(w) ?? 0) >= 2);
      })
      .sort((a, b) => (shared.get(b) ?? 0) * idf(b) - (shared.get(a) ?? 0) * idf(a));
    const budget = Math.max(20_000, n * 0.02);
    const terms: string[] = [];
    let matches = 0;
    for (const w of ranked) {
      const d = freq.get(w) ?? 0;
      if (terms.length >= (seeds.length > 1 ? 8 : 6)) break;
      // a word that alone matches more than the budget would make the page slow: skip it
      if (d > budget || (terms.length >= 2 && matches + d > budget)) continue;
      terms.push(w);
      matches += d;
    }
    // nothing rare enough: the single rarest word, as before
    if (!terms.length && ranked.length) terms.push([...ranked].sort((a, b) => (freq.get(a) ?? 0) - (freq.get(b) ?? 0))[0]);
    if (!terms.length) return { items: [], total: 0, terms };
    const one = seeds.length === 1 ? seeds[0] : undefined;
    const dominant = one?.quality?.dominant ? colourTag(one.quality.tags) : undefined;
    const skip = new Set([...ids, ...seeds.map((x) => x.dupeOf).filter((x): x is string => !!x)]);
    const res = this.search({ ...params, q: terms.join(' '), any: true, boostTag: dominant, sort: 'relevance', limit: Math.min(120, (params.limit ?? 48) + skip.size) });
    const items = res.items.filter((x) => !skip.has(x.id) && !(x.dupeOf && skip.has(x.dupeOf))).slice(0, params.limit ?? 48);
    return { items, total: Math.max(0, res.total - seeds.length), terms };
  }

  /**
   * A handful of good pictures from a random spot (one source's, when named), for the home
   * feed's pool (server/foryou.ts). Walks a bounded stretch of the slim index, then reads
   * only the records it returns: a few dozen small reads, wherever it lands.
   */
  sample(opts: { n: number; source?: string; mature?: boolean; minQuality?: number; at?: number }): IndexedImage[] {
    this.ensureLoaded();
    const n = Math.min(Math.max(opts.n, 1), 60);
    const max = (this.st('SELECT max(rid) AS m FROM items').get() as { m: number | null }).m ?? 0;
    const start = Math.floor((opts.at ?? Math.random()) * Math.max(1, max - 5000));
    const q = opts.minQuality ?? 60;
    const adult = opts.mature ? 1 : 0;
    const cover = this.hasCover() ? 'INDEXED BY items_cover' : '';
    const walk = (from: number) =>
      this.st(
        `SELECT rid FROM (SELECT rid, mature, dupe, ai, qscore, source FROM items ${cover} WHERE rid > ? ORDER BY rid LIMIT 15000)
         WHERE dupe = 0 AND ai = 0 AND mature = ? AND qscore >= ?${opts.source ? ' AND source = ?' : ''} LIMIT ?`,
      ).all(...([from, adult, q, ...(opts.source ? [opts.source] : []), n * 4] as (string | number)[])) as { rid: number }[];
    let rids = walk(start).map((r) => r.rid);
    if (opts.source && rids.length < 4) {
      // a small source, scattered thin: the newest of it before a random moment
      const span = this.st('SELECT min(indexed_at) AS a, max(indexed_at) AS b FROM items WHERE source = ?').get(opts.source) as { a: number | null; b: number | null };
      if (span.a !== null && span.b !== null) {
        const before = span.a + (span.b - span.a) * (0.05 + 0.95 * (opts.at ?? Math.random()));
        rids = (this.st(
          `SELECT rid FROM (SELECT rid, mature, dupe, ai, qscore FROM items WHERE source = ? AND indexed_at <= ? ORDER BY indexed_at DESC LIMIT 200)
           WHERE dupe = 0 AND ai = 0 AND mature = ? AND qscore >= ? LIMIT ?`,
        ).all(opts.source, before, adult, q, n * 2) as { rid: number }[]).map((r) => r.rid);
      }
    }
    // neighbours in the index are often one album: take every so-many-th
    const step = Math.max(1, Math.floor(rids.length / n));
    const pick = rids.filter((_, i) => i % step === 0).slice(0, n);
    if (!pick.length) return [];
    const rows = this.db!.prepare(`SELECT rid, data FROM items WHERE rid IN (${pick.map(() => '?').join(',')})`).all(...pick) as Row[];
    return rows.map((r) => JSON.parse(r.data) as IndexedImage);
  }

  async sampleAsync(opts: Parameters<IndexStore['sample']>[0]): Promise<IndexedImage[]> {
    this.ensureLoaded();
    if (!this.readers) return this.sample(opts);
    // background work: a slow or failed read just means fewer new pictures this time
    return this.readers.run<IndexedImage[]>('sample', [opts], 30_000).catch(() => []);
  }

  /**
   * Reverse image search: the pictures whose 64-bit difference hash is within `distance`
   * bits of this one, closest first. Copies up to 4 bits apart always share one of the five
   * bands; further ones are found when they happen to.
   */
  byHash(hex: string, opts: { mature?: boolean; distance?: number; limit?: number } = {}): { item: IndexedImage; d: number }[] {
    this.ensureLoaded();
    const bs = bands(hex);
    const found = new Map<number, number>();
    for (let b = 0; b < bs.length; b++) {
      const rows = this.st(
        `SELECT d.rid AS rid, json_extract(i.data, '$.quality.dhash') AS h FROM dh d JOIN items i ON i.rid = d.rid WHERE d.band = ? AND d.val = ? LIMIT 1500`,
      ).all(b, bs[b]) as { rid: number; h: string | null }[];
      for (const r of rows) {
        if (!r.h || found.has(r.rid)) continue;
        const d = hamming(hex, r.h);
        if (d <= (opts.distance ?? 9)) found.set(r.rid, d);
      }
    }
    const out: { item: IndexedImage; d: number }[] = [];
    for (const [rid, d] of [...found].sort((a, b) => a[1] - b[1]).slice(0, opts.limit ?? 60)) {
      const it = this.load(rid);
      if (it && (opts.mature || !it.mature)) out.push({ item: it, d });
    }
    return out;
  }

  async byHashAsync(hex: string, opts: Parameters<IndexStore['byHash']>[1] = {}): Promise<{ item: IndexedImage; d: number }[]> {
    this.ensureLoaded();
    if (!this.readers) return this.byHash(hex, opts);
    return this.readers.run<{ item: IndexedImage; d: number }[]>('byHash', [hex, opts], 20_000);
  }

  /**
   * Recompute every near-duplicate link from the stored hashes (after a bad
   * comparison, or a change of threshold). Runs in small slices so the server
   * keeps answering; returns how many items ended up hidden as duplicates.
   */
  async rebuildDupes(onProgress?: (done: number, total: number) => void): Promise<number> {
    this.ensureLoaded();
    // small batches with a breath between them: a sweep of millions of pictures runs on the
    // API's thread for half an hour, and searches must stay quick meanwhile (1,000 at a time
    // held the event loop ~250 ms a batch)
    const yieldNow = () => new Promise<void>((r) => setTimeout(r, 15));
    // 1. read hashes and scores of every probed item
    const hashes = new Map<number, { h: string; score: number; id: string }>();
    let after = 0;
    for (;;) {
      const rows = this.st(
        `SELECT rid, id, json_extract(data, '$.quality.dhash') AS h, qscore FROM items WHERE probe > 0 AND rid > ? ORDER BY rid LIMIT 5000`,
      ).all(after) as { rid: number; id: string; h: string | null; qscore: number | null }[];
      if (!rows.length) break;
      for (const r of rows) {
        after = r.rid;
        if (r.h) hashes.set(r.rid, { h: r.h, score: r.qscore ?? 0, id: r.id });
      }
      await yieldNow();
    }
    // 2. bucket by band, then compare within buckets: the better copy stays visible
    const buckets = new Map<string, number[]>();
    for (const [rid, v] of hashes) bands(v.h).forEach((val, b) => {
      const k = `${b}:${val}`;
      const list = buckets.get(k);
      if (list) list.push(rid);
      else buckets.set(k, [rid]);
    });
    const dupeOf = new Map<number, number>();
    const root = (rid: number) => {
      let r = rid;
      while (dupeOf.has(r)) r = dupeOf.get(r)!;
      return r;
    };
    let n = 0;
    let cmp = 0;
    for (const list of buckets.values()) {
      if (list.length > 1) {
        for (let i = 0; i < list.length; i++) {
          for (let j = i + 1; j < list.length; j++) {
            const a = root(list[i]);
            const b = root(list[j]);
            if (a === b) continue;
            if (++cmp % 50_000 === 0) await yieldNow();
            if (hamming(hashes.get(a)!.h, hashes.get(b)!.h) > 4) continue;
            const [keep, drop] = hashes.get(a)!.score >= hashes.get(b)!.score ? [a, b] : [b, a];
            dupeOf.set(drop, keep);
          }
        }
      }
      if (++n % 2000 === 0) await yieldNow();
    }
    // 3. write: clear every old link, set the new ones
    let cleared = 0;
    for (;;) {
      const rows = this.st('SELECT rid FROM items WHERE dupe = 1 LIMIT 2000').all() as { rid: number }[];
      if (!rows.length) break;
      this.transaction(() => {
        for (const r of rows) this.st(`UPDATE items SET dupe = 0, data = json_remove(data, '$.dupeOf') WHERE rid = ?`).run(r.rid);
      });
      cleared += rows.length;
      onProgress?.(cleared, hashes.size);
      await yieldNow();
    }
    const links = [...dupeOf.keys()].map((rid) => [rid, hashes.get(root(rid))!.id] as const);
    for (let i = 0; i < links.length; i += 2000) {
      this.transaction(() => {
        for (const [rid, keepId] of links.slice(i, i + 2000)) {
          this.st(`UPDATE items SET dupe = 1, data = json_set(data, '$.dupeOf', ?) WHERE rid = ?`).run(keepId, rid);
        }
      });
      await yieldNow();
    }
    this.counts.delete('quality');
    this.statsCache = null;
    return links.length;
  }

  /** Mark items as wanted soon (shown in a feed): the quality worker probes them first. */
  prioritize(ids: string[]) {
    if (!ids.length) return;
    this.ensureLoaded();
    // a hint for the quality probe after every search: the writer thread's to write (on the
    // API's own it cost every search about 10 ms, and up to 25 when the database was held)
    if (this.writer) {
      void this.writer.run('prio', ids).catch(() => {});
      return;
    }
    this.lenient(() =>
      this.transaction(() => {
        for (const id of ids) this.st('UPDATE items SET prio = prio + 2 WHERE id = ? AND probe < 2 AND failed_at IS NULL').run(id);
      }),
    true);
  }

  /** Items that still need (or should retry) a quality probe: wanted first, then newest. */
  private probeSources: { at: number; list: string[] } | null = null;

  /**
   * The next pictures to quality-check. What the feed is showing goes first;
   * the rest is drawn round-robin across sources, so one source being crawled
   * hard (one host, a few lanes at a time) can't leave the other lanes idle.
   */
  nextToProbe(n: number): IndexedImage[] {
    this.ensureLoaded();
    const retryAfter = Date.now() - 7 * 86400_000;
    const rows = this.st(
      `SELECT rid, data FROM items INDEXED BY items_probe
       WHERE probe = 0 AND probeable = 1 AND prio > 0 AND (failed_at IS NULL OR failed_at < ?)
       ORDER BY prio DESC, rid DESC LIMIT ?`,
    ).all(retryAfter, Math.ceil(n / 4)) as Row[];
    if (!this.probeSources || Date.now() - this.probeSources.at > 600_000) {
      // skip-scan: one index seek per source, not a pass over millions of rows
      const list = this.st(
        `WITH RECURSIVE s(src) AS (
           SELECT min(source) FROM items INDEXED BY items_probe_src
           UNION ALL
           SELECT (SELECT min(source) FROM items INDEXED BY items_probe_src WHERE source > s.src) FROM s WHERE s.src IS NOT NULL
         ) SELECT src FROM s WHERE src IS NOT NULL`,
      ).all() as { src: string }[];
      this.probeSources = { at: Date.now(), list: list.map((r) => r.src) };
    }
    const sources = this.probeSources.list;
    if (sources.length && rows.length < n) {
      const per = Math.max(4, Math.ceil((n - rows.length) / sources.length));
      const have = new Set(rows.map((r) => r.rid));
      const bySource = sources.map(
        (src) =>
          this.st(
            `SELECT rid, data FROM items INDEXED BY items_probe_src
             WHERE source = ? AND probe = 0 AND probeable = 1 AND (failed_at IS NULL OR failed_at < ?)
             ORDER BY prio DESC, rid DESC LIMIT ?`,
          ).all(src, retryAfter, per) as Row[],
      );
      for (let i = 0; i < per && rows.length < n; i++)
        for (const list of bySource) {
          const r = list[i];
          if (r && !have.has(r.rid) && rows.length < n) (have.add(r.rid), rows.push(r));
        }
    }
    // small sources ran dry: top up from the main queue
    if (rows.length < n) {
      const have = new Set(rows.map((r) => r.rid));
      const more = this.st(
        `SELECT rid, data FROM items INDEXED BY items_probe
         WHERE probe = 0 AND probeable = 1 AND (failed_at IS NULL OR failed_at < ?)
         ORDER BY prio DESC, rid DESC LIMIT ?`,
      ).all(retryAfter, n * 2) as Row[];
      for (const r of more) if (rows.length < n && !have.has(r.rid)) (have.add(r.rid), rows.push(r));
    }
    if (rows.length < n) {
      // second pass: items probed before AI evidence was collected
      rows.push(...(this.st(
        `SELECT rid, data FROM items INDEXED BY items_probe
         WHERE probe = 1 AND probeable = 1 AND (failed_at IS NULL OR failed_at < ?)
         ORDER BY prio DESC, rid DESC LIMIT ?`,
      ).all(retryAfter, n - rows.length) as Row[]));
    }
    return rows.map((r) => JSON.parse(r.data) as IndexedImage);
  }

  applyQuality(id: string, q: ImageQuality | null) {
    this.ensureLoaded();
    const rid = this.ridOf(id);
    if (rid === undefined) return;
    const before = this.load(rid)!;
    this.transaction(() => {
      if (!q) {
        this.update(rid, before, { ...before, probeFailedAt: Date.now() });
        // a failure goes to the back of the queue, not the front (feeds keep bumping prio)
        this.st('UPDATE items SET prio = 0 WHERE rid = ?').run(rid);
        return;
      }
      const it: IndexedImage = {
        ...before,
        quality: q,
        probeFailedAt: undefined,
        width: q.width,
        height: q.height,
        tags: [...(before.tags ?? []).filter((t) => !DERIVED_TAGS.has(t)), ...q.tags].slice(0, 24),
      };
      // near-duplicate collapse: keep the better-scoring copy visible
      const bs = bands(q.dhash);
      const seen = new Set<number>([rid]);
      // candidates come with their hash and score straight from SQL: parsing each one's whole
      // record in JS was the API's single biggest cost (seconds a minute)
      outer: for (let b = 0; b < bs.length; b++) {
        const cands = this.st(
          `SELECT d.rid AS rid, i.id AS id, i.qscore AS score, json_extract(i.data, '$.quality.dhash') AS hash
           FROM dh d JOIN items i ON i.rid = d.rid
           WHERE d.band = ? AND d.val = ? AND i.dupe = 0 AND i.qscore IS NOT NULL LIMIT 32`,
        ).all(b, bs[b]) as { rid: number; id: string; score: number; hash: string | null }[];
        for (const c of cands) {
          if (seen.has(c.rid)) continue;
          seen.add(c.rid);
          if (!c.hash || hamming(c.hash, q.dhash) > 4) continue;
          if (q.score > c.score) {
            const other = this.load(c.rid);
            if (other) this.update(c.rid, other, { ...other, dupeOf: it.id });
          } else it.dupeOf = c.id;
          break outer;
        }
      }
      this.st('UPDATE items SET prio = 0 WHERE rid = ?').run(rid);
      this.update(rid, before, it);
      this.indexHash(rid, q.dhash);
    });
    // no stats invalidation here: this runs several times a second, and each
    // invalidation made the next status poll re-count all 2M rows
  }

  countQuality() {
    this.ensureLoaded();
    const r = this.st(
      `SELECT sum(probe > 0) AS probed, sum(probe = 0 AND failed_at IS NULL) AS pending,
              sum(probe = 0 AND failed_at IS NOT NULL) AS failed, sum(dupe) AS dupes, sum(ai) AS ai FROM items`,
    ).get() as { probed: number | null; pending: number | null; failed: number | null; dupes: number | null; ai: number | null };
    const tiers: Record<string, number> = { excellent: 0, good: 0, fair: 0, poor: 0 };
    for (const t of this.st('SELECT tier, count(*) AS n FROM items WHERE tier IS NOT NULL GROUP BY tier').all() as { tier: string; n: number }[]) tiers[t.tier] = t.n;
    return { probed: r.probed ?? 0, pending: r.pending ?? 0, failed: r.failed ?? 0, dupes: r.dupes ?? 0, ai: r.ai ?? 0, tiers };
  }

  qualityStats(): ReturnType<IndexStore['countQuality']> {
    return this.counted('quality', 'countQuality', () => this.countQuality(), { probed: 0, pending: 0, failed: 0, dupes: 0, ai: 0, tiers: { excellent: 0, good: 0, fair: 0, poor: 0 } });
  }

  getQueries(limit = 200): { query: string; count: number; pages: number; at: number }[] {
    this.ensureLoaded();
    return (this.st('SELECT query, count, page_mask, at FROM queries ORDER BY at DESC LIMIT ?').all(limit) as { query: string; count: number; page_mask: number; at: number }[]).map((q) => ({
      query: q.query,
      count: q.count,
      pages: popcount(q.page_mask),
      at: q.at,
    }));
  }

  countAll(): { total: number; mature: number; last: number | null; bySource: { source: string; n: number }[]; topTags: { tag: string; n: number }[] } {
    this.ensureLoaded();
    const agg = this.st('SELECT count(*) AS n, sum(mature) AS m, max(indexed_at) AS last FROM items').get() as { n: number; m: number | null; last: number | null };
    const plain = <T>(rows: unknown[]) => rows.map((r) => ({ ...(r as object) })) as T[];
    return {
      total: agg.n,
      mature: agg.m ?? 0,
      last: agg.last,
      bySource: plain(this.st('SELECT source, count(*) AS n FROM items GROUP BY source ORDER BY n DESC').all()),
      topTags: plain(this.st('SELECT tag, n FROM tag_counts WHERE n > 0 ORDER BY n DESC, tag LIMIT 40').all()),
    };
  }

  stats(): IndexStats {
    this.ensureLoaded();
    const now = Date.now();
    if (this.statsCache && now - this.statsCache.at < 20_000) return this.statsCache.stats;
    const info = getSourceInfos();
    const labelById = new Map<string, string>(info.map((s) => [s.id, s.label]));
    labelById.set('web', 'Web crawl');
    labelById.set('upload', 'Upload');
    const all = this.counted('all', 'countAll', () => this.countAll(), { total: this.size, mature: 0, last: null, bySource: [], topTags: [] });
    const bySource = all.bySource.map((r) => ({
      id: r.source as SourceId,
      label: labelById.get(r.source) ?? r.source,
      count: r.n,
    }));
    const topTags = all.topTags
      .filter((t) => !IGNORED_TOP_TAGS.has(t.tag) && !/^\d+$/.test(t.tag))
      .slice(0, 16)
      .map((t) => ({ tag: t.tag, count: t.n }));
    let sizeBytes = 0;
    for (const f of [this.dbFile, `${this.dbFile}-wal`]) {
      try {
        if (fs.existsSync(f)) sizeBytes += fs.statSync(f).size;
      } catch {
        // ignore
      }
    }
    const stats: IndexStats = {
      total: all.total,
      mature: all.mature,
      queries: (this.st('SELECT count(*) AS n FROM queries').get() as { n: number }).n,
      channelsCrawled: (this.st('SELECT count(*) AS n FROM channels').get() as { n: number }).n,
      lastIndexedAt: all.last,
      sizeBytes,
      bySource,
      topTags,
      quality: this.qualityStats(),
    };
    this.statsCache = { at: now, stats };
    return stats;
  }

  /** Kept for API compatibility: SQLite writes are durable as they happen. */
  scheduleSave() {}

  saveNow() {}

  flush() {
    try {
      this.db?.exec('PRAGMA wal_checkpoint(PASSIVE)');
    } catch {
      // ignore
    }
  }

  /** By index id, or by any of its image addresses. */
  lookup(q: string): IndexedImage | undefined {
    if (!q) return undefined;
    return this.get(q) ?? (/^https?:/.test(q) ? this.findByKeys({ originalUrl: q, fullUrl: q, thumbUrl: q })?.item : undefined);
  }

  /** The most used tags (for growing the crawl vocabulary from what the index already holds). */
  /** topTags() on a thread of its own: it reads every tag there is. */
  async topTagsAsync(limit: number, minCount = 25): Promise<{ tag: string; n: number }[]> {
    this.ensureLoaded();
    return this.readers ? this.readers.count<{ tag: string; n: number }[]>('topTags', [limit, minCount]) : this.topTags(limit, minCount);
  }
  topTags(limit: number, minCount = 25): { tag: string; n: number }[] {
    this.ensureLoaded();
    return this.st('SELECT tag, n FROM tag_counts WHERE n >= ? ORDER BY n DESC LIMIT ?').all(minCount, limit) as { tag: string; n: number }[];
  }

  /** Takedowns: one row by id; returns whether it existed. */
  removeById(id: string): boolean {
    const r = this.st('SELECT rid FROM items WHERE id = ?').get(id) as { rid: number } | undefined;
    if (!r) return false;
    this.remove(r.rid);
    return true;
  }

  /** Takedowns: the row holding this image URL (any of its sizes). */
  removeByUrl(url: string): number {
    const hit = this.findByKeys({ originalUrl: url, fullUrl: url, thumbUrl: url });
    if (!hit) return 0;
    this.remove(hit.rid);
    return 1;
  }

  /**
   * Takedowns of a whole host: walk the table in small chunks (yielding between
   * them, so searches keep flowing) and remove every row that matches.
   */
  async sweepRemove(match: (it: IndexedImage) => boolean, onProgress?: (removed: number) => void): Promise<number> {
    let last = 0;
    let removed = 0;
    for (;;) {
      const rows = this.st('SELECT rid, data FROM items WHERE rid > ? ORDER BY rid LIMIT 2000').all(last) as { rid: number; data: string }[];
      if (!rows.length) break;
      for (const r of rows) {
        last = r.rid;
        try {
          if (match(JSON.parse(r.data) as IndexedImage)) {
            this.remove(r.rid);
            removed++;
          }
        } catch {
          /* unreadable row: leave it */
        }
      }
      onProgress?.(removed);
      await new Promise((res) => setImmediate(res));
    }
    return removed;
  }

  /** Is this picture (by any of its URLs) in the index? */
  knowsImage(url: string): boolean {
    const k = imageKey(url);
    if (!k) return false;
    try {
      return !!this.st('SELECT 1 FROM keys WHERE k = ?').get(k);
    } catch {
      return false;
    }
  }

  close() {
    try {
      this.flushNotes();
    } catch {
      /* closing anyway */
    }
    const w = this.checkpointer;
    this.checkpointer = null;
    void w?.terminate();
    this.readers?.close();
    this.readers = null;
    this.writer?.close();
    this.writer = null;
    this.stmts.clear();
    this.db?.close();
    this.db = null;
  }
}

/** 1 when the file itself carried AI-generation evidence (or the source labelled it). */
function aiFlag(it: IndexedImage): number {
  return itemAi(it) === 'ai' ? 1 : 0;
}

const TOPIC_ID_SET = new Set<string>(TOPICS.map((t) => t.id));
const COLOUR_TAGS = ['black', 'white', 'grey', 'brown', 'red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'pink', 'monochrome'];
const colourTag = (tags: string[]) => tags.find((t) => COLOUR_TAGS.includes(t));
export const SIMILAR_STOP = new Set(['the', 'and', 'for', 'with', 'from', 'this', 'that', 'into', 'its', 'are', 'was', 'his', 'her', 'their', 'our', 'you', 'your', 'untitled', 'image', 'photo', 'picture', 'view', 'new', 'one', 'two', 'des', 'les', 'der', 'die', 'das', 'und', 'von', 'del', 'por', 'una', 'het', 'een', 'jpg', 'png', 'file', 'detail', 'part', 'no', 'object',
  // caption filler that says nothing about the picture
  'example', 'examples', 'img', 'pic', 'pics', 'photos', 'images', 'pictures', 'shows', 'showing', 'shot', 'via', 'more', 'some', 'very', 'just', 'like', 'what', 'about', 'here', 'there', 'when', 'which', 'have', 'has', 'had', 'been', 'being', 'also', 'other', 'than', 'then', 'them', 'they', 'these', 'those', 'opinion', 'divides', 'sharply', 'titled', 'holding', 'random']);
export const SIMILAR_SKIP_TAGS = new Set(['web crawl', 'nsfw', 'adult', 'openverse', 'wikimedia', 'flickr', 'museum', 'public domain', 'cc0']);

function popcount(n: number): number {
  let c = 0;
  let x = n;
  while (x) {
    c += x & 1;
    x >>>= 1;
  }
  return c;
}

export const indexStore = new IndexStore();
/** The 18+ index: same shape, its own file (data/index-adult.db). */
export const adultIndex = new IndexStore(path.join(dataDir(), 'index-adult.db'), { readers: 1 });

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.once(sig, () => {
    try {
      indexStore.flush();
    } catch {
      // ignore
    }
    process.exit(0);
  });
}
