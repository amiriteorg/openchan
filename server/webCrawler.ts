import crypto from 'node:crypto';
import type {
  CrawlLogEntry,
  CrawlLogLevel,
  WebCrawlOptions,
  WebCrawlState,
  WebImage,
} from '../src/types';
import { classifyMature, smartTagsFor } from '../src/lib/webCrawl';
import { indexStore } from './indexStore';
import { USER_AGENT, stripHtml, titleCase, truncate, safeFetch } from './util';

/**
 * Indiscriminate image crawler for arbitrary websites (including adult sites).
 *
 * It is separate from the polite API-source crawler: give it any http(s) seed
 * URLs and it walks HTML pages (breadth-first, bounded by pages + depth), pulls
 * every image it can find — <img>/srcset, lazy-load data-* attributes, <source>,
 * <video poster>, Open Graph / Twitter meta, CSS backgrounds, direct image
 * <a href>s and absolute image URLs embedded in scripts — optionally obeys
 * robots.txt, and writes normalized metadata into the same local index.
 *
 * Nothing is re-hosted: images keep their origin URL and are relayed on demand
 * through /api/img?any=1. Adult sites are auto-detected and tagged 18+ so they
 * stay hidden until 18+ mode is enabled.
 */

const MAX_LOG = 220;
const MAX_SEEDS = 96;
const MAX_HTML_BYTES = 5_000_000;
const MAX_PAGES_HARD = 5000;
const MAX_IMAGES_HARD = 20_000;
const MAX_DEPTH_HARD = 8;
const PAGE_TIMEOUT_MS = 15_000;
/** Polite gap between requests to the same host; multiple hosts run in parallel. */
const BASE_DELAY_MS = 120;
const MAX_IMAGES_PER_PAGE = 1200;
const MAX_LINKS_PER_PAGE = 500;
const MAX_LINKS_QUEUED_PER_PAGE = 120;
const MAX_FALLBACK_PER_PAGE = 600;
const MIN_KNOWN_DIM = 64;
const MAX_WORKERS = 8;
const DEFAULT_WORKERS = 4;
const SITEMAP_MAX_URLS = 320;
const SITEMAP_MAX_CHILDREN = 3;

const IMAGE_EXT_RE = /\.(?:jpe?g|png|gif|webp|avif|bmp|tiff?|svg)(?:$|[?#])/i;
const PAGE_SKIP_EXT_RE =
  /\.(?:css|js|mjs|cjs|json|xml|txt|pdf|zip|rar|7z|gz|tar|mp4|webm|mov|avi|mkv|mp3|wav|ogg|flac|woff2?|ttf|otf|eot|ico)(?:$|[?#])/i;

/** Forum / imageboard attachment URLs that return an image but have no file extension. */
const ATTACHMENT_LINK_RE =
  /(?:attachment\.php|action=dlattach|attachmentid=|\/attachments?\/|download\/file\.php|[?&]dl=)/i;

/** Query params that only track campaigns — ignored when deduping URLs. */
const TRACKING_PARAM_RE = /^(?:utm_.*|fbclid|gclid|dclid|msclkid|ref|referrer|source|mc_cid|mc_eid)$/i;

function canonicalKey(raw: string): string {
  try {
    const u = new URL(raw);
    u.hash = '';
    for (const key of Array.from(u.searchParams.keys())) {
      if (TRACKING_PARAM_RE.test(key)) u.searchParams.delete(key);
    }
    return u.toString();
  } catch {
    return raw;
  }
}

function classifyLink(raw: string, rel?: 'next'): { priority: number; pagination: boolean } {
  let path = '';
  let query = '';
  try {
    const u = new URL(raw);
    path = u.pathname.toLowerCase();
    query = u.search.toLowerCase();
  } catch {
    return { priority: 15, pagination: false };
  }
  if (rel === 'next') return { priority: 140, pagination: true };
  const all = path + query;
  let priority = 20;
  let pagination = false;

  // Pagination keeps the same depth and gets top priority.
  if (
    /(?:^|[?&])(?:page|paged|pg|pid|offset|start)=\d+/i.test(query) ||
    /\/page\/\d+(?:\/|$)/i.test(path) ||
    /\/p\/\d+(?:\/|$)/i.test(path)
  ) {
    priority = 135;
    pagination = true;
  }
  if (/\/catalog(?:\/|$|\?)/i.test(path) || /[?&]catalog/i.test(query)) {
    priority = Math.max(priority, 125);
  }
  if (
    /(?:^|[?&])s=view\b/i.test(query) ||
    /\/viewtopic|\/showthread|view_video|viewkey/i.test(all) ||
    /\/(?:threads?|topics?|res)\/(?:[^/]*\d|\d+)/i.test(path) ||
    /\/(?:posts?|images?)\/\d+/i.test(path)
  ) {
    priority = Math.max(priority, 115);
  } else if (
    /(?:thread|viewtopic|showthread|gallery|galleries|album|photo|photos|image|images|media|catalog|video|videos|\/view\/)/i.test(all) ||
    /[?&]s=list(?:&|$)/i.test(query)
  ) {
    priority = Math.max(priority, 100);
  }
  // Boilerplate pages that almost never hold images — skipped entirely.
  if (
    /(?:login|log-in|signin|sign-in|register|signup|sign-up|account|rules|privacy|terms|tos|contact|advertise|donate|newsletter|subscribe|cart|checkout|wp-login\.php|wp-admin|wp-json|feed|rss|sitemap|cdn-cgi|newreply|newthread|report|print|share)/i.test(path) ||
    /[?&]do=(?:login|register|lostpw)/i.test(query)
  ) {
    priority = 0;
  } else if (
    /(?:members?|profile|search|faq|help|reply|forumdisplay|viewforum|boardlist|tag\/|tags\/)/i.test(path) ||
    /[?&](?:s=search|do=search|search)/i.test(query)
  ) {
    priority = Math.min(priority, 12);
  }
  return { priority, pagination };
}

/** Social / share hosts that waste crawl budget when they’re not the seed itself. */
const SHARE_HOSTS = new Set([
  'facebook.com',
  'twitter.com',
  'x.com',
  'instagram.com',
  'pinterest.com',
  'linkedin.com',
  'tiktok.com',
  'youtube.com',
  'youtu.be',
  't.me',
  'whatsapp.com',
  'reddit.com',
  'google.com',
  'gstatic.com',
]);

const MULTI_PART_TLDS = new Set([
  'co.uk',
  'org.uk',
  'ac.uk',
  'gov.uk',
  'com.au',
  'net.au',
  'org.au',
  'co.jp',
  'ne.jp',
  'or.jp',
  'com.br',
  'com.cn',
  'com.mx',
  'co.in',
  'co.nz',
  'co.za',
  'com.tr',
  'com.tw',
  'com.hk',
  'co.kr',
  'com.sg',
  'com.ar',
  'co.id',
  'com.pl',
  'com.ua',
  'com.ru',
]);

interface QueueEntry {
  url: string;
  depth: number;
  scope: string;
  forceMature: boolean;
  priority: number;
  seedIndex: number;
  referer?: string;
}

interface RobotsRules {
  rules: { allow: boolean; pattern: string }[];
  crawlDelayMs: number;
  sitemaps: string[];
  at: number;
  parsed: boolean;
}

interface ParsedImage {
  url: string;
  alt?: string;
  /** Title/class/data-tags context from the tag — used for 18+ detection. */
  context?: string;
  width?: number;
  height?: number;
}

interface ParsedLink {
  url: string;
  rel?: 'next';
}

interface ParsedPage {
  title: string;
  images: ParsedImage[];
  links: ParsedLink[];
  /** Meta description/keywords/headings — used for fast 18+ classification. */
  matureSignals: string;
  explicitMature: boolean;
}

/* ------------------------------------------------------------------ */
/* URL + parsing helpers                                               */
/* ------------------------------------------------------------------ */

function siteOf(hostname: string): string {
  const host = hostname.toLowerCase().replace(/^www\./, '').replace(/\.$/, '');
  if (!host) return '';
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(':')) return host;
  const parts = host.split('.');
  if (parts.length <= 2) return host;
  const last2 = parts.slice(-2).join('.');
  if (MULTI_PART_TLDS.has(last2)) return parts.slice(-3).join('.');
  return last2;
}

function hostOf(raw: string): string {
  try {
    return new URL(raw).hostname.replace(/^www\./, '').toLowerCase();
  } catch {
    return '';
  }
}

function normalizeSeeds(input: unknown): string[] {
  const list = Array.isArray(input)
    ? input
    : typeof input === 'string'
      ? input.split(/[\s,]+/)
      : [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of list) {
    if (typeof raw !== 'string') continue;
    let s = raw.trim();
    if (!s) continue;
    if (s.length > 600) s = s.slice(0, 600);
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) {
      s = s.startsWith('//') ? `https:${s}` : `https://${s}`;
    }
    let u: URL;
    try {
      u = new URL(s);
    } catch {
      continue;
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') continue;
    if (u.username || u.password) {
      u.username = '';
      u.password = '';
    }
    u.hash = '';
    const href = u.toString();
    const key = canonicalKey(href);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(href);
    if (out.length >= MAX_SEEDS) break;
  }
  return out;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const NAMED_ENTITIES: Record<string, string> = {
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
};

function decodeAttr(input: string): string {
  if (!input || !input.includes('&')) return input || '';
  return input.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (match, code: string) => {
    const lower = code.toLowerCase();
    if (lower in NAMED_ENTITIES) return NAMED_ENTITIES[lower];
    if (code[0] === '#') {
      const n =
        code[1] === 'x' || code[1] === 'X'
          ? parseInt(code.slice(2), 16)
          : parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : match;
    }
    return match;
  });
}

function safeDecode(input: string): string {
  try {
    return decodeURIComponent(input);
  } catch {
    return input;
  }
}

function parseAttrs(source: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /([^\s=<>/"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(source))) {
    const key = m[1].toLowerCase();
    const value = m[2] ?? m[3] ?? m[4] ?? '';
    if (!(key in out)) out[key] = value;
  }
  return out;
}

function parseDim(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const m = /^(\d{1,5})(?:px)?$/i.exec(value.trim());
  if (!m) return undefined;
  const n = parseInt(m[1], 10);
  if (!Number.isFinite(n) || n < 1 || n > 20000) return undefined;
  return n;
}

function pickLargestFromSrcset(srcset: string | undefined): string {
  if (!srcset) return '';
  let s = decodeAttr(srcset).trim();
  if (!s) return '';
  // Strip inline data: URIs (they contain commas) before splitting candidates.
  s = s.replace(/data:image\/[a-z0-9+.-]+(?:;[^,]*)?,[^\s,]+/gi, ' ');
  let bestUrl = '';
  let bestScore = -1;
  for (const part of s.split(',')) {
    const tokens = part.trim().split(/\s+/).filter(Boolean);
    if (!tokens.length) continue;
    const url = tokens[0];
    if (!url || /^data:/i.test(url) || url === ',') continue;
    const desc = tokens.slice(1).join(' ');
    let score = 1;
    const w = /(\d+(?:\.\d+)?)w\b/i.exec(desc);
    const x = /(\d+(?:\.\d+)?)x\b/i.exec(desc);
    if (w) score = parseFloat(w[1]);
    else if (x) score = parseFloat(x[1]) * 1000;
    if (score > bestScore) {
      bestScore = score;
      bestUrl = url;
    }
  }
  return bestUrl;
}

function extractCssUrls(css: string): string[] {
  const urls: string[] = [];
  const re = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(css))) {
    const raw = (m[1] ?? m[2] ?? m[3] ?? '').trim();
    if (!raw || /^(?:data:|about:|#|javascript:)/i.test(raw)) continue;
    const decoded = decodeAttr(raw);
    if (!IMAGE_EXT_RE.test(decoded) && !/^https?:\/\/[^/]+\/(?:image|images|photo|photos|media|thumb|thumbs)\//i.test(decoded)) {
      continue;
    }
    urls.push(decoded);
  }
  return urls;
}

function resolveImageUrl(raw: string, base: URL): string | null {
  let s = decodeAttr(raw).trim();
  if (!s) return null;
  if (/^(?:data|blob|javascript|about):/i.test(s)) return null;
  const css = /^url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)$/i.exec(s);
  if (css) {
    s = (css[1] ?? css[2] ?? css[3] ?? '').trim();
    if (!s || /^(?:data|blob|javascript|about):/i.test(s)) return null;
  }
  if (s.startsWith('#')) return null;
  try {
    const u = new URL(s, base);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    if (u.username || u.password) {
      u.username = '';
      u.password = '';
    }
    const href = u.toString();
    if (href.length > 2200) return null;
    const p = u.pathname.toLowerCase();
    if (/\/(?:spacer|blank|pixel|transparent|1x1|loading|grey|gray)\.(?:gif|png)(?:$|\?)/i.test(p)) {
      return null;
    }
    // Chrome/UI furniture rather than content: icons, avatars, emoji, sprites, logos, SVG glyphs.
    if (/\.svgz?$/i.test(p)) return null;
    if (
      /(?:^|\/)(?:avatars?|emoji|emoticons?|smilies|sprites?|icons?|favicons?|badges?|buttons?|flags?|rating|stars?)\//i.test(p)
    ) {
      return null;
    }
    if (
      /(?:^|\/)(?:logo|icon|favicon|sprite|spacer|pixel|blank|avatar|emoji|smiley|smilie|badge|button|loader|loading|spinner|placeholder|default|nophoto|no-image|noimage|gray-placeholder|grey-placeholder)(?:[-_.][^/]*)?\.(?:gif|png|jpe?g|webp|avif|bmp)$/i.test(p)
    ) {
      return null;
    }
    return href;
  } catch {
    return null;
  }
}

/** Parse one HTML page for title, image candidates and links to follow. */
function parsePage(html: string, pageUrl: string): ParsedPage {
  let base: URL;
  try {
    base = new URL(pageUrl);
  } catch {
    base = new URL('https://example.com/');
  }

  const baseTag = /<base\b((?:[^>"']|"[^"]*"|'[^']*')*)>/i.exec(html);
  if (baseTag) {
    const attrs = parseAttrs(baseTag[1]);
    if (attrs.href) {
      try {
        base = new URL(decodeAttr(attrs.href), base);
      } catch {
        // keep page URL as base
      }
    }
  }

  let title = '';
  const tm = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  if (tm) title = truncate(stripHtml(tm[1]), 180);

  const images: ParsedImage[] = [];
  const byUrl = new Map<string, ParsedImage>();

  const addImage = (
    raw: string,
    extra: { alt?: string; context?: string; width?: number; height?: number },
  ): boolean => {
    const url = resolveImageUrl(raw, base);
    if (!url) return false;
    const w = extra.width;
    const h = extra.height;
    if (w !== undefined && h !== undefined && Math.max(w, h) < MIN_KNOWN_DIM) return false;
    if (w !== undefined && h === undefined && w < 24) return false;
    if (h !== undefined && w === undefined && h < 24) return false;
    const existing = byUrl.get(url);
    if (existing) {
      if (!existing.alt && extra.alt) existing.alt = extra.alt;
      if (extra.context && (!existing.context || existing.context.length < 300)) {
        existing.context = `${existing.context ? `${existing.context} ` : ''}${extra.context}`.slice(0, 400);
      }
      if (!existing.width && w) existing.width = w;
      if (!existing.height && h) existing.height = h;
      return false;
    }
    if (byUrl.size >= MAX_IMAGES_PER_PAGE) return false;
    const entry: ParsedImage = { url };
    const alt = stripHtml(extra.alt || '').trim().slice(0, 240);
    if (alt) entry.alt = alt;
    if (extra.context) entry.context = extra.context.slice(0, 400);
    if (w) entry.width = w;
    if (h) entry.height = h;
    byUrl.set(url, entry);
    images.push(entry);
    return true;
  };

  // <img>, <source>, <video poster>, <input type="image">
  const TAG_RE = /<(img|source|video|input)\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi;
  let m: RegExpExecArray | null;
  while ((m = TAG_RE.exec(html))) {
    const tag = m[1].toLowerCase();
    const attrs = parseAttrs(m[2]);
    const alt = attrs.alt || attrs.title || '';
    const context = [
      attrs.alt,
      attrs.title,
      attrs.class,
      attrs['data-tags'],
      attrs['data-tag'],
      attrs['data-rating'],
      attrs['data-mature'],
      attrs['data-nsfw'],
      attrs['aria-label'],
    ]
      .filter(Boolean)
      .join(' ')
      .trim()
      .slice(0, 400);
    const imgExtra = { alt, context: context || undefined };
    const width = parseDim(attrs.width || attrs['data-width']);
    const height = parseDim(attrs.height || attrs['data-height']);

    if (tag === 'video') {
      if (attrs.poster) addImage(attrs.poster, { ...imgExtra, width, height });
      continue;
    }
    if (tag === 'input') {
      if ((attrs.type || '').toLowerCase() === 'image' && attrs.src) {
        addImage(attrs.src, { ...imgExtra, width, height });
      }
      continue;
    }
    if (tag === 'source') {
      const best = pickLargestFromSrcset(attrs.srcset || attrs['data-srcset'] || '');
      if (best) addImage(best, { ...imgExtra, width, height });
      else if (attrs.src) addImage(attrs.src, { ...imgExtra, width, height });
      continue;
    }

    // <img>: lazy-load libraries stash the real URL in a pile of data-* attributes.
    const srcAttrs = [
      'data-src',
      'data-original',
      'data-lazy-src',
      'data-original-src',
      'data-lazy',
      'data-echo',
      'data-url',
      'data-image',
      'data-img',
      'data-large-file',
      'data-medium-file',
      'data-full-url',
      'data-orig-file',
      'data-cfsrc',
      'data-actualsrc',
      'data-pagespeed-lazy-src',
      'data-highres',
      'data-hi-res-src',
      'data-zoom-image',
      'data-bg',
      'data-background-image',
      'data-src-large',
      'data-lazyload',
      'data-lazy-load',
      'data-thumb',
      'data-thumbnail',
      'data-full-src',
      'data-full',
      'data-large',
      'data-original-url',
      'data-src-original',
      'data-zoom',
      'data-zoom-src',
      'data-image-url',
      'data-img-url',
      'data-url-large',
      'data-raw',
      'data-origin',
      'data-file',
      'data-lazyload-src',
      'data-lazy-image',
      'data-defer-src',
      'data-ks-lazyload',
      'data-original-image',
      'data-large_image',
      'data-src-original',
      'data-pin-media',
      'data-bg-src',
      'data-background-src',
      'data-src-full',
      'data-fullsize',
      'data-hires',
      'data-high-res',
      'data-image-src',
      'data-zsrc',
      'data-lazysrc',
      'data-lazy-url',
      'data-medium_large_file',
      'data-originalfile',
      'data-src-url',
      'src',
    ];
    for (const key of srcAttrs) {
      const value = attrs[key];
      if (value) addImage(value, { ...imgExtra, width, height });
    }
    for (const key of ['srcset', 'data-srcset', 'data-lazy-srcset', 'data-original-srcset', 'data-src-set']) {
      const best = pickLargestFromSrcset(attrs[key]);
      if (best) addImage(best, { ...imgExtra, width, height });
    }
    if (attrs.style) {
      for (const u of extractCssUrls(attrs.style)) addImage(u, { ...imgExtra });
    }
  }

  // Open Graph / Twitter / preload meta
  const nextLinks: string[] = [];
  const signalParts: string[] = [];
  let explicitMature = false;
  if (/RTA-5042-1996-1400-1577-RTA/i.test(html)) explicitMature = true;
  const META_RE = /<(?:meta|link)\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi;
  while ((m = META_RE.exec(html))) {
    const isMeta = m[0].slice(0, 5).toLowerCase() === '<meta';
    const attrs = parseAttrs(m[1]);
    if (isMeta) {
      const key = (attrs.property || attrs.name || attrs.itemprop || '').toLowerCase();
      const content = decodeAttr(attrs.content || '').trim();
      if (key && content) {
        if (
          /^(?:rating|content-rating|classification|age-rating|og:restricted|restricted)$/.test(key) &&
          /adult|mature|nsfw|r18|r-18|explicit|restricted|xxx|18\+/i.test(content)
        ) {
          explicitMature = true;
        }
        if (
          /^(?:description|keywords|og:description|twitter:description|og:title|twitter:title|subject|news_keywords|rating)$/.test(key)
        ) {
          signalParts.push(content.slice(0, 300));
        }
      }
      if (
        ['og:image', 'og:image:url', 'og:image:secure_url', 'twitter:image', 'twitter:image:src', 'image', 'thumbnailurl'].includes(key) &&
        attrs.content
      ) {
        addImage(attrs.content, {});
      }
      if ((attrs['http-equiv'] || '').toLowerCase() === 'refresh' && attrs.content) {
        const rm = /url\s*=\s*['"]?([^'";\s]+)/i.exec(attrs.content);
        if (rm) {
          try {
            nextLinks.push(new URL(decodeAttr(rm[1]), base).toString());
          } catch {
            // ignore
          }
        }
      }
    } else {
      const rel = (attrs.rel || '').toLowerCase();
      if (
        attrs.href &&
        (rel.includes('image_src') || (rel.includes('preload') && (attrs.as || '').toLowerCase() === 'image'))
      ) {
        addImage(attrs.href, {});
      }
      if (attrs.href && /(?:^|\s)next(?:\s|$)/i.test(rel)) {
        try {
          nextLinks.push(new URL(decodeAttr(attrs.href), base).toString());
        } catch {
          // ignore
        }
      }
    }
  }

  // JSON-LD: image / thumbnailUrl / contentUrl fields (galleries, forums, media sites)
  const LD_RE = /<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  const collectLdUrls = (node: unknown, depth = 0) => {
    if (!node || depth > 8) return;
    if (Array.isArray(node)) {
      for (const item of node) collectLdUrls(item, depth + 1);
      return;
    }
    if (typeof node !== 'object') return;
    const obj = node as Record<string, unknown>;
    const alt = typeof obj.caption === 'string' ? obj.caption : typeof obj.name === 'string' ? obj.name : '';
    for (const key of ['image', 'thumbnailUrl', 'contentUrl']) {
      const val = obj[key];
      const add = (candidate: unknown, requireImageish: boolean) => {
        if (typeof candidate !== 'string' || !candidate.trim()) return;
        if (requireImageish && !IMAGE_EXT_RE.test(candidate) && !/\/(?:image|images|photo|photos|media|uploads?|thumbs?)\//i.test(candidate)) return;
        addImage(candidate, { alt });
      };
      const requireImageish = key === 'contentUrl';
      if (typeof val === 'string') add(val, requireImageish);
      else if (Array.isArray(val)) {
        for (const item of val) {
          if (typeof item === 'string') add(item, requireImageish);
          else if (item && typeof item === 'object') {
            const o = item as Record<string, unknown>;
            add(o.url ?? o.contentUrl, requireImageish);
          }
        }
      } else if (val && typeof val === 'object') {
        const o = val as Record<string, unknown>;
        add(o.url ?? o.contentUrl, requireImageish);
      }
    }
    for (const val of Object.values(obj)) {
      if (val && typeof val === 'object') collectLdUrls(val, depth + 1);
    }
  };
  while ((m = LD_RE.exec(html))) {
    const body = m[1].replace(/^\s*<!--/, '').replace(/-->\s*$/, '').trim();
    if (!body) continue;
    try {
      collectLdUrls(JSON.parse(body));
    } catch {
      // malformed JSON-LD — ignore
    }
  }

  // Lazy-load attributes on any element (divs, figures, gallery wrappers…)
  const DATA_ATTR_RE =
    /\b(?:data-(?:src|large-src|full-src|zoom-src|zoom-image|original|original-src|bg|background|background-image|image|img|image-url|img-url|large|full|highres|url)|poster)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
  while ((m = DATA_ATTR_RE.exec(html))) {
    const raw = m[1] ?? m[2] ?? '';
    if (!raw) continue;
    const decoded = decodeAttr(raw);
    if (
      !/\.(?:jpe?g|png|gif|webp|avif|bmp)(?:[?#]|$)/i.test(decoded) &&
      !/\/(?:image|images|photo|photos|media|uploads?|content|img|thumbs?)\//i.test(decoded)
    ) {
      continue;
    }
    addImage(decoded, {});
  }

  // Inline CSS backgrounds anywhere on the page + <style> blocks
  const STYLE_ATTR_RE = /\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
  while ((m = STYLE_ATTR_RE.exec(html))) {
    for (const u of extractCssUrls(m[1] ?? m[2] ?? '')) addImage(u, {});
  }
  const STYLE_BLOCK_RE = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;
  while ((m = STYLE_BLOCK_RE.exec(html))) {
    for (const u of extractCssUrls(m[1])) addImage(u, {});
  }

  // <a href> / <area href> — image links become images, everything else becomes a crawl candidate
  const links: ParsedLink[] = [];
  const seenLinks = new Set<string>();
  const nextSet = new Set<string>();
  for (const nl of nextLinks) {
    try {
      const u = new URL(nl);
      u.hash = '';
      const href = u.toString();
      if (!seenLinks.has(href) && href !== pageUrl.split('#')[0]) {
        seenLinks.add(href);
        nextSet.add(href);
        links.push({ url: href, rel: 'next' });
      }
    } catch {
      // ignore
    }
  }
  const pageNoHash = pageUrl.split('#')[0];
  const A_RE = /<(?:a|area)\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi;
  while ((m = A_RE.exec(html))) {
    const attrs = parseAttrs(m[1]);
    const raw = attrs.href;
    if (!raw) continue;
    const s = decodeAttr(raw).trim();
    if (!s || s.startsWith('#') || /^(?:javascript|mailto|tel|data):/i.test(s)) continue;
    let u: URL;
    try {
      u = new URL(s, base);
    } catch {
      continue;
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') continue;
    if (u.username || u.password) {
      u.username = '';
      u.password = '';
    }
    u.hash = '';
    const href = u.toString();
    const attachmentImage =
      ATTACHMENT_LINK_RE.test(u.pathname + u.search) && !PAGE_SKIP_EXT_RE.test(u.pathname);
    if (IMAGE_EXT_RE.test(u.pathname) || attachmentImage) {
      addImage(href, {
        alt: attrs.title || attrs['aria-label'] || '',
        context: [attrs.class, attrs['data-tags'], attrs['data-rating']].filter(Boolean).join(' ').slice(0, 240) || undefined,
      });
      continue;
    }
    if (href === pageNoHash) continue;
    if (PAGE_SKIP_EXT_RE.test(u.pathname)) continue;
    if (!seenLinks.has(href)) {
      seenLinks.add(href);
      links.push({ url: href });
      if (links.length >= MAX_LINKS_PER_PAGE) break;
    }
  }

  // Last sweep: absolute / protocol-relative image URLs sitting in scripts / JSON.
  const flattened = html.replace(/\\\//g, '/');
  const ABS_IMG_RE =
    /(?:https?:)?\/\/[a-z0-9][a-z0-9.-]*\.[a-z]{2,}(?::\d+)?\/[^\s"'<>\\{}|^`]+?\.(?:jpe?g|png|gif|webp|avif|bmp)(?:\?[^\s"'<>\\{}|^`]*)?/gi;
  let fallbackCount = 0;
  while ((m = ABS_IMG_RE.exec(flattened)) && fallbackCount < MAX_FALLBACK_PER_PAGE) {
    if (!byUrl.has(m[0]) && addImage(m[0], {})) fallbackCount++;
  }

  // Headings and body/page mature hints capture context that titles miss.
  const HEAD_RE = /<h[12]\b[^>]*>([\s\S]*?)<\/h[12]>/gi;
  let hm: RegExpExecArray | null;
  let hcount = 0;
  while ((hm = HEAD_RE.exec(html)) && hcount < 4) {
    const text = stripHtml(hm[1]).trim();
    if (text) {
      signalParts.push(text.slice(0, 200));
      hcount++;
    }
  }
  const bodyTag = /<body\b((?:[^>"']|"[^"]*"|'[^']*')*)>/i.exec(html);
  if (bodyTag) {
    const bodyAttrs = parseAttrs(bodyTag[1]);
    const bodyHint = [
      bodyAttrs.class,
      bodyAttrs['data-rating'],
      bodyAttrs['data-mature'],
      bodyAttrs['data-page-type'],
      bodyAttrs['data-content-rating'],
    ]
      .filter(Boolean)
      .join(' ');
    if (/(?:^|[\s_-])(?:nsfw|adult|mature|r18|r-18|explicit|porn|hentai|18\+)(?:$|[\s_-])/i.test(bodyHint)) {
      explicitMature = true;
    }
  }
  if (
    /\bdata-(?:mature|nsfw|explicit|rating)\s*=\s*["']?(?:true|1|yes|mature|adult|nsfw|explicit|r|xxx)["']?/i.test(html)
  ) {
    explicitMature = true;
  }

  return {
    title,
    images,
    links,
    matureSignals: signalParts.join(' ').slice(0, 1600),
    explicitMature,
  };
}

/* ------------------------------------------------------------------ */
/* Fetch + robots helpers                                             */
/* ------------------------------------------------------------------ */

async function readTextCapped(res: Response, maxBytes: number): Promise<string> {
  const ct = res.headers.get('content-type') || '';
  const cs = /charset\s*=\s*["']?([^;"'\s]+)/i.exec(ct)?.[1]?.trim().toLowerCase();
  let decoder: TextDecoder;
  try {
    decoder = new TextDecoder(cs || 'utf-8');
  } catch {
    decoder = new TextDecoder('utf-8');
  }
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value || value.byteLength === 0) continue;
    if (total + value.byteLength > maxBytes) {
      chunks.push(value.subarray(0, maxBytes - total));
      total = maxBytes;
      try {
        await reader.cancel();
      } catch {
        // ignore
      }
      break;
    }
    chunks.push(value);
    total += value.byteLength;
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return decoder.decode(merged);
}

function parseRobots(txt: string): {
  rules: { allow: boolean; pattern: string }[];
  crawlDelayMs: number;
  sitemaps: string[];
} {
  const rules: { allow: boolean; pattern: string }[] = [];
  const sitemaps: string[] = [];
  let crawlDelayMs = 0;
  let agents: string[] = [];
  let inRules = false;
  let applies = false;
  for (const rawLine of txt.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim();
    if (!line) continue;
    const colon = line.indexOf(':');
    if (colon < 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (key === 'user-agent') {
      if (inRules) {
        agents = [];
        inRules = false;
      }
      agents.push(value.toLowerCase());
      applies = agents.some((a) => a === '*' || a.includes('openchan') || a.includes('ochan'));
    } else if (key === 'allow' || key === 'disallow') {
      inRules = true;
      if (!applies || !value) continue;
      rules.push({ allow: key === 'allow', pattern: value });
    } else if (key === 'crawl-delay') {
      inRules = true;
      if (!applies) continue;
      const n = parseFloat(value);
      if (Number.isFinite(n) && n >= 0) {
        crawlDelayMs = Math.min(5000, Math.round(n * 1000));
      }
    } else if (key === 'sitemap') {
      if (value && /^https?:\/\//i.test(value) && sitemaps.length < 4) sitemaps.push(value);
    }
  }
  return { rules, crawlDelayMs, sitemaps };
}

function robotsAllows(rules: { allow: boolean; pattern: string }[], pathWithQuery: string): boolean {
  let best: { len: number; allow: boolean } | null = null;
  for (const rule of rules) {
    let pattern = rule.pattern;
    let endAnchored = false;
    if (pattern.endsWith('$')) {
      endAnchored = true;
      pattern = pattern.slice(0, -1);
    }
    const regexSource = pattern
      .split('*')
      .map((part) => escapeRe(part))
      .join('.*');
    let test: RegExp;
    try {
      test = new RegExp(`^${regexSource}${endAnchored ? '$' : ''}`);
    } catch {
      continue;
    }
    // Rule patterns are URLs paths; they usually start with '/'. Robots match
    // against the path + query string.
    if (test.test(pathWithQuery)) {
      const len = rule.pattern.length;
      if (!best || len > best.len || (len === best.len && rule.allow)) {
        best = { len, allow: rule.allow };
      }
    }
  }
  return best ? best.allow : true;
}

function shortUrl(raw: string): string {
  try {
    const u = new URL(raw);
    const s = u.hostname.replace(/^www\./, '') + u.pathname + (u.search ? u.search.slice(0, 26) : '');
    return s.length > 86 ? `${s.slice(0, 83)}…` : s;
  } catch {
    return raw.slice(0, 86);
  }
}

function errMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  if (/timeout|aborted/i.test(raw)) return 'timed out';
  return raw.slice(0, 120);
}

function fileNameOf(raw: string): string {
  try {
    const u = new URL(raw);
    const seg = u.pathname.split('/').filter(Boolean).pop() || '';
    return safeDecode(seg);
  } catch {
    return '';
  }
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(n, min), max);
}

function buildWebImage(
  img: ParsedImage,
  pageUrl: string,
  pageTitle: string,
  mature: boolean,
): WebImage {
  const host = hostOf(img.url) || hostOf(pageUrl) || 'web';
  const filename = fileNameOf(img.url);
  const baseName = filename
    .replace(/\.[a-z0-9]{2,5}$/i, '')
    .replace(/[-_]\d{3,5}x\d{3,5}$/i, '');
  const readable = titleCase(baseName.replace(/[+_~-]+/g, ' ')).slice(0, 110);
  const alt = truncate(stripHtml(img.alt || ''), 140).replace(/^file:\s*/i, '').trim();
  const looksGenericName = (s: string) =>
    !s ||
    s.length < 2 ||
    /^(?:image|img|photo|picture|untitled|thumbnail|image \d+|\d+|\.)$/i.test(s) ||
    /^[\w.-]+\.(?:jpe?g|png|gif|webp|avif|bmp)$/i.test(s) ||
    /^[\d\s._/-]+$/.test(s) ||
    /^[a-f0-9]{10,}$/i.test(s) ||
    /^(?:dsc|img|pxl|photo|pic|screenshot)[\s_-]*\d+$/i.test(s);
  const pageTitleClean = truncate(stripHtml(pageTitle || '').replace(/\s+/g, ' ').trim(), 110);
  const genericAlt = looksGenericName(alt);
  const title =
    (!genericAlt ? alt : '') ||
    (!looksGenericName(readable) ? readable : '') ||
    pageTitleClean ||
    `Image from ${host}`;

  const tagBits = smartTagsFor({
    host,
    imageUrl: img.url,
    pageUrl,
    pageTitle,
    alt,
    mature,
    width: img.width,
    height: img.height,
  });

  const descBits: string[] = [];
  if (alt && alt !== title && !genericAlt) descBits.push(alt);
  if (pageTitle && pageTitle !== title) descBits.push(truncate(pageTitle, 140));

  const id = `web:${crypto.createHash('sha1').update(img.url).digest('hex').slice(0, 16)}`;

  return {
    id,
    source: 'web',
    sourceName: host,
    via: 'web crawl',
    nativeId: img.url,
    title,
    license: 'Source site — check terms',
    pageUrl,
    thumbUrl: img.url,
    fullUrl: img.url,
    originalUrl: img.url,
    width: img.width,
    height: img.height,
    description: descBits.length ? truncate(descBits.join(' · '), 260) : undefined,
    tags: tagBits,
    mature: mature || undefined,
    referer: pageUrl,
    sourceQuery: `web:${host}`,
  };
}

/* ------------------------------------------------------------------ */
/* Crawler                                                             */
/* ------------------------------------------------------------------ */

class WebCrawler {
  private running = false;
  private stopRequested = false;
  private seedQueues: QueueEntry[][] = [];
  private seedCursor = 0;
  private queued = new Set<string>();
  private visited = new Set<string>();
  private seenImages = new Set<string>();
  private totalSeeds = 0;
  private pagesVisited = 0;
  private maxPages = 20;
  private maxDepth = 1;
  private maxImages = 200;
  private imagesFound = 0;
  private added = 0;
  private errors = 0;
  private mature = false;
  private sameSite = true;
  private respectRobots = true;
  private startedAt: number | null = null;
  private finishedAt: number | null = null;
  private current: string | null = null;
  private workers = DEFAULT_WORKERS;
  private hostNextAt = new Map<string, number>();
  private activeWorkers = 0;
  private sitemapScopes = new Set<string>();
  private log: CrawlLogEntry[] = [];
  private robotsCache = new Map<string, RobotsRules>();

  getState(): WebCrawlState {
    return {
      running: this.running,
      totalSeeds: this.totalSeeds,
      pagesVisited: this.pagesVisited,
      maxPages: this.maxPages,
      maxDepth: this.maxDepth,
      maxImages: this.maxImages,
      imagesFound: this.imagesFound,
      added: this.added,
      errors: this.errors,
      mature: this.mature,
      current: this.current,
      queueLength: this.queueSize(),
      startedAt: this.startedAt,
      finishedAt: this.finishedAt,
      log: this.log.slice(-120),
    };
  }

  private logLine(text: string, level: CrawlLogLevel = 'info') {
    this.log.push({ at: Date.now(), text, level });
    if (this.log.length > MAX_LOG) this.log.shift();
  }

  start(payload: WebCrawlOptions): { ok: boolean; message?: string } {
    if (this.running) return { ok: false, message: 'A web crawl is already running' };
    const seeds = normalizeSeeds(payload.seeds);
    if (!seeds.length) {
      return { ok: false, message: 'Add at least one valid http(s) URL to crawl' };
    }
    const maxPages = clampInt(payload.maxPages, 1, MAX_PAGES_HARD, 20);
    const maxDepth = clampInt(payload.maxDepth, 0, MAX_DEPTH_HARD, 1);
    const maxImages = clampInt(payload.maxImages, 1, MAX_IMAGES_HARD, 200);
    const workers = clampInt(payload.workers, 1, MAX_WORKERS, DEFAULT_WORKERS);
    const mature = payload.mature === true;
    const sameSite = payload.sameSite !== false;
    const respectRobots = payload.respectRobots !== false;

    this.seedQueues = [];
    this.seedCursor = 0;
    this.queued = new Set();
    this.visited = new Set();
    this.seenImages = new Set();
    seeds.forEach((seed, seedIndex) => {
      const u = new URL(seed);
      const scope = siteOf(u.hostname);
      const forceMature = mature || classifyMature({ url: seed, host: u.hostname }).mature;
      const key = canonicalKey(seed);
      if (this.queued.has(key)) return;
      this.queued.add(key);
      this.seedQueues.push([
        {
          url: seed,
          depth: 0,
          scope,
          forceMature,
          priority: 1000,
          seedIndex: this.seedQueues.length,
          referer: `${u.origin}/`,
        },
      ]);
    });
    this.totalSeeds = seeds.length;
    this.pagesVisited = 0;
    this.maxPages = maxPages;
    this.maxDepth = maxDepth;
    this.maxImages = maxImages;
    this.imagesFound = 0;
    this.added = 0;
    this.errors = 0;
    this.mature = mature;
    this.sameSite = sameSite;
    this.respectRobots = respectRobots;
    this.startedAt = Date.now();
    this.finishedAt = null;
    this.current = null;
    this.stopRequested = false;
    this.workers = workers;
    this.hostNextAt = new Map();
    this.activeWorkers = 0;
    this.sitemapScopes = new Set();
    this.running = true;
    this.log = [];
    this.logLine(
      `Web crawl started — ${seeds.length} ${seeds.length === 1 ? 'seed' : 'seeds'} · up to ${maxPages} ${maxPages === 1 ? 'page' : 'pages'} · depth ${maxDepth} · max ${maxImages} images · ${workers} ${workers === 1 ? 'lane' : 'lanes'}${mature ? ' · all tagged 18+' : ''}${respectRobots ? ' · respecting robots.txt' : ' · ignoring robots.txt'}`,
      'info',
    );
    void this.runLoop();
    const capped = maxImages;
    return {
      ok: true,
      message: `Web crawl started · ${seeds.length} ${seeds.length === 1 ? 'seed' : 'seeds'} · up to ${maxPages} pages · max ${capped} images`,
    };
  }

  stop() {
    if (!this.running) return;
    this.stopRequested = true;
    this.logLine('Stopping web crawl after the current page…', 'warn');
  }

  private async checkRobots(url: string): Promise<{ allowed: boolean; crawlDelayMs: number; sitemaps: string[] }> {
    try {
      const u = new URL(url);
      const origin = u.origin;
      let cached = this.robotsCache.get(origin);
      // a day old (or a failed fetch, after ten minutes): ask again; a site's rules change,
      // and one timeout mustn't mean "allow everything" until the next restart
      if (cached && Date.now() - cached.at > (cached.parsed ? 86_400_000 : 600_000)) {
        this.robotsCache.delete(origin);
        cached = undefined;
      }
      if (!cached) {
        const base: RobotsRules = {
          rules: [],
          crawlDelayMs: 0,
          sitemaps: [],
          at: Date.now(),
          parsed: true,
        };
        try {
          const res = await safeFetch(`${origin}/robots.txt`, {
            redirect: 'follow',
            headers: { 'User-Agent': USER_AGENT, Accept: 'text/plain,*/*;q=0.5' },
            signal: AbortSignal.timeout(6000),
          });
          const ct = (res.headers.get('content-type') || '').toLowerCase();
          if (res.ok && !ct.includes('text/html')) {
            const txt = await readTextCapped(res, 100_000);
            const parsed = parseRobots(txt);
            cached = {
              ...base,
              rules: parsed.rules,
              crawlDelayMs: parsed.crawlDelayMs,
              sitemaps: parsed.sitemaps,
            };
          } else {
            try {
              await res.body?.cancel();
            } catch {
              // ignore
            }
            cached = base;
          }
        } catch {
          // unreachable: allowed for now (as before), but only for a short while
          cached = { ...base, parsed: false };
        }
        this.robotsCache.set(origin, cached);
        while (this.robotsCache.size > 5000) this.robotsCache.delete(this.robotsCache.keys().next().value as string);
      }
      const path = u.pathname + u.search;
      return {
        allowed: robotsAllows(cached.rules, path),
        crawlDelayMs: cached.crawlDelayMs,
        sitemaps: cached.sitemaps,
      };
    } catch {
      return { allowed: true, crawlDelayMs: 0, sitemaps: [] };
    }
  }

  private queueSize(): number {
    let total = 0;
    for (const q of this.seedQueues) total += q.length;
    return total;
  }

  private pushToSeed(entry: QueueEntry) {
    const q = this.seedQueues[entry.seedIndex];
    if (!q) return;
    // Priority queue: richer content links first, pagination on top; ties stay FIFO.
    let i = 0;
    while (
      i < q.length &&
      (q[i].priority > entry.priority ||
        (q[i].priority === entry.priority && q[i].depth <= entry.depth))
    ) {
      i++;
    }
    q.splice(i, 0, entry);
  }

  /** Round-robin across seed sites, so every seed gets a fair share of budget. */
  private takeNext(): QueueEntry | null {
    const n = this.seedQueues.length;
    for (let k = 0; k < n; k++) {
      const idx = this.seedCursor % n;
      this.seedCursor = (idx + 1) % n;
      const q = this.seedQueues[idx];
      while (q.length) {
        const entry = q.shift()!;
        if (this.visited.has(canonicalKey(entry.url))) continue;
        return entry;
      }
    }
    return null;
  }

  private async runLoop() {
    try {
      const lanes = Math.max(1, Math.min(this.workers, this.maxPages));
      await Promise.all(Array.from({ length: lanes }, () => this.workerLoop()));
      this.finishedAt = Date.now();
      const stopped = this.stopRequested;
      const capHit = this.added >= this.maxImages;
      this.logLine(
        stopped
          ? `Web crawl stopped — visited ${this.pagesVisited} ${this.pagesVisited === 1 ? 'page' : 'pages'}, found ${this.imagesFound} images, +${this.added} new indexed.`
          : `Web crawl complete — visited ${this.pagesVisited} ${this.pagesVisited === 1 ? 'page' : 'pages'}, found ${this.imagesFound} images, +${this.added} new indexed${capHit ? ' · image cap reached' : ''}${this.queueSize() ? ` · ${this.queueSize()} links left in queue` : ''}.`,
        stopped ? 'warn' : 'ok',
      );
    } finally {
      this.running = false;
      this.stopRequested = false;
      this.current = null;
      indexStore.flush();
    }
  }

  /** One crawl lane: pulls the next queued URL and processes it until caps or stop. */
  private async workerLoop() {
    while (
      !this.stopRequested &&
      this.pagesVisited < this.maxPages &&
      this.added < this.maxImages
    ) {
      const entry = this.takeNext();
      if (!entry) {
        // Another lane may still be fetching a page that will enqueue more links.
        if (this.activeWorkers > 0 && !this.stopRequested) {
          await new Promise((r) => setTimeout(r, 40));
          continue;
        }
        break;
      }
      const key = canonicalKey(entry.url);
      if (this.visited.has(key)) continue;
      this.visited.add(key);
      this.activeWorkers++;
      this.current = shortUrl(entry.url);
      try {
        await this.processPage(entry);
      } catch (err) {
        this.errors++;
        this.logLine(`Error on ${shortUrl(entry.url)} — ${errMessage(err)}`, 'error');
      } finally {
        this.activeWorkers--;
        this.current = this.activeWorkers > 0 ? this.current : null;
      }
    }
  }

  /** Reserve the next polite request slot for a host (workers on other hosts proceed in parallel). */
  private async waitForHostSlot(origin: string, delayMs: number) {
    const now = Date.now();
    const slot = Math.max(now, this.hostNextAt.get(origin) ?? 0);
    this.hostNextAt.set(origin, slot + delayMs);
    const wait = slot - now;
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  }

  /** Discover sitemap.xml (from robots.txt or /sitemap.xml) on seed sites for deeper raw coverage. */
  private async discoverSitemap(
    finalUrl: string,
    entry: QueueEntry,
    robotsSitemaps: string[],
  ) {
    if (this.sitemapScopes.has(entry.scope)) return;
    this.sitemapScopes.add(entry.scope);
    let origin = '';
    try {
      origin = new URL(finalUrl).origin;
    } catch {
      return;
    }
    const candidates = Array.from(new Set([...robotsSitemaps, `${origin}/sitemap.xml`])).slice(0, 2);
    const locs: string[] = [];
    let childFetches = 0;

    const fetchXml = async (target: string): Promise<string | null> => {
      try {
        const res = await safeFetch(target, {
          redirect: 'follow',
          headers: { 'User-Agent': USER_AGENT, Accept: 'application/xml,text/xml,*/*;q=0.5' },
          signal: AbortSignal.timeout(8000),
        });
        const ct = (res.headers.get('content-type') || '').toLowerCase();
        if (!res.ok || ct.includes('text/html')) {
          try {
            await res.body?.cancel();
          } catch {
            // ignore
          }
          return null;
        }
        return await readTextCapped(res, 2_500_000);
      } catch {
        return null;
      }
    };

    const collectLocs = (xml: string): string[] => {
      const out: string[] = [];
      const re = /<loc>\s*(?:<!\[CDATA\[)?([^<\]]+)(?:\]\]>)?\s*<\/loc>/gi;
      let m: RegExpExecArray | null;
      while ((m = re.exec(xml))) {
        const raw = m[1].trim().replace(/&amp;/g, '&');
        if (raw) out.push(raw);
      }
      return out;
    };

    const processXml = async (xml: string, isChild: boolean) => {
      const isIndex = /<sitemapindex\b/i.test(xml);
      const found = collectLocs(xml);
      if (isIndex) {
        if (isChild) return;
        for (const child of found.slice(0, SITEMAP_MAX_CHILDREN)) {
          if (childFetches >= SITEMAP_MAX_CHILDREN || locs.length >= SITEMAP_MAX_URLS) break;
          childFetches++;
          const sub = await fetchXml(child);
          if (sub) await processXml(sub, true);
        }
      } else {
        for (const loc of found) {
          if (locs.length >= SITEMAP_MAX_URLS) break;
          locs.push(loc);
        }
      }
    };

    for (const candidate of candidates) {
      if (this.stopRequested || locs.length >= SITEMAP_MAX_URLS) break;
      const xml = await fetchXml(candidate);
      if (xml) await processXml(xml, false);
    }
    if (!locs.length) return;

    let queuedCount = 0;
    let scopeSite = '';
    try {
      scopeSite = siteOf(new URL(origin).hostname);
    } catch {
      scopeSite = siteOf(origin);
    }
    for (const loc of locs) {
      if (queuedCount >= MAX_LINKS_QUEUED_PER_PAGE) break;
      let u: URL;
      try {
        u = new URL(loc);
      } catch {
        continue;
      }
      if (IMAGE_EXT_RE.test(u.pathname)) continue;
      if (this.sameSite && siteOf(u.hostname) !== scopeSite) continue;
      if (/\.(?:xml|txt|json|gz)$/i.test(u.pathname)) continue;
      const classified = classifyLink(loc);
      // Sitemap entries are real pages even when their path looks like boilerplate
      // (e.g. /sitemap-articles.html) — keep them as low-priority candidates.
      const priority = classified.priority > 0 ? classified.priority : 8;
      const pagination = classified.pagination;
      const key = canonicalKey(loc);
      if (this.queued.has(key) || this.visited.has(key)) continue;
      this.queued.add(key);
      this.pushToSeed({
        url: loc,
        depth: pagination ? 1 : 1,
        scope: entry.scope,
        forceMature: entry.forceMature,
        priority: Math.min(priority, 110),
        seedIndex: entry.seedIndex,
        referer: origin + '/',
      });
      queuedCount++;
    }
    if (queuedCount > 0) {
      this.logLine(`Sitemap for ${entry.scope} → ${queuedCount} links queued`, 'info');
    }
  }

  private async processPage(entry: QueueEntry) {
    let robotsSitemaps: string[] = [];
    let hostDelay = BASE_DELAY_MS;
    let disallowed = false;
    if (this.respectRobots) {
      const robots = await this.checkRobots(entry.url);
      robotsSitemaps = robots.sitemaps;
      hostDelay = Math.max(BASE_DELAY_MS, robots.crawlDelayMs);
      if (!robots.allowed) {
        disallowed = true;
      }
    }
    let origin = '';
    try {
      origin = new URL(entry.url).origin;
    } catch {
      origin = entry.url;
    }
    await this.waitForHostSlot(origin, hostDelay);
    if (disallowed) {
      this.pagesVisited++;
      this.logLine(`Skipped ${shortUrl(entry.url)} — disallowed by robots.txt`, 'warn');
      return;
    }

    let res: Response;
    try {
      res = await safeFetch(entry.url, {
        redirect: 'follow',
        headers: {
          'User-Agent': USER_AGENT,
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.8',
          ...(entry.referer ? { Referer: entry.referer } : {}),
        },
        signal: AbortSignal.timeout(PAGE_TIMEOUT_MS),
      });
    } catch (err) {
      this.pagesVisited++;
      this.errors++;
      this.logLine(`Fetch failed ${shortUrl(entry.url)} — ${errMessage(err)}`, 'error');
      return;
    }

    const finalUrl = res.url || entry.url;
    const ct = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();

    if (!res.ok) {
      try {
        await res.body?.cancel();
      } catch {
        // ignore
      }
      this.pagesVisited++;
      this.errors++;
      this.logLine(`HTTP ${res.status} ${shortUrl(finalUrl)}`, 'error');
      return;
    }

    const isHtml = !ct || ct === 'text/html' || ct === 'application/xhtml+xml';
    const looksImageFile = IMAGE_EXT_RE.test(new URL(finalUrl).pathname);

    // A seed or followed link can point straight at an image file (some hosts
    // serve images as application/octet-stream).
    if (ct.startsWith('image/') || (!isHtml && looksImageFile)) {
      this.pagesVisited++;
      try {
        await res.body?.cancel();
      } catch {
        // ignore
      }
      const host = hostOf(finalUrl);
      const mature =
        entry.forceMature ||
        classifyMature({
          url: finalUrl,
          host,
          alt: fileNameOf(finalUrl),
        }).mature;
      const imageKey = canonicalKey(finalUrl);
      if (this.seenImages.has(imageKey)) {
        this.logLine(`Image ${shortUrl(finalUrl)} — already seen this run`, 'info');
        return;
      }
      this.seenImages.add(imageKey);
      const item = buildWebImage({ url: finalUrl }, finalUrl, '', mature);
      const isNew = (await indexStore.addMany([item], `web:${host}`, 1)) > 0;
      this.imagesFound++;
      if (isNew) this.added++;
      this.logLine(
        `Image ${shortUrl(finalUrl)} → ${isNew ? '+1 new' : 'already indexed'}${mature ? ' · 18+' : ''}`,
        isNew ? 'ok' : 'info',
      );
      return;
    }

    if (!isHtml) {
      try {
        await res.body?.cancel();
      } catch {
        // ignore
      }
      this.pagesVisited++;
      this.logLine(`Skipped ${shortUrl(finalUrl)} — ${ct || 'not HTML'}`, 'info');
      return;
    }

    let html: string;
    try {
      html = await readTextCapped(res, MAX_HTML_BYTES);
    } catch (err) {
      this.pagesVisited++;
      this.errors++;
      this.logLine(`Read failed ${shortUrl(finalUrl)} — ${errMessage(err)}`, 'error');
      return;
    }
    this.pagesVisited++;

    const page = parsePage(html, finalUrl);
    const host = hostOf(finalUrl);
    const pageMature =
      entry.forceMature ||
      page.explicitMature ||
      classifyMature({
        pageUrl: finalUrl,
        host,
        title: page.title,
        description: page.matureSignals,
      }).mature;

    let seenOnPage = 0;
    let addedOnPage = 0;
    // the page's pictures go to the index together (on its writer thread)
    const batch: WebImage[] = [];
    for (const img of page.images) {
      if (this.added >= this.maxImages || this.stopRequested) break;
      const imageKey = canonicalKey(img.url);
      if (this.seenImages.has(imageKey)) continue;
      this.seenImages.add(imageKey);
      seenOnPage++;
      const imgHost = hostOf(img.url);
      const mature =
        pageMature ||
        classifyMature({
          url: img.url,
          host: imgHost,
          alt: img.alt,
          extra: img.context,
        }).mature;
      batch.push(buildWebImage(img, finalUrl, page.title, mature));
      this.imagesFound++;
    }
    if (batch.length) {
      const n = await indexStore.addMany(batch, `web:${host}`, 1);
      this.added += n;
      addedOnPage += n;
    }

    // Queue links for deeper hops — content/thread/gallery links first, pagination
    // stays at the same depth so a gallery or thread can be paged through fully.
    let queuedCount = 0;
    if (entry.depth <= this.maxDepth && !this.stopRequested && this.added < this.maxImages) {
      const candidates = page.links
        .map((l) => ({ link: l.url, ...classifyLink(l.url, l.rel) }))
        .sort((a, b) => b.priority - a.priority);
      for (const item of candidates) {
        if (queuedCount >= MAX_LINKS_QUEUED_PER_PAGE) break;
        const { link, priority, pagination } = item;
        if (priority <= 0) continue;
        if (!pagination && entry.depth >= this.maxDepth) continue;
        const key = canonicalKey(link);
        if (this.queued.has(key) || this.visited.has(key)) continue;
        let u: URL;
        try {
          u = new URL(link);
        } catch {
          continue;
        }
        if (this.sameSite && siteOf(u.hostname) !== entry.scope) continue;
        const linkSite = siteOf(u.hostname);
        if (SHARE_HOSTS.has(linkSite) && linkSite !== entry.scope) continue;
        this.queued.add(key);
        this.pushToSeed({
          url: link,
          depth: pagination ? entry.depth : entry.depth + 1,
          scope: entry.scope,
          forceMature: pageMature,
          priority,
          seedIndex: entry.seedIndex,
          referer: finalUrl,
        });
        queuedCount++;
      }
    }

    // Seed pages on sparse sites also mine their sitemap for deep coverage.
    if (
      entry.depth === 0 &&
      this.maxDepth >= 1 &&
      !this.stopRequested &&
      this.added < this.maxImages &&
      page.links.length < 120
    ) {
      await this.discoverSitemap(finalUrl, entry, robotsSitemaps);
    }

    this.logLine(
      `${shortUrl(finalUrl)} → ${seenOnPage} ${seenOnPage === 1 ? 'image' : 'images'}, +${addedOnPage} new${pageMature ? ' · 18+' : ''}${queuedCount ? ` · ${queuedCount} links queued` : ''}`,
      addedOnPage > 0 ? 'ok' : 'info',
    );
  }
}

export const webCrawler = new WebCrawler();
