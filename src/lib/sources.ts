import type { SourceId, WebSourceId } from '../types';

export const SOURCE_ORDER: WebSourceId[] = [
  'openchan',
  'arena',
  'bluesky',
  'mastodon',
  'pixelfed',
  'lemmy',
  'misskey',
  'wellcome',
  'polyhaven',
  'openverse',
  'wikimedia',
  'europeana',
  'wallhaven',
  'flickr',
  'cleveland',
  'met',
  'nasa',
  'openlibrary',
  'tvmaze',
  'deezer',
  'podcasts',
  'artic',
  'vam',
  'archive',
  'danbooru',
  'itunes',
  'pexels',
  'unsplash',
  'pixabay',
  'giphy',
  'tmdb',
];

export const SOURCE_META: Record<
  SourceId,
  { label: string; short: string; tint: string; blurb: string }
> = {
  mastodon: { label: 'Mastodon', short: 'Mastodon', tint: '#6364ff', blurb: 'Public hashtag timelines (ActivityPub).' },
  pixelfed: { label: 'Pixelfed', short: 'Pixelfed', tint: '#f72ba1', blurb: 'Federated photo sharing.' },
  lemmy: { label: 'Lemmy', short: 'Lemmy', tint: '#14854f', blurb: 'Image posts from federated forums.' },
  misskey: { label: 'Misskey', short: 'Misskey', tint: '#86b300', blurb: 'Hashtag search on Misskey.io.' },
  bluesky: { label: 'Bluesky', short: 'Bluesky', tint: '#1185fe', blurb: 'Image posts from Bluesky public search.' },
  arena: { label: 'Are.na', short: 'Are.na', tint: '#7a7a7a', blurb: 'Curated public Are.na design channels.' },
  wellcome: { label: 'Wellcome Collection', short: 'Wellcome', tint: '#ffce3c', blurb: 'Medical history, botany and prints, mostly public domain.' },
  polyhaven: { label: 'Poly Haven', short: 'Poly Haven', tint: '#be6cff', blurb: 'CC0 textures, HDRIs and 3D models.' },
  openchan: {
    label: 'OpenChan boards',
    short: 'OpenChan',
    tint: '#ff5a2c',
    blurb: 'Images posted to OpenChan\'s own anonymous boards.',
  },
  openverse: {
    label: 'Openverse',
    short: 'Openverse',
    tint: '#5ee2a0',
    blurb: 'CC-licensed photos, art and media from across the open web. Mature results only in 18+ mode.',
  },
  wikimedia: {
    label: 'Wikimedia Commons',
    short: 'Wikimedia',
    tint: '#8fb8ff',
    blurb: 'Photographs, archival scans and diagrams from the Commons.',
  },
  europeana: {
    label: 'Europeana',
    short: 'Europeana',
    tint: '#f0b86e',
    blurb: 'Open-licence photographs, posters and objects from European museums and archives.',
  },
  wallhaven: {
    label: 'Wallhaven',
    short: 'Wallhaven',
    tint: '#f686bd',
    blurb: 'Digital art, illustration and wallpapers. SFW by default; 18+ unlock needs WALLHAVEN_API_KEY.',
  },
  flickr: {
    label: 'Flickr Live',
    short: 'Flickr',
    tint: '#69a8ff',
    blurb: 'Fresh public uploads straight from the Flickr photo feed.',
  },
  cleveland: {
    label: 'Cleveland Museum of Art',
    short: 'Cleveland',
    tint: '#f4c152',
    blurb: 'Open-access CC0 artworks, prints and objects.',
  },
  met: {
    label: 'The Met',
    short: 'The Met',
    tint: '#f58d7c',
    blurb: 'Open-access art and artifacts from the Metropolitan Museum.',
  },
  openi: {
    label: 'Open-i (medicine)',
    short: 'Open-i',
    tint: '#6fc3b2',
    blurb: 'Clinical photographs and X-rays from open-access medical papers.',
  },
  nasa: {
    label: 'NASA',
    short: 'NASA',
    tint: '#9aa5ff',
    blurb: 'Space, Earth science and mission imagery from NASA.',
  },
  openlibrary: {
    label: 'Book Covers',
    short: 'Book Covers',
    tint: '#c9a0f5',
    blurb: 'Vintage and modern book covers from the Open Library.',
  },
  tvmaze: {
    label: 'TVMaze',
    short: 'TVMaze',
    tint: '#7dd3fc',
    blurb: 'TV series posters and key art — crime shows, dramas and more.',
  },
  deezer: {
    label: 'Album Covers',
    short: 'Albums',
    tint: '#e879f9',
    blurb: 'Record sleeves and album artwork via Deezer.',
  },
  podcasts: {
    label: 'Podcast Art',
    short: 'Podcasts',
    tint: '#a78bfa',
    blurb: 'Cover art from podcasts via Apple Podcasts.',
  },
  artic: {
    label: 'Art Institute of Chicago',
    short: 'Art Inst.',
    tint: '#f97316',
    blurb: '133k artworks from the Art Institute of Chicago — paintings, prints, photography and design.',
  },
  vam: {
    label: 'V&A Collections',
    short: 'V&A',
    tint: '#a3e635',
    blurb: 'The Victoria and Albert Museum — design, fashion, posters, illustration, ceramics and photography.',
  },
  archive: {
    label: 'Internet Archive',
    short: 'Archive',
    tint: '#facc15',
    blurb: 'Deep historical images, scanned books, archives, lithographs and vernacular photography.',
  },
  danbooru: {
    label: 'Danbooru',
    short: 'Danbooru',
    tint: '#f472b6',
    blurb: 'Millions of tagged illustrations and anime art — SFW by default, 18+ optional.',
  },
  itunes: {
    label: 'Apple Music Art',
    short: 'Apple Music',
    tint: '#fb7185',
    blurb: 'Album covers and record artwork via the iTunes catalogue.',
  },
  pexels: {
    label: 'Pexels',
    short: 'Pexels',
    tint: '#34d399',
    blurb: 'Free stock photography — add PEXELS_API_KEY to enable.',
  },
  unsplash: {
    label: 'Unsplash',
    short: 'Unsplash',
    tint: '#cbd5e1',
    blurb: 'Community photography — add UNSPLASH_ACCESS_KEY to enable.',
  },
  pixabay: {
    label: 'Pixabay',
    short: 'Pixabay',
    tint: '#4ade80',
    blurb: 'Free photos and illustrations — add PIXABAY_API_KEY to enable.',
  },
  giphy: {
    label: 'GIPHY',
    short: 'GIPHY',
    tint: '#22d3ee',
    blurb: 'GIFs and stickers — add GIPHY_API_KEY to enable. Mature rating in 18+ mode.',
  },
  tmdb: {
    label: 'TMDB',
    short: 'TMDB',
    tint: '#fb7185',
    blurb: 'Movie posters and backdrops — add TMDB_API_KEY to enable. Adult titles in 18+ mode.',
  },
  web: {
    label: 'Web crawl',
    short: 'Web crawl',
    tint: '#fbbf24',
    blurb: 'Images pulled directly from arbitrary websites and adult sites by the web crawler.',
  },
  upload: {
    label: 'Upload',
    short: 'Upload',
    tint: '#ff7a52',
    blurb: 'Images you added yourself — stored locally in your browser.',
  },
};

export function sourceLabel(source: SourceId): string {
  return SOURCE_META[source]?.label ?? 'Source';
}

export function sourceShort(source: SourceId): string {
  return SOURCE_META[source]?.short ?? 'Source';
}

export function sourceTint(source: SourceId): string {
  return SOURCE_META[source]?.tint ?? '#a8a29e';
}
