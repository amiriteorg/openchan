import { it, expect } from 'vitest';
import { gate } from '../server/relevance';
import { topicFor } from '../src/lib/categories';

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

