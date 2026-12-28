import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';

// one libvips thread per resize, many resizes side by side (one per core, turns.ts): measured ~15% faster under load than a few resizes each fanning out to every core.
// libvips' own operation cache only holds memory here: every variant is cached as bytes below.
sharp.concurrency(1);
sharp.cache(false);
import { turn, turnLoad, type Rank } from './turns';
import { USER_AGENT, readCapped, safeFetch } from './util';
import { stripTracking } from '../src/lib/dedupe';
import { openverseToken } from './sources';
import { hit, ruleNum, ruleOn } from './rules';

/**
 * Same-origin image proxy with a two-tier cache and on-the-fly resizing.
 *
 * Every remote image is relayed through /api/img so the browser can draw it to a
 * canvas (palette extraction + PNG export) without tainting, and so upstream
 * hosts never see the user's IP or cookies.
 *
 * - Default mode: only hosts belonging to OpenChan's search sources are allowed.
 * - `?any=1` mode: used for images found by the indiscriminate web crawler on
 *   arbitrary sites (including adult sites). Any public http(s) image URL is
 *   accepted; an optional `ref` page URL is sent as the Referer header so
 *   hotlink-protected sites still serve their images.
 * - `?w=480&q=78&f=webp` resizes/re-encodes with sharp. Grid thumbnails fetch
 *   only what they need (WebP, ~4-10x smaller than the original), while the
 *   lightbox asks for a larger width. GIF/SVG pass through untouched.
 *
 * Cache layers:
 *   1. In-memory LRU for resized variants (768 MB) + raw upstream buffers (160 MB).
 *   2. On-disk cache under data/image-cache (survives restarts; 6 GB by default,
 *      the image-cache rule in Admin → Rules), least recently used out first.
 *   3. Browser / Service Worker cache via immutable Cache-Control + ETag.
 * Concurrent requests for the same URL/variant are coalesced into one fetch.
 */

const ALLOWED_HOSTS = new Set([
  'upload.wikimedia.org',
  'openi.nlm.nih.gov',
  'cdn.bsky.app',
  'video.bsky.app',
  'd2w9rnfcy7mm78.cloudfront.net',
  'images.are.na',
  'iiif.wellcomecollection.org',
  'cdn.polyhaven.com',
  'thumb.wikimedia.org',
  'commons.wikimedia.org',
  'live.staticflickr.com',
  'openaccess-cdn.clevelandart.org',
  'images.metmuseum.org',
  'images-assets.nasa.gov',
  'covers.openlibrary.org',
  'th.wallhaven.cc',
  'w.wallhaven.cc',
  'api.openverse.org',
  'api.europeana.eu',
  'static.tvmaze.com',
  'images.pexels.com',
  'images.unsplash.com',
  'image.tmdb.org',
  'www.artic.edu',
  'framemark.vam.ac.uk',
  'cdn.donmai.us',
  'danbooru.donmai.us',
  'archive.org',
  // app and website screens (server/apps.ts)
  'dl.flathub.org',
  'ts.w.org',
]);

const ALLOWED_SUFFIXES = [
  '.wikimedia.org',
  '.staticflickr.com',
  '.mzstatic.com',
  '.dzcdn.net',
  '.pixabay.com',
  '.giphy.com',
  '.artic.edu',
  '.vam.ac.uk',
  '.donmai.us',
  '.archive.org',
  '.si.edu',
];

export function isAllowedImageUrl(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:') return false;
  if (url.username || url.password) return false;
  const host = url.hostname.toLowerCase();
  if (ALLOWED_HOSTS.has(host)) return true;
  if (host === 'pixabay.com') return true;
  return ALLOWED_SUFFIXES.some((suffix) => host.endsWith(suffix));
}

/** Any plain http(s) URL without credentials — used by the web crawler proxy mode. */
export function isAnyImageUrl(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  if (url.username || url.password) return false;
  return true;
}

function cleanReferer(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  try {
    const u = new URL(raw);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return undefined;
    if (u.username || u.password) return undefined;
    return u.toString();
  } catch {
    return undefined;
  }
}

export interface ImageTransform {
  /** Target width in pixels (height follows the source aspect ratio). */
  width?: number;
  /** Encoder quality, 35-95. */
  quality?: number;
  /** Output format. Defaults to WebP whenever a width is requested. */
  format?: 'webp' | 'jpeg' | 'png' | 'original';
}

interface CacheEntry {
  body: Buffer;
  type: string;
  bytes: number;
  etag: string;
}

interface RawImage {
  body: Buffer;
  type: string;
}

const MAX_BYTES = 768 * 1024 * 1024;
const MAX_RAW_BYTES = 160 * 1024 * 1024;
const MAX_IMAGE_BYTES = 32 * 1024 * 1024;
/** the on-disk cache cap, from the admin's Rules (GB) */
const MAX_DISK = () => ruleNum('image-cache') * 1024 ** 3;
const DISK_DIR = path.join(process.cwd(), 'data', 'image-cache');

const cache = new Map<string, CacheEntry>();
let cachedBytes = 0;

const rawCache = new Map<string, RawImage>();
let rawCachedBytes = 0;

const stats = { memoryHits: 0, diskHits: 0, misses: 0, upstreamFailures: 0, diskBytes: 0, diskWrites: 0, contentDedupeHits: 0, prefetched: 0, seeded: 0 };

/*
 * Content addressing: a variant is stored once per (sha256 of the original
 * bytes, transform). Request keys (URL + transform) are only aliases to it, so
 * the same picture fetched through different URLs is encoded and stored once.
 */
const aliases = new Map<string, string>();
const MAX_ALIASES = 200_000;
function setAlias(key: string, contentKey: string) {
  if (key === contentKey) return;
  aliases.delete(key);
  aliases.set(key, contentKey);
  if (aliases.size > MAX_ALIASES) aliases.delete(aliases.keys().next().value as string);
}
const aliasFile = (key: string) => path.join(DISK_DIR, `${diskKey(key)}.alias`);
async function readAlias(key: string): Promise<string | null> {
  const mem = aliases.get(key);
  if (mem) return mem;
  try {
    const target = (await fs.readFile(aliasFile(key), 'utf8')).trim();
    if (target) setAlias(key, target);
    return target || null;
  } catch {
    return null;
  }
}
/**
 * Alias files are tiny but each costs a disk block and an inode: unique URLs
 * could pile up millions of them outside the byte budget. Keep a count, oldest
 * first, and trim past the cap.
 */
const MAX_ALIAS_FILES = Number(process.env.OPENCHAN_IMG_ALIAS_MAX) || 400_000;
const aliasFiles = new Map<string, number>(); // file name → mtime, oldest first
let trimmingAliases = false;
async function trimAliases() {
  if (trimmingAliases || aliasFiles.size <= MAX_ALIAS_FILES) return;
  trimmingAliases = true;
  try {
    const drop = aliasFiles.size - Math.floor(MAX_ALIAS_FILES * 0.9);
    let n = 0;
    for (const name of aliasFiles.keys()) {
      if (n++ >= drop) break;
      aliasFiles.delete(name);
      await fs.rm(path.join(DISK_DIR, name), { force: true }).catch(() => {});
    }
  } finally {
    trimmingAliases = false;
  }
}
async function writeAlias(key: string, contentKey: string) {
  setAlias(key, contentKey);
  try {
    await fs.mkdir(DISK_DIR, { recursive: true });
    await fs.writeFile(aliasFile(key), contentKey);
    const name = path.basename(aliasFile(key));
    aliasFiles.delete(name);
    aliasFiles.set(name, Date.now());
    if (aliasFiles.size > MAX_ALIAS_FILES) void trimAliases();
  } catch {
    /* best effort */
  }
}

function getCached(url: string): CacheEntry | undefined {
  const hit = cache.get(url);
  if (!hit) return undefined;
  // Refresh recency for LRU eviction.
  cache.delete(url);
  cache.set(url, hit);
  return hit;
}

function putCached(url: string, entry: CacheEntry) {
  if (cache.has(url)) return;
  cache.set(url, entry);
  cachedBytes += entry.bytes;
  while (cachedBytes > MAX_BYTES && cache.size > 0) {
    const oldestKey = cache.keys().next().value as string | undefined;
    if (!oldestKey) break;
    const old = cache.get(oldestKey);
    cache.delete(oldestKey);
    if (old) cachedBytes -= old.bytes;
  }
}

function getRaw(key: string): RawImage | undefined {
  const hit = rawCache.get(key);
  if (!hit) return undefined;
  rawCache.delete(key);
  rawCache.set(key, hit);
  return hit;
}

function putRaw(key: string, image: RawImage) {
  if (rawCache.has(key)) return;
  rawCache.set(key, image);
  rawCachedBytes += image.body.byteLength;
  while (rawCachedBytes > MAX_RAW_BYTES && rawCache.size > 0) {
    const oldestKey = rawCache.keys().next().value as string | undefined;
    if (!oldestKey) break;
    const old = rawCache.get(oldestKey);
    rawCache.delete(oldestKey);
    if (old) rawCachedBytes -= old.body.byteLength;
  }
}

/* ------------------------------------------------------------------ */
/* Disk cache                                                          */
/* ------------------------------------------------------------------ */

const diskKey = (key: string) => crypto.createHash('sha256').update(key).digest('hex');
const diskFile = (key: string) => path.join(DISK_DIR, `${diskKey(key)}.bin`);
const diskMetaFile = (key: string) => path.join(DISK_DIR, `${diskKey(key)}.json`);

async function readDisk(key: string): Promise<CacheEntry | null> {
  try {
    const [buf, metaRaw] = await Promise.all([
      fs.readFile(diskFile(key)),
      fs.readFile(diskMetaFile(key), 'utf8').catch(() => ''),
    ]);
    if (!buf.byteLength) return null;
    let type = 'image/jpeg';
    let etag = '';
    try {
      const meta = JSON.parse(metaRaw) as { type?: string; etag?: string };
      if (meta.type) type = meta.type;
      if (meta.etag) etag = meta.etag;
    } catch {
      // meta is optional
    }
    return { body: buf, type, bytes: buf.byteLength, etag: etag || makeEtag(key) };
  } catch {
    return null;
  }
}

/*
 * Disk budget. The directory is scanned once at startup into an in-memory
 * index (oldest first); after that every write and hit just updates the index,
 * so pruning never has to re-list a directory of a hundred thousand files.
 */
const diskIndex = new Map<string, number>();
let diskIndexReady = false;
let pruning = false;

function noteDisk(base: string, bytes: number) {
  const prev = diskIndex.get(base);
  if (prev !== undefined) {
    stats.diskBytes -= prev;
    diskIndex.delete(base);
  }
  diskIndex.set(base, bytes);
  stats.diskBytes += bytes;
  if (diskIndexReady && stats.diskBytes > MAX_DISK()) void pruneDisk();
}

function touchDisk(key: string) {
  const base = diskKey(key);
  const bytes = diskIndex.get(base);
  if (bytes === undefined) return;
  diskIndex.delete(base);
  diskIndex.set(base, bytes);
}

async function writeDisk(key: string, entry: CacheEntry): Promise<void> {
  try {
    await fs.mkdir(DISK_DIR, { recursive: true });
    const base = diskKey(key);
    const tmp = path.join(DISK_DIR, `.${base}.tmp`);
    await fs.writeFile(tmp, entry.body);
    await fs.rename(tmp, diskFile(key));
    await fs.writeFile(
      diskMetaFile(key),
      JSON.stringify({ type: entry.type, etag: entry.etag, at: Date.now(), bytes: entry.bytes }),
    );
    stats.diskWrites++;
    noteDisk(base, entry.bytes);
  } catch {
    // Disk is best-effort — memory cache still works.
  }
}

/** Drop least-recently-used files until the cache is back under 85% of its budget. */
async function pruneDisk(): Promise<void> {
  if (pruning) return;
  pruning = true;
  try {
    for (const [base, bytes] of diskIndex) {
      if (stats.diskBytes <= MAX_DISK() * 0.85) break;
      diskIndex.delete(base);
      stats.diskBytes -= bytes;
      await fs.rm(path.join(DISK_DIR, `${base}.bin`), { force: true }).catch(() => {});
      await fs.rm(path.join(DISK_DIR, `${base}.json`), { force: true }).catch(() => {});
    }
  } finally {
    pruning = false;
  }
}

/** One pass over the directory at startup: sizes and ages into the index, stale aliases out. */
async function scanDisk(): Promise<void> {
  try {
    const names = await fs.readdir(DISK_DIR);
    const aliasCutoff = Date.now() - 30 * 86400_000;
    const found: { base: string; size: number; mtime: number }[] = [];
    const aliasFound: { name: string; mtime: number }[] = [];
    // a few at a time, with a breath between: at full tilt this held visitors up for a minute after a restart
    for (let i = 0; i < names.length; i += 80) {
      if (i) await new Promise((r) => setTimeout(r, 6));
      await Promise.all(
        names.slice(i, i + 80).map(async (n) => {
          const isBin = n.endsWith('.bin');
          if (!isBin && !n.endsWith('.alias')) return;
          const st = await fs.stat(path.join(DISK_DIR, n)).catch(() => null);
          if (!st) return;
          if (isBin) found.push({ base: n.slice(0, -4), size: st.size, mtime: st.mtimeMs });
          else if (st.mtimeMs < aliasCutoff) await fs.rm(path.join(DISK_DIR, n), { force: true }).catch(() => {});
          else aliasFound.push({ name: n, mtime: st.mtimeMs });
        }),
      );
    }
    found.sort((a, b) => a.mtime - b.mtime);
    // entries written while scanning are newer than anything found on disk
    const written = [...diskIndex];
    diskIndex.clear();
    stats.diskBytes = 0;
    for (const f of found) noteDisk(f.base, f.size);
    for (const [base, bytes] of written) noteDisk(base, bytes);
    const recent = [...aliasFiles];
    aliasFiles.clear();
    for (const a of aliasFound.sort((x, y) => x.mtime - y.mtime)) aliasFiles.set(a.name, a.mtime);
    for (const [name, t] of recent) {
      aliasFiles.delete(name);
      aliasFiles.set(name, t);
    }
    void trimAliases();
  } catch {
    // no cache directory yet
  }
  diskIndexReady = true;
  if (stats.diskBytes > MAX_DISK()) await pruneDisk();
}

export function getProxyCacheStats() {
  return {
    memoryEntries: cache.size,
    memoryBytes: cachedBytes,
    rawEntries: rawCache.size,
    rawBytes: rawCachedBytes,
    aliases: aliases.size,
    diskFiles: diskIndex.size,
    diskBudget: MAX_DISK(),
    warmQueue: warmQueue.length,
    turns: turnLoad(),
    ...stats,
  };
}

/** Build the disk index in the background at module load. */
void scanDisk();

/* ------------------------------------------------------------------ */
/* Relay + resize                                                      */
/* ------------------------------------------------------------------ */

function makeEtag(key: string): string {
  return `"oc-${crypto.createHash('sha1').update(key).digest('hex').slice(0, 20)}"`;
}

export type ProxyResult =
  | { ok: true; body: Buffer; type: string; etag: string; cache: 'memory' | 'disk' | 'miss' }
  | { ok: false; status: number; message: string };

type RawResult =
  | { ok: true; body: Buffer; type: string }
  | { ok: false; status: number; message: string };

const inflight = new Map<string, Promise<ProxyResult>>();
/** Pictures being fetched and resized right now for someone's screen (background quality checks yield to them). */
let liveWork = 0;
export const liveImageWork = () => liveWork;
const rawInflight = new Map<string, Promise<RawResult>>();

/**
 * Upstream failures, remembered for a while: a dead link used to cost every visitor
 * (and every tile retry) the full upstream timeout again.
 */
const rawFailed = new Map<string, { at: number; ttl: number; status: number; message: string }>();
function noteFailure(key: string, r: { status: number; message: string }) {
  if (r.status === 403 || r.status === 413) return;
  rawFailed.set(key, { at: Date.now(), ttl: r.status === 404 ? 30 * 60_000 : 2 * 60_000, status: r.status, message: r.message });
  while (rawFailed.size > 20_000) rawFailed.delete(rawFailed.keys().next().value as string);
}

async function fetchRaw(raw: string, opts: { referer?: string }): Promise<RawResult> {
  const rawKey = opts.referer ? `raw::${opts.referer}::${raw}` : `raw::${raw}`;
  const cached = getRaw(rawKey);
  if (cached) return { ok: true, ...cached };
  const pending = rawInflight.get(rawKey);
  if (pending) return pending;
  const failed = rawFailed.get(rawKey);
  if (failed) {
    if (Date.now() - failed.at < failed.ttl) return { ok: false, status: failed.status, message: failed.message };
    rawFailed.delete(rawKey);
  }

  const work = (async (): Promise<RawResult> => {
    try {
      const headers: Record<string, string> = {
        'User-Agent': USER_AGENT,
        Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.8',
      };
      let referer = cleanReferer(opts.referer);
      if (!referer) {
        try {
          referer = `${new URL(raw).origin}/`;
        } catch {
          referer = undefined;
        }
      }
      // Some museum CDNs (Art Institute of Chicago) reject non-browser UAs.
      if (/artic\.edu$/i.test(new URL(raw).hostname)) {
        headers['User-Agent'] =
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0 Safari/537.36';
      }
      if (referer) headers.Referer = referer;
      // Openverse throttles anonymous thumbnail requests hard (429 on most tiles): sign in
      if (new URL(raw).hostname === 'api.openverse.org') {
        const token = await openverseToken().catch(() => null);
        if (token) headers.Authorization = `Bearer ${token}`;
      }

      const res = await safeFetch(raw, {
        headers,
        signal: AbortSignal.timeout(12_000),
      });
      if (!res.ok) {
        try {
          await res.body?.cancel();
        } catch {
          // ignore
        }
        stats.upstreamFailures++;
        return { ok: false, status: res.status === 404 ? 404 : 502, message: `Upstream ${res.status}` };
      }
      let type = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      // some image servers (Mia's S3 bucket) send no type at all: go by the file's extension
      if (!type || type === 'application/octet-stream' || type === 'binary/octet-stream') {
        const ext = /\.(jpe?g|png|gif|webp)$/i.exec(new URL(raw).pathname)?.[1]?.toLowerCase();
        if (ext) type = `image/${ext === 'jpg' ? 'jpeg' : ext}`;
      }
      if (!type.startsWith('image/')) {
        try {
          await res.body?.cancel();
        } catch {
          // ignore
        }
        stats.upstreamFailures++;
        return { ok: false, status: 502, message: 'Upstream did not return an image' };
      }
      const len = parseInt(res.headers.get('content-length') || '0', 10);
      if (len > MAX_IMAGE_BYTES) {
        try {
          await res.body?.cancel();
        } catch {
          // ignore
        }
        return { ok: false, status: 413, message: 'Image too large to relay' };
      }
      // streamed with a cap: a missing Content-Length can't make us buffer an endless body
      let body: Buffer;
      try {
        body = await readCapped(res, MAX_IMAGE_BYTES);
      } catch (e) {
        if ((e as { code?: string }).code === 'ETOOLARGE') return { ok: false, status: 413, message: 'Image too large to relay' };
        throw e;
      }
      putRaw(rawKey, { body, type });
      return { ok: true, body, type };
    } catch (err) {
      if (err instanceof Error && err.message.startsWith('blocked:')) {
        return { ok: false, status: 403, message: 'Address not allowed' };
      }
      stats.upstreamFailures++;
      const msg =
        err instanceof Error && /timeout|aborted/i.test(err.message)
          ? 'Upstream timed out'
          : 'Upstream unreachable';
      return { ok: false, status: 504, message: msg };
    }
  })();

  rawInflight.set(rawKey, work);
  try {
    const r = await work;
    if (!r.ok) noteFailure(rawKey, r);
    return r;
  } finally {
    rawInflight.delete(rawKey);
  }
}

async function shapeImage(
  body: Buffer,
  type: string,
  transform: ImageTransform | undefined,
  rank: Rank,
): Promise<{ body: Buffer; type: string }> {
  if (!transform) return { body, type };
  const width = transform.width ? Math.max(32, Math.min(4096, Math.round(transform.width))) : undefined;
  const format =
    transform.format && transform.format !== 'original'
      ? transform.format
      : width
        ? 'webp'
        : 'original';
  if (!width && format === 'original') return { body, type };
  if (type === 'image/gif' || type === 'image/svg+xml') return { body, type };

  // grid tiles (≤ 720 px, drawn at a third of that on a phone) at 70: ~15% lighter, no
  // visible difference at that density; the viewer keeps 78
  const quality = Math.max(35, Math.min(95, Math.round(transform.quality ?? (width && width <= 720 ? 70 : 78))));
  try {
    let pipeline = sharp(body, { failOn: 'none', animated: false }).rotate();
    if (width) {
      pipeline = pipeline.resize({
        width,
        withoutEnlargement: true,
        fit: 'inside',
        fastShrinkOnLoad: true,
      });
    }
    if (format === 'webp') {
      pipeline = pipeline.webp({ quality, effort: 2, smartSubsample: true });
    } else if (format === 'jpeg') {
      pipeline = pipeline.jpeg({ quality, mozjpeg: true });
    } else if (format === 'png') {
      pipeline = pipeline.png({ compressionLevel: 8 });
    } else {
      return { body, type };
    }
    const out = await turn(rank, () => pipeline.toBuffer());
    if (!out.byteLength) return { body, type };
    return { body: out, type: `image/${format}` };
  } catch {
    // Corrupt or unsupported file (e.g. some AVIF/HEIC variants): pass through.
    return { body, type };
  }
}

function variantKey(base: string, transform: ImageTransform | undefined): string {
  if (!transform) return base;
  const parts: string[] = [];
  if (transform.width) parts.push(`w${Math.round(transform.width)}`);
  if (transform.quality) parts.push(`q${Math.round(transform.quality)}`);
  if (transform.format && transform.format !== 'original') parts.push(transform.format);
  return parts.length ? `${base}::${parts.join('::')}` : base;
}

/** Width and height from a WebP file's first bytes. */
export function webpSize(b: Buffer): [number, number] | null {
  if (b.length < 30 || b.toString('latin1', 0, 4) !== 'RIFF' || b.toString('latin1', 8, 12) !== 'WEBP') return null;
  const kind = b.toString('latin1', 12, 16);
  if (kind === 'VP8 ') return [b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff];
  if (kind === 'VP8X') return [b.readUIntLE(24, 3) + 1, b.readUIntLE(27, 3) + 1];
  if (kind === 'VP8L') {
    const n = b.readUInt32LE(21);
    return [(n & 0x3fff) + 1, ((n >>> 14) & 0x3fff) + 1];
  }
  return null;
}
/** The shape of tiles made or served lately: several sources never say how big their pictures are. */
const shapes = new Map<string, [number, number]>();
function noteShape(raw: string, r: ProxyResult) {
  if (!r.ok || shapes.has(raw)) return;
  const s = webpSize(r.body);
  if (!s) return;
  shapes.set(raw, s);
  if (shapes.size > 150_000) shapes.delete(shapes.keys().next().value as string);
}
export const tileShape = (url: string): [number, number] | undefined => shapes.get(stripTracking(url));

async function relay(raw: string, opts: Parameters<typeof relayed>[1]): Promise<ProxyResult> {
  const r = await relayed(raw, opts);
  noteShape(raw, r);
  return r;
}
async function relayed(
  raw: string,
  opts: { referer?: string; cacheKey: string; transform?: ImageTransform; cell?: string; known?: () => boolean },
): Promise<ProxyResult> {
  const key = opts.cacheKey;
  const mem = getCached(aliases.get(key) ?? key);
  if (mem) {
    stats.memoryHits++;
    return { ok: true, body: mem.body, type: mem.type, etag: mem.etag, cache: 'memory' };
  }
  const pending = inflight.get(key);
  if (pending) return pending;

  const work = (async (): Promise<ProxyResult> => {
    // 1. request key → content key alias (memory, then disk)
    const aliased = await readAlias(key);
    if (aliased) {
      const hit = getCached(aliased) ?? (await readDisk(aliased));
      if (hit) {
        touchDisk(aliased);
        putCached(aliased, hit);
        stats.diskHits++;
        return { ok: true, body: hit.body, type: hit.type, etag: hit.etag, cache: 'disk' };
      }
    }
    // 2. legacy entries stored under the request key
    const disk = await readDisk(key);
    if (disk) {
      putCached(key, disk);
      stats.diskHits++;
      return { ok: true, body: disk.body, type: disk.type, etag: disk.etag, cache: 'disk' };
    }
    // nothing cached: fetching from outside is where the rules apply
    if (opts.known && ruleOn('known-images-only') && !opts.known()) {
      hit('known-images-only');
      return { ok: false, status: 403, message: 'Not an image openchan has found' };
    }
    if (!takeFetchBudget(opts.cell)) return { ok: false, status: 429, message: 'Too many new images at once; try again in a minute' };
    if (opts.cell) liveWork++;
    try {
      return await fetchAndShape(raw, key, opts);
    } finally {
      if (opts.cell) liveWork--;
    }
  })();

  inflight.set(key, work);
  try {
    return await work;
  } finally {
    inflight.delete(key);
  }
}

async function fetchAndShape(
  raw: string,
  key: string,
  opts: { referer?: string; cacheKey: string; transform?: ImageTransform; cell?: string },
): Promise<ProxyResult> {
  {
    const rawRes = await fetchRaw(raw, { referer: opts.referer });
    if (!rawRes.ok) return rawRes;
    // 3. same bytes already stored for another URL? reuse that variant
    const contentKey = variantKey(`c:${crypto.createHash('sha256').update(rawRes.body).digest('hex')}`, opts.transform);
    const existing = getCached(contentKey) ?? (await readDisk(contentKey));
    if (existing) {
      stats.contentDedupeHits++;
      putCached(contentKey, existing);
      void writeAlias(key, contentKey);
      return { ok: true, body: existing.body, type: existing.type, etag: existing.etag, cache: 'disk' };
    }
    const shaped = await shapeImage(rawRes.body, rawRes.type, opts.transform, opts.cell ? 0 : 1);
    const entry: CacheEntry = {
      body: shaped.body,
      type: shaped.type,
      bytes: shaped.body.byteLength,
      etag: makeEtag(contentKey),
    };
    putCached(contentKey, entry);
    void writeDisk(contentKey, entry);
    void writeAlias(key, contentKey);
    stats.misses++;
    return { ok: true, body: entry.body, type: entry.type, etag: entry.etag, cache: 'miss' };
  }
}

/*
 * Who may make the server fetch something new. A cached picture is always
 * served; a fetch from outside is not free (bandwidth, a resize, a year of
 * edge caching under openchan.app), so:
 * - any-host mode only fetches pictures openchan itself found (in the index,
 *   or in a recent search result): it is not an open proxy for any URL;
 * - each network gets a budget of fresh fetches per minute.
 */
let anyHostKnown: (url: string) => boolean = () => true;
export function setAnyHostPolicy(known: (url: string) => boolean) {
  anyHostKnown = known;
}
const FETCH_BUDGET = () => ruleNum('fetch-budget');
const budgets = new Map<string, { n: number; at: number }>();
export function takeFetchBudget(cell: string | undefined, now = Date.now()): boolean {
  if (!cell) return true; // our own warm-up and probes
  let b = budgets.get(cell);
  if (!b || now - b.at > 60_000) {
    b = { n: 0, at: now };
    budgets.set(cell, b);
    if (budgets.size > 50_000) budgets.delete(budgets.keys().next().value as string);
  }
  if (++b.n <= FETCH_BUDGET()) return true;
  hit('fetch-budget');
  return false;
}

/** Relay an image from an allowlisted search-source host. */
export async function fetchProxiedImage(
  rawIn: string,
  transform?: ImageTransform,
  cell?: string,
): Promise<ProxyResult> {
  const raw = stripTracking(rawIn);
  if (!isAllowedImageUrl(raw)) {
    return { ok: false, status: 403, message: 'Image host not allowed' };
  }
  return relay(raw, { cacheKey: variantKey(raw, transform), transform, cell });
}

/** Relay an image from any http(s) host (web-crawler images; optional Referer). */
export async function fetchAnyImage(
  rawIn: string,
  referer?: string,
  transform?: ImageTransform,
  cell?: string,
): Promise<ProxyResult> {
  const raw = stripTracking(rawIn);
  if (!isAnyImageUrl(raw)) {
    return { ok: false, status: 400, message: 'Image URL must be http(s)' };
  }
  const ref = cleanReferer(referer);
  const base = ref ? `any::${raw}::${ref}` : `any::${raw}`;
  return relay(raw, {
    referer: ref,
    cacheKey: variantKey(base, transform),
    transform,
    cell,
    known: () => anyHostKnown(raw),
  });
}

/* ------------------------------------------------------------------ */
/* Pre-caching                                                         */
/* ------------------------------------------------------------------ */

const gridTransform = (width: number): ImageTransform => ({ width, quality: undefined, format: 'webp' });

interface WarmJob {
  url: string;
  any: boolean;
  width: number;
  at: number;
}

const warmQueue: WarmJob[] = [];
const warmQueued = new Set<string>();
let warmActive = 0;
// mostly waiting on other sites: the resizes themselves take turns
const WARM_CONCURRENCY = 28;
const WARM_QUEUE_MAX = 3000;
const WARM_STALE_MS = 90_000;

/**
 * Fetch and resize images into the cache before the browser asks for them
 * (search results below the fold, the next page). Newest requests go first:
 * a fresh search matters more than the tail of an old one.
 */
export function prefetchImages(jobs: { url: string; any: boolean; width: number }[]) {
  const now = Date.now();
  const fresh: WarmJob[] = [];
  for (const j of jobs) {
    if (!j.url || !/^https?:/.test(j.url)) continue;
    const id = `${j.any ? 1 : 0}:${j.width}:${j.url}`;
    if (warmQueued.has(id)) continue;
    warmQueued.add(id);
    fresh.push({ ...j, at: now });
  }
  warmQueue.unshift(...fresh);
  while (warmQueue.length > WARM_QUEUE_MAX) {
    const old = warmQueue.pop()!;
    warmQueued.delete(`${old.any ? 1 : 0}:${old.width}:${old.url}`);
  }
  pumpWarm();
}

/**
 * Warm several hosts side by side: one slow host (archive.org renders each
 * resize on demand, several seconds apiece) gets a few lanes, never all of them.
 */
const WARM_PER_HOST = 5;
const warmByHost = new Map<string, number>();
const hostOf = (u: string) => {
  try {
    return new URL(u).hostname;
  } catch {
    return '';
  }
};

function pumpWarm() {
  let i = 0;
  while (warmActive < WARM_CONCURRENCY && i < warmQueue.length) {
    const j = warmQueue[i];
    const id = `${j.any ? 1 : 0}:${j.width}:${j.url}`;
    if (Date.now() - j.at > WARM_STALE_MS) {
      warmQueue.splice(i, 1);
      warmQueued.delete(id);
      continue;
    }
    const host = hostOf(j.url);
    if ((warmByHost.get(host) ?? 0) >= WARM_PER_HOST) {
      i++;
      continue;
    }
    warmQueue.splice(i, 1);
    warmActive++;
    warmByHost.set(host, (warmByHost.get(host) ?? 0) + 1);
    const t = gridTransform(j.width);
    (j.any ? fetchAnyImage(j.url, undefined, t) : fetchProxiedImage(j.url, t))
      .catch(() => null)
      .finally(() => {
        warmActive--;
        const n = (warmByHost.get(host) ?? 1) - 1;
        if (n > 0) warmByHost.set(host, n);
        else warmByHost.delete(host);
        warmQueued.delete(id);
        stats.prefetched++;
        pumpWarm();
      });
  }
}

/**
 * Store a grid variant from bytes we already downloaded (the quality probe
 * fetches every indexed picture once), under the exact key /api/img will look
 * up for `url`. Skips when that variant is already cached.
 */
/** Fetch and keep one grid tile; null when its source has nothing to show for it. */
export async function readyTile(url: string, any: boolean): Promise<Buffer | null> {
  const t = gridTransform(720);
  const r = await (any ? fetchAnyImage(url, undefined, t) : fetchProxiedImage(url, t)).catch(() => null);
  return r?.ok ? r.body : null;
}

export async function seedVariant(url: string, any: boolean, buf: Buffer, type: string, width: number): Promise<boolean> {
  const raw = stripTracking(url);
  if (any ? !isAnyImageUrl(raw) : !isAllowedImageUrl(raw)) return false;
  const transform = gridTransform(width);
  const key = variantKey(any ? `any::${raw}` : raw, transform);
  if (aliases.has(key) || (await readAlias(key))) return false;
  const contentKey = variantKey(`c:${crypto.createHash('sha256').update(buf).digest('hex')}`, transform);
  const shaped = await shapeImage(buf, type, transform, 2);
  const entry: CacheEntry = { body: shaped.body, type: shaped.type, bytes: shaped.body.byteLength, etag: makeEtag(contentKey) };
  await writeDisk(contentKey, entry);
  await writeAlias(key, contentKey);
  stats.seeded++;
  return true;
}
