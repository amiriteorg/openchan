import { describe, expect, it } from 'vitest';
import { merge3 } from '../web/src/merge';
import { archiveResized, fullOrigin, gridOrigin, originalOrigin, proxyPath } from '../src/lib/gridImage';

const ids = (xs: { id: string }[]) => xs.map((x) => x.id).sort();
const o = (id: string, v = 0) => ({ id, v });

describe('three-way sync merge', () => {
  it('keeps additions from both sides', () => {
    expect(ids(merge3([o('a'), o('b')], [o('a'), o('c')], new Set(['a']), (x) => x.id))).toEqual(['a', 'b', 'c']);
  });
  it('a removal on this device sticks', () => {
    expect(ids(merge3([o('a')], [o('a'), o('b')], new Set(['a', 'b']), (x) => x.id))).toEqual(['a']);
  });
  it('a removal on another device sticks', () => {
    expect(ids(merge3([o('a'), o('b')], [o('a')], new Set(['a', 'b']), (x) => x.id))).toEqual(['a']);
  });
  it('with no base yet, it is a union (nothing is lost on first sign-in)', () => {
    expect(ids(merge3([o('a')], [o('b')], new Set(), (x) => x.id))).toEqual(['a', 'b']);
  });
  it('lets pick choose between two copies', () => {
    const out = merge3([o('a', 1)], [o('a', 2)], new Set(['a']), (x) => x.id, (l, r) => (r.v > l.v ? r : l));
    expect(out).toEqual([o('a', 2)]);
  });
});

describe('Internet Archive images go through IIIF', () => {
  const ia = 'https://archive.org/download/classic-mg-car_20220320/Classic%20MG%20car.JPG';
  it('rewrites a file URL to a resized copy that never upscales', () => {
    expect(archiveResized(ia, 720)).toBe('https://iiif.archive.org/image/iiif/3/classic-mg-car_20220320%2FClassic%20MG%20car.JPG/full/!720,2880/0/default.jpg');
    expect(archiveResized('https://archive.org/download/x/sub/dir/p.png', 720)).toContain('/x%2Fsub%2Fdir%2Fp.png/full/');
  });
  it('leaves everything else alone', () => {
    for (const u of ['https://archive.org/services/img/x', 'https://archive.org/download/x/book.pdf', 'https://upload.wikimedia.org/a.jpg'])
      expect(archiveResized(u, 720)).toBe(u);
  });
  it('grid and viewer use resized copies, downloads keep the original', () => {
    const it = { source: 'archive', thumbUrl: ia, fullUrl: ia };
    expect(gridOrigin(it).url).toContain('!720,');
    expect(fullOrigin(it).url).toContain('!1600,');
    expect(originalOrigin(it).url).toBe(ia);
    expect(proxyPath(ia)).not.toContain('&w=');
  });
});

describe('Openverse tiles', () => {
  it('come from the Flickr / Wikimedia file, not the throttled thumbnail endpoint', () => {
    const it = { source: 'openverse', thumbUrl: 'https://api.openverse.org/v1/images/x/thumb/', fullUrl: 'https://api.openverse.org/v1/images/x/thumb/', originalUrl: 'https://live.staticflickr.com/65535/1_a_b.jpg' };
    expect(gridOrigin(it).url).toBe(it.originalUrl);
    expect(fullOrigin(it).url).toBe(it.originalUrl);
    expect(gridOrigin({ ...it, originalUrl: 'https://example.com/a.jpg' }).url).toBe(it.thumbUrl);
  });
});
