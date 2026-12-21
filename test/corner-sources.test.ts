import { describe, expect, it } from 'vitest';
import {
  XBOORU,
  artstationItems,
  artstationLarge,
  dapiItems,
  derpibooru,
  desuItems,
  digitalnzItems,
  fuukaText,
  miaItems,
  philomenaItems,
  philomenaQuery,
  redgifsItems,
  sketchfabItems,
  smithsonianItems,
  tokenExpiry,
  wikiartItems,
} from '../server/cornerSources';
import { e621Items } from '../server/moreSources';
import { getSourceInfos } from '../server/sources';

describe('Mia', () => {
  const hit = (over: Record<string, unknown>) => ({
    _id: '18402',
    _source: { id: 18402, title: 'Communion cup', artist: 'George Kitchen', dated: 'c. 1568', classification: 'Metalwork', rights_type: 'Public Domain', image: 'valid', public_access: 1, image_width: 2683, image_height: 4026, Rights_Image_Display: 'Full', ...over },
  });
  it('builds image URLs and keeps public-domain pictures', () => {
    const [it0] = miaItems([hit({})], 'kitchen');
    expect(it0.id).toBe('mia:18402');
    expect(it0.thumbUrl).toBe('https://1.api.artsmia.org/800/18402.jpg');
    expect(it0.originalUrl).toBe('https://1.api.artsmia.org/full/18402.jpg');
    expect(it0.width).toBe(2683);
    expect(it0.license).toBe('Public domain');
  });
  it('leaves out missing images and limited-size copyrighted works', () => {
    expect(miaItems([hit({ image: 'invalid' })], 'q')).toHaveLength(0);
    expect(miaItems([hit({ rights_type: 'In Copyright', Rights_Image_Display: 'Limited' })], 'q')).toHaveLength(0);
    expect(miaItems([hit({ rights_type: 'In Copyright', Rights_Image_Display: 'Full' })], 'q')).toHaveLength(1);
  });
});

describe('DigitalNZ', () => {
  it('uses the large thumbnail and skips records without a picture', () => {
    const items = digitalnzItems(
      [
        { id: 41168734, title: 'Lord Kitchener', description: 'Postcard', display_content_partner: 'Manawatū Libraries', rights: 'Attribution + Noncommercial', landing_url: 'https://example.nz/item/1', large_thumbnail_url: 'https://d28.cloudfront.net/iiif/full/!880,1024/0/default.jpg', thumbnail_url: 'https://d28.cloudfront.net/iiif/full/!440,512/0/default.jpg', subject: ['kitchener'] },
        { id: 2, title: 'No picture' },
      ],
      'kitchen',
    );
    expect(items).toHaveLength(1);
    expect(items[0].fullUrl).toContain('!880,1024');
    expect(items[0].via).toBe('Manawatū Libraries');
    expect(items[0].pageUrl).toBe('https://example.nz/item/1');
  });
});

describe('WikiArt', () => {
  it('derives the original file and the page from the image path', () => {
    const [p] = wikiartItems(
      [{ id: 'a1', title: 'The Fat Kitchen', url: null, artistUrl: 'pieter-bruegel-the-elder', artistName: 'Pieter Bruegel the Elder', completitionYear: 1563, width: 750, height: 567, image: 'https://uploads7.wikiart.org/images/pieter-bruegel-the-elder/the-fat-kitchen-1563.jpg!Large.jpg' }],
      'kitchen',
    );
    expect(p.originalUrl).toBe('https://uploads7.wikiart.org/images/pieter-bruegel-the-elder/the-fat-kitchen-1563.jpg');
    expect(p.pageUrl).toBe('https://www.wikiart.org/en/pieter-bruegel-the-elder/the-fat-kitchen-1563');
    expect(p.date).toBe('1563');
  });
});

describe('Sketchfab', () => {
  it('picks a 720+ grid image and the biggest ≤1920 for the viewer; age-restricted is 18+', () => {
    const img = (w: number) => ({ url: `https://media.sketchfab.com/m/${w}.jpeg`, width: w, height: Math.round(w * 0.5625) });
    const [m] = sketchfabItems(
      [{ uid: 'd4b8', name: 'Kitchen #2', viewerUrl: 'https://sketchfab.com/3d-models/x', isAgeRestricted: true, tags: [{ name: 'kitchen' }], user: { displayName: 'WNS' }, thumbnails: { images: [img(64), img(256), img(720), img(1024), img(1920)] } }],
      'kitchen',
    );
    expect(m.thumbUrl).toContain('/720.jpeg');
    expect(m.fullUrl).toContain('/1920.jpeg');
    expect(m.mature).toBe(true);
    expect(sketchfabItems([{ uid: 'x', thumbnails: { images: [] } }], 'q')).toHaveLength(0);
  });
});

describe('ArtStation', () => {
  it('turns the square cover into the uncropped large copy', () => {
    expect(artstationLarge('https://cdnb.artstation.com/p/assets/images/images/020/424/855/20190907013604/smaller_square/bo-xun-lin-01.jpg?1567838165')).toBe(
      'https://cdnb.artstation.com/p/assets/images/images/020/424/855/large/bo-xun-lin-01.jpg?1567838165',
    );
    expect(artstationLarge('https://example.com/x.jpg')).toBeNull();
    const items = artstationItems(
      [
        { id: 1, hash_id: 'nQlZ5o', title: 'Medieval pasta', url: 'https://www.artstation.com/artwork/nQlZ5o', smaller_square_cover_url: 'https://cdnb.artstation.com/p/assets/images/images/020/424/855/20190907013604/smaller_square/a.jpg', is_adult_content: true, user: { username: 'neneart', full_name: 'Bo' } },
      ],
      'pasta',
    );
    expect(items[0].mature).toBe(true);
    expect(items[0].creator).toBe('Bo');
  });
});

describe('Philomena (Derpibooru, Furbooru)', () => {
  const reps = { thumb: 'https://derpicdn.net/img/1/thumb.png', medium: 'https://derpicdn.net/img/1/medium.png', large: 'https://derpicdn.net/img/1/large.png', full: 'https://derpicdn.net/img/view/1.png' };
  const site = { id: 'derpibooru' as const, label: 'Derpibooru', host: 'derpibooru.org', everything: 56027 };
  it('builds queries: a phrase or all its words, rated', () => {
    expect(philomenaQuery('kitchen', false)).toBe('kitchen, safe');
    expect(philomenaQuery('red car', true)).toBe('(red car || (red, car)), (explicit || questionable || suggestive)');
    expect(philomenaQuery('a,(b)', false)).toBe('(a b || (a, b)), safe');
  });
  it('rates by tag, keeps the artist, warns on grimdark, drops animations', () => {
    const items = philomenaItems(
      site,
      [
        { id: 1, format: 'png', tags: ['safe', 'artist:chacra', 'kitchen', 'shark pony', 'oc'], representations: reps, width: 2643, height: 3200 },
        { id: 2, format: 'png', tags: ['explicit', 'mare'], representations: reps },
        { id: 3, format: 'png', tags: ['grimdark', 'safe', 'blood'], representations: reps },
        { id: 4, format: 'gif', animated: true, tags: ['safe'], representations: reps },
        { id: 5, format: 'png', tags: ['safe'], representations: reps, duplicate_of: 9 },
      ],
      'kitchen',
    );
    expect(items.map((i) => i.id)).toEqual(['derpibooru:1', 'derpibooru:2', 'derpibooru:3']);
    expect(items[0].creator).toBe('chacra');
    expect(items[0].title).toBe('kitchen, shark pony');
    expect(items[0].mature).toBeUndefined();
    expect(items[1].mature).toBe(true);
    expect(items[2].warning).toBe('Graphic: grimdark');
  });
  it('drops adult posts tagged with minors (word-separated tags)', () => {
    expect(philomenaItems(site, [{ id: 7, format: 'png', tags: ['explicit', 'loli'], representations: reps }], 'q')).toHaveLength(0);
  });
  it('is an exported adapter', () => expect(typeof derpibooru).toBe('function'));
});

describe('Gelbooru-style boards', () => {
  it('parses posts, rates, and handles clips', () => {
    const items = dapiItems(
      XBOORU,
      [
        { id: 1303738, file_url: 'https://img.xbooru.com/images/607/c6a8.jpeg', preview_url: 'https://xbooru.com/thumbnails/607/thumbnail_c6a8.jpg', sample_url: 'https://img.xbooru.com/images/607/c6a8.jpeg', sample: false, width: 825, height: 1220, rating: 'explicit', tags: 'back breasts kitchen my_hero_academia 1girl', owner: 'ss10' },
        { id: 2, file_url: 'https://img.xbooru.com/images/1/x.webm', preview_url: 'https://xbooru.com/thumbnails/1/thumbnail_x.jpg', rating: 'explicit', tags: 'sound animated' },
        { id: 3, file_url: 'https://img.xbooru.com/images/1/y.jpg', rating: 'explicit', tags: 'loli' },
        { id: 4, rating: 'explicit', tags: 'no_file' },
      ],
      'kitchen',
    );
    expect(items.map((i) => i.id)).toEqual(['xbooru:1303738', 'xbooru:2']);
    expect(items[0].mature).toBe(true);
    expect(items[0].thumbUrl).toBe('https://img.xbooru.com/images/607/c6a8.jpeg');
    expect(items[0].tags).toContain('my hero academia');
    expect(items[0].pageUrl).toBe('https://xbooru.com/index.php?page=post&s=view&id=1303738');
    expect(items[1].media).toBe('video');
    expect(items[1].streamType).toBe('video/webm');
    expect(items[1].thumbUrl).toContain('thumbnail_x.jpg');
  });
});

describe('RedGifs', () => {
  const gif = (over: Record<string, unknown> = {}) => ({
    id: 'equatorialgrubbynoctilio',
    duration: 15,
    hasAudio: false,
    width: 1920,
    height: 1080,
    tags: ['Blonde', 'Cute'],
    userName: 'someone',
    createDate: 1626253291,
    cta: null,
    urls: { hd: 'https://media.redgifs.com/E.mp4', sd: 'https://media.redgifs.com/E-mobile.mp4', poster: 'https://media.redgifs.com/E-poster.jpg', thumbnail: 'https://media.redgifs.com/E-mobile.jpg' },
    ...over,
  });
  it('makes 18+ loops and clips with the small copy as an alternative', () => {
    const [a, b] = redgifsItems([gif(), gif({ id: 'b', hasAudio: true })], 'beach');
    expect(a.mature).toBe(true);
    expect(a.media).toBe('gif');
    expect(a.streamUrl).toBe('https://media.redgifs.com/E.mp4');
    expect(a.streamAlts).toEqual([{ url: 'https://media.redgifs.com/E-mobile.mp4', type: 'video/mp4' }]);
    expect(a.streamHeight).toBe(1080);
    expect(a.thumbUrl).toBe('https://media.redgifs.com/E-mobile.jpg');
    expect(b.media).toBe('video');
  });
  it('drops ads and anything tagged with minors', () => {
    expect(redgifsItems([gif({ cta: { text: 'TAP' } })], 'q')).toHaveLength(0);
    expect(redgifsItems([gif({ tags: ['Teen'] })], 'q')).toHaveLength(0);
  });
  it('reads the token expiry', () => {
    const body = Buffer.from(JSON.stringify({ exp: 1797958389 })).toString('base64url');
    expect(tokenExpiry(`h.${body}.s`)).toBe(1797958389000);
  });
});

describe('Desuarchive', () => {
  const media = { media_link: 'https://desu-usergeneratedcontent.xyz/g/image/1797/82/1797824219786.png', thumb_link: 'https://desu-usergeneratedcontent.xyz/g/thumb/1797/82/1797824219786s.jpg', media_w: '2944', media_h: '1648', media_filename: 'file.png', banned: '0', spoiler: '0' };
  it('cleans post text', () => {
    expect(fuukaText('>>292933257\nHell\'s Kitchen')).toBe("Hell's Kitchen");
    expect(fuukaText('>implying\nsee https://x.y/z ok')).toBe('implying see ok');
  });
  it('keeps posts with files from safe boards only', () => {
    const items = desuItems(
      [
        { num: '110661773', thread_num: '110658770', timestamp: 1797824219, board: { shortname: 'g', name: 'Technology' }, comment_sanitized: 'My kitchen setup. Rate it', media },
        { num: '1', board: { shortname: 'aco', name: 'Adult Cartoons' }, comment_sanitized: 'x', media },
        { num: '2', board: { shortname: 'g' }, comment_sanitized: 'text only', media: null },
        { num: '3', board: { shortname: 'wsg' }, comment_sanitized: '', media: { ...media, media_link: 'https://desu-usergeneratedcontent.xyz/wsg/image/1/2.webm', media_filename: 'funny cat.webm' } },
      ],
      'kitchen',
    );
    expect(items.map((i) => i.id)).toEqual(['desuarchive:g:110661773', 'desuarchive:wsg:3']);
    expect(items[0].title).toBe('My kitchen setup.');
    expect(items[0].via).toBe('/g/');
    expect(items[0].width).toBe(2944);
    expect(items[0].pageUrl).toBe('https://desuarchive.org/g/thread/110658770/#110661773');
    expect(items[1].media).toBe('video');
    expect(items[1].title).toBe('funny cat');
    expect(items[1].thumbUrl).toContain('s.jpg');
  });
});

describe('Smithsonian', () => {
  it('takes CC0 images and sizes them through the delivery service', () => {
    const [s] = smithsonianItems(
      [
        {
          id: 'ld1-1',
          title: 'kitchen, toy',
          unitCode: 'NMAH',
          content: {
            descriptiveNonRepeating: {
              record_ID: 'nmah_324256',
              record_link: 'https://collections.si.edu/search/detail/edanmdm:nmah_324256',
              data_source: 'National Museum of American History',
              online_media: { media: [{ type: 'Images', content: 'https://ids.si.edu/ids/deliveryService?id=NMAH-1', usage: { access: 'CC0' } }] },
            },
            indexedStructured: { topic: ['Toys', 'kitchen'] },
          },
        },
        { id: 'ld1-2', title: 'not open', content: { descriptiveNonRepeating: { online_media: { media: [{ type: 'Images', content: 'https://ids.si.edu/x', usage: { access: 'Usage conditions apply' } }] } } } },
      ],
      'kitchen',
    );
    expect(s.thumbUrl).toBe('https://ids.si.edu/ids/deliveryService?id=NMAH-1&max=800');
    expect(s.via).toBe('National Museum of American History');
    expect(s.tags).toContain('toys');
  });
});

describe('e621', () => {
  it('skips posts whose file e621 hides from visitors (its anonymous blacklist)', () => {
    const items = e621Items('e621.net', [{ id: 1, rating: 'e', tags: { general: ['wolf'] }, files: { meta: { ext: 'png' }, original: { url: null, width: 1, height: 1 }, sample: { jpg: null } } }], 'wolf');
    expect(items).toHaveLength(0);
  });
});

describe('registry', () => {
  it('lists the new sources, keyed ones disabled without their keys', () => {
    const infos = new Map(getSourceInfos().map((s) => [s.id, s]));
    for (const id of ['mia', 'wikiart', 'sketchfab', 'artstation', 'derpibooru', 'furbooru', 'xbooru', 'redgifs', 'desuarchive'] as const) expect(infos.get(id)?.enabled).toBe(true);
    for (const id of ['gelbooru', 'rule34', 'smithsonian', 'digitalnz'] as const) expect(infos.get(id)?.requiresKey).toBeTruthy();
  });
});
