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
