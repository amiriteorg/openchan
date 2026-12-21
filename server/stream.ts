/**
 * Videos and GIFs stream from their source through openchan, byte for byte:
 * nothing is written to disk and nothing is kept at the edge (the Worker only
 * caches /api/img and searches). The visitor's address never reaches the source.
 *
 * - Only addresses openchan itself handed out play: every stream URL in a search
 *   result carries an HMAC (`sig`), so this is not an open proxy.
 * - Range requests pass through, so seeking works and browsers fetch only what plays.
 * - HLS playlists (.m3u8) are rewritten so every variant, segment and key also
 *   comes through here, signed the same way.
 * - Containers browsers can't play (MKV, AVI, FLV, WMV…) are converted on the
 *   fly to fragmented MP4 with ffmpeg, when it's installed (`remux=1`).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { USER_AGENT, readCapped, safeFetch } from './util';
import { hit, ruleNum } from './rules';

const dataDir = () => process.env.OPENCHAN_DATA_DIR || path.join(process.cwd(), 'data');

/* ------------------------------------------------------------------ */
/* Signatures                                                          */
/* ------------------------------------------------------------------ */

let secret: Buffer | null = null;
function key(): Buffer {
  if (secret) return secret;
  const file = path.join(dataDir(), 'stream.key');
  try {
    const k = fs.readFileSync(file);
    if (k.length >= 32) return (secret = k);
  } catch {
    /* first run */
  }
  const k = crypto.randomBytes(32);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, k, { mode: 0o600 });
  } catch {
    /* a read-only data dir: signatures last until restart */
  }
  return (secret = k);
}

export function signStream(url: string): string {
  return crypto.createHmac('sha256', key()).update(`stream:${url}`).digest('base64url').slice(0, 22);
}

function sigOk(url: string, sig: string | null): boolean {
  if (!sig) return false;
  const want = Buffer.from(signStream(url));
  const got = Buffer.from(sig);
  return want.length === got.length && crypto.timingSafeEqual(want, got);
}

/** The app's address for a stream (also used inside rewritten playlists). */
export function streamPath(url: string, ref?: string): string {
  const p = new URLSearchParams({ url, sig: signStream(url) });
  if (ref) p.set('ref', ref);
  return `/api/stream?${p.toString()}`;
}

/* ------------------------------------------------------------------ */
/* ffmpeg (optional)                                                   */
/* ------------------------------------------------------------------ */

let ffmpegBin: string | null | undefined;
export function ffmpeg(): string | null {
  if (ffmpegBin !== undefined) return ffmpegBin;
  const tries = [process.env.OPENCHAN_FFMPEG, '/work/opt/ffmpeg/ffmpeg', 'ffmpeg'].filter((x): x is string => !!x);
  for (const bin of tries) {
    try {
      if (spawnSync(bin, ['-version'], { timeout: 5000 }).status === 0) return (ffmpegBin = bin);
    } catch {
      /* next */
    }
  }
  return (ffmpegBin = null);
}

/* ------------------------------------------------------------------ */
/* Limits and stats                                                    */
/* ------------------------------------------------------------------ */

// one household or office: a desktop grid loops six GIFs while its viewer plays a clip (several range requests at once)
const PER_NETWORK = 16;
const live = new Map<string, number>();
let active = 0;
let converting = 0;
export const streamStats = { started: 0, refused: 0, converted: 0, bytes: 0, playlists: 0, errors: 0 };
export const streamState = () => ({ active, converting, ffmpeg: !!ffmpeg(), ...streamStats, pace: { ...paceStats, hosts: [...buckets.keys()] } });

function take(cell: string): boolean {
  const n = live.get(cell) ?? 0;
  if (active >= ruleNum('video-streams') || n >= PER_NETWORK) {
    hit('video-streams');
    streamStats.refused++;
    return false;
  }
  active++;
  live.set(cell, n + 1);
  streamStats.started++;
  return true;
}
function give(cell: string) {
  active = Math.max(0, active - 1);
  const n = (live.get(cell) ?? 1) - 1;
  if (n > 0) live.set(cell, n);
  else live.delete(cell);
}

/* ------------------------------------------------------------------ */
/* Upstream                                                            */
/* ------------------------------------------------------------------ */

const PLAYLIST_TYPES = /mpegurl/i;
// subtitles (WebVTT) ride along inside HLS playlists
const MEDIA_TYPES = /^(video\/|audio\/|image\/gif|image\/webp|image\/apng|text\/vtt|application\/(vnd\.apple\.mpegurl|x-mpegurl|mpegurl|mp4|ogg|octet-stream)|binary\/octet-stream)/i;
const MEDIA_EXT = /\.(mp4|m4v|webm|ogv|ogg|mov|mkv|avi|flv|wmv|mpe?g|3gp|ts|m4s|m3u8|gif|webp|apng|aac|m4a|mp3|opus|vtt|webvtt)(\?|$)/i;
// a browser's user agent: several video CDNs refuse anything else
const BROWSER_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';

function cleanRef(raw: string | null, target: string): string {
  try {
    const u = new URL(raw || '');
    if ((u.protocol === 'http:' || u.protocol === 'https:') && !u.username && !u.password) return u.toString();
  } catch {
    /* fall through */
  }
  return `${new URL(target).origin}/`;
}

/** archives that ask clients to name themselves (and throttle look-alike browsers) */
const NAMED_UA = /(^|\.)(wikimedia\.org|wikipedia\.org|archive\.org|nasa\.gov)$/i;

/* ---------- pacing: hosts that limit how fast one address may ask ---------- */

interface Bucket {
  tokens: number;
  at: number;
  burst: number;
  perSec: number;
  until: number;
}
/** Commons' file servers allow about ten quick requests, then about one a second (measured) */
const KNOWN_PACE: Record<string, { burst: number; perSec: number }> = { 'upload.wikimedia.org': { burst: 8, perSec: 0.9 } };
const buckets = new Map<string, Bucket>();
export const paceStats = { waited: 0, waitedMs: 0, learned: 0 };

function bucketFor(host: string): Bucket | null {
  const b = buckets.get(host);
  if (b && b.until > Date.now()) return b;
  const known = KNOWN_PACE[host];
  if (!known) {
    if (b) buckets.delete(host);
    return null;
  }
  const nb = { tokens: known.burst, at: Date.now(), burst: known.burst, perSec: known.perSec, until: Infinity };
  buckets.set(host, nb);
  return nb;
}
/** A host that said "slow down": ask it gently for the next ten minutes. */
function learnPace(host: string) {
  if (KNOWN_PACE[host] || buckets.get(host)?.until === Infinity) return;
  if (!buckets.has(host)) paceStats.learned++;
  buckets.set(host, { tokens: 0, at: Date.now(), burst: 4, perSec: 1, until: Date.now() + 10 * 60_000 });
}
/** Wait (up to 8 s) for this host's next turn; past that, ask anyway. */
async function pace(host: string, signal: AbortSignal) {
  const b = bucketFor(host);
  if (!b) return;
  const refill = () => {
    const now = Date.now();
    b.tokens = Math.min(b.burst, b.tokens + ((now - b.at) / 1000) * b.perSec);
    b.at = now;
  };
  refill();
  if (b.tokens >= 1) {
    b.tokens--;
    return;
  }
  // take a turn now (tokens may go negative: requests queue in order)
  b.tokens--;
  const ms = Math.min(8000, (-b.tokens / b.perSec) * 1000);
  paceStats.waited++;
  paceStats.waitedMs += ms;
  await new Promise<void>((ok) => {
    const t = setTimeout(ok, ms);
    signal.addEventListener('abort', () => (clearTimeout(t), ok()), { once: true });
  });
}

async function open(target: string, ref: string, range: string | undefined, signal: AbortSignal) {
  await pace(new URL(target).hostname, signal);
  const ua = NAMED_UA.test(new URL(target).hostname) ? USER_AGENT : BROWSER_UA;
  const headers: Record<string, string> = { 'User-Agent': ua, Accept: '*/*', Referer: ref };
  if (range) headers.Range = range;
  // headers within 15 s; the body then flows as long as someone watches
  const slow = new AbortController();
  const timer = setTimeout(() => slow.abort(), 15_000);
  try {
    return await safeFetch(target, { headers, signal: AbortSignal.any([signal, slow.signal]) });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Steady the source before anything was sent: one more try on a dropped connection or a
 * 502/503/504; up to three on a short "slow down" (a 429 asking for at most a few seconds —
 * archives limit bursts, and a seek is a burst of range requests).
 */
async function openSteady(target: string, ref: string, range: string | undefined, signal: AbortSignal) {
  let hiccups = 0;
  let slowDowns = 0;
  for (;;) {
    let wait = 400;
    try {
      const up = await open(target, ref, range, signal);
      const raw = up.headers.get('retry-after');
      const after = raw ? Number(raw) : 1;
      const brief = up.status === 429 && after >= 0 && after <= 3 && slowDowns < 3;
      const hiccup = (up.status === 502 || up.status === 503 || up.status === 504) && hiccups < 1;
      if (!brief && !hiccup) return up;
      await up.body?.cancel().catch(() => {});
      if (up.status === 429) learnPace(new URL(target).hostname);
      if (brief) {
        slowDowns++;
        wait = Math.max(700, after * 1000) + Math.random() * 300;
      } else hiccups++;
    } catch (e) {
      if (signal.aborted || (e instanceof Error && e.message.startsWith('blocked:')) || hiccups >= 1) throw e;
      hiccups++;
    }
    await new Promise((r) => setTimeout(r, wait));
    if (signal.aborted) throw new Error('aborted');
  }
}

/**
 * Does the source hand this file out? (Two bytes, asked the way the relay asks.) Used at
 * search time for hosts known to list files they no longer serve, so a dead clip never shows.
 */
export async function probeStream(target: string, ref: string, ms = 2500): Promise<boolean> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  try {
    const up = await open(target, cleanRef(ref, target), 'bytes=0-1', ctl.signal);
    await up.body?.cancel().catch(() => {});
    return up.status === 200 || up.status === 206;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** Rewrite every URI in an HLS playlist to come through here, signed. */
export function rewritePlaylist(text: string, base: string, ref: string): string {
  const abs = (u: string) => {
    try {
      const x = new URL(u.trim(), base);
      return x.protocol === 'http:' || x.protocol === 'https:' ? streamPath(x.toString(), ref) : null;
    } catch {
      return null;
    }
  };
  return text
    .split(/\r?\n/)
    .map((line) => {
      const l = line.trim();
      if (!l) return line;
      if (l.startsWith('#')) return line.replace(/URI="([^"]+)"/g, (m, u: string) => {
        const r = abs(u);
        return r ? `URI="${r}"` : m;
      });
      return abs(l) ?? line;
    })
    .join('\n');
}

function fail(res: ServerResponse, status: number, msg: string) {
  if (res.headersSent) return void res.destroy();
  res.statusCode = status;
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Cache-Control', status >= 500 || status === 429 ? 'no-store' : 'private, max-age=300');
  res.end(msg);
}

/** GET /api/stream?url=…&sig=…[&ref=…][&remux=1] */
export async function handleStream(req: IncomingMessage, res: ServerResponse, sp: URLSearchParams, cell: string): Promise<void> {
  const target = sp.get('url') || '';
  let u: URL;
  try {
    u = new URL(target);
  } catch {
    return fail(res, 400, 'Bad address');
  }
  if ((u.protocol !== 'http:' && u.protocol !== 'https:') || u.username || u.password) return fail(res, 400, 'Bad address');
  if (!sigOk(target, sp.get('sig'))) return fail(res, 403, 'Only videos openchan found can play here');
  const remux = sp.get('remux') === '1';
  if (remux && (!ffmpeg() || ruleNum('video-convert') <= 0)) return fail(res, 501, 'This format can’t be converted here');
  if (!take(cell)) return fail(res, 429, 'Too many videos playing; try again in a moment');

  const ctl = new AbortController();
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    ctl.abort();
    give(cell);
  };
  res.on('close', finish);

  const ref = cleanRef(sp.get('ref'), target);
  try {
    if (remux) return await convert(target, ref, res, ctl);
    // a playlist is always read whole (Safari asks for two bytes first; a playlist cut to
    // two bytes isn't one): only media files get the visitor's byte range
    const asked = typeof req.headers.range === 'string' && /^bytes=\d*-\d*$/.test(req.headers.range) ? req.headers.range : undefined;
    const range = /\.m3u8$/i.test(u.pathname) ? undefined : asked;
    let up = await openSteady(target, ref, range, ctl.signal);
    if (range && PLAYLIST_TYPES.test(up.headers.get('content-type') || '')) {
      await up.body?.cancel().catch(() => {});
      up = await openSteady(target, ref, undefined, ctl.signal);
    }
    if (up.status !== 200 && up.status !== 206) {
      await up.body?.cancel().catch(() => {});
      if (up.status === 429 || up.status === 503) res.setHeader('Retry-After', up.headers.get('retry-after') || '30');
      const code = up.status === 404 || up.status === 410 ? 404 : up.status === 416 ? 416 : up.status === 429 ? 503 : 502;
      return fail(res, code, `Source answered ${up.status}`);
    }
    const type = (up.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    const playlist = PLAYLIST_TYPES.test(type) || (/\.m3u8(\?|$)/i.test(u.pathname) && !type.startsWith('video/'));
    if (!playlist && !MEDIA_TYPES.test(type) && !(MEDIA_EXT.test(u.pathname) && (!type || /text\/plain/.test(type)))) {
      await up.body?.cancel().catch(() => {});
      return fail(res, 415, 'That address is not a video');
    }

    if (playlist) {
      const body = (await readCapped(up, 4_000_000)).toString('utf8');
      if (!body.trimStart().startsWith('#EXTM3U')) return fail(res, 415, 'Not a playlist');
      streamStats.playlists++;
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
      // a live playlist changes every few seconds; a finished one is cheap to fetch again
      res.setHeader('Cache-Control', 'no-store');
      res.end(rewritePlaylist(body, up.url || target, ref));
      return;
    }

    res.statusCode = up.status;
    // some CDNs label mp4 as application/mp4 or octet-stream: say what it is
    const guessed =
      type === 'application/mp4' ? 'video/mp4' : type && type !== 'application/octet-stream' && type !== 'binary/octet-stream' && type !== 'text/plain' ? type : guessType(u.pathname);
    res.setHeader('Content-Type', guessed);
    for (const h of ['content-length', 'content-range', 'last-modified', 'etag']) {
      const v = up.headers.get(h);
      if (v) res.setHeader(h, v);
    }
    res.setHeader('Accept-Ranges', up.headers.get('accept-ranges') === 'bytes' || up.status === 206 ? 'bytes' : 'none');
    // the visitor's browser may keep it; openchan and the edge never do
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (!up.body) return void res.end();
    const body = Readable.fromWeb(up.body as unknown as import('node:stream/web').ReadableStream<Uint8Array>);
    body.on('data', (c: Buffer) => (streamStats.bytes += c.length));
    body.on('error', () => res.destroy());
    body.pipe(res);
    await new Promise<void>((r) => res.on('close', r));
  } catch (e) {
    if (!ctl.signal.aborted) {
      streamStats.errors++;
      const msg = e instanceof Error && e.message.startsWith('blocked:') ? 'Address not allowed' : 'Source unreachable';
      fail(res, msg === 'Address not allowed' ? 403 : 504, msg);
    }
  } finally {
    if (res.writableEnded || res.destroyed) finish();
  }
}

export function guessType(p: string): string {
  const ext = (p.match(/\.([a-z0-9]+)$/i)?.[1] || '').toLowerCase();
  return (
    {
      mp4: 'video/mp4',
      m4v: 'video/mp4',
      mov: 'video/quicktime',
      webm: 'video/webm',
      ogv: 'video/ogg',
      ogg: 'video/ogg',
      mkv: 'video/x-matroska',
      avi: 'video/x-msvideo',
      flv: 'video/x-flv',
      wmv: 'video/x-ms-wmv',
      mpg: 'video/mpeg',
      mpeg: 'video/mpeg',
      '3gp': 'video/3gpp',
      ts: 'video/mp2t',
      m4s: 'video/iso.segment',
      gif: 'image/gif',
      webp: 'image/webp',
      apng: 'image/apng',
      m3u8: 'application/vnd.apple.mpegurl',
      vtt: 'text/vtt',
      webvtt: 'text/vtt',
    }[ext] || 'application/octet-stream'
  );
}

/** A format browsers can't play: read it from the source, hand ffmpeg the bytes, stream MP4 out. */
async function convert(target: string, ref: string, res: ServerResponse, ctl: AbortController) {
  if (converting >= ruleNum('video-convert')) {
    hit('video-convert');
    return fail(res, 429, 'Busy converting other videos; try again in a moment');
  }
  converting++;
  streamStats.converted++;
  const bin = ffmpeg()!;
  // ffmpeg reads from us, not the network: the address checks in safeFetch hold
  const ff = spawn(
    bin,
    [
      '-hide_banner', '-loglevel', 'error', '-nostdin',
      '-i', 'pipe:0',
      '-map', '0:v:0', '-map', '0:a:0?',
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '26', '-pix_fmt', 'yuv420p', '-profile:v', 'high', '-level:v', '4.0',
      '-vf', "scale='min(1280,iw)':-2",
      '-c:a', 'aac', '-b:a', '128k', '-ac', '2',
      '-threads', '2',
      '-movflags', 'frag_keyframe+empty_moov+default_base_moof',
      '-f', 'mp4', 'pipe:1',
    ],
    { stdio: ['pipe', 'pipe', 'ignore'] },
  );
  const stop = () => {
    try {
      ff.kill('SIGKILL');
    } catch {
      /* gone */
    }
  };
  ctl.signal.addEventListener('abort', stop);
  try {
    const up = await open(target, ref, undefined, ctl.signal);
    if (!up.ok || !up.body) {
      stop();
      return fail(res, up.status === 404 ? 404 : 502, `Source answered ${up.status}`);
    }
    res.statusCode = 200;
    res.setHeader('Content-Type', 'video/mp4');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Accept-Ranges', 'none');
    const src = Readable.fromWeb(up.body as unknown as import('node:stream/web').ReadableStream<Uint8Array>);
    src.on('error', stop);
    ff.stdin.on('error', () => {});
    src.pipe(ff.stdin);
    ff.stdout.on('data', (c: Buffer) => (streamStats.bytes += c.length));
    ff.stdout.pipe(res);
    await new Promise<void>((r) => ff.on('close', () => r()));
    if (!res.writableEnded) res.end();
  } finally {
    converting = Math.max(0, converting - 1);
    ctl.signal.removeEventListener('abort', stop);
    stop();
  }
}
