import { describe, expect, it } from 'vitest';
import { parseFilters, passesFilters } from '../server/api';
import type { IndexedImage, WebImage } from '../src/types';

const it0 = { id: 'a', source: 'met', thumbUrl: 'https://x/a.jpg', title: 'x', width: 2400, height: 1200 } as WebImage;

describe('designer filters', () => {
  it('parses only known values', () => {
    expect(parseFilters(new URLSearchParams('color=Red&shape=portrait&hd=1&kind=graphic'))).toEqual({ color: 'red', shape: 'portrait', hd: true, kind: 'graphic' });
    expect(parseFilters(new URLSearchParams('color=chartreuse&shape=round&hd=yes&kind=vector'))).toEqual({});
  });
  it('checks size and shape from dimensions', () => {
    expect(passesFilters(it0, { hd: true, shape: 'landscape' })).toBe(true);
    expect(passesFilters(it0, { shape: 'portrait' })).toBe(false);
    expect(passesFilters({ ...it0, width: 1000, height: 800 }, { hd: true })).toBe(false);
    expect(passesFilters({ ...it0, width: undefined }, { shape: 'landscape' })).toBe(false);
  });
  it('needs a quality probe to prove colour or kind', () => {
    expect(passesFilters(it0, { color: 'red' })).toBe(false);
    const probed = { ...it0, quality: { tags: ['red', 'photo'] } } as unknown as IndexedImage;
    expect(passesFilters(probed, { color: 'red', kind: 'photo' })).toBe(true);
    expect(passesFilters(probed, { color: 'blue' })).toBe(false);
  });
});
