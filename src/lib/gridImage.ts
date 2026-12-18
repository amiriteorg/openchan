/**
 * The image variants the app asks /api/img for, shared by the web app (which
 * requests them) and the server (which pre-caches exactly those, so a tile's
 * first request is already a cache hit).
 */

/** Sources whose images live on arbitrary hosts (fediverse instances, crawled sites). */
export const ANY_HOST_SOURCES = new Set(['web', 'mastodon', 'pixelfed', 'lemmy', 'misskey']);

/** Grid tiles: 360 for 1x screens, 720 for phones and retina screens (most visits). */
export const GRID_WIDTHS = [360, 720] as const;
export const GRID_WIDTH = 720;
/** Viewer. */
export const FULL_WIDTH = 1600;

interface GridSource {
  source: string;
  thumbUrl?: string;
  fullUrl?: string;
}

/** The remote URL a grid tile is drawn from, and whether it needs the any-host proxy mode. */
export function gridOrigin(it: GridSource): { url: string; any: boolean } {
  return { url: it.thumbUrl || it.fullUrl || '', any: ANY_HOST_SOURCES.has(it.source) };
}

/** The viewer's remote URL. */
export function fullOrigin(it: GridSource): { url: string; any: boolean } {
  return { url: it.fullUrl || it.thumbUrl || '', any: ANY_HOST_SOURCES.has(it.source) };
}

export const proxyPath = (url: string, w: number, any = false) =>
  `/api/img?url=${encodeURIComponent(url)}${any ? '&any=1' : ''}&w=${w}`;
