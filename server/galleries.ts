/**
 * More places with pictures worth looking at, none of which needs a key: Scryfall (fantasy
 * illustration, one painting per card), DeviantArt's public feeds, the David Rumsey map
 * collection, and the National Gallery of Art's open data. The registry is in sources.ts.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { WebImage } from '../src/types';
import type { RunOpts, SourceResult } from './sources';
import { cleanTags, fetchJson, safeFetch, stripHtml, truncate, USER_AGENT } from './util';

type Adapter = (query: string, page: number, opts: RunOpts) => Promise<SourceResult>;
const per = (opts: RunOpts | undefined, normal: number, max: number) => (opts?.perPage ? Math.min(opts.perPage, max) : normal);

/* ---------------- Scryfall ---------------- */

interface ScryFace { name?: string; artist?: string; type_line?: string; flavor_text?: string; image_uris?: { art_crop?: string } }
export interface ScryCard extends ScryFace {
  id: string;
  set_name?: string;
  released_at?: string;
  scryfall_uri?: string;
  card_faces?: ScryFace[];
}

/** The painting on each card, credited to its artist (Scryfall's own condition for using the crop). */
export function scryfallItems(cards: ScryCard[], query: string): WebImage[] {
  const items: WebImage[] = [];
  for (const c of cards) {
    const f = c.image_uris ? c : c.card_faces?.find((x) => x.image_uris?.art_crop);
    const art = f?.image_uris?.art_crop;
    const artist = f?.artist ?? c.artist;
    if (!f || !art || !artist) continue;
    const kinds = (f.type_line ?? c.type_line ?? '').split(/[^\p{L}'-]+/u).filter((w) => w.length > 2 && !/^(basic|legendary|snow|token|world)$/i.test(w));
    items.push({
      id: `scryfall:${c.id}`,
      source: 'scryfall',
      sourceName: 'Scryfall',
      nativeId: c.id,
      title: f.name ?? c.name ?? 'Card art',
      creator: artist,
      date: c.released_at,
      license: '© Wizards of the Coast — card art, check rights',
      pageUrl: (c.scryfall_uri ?? `https://scryfall.com/card/${c.id}`).replace(/\?.*$/, ''),
      thumbUrl: art,
      fullUrl: art,
      originalUrl: art,
      // (the size isn't given: nearly every crop is 626 × 457)
      width: 626,
      height: 457,
      description: truncate([f.flavor_text, c.set_name].filter(Boolean).join(' · ').replace(/\*/g, ''), 240) || undefined,
      tags: cleanTags([...kinds, 'fantasy art', 'illustration'], 8),
      sourceQuery: query,
    });
  }
  return items;
}

export const scryfall: Adapter = async (query, page, opts) => {
  // card names, their type and what the painting shows ("art:" tags are kept by Scryfall's community)
  const w = query.toLowerCase().replace(/[^\p{L}\p{N}\s'-]/gu, ' ').split(/\s+/).filter(Boolean).slice(0, 5);
  if (!w.length) return { items: [] };
  const word = w.join('-');
  const q = `(${w.map((x) => `name:"${x}"`).join(' ')}) or art:"${word}"`;
  const size = per(opts, 24, 58);
  const each = Math.floor(175 / size); // a page there holds 175: several of ours
  const at = Math.floor((page - 1) / each) + 1;
  const params = new URLSearchParams({ q, unique: 'art', order: 'released', page: String(at) });
  const data = await fetchJson<{ data?: ScryCard[]; total_cards?: number }>(`https://api.scryfall.com/cards/search?${params}`, { timeout: 7000 }).catch((e: Error) => {
    if (/HTTP 404/.test(e.message)) return { data: [], total_cards: 0 }; // its way of saying "nothing found"
    throw e;
  });
  const from = ((page - 1) % each) * size;
  return { items: scryfallItems((data.data ?? []).slice(from, from + size), query), total: data.total_cards };
};

/* ---------------- DeviantArt ---------------- */

const unxml = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&amp;/g, '&');
const pick = (xml: string, re: RegExp) => unxml(re.exec(xml)?.[1] ?? '').trim();

export function deviantartItems(xml: string, query: string): WebImage[] {
  const items: WebImage[] = [];
  for (const x of xml.split('<item>').slice(1)) {
    const img = /<media:content\b[^>]*medium="image"[^>]*>/.exec(x)?.[0] ?? '';
    const url = unxml(/\burl="([^"]+)"/.exec(img)?.[1] ?? '');
    const page = pick(x, /<link>([^<]+)<\/link>/);
    const id = /-(\d+)$/.exec(page)?.[1];
    if (!/^https:\/\/[a-z0-9.-]+\.wixmp\.com\//.test(url) || !id) continue;
    const words = pick(x, /<media:keywords>([^<]*)<\/media:keywords>/).split(/,\s*/);
    items.push({
      id: `deviantart:${id}`,
      source: 'deviantart',
      sourceName: 'DeviantArt',
      nativeId: id,
      title: truncate(stripHtml(pick(x, /<media:title[^>]*>([^<]*)<\/media:title>/)) || 'Untitled', 120),
      creator: pick(x, /<media:credit role="author"[^>]*>([^<]+)<\/media:credit>/) || undefined,
      date: (() => {
        const d = new Date(pick(x, /<pubDate>([^<]+)<\/pubDate>/));
        return Number.isNaN(+d) ? undefined : d.toISOString().slice(0, 10);
      })(),
      license: truncate(pick(x, /<media:copyright[^>]*>([^<]+)<\/media:copyright>/), 80) || '© the artist — check rights',
      pageUrl: page,
      thumbUrl: url,
      fullUrl: url,
      originalUrl: url,
      width: Number(/\bwidth="(\d+)"/.exec(img)?.[1]) || undefined,
      height: Number(/\bheight="(\d+)"/.exec(img)?.[1]) || undefined,
      // (says so when a picture was made with an image generator: src/lib/ai.ts reads it)
      description: truncate(stripHtml(pick(x, /<media:description[^>]*>([^<]*)<\/media:description>/)), 240) || undefined,
      tags: cleanTags(words, 8),
      mature: !/<media:rating>nonadult<\/media:rating>/.test(x) || undefined,
      sourceQuery: query,
    });
  }
  return items;
}

export const deviantart: Adapter = async (query, page, opts) => {
  // the feed always sends 60: a search takes 20 of them, about what other sources bring
  const n = per(opts, 20, 60);
  const params = new URLSearchParams({ type: 'deviation', q: query, offset: String((page - 1) * n) });
  const res = await safeFetch(`https://backend.deviantart.com/rss.xml?${params}`, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(8000) });
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    throw new Error(`HTTP ${res.status}`);
  }
  return { items: deviantartItems(await res.text(), query).slice(0, n) };
};

/* ---------------- David Rumsey Map Collection ---------------- */

export interface RumseyHit {
  id: string;
  displayName?: string;
  fieldValues?: Record<string, string[]>[];
  urlSize2?: string;
  urlSize4?: string;
}

export function rumseyItems(hits: RumseyHit[], query: string): WebImage[] {
  const items: WebImage[] = [];
  for (const h of hits) {
    const f = Object.assign({}, ...(h.fieldValues ?? [])) as Record<string, string[]>;
    const big = h.urlSize4?.replace(/^http:/, 'https:');
    if (!h.id || !big?.startsWith('https://media.davidrumsey.com/')) continue;
    items.push({
      id: `rumsey:${h.id}`,
      source: 'rumsey',
      sourceName: 'David Rumsey Maps',
      nativeId: h.id,
      title: truncate(h.displayName || f['Short Title']?.[0] || 'Map', 120),
      creator: f.Author?.[0],
      date: f.Date?.[0],
      license: 'CC BY-NC-SA 3.0 — David Rumsey Map Collection',
      licenseUrl: 'https://creativecommons.org/licenses/by-nc-sa/3.0/',
      pageUrl: `https://www.davidrumsey.com/luna/servlet/detail/${h.id}`,
      thumbUrl: big,
      fullUrl: big,
      originalUrl: big,
      description: truncate(f.Note?.[0] ?? f['Pub Note']?.[0] ?? '', 240) || undefined,
      tags: cleanTags(['map', ...(f.Type ?? []), ...(f.Subject ?? []), ...(f.City ?? []), ...(f.Country ?? [])], 8),
      sourceQuery: query,
    });
  }
  return items;
}

export const rumsey: Adapter = async (query, page, opts) => {
  const n = per(opts, 16, 50);
  const params = new URLSearchParams({ q: query, bs: String(n), os: String((page - 1) * n) });
  const data = await fetchJson<{ results?: RumseyHit[]; totalResults?: string }>(`https://www.davidrumsey.com/luna/servlet/as/search?${params}`, { timeout: 25_000 });
  return { items: rumseyItems(data.results ?? [], query), total: Number(data.totalResults) || undefined };
};

/* ---------------- National Gallery of Art (open data) ---------------- */

/** A line of data/imports/nga.ndjson, made by scripts/import-nga.mjs from the gallery's own CSV files. */
export interface NgaRow { u: string; o: string; t: string; a?: string; d?: string; m?: string; c?: string; x?: string; w?: number; h?: number }

export function ngaItem(r: NgaRow): WebImage {
  const size = (n: number) => `https://api.nga.gov/iiif/${r.u}/full/!${n},${n}/0/default.jpg`;
  return {
    id: `nga:${r.o}`,
    source: 'nga',
    sourceName: 'National Gallery of Art',
    nativeId: r.o,
    title: truncate(r.t || 'Untitled', 140),
    creator: r.a || undefined,
    date: r.d || undefined,
    license: 'CC0',
    licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
    pageUrl: `https://www.nga.gov/artworks/${r.o}`,
    thumbUrl: size(800),
    fullUrl: size(1600),
    originalUrl: size(4000),
    width: r.w,
    height: r.h,
    description: truncate([r.m, r.x].filter(Boolean).join('. '), 280) || undefined,
    tags: cleanTags([r.c ?? '', ...(r.m ?? '').split(/,| on | and /).slice(0, 3)], 6),
  };
}

const importFile = (name: string) => path.join(process.env.OPENCHAN_DATA_DIR || path.join(process.cwd(), 'data'), 'imports', name);

/** The next `n` lines of an import file from byte `at`; `next` is where to go on, undefined at the end. */
export async function readLines(file: string, at: number, n: number): Promise<{ lines: string[]; next?: number }> {
  const fh = await fs.promises.open(file, 'r').catch(() => null);
  if (!fh) return { lines: [] };
  try {
    const buf = Buffer.alloc(256 * 1024);
    const { bytesRead } = await fh.read(buf, 0, buf.length, at);
    const lines: string[] = [];
    let from = 0;
    while (lines.length < n) {
      const nl = buf.subarray(0, bytesRead).indexOf(10, from);
      if (nl < 0) break;
      lines.push(buf.toString('utf8', from, nl));
      from = nl + 1;
    }
    return { lines, next: lines.length ? at + from : undefined };
  } finally {
    await fh.close();
  }
}

export async function ngaStep(at: number): Promise<{ items: WebImage[]; next?: number }> {
  const { lines, next } = await readLines(importFile('nga.ndjson'), at, 100);
  return { items: lines.filter(Boolean).map((l) => ngaItem(JSON.parse(l) as NgaRow)), next };
}
