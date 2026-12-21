import { describe, expect, it } from 'vitest';
import {
  chanItem,
  chanText,
  coubItems,
  e621Items,
  inatItems,
  matchThreads,
  mimeOf,
  moebooruItems,
  peertubeItem,
  peertubeStream,
  peertubeStreams,
  safebooruItems,
  type ChanBoardInfo,
} from '../server/moreSources';
import {
  archiveClip,
  bskyMoving,
  danbooruMedia,
  mastoItems,
  nasaClip,
  pexelsVideoItems,
  pixabayVideoItems,
  wikiVideoStream,
  wikiLegacyStreams,
} from '../server/sources';

// shapes copied from real API responses (December 2026), trimmed

const wsg: ChanBoardInfo = { board: 'wsg', title: 'Worksafe GIF', ws_board: 1 };
const gif: ChanBoardInfo = { board: 'gif', title: 'Adult GIF', ws_board: 0 };
const op = { no: 6291219, sub: 'Random', com: 'Webms with audio for other boards', tim: 1797582540367837, ext: '.webm', w: 1080, h: 1920, replies: 40, images: 38 };

describe('4chan', () => {
  it('a webm is a clip with the file thumbnail as poster', () => {
    const it = chanItem(wsg, op, op, 'random')!;
    expect(it.media).toBe('video');
    expect(it.streamUrl).toBe('https://i.4cdn.org/wsg/1797582540367837.webm');
    expect(it.streamType).toBe('video/webm');
    expect(it.thumbUrl).toBe('https://i.4cdn.org/wsg/1797582540367837s.jpg');
    expect(it.fullUrl).toBe(it.thumbUrl);
    expect(it.pageUrl).toBe('https://boards.4chan.org/wsg/thread/6291219#p6291219');
    expect(it.mature).toBeUndefined();
  });
  it('GIFs animate, pictures stay pictures, 18+ boards are 18+, spoilers are warned', () => {
    const reply = { no: 2, resto: op.no, com: '<a href="#p1" class="quotelink">&gt;&gt;6291219</a><br>nice', tim: 5, ext: '.gif', w: 300, h: 200, spoiler: 1 };
    const g = chanItem(gif, op, reply, 'x')!;
    expect(g.media).toBe('gif');
    expect(g.streamType).toBe('image/gif');
    expect(g.mature).toBe(true);
    expect(g.warning).toBe('Spoiler');
    expect(g.title).toBe('nice');
    const still = chanItem(wsg, op, { no: 3, tim: 6, ext: '.png', w: 800, h: 600 }, 'x')!;
    expect(still.media).toBeUndefined();
    expect(still.thumbUrl).toBe('https://i.4cdn.org/wsg/6.png');
    expect(chanItem(wsg, op, { no: 4, tim: 7, ext: '.swf' }, 'x')).toBeNull();
    expect(chanItem(wsg, op, { no: 5 }, 'x')).toBeNull();
  });
  it('comment HTML loses reply links', () => {
    expect(chanText('<a href="#p1" class="quotelink">&gt;&gt;123</a><br>hello <span class="quote">&gt;world</span>')).toBe('hello >world');
  });
  it('matches whole words and plurals, subject first', () => {
    const threads = [
      { no: 1, sub: 'Catalog of tools', com: '' },
      { no: 2, sub: '', com: 'post your cats', images: 3 },
      { no: 3, sub: 'Cat thread', com: '', images: 1 },
    ];
    const hits = matchThreads(['cat'], [{ info: wsg, threads }]);
    expect(hits.map((h) => h.thread.no)).toEqual([3, 2]);
  });
});

describe('PeerTube', () => {
  const v = {
    uuid: '646829c4',
    name: 'Silly Pixel cat nose sounds',
    url: 'https://diode.zone/videos/watch/646829c4',
    duration: 53,
    nsfw: false,
    previewPath: '/lazy-static/thumbnails/79ed.jpg',
    aspectRatio: null,
    licence: { id: 2, label: 'Attribution - Share Alike' },
    account: { host: 'diode.zone', displayName: 'babbageboole' },
    channel: { displayName: 'Main channel' },
  };
  it('HLS first (it adapts, and keeps split sound), then MP4s from 720p down, then larger', () => {
    const files = [1080, 720, 480].map((r) => ({ resolution: { id: r }, fileUrl: `https://x/${r}.mp4`, hasAudio: true }));
    const silent = { resolution: { id: 360 }, fileUrl: 'https://x/360-video-only.mp4', hasAudio: false };
    expect(peertubeStreams({ streamingPlaylists: [{ playlistUrl: 'https://x/master.m3u8', files: [...files, silent] }] })).toEqual([
      { url: 'https://x/master.m3u8', type: 'application/vnd.apple.mpegurl' },
      { url: 'https://x/720.mp4', type: 'video/mp4', height: 720 },
      { url: 'https://x/480.mp4', type: 'video/mp4', height: 480 },
      { url: 'https://x/1080.mp4', type: 'video/mp4', height: 1080 },
    ]);
    expect(peertubeStream({ files })).toEqual({ url: 'https://x/720.mp4', type: 'video/mp4' });
    expect(peertubeStream({})).toBeNull();
  });
  it('repairs the object-storage path some instances list without its slash', () => {
    expect(peertubeStream({ streamingPlaylists: [{ playlistUrl: 'https://s3.x/streaming-playlistshls/a/b-master.m3u8' }] })?.url).toBe(
      'https://s3.x/streaming-playlists/hls/a/b-master.m3u8',
    );
  });
  it('posters come from the video’s own instance', () => {
    const it = peertubeItem(v, { url: 'https://x/720.mp4', type: 'video/mp4', height: 720 }, 'cat', [{ url: 'https://x/480.mp4', type: 'video/mp4', height: 480 }])!;
    expect(it.streamHeight).toBe(720);
    expect(it.streamAlts).toHaveLength(1);
    expect(it.thumbUrl).toBe('https://diode.zone/lazy-static/thumbnails/79ed.jpg');
    expect(it.media).toBe('video');
    expect(it.duration).toBe(53);
    expect(it.height).toBe(720);
    expect(it.license).toMatch(/Share Alike/);
  });
});

describe('iNaturalist', () => {
  it('sizes come from the square URL; unlicensed photos are skipped', () => {
    const items = inatItems(
      [
        {
          id: 421111890,
          taxon: { name: 'Sciurus niger', preferred_common_name: 'Eastern Fox Squirrel' },
          photos: [
            { id: 1, url: 'https://inaturalist-open-data.s3.amazonaws.com/photos/776388452/square.jpg', license_code: 'cc-by-nc', original_dimensions: { width: 1536, height: 2048 } },
            { id: 2, url: 'https://static.inaturalist.org/photos/2/square.jpg', license_code: null },
          ],
        },
      ],
      'squirrel',
    );
    expect(items).toHaveLength(1);
    expect(items[0].thumbUrl).toMatch(/\/medium\.jpg$/);
    expect(items[0].fullUrl).toMatch(/\/large\.jpg$/);
    expect(items[0].title).toBe('Eastern Fox Squirrel (Sciurus niger)');
    expect(items[0].license).toBe('CC BY-NC');
  });
});

describe('boorus', () => {
  it('Moebooru: a GIF plays, its preview is the poster; minors near sex are dropped', () => {
    const site = { id: 'konachan' as const, label: 'Konachan', host: 'konachan.net' };
    const [g] = moebooruItems(site, [{ id: 1, tags: 'absurdres landscape sky', rating: 's', file_url: 'https://k/1.gif', file_ext: 'gif', preview_url: 'https://k/p1.jpg', sample_url: 'https://k/1.gif' }], 'sky');
    expect(g.media).toBe('gif');
    expect(g.thumbUrl).toBe('https://k/p1.jpg');
    expect(g.title).toBe('landscape, sky');
    expect(moebooruItems(site, [{ id: 2, tags: 'loli nude', rating: 'e', file_url: 'https://k/2.jpg' }], 'x')).toHaveLength(0);
  });
  it('Safebooru: stills use the sample, GIFs the thumbnail', () => {
    const items = safebooruItems(
      [
        { id: 1, image: 'a.jpg', file_url: 'https://s/a.jpg', sample_url: 'https://s/sa.jpg', sample: true, preview_url: 'https://s/ta.jpg', tags: 'cat' },
        { id: 2, image: 'b.gif', file_url: 'https://s/b.gif', preview_url: 'https://s/tb.jpg', tags: 'cat animated' },
      ],
      'cat',
    );
    expect(items[0].thumbUrl).toBe('https://s/sa.jpg');
    expect(items[0].media).toBeUndefined();
    expect(items[1].media).toBe('gif');
    expect(items[1].thumbUrl).toBe('https://s/tb.jpg');
  });
  it('e621: posters are never the moving file; sound makes it a video', () => {
    const items = e621Items(
      'e621.net',
      [
        {
          id: 6938944,
          rating: 's',
          tags: ['animated', 'animated_gif', 'fox', 'dancing'],
          files: {
            meta: { ext: 'gif', duration: 1 },
            original: { url: 'https://static1.e926.net/data/04/26/x.gif', width: 2000, height: 1195 },
            preview: { jpg: 'https://static1.e926.net/data/preview/04/26/x.jpg' },
            sample: { jpg: 'https://static1.e926.net/data/04/26/x.gif' },
          },
        },
        {
          id: 6936859,
          rating: 's',
          tags: ['fox', 'sound', 'webm'],
          files: { meta: { ext: 'mp4', duration: 10.176 }, original: { url: 'https://s/y.mp4', width: 1920, height: 1080 }, preview: { jpg: 'https://s/py.jpg' }, sample: { jpg: 'https://s/sy.jpg' } },
        },
        { id: 3, rating: 's', tags: [], files: { meta: { ext: 'png' }, original: { url: null } } },
      ],
      'fox',
    );
    expect(items).toHaveLength(2);
    expect(items[0].media).toBe('gif');
    expect(items[0].thumbUrl).toMatch(/preview.*\.jpg$/);
    expect(items[0].title).toBe('fox, dancing');
    expect(items[1].media).toBe('video');
    expect(items[1].thumbUrl).toBe('https://s/sy.jpg');
    expect(items[1].duration).toBeCloseTo(10.176);
  });
  it('Danbooru: GIFs, silent clips and ugoira loop; clips with sound are videos', () => {
    const variants = [
      { type: '360x360', url: 'https://cdn.donmai.us/360x360/a.jpg' },
      { type: '720x720', url: 'https://cdn.donmai.us/720x720/a.webp' },
      { type: 'sample', url: 'https://cdn.donmai.us/sample/a.webm', file_ext: 'webm' },
    ];
    expect(danbooruMedia({ file_ext: 'gif', file_url: 'https://cdn.donmai.us/a.gif', media_asset: { variants } })).toMatchObject({ media: 'gif', still: 'https://cdn.donmai.us/720x720/a.webp' });
    expect(danbooruMedia({ file_ext: 'mp4', file_url: 'https://cdn.donmai.us/a.mp4', tag_string_meta: 'animated sound video', media_asset: { variants } }).media).toBe('video');
    expect(danbooruMedia({ file_ext: 'mp4', file_url: 'https://cdn.donmai.us/a.mp4', tag_string_meta: 'animated video', media_asset: { variants } }).media).toBe('gif');
    expect(danbooruMedia({ file_ext: 'zip', file_url: 'https://cdn.donmai.us/a.zip', media_asset: { variants } })).toMatchObject({ media: 'gif', url: 'https://cdn.donmai.us/sample/a.webm' });
    expect(danbooruMedia({ file_ext: 'jpg', file_url: 'https://cdn.donmai.us/a.jpg' })).toEqual({});
  });
});

describe('Coub', () => {
  it('the silent loop plays like a GIF; the picture is the poster', () => {
    const [c] = coubItems(
      [
        {
          id: 724063,
          permalink: '6ghzedai',
          title: 'Bert the Cat vs Cat Balloon',
          duration: 10,
          picture: 'https://attachments-cdn-s.coub.com/big.jpg',
          dimensions: { big: [1280, 720] },
          file_versions: { html5: { video: { med: { url: 'https://attachments-cdn-s.coub.com/muted_med.mp4' } } } },
        },
      ],
      'cat',
    );
    expect(c.media).toBe('gif');
    expect(c.streamUrl).toMatch(/muted_med\.mp4$/);
    expect(c.thumbUrl).toMatch(/big\.jpg$/);
    expect([c.width, c.height]).toEqual([1280, 720]);
  });
});

describe('Bluesky', () => {
  const base = { uri: 'at://did/app.bsky.feed.post/abc' };
  it('video embeds and quoted videos play from their HLS playlist', () => {
    const video = { $type: 'app.bsky.embed.video#view', playlist: 'https://video.bsky.app/watch/d/c/playlist.m3u8', thumbnail: 'https://video.bsky.app/watch/d/c/thumbnail.jpg', aspectRatio: { width: 1080, height: 1920 }, alt: 'snow cat' };
    expect(bskyMoving({ ...base, embed: video })).toMatchObject({ media: 'video', type: 'application/vnd.apple.mpegurl', poster: video.thumbnail, width: 1080 });
    expect(bskyMoving({ ...base, embed: { $type: 'app.bsky.embed.recordWithMedia#view', media: video } })?.media).toBe('video');
    expect(bskyMoving({ ...base, embed: { ...video, presentation: 'gif' } })?.media).toBe('gif');
  });
  it('GIF link cards play; other links are not pictures', () => {
    const external = { uri: 'https://static.klipy.com/ii/x/BDtoZgS9.gif?hh=126&ww=170', title: 'Kitty', description: 'Alt: a cat sewing', thumb: 'https://cdn.bsky.app/img/feed_thumbnail/plain/did/x' };
    expect(bskyMoving({ ...base, embed: { $type: 'app.bsky.embed.external#view', external } })).toMatchObject({ media: 'gif', type: 'image/gif', width: 170, height: 126, alt: 'a cat sewing' });
    expect(bskyMoving({ ...base, embed: { external: { ...external, uri: 'https://example.com/article' } } })).toBeNull();
  });
});

describe('Mastodon', () => {
  it('gifv loops, video plays, both with the still preview', () => {
    const items = mastoItems(
      'mastodon',
      'Mastodon',
      [
        {
          id: '1',
          url: 'https://m/@a/1',
          media_attachments: [
            { type: 'gifv', url: 'https://m/a.mp4', preview_url: 'https://m/a.png' },
            { type: 'video', url: 'https://m/b.mp4', preview_url: 'https://m/b.png', meta: { original: { width: 1080, height: 1920, duration: 42.9 } } },
            { type: 'video', url: 'https://m/c.mp4' },
            { type: 'image', url: 'https://m/d.jpg', preview_url: 'https://m/d-small.jpg' },
          ],
        },
      ],
      'cat',
      false,
    );
    expect(items.map((i) => i.media)).toEqual(['gif', 'video', undefined]);
    expect(items[0]).toMatchObject({ thumbUrl: 'https://m/a.png', fullUrl: 'https://m/a.png', streamUrl: 'https://m/a.mp4', streamType: 'video/mp4' });
    expect(items[1].duration).toBe(42.9);
    expect(items[2].fullUrl).toBe('https://m/d.jpg');
  });
});

describe('archives', () => {
  it('Commons: VP9 up to 720p, smaller VP9, the MPEG-4 .mov, then the original — codecs kept', () => {
    const vp9 = 'video/webm; codecs="vp9, opus"';
    const d = [
      { src: 'https://u/x.1080p.vp9.webm', type: vp9, height: 1080 },
      { src: 'https://u/x.720p.vp9.webm', type: vp9, height: 720 },
      { src: 'https://u/x.480p.vp9.webm', type: vp9, height: 480 },
      { src: 'https://u/x.360p.mpeg4.mov', type: 'video/quicktime; codecs="mp4v"', height: 360 },
    ];
    const c = wikiVideoStream(d, 'https://u/x.ogv', 'application/ogg')!;
    expect(c).toMatchObject({ url: 'https://u/x.720p.vp9.webm', type: vp9, height: 720 });
    expect(c.alts.map((a) => a.url)).toEqual(['https://u/x.480p.vp9.webm', 'https://u/x.360p.mpeg4.mov', 'https://u/x.1080p.vp9.webm', 'https://u/x.ogv']);
    expect(wikiVideoStream([], 'https://u/x.ogv', 'application/ogg')).toEqual({ url: 'https://u/x.ogv', type: 'video/ogg', alts: [] });
    expect(wikiVideoStream([], undefined, undefined)).toBeNull();
  });
  it('Commons clips indexed before alternatives gain their VP9 copies; the .mov says its codec', () => {
    const base = 'https://upload.wikimedia.org/wikipedia/commons/transcoded/0/01/X.webm/X.webm';
    const l = wikiLegacyStreams(`${base}.360p.mpeg4.mov`)!;
    expect(l.type).toMatch(/mp4v/);
    expect(l.alts.map((a) => a.url)).toEqual([`${base}.480p.vp9.webm`, `${base}.240p.vp9.webm`]);
    expect(wikiLegacyStreams('https://example.org/x.mov')).toBeNull();
  });
  it('NASA: the medium mp4, over https', () => {
    expect(nasaClip(['http://a/x~orig.mp4', 'http://a/x.vtt', 'http://a/x~medium.mp4', 'http://a/x~thumb.jpg'])).toBe('https://a/x~medium.mp4');
    expect(nasaClip(['http://a/x.srt'])).toBeNull();
  });
  it('Internet Archive: the H.264 derivative with its length', () => {
    expect(
      archiveClip([
        { name: 'film.mpg', format: 'MPEG1', length: '1860.1' },
        { name: 'film.mp4', format: 'h.264', length: '1860.56', width: '640', height: '480' },
        { name: 'film.thumbs/f_000001.jpg', format: 'Thumbnail' },
        { name: 'film.ogv', format: 'Ogg Video' },
      ]),
    ).toEqual({ name: 'film.mp4', type: 'video/mp4', seconds: 1861, width: 640, height: 480, others: [{ name: 'film.ogv', type: 'video/ogg', height: undefined }] });
    expect(archiveClip([{ name: 'a.ogv', length: '1:02' }])).toMatchObject({ type: 'video/ogg', seconds: 62 });
    expect(archiveClip([{ name: 'a.jpg' }])).toBeNull();
  });
  it('stock clips: a ≤720p mp4 with its poster', () => {
    const [p] = pexelsVideoItems(
      [{ id: 1, image: 'https://images.pexels.com/v/1.jpg', duration: 12, video_files: [{ link: 'https://p/4k.mp4', file_type: 'video/mp4', width: 3840, height: 2160 }, { link: 'https://p/hd.mp4', file_type: 'video/mp4', width: 1280, height: 720 }] }],
      'sea',
    );
    expect(p).toMatchObject({ media: 'video', streamUrl: 'https://p/hd.mp4', thumbUrl: 'https://images.pexels.com/v/1.jpg', duration: 12 });
    const [x] = pixabayVideoItems([{ id: 2, tags: 'sea, wave', videos: { large: undefined, medium: { url: 'https://cdn.pixabay.com/m.mp4', width: 1280, height: 720, thumbnail: 'https://cdn.pixabay.com/m.jpg' }, small: undefined, tiny: undefined } }], 'sea');
    expect(x).toMatchObject({ media: 'video', streamUrl: 'https://cdn.pixabay.com/m.mp4', thumbUrl: 'https://cdn.pixabay.com/m.jpg' });
  });
  it('mimeOf knows the playable kinds', () => {
    expect(['a.MP4', 'b.webm?x=1', 'c.ogv', 'd.m3u8', 'e.gif', 'f.jpg'].map(mimeOf)).toEqual(['video/mp4', 'video/webm', 'video/ogg', 'application/vnd.apple.mpegurl', 'image/gif', undefined]);
  });
});
