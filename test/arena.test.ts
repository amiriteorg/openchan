import { describe, expect, it } from 'vitest';
import { arenaImage, channelRelevant, channelsIn, type V3Block } from '../server/arena';
import { IndexStore } from '../server/indexStore';

// shapes copied from a real https://api.are.na/v3/channels/posters/contents response
const block: V3Block = {
  id: 51899030,
  type: 'Image',
  title: 'Hans Aeschbach, “Holidays in Switzerland” poster (1945)',
  description: { markdown: '## [Hans Aeschbach](https://www.posterauctions.com/artists/hans-aeschbach) (1911–1999)\n\n# Holidays in Switzerland vintage poster' },
  created_at: '2026-11-20T10:00:00Z',
  source: { url: 'https://www.posterauctions.com/auctions/2026/11/rare-posters/290' },
  user: { name: 'James Chae', slug: 'james-chae' },
  image: {
    alt_text: null,
    width: 896,
    height: 1604,
    src: 'https://d2w9rnfcy7mm78.cloudfront.net/51899030/original_x.png',
    medium: { src: 'https://images.are.na/medium', width: '670', height: '1200' },
    large: { src: 'https://images.are.na/large', width: '1005', height: '1800' },
  },
};

describe('Are.na v3 blocks', () => {
  it('maps an image block with size, source page and channel label', () => {
    const it = arenaImage(block, { slug: 'posters', title: 'Posters' }, 'Posters')!;
    expect(it.id).toBe('arena:51899030');
    expect(it.width).toBe(896);
    expect(it.height).toBe(1604);
    expect(it.thumbUrl).toBe('https://images.are.na/medium');
    expect(it.fullUrl).toBe('https://images.are.na/large');
    expect(it.pageUrl).toContain('posterauctions.com');
    expect(it.tags).toContain('posters');
    expect(it.description).toMatch(/^Hans Aeschbach \(1911–1999\) Holidays in Switzerland/);
  });

  it('replaces file-name titles with the channel name', () => {
    const it = arenaImage({ ...block, title: 'tumblr_nwf7pjl1ao1u6x3h6o1_1280.jpg' }, { slug: 'brutalism', title: 'Brutalism' }, 'x')!;
    expect(it.title).toBe('Brutalism');
  });

  it('skips text and link blocks', () => {
    expect(arenaImage({ ...block, type: 'Text', image: null }, { slug: 'a', title: 'a' }, 'a')).toBeNull();
  });
});

describe('which Are.na channels the crawler follows', () => {
  it('follows channels named for a craft or subject', () => {
    for (const t of ['Brutalism', 'poster design', 'UI references', 'Japanese textiles', 'interiors', 'Swiss typography', 'web inspo'])
      expect(channelRelevant(t), t).toBe(true);
  });
  it('ignores vague or adult names', () => {
    for (const t of ['Just cool', 'stuff', 'misc', 'nsfw', 'nude studies', '', 'random things'])
      expect(channelRelevant(t), t).toBe(false);
  });
  it('reads nested and connected channels, skipping small, private and off-topic ones', () => {
    const found = channelsIn({
      data: [
        { id: 1, type: 'Channel', slug: 'poster-design-rqczykttbza', title: 'poster design', visibility: 'closed', counts: { blocks: 40 } },
        { id: 2, type: 'Channel', slug: 'just-cool', title: 'Just cool', visibility: 'public', counts: { blocks: 400 } },
        { id: 3, type: 'Channel', slug: 'tiny-typography', title: 'typography', visibility: 'public', counts: { blocks: 3 } },
        { id: 4, type: 'Channel', slug: 'secret-architecture', title: 'architecture', visibility: 'private', counts: { blocks: 90 } },
        block,
      ],
    });
    expect(found).toEqual([{ slug: 'poster-design-rqczykttbza', title: 'poster design', blocks: 40 }]);
  });
});

describe('crawl queue', () => {
  it('visits shallow, big places first and never re-queues visited ones', () => {
    const s = new IndexStore(':memory:');
    expect(s.queuePush('arena', [
      { key: 'deep', title: 'deep', depth: 2, weight: 999 },
      { key: 'small', title: 'small', depth: 1, weight: 10 },
      { key: 'big', title: 'big', depth: 1, weight: 500 },
    ])).toBe(3);
    expect(s.queueNext('arena')?.key).toBe('big');
    s.queueUpdate('arena', 'big', 3, false);
    expect(s.queueNext('arena')).toMatchObject({ key: 'big', page: 3 });
    s.queueUpdate('arena', 'big', 0, true);
    expect(s.queuePush('arena', [{ key: 'big', title: 'big', depth: 0, weight: 1 }])).toBe(0);
    expect(s.queueNext('arena')?.key).toBe('small');
    expect(s.queueCounts('arena')).toEqual({ todo: 2, done: 1 });
    expect(s.queueNext('other')).toBeUndefined();
  });
});
