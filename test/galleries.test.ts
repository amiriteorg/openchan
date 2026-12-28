import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { deviantartItems, ngaItem, readLines, rumseyItems, scryfallItems } from '../server/galleries';
import { wikimediaItems } from '../server/sources';
import { itemAi } from '../server/relevance';
import type { WebImage } from '../src/types';

describe('galleries', () => {
  it('Scryfall: the painting, credited to its artist; none without one', () => {
    const card = { id: 'a1', name: 'Forest', artist: 'Jo Doe', type_line: 'Basic Land — Forest', image_uris: { art_crop: 'https://cards.scryfall.io/a.jpg' }, scryfall_uri: 'https://scryfall.com/card/x/1/forest?utm_source=api' };
    const two = { id: 'b2', name: 'Day // Night', card_faces: [{ name: 'Day', artist: 'Ann', image_uris: { art_crop: 'https://cards.scryfall.io/b.jpg' } }] };
    const r = scryfallItems([card, two, { ...card, id: 'c3', artist: undefined }], 'forest');
    expect(r.map((x) => [x.title, x.creator])).toEqual([['Forest', 'Jo Doe'], ['Day', 'Ann']]);
    expect(r[0].pageUrl).toBe('https://scryfall.com/card/x/1/forest');
    expect(r[0].tags).toContain('forest');
  });

  it('DeviantArt: reads its feed, keeps its rating', () => {
    const item = (rating: string, n: number) => `<item><link>https://www.deviantart.com/me/art/Hill-${n}</link><pubDate>Tue, 01 Dec 2026 10:30:31 PST</pubDate><media:title type="plain">Hill &amp;amp; sky</media:title><media:keywords>hill, sky</media:keywords><media:rating>${rating}</media:rating><media:credit role="author" scheme="urn:ebu">Me</media:credit><media:content url="https://images-x.wixmp.com/f/a.jpg?token=t&amp;b=1" height="669" width="1195" medium="image"/></item>`;
    const r = deviantartItems(`<rss>${item('nonadult', 1)}${item('adult', 2)}<item><link>https://www.deviantart.com/me/art/Poem-3</link></item></rss>`, 'hill');
    expect(r).toHaveLength(2);
    expect(r[0]).toMatchObject({ id: 'deviantart:1', title: 'Hill & sky', creator: 'Me', width: 1195, date: '2026-12-01', thumbUrl: 'https://images-x.wixmp.com/f/a.jpg?token=t&b=1' });
    expect(r.map((x) => !!x.mature)).toEqual([false, true]);
  });

  it('Rumsey: only pictures on its own image server', () => {
    const r = rumseyItems([{ id: 'R~1', displayName: 'Paris', fieldValues: [{ Author: ['Gomboust'] }, { Date: ['1652'] }], urlSize4: 'https://media.davidrumsey.com/x.jpg' }, { id: 'R~2', urlSize4: 'https://elsewhere.org/x.jpg' }], 'paris');
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ creator: 'Gomboust', date: '1652' });
  });

  it('National Gallery: an import file is read a stretch at a time, to its end', async () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'oc-')), 'x.ndjson');
    fs.writeFileSync(file, Array.from({ length: 5 }, (_, i) => JSON.stringify({ u: `u${i}`, o: String(i), t: `Wörk ${i}`, m: 'oil on canvas', c: 'painting', w: 2000, h: 1000 })).join('\n') + '\n');
    const seen: string[] = [];
    let at: number | undefined = 0;
    while (at !== undefined) {
      const r = await readLines(file, at, 2);
      seen.push(...r.lines.map((l) => ngaItem(JSON.parse(l)).title));
      at = r.next;
    }
    expect(seen).toEqual(['Wörk 0', 'Wörk 1', 'Wörk 2', 'Wörk 3', 'Wörk 4']);
    expect(await readLines(`${file}.no`, 0, 2)).toEqual({ lines: [] });
  });

  it('Commons: what its reviewers picked says so', () => {
    const [x] = wikimediaItems([{ pageid: 7, title: 'File:Heron.jpg', imageinfo: [{ thumburl: 'https://thumb.wikimedia.org/h.jpg', url: 'https://upload.wikimedia.org/h.jpg', mime: 'image/jpeg', width: 4000, height: 3000 }] } as never], '', ['featured picture']);
    expect(x.tags).toContain('featured picture');
  });

  it('a square size is no hint of AI at a museum or on an old photo', () => {
    const it2 = (source: string) => ({ id: 'x', source, title: 'A vase', tags: [], width: 1024, height: 1024 }) as unknown as WebImage;
    expect(itemAi(it2('polyhaven'))).toBe('unknown');
    expect(itemAi(it2('openverse'))).toBe('unknown');
    expect(itemAi(it2('bluesky'))).toBe('likely');
  });
});
