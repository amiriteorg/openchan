/**
 * Creative topic taxonomy + text classifier, shared by the server (routing,
 * relevance filtering, index tags) and the web app (tags in the viewer).
 *
 * A topic profile says which words mean the topic, which hashtags and Are.na
 * channels carry it, which sources are worth asking, and which words mean a
 * false friend ("web" in "spider web", "poster" in "poster child").
 */

export type TopicId =
  | 'web design' | 'ui' | 'typography' | 'posters' | 'branding' | 'packaging' | 'fashion' | 'streetwear'
  | 'interiors' | 'architecture' | 'illustration' | 'photography' | '3d' | 'textures' | 'color' | 'art'
  | 'film' | 'nature' | 'space' | 'vintage' | 'dark' | 'documentary';

export interface Topic {
  id: TopicId;
  /** words/phrases that mean this topic (lowercase; matched on word boundaries) */
  terms: string[];
  /** words that make a match a false friend */
  negative?: string[];
  /** fediverse / Bluesky hashtags (without #) */
  tags: string[];
  /** Are.na public channels */
  arena?: string[];
  /** extra Mastodon instances with good coverage of this topic */
  instances?: string[];
  /** sources worth asking for this topic */
  sources: string[];
  /** query sent to keyword-search sources (museums, Wikimedia, Flickr…) */
  query?: string;
  /** for broad visual topics, a result can't be judged from text alone */
  visual?: boolean;
  /** everyday words that hint at the topic but don't make it ("bottle" for packaging): half weight */
  broad?: string[];
  /** a design discipline: being on topic outweighs how big or sharp a picture is */
  design?: boolean;
  /** words that find this topic's pictures in the index when they aren't tagged yet */
  indexWords?: string;
}

const SOCIAL = ['mastodon', 'pixelfed', 'bluesky', 'misskey', 'lemmy'];
const MUSEUMS = ['met', 'cleveland', 'artic', 'vam', 'europeana', 'wellcome'];

export const TOPICS: Topic[] = [
  {
    id: 'web design',
    design: true,
    terms: ['web design', 'webdesign', 'website', 'web site', 'landing page', 'homepage', 'home page', 'web page', 'webpage', 'web layout', 'responsive design', 'site design', 'web ui', 'portfolio site', 'hero section', 'css', 'html', 'web app', 'web interface', 'frontend', 'front end', 'navbar'],
    negative: ['spider', 'cobweb', 'webcomic', 'web comic', 'web series', 'seo', 'marketing agency', 'digital marketing'],
    tags: ['webdesign', 'websitedesign', 'uidesign', 'landingpage', 'css', 'frontend'],
    arena: ['ui-design'],
    instances: ['typo.social', 'graphics.social'],
    sources: [...SOCIAL, 'arena', 'wikimedia', 'flickr', 'openchan'],
    query: 'website design',
  },
  {
    id: 'ui',
    design: true,
    terms: ['ui', 'user interface', 'interface design', 'ux', 'ui design', 'uidesign', 'app design', 'app ui', 'dashboard', 'design system', 'figma', 'mobile app', 'screen design', 'component', 'icons', 'icon set', 'mockup', 'wireframe'],
    negative: ['ui-ga'],
    tags: ['uidesign', 'ui', 'uxdesign', 'designsystem', 'figma', 'appdesign'],
    arena: ['ui-design'],
    instances: ['graphics.social'],
    sources: [...SOCIAL, 'arena', 'wikimedia', 'flickr', 'openchan'],
    query: 'user interface design',
  },
  {
    id: 'typography',
    design: true,
    terms: ['typography', 'typeface', 'typefaces', 'font', 'fonts', 'lettering', 'letterform', 'letterforms', 'type specimen', 'calligraphy', 'type design', 'typographic', 'glyph', 'glyphs', 'serif', 'sans serif', 'letterpress', 'wordmark', 'hand lettering', 'kerning'],
    negative: ['blood type', 'type 2 diabetes'],
    broad: ['specimen', 'alphabet', 'sign', 'signage'],
    tags: ['typography', 'typedesign', 'lettering', 'fonts', 'calligraphy', 'typeface', 'letterpress'],
    arena: ['typefaces', 'type-specimens', 'swiss-design', 'editorial-design'],
    instances: ['typo.social', 'graphics.social'],
    sources: [...SOCIAL, 'arena', 'vam', 'artic', 'met', 'wikimedia', 'flickr', 'openchan'],
    query: 'typography',
  },
  {
    id: 'posters',
    design: true,
    terms: ['poster', 'posters', 'affiche', 'plakat', 'manifesto', 'gig poster', 'film poster', 'movie poster', 'propaganda', 'broadside', 'placard', 'print design', 'screenprint', 'screen print', 'silkscreen'],
    negative: ['poster child', 'posted', 'poster session'],
    tags: ['posterdesign', 'poster', 'graphicdesign', 'gigposter', 'screenprint'],
    arena: ['posters', 'poster-design', 'swiss-design'],
    instances: ['graphics.social'],
    sources: [...SOCIAL, 'arena', 'vam', 'artic', 'met', 'cleveland', 'europeana', 'wikimedia', 'flickr', 'archive', 'openchan'],
    query: 'poster',
  },
  {
    id: 'branding',
    design: true,
    terms: ['branding', 'brand identity', 'visual identity', 'identity design', 'logo', 'logos', 'logotype', 'logomark', 'wordmark', 'brand guidelines', 'corporate identity', 'rebrand', 'brand design'],
    negative: ['cattle', 'livestock', 'branding iron', 'branded cattle', 'ranch'],
    broad: ['trademark', 'monogram', 'badge', 'emblem'],
    tags: ['branding', 'logodesign', 'brandidentity', 'logo', 'visualidentity'],
    arena: ['logos', 'identity', 'branding', 'exhibition-design'],
    instances: ['graphics.social'],
    sources: [...SOCIAL, 'arena', 'wikimedia', 'flickr', 'openchan'],
    query: 'logo design',
  },
  {
    id: 'packaging',
    design: true,
    terms: ['packaging', 'package design', 'packaging design', 'label design', 'bottle design', 'box design', 'can design', 'matchbox', 'product packaging', 'unboxing'],
    broad: ['label', 'labels', 'bottle', 'wrapper', 'tin', 'carton', 'box', 'jar', 'mockup'],
    tags: ['packagingdesign', 'packaging', 'labeldesign'],
    arena: ['branding'],
    sources: [...SOCIAL, 'arena', 'vam', 'wikimedia', 'flickr', 'archive', 'openchan'],
    query: 'packaging design',
  },
  {
    id: 'fashion',
    design: true,
    terms: ['fashion', 'dress', 'gown', 'couture', 'outfit', 'runway', 'lookbook', 'costume', 'garment', 'textile', 'clothing', 'coat', 'jacket', 'menswear', 'womenswear', 'fashion plate', 'editorial', 'fashion model', 'tailoring', 'kimono'],
    broad: ['hat', 'shoes'],
    tags: ['fashion', 'ootd', 'fashiondesign', 'style', 'lookbook', 'vintagefashion'],
    arena: ['streetwear'],
    instances: ['photog.social'],
    sources: [...SOCIAL, 'arena', 'met', 'vam', 'europeana', 'artic', 'cleveland', 'wikimedia', 'flickr', 'openchan'],
    query: 'fashion',
  },
  {
    id: 'streetwear',
    design: true,
    terms: ['streetwear', 'street style', 'sneakers', 'sneaker', 'hoodie', 'skatewear', 'skateboarding', 'drip', 'workwear', 'graphic tee', 'cargo pants', 'menswear'],
    negative: ['ice skate', 'ice skates', 'figure skating', 'skating rink'],
    broad: ['outfit', 'ootd', 'skate', 'cargo', 'trainers', 'cap'],
    tags: ['streetwear', 'streetstyle', 'sneakers', 'ootd'],
    arena: ['streetwear'],
    sources: [...SOCIAL, 'arena', 'wikimedia', 'flickr', 'openchan'],
    query: 'street style',
  },
  {
    id: 'interiors',
    design: true,
    terms: ['interior', 'interiors', 'interior design', 'living room', 'bedroom', 'kitchen', 'furniture', 'sofa', 'apartment', 'decor', 'period room', 'home decor'],
    negative: ['chat room', 'home page', 'homepage', 'room temperature', 'escape room'],
    broad: ['room', 'chair', 'lamp', 'home', 'table'],
    tags: ['interiordesign', 'interiors', 'homedecor', 'furniture', 'midcenturymodern'],
    arena: ['interior-inspiration', 'architecture'],
    sources: [...SOCIAL, 'arena', 'vam', 'met', 'artic', 'wikimedia', 'flickr', 'openchan'],
    query: 'interior design',
  },
  {
    id: 'architecture',
    design: true,
    terms: ['architecture', 'architectural', 'building', 'buildings', 'facade', 'façade', 'brutalism', 'brutalist', 'modernist', 'house', 'church', 'cathedral', 'bridge', 'skyscraper', 'villa', 'pavilion', 'staircase', 'temple'],
    negative: ['software architecture'],
    broad: ['concrete', 'tower'],
    tags: ['architecture', 'brutalism', 'architecturephotography', 'modernism'],
    arena: ['architecture'],
    instances: ['photog.social'],
    sources: [...SOCIAL, 'arena', 'artic', 'met', 'europeana', 'wikimedia', 'flickr', 'archive', 'openchan'],
    query: 'architecture',
  },
  {
    id: 'illustration',
    terms: ['illustration', 'illustrations', 'illustrated', 'drawing', 'drawings', 'sketch', 'ink', 'watercolor', 'watercolour', 'engraving', 'etching', 'woodcut', 'lithograph', 'comic', 'artwork', 'gouache', 'digital art', 'character design', 'plate'],
    tags: ['illustration', 'drawing', 'sketchbook', 'digitalart', 'inkdrawing', 'mastoart'],
    arena: ['drawings', 'moodboard'],
    instances: ['graphics.social'],
    sources: [...SOCIAL, 'arena', 'vam', 'artic', 'met', 'cleveland', 'wellcome', 'europeana', 'wikimedia', 'openchan'],
    query: 'illustration',
  },
  {
    id: 'photography',
    terms: ['photograph', 'photography', 'photo', 'photos', 'film photography', '35mm', 'portrait', 'landscape', 'street photography', 'analog', 'kodak', 'polaroid', 'gelatin silver', 'albumen', 'daguerreotype', 'black and white'],
    tags: ['photography', 'filmphotography', 'streetphotography', 'analogphotography', '35mm', 'photo'],
    instances: ['photog.social'],
    sources: [...SOCIAL, 'flickr', 'wikimedia', 'artic', 'met', 'cleveland', 'archive', 'openchan'],
    query: 'photography',
    visual: true,
  },
  {
    // the world as it is: press photos, protest, war, work, the street (README, "What it shows")
    id: 'documentary',
    terms: [
      'photojournalism', 'documentary photography', 'documentary', 'press photo', 'press photograph', 'news photo', 'news photograph',
      'reportage', 'protest', 'demonstration', 'demonstrators', 'strike', 'riot', 'march', 'rally', 'police', 'soldiers', 'war',
      'refugees', 'refugee', 'migrants', 'border', 'disaster', 'aftermath', 'ruins', 'poverty', 'workers', 'factory', 'miners',
      'street photography', 'everyday life', 'news', 'election', 'parliament', 'occupation', 'bain news service', 'harris & ewing',
      'world telegram', 'bundesarchiv', 'anefo', 'nationaal archief', 'farm security administration',
    ],
    negative: ['war of the worlds', 'star wars', 'warhammer', 'war thunder', 'march hare'],
    tags: ['photojournalism', 'documentaryphotography', 'streetphotography', 'protest', 'reportage', 'news', 'presse', 'pressphoto'],
    instances: ['photog.social'],
    sources: [...SOCIAL, 'wikimedia', 'europeana', 'archive', 'flickr', 'openverse', 'nasa'],
    query: 'photojournalism',
    indexWords: 'photojournalism reportage protest protesters demonstrators strikers refugees riot rally',
  },
  {
    id: '3d',
    terms: ['3d', 'render', 'rendering', 'blender', 'cgi', 'model', 'sculpt', 'cinema 4d', 'c4d', 'octane', 'low poly', 'lowpoly', 'isometric', 'hdri', 'voxel'],
    tags: ['3d', 'blender', 'b3d', '3dart', 'cgi', 'render'],
    arena: ['3d'],
    instances: ['mastodon.gamedev.place'],
    sources: [...SOCIAL, 'arena', 'polyhaven', 'wikimedia', 'flickr', 'openchan'],
    query: '3d render',
  },
  {
    id: 'textures',
    terms: ['texture', 'textures', 'material', 'materials', 'pattern', 'surface', 'pbr', 'fabric', 'wood', 'stone', 'marble', 'concrete', 'paper', 'grain', 'rust', 'moss', 'bark', 'tile', 'tiles'],
    tags: ['texture', 'textures', 'pattern', 'material'],
    arena: ['materials'],
    sources: ['polyhaven', 'arena', 'wikimedia', 'flickr', ...SOCIAL, 'openchan'],
    query: 'texture',
  },
  {
    id: 'color',
    terms: ['color', 'colour', 'palette', 'gradient', 'colors', 'colours', 'color study', 'hue', 'chromatic', 'monochrome', 'pastel', 'neon'],
    tags: ['color', 'colour', 'palette', 'gradient', 'colorpalette'],
    arena: ['color'],
    sources: ['arena', ...SOCIAL, 'wikimedia', 'flickr', 'wallhaven', 'openchan'],
    query: 'color palette',
    visual: true,
  },
  {
    id: 'art',
    terms: ['art', 'painting', 'paintings', 'oil on canvas', 'canvas', 'sculpture', 'museum', 'artwork', 'fine art', 'abstract', 'still life', 'portrait', 'masterpiece', 'gallery', 'mural'],
    tags: ['art', 'painting', 'mastoart', 'artwork', 'abstractart'],
    arena: ['moodboard'],
    sources: [...MUSEUMS, 'arena', ...SOCIAL, 'wikimedia', 'openchan'],
    query: 'painting',
    visual: true,
  },
  {
    id: 'film',
    terms: ['film', 'movie', 'cinema', 'still', 'film still', 'cinematography', 'director', 'scene', 'frame', 'tv series', 'tv show', 'screenplay', 'poster'],
    negative: ['film photography', 'plastic film', 'cling film'],
    tags: ['film', 'cinema', 'cinematography', 'filmstill', 'movies'],
    sources: ['tvmaze', ...SOCIAL, 'wikimedia', 'flickr', 'archive', 'arena', 'openchan'],
    query: 'film still',
  },
  {
    id: 'nature',
    terms: ['nature', 'landscape', 'forest', 'mountain', 'mountains', 'flower', 'flowers', 'botanical', 'plant', 'plants', 'tree', 'trees', 'ocean', 'sea', 'river', 'bird', 'birds', 'animal', 'wildlife', 'leaf', 'leaves', 'moss', 'fungi', 'mushroom', 'garden', 'desert', 'lake'],
    tags: ['nature', 'naturephotography', 'botany', 'landscape', 'wildlife', 'birds'],
    instances: ['photog.social'],
    sources: [...SOCIAL, 'flickr', 'wikimedia', 'wellcome', 'nasa', 'artic', 'cleveland', 'openchan'],
    query: 'nature',
    visual: true,
  },
  {
    id: 'space',
    terms: ['space', 'nebula', 'galaxy', 'planet', 'moon', 'mars', 'jupiter', 'saturn', 'astronaut', 'telescope', 'hubble', 'webb', 'orbit', 'cosmos', 'star', 'stars', 'eclipse', 'rocket', 'launch', 'iss', 'astronomy', 'astrophotography'],
    negative: ['office space', 'space bar', 'white space', 'workspace'],
    tags: ['space', 'astronomy', 'astrophotography', 'nasa', 'jwst'],
    sources: ['nasa', 'wikimedia', 'flickr', ...SOCIAL, 'openchan'],
    query: 'space nebula',
  },
  {
    id: 'vintage',
    terms: ['vintage', 'retro', 'antique', 'victorian', 'edwardian', 'art deco', 'art nouveau', '1920s', '1930s', '1950s', '1960s', '1970s', 'ephemera', 'old', 'historic', 'archive', '19th century', 'mid century', 'midcentury'],
    tags: ['vintage', 'retro', 'ephemera', 'vintageart', 'midcenturymodern'],
    sources: ['archive', 'europeana', 'vam', 'met', 'wellcome', 'artic', 'cleveland', 'wikimedia', 'flickr', ...SOCIAL, 'openchan'],
    query: 'vintage',
    visual: true,
  },
  {
    id: 'dark',
    terms: ['dark', 'night', 'noir', 'gothic', 'shadow', 'shadows', 'black', 'moody', 'darkness', 'midnight', 'occult', 'horror', 'grim', 'macabre'],
    tags: ['dark', 'darkart', 'gothic', 'noir', 'nightphotography'],
    arena: ['moodboard'],
    sources: ['wallhaven', 'flickr', 'wikimedia', ...SOCIAL, 'arena', 'artic', 'openchan'],
    query: 'dark night',
    visual: true,
  },
];

const BY_ID = new Map(TOPICS.map((t) => [t.id, t]));

/** Sites whose every image belongs to a topic (crawled galleries). */
export const SITE_TOPICS: Record<string, TopicId[]> = {
  'minimal.gallery': ['web design'],
  'lapa.ninja': ['web design', 'ui'],
  'www.lapa.ninja': ['web design', 'ui'],
  'httpster.net': ['web design'],
  'land-book.com': ['web design'],
  'onepagelove.com': ['web design'],
  'fontsinuse.com': ['typography'],
  'typewolf.com': ['typography'],
  'www.typewolf.com': ['typography'],
};

/** Media-catalogue sources: only useful when the query is about media. */
export const MEDIA_SOURCES = new Set(['deezer', 'itunes', 'podcasts', 'tvmaze', 'openlibrary', 'tmdb']);
const MEDIA_INTENT = /\b(album|albums|cover art|record|vinyl|single|ep|lp|band|music|song|podcast|book|books|novel|tv|series|show|film|movie|cinema|soundtrack)\b/i;
export const hasMediaIntent = (q: string) => MEDIA_INTENT.test(q);

/** Ads, spam and engagement bait that should never reach a visual feed. */
const SPAM = /\b(seo|search engine optimi[sz]ation|marketing pros?|digital marketing|google ads|buy now|discount|promo code|coupon|hire (us|me)|our services|contact us|link in bio|dm (me|us)|follow for|giveaway|onlyfans|casino|crypto|nft drop|airdrop|get your|order now|limited offer|% off|free shipping)\b/i;
/** Screenshots of text posts: not visual material. */
const TEXT_SHOT = /\b(screenshot of (a |an )?(tweet|post|toot|text|message|chat|thread|comment|reddit|email|article|headline|news)|tweet by|text reads|the text says)\b/i;

/** Service ads: agencies selling websites, logos, plugins (common under design hashtags). */
const SERVICE_AD = new RegExp(
  [
    String.raw`\bwe (build|design|create|make|craft|develop)\b[^.]{0,40}\b(websites?|sites|apps?|logos?|brands?)\b`,
    String.raw`\blooking for an? (professional|reliable|freelance|affordable|local)\b`,
    String.raw`\b(your|small|local) business\b`,
    String.raw`\bbusiness websites?\b`,
    String.raw`\b(cost|price|pricing) of an? [^.]{0,20}websites?\b`,
    String.raw`\bprofessional (wordpress|website|web|logo|seo)\b`,
    String.raw`\b(wordpress|shopify) (plugin|theme|developer|expert)s?\b`,
    String.raw`\b(plugin|theme) for wordpress\b`,
    String.raw`\bthey were (incredibly|very|so|really)\b`,
    String.raw`\b(more (customers|clients|leads|sales)|lose (them|customers|clients)|get found)\b`,
    String.raw`\b(book a call|free quote|get a quote|free consultation)\b`,
    String.raw`\bwebsite ideas\b|\bfor (a|your) local\b`,
    String.raw`\b(web|website|app|logo) (design|development) (costs?|prices?|pricing|packages?)\b`,
    String.raw`[₹$€£]\s?\d[\d,.]*\s?[–-]\s?[₹$€£]?\s?\d[\d,.]*\+?[^.]{0,30}\b(depending|website|design)\b`,
  ].join('|'),
  'i',
);

export const isSpam = (text: string) => SPAM.test(text) || SERVICE_AD.test(text);
export const isTextScreenshot = (text: string) => TEXT_SHOT.test(text);

function normalizeQuery(q: string): string {
  return q.toLowerCase().replace(/#/g, '').replace(/[^\p{L}\p{N} ]+/gu, ' ').replace(/\s+/g, ' ').trim();
}

/** The topic a query names, if it is one of ours (label, term or hashtag). */
export function topicFor(query: string): Topic | undefined {
  const q = normalizeQuery(query);
  if (!q) return undefined;
  const direct = BY_ID.get(q as TopicId);
  if (direct) return direct;
  const compact = q.replace(/ /g, '');
  return TOPICS.find((t) => t.tags.includes(compact) || t.terms.slice(0, 3).includes(q));
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const termRe = new Map<string, RegExp>();
function re(term: string) {
  let r = termRe.get(term);
  if (!r) {
    // plural-tolerant: website/websites, poster/posters, dress/dresses
    r = new RegExp(`(^|[^\\p{L}\\p{N}])${escape(term)}(?:s|es)?($|[^\\p{L}\\p{N}])`, 'iu');
    termRe.set(term, r);
  }
  return r;
}

/** 0 = unrelated, ≥1 = matches (higher = stronger). Negative words cancel. */
export function topicScore(topic: Topic, text: string, host?: string): number {
  if (host && SITE_TOPICS[host.replace(/^www\./, '')]?.includes(topic.id)) return 3;
  if (host && SITE_TOPICS[host]?.includes(topic.id)) return 3;
  const t = ` ${text.toLowerCase()} `;
  // a plain substring test first (terms are lowercase): most terms aren't in the text at all,
  // and skipping their word-boundary regex made indexing (every picture × every topic) ~5× cheaper
  const has = (w: string) => t.includes(w) && re(w).test(t);
  if (topic.negative?.some(has)) return 0;
  let score = 0;
  for (const term of topic.terms) if (has(term)) score += term.includes(' ') ? 2 : 1;
  for (const term of topic.broad ?? []) if (has(term)) score += 0.5;
  // everyday words ("style") only count as a hashtag
  for (const tag of topic.tags) if (t.includes(`#${tag}`) || (!HASHTAG_ONLY.has(tag) && has(tag))) score += 1;
  return score;
}

const HASHTAG_ONLY = new Set(['style', 'art', 'design', 'space', 'dark', 'color', 'type']);

/**
 * Topic fit of a picture: its title, tags and channel decide; a long
 * description only counts when it is clearly about the topic ("visit our
 * website" in a museum caption doesn't make a painting web design).
 * `ignoreTopicTags` drops stored topic labels so they can't vouch for themselves.
 */
export function itemTopicScore(
  topic: Topic,
  it: { title?: string; description?: string; tags?: string[]; via?: string; creator?: string },
  host?: string,
  ignoreTopicTags = false,
): number {
  const tags = ignoreTopicTags ? (it.tags ?? []).filter((x) => !TOPIC_IDS.has(x.toLowerCase())) : it.tags ?? [];
  const head = topicScore(topic, [it.title, tags.join(' '), it.via, it.creator].filter(Boolean).join(' '), host);
  if (head >= 1) return head;
  const desc = it.description ? topicScore(topic, it.description) : 0;
  // a broad word alone (half weight) is a faint match, not none
  return desc >= 2 ? desc - 1 : head;
}

/** Topics an item belongs to, by itemTopicScore. */
export function categorizeItem(it: Parameters<typeof itemTopicScore>[1], host?: string): TopicId[] {
  return TOPICS.map((t) => ({ id: t.id, s: itemTopicScore(t, it, host) }))
    .filter((x) => x.s >= 1)
    .sort((a, b) => b.s - a.s)
    .map((x) => x.id);
}

/** All topics a piece of text belongs to, strongest first. */
export function categorize(text: string, host?: string): TopicId[] {
  return TOPICS.map((t) => ({ id: t.id, s: topicScore(t, text, host) }))
    .filter((x) => x.s >= 1)
    .sort((a, b) => b.s - a.s)
    .map((x) => x.id);
}

const TOPIC_IDS = new Set<string>(TOPICS.map((t) => t.id));

export function topicById(id: string): Topic | undefined {
  return BY_ID.get(id as TopicId);
}
