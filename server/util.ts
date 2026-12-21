import dns from 'node:dns';
import { lookup } from 'node:dns/promises';
import net from 'node:net';
import { Agent, fetch as undiciFetch } from 'undici';
// who we are, with where to reach us: Wikimedia (and others) give unnamed clients the lowest limits
export const USER_AGENT = 'OpenChan/1.0 (+https://openchan.app; open image and video search)';

export async function fetchJson<T>(
  url: string,
  opts: { timeout?: number; headers?: Record<string, string> } = {},
): Promise<T> {
  // A plain timer we hold on to (AbortSignal.timeout has been seen never to fire in
  // long-running processes); it covers the body read too, not just the headers.
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(new Error('timeout')), opts.timeout ?? 7500);
  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'application/json',
        ...opts.headers,
      },
      signal: ctl.signal,
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => {}); // free the connection
      throw new Error(`HTTP ${res.status}`);
    }
    return (await res.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Settle within `ms` no matter what: a promise that never settles (a hung socket,
 * a lost abort) becomes a timeout error, so a loop waiting on it carries on.
 */
export function withDeadline<T>(work: Promise<T>, ms: number, label = 'deadline'): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out (${label})`)), ms);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  rsquo: '’',
  lsquo: '‘',
  ldquo: '“',
  rdquo: '”',
  copy: '©',
};

export function stripHtml(input: unknown): string {
  if (typeof input !== 'string') return '';
  return input
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, code: string) => {
      if (code.startsWith('#x') || code.startsWith('#X')) {
        const n = parseInt(code.slice(2), 16);
        return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
      }
      if (code.startsWith('#')) {
        const n = parseInt(code.slice(1), 10);
        return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
      }
      return ENTITIES[code.toLowerCase()] ?? m;
    })
    .replace(/\s+/g, ' ')
    .trim();
}

export function truncate(input: string, max: number): string {
  const s = (input ?? '').trim();
  if (s.length <= max) return s;
  const cut = s.slice(0, max - 1);
  const lastSpace = cut.lastIndexOf(' ');
  return `${(lastSpace > max * 0.6 ? cut.slice(0, lastSpace) : cut).trim()}…`;
}

/** Normalize a tag: lowercase, single-spaced, stripped of punctuation. */
export function cleanTag(input: unknown): string {
  if (typeof input !== 'string') return '';
  return input
    .toLowerCase()
    .replace(/[_|]/g, ' ')
    .replace(/[^\p{L}\p{N} \-+&]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 28);
}

export function uniq<T>(arr: T[]): T[] {
  return [...new Set(arr)];
}

export function cleanTags(list: unknown[], max = 8): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of list) {
    const tag = cleanTag(raw);
    if (!tag || tag.length < 2 || seen.has(tag)) continue;
    seen.add(tag);
    out.push(tag);
    if (out.length >= max) break;
  }
  return out;
}

export function titleCase(input: string): string {
  return input
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .trim();
}

export function hostOf(url: string | undefined): string {
  if (!url) return '';
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

export function keywordsOf(query: string, max = 4): string[] {
  return cleanTags(query.toLowerCase().split(/[^\p{L}\p{N}]+/u), max);
}

/* ------------------------------------------------------------------ */
/* SSRF guard: only fetch public internet addresses                    */
/* ------------------------------------------------------------------ */


/**
 * Every range that isn't the public internet: loopback, private, link-local
 * (cloud metadata lives at 169.254.169.254), CGNAT, multicast, documentation,
 * benchmarking. Node's BlockList also matches IPv4-mapped IPv6 in any spelling
 * (::ffff:127.0.0.1 and ::ffff:7f00:1 alike), which string matching missed.
 */
const BLOCKED = new net.BlockList();
for (const [addr, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3],
] as const) BLOCKED.addSubnet(addr, prefix, 'ipv4');
for (const [addr, prefix] of [
  ['::', 96], // unspecified, loopback and the deprecated IPv4-compatible block
  // (IPv4-mapped ::ffff:x is matched against the IPv4 ranges above by BlockList itself)
  ['64:ff9b::', 96], ['64:ff9b:1::', 48], // NAT64 can reach private IPv4
  ['100::', 64], ['2001::', 23], ['2001:db8::', 32], ['2002::', 16], // discard, Teredo, docs, 6to4
  ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8],
] as const) BLOCKED.addSubnet(addr, prefix, 'ipv6');

export function isPrivateAddress(ip: string): boolean {
  const family = net.isIP(ip);
  if (!family) return true; // not an address at all: refuse
  return BLOCKED.check(ip, family === 4 ? 'ipv4' : 'ipv6');
}

/**
 * DNS lookup that refuses private answers. Used at connect time, so a host
 * can't pass the check with a public address and then connect to a private one
 * (DNS rebinding): the address checked is the address dialled.
 */
function guardedLookup(
  hostname: string,
  options: dns.LookupOptions,
  cb: (err: NodeJS.ErrnoException | null, address: string | dns.LookupAddress[], family?: number) => void,
) {
  dns.lookup(hostname, { ...options, all: true }, (err, addrs) => {
    if (err) return cb(err, '');
    const list = addrs as dns.LookupAddress[];
    if (!list.length || list.some((a) => isPrivateAddress(a.address))) {
      return cb(Object.assign(new Error(`blocked: private address for ${hostname}`), { code: 'EBLOCKED' }), '');
    }
    if (options.all) cb(null, list);
    else cb(null, list[0].address, list[0].family);
  });
}

const guardedAgent = new Agent({ connect: { lookup: guardedLookup as never }, connections: 64 });

/** Throws unless the URL is http(s), has no credentials and every resolved address is public. */
export async function assertPublicUrl(raw: string): Promise<URL> {
  const url = new URL(raw);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('blocked: scheme');
  if (url.username || url.password) throw new Error('blocked: credentials');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal') || host.endsWith('.local')) {
    throw new Error('blocked: local host');
  }
  const addrs = net.isIP(host) ? [{ address: host }] : await lookup(host, { all: true });
  if (!addrs.length || addrs.some((a) => isPrivateAddress(a.address))) throw new Error('blocked: private address');
  return url;
}

/** fetch() that validates the target and every redirect hop against private ranges. */
export async function safeFetch(raw: string, init: RequestInit = {}, maxRedirects = 5): Promise<Response> {
  let current = raw;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    await assertPublicUrl(current);
    const res = (await undiciFetch(current, {
      ...(init as object),
      redirect: 'manual',
      dispatcher: guardedAgent,
    })) as unknown as Response;
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      try {
        await res.body?.cancel();
      } catch {
        /* ignore */
      }
      const next = new URL(res.headers.get('location')!, current);
      // credentials are for the host they were meant for, never the one it redirects to
      if (next.host !== new URL(current).host && init.headers) {
        const h = new Headers(init.headers as HeadersInit);
        h.delete('authorization');
        h.delete('cookie');
        init = { ...init, headers: h };
      }
      current = next.toString();
      continue;
    }
    return res;
  }
  throw new Error('too many redirects');
}

/** Read a response body, giving up (and closing it) once it passes `max` bytes. */
export async function readCapped(res: Response, max: number): Promise<Buffer> {
  if (!res.body) return Buffer.alloc(0);
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    total += chunk.byteLength;
    if (total > max) {
      await res.body.cancel().catch(() => {});
      throw Object.assign(new Error('too large'), { code: 'ETOOLARGE' });
    }
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}
