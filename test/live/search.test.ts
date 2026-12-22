/**
 * Live search-quality suite. Runs against a real openchan (OPENCHAN_URL,
 * default https://openchan.app): `npm run test:live`.
 *
 * For every topic chip and a few free-text queries it checks what a person
 * would notice: enough results, from several sources, no duplicates, no
 * music/podcast/book catalogues where they don't belong, no spam or text
 * screenshots, nothing known to be tiny, and — for design topics — that
 * the results actually talk about the topic.
 */
import { execFileSync } from 'node:child_process';
import { afterAll, describe, expect, it } from 'vitest';
import { hasMediaIntent, isSpam, isTextScreenshot, MEDIA_SOURCES, topicFor, topicScore } from '../../src/lib/categories';
import { aiFromText } from '../../src/lib/ai';
import { keysOf } from '../../src/lib/dedupe';
import { queryTerms, termIn, wordsOf } from '../../server/rerank';

const BASE = (process.env.OPENCHAN_URL || 'https://openchan.app').replace(/\/+$/, '');
const LABELS = ['Web design', 'UI', 'Typography', 'Posters', 'Branding', 'Packaging', 'Fashion', 'Streetwear', 'Interiors', 'Architecture', 'Illustration', 'Photography', '3D', 'Textures', 'Color', 'Art', 'Film', 'Nature', 'Space', 'Vintage', 'Dark'];
/** titles the feed used to show for "Web design" — must never come back there */
const KNOWN_BAD: Record<string, RegExp[]> = {
  'web design': [/spider/i, /^web design - ep$/i, /podcast/i, /for dummies/i, /marketing pros/i, /^general wallpaper$/i, /^ksc-/i, /token/i],
  ui: [/spider/i, /podcast/i, /for dummies/i, /^general wallpaper$/i],
};

type Item = { ai?: string; id: string; source: string; title?: string; description?: string; tags?: string[]; via?: string; creator?: string; width?: number; height?: number; thumbUrl?: string; fullUrl?: string; originalUrl?: string };
type Res = { results: Item[]; sources: { id: string; count: number; error?: string }[]; topic?: string; filtered?: Record<string, number> };

/** `full=1`: the app's own answer leaves descriptions out, and results are judged by them too. */
async function getJson(ask: string): Promise<{ data: Res; ms: number }> {
  const path = `${ask}&full=1`;
  const t0 = Date.now();
  try {
    const r = await fetch(BASE + path, { headers: { Accept: 'application/json' } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return { data: (await r.json()) as Res, ms: Date.now() - t0 };
  } catch (e) {
    // some dev machines have stale DNS for the domain: fall back to DNS-over-HTTPS via curl
    const out = execFileSync('curl', ['-s', '--max-time', '40', '--doh-url', 'https://1.1.1.1/dns-query', BASE + path], { maxBuffer: 64 << 20 });
    return { data: JSON.parse(out.toString()) as Res, ms: Date.now() - t0 };
  }
}

const text = (it: Item) => [it.title, it.description, (it.tags ?? []).join(' '), it.via, it.creator].filter(Boolean).join(' ');
const report: string[] = [];
afterAll(() => {
  console.log(`\nsearch quality @ ${BASE}\n${'query'.padEnd(14)} ${'n'.padStart(4)} ${'srcs'.padStart(4)} ${'on-topic'.padStart(8)} ${'ms'.padStart(6)}  dropped by gate`);
  for (const line of report) console.log(line);
});

describe.each(LABELS)('topic: %s', (label) => {
  const topic = topicFor(label)!;
  let res: Res;
  let ms = 0;

  it('routes to the topic and answers in time', async () => {
    // as the app asks by default: AI-generated images hidden
    ({ data: res, ms } = await getJson(`/api/search?q=${encodeURIComponent(label)}&ai=hide`));
    expect(res.topic).toBe(topic.id);
    expect(ms).toBeLessThan(12_000);
  });

  it('has enough results from several sources', () => {
    expect(res.results.length).toBeGreaterThanOrEqual(24);
    expect(new Set(res.results.map((r) => r.source)).size).toBeGreaterThanOrEqual(3);
  });

  it('never shows the same picture twice', () => {
    const seen = new Set<string>();
    const dups = res.results.filter((r) => {
      const ks = [r.id, ...keysOf(r)];
      const hit = ks.some((k) => seen.has(k));
      ks.forEach((k) => seen.add(k));
      return hit;
    });
    expect(dups.map((d) => d.title)).toEqual([]);
  });

  it('shows each social post once, not once per image', () => {
    const social = res.results.filter((r: any) => ['mastodon', 'pixelfed', 'bluesky', 'misskey', 'lemmy'].includes(r.source) && r.pageUrl);
    const urls = social.map((r: any) => r.pageUrl);
    expect(urls.length - new Set(urls).size).toBe(0);
  });

  it('keeps music, podcast and book catalogues out unless the topic wants them', () => {
    const media = res.results.filter((r) => MEDIA_SOURCES.has(r.source) && !topic.sources.includes(r.source));
    expect(media.map((m) => `${m.source}: ${m.title}`)).toEqual([]);
  });

  it('has no spam, text screenshots or known-bad results', () => {
    const bad = res.results.filter((r) => isSpam(text(r)) || isTextScreenshot(text(r)) || (KNOWN_BAD[topic.id] ?? []).some((re) => re.test(r.title ?? '')));
    expect(bad.map((b) => `${b.source}: ${b.title}`)).toEqual([]);
  });

  it('hides AI-generated images (app default)', () => {
    const ai = res.results.filter((r) => r.ai === 'ai' || aiFromText(text(r), r.tags).length);
    expect(ai.map((a) => `${a.source}: ${a.title}`)).toEqual([]);
  });

  it('has nothing known to be small', () => {
    const small = res.results.filter((r) => r.source !== 'openchan' && Math.max(r.width ?? 0, r.height ?? 0) > 0 && Math.max(r.width ?? 0, r.height ?? 0) < 600);
    expect(small.map((s) => `${s.source}: ${s.title} (${s.width}×${s.height})`)).toEqual([]);
  });

  it(topic.visual ? 'is on topic (visual topic: trusts curated sources)' : 'is on topic by its own words (≥ 90%)', () => {
    const on = res.results.filter(
      (r) =>
        topicScore(topic, text(r), r.source === 'web' ? (r as unknown as { sourceName?: string }).sourceName : undefined) >= 1 ||
        (r.source === 'arena' && topic.arena?.some((ch) => r.via === `#${ch}`)) ||
        r.source === 'polyhaven' ||
        (topic.visual && !['mastodon', 'pixelfed', 'bluesky', 'misskey', 'lemmy', 'arena', 'web'].includes(r.source)),
    );
    const rate = on.length / Math.max(1, res.results.length);
    report.push(
      `${label.padEnd(14)} ${String(res.results.length).padStart(4)} ${String(new Set(res.results.map((r) => r.source)).size).padStart(4)} ${`${Math.round(rate * 100)}%`.padStart(8)} ${String(ms).padStart(6)}  ${Object.entries(res.filtered ?? {}).filter(([, v]) => v).map(([k, v]) => `${k} ${v}`).join(', ')}`,
    );
    const offenders = res.results.filter((r) => !on.includes(r)).slice(0, 8).map((r) => `${r.source}: ${r.title}`);
    expect(rate, `off-topic examples:\n${offenders.join('\n')}`).toBeGreaterThanOrEqual(0.9);
  });
});

describe.each([
  ['brutalist concrete', false],
  ['red bicycle', false],
  ['album covers 1970s', true],
  ['botanical illustration', false],
] as const)('free text: %s', (q, media) => {
  let res: Res;
  it('answers', async () => {
    ({ data: res } = await getJson(`/api/search?q=${encodeURIComponent(q)}`));
    expect(res.results.length).toBeGreaterThan(0);
  });
  it(media ? 'may use music catalogues (media intent)' : 'keeps music, podcast and book catalogues out', () => {
    expect(hasMediaIntent(q)).toBe(media);
    if (!media) expect(res.results.filter((r) => MEDIA_SOURCES.has(r.source)).map((r) => r.title)).toEqual([]);
  });
  it('every result mentions at least one query word', () => {
    // the search's own idea of a word: "brutalist" is said by "brutalism" too
    const words = queryTerms(q).filter((w) => !/^\d+s?$/.test(w));
    const miss = res.results.filter((r) => {
      const said = new Set(wordsOf(text(r)));
      const colours = (r as { quality?: { tags?: string[] } }).quality?.tags ?? [];
      return !words.some((w) => termIn(w, said) || colours.includes(w) || text(r).toLowerCase().includes(words.join('')));
    });
    expect(miss.slice(0, 5).map((m) => `${m.source}: ${m.title}`)).toEqual([]);
  });
});

describe('AI filter', () => {
  it('shows AI images marked when asked, hides them by default', async () => {
    const shown = (await getJson('/api/search?q=midjourney%20art')).data.results;
    const hidden = (await getJson('/api/search?q=midjourney%20art&ai=hide')).data.results;
    const flagged = shown.filter((r) => r.ai === 'ai');
    expect(flagged.length).toBeGreaterThan(0);
    expect(hidden.filter((r) => r.ai === 'ai' || aiFromText(text(r), r.tags).length)).toEqual([]);
  });
});

describe('topic depth', () => {
  it.each(['Web design', 'Typography', 'Architecture'])('%s keeps going past page one', async (label) => {
    await getJson(`/api/search?q=${encodeURIComponent(label)}&ai=hide`);
    const p2 = (await getJson(`/api/search?q=${encodeURIComponent(label)}&ai=hide&page=2`)).data.results;
    expect(p2.length).toBeGreaterThan(0);
  });
});
