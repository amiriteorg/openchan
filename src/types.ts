export type WebSourceId =
  | 'openchan'
  | 'bluesky'
  | 'mastodon'
  | 'pixelfed'
  | 'lemmy'
  | 'misskey'
  | 'arena'
  | 'wellcome'
  | 'openi'
  | 'polyhaven'
  | 'openverse'
  | 'wikimedia'
  | 'europeana'
  | 'wallhaven'
  | 'flickr'
  | 'cleveland'
  | 'met'
  | 'nasa'
  | 'openlibrary'
  | 'tvmaze'
  | 'deezer'
  | 'podcasts'
  | 'artic'
  | 'vam'
  | 'archive'
  | 'danbooru'
  | 'itunes'
  | 'pexels'
  | 'unsplash'
  | 'pixabay'
  | 'giphy'
  | 'tmdb'
  | 'fourchan'
  | 'peertube'
  | 'inaturalist'
  | 'yandere'
  | 'konachan'
  | 'safebooru'
  | 'e621'
  | 'coub'
  | 'mia'
  | 'digitalnz'
  | 'wikiart'
  | 'sketchfab'
  | 'artstation'
  | 'derpibooru'
  | 'furbooru'
  | 'xbooru'
  | 'gelbooru'
  | 'rule34'
  | 'redgifs'
  | 'desuarchive'
  | 'smithsonian'
  | 'scryfall'
  | 'deviantart'
  | 'rumsey'
  | 'nga';

export type SourceId = WebSourceId | 'upload' | 'web';

/** Normalized image returned by the federated search API. */
export interface WebImage {
  id: string;
  source: SourceId;
  sourceName: string;
  via?: string;
  nativeId: string;
  title: string;
  creator?: string;
  date?: string;
  license: string;
  licenseUrl?: string;
  pageUrl: string;
  /** Medium-size image used in grids and on boards (routed through /api/img). */
  thumbUrl: string;
  /** Larger image used in the lightbox. */
  fullUrl: string;
  /** Original file URL at the source (not necessarily hotlinkable). */
  originalUrl?: string;
  width?: number;
  height?: number;
  description?: string;
  tags: string[];
  palette?: string[];
  sourceQuery?: string;
  /** True when the source marks this item as mature / 18+. */
  mature?: boolean;
  /** A poster's or labeller's warning (violence, death, politics…): shown blurred, tap to view. */
  warning?: string;
  /** The warning came from openchan's own reading of the words (src/lib/contentTags.ts), not from the poster or a labeller. */
  warnedByWords?: boolean;
  /** True when the item was served from (or saved into) the local index. */
  indexed?: boolean;
  /** Page URL to send as Referer when relaying arbitrary web-crawled images. */
  referer?: string;
  /** AI-generation verdict attached at search time ('ai' = strong evidence) */
  ai?: 'ai' | 'likely' | 'camera' | 'unknown';
  /**
   * Moving pictures. 'gif' = an animated picture or short silent loop (plays muted, looped,
   * shown to everyone); 'video' = a clip, shown only when the viewer turned Videos on.
   * thumbUrl / fullUrl stay a still poster frame for the grid.
   */
  media?: 'gif' | 'video';
  /** the playable file at the source (mp4, webm, ogv, mov, .gif, an HLS .m3u8 playlist…); streamed through /api/stream, never stored */
  streamUrl?: string;
  /** its MIME type when known: 'video/mp4', 'video/webm', 'image/gif', 'application/vnd.apple.mpegurl'… */
  streamType?: string;
  /** height of that file in pixels, when known (labels it in the player's quality menu) */
  streamHeight?: number;
  /**
   * Other copies of the same clip, best first: other sizes, other formats (VP9 WebM, an
   * HLS playlist, the original upload). The player tries the ones the browser can open
   * and moves to the next if one fails; its quality menu switches between them.
   */
  streamAlts?: StreamAlt[];
  /** length in seconds, when the source says */
  duration?: number;
}

export type ColorFamily =
  | 'red'
  | 'orange'
  | 'yellow'
  | 'green'
  | 'teal'
  | 'blue'
  | 'purple'
  | 'pink'
  | 'neutral';

export interface Analysis {
  palette: string[];
  dominant: string;
  family: ColorFamily;
  hue: number;
  lightness: number;
  saturation: number;
  contrast: number;
  tags: string[];
  aspect?: number;
}

export interface SavedImage extends WebImage {
  savedAt: number;
  customTags: string[];
  autoTags: string[];
  uploaded?: boolean;
}

export type BoardKind = 'moodboard' | 'storyboard' | 'imageboard';

export interface ItemBase {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  rotation: number;
  z: number;
}

export interface ImageItem extends ItemBase {
  kind: 'image';
  imageId: string;
  fit: 'cover' | 'contain';
  radius: number;
  caption?: string;
}

export interface NoteItem extends ItemBase {
  kind: 'note';
  text: string;
  color: string;
}

export interface TextItem extends ItemBase {
  kind: 'text';
  text: string;
  size: number;
  color: string;
  font: 'serif' | 'sans' | 'mono';
  weight: 400 | 500 | 600;
  align: 'left' | 'center' | 'right';
}

export interface SwatchItem extends ItemBase {
  kind: 'swatch';
  colors: string[];
  showHex: boolean;
  layout: 'row' | 'stack' | 'grid';
}

export interface FrameItem extends ItemBase {
  kind: 'frame';
  title: string;
  color: string;
}

export type CanvasItem = ImageItem | NoteItem | TextItem | SwatchItem | FrameItem;

export interface Connector {
  id: string;
  from: string;
  to: string;
  label?: string;
  style: 'arrow' | 'line' | 'dashed';
  color: string;
}

export type AspectId = '16:9' | '2.39:1' | '3:2' | '4:3' | '1:1' | '9:16';

export interface Shot {
  id: string;
  imageId?: string;
  title: string;
  action: string;
  camera: string;
  duration: number;
}

export interface Board {
  id: string;
  kind: BoardKind;
  name: string;
  description: string;
  createdAt: number;
  updatedAt: number;
  /** imageboard: ordered image ids */
  imageIds: string[];
  /** moodboard: freeform canvas items */
  items: CanvasItem[];
  /** moodboard: connectors between items */
  connectors: Connector[];
  /** moodboard: background preset id */
  bg: string;
  /** storyboard: ordered frames */
  shots: Shot[];
  /** storyboard: frame aspect ratio */
  aspect: AspectId;
  /** imageboard: column count */
  columns: number;
  viewport?: { x: number; y: number; scale: number };
}

export interface WorkspaceState {
  boards: Board[];
  images: Record<string, SavedImage>;
  recentSearches: string[];
  settings: {
    sidebarCollapsed?: boolean;
    showMetaOnCards?: boolean;
    /** How grid cards fit their image: crop to the tile, or show the whole image. */
    cardFit?: 'cover' | 'contain';
    /** 18+ opt-in: allows mature-rated results from sources that support a rating flag. */
    matureEnabled?: boolean;
  };
}

export interface SourceStat {
  id: WebSourceId;
  label: string;
  count: number;
  total?: number;
  ms: number;
  error?: string;
  indexed?: boolean;
}

export interface SearchResponse {
  /** for like:<id> queries, the words the match was made on */
  terms?: string[];
  query: string;
  page: number;
  /** creative topic the query was routed to, if any */
  topic?: string;
  /** how many candidates the relevance/quality gate removed, by reason */
  filtered?: Record<string, number>;
  results: WebImage[];
  sources: SourceStat[];
  indexedCount?: number;
  mature?: boolean;
  /** tags that recur across the results: one tap narrows the search */
  related?: { label: string; q: string }[];
  /** like:<id> pages: the picture they start from */
  origin?: WebImage;
  /** false for the quick index half of a page (`fast=1`): the full page is still coming */
  complete?: boolean;
  /** parts of it were still on their way when it was sent */
  partial?: boolean;
  /** "more like this" has nothing further */
  end?: boolean;
}

export interface SourceInfo {
  id: WebSourceId;
  label: string;
  blurb: string;
  homepage: string;
  /** False when the source needs an API key that isn't configured. */
  enabled?: boolean;
  /** True when the source can return mature results under the 18+ flag. */
  matureCapable?: boolean;
  /** Env var name when the source needs a key. */
  requiresKey?: string;
  /** True when the source is available now, but only with the optional key. */
  keyConfigured?: boolean;
}

/* ------------------------------------------------------------------ */
/* Local index + crawler                                               */
/* ------------------------------------------------------------------ */

export type ChannelCategory =
  | 'design'
  | 'dark'
  | 'fun'
  | 'crime'
  | 'raw'
  | 'nature'
  | 'art'
  | 'fashion'
  | 'science'
  | 'places'
  | 'taste'
  | 'sport';

export interface ChannelDef {
  id: string;
  category: ChannelCategory;
  title: string;
  query: string;
  blurb: string;
}

/** Measured by the server-side quality probe (server/quality.ts). */
export interface ImageQuality {
  width: number;
  height: number;
  bytes: number;
  format: string;
  /** bits per pixel of the original file (compression proxy) */
  bpp: number;
  /** variance of the Laplacian on a ≤512 px copy (higher = sharper) */
  sharpness: number;
  colorfulness: number;
  brightness: number;
  graphic: boolean;
  hasAlpha: boolean;
  /** 64-bit difference hash, hex */
  dhash: string;
  dominant: string;
  /** 0–100 */
  score: number;
  tier: 'excellent' | 'good' | 'fair' | 'poor';
  tags: string[];
  /** AI-generation evidence found in the file itself (see src/lib/ai.ts) */
  ai?: { verdict: 'ai' | 'likely' | 'camera' | 'unknown'; signals: string[] };
  /** how it looks (server/look.ts): a = appeal, about 2–8; j = how sure it's a text page, chart, logo or screenshot, 0–1 */
  look?: { a: number; j: number };
  at: number;
}

export interface IndexedImage extends WebImage {
  indexedAt: number;
  queries: string[];
  mature?: boolean;
  quality?: ImageQuality;
  /** set when the probe failed (unreachable / not an image); retried later */
  probeFailedAt?: number;
  /** id of a better near-duplicate; hidden from search */
  dupeOf?: string;
}

export interface IndexStats {
  total: number;
  mature: number;
  queries: number;
  channelsCrawled: number;
  lastIndexedAt: number | null;
  sizeBytes: number;
  bySource: { id: SourceId; label: string; count: number }[];
  topTags: { tag: string; count: number }[];
  quality?: { probed: number; pending: number; failed: number; dupes: number; tiers: Record<string, number> };
}

export type CrawlLogLevel = 'info' | 'ok' | 'warn' | 'error';

export interface CrawlLogEntry {
  at: number;
  text: string;
  level: CrawlLogLevel;
}

export interface CrawlState {
  running: boolean;
  totalJobs: number;
  doneJobs: number;
  current: string | null;
  startedAt: number | null;
  finishedAt: number | null;
  found: number;
  added: number;
  errors: number;
  mature: boolean;
  pages: number;
  log: CrawlLogEntry[];
}

export interface IndexStatusResponse {
  stats: IndexStats;
  crawl: CrawlState;
  webCrawl: WebCrawlState;
  queries: { query: string; count: number; pages: number; at: number }[];
  configured: { env: string; label: string; configured: boolean }[];
}

/* ------------------------------------------------------------------ */
/* Indiscriminate web crawler (arbitrary sites + adult sites)          */
/* ------------------------------------------------------------------ */

export interface WebCrawlOptions {
  /** Seed URLs — any http(s) pages or direct image URLs. */
  seeds: string[];
  /** Maximum pages fetched across all seeds (1–5000). */
  maxPages?: number;
  /** How many link hops to follow from each seed (0–8). */
  maxDepth?: number;
  /** Maximum new images added to the index in one run (up to 20000). */
  maxImages?: number;
  /** Parallel crawl lanes (1–8, default 4). Each lane respects per-host delays. */
  workers?: number;
  /** Follow links only within the seed’s site (default true). */
  sameSite?: boolean;
  /** Tag every discovered image as 18+ mature. */
  mature?: boolean;
  /** Obey robots.txt (default true). */
  respectRobots?: boolean;
}

export interface WebCrawlState {
  running: boolean;
  totalSeeds: number;
  pagesVisited: number;
  maxPages: number;
  maxDepth: number;
  maxImages: number;
  imagesFound: number;
  added: number;
  errors: number;
  mature: boolean;
  current: string | null;
  queueLength: number;
  startedAt: number | null;
  finishedAt: number | null;
  log: CrawlLogEntry[];
}

export interface IndexSearchResponse {
  items: IndexedImage[];
  total: number;
}

export interface IndexStartPayload {
  channels?: string[];
  queries?: string[];
  pages?: number;
  mature?: boolean;
  sources?: WebSourceId[];
}

/* ------------------------------------------------------------------ */
/* Public anonymous boards                                             */
/* ------------------------------------------------------------------ */

export interface PublicBoard {
  id: string;
  title: string;
  blurb: string;
  rules: string;
  nsfw: boolean;
  createdAt: number;
  threadCount?: number;
  postCount?: number;
  lastActivityAt?: number;
}

export interface PublicPost {
  id: string;
  boardId: string;
  /** null for a thread opener, otherwise the opener's post id. */
  threadId: string | null;
  name?: string;
  subject?: string;
  body: string;
  imageUrl?: string;
  thumbUrl?: string;
  width?: number;
  height?: number;
  /** Display-only tripcode hash; the secret is never stored. */
  tripcode?: string;
  createdAt: number;
  bumpedAt: number;
  mature?: boolean;
  collapsed?: boolean;
  removed?: boolean;
  removedReason?: string;
  flagCount?: number;
}

export interface PublicThread extends PublicPost {
  replies: PublicPost[];
  replyCount: number;
  imageCount: number;
}

export interface ModLogEntry {
  id: string;
  boardId: string;
  threadId: string | null;
  postId: string;
  action: 'remove' | 'restore' | 'collapse';
  reason: string;
  createdAt: number;
}

export interface PublicBoardCatalog {
  board: PublicBoard;
  threads: PublicThread[];
  modLog: ModLogEntry[];
}

export interface PublicBoardSummary extends PublicBoard {
  threadCount: number;
  postCount: number;
  lastActivityAt: number;
}

export interface StreamAlt {
  url: string;
  /** MIME type, codecs included when known ('video/webm; codecs="vp9, opus"') */
  type: string;
  height?: number;
}
