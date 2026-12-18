import { describe, it, expect } from 'vitest';
import { gate } from '../server/relevance';
import { categorizeItem, topicById, topicFor } from '../src/lib/categories';
import type { IndexedImage } from '../src/types';

// The relevance + quality bar every feed result must clear (server/relevance.ts).
const ok = (cond: boolean, label: string, extra = '') => it(label, () => expect(cond, extra).toBe(true));
let n = 0;
const item = (o: Record<string, unknown>) => ({ id: `t${n++}`, source: 'wikimedia', sourceName: 'Wikimedia', nativeId: 'x', title: '', license: '', pageUrl: '', thumbUrl: `https://x.org/${n}.jpg`, fullUrl: `https://x.org/${n}.jpg`, tags: [], width: 1600, height: 1200, ...o }) as any;
const web = topicFor('Web design')!;

const keep = (it: any, topic: any = web, query = 'Web design') => gate([it], { topic: topic ?? undefined, query }).kept.length === 1;
const why = (it: any, topic: any = web, query = 'Web design') => Object.entries(gate([it], { topic: topic ?? undefined, query }).dropped).find(([, v]) => v)?.[0];

ok(keep(item({ title: 'Landing page for a ceramics studio' })), 'keeps on-topic landing page');
ok(why(item({ title: 'Dish with Design of Maple Leaves and Spider Web', source: 'met' })) === 'off-topic', 'drops spider web (off-topic)');
ok(why(item({ title: 'Web Design - EP', source: 'itunes' })) === 'off-topic', 'drops music EP (off-topic)');
ok(why(item({ title: 'AI Search Optimization by USA Marketing Pros', source: 'flickr' })) === 'spam', 'drops SEO spam');
ok(why(item({ title: 'Screenshot of a tweet about web design', source: 'mastodon' })) === 'text-shot', 'drops tweet screenshot');
ok(why(item({ title: 'Website hero section', width: 320, height: 200 })) === 'small', 'drops small images');
ok(keep(item({ title: 'Website hero section', width: undefined, height: undefined })), 'keeps unknown-size images');
ok(why(item({ title: 'Website hero section', quality: { score: 30, tags: [] } })) === 'low-quality', 'drops probed-poor images');
ok(why(item({ title: 'Website hero section', quality: { score: 80, tags: ['blurry'] } })) === 'low-quality', 'drops blurry images');
ok(keep(item({ title: 'e78be772436411.5be7595f4e098.gif', source: 'arena', via: '#ui-design' })), 'keeps curated Are.na channel item with no caption');
ok(!keep(item({ title: 'random block', source: 'arena', via: '#streetwear' })), 'drops Are.na item from an unrelated channel');
ok(keep(item({ title: 'gallery shot', source: 'web', sourceName: 'minimal.gallery' })), 'keeps crawled web-design gallery image');
ok(keep(item({ title: 'Portrait of a Woman', source: 'met' }), topicFor('Art')!, 'Art'), 'visual topic trusts museum keyword results');
ok(!keep(item({ title: 'Portrait of a Woman', source: 'met' }), web), 'design topic does not');
ok(why(item({ title: 'Responsive Layouts EP', source: 'deezer' }), null, 'responsive layouts') === 'off-topic', 'free text without media intent drops music catalogues');
ok(keep(item({ title: 'Blue Note album cover', source: 'itunes' }), null, 'album cover'), 'media intent keeps music catalogues');
ok(keep(item({ title: 'Red bicycle by a canal', source: 'flickr' }), null, 'red bicycle'), 'free text keeps token match');
ok(!keep(item({ title: 'Blue car', source: 'flickr' }), null, 'red bicycle'), 'free text drops no-token match');
ok(!keep(item({ title: 'Untitled', description: 'painted in the 1970s', source: 'artic' }), null, 'album covers 1970s'), 'a decade alone is not a match');
ok(keep(item({ title: 'Cover Ethiopiques, vol. 5', source: 'wikimedia' }), null, 'album covers 1970s'), 'plural-folded match (covers → cover)');
// a bot posting the same caption with different images (different shapes)
const reps = gate([1, 2, 3, 4].map((k) => item({ title: 'Landing page templates, new drop every week', source: 'misskey', height: 900 + k * 100 })), { topic: web, query: 'Web design' });
ok(reps.kept.length === 1 && reps.dropped.series + reps.dropped.repeat === 3, 'one bot account repeating a caption shows once', JSON.stringify(reps.dropped));


describe('topic labels from real index items', () => {
  const stored = (over: Partial<IndexedImage>) => ({ id: `x:${Math.random()}`, source: 'archive', thumbUrl: 'https://a/b.jpg', width: 2000, height: 1400, indexedAt: 1, queries: [], ...over }) as IndexedImage;
  const fashion = topicById('fashion')!;
  const web = topicById('web design')!;

  it('a car-show photo is not fashion because the caption says "model"', () => {
    const car = stored({ title: '1978 Chrysler Valiant ute rear', tags: ['classic car', 'car show', 'fashion'], description: 'The Valiant was sold as a Chrysler model in Australia, and took a different design.' });
    expect(gate([car], { topic: fashion, query: 'fashion' }).kept).toHaveLength(0);
    expect(categorizeItem({ ...car, tags: ['classic car', 'car show'] })).not.toContain('fashion');
  });

  it('"visit the website" in a museum caption is not web design', () => {
    const painting = stored({ title: 'Woman working on plein air painting by water', tags: ['woman', 'art', 'web design'], description: 'Please visit the California Revealed website to see the most complete version of this object.' });
    expect(gate([painting], { topic: web, query: 'web design' }).kept).toHaveLength(0);
  });

  it('web design price spam is dropped', () => {
    const spam = stored({ source: 'archive', title: 'lotus365-websit_1776410200', description: 'Lotus365-style web design costs ₹10,000–₹5,00,000+, depending on features like UI/UX.' });
    expect(gate([spam], { query: 'web design', topic: web }).dropped.spam).toBe(1);
  });

  it('a real web design shot still passes', () => {
    const shot = stored({ source: 'bluesky', title: 'New landing page for a ceramics studio #webdesign', tags: ['web design'] });
    expect(gate([shot], { topic: web, query: 'web design' }).kept).toHaveLength(1);
  });
});
