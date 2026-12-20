/**
 * Shared helpers + presets for the indiscriminate web crawler.
 *
 * Used by both the browser (Index page presets, adult seed detection) and the
 * server (mature auto-tagging for adult sites). No DOM or Node APIs in here.
 */

/** Well-known adult sites — matched by exact host or any subdomain. */
export const ADULT_HOSTS = [
  'pornhub.com',
  'xvideos.com',
  'xhamster.com',
  'xnxx.com',
  'xnnx.com',
  'redtube.com',
  'youporn.com',
  'spankbang.com',
  'eporner.com',
  'motherless.com',
  'imagefap.com',
  'gelbooru.com',
  'rule34.xxx',
  'rule34.paheal.net',
  'rule34video.com',
  'e621.net',
  'e926.net',
  'konachan.com',
  'yande.re',
  'aibooru.online',
  'chaturbate.com',
  'stripchat.com',
  'livejasmin.com',
  'cam4.com',
  'bongacams.com',
  'brazzers.com',
  'realitykings.com',
  'bangbros.com',
  'naughtyamerica.com',
  'twistys.com',
  'babes.com',
  'penthouse.com',
  'hustler.com',
  'playboy.com',
  'onlyfans.com',
  'fansly.com',
  'manyvids.com',
  'redgifs.com',
  'literotica.com',
  'nhentai.net',
  'hanime.tv',
  'hentaihaven.xxx',
  'hentaicity.com',
  'imhentai.xxx',
  '3hentai.net',
  'tsumino.com',
  'pururin.to',
  'hqporner.com',
  'txxx.com',
  'beeg.com',
  'tnaflix.com',
  'porntrex.com',
  'xempire.com',
  'adulttime.com',
  'sex.com',
  'porn.com',
  'hdsex.com',
  'hotmovs.com',
  'tubegalore.com',
  'porn300.com',
  '8muses.com',
  'fakku.net',
  'pornhat.com',
  'yespornplease.com',
  'tube8.com',
  'yuvutu.com',
  'empflix.com',
  'drtuber.com',
  'nuvid.com',
  'pornhd.com',
  'pornone.com',
  'pornbase.org',
  'fapello.com',
  'thothub.tv',
  'erome.com',
  'imagevenue.com',
  'imx.to',
  'pimpandhost.com',
  'turboimagehost.com',
  'planetsuzy.org',
  'planet-suzy.com',
  'vipergirls.to',
  'phun.org',
  'adultdvdtalk.com',
  'xossip.com',
  'titsintops.com',
  'f95zone.to',
  'freeones.com',
  'pornpics.com',
  'coedcherry.com',
  'nudevista.com',
  'thefappeningblog.com',
  'bunkr.si',
  'bunkr.photos',
  'jpg5.su',
  'jpg.church',
  'xbooru.com',
  'realbooru.com',
  'tbib.org',
  'hypnohub.net',
  'danbooru.donmai.us',
  'sankakucomplex.com',
  'sankaku.app',
];

/** Adult-oriented TLDs — checked as a hostname suffix. */
export const ADULT_SUFFIXES = [
  '.xxx',
  '.porn',
  '.sex',
  '.adult',
  '.tube',
  '.cam',
  '.nsfw',
  '.erotic',
  '.sexy',
];

/**
 * Adult vocabulary, split by strength.
 *
 * Hard words are explicit enough that one hit marks an image as 18+.
 * Soft words are suggestive on their own (swimwear, lingerie, pin-up) and
 * only mark an image mature when at least two distinct soft signals appear,
 * or when combined with a hard host/path signal. This keeps fashion and art
 * out of the 18+ bucket while catching real adult content quickly.
 */
const HARD_WORDS = [
  'porn',
  'porno',
  'pornography',
  'pornstar',
  'pornstars',
  'xxx',
  'nsfw',
  'r18',
  'r-18',
  '18+',
  '18plus',
  'nude',
  'nudes',
  'nudity',
  'naked',
  'naked girls',
  'naked women',
  'naked men',
  'full frontal',
  'topless',
  'sex',
  'sexy',
  'sextape',
  'sex tape',
  'sexcam',
  'camsex',
  'sex toy',
  'sex toys',
  'erotic',
  'erotica',
  'erotic photography',
  'erotic art',
  'hentai',
  'ecchi',
  'ahegao',
  'futanari',
  'paizuri',
  'oppai',
  'blowjob',
  'blowjobs',
  'handjob',
  'handjobs',
  'footjob',
  'titjob',
  'threesome',
  'foursome',
  'orgasm',
  'orgasms',
  'masturbation',
  'masturbating',
  'bdsm',
  'fetish',
  'bondage',
  'femdom',
  'onlyfans',
  'only fans',
  'camgirl',
  'camgirls',
  'webcam girl',
  'live cam',
  'x-rated',
  'xrated',
  'tits',
  'titty',
  'titties',
  'boobs',
  'boobies',
  'boob',
  'pussy',
  'pussies',
  'penis',
  'vagina',
  'vulva',
  'clitoris',
  'nipple',
  'nipples',
  'anal',
  'anilingus',
  'gangbang',
  'creampie',
  'jizz',
  'bukkake',
  'deepthroat',
  'cumshot',
  'cumshots',
  'squirting',
  'dildo',
  'dildos',
  'vibrator',
  'fap',
  'fapping',
  'fappening',
  'rule34',
  'rule 34',
  'r34',
  'gonewild',
  'gone wild',
  'milf',
  'milfs',
  'busty',
  'upskirt',
  'downblouse',
  'stripper',
  'strippers',
  'striptease',
  'horny',
  'jav',
  'av idol',
  'porn video',
  'porn videos',
  'desnuda',
  'desnudo',
  'desnudas',
  'nackt',
  'nue',
  'erotique',
  'erotico',
  'erótico',
  '裸',
  'エロ',
  'av女優',
  'lewd',
  'thicc',
  'realgirls',
  'boobies',
  'celebnsfw',
  '18only',
  'nudist',
  'nudists',
  'nudism',
  'naturist',
  'naturists',
  'naturism',
  'fkk',
  'freikörperkultur',
  'skinny dip',
  'skinny dipping',
  'skinny-dipping',
  'bare-breasted',
  'bare breasted',
  'bare breasts',
  'exposed breasts',
  'naked breasts',
  'labia',
  'sexual intercourse',
  'coitus',
  'aktfoto',
  'aktfotografie',
  'aktstudie',
  'männlicher akt',
  'weiblicher akt',
  'liegender akt',
  'sitzender akt',
  'stehender akt',
  'nu féminin',
  'nu masculin',
  'femme nue',
  'nue',
  'desnuda',
  'erotik',
  'erotisch',
  'erotische',
  'erotikmesse',
  'pornographic',
  'pornografia',
  'pornographie',
  'pornografie',
  'fansly',
  'chaturbate',
  'stripchat',
  'nsfwart',
  'nsfw art',
  'lewds',
  'thirst trap',
  'sex work',
  'sexwork',
  'cunny',
  'naturiste',
  'naturistes',
  'nudiste',
  'nudistes',
  'nudité',
  'desnudos',
  'desnudez',
  'nacktheit',
  'nua',
  'nuas',
  'nudez',
  'cos nu',
  'torse nu',
  'demi nue',
  'nacktfoto',
  'nacktfotos',
];

const SOFT_WORDS = [
  'seductive',
  'sensual',
  'sensuous',
  'lingerie',
  'bikini',
  'bikinis',
  'swimwear',
  'cleavage',
  'boudoir',
  'pinup',
  'pin-up',
  'glamour',
  'glamor',
  'underwear',
  'panties',
  'bra',
  'bras',
  'thong',
  'thongs',
  'garter',
  'stockings',
  'corset',
  'corsets',
  'playboy',
  'penthouse',
  'hustler',
  'adult',
  'adults',
  'amateur',
  'exotic',
  'massage',
  'babe',
  'babes',
  'hottie',
  'hotties',
  'cosplay',
  'pinup girl',
  'pin-up girl',
  'glamour model',
  'facial',
  'garter belt',
  'babydoll',
  'bodysuit',
  'bustier',
  'crotch',
  'butt',
  'butts',
  'curvy',
  'petite',
  'tattooed',
  'nudo',
  'nudi',
  'ass',
  'asses',
  'cock',
  'cocks',
  'dick',
  'dicks',
  'cum',
  'cums',
  'booty',
  'hardcore',
  'burlesque',
  'nude model',
  'see-through',
  'see through',
  'wet t-shirt',
  'no bra',
  'braless',
  'thighs',
  'genitals',
  'genitalia',
  'testicles',
  'scrotum',
];

/** Flat export kept for callers that want the full vocabulary. */
export const ADULT_KEYWORDS = [...HARD_WORDS, ...SOFT_WORDS];

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function wordListRe(words: string[]): RegExp {
  const unique = Array.from(new Set(words.map((w) => w.toLowerCase()))).sort((a, b) => b.length - a.length);
  return new RegExp(
    `(?:^|[^a-z0-9])(?:${unique.map(escapeRe).join('|')})(?=$|[^a-z0-9])`,
    'i',
  );
}

const HARD_RE = wordListRe(HARD_WORDS);
const SOFT_RE = wordListRe(SOFT_WORDS);
const SOFT_COUNT_RE = new RegExp(SOFT_RE.source, 'gi');

/**
 * Phrases that contain an adult word but aren't adult: removed before
 * scoring. “Six” in Swedish, the Met's Dick Fund, birds, fish anatomy,
 * make-up shades, Latin titles, roman numerals.
 */
const BENIGN_ADULT =
  /(?:^|[^a-z0-9])(same[- ]sex|opposite sex|sex (education|ed|ratio|differences?|chromosomes?|determination|hormones?|discrimination|pistols|and the city)|unisex|(double|single)[- ]breasted|breast(stroke|plate|pocket|feeding)|(robin )?redbreast|(blue|great|coal|marsh|willow|crested|bearded|long[- ]tailed|penduline) tits?|tit ?mouse|tits? (on|in|at) (the )?(feeder|branch|tree)|pussy ?(willows?|cats?)|nude (lipsticks?|colou?rs?|palettes?|tones?|shades?|heels|shoes|pumps|make-?up|lips?|nails|beige|mesh)|naked (eye|mole[- ]rats?|city|lunch|truth|flames?|ladies|juice|lights?)|naked[- ]eye|anal (fins?|glands?|canal|cancer|fistulas?|fissures?|regions?|plates?|scales?|spines?|segments?|retentive)|(paint|wire|cable|stain) strippers?|(of )?human bondage|hardcore (punk|bands?|music|shows?|gigs?|techno|gabber)|(vol\.?|volume|chapter|book|part|no\.?|plate|corps|tome|bd\.?|band|super bowl|pl\.?|psalm|canto) xxx|xxx (corps|olympiad)|magna cum|summa cum|cum laude|cum (grano|privilegio|figuris|tabulis|notis)|(nkisi|power|nail|ritual|reliquary) (fetish|figures?)|fetish (figures?|objects?|statues?|statuettes?|nails?)|harris brisbane dick|moby[- ]dick|philip k\.? dick|cock ?(fights?|fighting|erels?|tails?|pits?|roach)|weather ?cocks?|stop ?cocks?|ass(es)?'?s? milk|wild ass(es)?|(food|earth|cabin|architecture|city|sky|space|ruin|ruins|book|car|gear|map|design|desk|room|plant|village|water|machine|history|art|tech|nature|weather|fire|beach|winter|autumn|cloud|house|interior|wood|abandoned|military|tool|type|font|cozy|cosy|travel|mountain|rail|train|bike|garden|kitchen|cat|dog|bird|pixel|wallpaper)[ _-]?porn)(?=$|[^a-z0-9])/gi;

/** Scandinavian text, where “sex” is six. */
const SCANDI = /(?:^|[^a-zåäöæø])(och|med|för|på|är|som|från|eller|ikke|ett|til|af|fra|og)(?=$|[^a-zåäöæø])/gi;

/** Hashtag and tag compounds: #nsfwart, #nudegirl, eroticfair. */
const ADULT_COMPOUND = /#(?:nsfw|porn|hentai|erotic|erotik|onlyfans|lewd|bdsm|nude|naked|sexy|xxx|r18)[\p{L}\p{N}_]*|#[\p{L}\p{N}_]*(?:nsfw|hentai|onlyfans|lewds?|bdsm|nudes?|sexy|xxx)(?![\p{L}\p{N}_])|(?:#|^|[\s,|])(?:gay|amateur|lesbian|anal|homemade|teen|milf|ebony|asian|latina|hentai|furry|cartoon|3d|ai|celeb|free|hd|real|hot|hardcore|softcore|vintagegay|bdsm|fetish|trans|shemale|public|voyeur|hidden|spy|cam|webcam|ass|tit|tits|boob|feet|foot|sex|x)porn(?![\p{L}\p{N}_])|(?:^|[\s,|])(?:nsfw|hentai|onlyfans|erotic|erotik)[a-z]+|[a-z]*(?:nsfw|hentai|lewds?)(?=$|[\s,|])/iu;

/** Text with the harmless look-alikes taken out. */
export function stripBenignAdult(text: string): string {
  let t = text.replace(BENIGN_ADULT, ' ');
  SCANDI.lastIndex = 0;
  const scandi = (t.match(SCANDI) ?? []).length;
  if (scandi >= 2) t = t.replace(/(?:^|[^a-z0-9])sex(?=$|[^a-z0-9])/gi, ' ');
  return t;
}

/** Which explicit words a text holds, after the harmless look-alikes are taken out (for tests and the admin panel). */
export function explainMature(raw: string): string[] {
  const t = stripBenignAdult(raw);
  const out: string[] = [];
  const h = new RegExp(HARD_RE.source, 'gi');
  for (const m of t.matchAll(h)) out.push(m[0].replace(/^[^\p{L}\p{N}]+/u, '').toLowerCase());
  const c = ADULT_COMPOUND.exec(t);
  if (c) out.push(c[0].trim().replace(/^[#,|]+/, '').toLowerCase());
  if (adultRules.magazines && ADULT_MAGAZINE_RE.test(t)) out.push('magazine');
  return [...new Set(out)];
}

function hardIn(text: string): boolean {
  return HARD_RE.test(text) || ADULT_COMPOUND.test(text);
}

function countSoftWords(text: string): number {
  if (!text) return 0;
  SOFT_COUNT_RE.lastIndex = 0;
  const m = text.match(SOFT_COUNT_RE);
  return m ? m.length : 0;
}

/** 4chan's adult boards live on the same host as the SFW boards. */
function hostIs4chanAdultBoard(hostname: string, path: string): boolean {
  const host = hostname.toLowerCase().replace(/^www\./, '');
  if (host !== 'boards.4chan.org' && host !== 'boards.4channel.org') return false;
  return /^\/(?:s|h|e|u|d|gif|soc|b|trash|y|vp|wsg)(?:\/|\?|$)/i.test(path);
}

const ADULT_HOST_SET = new Set(ADULT_HOSTS);
const adultHostCache = new Map<string, boolean>();

export function isAdultHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^www\./, '').replace(/\.$/, '');
  if (!host) return false;
  const cached = adultHostCache.get(host);
  if (cached !== undefined) return cached;
  let hit = false;
  if (ADULT_SUFFIXES.some((s) => host.endsWith(s))) {
    hit = true;
  } else if (ADULT_HOST_SET.has(host)) {
    hit = true;
  } else {
    // Walk parent domains with Set lookups (faster than scanning every host).
    let idx = host.indexOf('.');
    while (idx > 0) {
      if (ADULT_HOST_SET.has(host.slice(idx + 1))) {
        hit = true;
        break;
      }
      idx = host.indexOf('.', idx + 1);
    }
  }
  if (adultHostCache.size > 4096) adultHostCache.clear();
  adultHostCache.set(host, hit);
  return hit;
}

const ADULT_PATH_HINT_RE =
  /\/(?:adult|adults|nsfw|erotic|erotica|hentai|porn|porno|xxx|nude|nudes|naked|sexy|gonewild|gone-wild|onlyfans|amateur|milf|bdsm|fetish|rule34|r34|18\+|18plus|juicy|lewd|risque|risque|glamour|lingerie|boobs|tits|ass|pussy|thick|curvy)(?:\/|[-_]|$)/i;

/** True when a URL’s host or path looks like adult content. */
export function isAdultUrl(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (isAdultHost(url.hostname)) return true;
  let path = url.pathname + url.search;
  if (hostIs4chanAdultBoard(url.hostname, path)) return true;
  try {
    path = decodeURIComponent(path.replace(/\+/g, ' '));
  } catch {
    // keep raw
  }
  if (ADULT_PATH_HINT_RE.test(path)) return true;
  if (HARD_RE.test(path)) return true;
  // Two soft words in the same URL path are a strong hint (e.g. /lingerie-bikini/).
  return countSoftWords(path) >= 2;
}

/** Weighted adult-text score. Hard word = 4. Soft word = 2 each. */
/**
 * Scans of men's magazines (Internet Archive has whole runs): the titles read
 * innocently ("Gallery - July 2006"), so match the mastheads next to "magazine"
 * or an issue date.
 */
const ADULT_MAGAZINE_RE =
  /\b(playboy|penthouse|hustler|oui|swank|cheri|club international|high society|juggs|leg show|score|gallery|genesis|velvet|chic|mayfair|escort|men only|razzle|fiesta|knave|whitehouse|lui|private|perfect 10|nugget|stag|rogue|cavalier|adam|knight|dude|gent|sir!?)\b[^\n]{0,40}\b((19|20)\d\d|vol\.?\s*\d+|issue|magazine|jan(uary)?|feb(ruary)?|mar(ch)?|apr(il)?|may|june?|july?|aug(ust)?|sep(tember)?|oct(ober)?|nov(ember)?|dec(ember)?)\b[^\n]{0,60}\(?magazine\)?|\b(playboy|hustler) (magazine|centerfold|centrefold|playmates?|bunny|bunnies|cover|issue|pictorial)\b|\bpenthouse (magazine|pets?|letters|forum|pictorial)\b|\bplaymates?\b/i;

/** Settings from the admin panel's Rules (server only; defaults apply elsewhere). */
let adultRules: { magazines: boolean; extra: RegExp | null } = { magazines: true, extra: null };
export function setAdultRules(r: { magazines: boolean; extraWords: string[] }) {
  const w = r.extraWords.map((x) => x.trim()).filter(Boolean).map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  adultRules = { magazines: r.magazines, extra: w.length ? new RegExp(`(^|[^\\p{L}\\p{N}])(${w.join('|')})(?=$|[^\\p{L}\\p{N}])`, 'iu') : null };
}

export function matureTextScore(raw: string): number {
  if (!raw) return 0;
  const text = stripBenignAdult(raw);
  let score = 0;
  if (hardIn(text)) score += 4;
  if (adultRules.magazines && ADULT_MAGAZINE_RE.test(text)) score += 4;
  if (adultRules.extra?.test(text)) score += 4;
  // Hard words also count as soft; skip double counting is fine for threshold.
  score += Math.min(countSoftWords(text), 3) * 2;
  return score;
}

/** True when a free-text string (title, alt, filename…) strongly suggests adult content. */
export function looksMatureText(text: string): boolean {
  return matureTextScore(text) >= 4;
}

export interface MatureSignals {
  /** Explicit rating from a source adapter (e.g. Danbooru rating q, Wallhaven purity). */
  explicit?: boolean;
  url?: string;
  pageUrl?: string;
  host?: string;
  title?: string;
  alt?: string;
  description?: string;
  extra?: string;
  tags?: string[];
}

export interface MatureVerdict {
  mature: boolean;
  score: number;
}

/**
 * Unified mature classifier used across sources, the web crawler and the
 * index. Combines host/TLD, URL path, page context, alt/class/tags and title
 * into one fast pass. No network or model calls — deterministic and O(text).
 */
export function classifyMature(sig: MatureSignals): MatureVerdict {
  if (sig.explicit) return { mature: true, score: 99 };
  if (sig.host && isAdultHost(sig.host)) return { mature: true, score: 50 };
  const urls = [sig.url, sig.pageUrl].filter(Boolean) as string[];
  for (const raw of urls) {
    if (isAdultUrl(raw)) return { mature: true, score: 40 };
  }
  // Pull URL path + query in as text so slugs/filenames like "nude_beach_01.jpg" score.
  let urlText = '';
  for (const raw of urls) {
    try {
      const u = new URL(raw);
      urlText += ` ${decodeSafe(u.pathname)} ${decodeSafe(u.search)}`;
    } catch {
      // ignore
    }
  }
  const parts = [sig.title, sig.alt, sig.description, sig.extra, urlText];
  if (sig.tags?.length) parts.push(sig.tags.join(' '));
  let score = 0;
  let hard = false;
  for (const raw of parts) {
    if (!raw) continue;
    const part = stripBenignAdult(raw);
    if (hardIn(part) || (adultRules.magazines && ADULT_MAGAZINE_RE.test(part)) || adultRules.extra?.test(part)) {
      hard = true;
      break;
    }
    score += countSoftWords(part) * 2;
  }
  if (hard) return { mature: true, score: Math.max(score, 4) };
  // Two or more soft signals across any fields => mature.
  if (score >= 4) return { mature: true, score };
  return { mature: false, score };
}

/**
 * Fast mature check for an already-built WebImage / index item. Reuses the
 * unified classifier with the item's URLs, title, description and tags, so
 * sources, the crawler and the index all agree on what counts as 18+.
 */
export function classifyWebImageMature(item: {
  mature?: boolean;
  thumbUrl?: string;
  fullUrl?: string;
  originalUrl?: string;
  pageUrl?: string;
  title?: string;
  description?: string;
  tags?: string[];
  sourceName?: string;
}): boolean {
  if (item.mature === true) return true;
  const url = item.fullUrl || item.originalUrl || item.thumbUrl || '';
  let host = '';
  try {
    host = new URL(url).hostname;
  } catch {
    // non-absolute or missing URL
  }
  return classifyMature({
    url,
    pageUrl: item.pageUrl,
    host,
    title: [item.title, item.sourceName].filter(Boolean).join(' '),
    description: item.description,
    tags: item.tags,
  }).mature;
}

function decodeSafe(s: string): string {
  try {
    return decodeURIComponent(s.replace(/\+/g, ' '));
  } catch {
    return s;
  }
}

/* ------------------------------------------------------------------ */
/* Smart tagging for crawled images                                    */
/* ------------------------------------------------------------------ */

const TAG_STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'this', 'that', 'are', 'was', 'were', 'has', 'have',
  'not', 'but', 'you', 'your', 'our', 'its', 'his', 'her', 'their', 'they', 'them', 'into',
  'out', 'over', 'under', 'page', 'index', 'home', 'html', 'htm', 'php', 'asp', 'aspx',
  'jpg', 'jpeg', 'png', 'gif', 'webp', 'avif', 'bmp', 'svg', 'image', 'images', 'img',
  'photo', 'photos', 'picture', 'pictures', 'pic', 'pics', 'thumb', 'thumbs', 'thumbnail',
  'thumbnails', 'file', 'files', 'download', 'attachment', 'attachments', 'media', 'static',
  'content', 'view', 'show', 'full', 'large', 'small', 'medium', 'original', 'untitled',
  'new', 'all', 'more', 'next', 'prev', 'previous', 'post', 'posts', 'thread', 'threads',
  'topic', 'topics', 'reply', 'replies', 'login', 'register', 'search', 'album', 'gallery',
  'galleries', 'photo gallery', 'preview', 'upload', 'uploads', 'hosted', 'free', 'site',
  'website', 'official', 'www', 'com', 'net', 'org', 'http', 'https',
]);

const TAG_HOST_NOISE = new Set([
  'www', 'com', 'net', 'org', 'io', 'to', 'tv', 'co', 'uk', 'us', 'de', 'ru', 'fr', 'jp',
  'boards', 'board', 'forum', 'forums', 'cdn', 'static', 'img', 'image', 'images', 'media',
  'm', 'en', 'blog', 'gallery', 'galleries', 'api', 'files', 'i', 'p', 's', 'b', 'c', 'v',
  'mobile', 'amp', 'shop', 'store', 'news', 'new', 'my', 'the', 'go', 'link', 'links',
]);

const CAMERA_PREFIX_RE = /^(?:dsc|dscf|dscn|img|image|pxl|photo|pic|snapshot|screenshot|screen shot|untitled|download|file|thumb)[\s_-]*\d*$/i;

function tagNormalize(input: string): string {
  return input
    .toLowerCase()
    .replace(/[_|]+/g, ' ')
    .replace(/[^\p{L}\p{N} \-+&]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 28);
}

function tagTokens(input: string, opts: { allowShort?: boolean } = {}): string[] {
  if (!input) return [];
  const cleaned = input
    .replace(/^file:\s*/i, ' ')
    .replace(/\.[a-z0-9]{2,5}$/i, ' ')
    .replace(/(?:^|[\s._-])\d{2,5}\s?[x×]\s?\d{2,5}(?:$|[\s._-])/gi, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2');
  const parts = cleaned.toLowerCase().split(/[^\p{L}\p{N}]+/u);
  const out: string[] = [];
  for (const raw of parts) {
    const t = raw.replace(/^[-+&]+|[-+&]+$/g, '');
    if (!t) continue;
    if (t.length < 2) continue;
    if (!opts.allowShort && t.length < 3) continue;
    if (/^\d+$/.test(t)) continue;
    if (/^[a-f0-9]{8,}$/i.test(t)) continue;
    if (CAMERA_PREFIX_RE.test(t)) continue;
    if (TAG_STOPWORDS.has(t)) continue;
    out.push(t);
  }
  return out;
}

/**
 * Build useful, normalized tags for a crawled image from its site, page
 * context, filename and alt text. Pure string logic so both client and server
 * can use it.
 */
export function smartTagsFor(input: {
  host: string;
  imageUrl: string;
  pageUrl?: string;
  pageTitle?: string;
  alt?: string;
  mature?: boolean;
  width?: number;
  height?: number;
}): string[] {
  const host = input.host.toLowerCase().replace(/^www\./, '');
  const is4chan = host === 'boards.4chan.org' || host === 'boards.4channel.org' || host === '4chan.org' || host === '4channel.org';
  const isBooru = /(?:booru|e621\.net|yande\.re|konachan|sankakucomplex|rule34|gelbooru|danbooru|tbib\.org|xbooru|realbooru|derpibooru)/i.test(host);
  const isImageboard = is4chan || /(?:8kun|8chan|lainchan|endchan|7chan|2ch\.|wizchan|4chan)/i.test(host);
  const hostLabel = host.split('.').filter((t) => t && !TAG_HOST_NOISE.has(t)).pop() ?? '';
  let pagePath = '';
  let imagePath = '';
  try {
    if (input.pageUrl) pagePath = decodeURIComponent(new URL(input.pageUrl).pathname);
  } catch {
    // ignore
  }
  try {
    imagePath = decodeURIComponent(new URL(input.imageUrl).pathname);
  } catch {
    // ignore
  }
  const pageJoined = `${pagePath} ${input.pageUrl ?? ''}`.toLowerCase();
  const isForum =
    !is4chan &&
    (/\/(?:threads?|viewtopic|showthread|forum|forums|topics?)\b/.test(pageJoined) ||
      /(?:vipergirls\.to|planetsuzy\.org|planet-suzy\.com|phun\.org|adultdvdtalk\.com|xossip\.com|titsintops\.com|f95zone\.to)/i.test(host));
  const isGallery = /\/(?:gallery|galleries|album|albums|photos?|pictures?|view|media|posts?\/\d)/.test(pageJoined) && !isForum && !is4chan;

  const out: string[] = [];
  const push = (raw: string) => {
    const t = tagNormalize(raw);
    if (!t || t.length < 2) return;
    if (out.includes(t)) return;
    out.push(t);
  };

  push('web crawl');
  if (isBooru) push('booru');
  if (isImageboard) push('imageboard');
  if (isForum) push('forum');
  if (isGallery) push('gallery');
  if (isAdultHost(host) && !isBooru && !is4chan) push('adult site');
  if (hostLabel && hostLabel.length >= 3 && !/^\d+$/.test(hostLabel)) push(hostLabel);
  if (input.mature) {
    push('nsfw');
    push('adult');
  }
  const iw = Number(input.width) || 0;
  const ih = Number(input.height) || 0;
  if (iw > 0 && ih > 0) {
    const ratio = iw / ih;
    if (ratio <= 0.72) push('tall');
    else if (ratio >= 1.6) push('wide');
    else if (ratio >= 0.94 && ratio <= 1.06) push('square');
    if (Math.max(iw, ih) >= 1920) push('high-res');
  }

  // Filename tokens (skip timestamps, hashes and camera defaults).
  const fileName = imagePath.split('/').filter(Boolean).pop() ?? '';
  const baseName = fileName.replace(/\.[a-z0-9]{2,5}$/i, '');
  for (const tok of tagTokens(baseName).slice(0, 5)) push(tok);

  // Alt text and page title context.
  const alt = (input.alt ?? '').replace(/^file:\s*/i, ' ').trim();
  for (const tok of tagTokens(alt).slice(0, 5)) push(tok);
  for (const tok of tagTokens(input.pageTitle ?? '').slice(0, 5)) push(tok);

  // Meaningful host tokens (e.g. reddit, tumblr, pinterest, subreddits).
  const hostTokens = tagTokens(host.replace(/\./g, ' ')).filter((t) => !TAG_HOST_NOISE.has(t));
  for (const tok of hostTokens.slice(0, 3)) push(tok);

  // Path tokens as a last fallback for descriptive URLs.
  const pathTokens = tagTokens(pagePath).slice(-4);
  for (const tok of pathTokens) push(tok);

  return out.slice(0, 14);
}

export interface WebPreset {
  id: string;
  label: string;
  blurb: string;
  adult?: boolean;
  urls: string[];
  /** Suggested crawl plan (applied when the preset is selected). */
  pages?: number;
  depth?: number;
  images?: number;
}

/** Quick-fill seed groups for the web crawler. Click one or several — seeds are editable. */
export const WEB_PRESETS: WebPreset[] = [
  {
    id: 'wide',
    label: 'Wide & deep net',
    blurb:
      'One broad, deep pass: chanboards, boorus, adult forums and galleries, design feeds, photo archives, news and film — mixed SFW + 18+.',
    pages: 180,
    depth: 3,
    images: 1200,
    urls: [
      'https://boards.4chan.org/wg/',
      'https://boards.4chan.org/p/',
      'https://boards.4chan.org/a/',
      'https://8kun.top/',
      'https://danbooru.donmai.us/posts',
      'https://www.planetsuzy.org/',
      'https://forum.phun.org/',
      'https://vipergirls.to/forum.php',
      'https://www.imagefap.com/',
      'https://www.motherless.com/',
      'https://www.sex.com/',
      'https://www.cosmos.so/',
      'https://savee.it/',
      'https://www.are.na/',
      'https://www.deviantart.com/',
      'https://www.artstation.com/',
      'https://www.flickr.com/explore',
      'https://unsplash.com/',
      'https://www.pexels.com/',
      'https://www.metmuseum.org/art/collection',
      'https://www.loc.gov/pictures/',
      'https://www.bbc.com/news',
      'https://letterboxd.com/films/popular/',
      'https://www.reddit.com/r/EarthPorn/',
    ],
  },
  {
    id: 'chans',
    label: 'Chanboards & imageboards',
    blurb:
      '4chan, 8kun, 8chan, lainchan, endchan, 2ch and friends — board indexes then thread pages for full-size images.',
    pages: 120,
    depth: 3,
    images: 900,
    urls: [
      'https://boards.4chan.org/wg/',
      'https://boards.4chan.org/p/',
      'https://boards.4chan.org/a/',
      'https://boards.4chan.org/g/',
      'https://boards.4chan.org/vr/',
      'https://boards.4channel.org/wg/',
      'https://8kun.top/',
      'https://8chan.moe/',
      'https://lainchan.org/',
      'https://endchan.org/',
      'https://2ch.hk/b/',
      'https://2ch.hk/a/',
      'https://wizchan.org/',
      'https://www.7chan.org/',
    ],
  },
  {
    id: 'booru',
    label: 'Booru galleries',
    blurb:
      'Tag-indexed art boorus — Safebooru, Danbooru, Gelbooru, e621, yande.re, Konachan, Derpibooru. Mixed SFW/18+; adult hosts auto-tag.',
    pages: 100,
    depth: 2,
    images: 800,
    urls: [
      'https://safebooru.org/',
      'https://danbooru.donmai.us/posts',
      'https://gelbooru.com/',
      'https://e621.net/posts',
      'https://yande.re/post',
      'https://konachan.com/post',
      'https://derpibooru.org/images',
      'https://www.sankakucomplex.com/',
    ],
  },
  {
    id: 'adult',
    label: 'Adult tube sites · 18+',
    blurb: 'Big tube sites and video galleries — thumbnails, preview sprites and gallery images, auto-tagged 18+.',
    adult: true,
    pages: 60,
    depth: 2,
    images: 600,
    urls: [
      'https://www.pornhub.com/',
      'https://www.xvideos.com/',
      'https://xhamster.com/',
      'https://www.spankbang.com/',
      'https://www.eporner.com/',
      'https://www.redtube.com/',
      'https://www.txxx.com/',
      'https://www.hqporner.com/',
      'https://www.beeg.com/',
      'https://www.porn.com/',
    ],
  },
  {
    id: 'adult-forums',
    label: 'Porn forums · 18+',
    blurb:
      'Image-heavy adult forums — ViperGirls, PlanetSuzy, PHUN, AdultDVDTalk, Xossip, TitsInTops, F95zone, FreeOnes. Follows thread & attachment pages.',
    adult: true,
    pages: 100,
    depth: 3,
    images: 800,
    urls: [
      'https://vipergirls.to/forum.php',
      'https://www.planetsuzy.org/',
      'https://forum.phun.org/',
      'https://www.adultdvdtalk.com/forums',
      'https://www.xossip.com/forum/',
      'https://www.titsintops.com/',
      'https://f95zone.to/',
      'https://www.freeones.com/',
    ],
  },
  {
    id: 'adult-galleries',
    label: 'Porn galleries & 18+ chans',
    blurb:
      'Gallery dumps, image hosts and 18+ boards — ImageFap, Motherless, Sex.com, PornPics, Erome, Fapello, rule34/e621/xbooru boorus and 4chan /s/ /h/ /e/.',
    adult: true,
    pages: 100,
    depth: 2,
    images: 800,
    urls: [
      'https://www.imagefap.com/',
      'https://www.motherless.com/',
      'https://www.sex.com/',
      'https://www.pornpics.com/',
      'https://www.coedcherry.com/',
      'https://www.erome.com/',
      'https://fapello.com/',
      'https://gelbooru.com/',
      'https://rule34.xxx/',
      'https://e621.net/posts',
      'https://xbooru.com/',
      'https://realbooru.com/',
      'https://tbib.org/',
      'https://boards.4chan.org/s/',
      'https://boards.4chan.org/h/',
      'https://boards.4chan.org/e/',
    ],
  },
  {
    id: 'galleries',
    label: 'Design & inspiration',
    blurb: 'Curated visual feeds and portfolios — Cosmos, Savee, Are.na, Designspiration, Behance, DeviantArt, ArtStation, Pinterest, Tumblr.',
    pages: 80,
    depth: 2,
    images: 600,
    urls: [
      'https://www.cosmos.so/',
      'https://savee.it/',
      'https://www.are.na/',
      'https://www.designspiration.com/',
      'https://www.behance.net/',
      'https://www.deviantart.com/',
      'https://www.artstation.com/',
      'https://www.pinterest.com/',
      'https://www.tumblr.com/explore',
    ],
  },
  {
    id: 'social',
    label: 'Reddit & social feeds',
    blurb: 'Image-first subreddits, Imgur, Flickr Explore and Tumblr photography feeds.',
    pages: 80,
    depth: 2,
    images: 600,
    urls: [
      'https://www.reddit.com/r/EarthPorn/',
      'https://www.reddit.com/r/Art/',
      'https://www.reddit.com/r/DesignPorn/',
      'https://www.reddit.com/r/ArchitecturePorn/',
      'https://www.reddit.com/r/itookapicture/',
      'https://www.reddit.com/r/RetroFuturism/',
      'https://www.reddit.com/r/PropagandaPosters/',
      'https://www.reddit.com/r/MoviePosterPorn/',
      'https://imgur.com/',
      'https://www.flickr.com/explore',
      'https://www.tumblr.com/explore',
    ],
  },
  {
    id: 'photo',
    label: 'Photos & stock',
    blurb: 'Photography communities and stock libraries.',
    pages: 60,
    depth: 2,
    images: 500,
    urls: [
      'https://unsplash.com/',
      'https://www.pexels.com/',
      'https://pixabay.com/',
      'https://500px.com/',
      'https://www.flickr.com/explore',
      'https://www.nationalgeographic.com/',
    ],
  },
  {
    id: 'archives',
    label: 'Museums & archives',
    blurb: 'Collection portals, library pictures, encyclopedic and space imagery.',
    pages: 60,
    depth: 2,
    images: 500,
    urls: [
      'https://www.metmuseum.org/art/collection',
      'https://www.vam.ac.uk/collections',
      'https://www.loc.gov/pictures/',
      'https://digitalcollections.nypl.org/',
      'https://www.europeana.eu/en/collections',
      'https://www.si.edu/explore',
      'https://www.rijksmuseum.nl/en/collection',
      'https://commons.wikimedia.org/',
      'https://www.nasa.gov/',
    ],
  },
  {
    id: 'news',
    label: 'News & photo desks',
    blurb: 'Editorial photography, features and front pages.',
    pages: 40,
    depth: 1,
    images: 300,
    urls: [
      'https://www.bbc.com/news',
      'https://www.theguardian.com/international',
      'https://www.theverge.com/',
      'https://apnews.com/',
      'https://www.reuters.com/',
      'https://www.aljazeera.com/',
    ],
  },
  {
    id: 'film',
    label: 'Film & music',
    blurb: 'Posters, stills, sleeves and criticism.',
    pages: 50,
    depth: 2,
    images: 400,
    urls: [
      'https://letterboxd.com/films/popular/',
      'https://www.imdb.com/chart/top/',
      'https://www.theposterdb.com/',
      'https://www.fanart.tv/',
      'https://pitchfork.com/reviews/albums/',
      'https://www.discogs.com/explore',
      'https://www.albumoftheyear.org/',
    ],
  },
  {
    id: 'art-museums',
    label: 'Museums & art deep dive',
    blurb:
      'Collection portals and open-access archives — Art Institute of Chicago, V&A, Internet Archive, Met, Cleveland, Rijksmuseum, Smithsonian and Europeana.',
    pages: 90,
    depth: 2,
    images: 800,
    urls: [
      'https://www.artic.edu/collection',
      'https://collections.vam.ac.uk/',
      'https://archive.org/details/image',
      'https://www.metmuseum.org/art/collection',
      'https://www.clevelandart.org/art/collection',
      'https://www.rijksmuseum.nl/en/collection',
      'https://www.si.edu/explore',
      'https://www.europeana.eu/en/collections',
      'https://www.nga.gov/artworks.html',
      'https://www.getty.edu/art/collection/',
    ],
  },
  {
    id: 'illustration-anime',
    label: 'Illustration & anime art',
    blurb:
      'Huge tagged illustration indexes — Danbooru, Safebooru, Gelbooru, Konachan, Zerochan, ArtStation, DeviantArt and Pixiv. Add adult boards manually as needed.',
    pages: 80,
    depth: 2,
    images: 700,
    urls: [
      'https://danbooru.donmai.us/posts?tags=rating%3Ageneral',
      'https://safebooru.org/',
      'https://gelbooru.com/',
      'https://konachan.com/post',
      'https://www.zerochan.net/',
      'https://www.artstation.com/',
      'https://www.deviantart.com/',
      'https://www.pixiv.net/',
      'https://www.pinterest.com/',
    ],
  },
  {
    id: 'fashion-design',
    label: 'Fashion & costume',
    blurb:
      'Editorial, runway, street style and museum costume collections — Vogue, SSENSE, V&A fashion, Met Costume Institute and vintage pattern archives.',
    pages: 60,
    depth: 2,
    images: 500,
    urls: [
      'https://www.vogue.com/fashion-shows',
      'https://www.vogue.com/fashion',
      'https://www.ssense.com/en-us/editorial',
      'https://www.vam.ac.uk/collections/fashion',
      'https://www.metmuseum.org/about-the-met/collection-areas/the-costume-institute',
      'https://www.businessoffashion.com/',
      'https://www.harpersbazaar.com/fashion/',
      'https://www.dazeddigital.com/fashion',
    ],
  },
  {
    id: 'science-nature',
    label: 'Science & nature plates',
    blurb:
      'Space agencies, geological surveys, natural history and medical archives — NASA, ESA, NOAA, USGS, Wellcome Collection and biodiversity libraries.',
    pages: 60,
    depth: 2,
    images: 500,
    urls: [
      'https://images.nasa.gov/',
      'https://www.esa.int/ESA_Multimedia/Images',
      'https://www.noaa.gov/media-release?type=photos',
      'https://www.usgs.gov/products/multimedia-gallery',
      'https://wellcomecollection.org/search/images',
      'https://www.biodiversitylibrary.org/',
      'https://www.flickr.com/photos/spacex/',
      'https://www.nationalgeographic.com/',
    ],
  },
  {
    id: 'places-travel',
    label: 'Places, travel & architecture',
    blurb:
      'Cities, landscapes, interiors and travel archives — Unsplash, Pexels, Atlas Obscura, ArchDaily, Reddit EarthPorn and Wikimedia Commons.',
    pages: 70,
    depth: 2,
    images: 600,
    urls: [
      'https://unsplash.com/',
      'https://www.pexels.com/',
      'https://www.atlasobscura.com/',
      'https://www.archdaily.com/',
      'https://www.reddit.com/r/EarthPorn/',
      'https://www.reddit.com/r/CityPorn/',
      'https://www.reddit.com/r/ArchitecturePorn/',
      'https://commons.wikimedia.org/wiki/Commons:Featured_pictures',
      'https://www.lonelyplanet.com/',
    ],
  },
  {
    id: 'taste-sport',
    label: 'Food, still life & sport',
    blurb:
      'Tables, packaging, bakeries and stadium action — food photography, vintage labels, design archives, Olympic and action-sports feeds.',
    pages: 50,
    depth: 2,
    images: 450,
    urls: [
      'https://www.bonappetit.com/',
      'https://www.seriouseats.com/',
      'https://www.foodandwine.com/',
      'https://www.olympics.com/en/photos',
      'https://www.reddit.com/r/FoodPorn/',
      'https://www.reddit.com/r/sports/',
      'https://www.reddit.com/r/skateboarding/',
      'https://www.designspiration.com/',
    ],
  },
];
