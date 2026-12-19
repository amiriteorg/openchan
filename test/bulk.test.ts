import { describe, expect, it } from 'vitest';
import { bulkVocabulary } from '../server/bulkVocab';
import { worthIndexing } from '../server/bulk';
import { classifyWebImageMature } from '../src/lib/webCrawl';
import type { WebImage } from '../src/types';

const base = { id: 'x', source: 'wikimedia', thumbUrl: 'https://a/b.jpg', title: 'Swiss poster', width: 1200, height: 900 } as WebImage;

describe('bulk crawl vocabulary', () => {
  const vocab = bulkVocabulary();
  it('is large and unique', () => {
    expect(vocab.length).toBeGreaterThan(1000);
    expect(new Set(vocab.map((q) => q.toLowerCase())).size).toBe(vocab.length);
  });
  it('starts with the creative topics the feed shows', () => {
    expect(vocab.slice(0, 40).join(' | ')).toMatch(/web design|typography|poster/);
  });
  it('contains nothing the 18+ classifier would flag', () => {
    const flagged = vocab.filter((q) => classifyWebImageMature({ ...base, title: q }));
    expect(flagged).toEqual([]);
  });
});

describe('worthIndexing', () => {
  it('keeps a normal picture', () => expect(worthIndexing(base)).toBe(true));
  it('drops mature items', () => expect(worthIndexing({ ...base, mature: true })).toBe(false));
  it('drops tiny images', () => expect(worthIndexing({ ...base, width: 300, height: 200 })).toBe(false));
  it('keeps images with unknown size', () => expect(worthIndexing({ ...base, width: undefined, height: undefined })).toBe(true));
  it('drops spam', () => expect(worthIndexing({ ...base, title: 'Book a call for a free quote on your small business website' })).toBe(false));
});

describe('crawl vocabulary', () => {
  it('carries on past the old end with the documentary record and ephemera', async () => {
    const { bulkVocabulary } = await import('../server/bulkVocab');
    const v = bulkVocabulary();
    expect(v.length).toBeGreaterThan(1586 + 150);
    expect(v.indexOf('protest')).toBeGreaterThan(1500);
    expect(v).toContain('war photography');
    expect(v).toContain('ghost sign');
    expect(new Set(v.map((x) => x.toLowerCase())).size).toBe(v.length);
  });
});

describe('terms grown from the index', () => {
  it('keep specific subjects, drop stopwords, colours and vague words', async () => {
    const { crawlableTag } = await import('../server/suggest');
    for (const ok of ['art deco', 'lighthouse', 'tram', 'bauhaus', 'street market']) expect(crawlableTag(ok)).toBe(ok);
    for (const bad of ['and', 'white', 'design', 'people', 'metal', 'nsfw', 'img 2041', 'photooftheday']) expect(crawlableTag(bad)).toBeNull();
  });
});
