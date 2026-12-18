import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import type {
  ImageQuality,
  IndexSearchResponse,
  IndexStats,
  IndexedImage,
  SourceId,
  WebImage,
} from '../src/types';
import { classifyWebImageMature } from '../src/lib/webCrawl';
import { getSourceInfos } from './sources';
import { keysOf } from '../src/lib/dedupe';
import { categorize } from '../src/lib/categories';
import { itemAi } from './relevance';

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
  const topics = categorize([it.title, it.description, (it.tags ?? []).join(' '), it.via].filter(Boolean).join(' '), host);
  if (!topics.length) return it;
  const tags = it.tags ?? [];
  const add = topics.slice(0, 3).filter((t) => !tags.includes(t));
  return add.length ? { ...it, tags: [...tags, ...add].slice(0, 24) } : it;
}

const MAX_ITEMS = Number(process.env.OPENCHAN_INDEX_MAX) || 1_500_000;
const MAX_QUERIES = 20_000;
/** Tags that appear on nearly everything and add noise to the tag cloud. */
const IGNORED_TOP_TAGS = new Set(['web crawl']);
const DERIVED_TAGS = new Set(['4k', '2k', 'full hd', 'hd', 'low-res', 'graphic', 'photo', 'blurry', 'sharp', 'panorama', 'landscape', 'tall', 'portrait', 'square', 'monochrome', 'vivid', 'dark', 'light', 'transparent', 'black', 'white', 'grey', 'brown', 'red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'pink', 'wide', 'high-res']);
/** dHash bands (bit widths add to 64). Five bands: hamming ≤ 4 ⇒ one band is identical. */
const BANDS = [13, 13, 13, 13, 12];

function dataDir(): string {
  return process.env.OPENCHAN_DATA_DIR || path.join(process.cwd(), 'data');
}

function normalizeQueryKey(q: string): string {
  return q.toLowerCase().replace(/\s+/g, ' ').trim();
}

function tokenize(q: string): string[] {
  return q
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((t) => t.length > 1)
    .slice(0, 8);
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

function hamming(a: string, b: string): number {
  let x = BigInt(`0x${a}`) ^ BigInt(`0x${b}`);
  let c = 0;
  while (x) {
    c += Number(x & 1n);
    x &= x - 1n;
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

export interface SearchParams {
  q?: string;
  mature?: boolean;
  source?: string;
  tag?: string;
  query?: string;
  orientation?: 'landscape' | 'portrait' | 'square';
  minDim?: number;
  minQuality?: number;
  tier?: string;
  includeDupes?: boolean;
  /** hide items whose own file carried AI-generation evidence */
  hideAi?: boolean;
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
  private qualityCache: { at: number; value: ReturnType<IndexStore['computeQualityStats']> } | null = null;
  private countCache: { at: number; n: number } | null = null;

  /** `file` = path of the SQLite database, or ':memory:' for tests. */
  constructor(file?: string) {
    this.file = file ?? null;
  }

  private get dbFile() {
    return this.file ?? path.join(dataDir(), 'index.db');
  }

  ensureLoaded(): DatabaseSync {
    if (this.db) return this.db;
    const file = this.dbFile;
    if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
    const db = new DatabaseSync(file);
    this.db = db;
    db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA temp_store = MEMORY;
      PRAGMA cache_size = -131072;
      PRAGMA mmap_size = 1073741824;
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
      CREATE TABLE IF NOT EXISTS queries (qkey TEXT PRIMARY KEY, query TEXT NOT NULL, count INTEGER NOT NULL, page_mask INTEGER NOT NULL, at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS queries_at ON queries(at);
      CREATE TABLE IF NOT EXISTS channels (id TEXT PRIMARY KEY) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL) WITHOUT ROWID;
    `);
    if (file !== ':memory:') this.importLegacyJson();
    return db;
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
    db.exec('BEGIN');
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
    const row = this.st('SELECT v FROM meta WHERE k = ?').get(k) as { v: string } | undefined;
    if (!row) return undefined;
    try {
      return JSON.parse(row.v) as T;
    } catch {
      return undefined;
    }
  }

  setMeta(k: string, v: unknown) {
    this.st('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(k, JSON.stringify(v));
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
    let it = withTopics({ ...raw, queries: Array.isArray(raw.queries) ? raw.queries : [] });
    if (!it.mature && classifyWebImageMature(it)) it = { ...it, mature: true, tags: [...(it.tags ?? []), 'nsfw', 'adult'] };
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
      `INSERT INTO items (id, data, source, mature, dupe, ai, qscore, tier, w, h, indexed_at, probe, probeable, failed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      it.id, JSON.stringify(it), it.source, it.mature ? 1 : 0, it.dupeOf ? 1 : 0, aiFlag(it),
      q ? q.score : null, q ? q.tier : null, Number(it.width) || 0, Number(it.height) || 0,
      it.indexedAt || Date.now(), probeState(it), probeable(it), it.probeFailedAt ?? null,
    );
    const rid = Number(res.lastInsertRowid);
    this.st('INSERT INTO fts (rowid, title, tags, queries, creator, source, description) VALUES (?, ?, ?, ?, ?, ?, ?)').run(rid, ...this.ftsRow(it));
    this.setTags(rid, [], it.tags ?? [], q?.score ?? -1);
    for (const qq of it.queries ?? []) this.st('INSERT OR IGNORE INTO item_queries (qkey, rid) VALUES (?, ?)').run(normalizeQueryKey(qq), rid);
    for (const k of keysOf(it)) this.st('INSERT OR IGNORE INTO keys (k, rid) VALUES (?, ?)').run(k, rid);
    this.countCache = null;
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
    for (const qq of it.queries ?? []) this.st('INSERT OR IGNORE INTO item_queries (qkey, rid) VALUES (?, ?)').run(normalizeQueryKey(qq), rid);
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
    this.countCache = null;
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
    if (JSON.stringify(next) !== JSON.stringify(before)) this.update(keep.rid, before, next);
  }

  private indexHash(rid: number, hex: string) {
    bands(hex).forEach((v, band) => this.st('INSERT OR IGNORE INTO dh (band, val, rid) VALUES (?, ?, ?)').run(band, v, rid));
  }

  /* ---------------- public API ---------------- */

  /**
   * Re-run the mature classifier over the whole index. Tags are sticky (an
   * item that was explicitly rated mature stays mature) but previously missed
   * 18+ items get picked up.
   */
  retagMature(): { checked: number; tagged: number } {
    this.ensureLoaded();
    let checked = 0;
    let tagged = 0;
    let after = 0;
    for (;;) {
      const rows = this.st('SELECT rid, data FROM items WHERE mature = 0 AND rid > ? ORDER BY rid LIMIT 2000').all(after) as Row[];
      if (!rows.length) break;
      this.transaction(() => {
        for (const r of rows) {
          after = r.rid;
          checked++;
          const it = JSON.parse(r.data) as IndexedImage;
          if (!classifyWebImageMature(it)) continue;
          const tags = [...(it.tags ?? [])];
          if (!tags.includes('nsfw')) tags.push('nsfw');
          if (!tags.includes('adult')) tags.push('adult');
          this.update(r.rid, it, { ...it, mature: true, tags });
          tagged++;
        }
      });
    }
    if (tagged) this.statsCache = null;
    return { checked, tagged };
  }

  /** Add or merge a web image into the index. Returns true when it was new. */
  add(item: WebImage, query: string, page = 1): boolean {
    this.ensureLoaded();
    if (!item || typeof item.id !== 'string' || !item.thumbUrl) return false;
    if (item.mature !== true && classifyWebImageMature(item)) {
      const tags = item.tags ?? [];
      item = { ...item, mature: true, tags: tags.includes('nsfw') ? tags : [...tags, 'nsfw', 'adult'] };
    }
    const q = query.trim();
    return this.transaction(() => {
      const rid = this.ridOf(item.id);
      if (rid === undefined) {
        // the same picture under another id (other source, size variant, federated copy)
        const dup = this.findByKeys(item);
        if (dup) {
          this.mergeInto(dup, { ...item, queries: q ? [q] : [] });
          return false;
        }
        if (this.size >= MAX_ITEMS) this.pruneOldest(2000);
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
      if (changed) {
        this.update(rid, existing, next);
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

  private pruneOldest(count: number) {
    const rows = this.st('SELECT rid FROM items ORDER BY indexed_at LIMIT ?').all(count) as { rid: number }[];
    for (const r of rows) this.remove(r.rid);
  }

  dedupeStats() {
    const keys = (this.st('SELECT count(*) AS n FROM keys').get() as { n: number }).n;
    return { keys, collapsedOnLoad: this.dedupedOnLoad };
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
    if (this.countCache && now - this.countCache.at < 2000) return this.countCache.n;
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
    this.qualityCache = null;
    this.countCache = null;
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
    if (params.tier) {
      where.push('i.tier = ?');
      args.push(params.tier);
    }
    if (params.source) {
      where.push('i.source = ?');
      args.push(params.source);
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
    let from: string;
    let order: string;
    const fromArgs: (string | number)[] = [];
    if (tokens.length) {
      // every token must match (prefix), weighted by column; quality nudges the order
      from = 'fts JOIN items i ON i.rid = fts.rowid';
      where.unshift('fts MATCH ?');
      fromArgs.push(tokens.map((t) => `"${t.replace(/"/g, '')}"*`).join(' '));
      if (tag) {
        where.push('i.rid IN (SELECT rid FROM item_tags WHERE tag = ?)');
        args.push(tag);
      }
      const rel = `(-bm25(fts, 7.0, 4.0, 4.5, 2.5, 0.8, 0.6) + (${quality} - 50) / 25.0 + (CASE WHEN i.w > 0 THEN 0.3 ELSE 0 END))`;
      order =
        sort === 'quality' ? `i.qscore DESC NULLS LAST, ${rel} DESC`
        : sort === 'largest' ? 'i.w * i.h DESC, i.indexed_at DESC'
        : sort === 'newest' ? 'i.indexed_at DESC'
        : `${rel} DESC, i.indexed_at DESC`;
    } else if (tag) {
      // walk the topic's tag list in quality order: stops as soon as the page is full
      from = 'item_tags t JOIN items i ON i.rid = t.rid';
      where.unshift('t.tag = ?');
      fromArgs.push(tag);
      order =
        sort === 'quality' || sort === 'relevance' ? 't.q DESC, i.indexed_at DESC'
        : sort === 'largest' ? 'i.w * i.h DESC, i.indexed_at DESC'
        : 'i.indexed_at DESC';
    } else {
      from = 'items i';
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
      rows = this.st(`SELECT i.rid, i.data FROM ${from} ${whereSql} ORDER BY ${order} LIMIT ? OFFSET ?`).all(...allArgs, limit, offset) as Row[];
      // counting a million rows exactly is wasted work: cap it
      total = (this.st(`SELECT count(*) AS n FROM (SELECT 1 FROM ${from} ${whereSql} LIMIT 10000)`).get(...allArgs) as { n: number }).n;
    } catch {
      return { items: [], total: 0 };
    }
    return {
      items: rows.map((r) => ({ ...(JSON.parse(r.data) as IndexedImage), indexed: true })),
      total: Math.max(total, offset + rows.length),
    };
  }

  /** Mark items as wanted soon (shown in a feed): the quality worker probes them first. */
  prioritize(ids: string[]) {
    if (!ids.length) return;
    this.ensureLoaded();
    this.transaction(() => {
      for (const id of ids) this.st('UPDATE items SET prio = prio + 1 WHERE id = ? AND probe < 2').run(id);
    });
  }

  /** Items that still need (or should retry) a quality probe: wanted first, then newest. */
  nextToProbe(n: number): IndexedImage[] {
    this.ensureLoaded();
    const retryAfter = Date.now() - 7 * 86400_000;
    const rows = this.st(
      `SELECT rid, data FROM items INDEXED BY items_probe
       WHERE probe = 0 AND probeable = 1 AND (failed_at IS NULL OR failed_at < ?)
       ORDER BY prio DESC, rid DESC LIMIT ?`,
    ).all(retryAfter, n) as Row[];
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
      outer: for (let b = 0; b < bs.length; b++) {
        const cands = this.st('SELECT rid FROM dh WHERE band = ? AND val = ? LIMIT 64').all(b, bs[b]) as { rid: number }[];
        for (const c of cands) {
          if (seen.has(c.rid)) continue;
          seen.add(c.rid);
          const other = this.load(c.rid);
          if (!other?.quality || other.dupeOf) continue;
          if (hamming(other.quality.dhash, q.dhash) > 4) continue;
          if (q.score > other.quality.score) this.update(c.rid, other, { ...other, dupeOf: it.id });
          else it.dupeOf = other.id;
          break outer;
        }
      }
      this.st('UPDATE items SET prio = 0 WHERE rid = ?').run(rid);
      this.update(rid, before, it);
      this.indexHash(rid, q.dhash);
    });
    this.qualityCache = null;
  }

  private computeQualityStats() {
    const r = this.st(
      `SELECT sum(probe > 0) AS probed, sum(probe = 0 AND failed_at IS NULL) AS pending,
              sum(probe = 0 AND failed_at IS NOT NULL) AS failed, sum(dupe) AS dupes, sum(ai) AS ai FROM items`,
    ).get() as { probed: number | null; pending: number | null; failed: number | null; dupes: number | null; ai: number | null };
    const tiers: Record<string, number> = { excellent: 0, good: 0, fair: 0, poor: 0 };
    for (const t of this.st('SELECT tier, count(*) AS n FROM items WHERE tier IS NOT NULL GROUP BY tier').all() as { tier: string; n: number }[]) tiers[t.tier] = t.n;
    return { probed: r.probed ?? 0, pending: r.pending ?? 0, failed: r.failed ?? 0, dupes: r.dupes ?? 0, ai: r.ai ?? 0, tiers };
  }

  qualityStats() {
    this.ensureLoaded();
    const now = Date.now();
    if (!this.qualityCache || now - this.qualityCache.at > 15_000) this.qualityCache = { at: now, value: this.computeQualityStats() };
    return this.qualityCache.value;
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

  stats(): IndexStats {
    this.ensureLoaded();
    const now = Date.now();
    if (this.statsCache && now - this.statsCache.at < 20_000) return this.statsCache.stats;
    const info = getSourceInfos();
    const labelById = new Map<string, string>(info.map((s) => [s.id, s.label]));
    labelById.set('web', 'Web crawl');
    labelById.set('upload', 'Upload');
    const bySource = (this.st('SELECT source, count(*) AS n FROM items GROUP BY source ORDER BY n DESC').all() as { source: string; n: number }[]).map((r) => ({
      id: r.source as SourceId,
      label: labelById.get(r.source) ?? r.source,
      count: r.n,
    }));
    const topTags = (this.st('SELECT tag, n FROM tag_counts WHERE n > 0 ORDER BY n DESC, tag LIMIT 40').all() as { tag: string; n: number }[])
      .filter((t) => !IGNORED_TOP_TAGS.has(t.tag) && !/^\d+$/.test(t.tag))
      .slice(0, 16)
      .map((t) => ({ tag: t.tag, count: t.n }));
    const agg = this.st('SELECT count(*) AS n, sum(mature) AS m, max(indexed_at) AS last FROM items').get() as { n: number; m: number | null; last: number | null };
    let sizeBytes = 0;
    for (const f of [this.dbFile, `${this.dbFile}-wal`]) {
      try {
        if (fs.existsSync(f)) sizeBytes += fs.statSync(f).size;
      } catch {
        // ignore
      }
    }
    const stats: IndexStats = {
      total: agg.n,
      mature: agg.m ?? 0,
      queries: (this.st('SELECT count(*) AS n FROM queries').get() as { n: number }).n,
      channelsCrawled: (this.st('SELECT count(*) AS n FROM channels').get() as { n: number }).n,
      lastIndexedAt: agg.last,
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

  close() {
    this.stmts.clear();
    this.db?.close();
    this.db = null;
  }
}

/** 1 when the file itself carried AI-generation evidence (or the source labelled it). */
function aiFlag(it: IndexedImage): number {
  return itemAi(it) === 'ai' ? 1 : 0;
}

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
