/**
 * The image variants the app asks /api/img for, shared by the web app (which
 * requests them) and the server (which pre-caches exactly those, so a tile's
 * first request is already a cache hit).
 */

/** Sources whose images live on arbitrary hosts (fediverse instances, crawled sites). */
// sources whose pictures come from many hosts (instances) or hosts outside proxy.ts's list
export const ANY_HOST_SOURCES = new Set([
  'web', 'mastodon', 'pixelfed', 'lemmy', 'misskey',
  'fourchan', 'peertube', 'inaturalist', 'yandere', 'konachan', 'safebooru', 'e621', 'coub',
  'mia', 'digitalnz', 'wikiart', 'sketchfab', 'artstation', 'derpibooru', 'furbooru', 'xbooru',
  'gelbooru', 'rule34', 'redgifs', 'desuarchive', 'scryfall', 'deviantart', 'rumsey', 'nga',
]);

/** Grid tiles: 360 for 1x screens, 720 for phones and retina screens (most visits). */
export const GRID_WIDTHS = [360, 720] as const;
export const GRID_WIDTH = 720;
/** Viewer. */
export const FULL_WIDTH = 1600;

interface GridSource {
  source: string;
  thumbUrl?: string;
  fullUrl?: string;
  originalUrl?: string;
}

/**
 * Openverse's own thumbnail endpoint throttles a busy server to nothing (429s,
 * even for signing in). Its pictures mostly live on Flickr and Wikimedia,
 * which serve their files freely: draw those from the file itself.
 */
const OPEN_FILE_HOST = /^(live|farm\d+)\.staticflickr\.com$|^upload\.wikimedia\.org$/;
function direct(it: GridSource): string | undefined {
  // Poly Haven's panorama thumbnails carry its calibration spheres; the plain picture is beside them
  const pano = it.source === 'polyhaven' && /^https:\/\/cdn\.polyhaven\.com\/asset_img\/thumbs\/([\w-]+)\.png\?width=640&height=320$/.exec(it.thumbUrl ?? '');
  if (pano) return `https://cdn.polyhaven.com/asset_img/primary/${pano[1]}.png?height=720`;
  if (it.source !== 'openverse' || !it.originalUrl) return undefined;
  try {
    return OPEN_FILE_HOST.test(new URL(it.originalUrl).hostname) ? it.originalUrl : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Internet Archive files are usually the camera or scanner original (5–8 MB,
 * 4000–6000 px): fetching one to draw a tile took 10–30 s and often timed out.
 * Archive.org's IIIF server hands out a resized copy of the same file in a few
 * seconds. `!w,h` fits inside the box and never upscales.
 */
const IA_FILE = /^https:\/\/archive\.org\/download\/([^/?#]+)\/([^?#]+\.(?:jpe?g|png|gif|tiff?|webp|jp2|bmp))$/i;
export function archiveResized(url: string, w: number): string {
  const m = IA_FILE.exec(url);
  if (!m) return url;
  return `https://iiif.archive.org/image/iiif/3/${m[1]}%2F${m[2].split('/').join('%2F')}/full/!${w},${w * 4}/0/default.jpg`;
}

/** The remote URL a grid tile is drawn from, and whether it needs the any-host proxy mode. */
export function gridOrigin(it: GridSource): { url: string; any: boolean } {
  return { url: archiveResized(direct(it) || it.thumbUrl || it.fullUrl || '', GRID_WIDTH), any: ANY_HOST_SOURCES.has(it.source) };
}

/** The viewer's remote URL. */
export function fullOrigin(it: GridSource): { url: string; any: boolean } {
  return { url: archiveResized(direct(it) || it.fullUrl || it.thumbUrl || '', FULL_WIDTH), any: ANY_HOST_SOURCES.has(it.source) };
}

/** The untouched file, for downloads. */
export function originalOrigin(it: GridSource): { url: string; any: boolean } {
  return { url: it.originalUrl || it.fullUrl || it.thumbUrl || '', any: ANY_HOST_SOURCES.has(it.source) };
}

export const proxyPath = (url: string, w?: number, any = false) =>
  `/api/img?url=${encodeURIComponent(url)}${any ? '&any=1' : ''}${w ? `&w=${w}` : ''}`;
