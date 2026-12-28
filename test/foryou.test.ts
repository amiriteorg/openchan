import { describe, expect, it } from 'vitest';
import { CLUSTER_CAP, featuresOf, forYou, likeInPool, Pool, seenHash, type ForYouRequest, type Seed } from '../server/foryou';
import { IndexStore } from '../server/indexStore';
import type { IndexedImage, WebImage } from '../src/types';

let r = 7;
const rand = () => ((r = (r * 16807) % 2147483647) - 1) / 2147483646;

const SUBJECTS: Record<string, string[]> = {
  brutalism: ['brutalism', 'concrete', 'tower block', 'housing estate'],
  orchids: ['orchid', 'botany', 'petals', 'greenhouse'],
  motorcycles: ['motorcycle', 'cafe racer', 'chrome', 'engine'],
  ceramics: ['ceramics', 'glaze', 'stoneware', 'kiln'],
  astronomy: ['nebula', 'telescope', 'galaxy', 'star cluster'],
  woodcuts: ['woodcut', 'ukiyo-e', 'block print', 'edo'],
  sneakers: ['sneakers', 'air max', 'outsole', 'lacing'],
  fungi: ['mushroom', 'mycelium', 'spores', 'forest floor'],
};
const SOURCES = ['flickr', 'met', 'arena', 'wikimedia', 'bluesky', 'artstation', 'openverse', 'vam'];
let seq = 0;
function pic(subject: string, over: Partial<IndexedImage> = {}): WebImage {
  const n = seq++;
  const tags = SUBJECTS[subject];
  return {
    id: `x:${n}`, source: SOURCES[n % SOURCES.length], sourceName: 'X', nativeId: String(n), title: `${tags[n % 4]} ${n}`, creator: `maker ${n % 97}`,
    license: '', pageUrl: `https://e.org/${n}`, thumbUrl: `https://e.org/${n}.jpg`, fullUrl: `https://e.org/${n}.jpg`, width: 2000, height: 1500,
    tags: [tags[n % 4], tags[(n + 1) % 4], tags[(n + 2) % 4]], ...over,
  } as WebImage;
}
const names = Object.keys(SUBJECTS);
function filled(each = 120) {
  const p = new Pool(5000);
  for (let i = 0; i < each; i++) for (const s of names) p.add(pic(s));
  return p;
}
const seed = (subject: string, w = 4): Seed => ({ ...pic(subject), w });
const ask = (o: Partial<ForYouRequest>): ForYouRequest => ({ seeds: [], avoid: [], mute: [], seen: new Set(), mix: 1, n: 60, ok: () => true, hideAi: false, rand, ...o });
const about = (it: WebImage) => names.find((s) => (it.tags ?? []).some((t) => SUBJECTS[s].includes(t)))!;
const tally = (items: { it: WebImage }[]) => items.reduce<Record<string, number>>((a, x) => ((a[about(x.it)] = (a[about(x.it)] ?? 0) + 1), a), {});

describe('for you', () => {
  it('a newcomer gets a bit of everything', () => {
    const page = forYou(filled(), ask({}));
    expect(page.items).toHaveLength(60);
    expect(page.items.every((x) => x.why.k === 'new')).toBe(true);
    expect(Object.keys(tally(page.items)).length).toBe(names.length);
  });

  it('shows what someone likes, clearly more than chance', () => {
    const page = forYou(filled(), ask({ seeds: [seed('brutalism'), seed('brutalism'), seed('orchids'), seed('orchids'), seed('fungi')] }));
    const t = tally(page.items);
    expect(page.interests).toHaveLength(3);
    expect(t.brutalism).toBeGreaterThan(8);
    expect(t.orchids).toBeGreaterThan(8);
  });

  it('never lets one interest take over, however strong, on any setting', () => {
    for (const mix of [0, 1, 2] as const) {
      const page = forYou(filled(), ask({ mix, seeds: Array.from({ length: 40 }, () => seed('brutalism', 10)) }));
      expect(tally(page.items).brutalism).toBeLessThanOrEqual(60 * CLUSTER_CAP);
      expect(Object.keys(tally(page.items)).length).toBeGreaterThan(5);
    }
  });

  it('the dial moves the share of the unfamiliar', () => {
    const seeds = ['brutalism', 'orchids', 'fungi', 'ceramics'].flatMap((s) => [seed(s), seed(s)]);
    const fresh = ([0, 1, 2] as const).map((mix) => forYou(filled(), ask({ mix, seeds })).items.filter((x) => x.why.k === 'new').length);
    expect(fresh[0]).toBeLessThan(fresh[1]);
    expect(fresh[1]).toBeLessThan(fresh[2]);
    expect(fresh[0]).toBeGreaterThanOrEqual(60 * 0.15);
  });

  it('nothing already seen, saved or hidden comes back', () => {
    const pool = filled(40);
    const seen = new Set([...pool.entries.keys()].slice(0, 200).map(seenHash));
    const seeds = [...pool.entries.values()].slice(200, 206).map((e) => ({ ...e.it, w: 4 }));
    const page = forYou(pool, ask({ seen, seeds }));
    expect(page.items.some((x) => seen.has(seenHash(x.it.id)) || seeds.some((s) => s.id === x.it.id))).toBe(false);
  });

  it('"less like this" pushes a subject down, removing an interest drops it', () => {
    const pool = filled();
    const seeds = [seed('orchids'), seed('orchids'), seed('fungi'), seed('fungi')];
    const before = tally(forYou(pool, ask({ seeds })).items).orchids;
    const less = tally(forYou(pool, ask({ seeds, avoid: Array.from({ length: 6 }, () => seed('orchids', 4)) })).items).orchids ?? 0;
    expect(less).toBeLessThanOrEqual(before);
    const muted = forYou(pool, ask({ seeds, mute: SUBJECTS.orchids.concat('orchid') }));
    expect(muted.interests.map((i) => i.label)).not.toContain('orchid');
  });

  it('spreads authors and sources', () => {
    const pool = new Pool(3000);
    for (let i = 0; i < 300; i++) pool.add(pic(names[i % 8], { creator: 'same person', source: 'flickr' }));
    for (let i = 0; i < 700; i++) pool.add(pic(names[i % 8]));
    const by: Record<string, number> = {};
    for (const x of forYou(pool, ask({ seeds: [seed('fungi')] })).items) by[`${x.it.source}|${x.it.creator}`] = (by[`${x.it.source}|${x.it.creator}`] ?? 0) + 1;
    expect(Math.max(...Object.values(by))).toBeLessThanOrEqual(2);
  });

  it('finds pictures like one from memory', () => {
    const pool = filled(40);
    const got = likeInPool([pool], [seed('ceramics')], () => true, 20);
    expect(got).toHaveLength(20);
    expect(got.every((x) => about(x) === 'ceramics')).toBe(true);
  });

  it('the pool stays within its size and no source crowds it out', () => {
    const pool = new Pool(400);
    for (let i = 0; i < 2000; i++) pool.add(pic(names[i % 8], i % 10 ? { source: 'flickr' } : {}));
    expect(pool.size).toBeLessThanOrEqual(400);
    expect(pool.countOf('flickr')).toBeLessThanOrEqual(36);
  });

  it('leaves licence marks and measured labels out of what a picture is about', () => {
    const f = featuresOf({ title: 'Untitled photo 2019', tags: ['cc-by', '4k', 'portrait', 'black', 'orchid'] });
    expect([...f.keys()]).toEqual(['orchid']);
  });
});

describe('index helpers', () => {
  const store = new IndexStore(':memory:');
  const q = (dhash: string, score = 80) => ({ width: 2000, height: 1500, bytes: 1, format: 'jpeg', bpp: 1, sharpness: 200, colorfulness: 30, brightness: 0.5, graphic: false, hasAlpha: false, dhash, dominant: '#888888', score, tier: 'good', tags: ['photo'], ai: { verdict: 'unknown', signals: [] }, at: 1 }) as never;
  const a = pic('fungi');
  const b = pic('orchids');
  for (const [it, h] of [[a, 'f0f0a5a53c3c9696'], [b, '0123456789abcdef']] as const) {
    store.add(it, 'x');
    store.applyQuality(it.id, q(h));
  }
  it('finds a picture by its hash, a few bits off included', () => {
    expect(store.byHash('f0f0a5a53c3c9697').map((x) => [x.item.id, x.d])).toEqual([[a.id, 1]]);
    expect(store.byHash('ffffffff00000000')).toEqual([]);
  });
  it('samples good pictures', () => {
    expect(store.sample({ n: 10, at: 0 }).length).toBeGreaterThan(0);
    expect(store.sample({ n: 10, at: 0, minQuality: 95 })).toEqual([]);
  });
  it('sorts a text search by when pictures were added', () => {
    const later = pic('fungi');
    store.add(later, 'x');
    expect(store.search({ q: 'mushroom mycelium spores', any: true, sort: 'newest' }).items[0].id).toBe(later.id);
  });
});

describe('for you: how pictures look', () => {
  const flat = (i: number) => {
    // unit vectors × 254 that have nothing in common
    const v = new Int8Array(512);
    v[i % 512] = 127;
    v[(i + 1) % 512] = 127;
    v[(i + 2) % 512] = 127;
    v[(i + 3) % 512] = 127;
    return v;
  };
  const look = (a: number, i: number, over = {}) => ({ a, j: 0.05, n: 0, v: flat(i * 5), ...over });

  it('better-looking pictures lead, from every source alike', () => {
    const p = new Pool(5000);
    let n = 0;
    // one source's pictures all score lower than another's: its best still show
    for (const s of names) for (let i = 0; i < 150; i++, n++) p.add(pic(s), true, look((n % 8 === 3 ? 3 : 5) + (i % 10) / 5, n));
    const page = forYou(p, ask({}));
    const good = page.items.filter((x) => (p.entries.get(x.it.id)!.rank ?? 0) > 0.5).length;
    expect(good).toBeGreaterThan(42);
    expect(new Set(page.items.map((x) => x.it.source)).size).toBe(SOURCES.length);
  });

  it('pages of text and unmarked explicit pictures stay off it, paintings of nudes do not', () => {
    const p = new Pool(5000);
    const text = pic('fungi');
    const bare = pic('fungi', { source: 'flickr' });
    const nude = pic('fungi', { source: 'met' });
    p.add(text, true, look(7, 1, { j: 0.97 }));
    p.add(bare, true, look(7, 2, { n: 0.97 }));
    p.add(nude, true, look(7, 3, { n: 0.97 }));
    const ids = forYou(p, ask({ n: 12 })).items.map((x) => x.it.id);
    expect(ids).toEqual([nude.id]);
  });

  it('two pictures of the same thing are not shown together', () => {
    const p = new Pool(5000);
    for (let i = 0; i < 6; i++) p.add(pic('ceramics', { creator: `c${i}`, source: SOURCES[i] as never }), true, look(6, 1));
    expect(forYou(p, ask({ n: 12 })).items).toHaveLength(1);
  });

  it('a full source gives up its weakest, and looks survive a restart', async () => {
    const p = new Pool(200);
    const poor = pic('fungi', { source: 'met' });
    const first = pic('fungi', { source: 'met' });
    p.add(first, true, look(7, 1));
    p.add(poor, true, look(2.5, 2));
    for (let i = 0; i < 19; i++) p.add(pic('fungi', { source: 'met' }), true, look(6, i + 3));
    expect(p.entries.has(poor.id)).toBe(false);
    expect(p.entries.has(first.id)).toBe(true);
    const file = `${(await import('node:os')).tmpdir()}/oc-pool-${process.pid}.gz`;
    await p.save(file);
    const q = new Pool(200);
    await q.load(file);
    expect(q.entries.get(first.id)!.look).toMatchObject({ a: 7, j: 0.05 });
    expect([...q.entries.get(first.id)!.look!.v]).toEqual([...flat(5)]);
  });
});
