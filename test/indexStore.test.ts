import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { IndexStore } from '../server/indexStore';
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
