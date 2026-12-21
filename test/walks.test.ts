import { afterEach, describe, expect, it, vi } from 'vitest';
import { adultWalks } from '../server/walks';

// The 18+ crawl reads whole boards in id order (server/walks.ts).
const urls: string[] = [];
function answer(body: unknown) {
  vi.stubGlobal('fetch', async (u: string) => {
    urls.push(String(u));
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  });
}
afterEach(() => {
  vi.unstubAllGlobals();
  urls.length = 0;
});
const walk = (id: string) => adultWalks().find((w) => w.id === id)!;

describe('walks', () => {
  it('Danbooru: from the newest, then before the oldest id seen', async () => {
    answer([
      { id: 500, file_url: 'https://cdn.donmai.us/a.jpg', large_file_url: 'https://cdn.donmai.us/a.jpg', rating: 'e', file_ext: 'jpg', tag_string_general: 'nude', image_width: 1000, image_height: 1400 },
      { id: 480, file_url: 'https://cdn.donmai.us/b.jpg', rating: 'e', file_ext: 'jpg', tag_string_general: 'loli nude' },
    ]);
    const w = walk('walk:danbooru:e');
    const a = await w.step(undefined);
    expect(urls[0]).toContain('page=1');
    expect(urls[0]).toContain('limit=200');
    expect(a.next).toBe(480);
    // the minors check runs in the mapper: the second post never comes out
    expect(a.items.map((i) => i.id)).toEqual(['danbooru:500']);
    expect(a.items[0].mature).toBe(true);
    await w.step(a.next);
    expect(urls[1]).toContain('page=b480');
  });
  it('e621: the bare-array answer, the site blacklist in the tags', async () => {
    answer([{ id: 9, rating: 'e', tags: { general: ['nude'] }, files: { meta: { ext: 'png' }, original: { url: 'https://static1.e621.net/data/x.png', width: 900, height: 900 } } }]);
    const a = await walk('walk:e621:e').step(undefined);
    expect(a.items).toHaveLength(1);
    expect(a.next).toBe(9);
    expect(decodeURIComponent(urls[0]).replace(/\+/g, ' ')).toContain('rating:e -young -cub -loli -shota');
  });
  it('Moebooru: id:<N in the tags; an empty page ends the walk', async () => {
    answer([]);
    const a = await walk('walk:yandere:e').step(1000);
    expect(decodeURIComponent(urls[0]).replace(/\+/g, ' ')).toContain('rating:e id:<1000');
    expect(a.next).toBeUndefined();
  });
});
