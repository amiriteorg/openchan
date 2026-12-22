import { afterEach, describe, expect, it, vi } from 'vitest';
import { Answers, answersFor, answersIfAny } from '../server/answers';
import { runSources } from '../server/sources';

const painting = { id: '1', title: 'Lighthouse', year: '1900', width: 900, height: 700, artistName: 'A. Painter', image: 'https://uploads.wikiart.org/a.jpg', paintingUrl: '/en/a/lighthouse', artistUrl: '/en/a' };
const slowFetch = (ms: number, answer: () => Response) => vi.fn(() => new Promise<Response>((r) => setTimeout(() => r(answer()), ms)));
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('what the slow sources say', () => {
  it('a second ask picks up the answer that came late, without asking the source again', async () => {
    const fetch = slowFetch(80, () => Response.json({ data: [painting] }));
    vi.stubGlobal('fetch', fetch);
    const answers = new Answers();
    const onLate = vi.fn();
    const ask = (deadline: number) => runSources('lighthouse', 1, { sourceIds: ['wikiart'], deadline, answers, onLate });
    const first = await ask(20);
    expect(first[0].error).toBe('still loading');
    answers.sentWithout(['wikiart']);
    expect(answers.late()).toEqual([]);
    // still on its way: the same request is waited for
    const second = await ask(500);
    expect(second[0].error).toBeUndefined();
    expect(second[0].items).toHaveLength(1);
    expect(fetch).toHaveBeenCalledTimes(1);
    // into the index once, and there for page 2
    expect(onLate).toHaveBeenCalledTimes(1);
    expect(answers.late()[0].items[0].title).toBe('Lighthouse');
  });

  it('a source that failed is left alone for a moment, then asked again', async () => {
    const fetch = slowFetch(0, () => new Response('', { status: 500 }));
    vi.stubGlobal('fetch', fetch);
    const answers = new Answers();
    const ask = () => runSources('lighthouse', 1, { sourceIds: ['artic'], deadline: 500, answers });
    expect((await ask())[0].error).toBe('source unreachable');
    await wait(5);
    await ask();
    expect(fetch).toHaveBeenCalledTimes(1);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 25_000 });
    await ask();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('a tag nobody used on Pixelfed is no result, not an error', async () => {
    vi.stubGlobal('fetch', slowFetch(0, () => new Response('', { status: 404 })));
    const [o] = await runSources('lighthouse storm', 1, { sourceIds: ['pixelfed'], deadline: 500 });
    expect(o.error).toBeUndefined();
    expect(o.items).toEqual([]);
  });

  it('a page keeps its answers for a few minutes, and only so many pages', () => {
    const a = answersFor('page');
    expect(answersFor('page')).toBe(a);
    for (let i = 0; i < 40; i++) answersFor(`other ${i}`);
    expect(answersIfAny('page')).toBeUndefined();
    const b = answersFor('again');
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 4 * 60_000 });
    expect(answersFor('again')).not.toBe(b);
  });

  it('WikiArt out of its hourly requests is left alone for ten minutes', async () => {
    const fetch = slowFetch(0, () => new Response('', { status: 500 }));
    vi.stubGlobal('fetch', fetch);
    const ask = async () => (await runSources('harbor', 1, { sourceIds: ['wikiart'], deadline: 500 }))[0].error;
    expect(await ask()).toBe('rate limited');
    expect(await ask()).toBe('rate limited');
    expect(fetch).toHaveBeenCalledTimes(1);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 11 * 60_000 });
    await ask();
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
