import { describe, expect, it } from 'vitest';
import { AppStore, flathubApp, itunesApp, themeApp, UI_INTENT, uiWords } from '../server/apps';
import { CanvasStore } from '../server/canvasStore';
import { answer, layout, type McpDeps } from '../server/mcp';
import { FRAME_CSP, PenStore } from '../server/pens';
import type { WebImage } from '../src/types';
import fs from 'node:fs';

const shot = 'https://is1-ssl.mzstatic.com/image/thumb/P/v4/a/320x480bb.jpg';
const ios = (id: number, name: string, over = {}) =>
  itunesApp({ trackId: id, trackName: name, sellerName: 'Maker', primaryGenreName: 'Finance', artworkUrl512: 'https://is1-ssl.mzstatic.com/i/512x512bb.jpg', trackViewUrl: `https://apps.apple.com/app/id${id}?uo=4`, description: 'Track your budget.', userRatingCount: 1000, screenshotUrls: [shot, shot], ...over });

describe('app screens', () => {
  const s = new AppStore(':memory:');
  s.put([
    ios(1, 'Penny: Budget & Money', { userRatingCount: 90_000 }),
    ios(2, 'Money Garden'),
    ios(3, 'Zen', { primaryGenreName: 'Health & Fitness', description: 'Breathe.', userRatingCount: 5_000_000 }),
    themeApp({ slug: 'press', name: 'Press', screenshot_url: '//ts.w.org/x.png', tags: { news: 'News' } }, 3),
    flathubApp({ app_id: 'org.x.Draw', name: 'Draw', main_categories: 'graphics', installs_last_month: 10 }, [{ sizes: [{ width: '1920', height: '1080', src: 'https://dl.flathub.org/o.png' }, { width: '624', height: '351', src: 'https://dl.flathub.org/s.png' }] }]),
    ios(9, 'No pictures', { screenshotUrls: [] }),
  ]);
  it('reads each catalogue', () => {
    expect(s.size).toBe(5);
    expect(s.get('ios-1')?.shots[0].l).toContain('/1290x2796bb.jpg');
    expect(s.get('ios-1')?.url).toBe('https://apps.apple.com/app/id1');
    expect(s.get('desktop-org.x.Draw')?.shots[0]).toMatchObject({ s: 'https://dl.flathub.org/s.png', w: 1920 });
    expect(s.get('web-press')?.genre).toBe('News');
  });
  it('a search finds by name first, then by what the app is about', () => {
    expect(s.search({ q: 'money' }).apps.map((a) => a.id)).toEqual(['ios-2', 'ios-1']);
    expect(s.search({ q: 'budget', platform: 'ios' }).total).toBe(2);
    expect(s.search({ q: 'orchid' }).total).toBe(0);
    expect(s.search({}).genres[0]).toEqual({ id: 'Finance', n: 2 });
  });
  it('knows an app by its name, not by any word in it', () => {
    expect(s.named('penny')?.id).toBe('ios-1');
    expect(s.named('money')).toBeUndefined();
    expect(s.named('zen')?.id).toBe('ios-3');
  });
  it('tells searches about interfaces from the rest', () => {
    expect(UI_INTENT.test('banking app onboarding')).toBe(true);
    expect(UI_INTENT.test('apple orchard')).toBe(false);
    expect(uiWords('banking app ui')).toBe('banking');
  });
});

describe('pens', () => {
  const s = new PenStore(':memory:');
  it('only the edit key changes a pen; public ones are listed', () => {
    const { pen, key } = s.create({ title: 'Waves', js: 'x()', listed: true });
    expect(s.owns(pen.id, key)).toBe(true);
    expect(s.owns(pen.id, 'nope')).toBe(false);
    expect(s.save(pen.id, { css: 'b{}' })).toMatchObject({ css: 'b{}', js: 'x()', listed: true });
    expect(s.list().map((p) => p.id)).toEqual([pen.id]);
    expect(JSON.stringify(s.get(pen.id))).not.toContain('key');
  });
  it('three networks reporting takes it off the list, and its maker can’t put it back', () => {
    const { pen } = s.create({ html: '<b>x', listed: true });
    s.report(pen.id, 'a');
    s.report(pen.id, 'a');
    s.report(pen.id, 'b');
    expect(s.get(pen.id)!.listed).toBe(true);
    s.report(pen.id, 'c');
    expect(s.get(pen.id)!.listed).toBe(false);
    expect(s.save(pen.id, { listed: true }).listed).toBe(false);
  });
  it('refuses empty and oversized ones', () => {
    expect(() => s.create({ title: 'x' })).toThrow();
    expect(() => s.create({ js: 'x'.repeat(100_001) })).toThrow();
  });
  it('the frame gives code no origin, network or forms, and the gate sends the same policy', () => {
    expect(FRAME_CSP).toMatch(/^sandbox allow-scripts allow-pointer-lock;/);
    expect(FRAME_CSP).not.toMatch(/allow-same-origin|allow-forms|allow-popups|allow-top/);
    expect(fs.readFileSync('gate/src/main.rs', 'utf8')).toContain(`"${FRAME_CSP}"`);
  });
});

describe('mcp', () => {
  const pic = { id: 'met:1', source: 'met', sourceName: 'The Met', title: 'Vase', pageUrl: 'https://met.org/1', thumbUrl: 'https://images.metmuseum.org/1.jpg', fullUrl: 'https://images.metmuseum.org/1.jpg', width: 1000, height: 2000, tags: ['vase'], nativeId: '1', license: 'CC0' } as WebImage;
  const adult = { ...pic, id: 'met:2', mature: true };
  const asked: unknown[] = [];
  const deps: McpDeps = {
    search: async (...a) => (asked.push(a), { query: '', page: 1, results: [pic, adult], sources: [] }),
    serve: (items, mature) => items.filter((i) => mature || !i.mature),
    lookup: () => undefined,
    image: async () => ({ ok: true, body: Buffer.from('img'), type: 'image/jpeg' }),
  };
  const call = (method: string, params?: object) => answer({ jsonrpc: '2.0', id: 1, method, params: params as never }, 'cell', deps) as Promise<{ result: { [k: string]: any }; error?: { code: number } }>;
  it('shakes hands and lists its tools', async () => {
    expect((await call('initialize', { protocolVersion: '2025-03-26' })).result.protocolVersion).toBe('2025-03-26');
    expect((await call('initialize', { protocolVersion: '1999-01-01' })).result.protocolVersion).toBe('2025-11-25');
    const { tools } = (await call('tools/list')).result;
    expect(tools.map((t: { name: string }) => t.name)).toContain('search_images');
    expect(tools.every((t: { inputSchema: { type: string }; run?: unknown }) => t.inputSchema.type === 'object' && !t.run)).toBe(true);
    expect(await answer({ jsonrpc: '2.0', method: 'notifications/initialized' }, 'c', deps)).toBeNull();
    expect((await call('nope')).error?.code).toBe(-32601);
  });
  it('searches without 18+ unless asked, and shows a picture it found', async () => {
    const r = (await call('tools/call', { name: 'search_images', arguments: { query: 'vase' } })).result;
    expect(r.structuredContent.results.map((x: { id: string }) => x.id)).toEqual(['met:1']);
    expect(r.structuredContent.results[0].image).toMatch(/^https:\/\/openchan\.app\/api\/img\?url=/);
    expect((asked[0] as unknown[])[2]).toBe(false);
    const v = (await call('tools/call', { name: 'view_image', arguments: { id: 'met:1' } })).result;
    expect(v.content[0]).toMatchObject({ type: 'image', mimeType: 'image/jpeg' });
  });
  it('says what went wrong instead of failing', async () => {
    expect((await call('tools/call', { name: 'search_images', arguments: {} })).result.isError).toBe(true);
    expect((await call('tools/call', { name: 'view_image', arguments: { id: 'zzz' } })).result.isError).toBe(true);
  });
  it('a moodboard’s elements all pass the canvas’s own checks', () => {
    const store = new CanvasStore(':memory:');
    const c = store.create('personal', 'Vases');
    const { elements, files } = layout(Array.from({ length: 7 }, (_, i) => ({ ...pic, id: `met:${i}`, fullUrl: `https://images.metmuseum.org/${i}.jpg` })), 'Vases', 'A note');
    const r = store.applyOps(c.id, { elements, files }, true);
    expect(r.rejected).toEqual([]);
    expect(r.accepted).toBe(9);
  });
});
