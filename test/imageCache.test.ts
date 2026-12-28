import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { beforeAll, describe, expect, it } from 'vitest';
import { GRID_WIDTH, GRID_WIDTHS, fullOrigin, gridOrigin, proxyPath } from '../src/lib/gridImage';

// the proxy keeps its disk cache under ./data/image-cache: give it a scratch directory
let proxy: typeof import('../server/proxy');
const home = process.cwd();
beforeAll(async () => {
  process.chdir(fs.mkdtempSync(path.join(os.tmpdir(), 'oc-img-')));
  proxy = await import('../server/proxy');
  process.chdir(home);
});

const picture = () =>
  sharp({ create: { width: 1800, height: 1200, channels: 3, background: '#c0392b' } }).jpeg().toBuffer();

describe('grid image variants', () => {
  it('tiles come from the thumbnail, the viewer from the full image', () => {
    const it = { source: 'wikimedia', thumbUrl: 'https://upload.wikimedia.org/t.jpg', fullUrl: 'https://upload.wikimedia.org/f.jpg' };
    expect(gridOrigin(it)).toEqual({ url: it.thumbUrl, any: false });
    expect(fullOrigin(it)).toEqual({ url: it.fullUrl, any: false });
    expect(gridOrigin({ ...it, source: 'mastodon' }).any).toBe(true);
  });
  it('the pre-cached width is one the grid asks for', () => {
    expect(GRID_WIDTHS).toContain(GRID_WIDTH);
    expect(proxyPath('https://a.b/c.jpg', GRID_WIDTH, true)).toBe(`/api/img?url=${encodeURIComponent('https://a.b/c.jpg')}&any=1&w=${GRID_WIDTH}`);
  });
});

describe('seeding the image cache from the quality probe', () => {
  it('stores the tile so the first browser request is a cache hit, without going upstream', async () => {
    const url = 'https://upload.wikimedia.org/wikipedia/commons/x/openchan-seed-test.jpg';
    expect(await proxy.seedVariant(url, false, await picture(), 'image/jpeg', GRID_WIDTH)).toBe(true);
    // the same transform /api/img builds for ?w=720
    const r = await proxy.fetchProxiedImage(url, { width: GRID_WIDTH, quality: undefined, format: 'webp' });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.cache).not.toBe('miss');
    expect(r.type).toBe('image/webp');
    expect((await sharp(r.body).metadata()).width).toBe(GRID_WIDTH);
  });

  it('does not redo a tile that is already cached', async () => {
    const url = 'https://upload.wikimedia.org/wikipedia/commons/x/openchan-seed-twice.jpg';
    const buf = await picture();
    expect(await proxy.seedVariant(url, false, buf, 'image/jpeg', GRID_WIDTH)).toBe(true);
    expect(await proxy.seedVariant(url, false, buf, 'image/jpeg', GRID_WIDTH)).toBe(false);
  });

  it('refuses hosts the proxy would refuse', async () => {
    expect(await proxy.seedVariant('https://evil.example/x.jpg', false, await picture(), 'image/jpeg', GRID_WIDTH)).toBe(false);
  });
});

describe('who can make the server fetch an image', () => {
  it('any-host mode fetches only pictures openchan found', async () => {
    proxy.setAnyHostPolicy((u) => u.includes('known.example'));
    const r = await proxy.fetchAnyImage('https://stranger.example/x.jpg', undefined, undefined, 'cell-a');
    expect(r).toMatchObject({ ok: false, status: 403 });
    proxy.setAnyHostPolicy(() => true);
  });
  it('each network gets a budget of fresh fetches a minute; our own warm-up has none', () => {
    const t = 1_000_000;
    let ok = 0;
    for (let i = 0; i < 700; i++) if (proxy.takeFetchBudget('cell-b', t)) ok++;
    expect(ok).toBe(600);
    expect(proxy.takeFetchBudget('cell-b', t + 61_000)).toBe(true);
    expect(proxy.takeFetchBudget(undefined, t)).toBe(true);
  });
  it('only known source hosts in the plain mode, and never private addresses', () => {
    expect(proxy.isAllowedImageUrl('https://upload.wikimedia.org/a.jpg')).toBe(true);
    expect(proxy.isAllowedImageUrl('https://iiif.archive.org/image/iiif/3/x%2Fy.jpg/full/!720,2880/0/default.jpg')).toBe(true);
    expect(proxy.isAllowedImageUrl('https://evil.example/a.jpg')).toBe(false);
    expect(proxy.isAllowedImageUrl('http://127.0.0.1:7000/a.jpg')).toBe(false);
    expect(proxy.isAnyImageUrl('file:///etc/passwd')).toBe(false);
  });
});

describe('what the quality check downloads', () => {
  it('archive.org: a resized IIIF copy, keeping the real size; Openverse: the original file', async () => {
    const { probeSource } = await import('../server/quality');
    const ia = 'https://archive.org/download/x/photo.jpg';
    expect(probeSource({ source: 'archive', fullUrl: ia, thumbUrl: ia, width: 6000, height: 4000 })).toEqual({ url: expect.stringContaining('iiif.archive.org'), derivative: true });
    expect(probeSource({ source: 'archive', fullUrl: ia, thumbUrl: ia })).toEqual({ url: ia, derivative: false });
    expect(probeSource({ source: 'openverse', fullUrl: 'https://api.openverse.org/v1/images/x/thumb/', thumbUrl: '', originalUrl: 'https://live.staticflickr.com/1/2_3_b.jpg' }).url).toBe('https://live.staticflickr.com/1/2_3_b.jpg');
    expect(probeSource({ source: 'met', fullUrl: 'https://images.metmuseum.org/a.jpg', thumbUrl: '' })).toEqual({ url: 'https://images.metmuseum.org/a.jpg', derivative: false });
  });
});

describe('tile shapes', () => {
  it('reads width and height from a WebP file', async () => {
    const sharp = (await import('sharp')).default;
    const { webpSize } = await import('../server/proxy');
    const make = (o: object) => sharp({ create: { width: 321, height: 97, channels: 4, background: { r: 9, g: 90, b: 9, alpha: 0.5 } } }).webp(o).toBuffer();
    expect(webpSize(await make({ lossless: true }))).toEqual([321, 97]);
    expect(webpSize(await make({ quality: 60 }))).toEqual([321, 97]);
    expect(webpSize(await sharp(await make({})).flatten().webp().toBuffer())).toEqual([321, 97]);
    expect(webpSize(Buffer.from('not a picture at all, no, not even one'))).toBeNull();
  });
});
