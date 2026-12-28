import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { IndexStore, hamming } from '../server/indexStore';
import type { ImageQuality, WebImage } from '../src/types';

let n = 0;
function img(over: Partial<WebImage> = {}): WebImage {
  n++;
  return {
    id: `t:${n}`,
    source: 'wikimedia',
    sourceName: 'Wikimedia Commons',
    title: `Picture ${n}`,
    thumbUrl: `https://img.example/${n}/thumb.jpg`,
    fullUrl: `https://img.example/${n}/full.jpg`,
    pageUrl: `https://example.org/p/${n}`,
    width: 1600,
    height: 1000,
    tags: [],
    ...over,
  } as WebImage;
}

function quality(over: Partial<ImageQuality> = {}): ImageQuality {
  return {
    width: 2000, height: 1400, bytes: 400_000, format: 'jpeg', bpp: 1.2, sharpness: 300, colorfulness: 40,
    brightness: 0.5, graphic: false, hasAlpha: false, dhash: '0123456789abcdef', dominant: 'blue',
    score: 70, tier: 'good', tags: ['hd', 'photo'], ai: { verdict: 'unknown', signals: [] }, at: Date.now(),
    ...over,
  };
}

describe('IndexStore (SQLite)', () => {
  let store: IndexStore;
  beforeEach(() => {
    store = new IndexStore(':memory:');
  });
  afterEach(() => store.close());

  it('a very common word takes the quick path: newest title matches, best first', () => {
    store.commonDocs = 5;
    for (let i = 0; i < 12; i++) store.add(img({ title: `Portrait ${i}` }), 'q');
    store.add(img({ title: 'Landscape', description: 'not a portrait in the title' }), 'q');
    expect(store.isCommon(['portrait'])).toBe(true);
    const r = store.search({ q: 'portrait', limit: 10 });
    expect(r.items).toHaveLength(10);
    expect(r.items.every((i) => /Portrait/.test(i.title ?? ''))).toBe(true);
    // a page the title-only pool can't fill falls back to ranking every match
    const all = store.search({ q: 'portrait', limit: 50 });
    expect(all.items).toHaveLength(13);
  });

  it('keeps its count in step with adds and removals', () => {
    const items = [img(), img(), img()];
    expect(store.size).toBe(0);
    for (const it of items) store.add(it, 'q');
    expect(store.size).toBe(3);
    store.removeById(items[0].id);
    expect(store.size).toBe(2);
  });

  it('a worse copy probed later becomes the duplicate', () => {
    const a = img();
    const b = img();
    store.add(a, 'q');
    store.add(b, 'q');
    store.applyQuality(a.id, quality({ score: 90, dhash: 'f0f0f0f0f0f0f0f0' }));
    store.applyQuality(b.id, quality({ score: 50, dhash: 'f0f0f0f0f0f0f0f1' }));
    expect(store.get(b.id)?.dupeOf).toBe(a.id);
    expect(store.get(a.id)?.dupeOf).toBeUndefined();
  });

  it('adds, counts and finds items by id', () => {
    const a = img();
    expect(store.add(a, 'brutalist architecture')).toBe(true);
    expect(store.add(a, 'brutalist architecture')).toBe(false);
    expect(store.size).toBe(1);
    expect(store.has(a.id)).toBe(true);
    expect(store.get(a.id)?.queries).toEqual(['brutalist architecture']);
  });

  it('collapses the same picture arriving under another id', () => {
    const a = img({ fullUrl: 'https://cdn.example/x/photo.jpg?utm_source=feed' });
    const b = img({ fullUrl: 'https://cdn.example/x/photo.jpg', source: 'openverse' });
    store.add(a, 'one');
    expect(store.add(b, 'two')).toBe(false);
    expect(store.size).toBe(1);
    expect(store.get(a.id)?.queries).toEqual(['one', 'two']);
  });

  it('full-text search needs every token and ranks titles first', () => {
    store.add(img({ title: 'Swiss poster, 1962', description: 'typographic' }), 'posters');
    store.add(img({ title: 'A landscape', description: 'a swiss poster hangs on the wall' }), 'misc');
    store.add(img({ title: 'Swiss mountains' }), 'nature');
    const res = store.search({ q: 'swiss poster' });
    expect(res.total).toBe(2);
    expect(res.items[0].title).toBe('Swiss poster, 1962');
  });

  it('a loose search looks for the rarer of two words, and for pairs of three', () => {
    store.commonDocs = 5;
    for (let i = 0; i < 8; i++) store.add(img({ title: `yellow thing ${i}` }), 'seed', 1);
    for (let i = 0; i < 3; i++) store.add(img({ title: `umbrella ${i}` }), 'seed', 1);
    store.add(img({ title: 'yellow umbrella' }), 'seed', 1);
    const two = store.search({ q: 'yellow umbrella', any: true, notAll: true, limit: 50 }).items.map((x) => x.title);
    expect(two.sort()).toEqual(['umbrella 0', 'umbrella 1', 'umbrella 2']);
    store.add(img({ title: 'yellow umbrella shop' }), 'seed', 1);
    const three = store.search({ q: 'yellow umbrella rain', any: true, notAll: true, limit: 50 }).items.map((x) => x.title);
    expect(three.sort()).toEqual(['yellow umbrella', 'yellow umbrella shop']);
  });

  it('remembers only the last ten searches that found a picture', () => {
    const x = img({ title: 'Always there' });
    for (let i = 0; i < 40; i++) store.add(x, `term ${i}`);
    const rows = (store as unknown as { db: { prepare(q: string): { get(): { n: number } } } }).db.prepare('SELECT count(*) AS n FROM item_queries').get().n;
    expect(rows).toBe(10);
    expect(store.search({ query: 'term 39' }).items).toHaveLength(1);
    expect(store.search({ query: 'term 3' }).items).toHaveLength(0);
  });

  it('a full index lets go of copies and poor pictures before good ones', () => {
    const old = Array.from({ length: 12 }, (_, i) => img({ title: `old ${i}` }));
    for (const x of old) store.add(x, 'q');
    old.forEach((x, i) => store.applyQuality(x.id, quality({ score: i < 3 ? 20 : 90, dhash: (0x1111111111111111n * BigInt(i + 1)).toString(16).padStart(16, '0') })));
    (store as unknown as { pruneOldest(n: number): void }).pruneOldest(3);
    expect(old.filter((x) => !store.has(x.id)).map((x) => x.title)).toEqual(['old 0', 'old 1', 'old 2']);
  });

  it('pages a loose search without repeating the all-words matches', () => {
    for (let i = 0; i < 5; i++) store.add(img({ title: `red barn number ${i}` }), 'seed', 1);
    for (let i = 0; i < 5; i++) store.add(img({ title: `old barn number ${i}` }), 'seed', 1);
    const all = store.search({ q: 'red barn', limit: 50 });
    expect(all.items).toHaveLength(5);
    const some = store.search({ q: 'red barn', any: true, notAll: true, limit: 50 });
    expect(some.items).toHaveLength(5);
    const allIds = new Set(all.items.map((i) => i.id));
    expect(some.items.some((i) => allIds.has(i.id))).toBe(false);
  });

  it('falls back to prefixes on later pages too', () => {
    for (let i = 0; i < 6; i++) store.add(img({ title: `brutalist tower ${i}` }), 'seed', 1);
    expect(store.search({ q: 'brutali', limit: 3, offset: 3 }).items).toHaveLength(3);
  });

  it('matches word prefixes and ignores diacritics', () => {
    store.add(img({ title: 'Café typography specimens' }), 'x');
    expect(store.search({ q: 'cafe typo' }).total).toBe(1);
  });

  it('hides mature, duplicates and AI unless asked', () => {
    store.add(img({ title: 'Clean sky' }), 'sky');
    store.add(img({ title: 'Sky nsfw nude' }), 'sky');
    store.add(img({ title: 'Sky render', tags: ['midjourney', 'ai art'] }), 'sky');
    expect(store.search({ q: 'sky' }).total).toBe(2);
    expect(store.search({ q: 'sky', mature: true }).total).toBe(3);
    expect(store.search({ q: 'sky', hideAi: true }).items.map((i) => i.title)).toEqual(['Clean sky']);
  });

  it('walks a topic tag in quality order', () => {
    const ids = [30, 90, 60].map((score) => {
      const it = img({ title: `poster ${score}`, tags: ['posters'] });
      store.add(it, 'posters');
      store.applyQuality(it.id, quality({ score, dhash: (BigInt(score) * 0x9e3779b97f4a7c15n % (1n << 64n)).toString(16).padStart(16, '0') }));
      return it.id;
    });
    const res = store.search({ tag: 'posters', minQuality: 55, sort: 'quality' });
    expect(res.items.map((i) => i.quality?.score)).toEqual([90, 60]);
    expect(ids).toHaveLength(3);
  });

  it('collapses near-duplicates by dHash, keeping the better copy', () => {
    const a = img({ title: 'one' });
    const b = img({ title: 'two' });
    const c = img({ title: 'three' });
    store.add(a, 'q');
    store.add(b, 'q');
    store.add(c, 'q');
    store.applyQuality(a.id, quality({ score: 60, dhash: 'ffff0000ffff0000' }));
    store.applyQuality(b.id, quality({ score: 80, dhash: 'ffff0000ffff000f' })); // 4 bits away, better
    store.applyQuality(c.id, quality({ score: 90, dhash: '0000ffff0000ffff' })); // far away
    expect(store.get(a.id)?.dupeOf).toBe(b.id);
    expect(store.get(b.id)?.dupeOf).toBeUndefined();
    expect(store.search({}).items.map((i) => i.id).sort()).toEqual([b.id, c.id].sort());
    expect(store.qualityStats().dupes).toBe(1);
  });

  it('replaces derived quality tags and keeps tag counts right', () => {
    const a = img({ tags: ['posters', 'hd'] });
    store.add(a, 'q');
    store.applyQuality(a.id, quality({ tags: ['4k', 'vivid'] }));
    const tags = store.get(a.id)!.tags!;
    expect(tags).toContain('4k');
    expect(tags).not.toContain('hd');
    const top = store.stats().topTags.map((t) => t.tag);
    expect(top).toContain('4k');
    expect(top).not.toContain('hd');
  });

  it('probes wanted items first, then unprobed, then items lacking AI evidence', () => {
    const a = img();
    const b = img();
    const c = img();
    for (const x of [a, b, c]) store.add(x, 'q');
    store.applyQuality(c.id, { ...quality({ dhash: '1111111111111111' }), ai: undefined });
    store.prioritize([a.id]);
    expect(store.nextToProbe(10).map((i) => i.id)).toEqual([a.id, b.id, c.id]);
    store.applyQuality(b.id, null);
    expect(store.nextToProbe(10).map((i) => i.id)).toEqual([a.id, c.id]);
  });

  it('filters by source, query, orientation and size', () => {
    store.add(img({ title: 'wide', width: 3000, height: 1000 }), 'alpha');
    store.add(img({ title: 'tall', width: 800, height: 2000, source: 'met' }), 'beta');
    expect(store.search({ orientation: 'portrait' }).items[0].title).toBe('tall');
    expect(store.search({ source: 'met' }).total).toBe(1);
    expect(store.search({ query: 'ALPHA' }).items[0].title).toBe('wide');
    expect(store.search({ minDim: 2500 }).items[0].title).toBe('wide');
  });

  it('falls back to any-word matching when asked', () => {
    store.add(img({ title: 'Swiss poster' }), 'q');
    store.add(img({ title: 'Bauhaus chair' }), 'q');
    expect(store.search({ q: 'swiss chair' }).total).toBe(0);
    expect(store.search({ q: 'swiss chair', any: true }).total).toBe(2);
  });

  it('requires every filter tag (colour, kind)', () => {
    const a = img({ title: 'red graphic' });
    const b = img({ title: 'red photo' });
    store.add(a, 'q');
    store.add(b, 'q');
    store.applyQuality(a.id, quality({ tags: ['red', 'graphic'], dhash: 'aaaaaaaaaaaaaaaa' }));
    store.applyQuality(b.id, quality({ tags: ['red', 'photo'], dhash: '5555555555555555' }));
    expect(store.search({ allTags: ['red'] }).total).toBe(2);
    expect(store.search({ allTags: ['red', 'graphic'] }).items.map((i) => i.id)).toEqual([a.id]);
    expect(store.search({ q: 'red', allTags: ['photo'] }).items.map((i) => i.id)).toEqual([b.id]);
    // a topic walk with filters (tags checked before the item row), and with a shape on top
    expect(store.search({ tag: 'red', allTags: ['graphic'] }).items.map((i) => i.id)).toEqual([a.id]);
    expect(store.search({ tag: 'red', allTags: ['photo', 'graphic'] }).items).toEqual([]);
    expect(store.search({ tag: 'red', allTags: ['graphic'], orientation: 'portrait' }).items.map((i) => i.id)).toEqual(
      store.search({ allTags: ['red', 'graphic'], orientation: 'portrait' }).items.map((i) => i.id),
    );
    expect(store.search({ q: 'red', tag: 'graphic' }).items.map((i) => i.id)).toEqual([a.id]);
  });

  it('finds similar pictures by their distinctive words, not by the item itself', () => {
    const seed = img({ title: 'Bauhaus exhibition poster', tags: ['bauhaus', 'typography'] });
    store.add(seed, 'q');
    const near = img({ title: 'Bauhaus lettering study', tags: ['typography'] });
    const far = img({ title: 'Mountain lake at dawn' });
    store.add(near, 'q');
    store.add(far, 'q');
    // filler so the shared words aren't "too common" for the 8% cut-off
    for (let i = 0; i < 60; i++) store.add(img({ title: `filler ${i} landscape` }), 'q');
    for (let i = 0; i < 3; i++) store.add(img({ title: `bauhaus poster ${i}`, tags: ['typography'] }), 'q');
    const r = store.similar(seed.id);
    const ids = r.items.map((i) => i.id);
    expect(ids).not.toContain(seed.id);
    expect(ids).toContain(near.id);
    expect(ids).not.toContain(far.id);
    expect(r.terms).toContain('bauhaus');
  });

  it('finds pictures like a set of pictures, leaving the set itself out', () => {
    const a = img({ title: 'Brutalist concrete tower', tags: ['brutalism'] });
    const b = img({ title: 'Brutalist housing block', tags: ['brutalism'] });
    const near = img({ title: 'Concrete brutalism in Belgrade', tags: ['brutalism'] });
    const far = img({ title: 'Mountain lake at dawn' });
    for (const x of [a, b, near, far]) store.add(x, 'q');
    for (let i = 0; i < 60; i++) store.add(img({ title: `filler ${i} landscape` }), 'q');
    for (let i = 0; i < 3; i++) store.add(img({ title: `brutalist estate ${i}`, tags: ['brutalism'] }), 'q');
    const r = store.similar(`${a.id} ${b.id} missing:1`);
    const ids = r.items.map((i) => i.id);
    expect(ids).not.toContain(a.id);
    expect(ids).not.toContain(b.id);
    expect(ids).toContain(near.id);
    expect(ids).not.toContain(far.id);
  });

  it('counts differing bits correctly', () => {
    expect(hamming('0000000000000000', '0000000000000000')).toBe(0);
    expect(hamming('0000000000000000', 'ffffffffffffffff')).toBe(64);
    expect(hamming('0000000000000000', '000000000000000f')).toBe(4);
    expect(hamming('8000000000000001', '0000000000000000')).toBe(2);
  });

  it('does not collapse different pictures that merely share a hash band', () => {
    const a = img();
    const b = img();
    store.add(a, 'q');
    store.add(b, 'q');
    // same lowest 13 bits (band 0), far apart everywhere else
    store.applyQuality(a.id, quality({ dhash: '0000000000001abc', score: 60 }));
    store.applyQuality(b.id, quality({ dhash: 'fffffffffffe1abc', score: 70 }));
    expect(store.get(a.id)?.dupeOf).toBeUndefined();
    expect(store.get(b.id)?.dupeOf).toBeUndefined();
    expect(store.qualityStats().dupes).toBe(0);
  });

  it('rebuilds near-duplicate links from stored hashes', async () => {
    const [a, b, c] = [img(), img(), img()];
    for (const x of [a, b, c]) store.add(x, 'q');
    store.applyQuality(a.id, quality({ dhash: '00000000000000ff', score: 50 }));
    store.applyQuality(b.id, quality({ dhash: '00000000000000f0', score: 80 }));
    store.applyQuality(c.id, quality({ dhash: 'ffffffff00000000', score: 90 }));
    expect(await store.rebuildDupes()).toBe(1);
    expect(store.get(a.id)?.dupeOf).toBe(b.id);
    expect(store.get(c.id)?.dupeOf).toBeUndefined();
  });

  it('keeps crawl cursors in meta', () => {
    store.setMeta('bulk', { i: 42 });
    expect(store.getMeta<{ i: number }>('bulk')?.i).toBe(42);
  });
});

describe('IndexStore legacy import', () => {
  it('imports data/index.json once and renames it', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openchan-idx-'));
    const legacy = {
      version: 1,
      items: [
        { ...img({ title: 'Imported poster' }), indexedAt: 1, queries: ['posters'] },
        { ...img({ title: 'Same picture', fullUrl: 'https://x.example/a.jpg' }), indexedAt: 2, queries: ['a'] },
        { ...img({ title: 'Same picture again', fullUrl: 'https://x.example/a.jpg' }), indexedAt: 3, queries: ['b'] },
      ],
      queries: [{ query: 'posters', count: 1, pageMask: 1, at: 1 }],
      crawledChannels: ['ch1'],
    };
    fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify(legacy));
    const s = new IndexStore(path.join(dir, 'index.db'));
    expect(s.size).toBe(2);
    expect(s.dedupeStats().collapsedOnLoad).toBe(1);
    expect(s.search({ q: 'imported' }).total).toBe(1);
    expect(s.getQueries()[0].query).toBe('posters');
    expect(fs.existsSync(path.join(dir, 'index.json.imported'))).toBe(true);
    s.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('quality-check queue', () => {
  let store: IndexStore;
  beforeEach(() => {
    store = new IndexStore(':memory:');
  });
  afterEach(() => store.close());
  it('draws from every source, not just the one being crawled hardest', () => {
    for (let i = 0; i < 300; i++) store.add(img({ id: `arena:${i}`, source: 'arena', title: `a ${i}` }), 'seed', 1);
    for (let i = 0; i < 10; i++) store.add(img({ id: `met:${i}`, source: 'met', title: `m ${i}` }), 'seed', 1);
    for (let i = 0; i < 10; i++) store.add(img({ id: `nasa:${i}`, source: 'nasa', title: `n ${i}` }), 'seed', 1);
    const next = store.nextToProbe(60);
    const by = (s: string) => next.filter((x) => x.source === s).length;
    expect(by('met')).toBe(10);
    expect(by('nasa')).toBe(10);
    expect(next.length).toBe(60);
  });
});
