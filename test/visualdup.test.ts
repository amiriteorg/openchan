import { describe, expect, it } from 'vitest';
import { dhashFromGrey, hamming, makeVisualDedupe } from '../web/src/visualdup';
import { gate } from '../server/relevance';
import { topicFor } from '../src/lib/categories';

const gradient = (shift = 0, noise = 0) => Array.from({ length: 72 }, (_, i) => ((i % 9) * 25 + Math.floor(i / 9) * 7 + shift + ((i * 7919) % 11) * noise) % 256);

describe('visual near-duplicates (feed)', () => {
  it('the same picture re-encoded or brightened hashes the same', () => {
    expect(hamming(dhashFromGrey(gradient()), dhashFromGrey(gradient(10)))).toBeLessThanOrEqual(5);
  });
  it('a different picture does not', () => {
    const other = Array.from({ length: 72 }, (_, i) => (i * 97) % 256);
    expect(hamming(dhashFromGrey(gradient()), dhashFromGrey(other))).toBeGreaterThan(5);
  });
  it('the registry hides the second copy only', () => {
    const seen = makeVisualDedupe();
    const h = dhashFromGrey(gradient());
    expect(seen('a', h)).toBe(false);
    expect(seen('b', h)).toBe(true);
    expect(seen('a', h)).toBe(false); // the first copy re-rendering is not a duplicate of itself
    expect(seen('c', null)).toBe(false); // flat/unknown images are never hidden
  });
});

describe('cross-posts (server)', () => {
  it('the same caption at the same shape from two platforms is one image', () => {
    const fashion = topicFor('Fashion')!;
    const it = (source: string, w: number, h: number) =>
      ({ id: `${source}${w}`, source, sourceName: source, nativeId: '1', title: 'Knitwear editorial, black and white fashion shoot', license: '', pageUrl: '', thumbUrl: `https://${source}.example/a${w}.jpg`, fullUrl: `https://${source}.example/a${w}.jpg`, tags: [], width: w, height: h }) as any;
    const r = gate([it('mastodon', 2000, 1500), it('bluesky', 1600, 1200), it('pixelfed', 1500, 2000)], { topic: fashion, query: 'Fashion' });
    expect(r.kept.map((x) => x.source)).toEqual(['mastodon', 'pixelfed']); // 4:3 twice → once; the portrait crop stays
    expect(r.dropped['cross-post']).toBe(1);
  });
});

describe('one tile per post (server)', () => {
  it('a four-image Mastodon post becomes one result', () => {
    const fashion = topicFor('Fashion')!;
    const img = (i: number) =>
      ({ id: `m:${i}`, source: 'mastodon', sourceName: 'Mastodon', nativeId: String(i), title: `Lookbook ${i}, fashion editorial`, license: '', pageUrl: 'https://mastodon.social/@a/1', thumbUrl: `https://files.example/${i}.jpg`, fullUrl: `https://files.example/${i}.jpg`, tags: [], width: 2000, height: 2600 + i }) as any;
    const r = gate([img(0), img(1), img(2), img(3)], { topic: fashion, query: 'Fashion' });
    expect(r.kept).toHaveLength(1);
    expect(r.dropped['same-post']).toBe(3);
  });
});

describe('series (server)', () => {
  const fashion = topicFor('Fashion')!;
  const post = (title: string, i: number, source = 'pixelfed', via = '@BO_Photography1') =>
    ({ id: `${source}:${i}`, source, sourceName: source, via, nativeId: String(i), title, license: '', pageUrl: `https://p.example/${i}`, thumbUrl: `https://p.example/${i}.jpg`, fullUrl: `https://p.example/${i}.jpg`, tags: ['fashion'], width: 1080, height: 1177 + i }) as any;
  it('"Part 1 of 3 … Part 3 of 3" from one photographer shows once', () => {
    const r = gate([1, 2, 3].map((n) => post(`Model Noelline Part ${n} of 3 #portrait #fashion`, n)), { topic: fashion, query: 'Fashion' });
    expect(r.kept).toHaveLength(1);
    expect(r.dropped.series).toBe(2);
  });
  it('numbered files from one Are.na project show once', () => {
    const r = gate([5, 7].map((n) => post(`NewLettering0${n}.jpg`, n, 'arena', '#streetwear')), { topic: fashion, query: 'Fashion' });
    expect(r.kept).toHaveLength(1);
  });
  it('different people using the same caption are not a series', () => {
    const a = { ...post('Outfit of the day, fashion', 1, 'mastodon', '@a'), height: 1600 };
    const b = { ...post('Outfit of the day, fashion', 2, 'mastodon', '@b'), height: 900 };
    const r = gate([a, b], { topic: fashion, query: 'Fashion' });
    expect(r.kept).toHaveLength(2);
  });
  it('museum titles like "Fashion plate" are not collapsed', () => {
    const r = gate([1, 2, 3].map((n) => post('Fashion plate', n, 'met', 'The Met')), { topic: fashion, query: 'Fashion' });
    expect(r.kept).toHaveLength(3);
  });
});

describe('the registry', () => {
  it('agrees with counting the differing bits, whatever the hash', () => {
    let s = 5;
    const r = () => (s = (s * 16807) % 2147483647);
    const rand = () => ((BigInt(r()) << 40n) ^ (BigInt(r()) << 18n) ^ BigInt(r())) & 0xffffffffffffffffn;
    for (let i = 0; i < 400; i++) {
      const a = rand();
      let b = a;
      for (let k = 0; k < i % 11; k++) b ^= 1n << BigInt(r() % 64);
      const seen = makeVisualDedupe(5);
      expect(seen('a', a)).toBe(false);
      expect(seen('b', b)).toBe(hamming(a, b) <= 5);
    }
  });
});
