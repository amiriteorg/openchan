import { describe, expect, it } from 'vitest';
import { LIKE_PAGE, LikeSession, likeness, pairsOf, subjectOf, wordsToWeigh, type LikeIndex } from '../server/similar';
import type { WebImage } from '../src/types';

const pic = (id: string, title: string, tags: string[] = [], source = 'flickr'): WebImage =>
  ({ id, title, tags, source, sourceName: source, pageUrl: `https://x.test/${id}`, thumbUrl: `https://x.test/${id}.jpg`, fullUrl: `https://x.test/${id}.jpg` }) as unknown as WebImage;

const DF: Record<string, number> = { brutalist: 4000, building: 300_000, section: 60_000, sfu: 40, jazz: 20_000, poster: 150_000, vienne: 900, sign: 50_000, france: 120_000, festival: 40_000, concrete: 30_000, tower: 80_000 };
const freq = (ws: string[]) => new Map(ws.map((w) => [w, DF[w] ?? 5000]));
const about = (it: WebImage) => subjectOf(it, freq(wordsToWeigh(it)), 7_000_000);

describe('what a picture is about', () => {
  it('the title leads, not where it was taken or a word hardly anyone uses', () => {
    const jazz = pairsOf(about(pic('1', 'Jazz Poster', ['vienne', 'jazz', 'sign', 'france'])));
    expect(jazz[0]).toBe('jazz poster');
    const words = [...about(pic('2', 'Brutalist Building Section at SFU', ['brutalist'])).values()].map((w) => w.raw);
    expect(words[0]).toBe('brutalist');
    expect(words.indexOf('sfu')).toBeGreaterThan(words.indexOf('building'));
  });
  it('sharing the subject beats sharing a stray word', () => {
    const seed = pic('s', 'Brutalist Building Section at SFU', ['brutalist']);
    const s = about(seed);
    expect(likeness(s, seed, pic('a', 'Brutalist buildings in Boston'))).toBeGreaterThan(2 * likeness(s, seed, pic('b', 'Balcony railing section')));
    expect(likeness(s, seed, pic('c', 'A red fox'))).toBe(0);
  });
});

/** an index of `n` pictures on each of a few subjects, linked by shared words */
function world(n: number) {
  const all: WebImage[] = [];
  const kinds = [['brutalist', 'building'], ['building', 'concrete'], ['concrete', 'tower'], ['jazz', 'poster']];
  for (const [k, [a, b]] of kinds.entries()) for (let i = 0; i < n; i++) all.push(pic(`${k}-${i}`, `${a} ${b} number${'abcdefghij'[i % 10]}${'klmnopqrst'[Math.floor(i / 10) % 10]}`, [], ['flickr', 'lemmy', 'met'][i % 3]));
  const match = (ws: string[], any: boolean) => all.filter((it) => ws[any ? 'some' : 'every']((w) => (it.title ?? '').includes(w)));
  const index: LikeIndex = {
    total: () => 7_000_000,
    freq: async (w) => freq(w),
    search: async (p) => ({ items: match((p.q ?? '').split(' '), false).slice(p.offset ?? 0, (p.offset ?? 0) + (p.limit ?? 48)) }),
    loose: async (id, offset) => {
      const it = all.find((x) => x.id === id)!;
      return { items: match(wordsToWeigh(it).slice(0, 2), true).slice(offset, offset + 110) };
    },
    keys: (it) => [it.fullUrl],
  };
  return { all, index };
}

describe('a page that goes on', () => {
  it('never repeats, never shows the picture itself, and starts with its own kind', async () => {
    const { all, index } = world(100);
    const s = new LikeSession(all[0], index, () => true);
    const seen = new Set<string>();
    for (let p = 1; p <= 4; p++) {
      const r = await s.page(p, 1000);
      if (p === 1) {
        expect(r.items.length).toBe(LIKE_PAGE);
        expect(r.items.every((x) => x.id.startsWith('0-'))).toBe(true);
      }
      for (const x of r.items) {
        expect(seen.has(x.id)).toBe(false);
        seen.add(x.id);
      }
    }
    expect(seen.has(all[0].id)).toBe(false);
    // past its own hundred, it went on to related ones, and never to something else entirely
    expect([...seen].some((x) => x.startsWith('1-'))).toBe(true);
    expect([...seen].some((x) => x.startsWith('3-'))).toBe(false);
  });
  it('ends when there is nothing left, and says so', async () => {
    const { all, index } = world(12);
    const s = new LikeSession(all[36], index, () => true);
    const r = await s.page(1, 1000);
    expect(r.items.length).toBeLessThanOrEqual(11);
    expect((await s.page(2, 1000)).items).toEqual([]);
    expect((await s.page(3, 1000)).done).toBe(true);
  });
  it('a slow index: answers in time, and has the rest when asked again', async () => {
    const { all, index } = world(80);
    const slow = { ...index, loose: (id: string, o: number) => new Promise<{ items: WebImage[] }>((r) => setTimeout(() => void index.loose(id, o).then(r), 500)), search: (p: Parameters<LikeIndex['search']>[0]) => new Promise<{ items: WebImage[] }>((r) => setTimeout(() => void index.search(p).then(r), 500)) };
    const s = new LikeSession(all[0], slow, () => true);
    const t = Date.now();
    const first = await s.page(1, 40);
    expect(Date.now() - t).toBeLessThan(400);
    expect(first.partial).toBe(true);
    const again = await s.page(1, 2000);
    expect(again.items.length).toBe(LIKE_PAGE);
    // what was shown stays where it was
    expect(again.items.slice(0, first.items.length).map((x) => x.id)).toEqual(first.items.map((x) => x.id));
  });
  it('one stuck search does not stop the page', async () => {
    const { all, index } = world(80);
    const stuck = { ...index, loose: () => new Promise<{ items: WebImage[] }>(() => {}) };
    const s = new LikeSession(all[0], stuck, () => true);
    s.patience = 20;
    expect((await s.page(1, 1000)).items.length).toBe(LIKE_PAGE);
    expect((await s.page(2, 1000)).items.length).toBeGreaterThan(0);
  });
  it('a slow round is not an empty one: it carries on once the index answers', async () => {
    const { all, index } = world(80);
    let ms = 60;
    const slow = <T>(work: () => Promise<T>) => new Promise<T>((r) => setTimeout(() => void work().then(r), ms));
    const s = new LikeSession(all[0], { ...index, search: (p) => slow(() => index.search(p)), loose: (id, o) => slow(() => index.loose(id, o)) }, () => true);
    s.patience = 5;
    for (let i = 0; i < 4; i++) expect((await s.page(1, 15)).done).toBe(false);
    ms = 1;
    await new Promise((r) => setTimeout(r, 80));
    expect((await s.page(1, 1000)).items.length).toBe(LIKE_PAGE);
    // the rest of its kind (there are eighty)
    expect((await s.page(2, 1000)).items.length).toBeGreaterThanOrEqual(80 - 1 - LIKE_PAGE);
  });
});
