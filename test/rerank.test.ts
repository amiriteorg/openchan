import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { IndexStore, ftsTerm } from '../server/indexStore';
import { queryTerms, rerank, scoreResult, termIn } from '../server/rerank';
import { readableTag, relatedTerms, refine } from '../server/suggest';
import { gate } from '../server/relevance';
import { topicById } from '../src/lib/categories';
import type { ImageQuality, IndexedImage, WebImage } from '../src/types';

let n = 0;
function img(over: Partial<WebImage> = {}): WebImage {
  n++;
  return {
    id: `r:${n}`,
    source: 'wikimedia',
    sourceName: 'Wikimedia Commons',
    title: `Picture ${n}`,
    thumbUrl: `https://img.example/${n}/thumb.jpg`,
    fullUrl: `https://img.example/${n}/full.jpg`,
    pageUrl: `https://example.org/p/${n}`,
    width: 1600,
    height: 1000,
    tags: [],
    ...over,
  } as WebImage;
}

function q(over: Partial<ImageQuality> = {}): ImageQuality {
  return {
    width: 2000, height: 1400, bytes: 400_000, format: 'jpeg', bpp: 1.2, sharpness: 300, colorfulness: 40,
    brightness: 0.5, graphic: false, hasAlpha: false, dhash: '0123456789abcdef', dominant: 'blue',
    score: 70, tier: 'good', tags: ['hd', 'photo'], ai: { verdict: 'unknown', signals: [] }, at: Date.now(),
    ...over,
  };
}

describe('query words', () => {
  it('drops the little words, keeps decades', () => {
    expect(queryTerms('The art of the 1960s poster')).toEqual(['art', '1960s', 'poster']);
  });

  it('matches whole words and their plurals, not prefixes of short words', () => {
    expect(termIn('red', ['redlands', 'dog'])).toBe(false);
    expect(termIn('red', ['a', 'red', 'door'])).toBe(true);
    expect(termIn('chair', ['side', 'chairs'])).toBe(true);
    expect(termIn('chairs', ['one', 'chair'])).toBe(true);
    expect(termIn('poppies', ['poppy'])).toBe(true);
  });

  it('lets long words reach their family: brutalist ~ brutalism, typography ~ typographic', () => {
    expect(termIn('brutalist', ['brutalism'])).toBe(true);
    expect(termIn('typography', ['typographic'])).toBe(true);
    expect(termIn('architecture', ['architectural'])).toBe(true);
  });

  it('writes the same rules as an FTS5 expression', () => {
    expect(ftsTerm('red')).toBe('("red" OR "reds" OR "redes")');
    expect(ftsTerm('brutalist')).toContain('"brutali"*');
    expect(ftsTerm('1960s')).toBe('"1960s"');
  });
});

describe('scoring', () => {
  it('ranks the phrase in a title above the same words scattered', () => {
    const ctx = { query: 'mid century chair' };
    const exact = img({ title: 'Mid century chair in teak' });
    const scattered = img({ title: 'Ribband back chairs', tags: ['mid-18th century', 'europe'] });
    expect(scoreResult(exact, ctx)).toBeGreaterThan(scoreResult(scattered, ctx) + 2);
  });

  it('pushes forum questions below pictures', () => {
    const ctx = { query: 'brutalist architecture' };
    const talk = img({ source: 'lemmy', title: 'Thoughts on brutalist architecture?', width: 0, height: 0 });
    const pic = img({ source: 'openverse', title: 'Brutalist library, concrete stairs', tags: ['architecture'] });
    expect(scoreResult(pic, ctx)).toBeGreaterThan(scoreResult(talk, ctx));
  });

  it('reads a colour query as the picture’s colour', () => {
    const ctx = { query: 'red' };
    const word = img({ title: 'A red letter day', tags: [] }) as IndexedImage;
    word.quality = q({ tags: ['photo', 'blue'] });
    const colour = img({ title: 'Door, Lisbon', tags: ['red'] }) as IndexedImage;
    colour.quality = q({ tags: ['photo', 'red'] });
    expect(scoreResult(colour, ctx)).toBeGreaterThan(scoreResult(word, ctx));
  });

  it('prefers large, measured, good pictures when the text ties', () => {
    const ctx = { query: 'lighthouse' };
    const small = img({ title: 'Lighthouse', width: 640, height: 480 });
    const big = img({ title: 'Lighthouse', width: 4000, height: 3000 }) as IndexedImage;
    big.quality = q({ score: 85, tier: 'excellent' });
    expect(scoreResult(big, ctx)).toBeGreaterThan(scoreResult(small, ctx));
  });
});

describe('rerank spreads the page out', () => {
  it('keeps one numbered series from filling the top', () => {
    const series = ['Sienna', 'Teal', 'Tan', 'Coffee', 'Wine', 'Silver'].map((c) =>
      img({ source: 'openverse', creator: 'webtreats', title: `Webtreats Coming Soon Landing Page in ${c}`, tags: ['landing page'] }),
    );
    const others = Array.from({ length: 6 }, (_, i) => img({ source: i % 2 ? 'arena' : 'bluesky', title: `Landing page design study ${i}`, tags: [] }));
    const out = rerank([...series, ...others], { query: 'landing page' });
    const top6 = out.slice(0, 6).filter((it) => it.title.startsWith('Webtreats')).length;
    expect(top6).toBeLessThanOrEqual(2);
    expect(out).toHaveLength(12);
  });

  it('mixes sources when scores are close', () => {
    const many = Array.from({ length: 10 }, (_, i) => img({ source: 'openverse', creator: `a${i}`, title: `Japanese garden ${i}` }));
    const few = Array.from({ length: 3 }, (_, i) => img({ source: 'wikimedia', creator: `b${i}`, title: `Japanese garden pond ${i}` }));
    const out = rerank([...many, ...few], { query: 'japanese garden' });
    expect(out.slice(0, 6).some((it) => it.source === 'wikimedia')).toBe(true);
    const run = out.slice(0, 8).map((it) => it.source).join(',');
    expect(run).not.toContain('openverse,openverse,openverse,openverse');
  });
});

describe('gate', () => {
  it('drops a free-text result that only contains the word inside another', () => {
    const { kept } = gate([img({ title: 'Dog on roof in Redlands, California' }), img({ title: 'Red door' })], { query: 'red' });
    expect(kept.map((k) => k.title)).toEqual(['Red door']);
  });

  it('keeps a hashtag that glues the query words together', () => {
    const { kept } = gate([img({ title: 'Stone lantern', tags: ['japanesegarden'] })], { query: 'japanese garden' });
    expect(kept).toHaveLength(1);
  });
});

describe('suggestions and related searches', () => {
  it('only offers readable tags', () => {
    expect(readableTag('Danish Modern')).toBe('danish modern');
    expect(readableTag('pd-old-70-expired')).toBeNull();
    expect(readableTag('cc-pd-mark')).toBeNull();
    expect(readableTag('architecturephotography')).toBeNull();
    expect(readableTag('1960s')).toBe('1960s');
    expect(readableTag('october 2018 in osaka prefecture')).toBeNull();
    expect(readableTag('design reference')).toBeNull();
    expect(readableTag('low-res')).toBeNull();
    expect(readableTag('brukenthal national museum')).toBeNull();
    expect(readableTag("japanese 'bubble era' design")).toBeNull();
  });

  it('finds the tags a page of results shares, minus the query', () => {
    const items = [
      ...Array.from({ length: 4 }, () => img({ tags: ['chair', 'teak', 'danish modern'] })),
      ...Array.from({ length: 3 }, () => img({ tags: ['chairs', 'eames', 'Danish Modern'] })),
      img({ tags: ['one-off'] }),
    ];
    const rel = relatedTerms(items, 'mid century chair');
    const labels = rel.map((r) => r.label);
    expect(labels[0]).toBe('danish modern');
    expect(labels).toContain('teak');
    expect(labels).toContain('eames');
    expect(labels).not.toContain('chair');
    expect(labels).not.toContain('chairs');
    expect(labels).not.toContain('one-off');
    expect(rel.find((r) => r.label === 'teak')?.q).toBe('mid century chair teak');
  });

  it('ignores caption words, colours, institutions, broad words and one loud account', () => {
    const items = [
      // Bluesky-style "tags" that are just the caption's words
      ...Array.from({ length: 5 }, (_, i) => img({ source: 'bluesky', title: `the red chair number ${i}`, tags: ['the', 'red', 'chair', 'number'] })),
      ...Array.from({ length: 5 }, () => img({ tags: ['white', 'design', 'national museum of finland', 'bentwood'] })),
      ...Array.from({ length: 6 }, () => img({ source: 'openverse', creator: 'one shop', tags: ['for sale'] })),
    ];
    const labels = relatedTerms(items, 'chair').map((r) => r.label);
    expect(labels).toEqual(['bentwood']);
  });

  it('no tag says a word twice', () => {
    expect(readableTag('oil paint paint')).toBeNull();
    expect(readableTag('oil paint')).toBe('oil paint');
  });

  it('leaves out what only says where a picture is from', () => {
    const items = [
      ...Array.from({ length: 4 }, (_, i) => img({ source: 'sketchfab', creator: `s${i}`, tags: ['sports-fitness', '3d model', 'wheel'] })),
      ...Array.from({ length: 4 }, (_, i) => img({ source: 'artstation', creator: `a${i}`, tags: ['digital art'] })),
      ...Array.from({ length: 4 }, (_, i) => img({ source: 'desuarchive', creator: `d${i}`, tags: ['imageboard'] })),
      // the query as a hashtag narrows nothing
      ...Array.from({ length: 4 }, (_, i) => img({ source: 'pixelfed', creator: `p${i}`, tags: ['redbicycle'] })),
    ];
    expect(relatedTerms(items, 'red bicycle').map((r) => r.label)).toEqual(['wheel']);
    // said by the people posting, the same words count
    const said = Array.from({ length: 4 }, (_, i) => img({ source: 'flickr', creator: `f${i}`, tags: ['digital art'] }));
    expect(relatedTerms(said, 'red bicycle').map((r) => r.label)).toEqual(['digital art']);
  });

  it('refines by narrowing, or switches when the tag already says the query', () => {
    expect(refine('chair', 'eames')).toBe('chair eames');
    expect(refine('chair', 'eames chair')).toBe('eames chair');
  });
});

describe('index search with precise words', () => {
  let store: IndexStore;
  beforeEach(() => {
    store = new IndexStore(':memory:');
  });
  afterEach(() => store.close());

  it('"red" no longer finds Redlands; "chair" finds chairs; "brutalist" finds brutalism', () => {
    store.add(img({ id: 'a', title: 'Dog on roof in Redlands' }), 'seed', 1);
    store.add(img({ id: 'b', title: 'The red door' }), 'seed', 1);
    store.add(img({ id: 'c', title: 'Three side chairs' }), 'seed', 1);
    store.add(img({ id: 'd', title: 'Brutalism in Belgrade' }), 'seed', 1);
    expect(store.search({ q: 'red' }).items.map((i) => i.id)).toEqual(['b']);
    expect(store.search({ q: 'chair' }).items.map((i) => i.id)).toEqual(['c']);
    expect(store.search({ q: 'brutalist' }).items.map((i) => i.id)).toEqual(['d']);
  });

  it('ignores the little words of a query', () => {
    store.add(img({ id: 'p', title: 'Poster art, Vienna' }), 'seed', 1);
    expect(store.search({ q: 'the art of the poster' }).items.map((i) => i.id)).toEqual(['p']);
  });

  it('suggests tags and past searches by prefix, most pictures first', () => {
    for (let i = 0; i < 5; i++) store.add(img({ tags: ['danish modern'] }), 'danish modern furniture', 1);
    for (let i = 0; i < 3; i++) store.add(img({ tags: ['danish design'] }), 'seed', 1);
    store.add(img({ tags: ['danish pastry'] }), 'seed', 1);
    const s = store.suggest('dan', readableTag).map((x) => x.q);
    expect(s[0]).toBe('danish modern');
    expect(s).toContain('danish design');
    expect(s).not.toContain('danish pastry');
    expect(store.suggest('d', readableTag)).toEqual([]);
    for (let i = 0; i < 4; i++) store.add(img({ tags: ['japanesegarden', 'japanese garden'] }), 'seed', 1);
    const j = store.suggest('japanese', readableTag).map((x) => x.q);
    expect(j).toContain('japanese garden');
    expect(j).not.toContain('japanesegarden');
  });
});

describe('design categories put the topic first', () => {
  const t = (id: string) => topicById(id)!;
  it('a real packaging design outranks a huge, sharp museum bottle', () => {
    const bottle = { ...img({ source: 'archive', title: 'Glass perfume bottle', width: 6000, height: 4000 }), quality: q({ score: 100, tier: 'excellent' }) } as IndexedImage;
    const pack = img({ source: 'bluesky', title: 'Packaging design for a small coffee roaster, box and labels', width: 1200, height: 1200 });
    const out = rerank([bottle, pack], { query: '', topic: t('packaging') });
    expect(out[0].id).toBe(pack.id);
  });
  it('but the bottle is still there, lower down (sources aren\'t thrown out)', () => {
    const bottle = img({ source: 'met', title: 'Bottle' });
    expect(gate([bottle], { topic: t('packaging'), query: 'Packaging' }).kept).toHaveLength(1);
  });
  it('false friends stay out', () => {
    expect(gate([img({ title: 'Branding cattle at the ranch' })], { topic: t('branding'), query: 'Branding' }).kept).toHaveLength(0);
    expect(gate([img({ title: 'Ice skates, 1890' })], { topic: t('streetwear'), query: 'Streetwear' }).kept).toHaveLength(0);
  });
  it('outside design categories, picture quality keeps its usual weight', () => {
    const sharp = { ...img({ title: 'Forest in fog', width: 6000, height: 4000 }), quality: q({ score: 100, tier: 'excellent' }) } as IndexedImage;
    const soft = img({ title: 'Forest, trees, moss, fern, nature walk', width: 900, height: 700 });
    expect(rerank([soft, sharp], { query: '', topic: t('nature') })[0].id).toBe(sharp.id);
  });
});

describe('stored topic labels', () => {
  it('do not lift an index row in its category', () => {
    const t = topicById('typography')!;
    const labelled = { ...img({ title: 'Mission specialists play a board game', tags: ['nasa', 'typography'] }), indexedAt: 1 } as unknown as IndexedImage;
    const real = img({ source: 'mastodon', title: 'Specimen of a new typeface, 830 glyphs', width: 1200, height: 900 });
    expect(rerank([labelled, real], { query: '', topic: t })[0].id).toBe(real.id);
    expect(gate([labelled], { topic: t, query: 'Typography' }).kept).toHaveLength(0);
  });
});
