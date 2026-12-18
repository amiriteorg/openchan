import fs from 'node:fs';
import path from 'node:path';
import type {
  IndexSearchResponse,
  IndexStats,
  IndexedImage,
  SourceId,
  WebImage,
} from '../src/types';
import { classifyWebImageMature } from '../src/lib/webCrawl';
import { getSourceInfos } from './sources';
import { hamming } from './quality';
import { keysOf } from '../src/lib/dedupe';
import { categorize } from '../src/lib/categories';

/** Add creative-topic tags ("web design", "typography"…) from the item's own text. */
function withTopics<T extends { title?: string; description?: string; tags?: string[]; via?: string; source?: string; sourceName?: string }>(it: T): T {
  const host = it.source === 'web' ? (it.sourceName || '').toLowerCase() : undefined;
  const topics = categorize([it.title, it.description, (it.tags ?? []).join(' '), it.via].filter(Boolean).join(' '), host);
  if (!topics.length) return it;
  const tags = it.tags ?? [];
  const add = topics.slice(0, 3).filter((t) => !tags.includes(t));
  return add.length ? { ...it, tags: [...tags, ...add].slice(0, 24) } : it;
}
import type { ImageQuality } from '../src/types';

/**
 * Local, persistent index of normalized image metadata.
 *
 * Items arrive from live searches (page one is indexed automatically) and from
 * the background crawler. Nothing is re-hosted: only metadata, tags and links
 * are stored, in data/index.json.
 */

interface QueryEntry {
  query: string;
  count: number;
  pageMask: number;
  at: number;
}

interface PersistedShape {
  version: number;
  savedAt: number;
  items: IndexedImage[];
  queries: { query: string; count: number; pageMask: number; at: number }[];
  crawledChannels: string[];
}

const MAX_ITEMS = 30000;
const MAX_QUERIES = 600;
const SAVE_DEBOUNCE = 700;
/** Tags that appear on nearly everything and add noise to the tag cloud. */
const IGNORED_TOP_TAGS = new Set(['web crawl']);

function dataDir(): string {
  return path.join(process.cwd(), 'data');
}

function indexFile(): string {
  return path.join(dataDir(), 'index.json');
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

class IndexStore {
  private items = new Map<string, IndexedImage>();
  /** canonical image key → item id (same picture under different ids/URLs) */
  private byKey = new Map<string, string>();
  private dedupedOnLoad = 0;
  private queries = new Map<string, QueryEntry>();
  private crawledChannels = new Set<string>();
  private saveTimer: NodeJS.Timeout | null = null;
  private loaded = false;
  private version = 0;
  private statsCache: { version: number; stats: IndexStats } | null = null;

  ensureLoaded() {
    if (this.loaded) return;
    this.loaded = true;
    try {
      const file = indexFile();
      if (!fs.existsSync(file)) return;
      const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as PersistedShape;
      if (raw && Array.isArray(raw.items)) {
        for (const it of raw.items) {
          if (it && typeof it.id === 'string' && it.thumbUrl) {
            const entry = withTopics({ ...it, queries: Array.isArray(it.queries) ? it.queries : [] });
            const dup = this.findByKeys(entry);
            if (dup && dup.id !== entry.id) {
              // collapse an older duplicate into the first copy we kept
              this.mergeInto(dup, entry);
              this.dedupedOnLoad++;
              continue;
            }
            this.items.set(entry.id, entry);
            this.indexKeys(entry);
          }
        }
      }
      if (raw && Array.isArray(raw.queries)) {
        for (const q of raw.queries) {
          if (q && typeof q.query === 'string') {
            this.queries.set(normalizeQueryKey(q.query), {
              query: q.query,
              count: Number(q.count) || 0,
              pageMask: Number(q.pageMask) || 0,
              at: Number(q.at) || Date.now(),
            });
          }
        }
      }
      if (raw && Array.isArray(raw.crawledChannels)) {
        for (const c of raw.crawledChannels) if (typeof c === 'string') this.crawledChannels.add(c);
      }
      // Re-classify everything on load so improved 18+ rules apply to old items.
      this.retagMature();
      if (this.dedupedOnLoad) this.scheduleSave();
    } catch {
      // Corrupt or unreadable index — start fresh without destroying the file until next save.
    }
  }

  /**
   * Re-run the mature classifier over the whole index. Tags are sticky (an
   * item that was explicitly rated mature stays mature) but previously missed
   * 18+ items get picked up. Fast: pure text/host checks, no network.
   */
  retagMature(): { checked: number; tagged: number } {
    this.ensureLoaded();
    let tagged = 0;
    let checked = 0;
    for (const item of this.items.values()) {
      checked++;
      if (item.mature) continue;
      if (!classifyWebImageMature(item)) continue;
      item.mature = true;
      const tags = item.tags ?? [];
      if (!tags.includes('nsfw')) item.tags = [...tags, 'nsfw'];
      if (!item.tags.includes('adult')) item.tags = [...item.tags, 'adult'];
      tagged++;
    }
    if (tagged > 0) {
      this.touch();
      this.scheduleSave();
    }
    return { checked, tagged };
  }

  private touch() {
    this.version++;
    this.statsCache = null;
  }

  /** Add or merge a web image into the index. Returns true when it was new. */
  add(item: WebImage, query: string, page = 1): boolean {
    this.ensureLoaded();
    const effectiveMature = item.mature === true || classifyWebImageMature(item);
    if (effectiveMature && item.mature !== true) {
      const tags = item.tags ?? [];
      item = {
        ...item,
        mature: true,
        tags: tags.includes('nsfw') ? tags : [...tags, 'nsfw', 'adult'],
      };
    }
    const q = query.trim();
    const now = Date.now();
    let existing = this.items.get(item.id);
    if (!existing) {
      // the same picture under another id (other source, size variant, federated copy)
      const dup = this.findByKeys(item);
      if (dup) {
        this.mergeInto(dup, { ...item, queries: q ? [q] : [] });
        this.touch();
        this.scheduleSave();
        return false;
      }
    }
    existing = existing as IndexedImage | undefined;
    if (existing) {
      let changed = false;
      if (q && !existing.queries.some((x) => x.toLowerCase() === q.toLowerCase())) {
        existing.queries = [...existing.queries, q].slice(-10);
        changed = true;
      }
      if (item.mature && !existing.mature) {
        existing.mature = true;
        changed = true;
      }
      // Fill in any metadata that was missing on the first pass.
      if (!existing.description && item.description) {
        existing.description = item.description;
        changed = true;
      }
      if ((!existing.tags || existing.tags.length === 0) && item.tags?.length) {
        existing.tags = item.tags;
        changed = true;
      }
      if (!existing.width && item.width) {
        existing.width = item.width;
        existing.height = item.height;
        changed = true;
      }
      if (changed) {
        this.touch();
        this.touchQuery(q, 0, page);
        this.scheduleSave();
      }
      return false;
    }
    if (this.items.size >= MAX_ITEMS) this.pruneOldest(1500);
    const entry: IndexedImage = {
      ...withTopics(item),
      indexed: true,
      mature: item.mature === true ? true : undefined,
      queries: q ? [q] : [],
      indexedAt: now,
    };
    this.items.set(entry.id, entry);
    this.indexKeys(entry);
    this.touch();
    if (q) this.touchQuery(q, 1, page);
    this.scheduleSave();
    return true;
  }

  private touchQuery(query: string, added: number, page: number) {
    const trimmed = query.trim();
    if (!trimmed) return;
    const key = normalizeQueryKey(trimmed);
    const pageBit = 1 << Math.min(Math.max(page - 1, 0), 29);
    const cur = this.queries.get(key);
    if (cur) {
      cur.count += added;
      cur.pageMask |= pageBit;
      cur.at = Date.now();
      cur.query = trimmed;
    } else {
      this.queries.set(key, { query: trimmed, count: added, pageMask: pageBit, at: Date.now() });
      while (this.queries.size > MAX_QUERIES) {
        // Drop the least recently touched query.
        let oldestKey: string | null = null;
        let oldestAt = Infinity;
        for (const [k, v] of this.queries) {
          if (v.at < oldestAt) {
            oldestAt = v.at;
            oldestKey = k;
          }
        }
        if (!oldestKey) break;
        this.queries.delete(oldestKey);
      }
    }
  }

  private pruneOldest(count: number) {
    const sorted = [...this.items.values()].sort((a, b) => a.indexedAt - b.indexedAt);
    for (let i = 0; i < Math.min(count, sorted.length); i++) {
      this.items.delete(sorted[i].id);
      for (const k of keysOf(sorted[i])) if (this.byKey.get(k) === sorted[i].id) this.byKey.delete(k);
    }
  }

  private findByKeys(item: { originalUrl?: string; fullUrl?: string; thumbUrl?: string }): IndexedImage | undefined {
    for (const k of keysOf(item)) {
      const id = this.byKey.get(k);
      const hit = id ? this.items.get(id) : undefined;
      if (hit) return hit;
    }
    return undefined;
  }

  private indexKeys(item: IndexedImage) {
    for (const k of keysOf(item)) if (!this.byKey.has(k)) this.byKey.set(k, item.id);
  }

  /** Fold a duplicate's queries/metadata into the copy we keep. */
  private mergeInto(keep: IndexedImage, dup: { queries?: string[]; tags?: string[]; width?: number; height?: number; description?: string; mature?: boolean }) {
    for (const q of dup.queries ?? []) if (!keep.queries.some((x) => x.toLowerCase() === q.toLowerCase())) keep.queries.push(q);
    keep.queries = keep.queries.slice(-10);
    if (!keep.description && dup.description) keep.description = dup.description;
    if ((!keep.width || (dup.width ?? 0) > keep.width) && dup.width && dup.height && !keep.quality) {
      keep.width = dup.width;
      keep.height = dup.height;
    }
    if (dup.mature) keep.mature = true;
  }

  dedupeStats() {
    return { keys: this.byKey.size, collapsedOnLoad: this.dedupedOnLoad };
  }

  markChannels(ids: string[]) {
    this.ensureLoaded();
    let changed = false;
    for (const id of ids) {
      if (!this.crawledChannels.has(id)) {
        this.crawledChannels.add(id);
        changed = true;
      }
    }
    if (changed) {
      this.touch();
      this.scheduleSave();
    }
  }

  /** Export a plain snapshot for backups. */
  exportSnapshot(): {
    version: number;
    savedAt: number;
    items: IndexedImage[];
    queries: { query: string; count: number; pageMask: number; at: number }[];
    crawledChannels: string[];
  } {
    this.ensureLoaded();
    return {
      version: 1,
      savedAt: Date.now(),
      items: [...this.items.values()],
      queries: [...this.queries.values()],
      crawledChannels: [...this.crawledChannels],
    };
  }

  get size(): number {
    this.ensureLoaded();
    return this.items.size;
  }

  has(id: string): boolean {
    this.ensureLoaded();
    return this.items.has(id);
  }

  clear() {
    this.ensureLoaded();
    this.items.clear();
    this.byKey.clear();
    this.queries.clear();
    this.crawledChannels.clear();
    this.touch();
    this.saveNow();
  }

  search(params: {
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
    sort?: 'relevance' | 'newest' | 'largest' | 'quality';
    limit?: number;
    offset?: number;
  }): IndexSearchResponse {
    this.ensureLoaded();
    const limit = Math.min(Math.max(params.limit ?? 48, 1), 120);
    const offset = Math.max(params.offset ?? 0, 0);
    const tokens = tokenize(params.q ?? '');
    const phrase = (params.q ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
    const tagFilter = params.tag ? params.tag.toLowerCase() : null;
    const sourceFilter = params.source || null;
    const queryFilter = params.query ? normalizeQueryKey(params.query) : null;
    const allowMature = !!params.mature;
    const orientation = params.orientation;
    const minDim = Math.max(0, Number(params.minDim) || 0);
    const sort = params.sort || 'relevance';
    const minQuality = Math.max(0, Number(params.minQuality) || 0);
    const tierFilter = params.tier || null;
    const scored: { item: IndexedImage; score: number }[] = [];

    for (const item of this.items.values()) {
      if (item.mature && !allowMature) continue;
      if (item.dupeOf && !params.includeDupes) continue;
      if (minQuality > 0 && (item.quality?.score ?? 0) < minQuality) continue;
      if (tierFilter && item.quality?.tier !== tierFilter) continue;
      if (sourceFilter && item.source !== sourceFilter) continue;
      if (queryFilter && !item.queries.some((x) => normalizeQueryKey(x) === queryFilter)) continue;
      const tagList = (item.tags ?? []).map((t) => t.toLowerCase());
      if (tagFilter && !tagList.includes(tagFilter)) continue;

      const w = Number(item.width) || 0;
      const h = Number(item.height) || 0;
      const hasDims = w > 0 && h > 0;
      if (minDim > 0 && (!hasDims || Math.max(w, h) < minDim)) continue;
      if (orientation) {
        if (!hasDims) continue;
        const a = w / h;
        if (orientation === 'landscape' && !(a > 1.08)) continue;
        if (orientation === 'portrait' && !(a < 0.92)) continue;
        if (orientation === 'square' && (a < 0.92 || a > 1.08)) continue;
      }

      if (!tokens.length) {
        scored.push({ item, score: 1 });
        continue;
      }
      const title = (item.title || '').toLowerCase();
      const creator = (item.creator || '').toLowerCase();
      const desc = (item.description || '').toLowerCase();
      const sourceName = (item.sourceName || '').toLowerCase();
      const queriesJoined = item.queries.join(' ').toLowerCase();
      const tagsJoined = tagList.join(' ');
      const all = `${title} ${creator} ${desc} ${sourceName} ${queriesJoined} ${tagsJoined}`;
      let score = 0;
      let missing = false;
      if (phrase) {
        if (title.includes(phrase)) score += 7;
        else if (queriesJoined.includes(phrase)) score += 5.5;
        else if (tagsJoined.includes(phrase)) score += 4.5;
      }
      for (const tok of tokens) {
        if (!all.includes(tok)) {
          missing = true;
          break;
        }
        if (title.includes(tok)) score += 3;
        if (tagList.includes(tok)) score += 3.5;
        else if (tagsJoined.includes(tok)) score += 2;
        if (creator.includes(tok)) score += 2;
        if (queriesJoined.includes(tok)) score += 2.5;
        if (sourceName.includes(tok)) score += 0.8;
        if (desc.includes(tok)) score += 0.5;
        // small boost for word-start matches in title
        if (new RegExp(`(^|[^\\p{L}\\p{N}])${tok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'u').test(title)) {
          score += 1;
        }
      }
      if (missing || score <= 0) continue;
      // Favour complete metadata and measured quality.
      if (hasDims) score += 0.3 + Math.min(0.4, Math.log10(w * h) / 16);
      if (item.quality) score += (item.quality.score - 50) / 40;
      scored.push({ item, score });
    }

    const pixelsOf = (item: IndexedImage) => {
      const w = Number(item.width) || 0;
      const h = Number(item.height) || 0;
      return w > 0 && h > 0 ? w * h : 0;
    };
    if (sort === 'quality') {
      scored.sort((a, b) => (b.item.quality?.score ?? -1) - (a.item.quality?.score ?? -1) || b.score - a.score);
    } else if (sort === 'largest') {
      scored.sort(
        (a, b) =>
          pixelsOf(b.item) - pixelsOf(a.item) ||
          b.item.indexedAt - a.item.indexedAt ||
          b.score - a.score,
      );
    } else if (sort === 'newest') {
      scored.sort((a, b) => b.item.indexedAt - a.item.indexedAt || b.score - a.score);
    } else {
      scored.sort((a, b) => b.score - a.score || b.item.indexedAt - a.item.indexedAt);
    }
    const total = scored.length;
    const items = scored
      .slice(offset, offset + limit)
      .map(({ item }) => ({ ...item, indexed: true }));
    return { items, total };
  }

  /** Items that still need (or should retry) a quality probe, newest first. */
  nextToProbe(n: number): IndexedImage[] {
    this.ensureLoaded();
    const retryAfter = Date.now() - 7 * 86400_000;
    const out: IndexedImage[] = [];
    const all = [...this.items.values()];
    for (let i = all.length - 1; i >= 0 && out.length < n; i--) {
      const it = all[i];
      if (it.quality || it.source === 'upload') continue;
      if (it.probeFailedAt && it.probeFailedAt > retryAfter) continue;
      if (!/^https?:/.test(it.fullUrl || it.thumbUrl || '')) continue;
      out.push(it);
    }
    // second pass: items probed before AI evidence was collected
    for (let i = all.length - 1; i >= 0 && out.length < n; i--) {
      const it = all[i];
      if (it.quality && !it.quality.ai && /^https?:/.test(it.fullUrl || it.thumbUrl || '')) out.push(it);
    }
    return out;
  }

  applyQuality(id: string, q: ImageQuality | null) {
    const it = this.items.get(id);
    if (!it) return;
    if (!q) {
      it.probeFailedAt = Date.now();
      this.scheduleSave();
      return;
    }
    it.quality = q;
    it.probeFailedAt = undefined;
    it.width = q.width;
    it.height = q.height;
    const derived = new Set(['4k', '2k', 'full hd', 'hd', 'low-res', 'graphic', 'photo', 'blurry', 'sharp', 'panorama', 'landscape', 'tall', 'portrait', 'square', 'monochrome', 'vivid', 'dark', 'light', 'transparent', 'black', 'white', 'grey', 'brown', 'red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'pink', 'wide', 'high-res']);
    it.tags = [...(it.tags ?? []).filter((t) => !derived.has(t)), ...q.tags].slice(0, 24);
    // near-duplicate collapse: keep the better-scoring copy visible
    for (const other of this.items.values()) {
      if (other === it || !other.quality || other.dupeOf) continue;
      if (hamming(other.quality.dhash, q.dhash) <= 4) {
        if (q.score > other.quality.score) other.dupeOf = it.id;
        else it.dupeOf = other.id;
        break;
      }
    }
    this.touch();
    this.scheduleSave();
  }

  qualityStats() {
    let probed = 0, pending = 0, failed = 0, dupes = 0;
    const tiers: Record<string, number> = { excellent: 0, good: 0, fair: 0, poor: 0 };
    for (const it of this.items.values()) {
      if (it.quality) {
        probed++;
        tiers[it.quality.tier]++;
      } else if (it.probeFailedAt) failed++;
      else pending++;
      if (it.dupeOf) dupes++;
    }
    return { probed, pending, failed, dupes, tiers };
  }

  getQueries(): { query: string; count: number; pages: number; at: number }[] {
    this.ensureLoaded();
    return [...this.queries.values()]
      .map((q) => ({
        query: q.query,
        count: q.count,
        pages: popcount(q.pageMask),
        at: q.at,
      }))
      .sort((a, b) => b.at - a.at);
  }

  stats(): IndexStats {
    this.ensureLoaded();
    if (this.statsCache && this.statsCache.version === this.version) {
      return this.statsCache.stats;
    }
    const info = getSourceInfos();
    const labelById = new Map<string, string>(info.map((s) => [s.id, s.label]));
    labelById.set('web', 'Web crawl');
    labelById.set('upload', 'Upload');
    const counts = new Map<string, number>();
    const tagCounts = new Map<string, number>();
    let mature = 0;
    let lastIndexedAt: number | null = null;
    for (const item of this.items.values()) {
      counts.set(item.source, (counts.get(item.source) ?? 0) + 1);
      if (item.mature) mature++;
      if (!lastIndexedAt || item.indexedAt > lastIndexedAt) lastIndexedAt = item.indexedAt;
      for (const t of item.tags ?? []) {
        const key = t.toLowerCase();
        if (IGNORED_TOP_TAGS.has(key) || /^\d+$/.test(key)) continue;
        tagCounts.set(key, (tagCounts.get(key) ?? 0) + 1);
      }
    }
    const bySource = [...counts.entries()]
      .map(([id, count]) => ({
        id: id as SourceId,
        label: labelById.get(id) ?? id,
        count,
      }))
      .sort((a, b) => b.count - a.count);
    const topTags = [...tagCounts.entries()]
      .map(([tag, count]) => ({ tag, count }))
      .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag))
      .slice(0, 16);
    let sizeBytes = 0;
    try {
      if (fs.existsSync(indexFile())) sizeBytes = fs.statSync(indexFile()).size;
    } catch {
      // ignore
    }
    const stats: IndexStats = {
      total: this.items.size,
      mature,
      queries: this.queries.size,
      channelsCrawled: this.crawledChannels.size,
      lastIndexedAt,
      sizeBytes,
      bySource,
      topTags,
      quality: this.qualityStats(),
    };
    this.statsCache = { version: this.version, stats };
    return stats;
  }

  scheduleSave() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.saveNow();
    }, SAVE_DEBOUNCE);
    this.saveTimer.unref?.();
  }

  saveNow() {
    this.ensureLoaded();
    try {
      const dir = dataDir();
      fs.mkdirSync(dir, { recursive: true });
      const payload: PersistedShape = {
        version: 1,
        savedAt: Date.now(),
        items: [...this.items.values()],
        queries: [...this.queries.values()],
        crawledChannels: [...this.crawledChannels],
      };
      const file = indexFile();
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(payload));
      fs.renameSync(tmp, file);
      this.statsCache = null;
    } catch {
      // Disk might be read-only; the in-memory index still works for the session.
    }
  }

  flush() {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    this.saveNow();
  }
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

// Best-effort flush when the Node process exits.
process.once('beforeExit', () => {
  try {
    indexStore.flush();
  } catch {
    // ignore
  }
});
process.once('SIGINT', () => {
  try {
    indexStore.flush();
  } catch {
    // ignore
  }
  process.exit(0);
});
process.once('SIGTERM', () => {
  try {
    indexStore.flush();
  } catch {
    // ignore
  }
  process.exit(0);
});
