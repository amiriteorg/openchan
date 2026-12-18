import { imageKey, stripTracking } from '../src/lib/dedupe.ts';
const same: [string, string, string][] = [
  ['wikimedia thumb vs original', 'https://upload.wikimedia.org/wikipedia/commons/thumb/a/a8/Tour_Eiffel.jpg/800px-Tour_Eiffel.jpg', 'https://upload.wikimedia.org/wikipedia/commons/a/a8/Tour_Eiffel.jpg?utm_source=commons.wikimedia.org'],
  ['our proxy wrapper', '/api/img?url=https%3A%2F%2Fupload.wikimedia.org%2Fwikipedia%2Fcommons%2Fa%2Fa8%2FTour_Eiffel.jpg&w=480', 'https://upload.wikimedia.org/wikipedia/commons/a/a8/Tour_Eiffel.jpg'],
  ['IIIF sizes', 'https://iiif.wellcomecollection.org/image/L0016049/full/640,/0/default.jpg', 'https://iiif.wellcomecollection.org/image/L0016049/full/1600,/0/default.jpg'],
  ['mastodon small/original', 'https://files.mastodon.social/media_attachments/files/117/804/403/789/955/297/small/5215b9fd3a1a8ded.png', 'https://files.mastodon.social/media_attachments/files/117/804/403/789/955/297/original/5215b9fd3a1a8ded.png'],
  ['bluesky thumb/full', 'https://cdn.bsky.app/img/feed_thumbnail/plain/did:plc:abc/bafkreie5imrb@jpeg', 'https://cdn.bsky.app/img/feed_fullsize/plain/did:plc:abc/bafkreie5imrb@jpeg'],
  ['misskey proxy → origin', 'https://proxy.misskeyusercontent.jp/image/files.zirk.us%2Fmedia_attachments%2Ffiles%2F117%2F804%2F545%2F091%2F644%2F919%2Foriginal%2F4a72d9b452c1ddf9.jpg?', 'https://files.zirk.us/media_attachments/files/117/804/545/091/644/919/original/4a72d9b452c1ddf9.jpg'],
  ['lemmy image_proxy', 'https://lemmy.ml/api/v3/image_proxy?url=https%3A%2F%2Fslrpnk.net%2Fpictrs%2Fimage%2F05219eae.png%3Fthumbnail%3D1500%26format%3Dwebp', 'https://slrpnk.net/pictrs/image/05219eae.png'],
  ['flickr sizes', 'https://live.staticflickr.com/65535/53812345678_abcdef1234_b.jpg', 'https://live.staticflickr.com/65535/53812345678_abcdef1234_z.jpg'],
  ['wallhaven thumb/full', 'https://th.wallhaven.cc/small/xk/xk1abc.jpg', 'https://w.wallhaven.cc/full/xk/wallhaven-xk1abc.jpg'],
  ['wordpress size suffix', 'https://example.com/wp-content/uploads/2024/05/poster-800x600.jpg', 'https://example.com/wp-content/uploads/2024/05/poster.jpg?w=1200'],
  ['chan thumb/file', '/file/thumb/dad0f6f01eeb3eed52ca09f30a1aa11a8c4ca19424bc2bac5c1e9e3f4e7d1a22.webp', '/file/dad0f6f01eeb3eed52ca09f30a1aa11a8c4ca19424bc2bac5c1e9e3f4e7d1a22.jpg'],
  ['polyhaven thumb/primary', 'https://cdn.polyhaven.com/asset_img/thumbs/aerial_asphalt_01.png?width=640&height=640', 'https://cdn.polyhaven.com/asset_img/primary/aerial_asphalt_01.png?height=1200'],
];
const different: [string, string, string][] = [
  ['different wikimedia files', 'https://upload.wikimedia.org/wikipedia/commons/a/a8/A.jpg', 'https://upload.wikimedia.org/wikipedia/commons/b/b1/B.jpg'],
  ['query id param kept', 'https://cdn.example.com/img?id=1', 'https://cdn.example.com/img?id=2'],
  ['different mastodon media', 'https://files.mastodon.social/media_attachments/files/1/original/aaa.png', 'https://files.mastodon.social/media_attachments/files/2/original/bbb.png'],
];
let fail = 0;
for (const [n, a, b] of same) { const ok = imageKey(a) === imageKey(b); if (!ok) fail++; console.log(ok ? 'PASS' : 'FAIL', 'same     ', n, ok ? '' : `${imageKey(a)} vs ${imageKey(b)}`); }
for (const [n, a, b] of different) { const ok = imageKey(a) !== imageKey(b); if (!ok) fail++; console.log(ok ? 'PASS' : 'FAIL', 'different', n); }
const st = stripTracking('https://x.org/a.jpg?utm_source=y&id=3&fbclid=z'); console.log(st === 'https://x.org/a.jpg?id=3' ? 'PASS' : 'FAIL', 'stripTracking', st);
process.exit(fail ? 1 : 0);
