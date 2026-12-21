import { describe, expect, it } from 'vitest';
import { gate } from '../server/relevance';
import { coverage, parseQuery, queryTerms, rerank } from '../server/rerank';

// Where a search's words are found decides whether a result answers it (server/rerank.ts coverage).
let n = 0;
const item = (o: Record<string, unknown>) =>
  ({ id: `m${n++}`, source: 'flickr', sourceName: 'Flickr', nativeId: 'x', title: '', license: '', pageUrl: `https://x.org/p/${n}`, thumbUrl: `https://x.org/${n}.jpg`, fullUrl: `https://x.org/${n}.jpg`, tags: [], width: 1600, height: 1200, ...o }) as any;
const kept = (it: any, query: string, extra: Record<string, unknown> = {}) => gate([it], { query, ...extra }).kept.length === 1;

describe('field-weighted match', () => {
  it('a species seen at a place called Sunset Beach is not a sunset beach', () => {
    const crab = item({ source: 'inaturalist', title: 'Atlantic Ghost Crab (Ocypode quadrata)', via: 'Ocean Isle Beach, Sunset Beach, NC, US', tags: ['atlantic ghost crab', 'animalia', 'nature'] });
    expect(kept(crab, 'sunset beach')).toBe(false);
  });
  it("an observer's notes don't make a spider a kitchen interior", () => {
    const spider = item({ source: 'inaturalist', title: 'Zebra Jumping Spider (Salticus scenicus)', description: 'Found on the wall of my kitchen', tags: ['arachnida', 'nature'] });
    expect(kept(spider, 'kitchen interior')).toBe(false);
    expect(kept(spider, 'jumping spider')).toBe(true);
  });
  it('one word of two in a description is not enough; in the title it is', () => {
    expect(kept(item({ title: 'House by the sea', description: 'the kitchen opens to the garden' }), 'kitchen interior')).toBe(false);
    expect(kept(item({ title: 'Kitchen, 1962' }), 'kitchen interior')).toBe(true);
    expect(kept(item({ title: 'Untitled', description: 'a modern kitchen interior in oak' }), 'kitchen interior')).toBe(true);
  });
  it('an account or provider name alone never counts', () => {
    expect(kept(item({ title: 'Haulers', creator: 'Red Grooms' }), 'red')).toBe(false);
    expect(kept(item({ title: 'Bird on a wire', via: '@redcar_photos' }), 'car')).toBe(false);
  });
  it('a curated channel name counts like a description', () => {
    expect(kept(item({ source: 'arena', title: 'IMG_2231.jpg', via: 'kitchen interiors' }), 'kitchen')).toBe(true);
  });
  it('a colour word counts when the picture measurably is that colour', () => {
    const c = coverage(item({ title: 'Ferrari 250 GTO', tags: ['car'], quality: { score: 80, tags: ['red'] } }), queryTerms('red car'));
    expect(c.strong).toBe(2);
  });
  it('the phrase in the title is a full match', () => {
    expect(coverage(item({ title: 'Sunset beach, Oahu' }), queryTerms('sunset beach')).phrase).toBe('strong');
  });
  it('ranks title matches above description-only matches', () => {
    const a = item({ title: 'A ship', description: 'kitchen interior from the 1950s' });
    const b = item({ title: 'Kitchen interior' });
    expect(rerank([a, b], { query: 'kitchen interior' })[0]).toBe(b);
  });
});

describe('search syntax', () => {
  it('parses minus words and quoted phrases', () => {
    expect(parseQuery('kitchen -spider -bugs')).toEqual({ text: 'kitchen', exclude: ['spider', 'bugs'], phrases: [] });
    expect(parseQuery('"art deco" poster')).toEqual({ text: 'art deco poster', exclude: [], phrases: ['art deco'] });
    expect(parseQuery('t-shirt design').exclude).toEqual([]);
  });
  it('minus words leave results out, plurals included', () => {
    const q = parseQuery('garden -spider');
    expect(kept(item({ title: 'Garden spiders at dawn' }), q.text, { exclude: q.exclude })).toBe(false);
    expect(kept(item({ title: 'Garden at dawn' }), q.text, { exclude: q.exclude })).toBe(true);
  });
  it('quoted phrases must be said word for word', () => {
    const q = parseQuery('"art deco" poster');
    expect(kept(item({ title: 'Art deco travel poster' }), q.text, { phrases: q.phrases })).toBe(true);
    expect(kept(item({ title: 'Deco art poster' }), q.text, { phrases: q.phrases })).toBe(false);
  });
});
