import type { WebImage, WebSourceId } from '../src/types';
import { danbooruItems, wikimediaItems, wikimediaRequest, type DanbooruPost } from './sources';
import { feedPool } from './foryouApi';
import { ngaStep } from './galleries';
import { e621Items, moebooruItems, type E621Post, type MoebooruPost } from './moreSources';
import { fetchJson } from './util';
import { DERPI, FURBOORU, XBOORU, dapiItems, philomenaItems, type DapiPost, type PhilomenaImage, type PhilomenaSite } from './cornerSources';

/**
 * Walks: a whole board read newest to oldest, a page at a time, by post id.
 *
 * Keyword lanes ask a source the same few thousand words and stop when the
 * words run out; a board with millions of rated posts can simply be read in
 * order instead. Each step asks for the page just older than the oldest post
 * seen so far (`before`), so a walk keeps its place across restarts, never
 * skips or repeats a page, and needs no vocabulary. Used by the 18+ crawl
 * (server/bulk.ts): what's kept is still judged there, and every page passes
 * the minors check in the item mappers before it gets that far.
 */
export interface Walk {
  /** lane id: `walk:<source>:<what>` */
  id: string;
  source: WebSourceId;
  label: string;
  /** minimum gap between requests, ms (each well under the site's published limit) */
  gap: number;
  /** the page older than `before` (undefined: from the newest), and the next `before` */
  step(before: number | undefined): Promise<{ items: WebImage[]; next?: number }>;
}

const lowest = (ids: (number | undefined)[]): number | undefined => {
  const n = ids.filter((x): x is number => typeof x === 'number' && x > 0);
  return n.length ? Math.min(...n) : undefined;
};

/** Danbooru: `page=b<id>` reads before an id without a page limit; 200 a page. */
function danbooruWalk(rating: 'e' | 'q' | 's', gap = 4000): Walk {
  return {
    id: `walk:danbooru:${rating}`,
    source: 'danbooru',
    label: `Danbooru, every ${rating === 'e' ? 'explicit' : rating === 'q' ? 'questionable' : 'sensitive'} post`,
    gap,
    async step(before) {
      const params = new URLSearchParams({ tags: `rating:${rating}`, limit: '200', page: before ? `b${before}` : '1' });
      const posts = await fetchJson<DanbooruPost[]>(`https://danbooru.donmai.us/posts.json?${params}`, { timeout: 20_000 });
      const list = Array.isArray(posts) ? posts : [];
      return { items: danbooruItems(list, `rating:${rating}`), next: lowest(list.map((p) => p.id)) };
    },
  };
}

/** e621: the same `page=b<id>`, 320 a page; its API asks for at most two requests a second. */
function e621Walk(rating: 'e' | 'q', gap = 4000): Walk {
  return {
    id: `walk:e621:${rating}`,
    source: 'e621',
    label: `e621, every ${rating === 'e' ? 'explicit' : 'questionable'} post`,
    gap,
    async step(before) {
      // the site's own blacklist for minors, on top of ours (src/lib/minors.ts runs on every post)
      const params = new URLSearchParams({ tags: `rating:${rating} -young -cub -loli -shota`, limit: '320', page: before ? `b${before}` : '1' });
      // the API answers with a bare array now (it was { posts: [...] })
      const data = await fetchJson<E621Post[] | { posts?: E621Post[] }>(`https://e621.net/posts.json?${params}`, { timeout: 20_000 });
      const list = Array.isArray(data) ? data : (data.posts ?? []);
      return { items: e621Items('e621.net', list, `rating:${rating}`), next: lowest(list.map((p) => p.id)) };
    },
  };
}

/** Moebooru (yande.re, Konachan): `id:<N` in the tags, 100 a page. */
function moebooruWalk(id: 'yandere' | 'konachan', label: string, host: string, rating: 'e' | 'q', gap = 4000): Walk {
  return {
    id: `walk:${id}:${rating}`,
    source: id,
    label: `${label}, every ${rating === 'e' ? 'explicit' : 'questionable'} post`,
    gap,
    async step(before) {
      const tags = `rating:${rating}${before ? ` id:<${before}` : ''}`;
      const params = new URLSearchParams({ tags, limit: '100' });
      const posts = await fetchJson<MoebooruPost[]>(`https://${host}/post.json?${params}`, { timeout: 20_000 });
      const list = Array.isArray(posts) ? posts : [];
      return { items: moebooruItems({ id, label, host }, list, `rating:${rating}`), next: lowest(list.map((p) => p.id)) };
    },
  };
}

/** Xbooru (Gelbooru 0.2): `id:<N` in the tags, 100 a page. */
function xbooruWalk(gap = 4000): Walk {
  return {
    id: 'walk:xbooru:e',
    source: 'xbooru',
    label: 'Xbooru, every explicit post',
    gap,
    async step(before) {
      const params = new URLSearchParams({ page: 'dapi', s: 'post', q: 'index', json: '1', limit: '100', tags: `rating:explicit${before ? ` id:<${before}` : ''}` });
      const data = await fetchJson<DapiPost[] | ''>(`${XBOORU.api}/index.php?${params}`, { timeout: 20_000 }).catch((e) => {
        if (e instanceof SyntaxError) return [] as DapiPost[];
        throw e;
      });
      const list = Array.isArray(data) ? data : [];
      return { items: dapiItems(XBOORU, list, 'rating:explicit'), next: lowest(list.map((p) => Number(p.id))) };
    },
  };
}

/** Philomena (Derpibooru, Furbooru): `id.lt:N`, sorted by id, 50 a page. */
function philomenaWalk(site: PhilomenaSite, gap = 2500): Walk {
  return {
    id: `walk:${site.id}:e`,
    source: site.id,
    label: `${site.label}, every explicit and questionable post`,
    gap,
    async step(before) {
      const q = `(explicit || questionable)${before ? `, id.lt:${before}` : ''}`;
      const params = new URLSearchParams({ q, sf: 'id', sd: 'desc', per_page: '50', filter_id: String(site.everything) });
      const data = await fetchJson<{ images?: PhilomenaImage[] }>(`https://${site.host}/api/v1/json/search/images?${params}`, { timeout: 20_000 });
      const list = data.images ?? [];
      return { items: philomenaItems(site, list, 'explicit'), next: lowest(list.map((p) => p.id)) };
    },
  };
}

/**
 * The 18+ crawl's walks, biggest boards first. A request every 4 s each (about
 * 300,000 pictures an hour in all): at twice that, the index's writes crowded the
 * disk enough that searches slowed for everyone.
 */
export function adultWalks(): Walk[] {
  return [
    danbooruWalk('e'),
    danbooruWalk('q'),
    e621Walk('e'),
    e621Walk('q'),
    // yande.re turned busy at a request every 2.5 s per walk: half that
    moebooruWalk('yandere', 'yande.re', 'yande.re', 'e', 5000),
    moebooruWalk('yandere', 'yande.re', 'yande.re', 'q', 5000),
    moebooruWalk('konachan', 'Konachan', 'konachan.com', 'e'),
    moebooruWalk('konachan', 'Konachan', 'konachan.com', 'q'),
    xbooruWalk(),
    // (not Derpibooru and Furbooru: one operator, and it shut our address out within
    // minutes of two walks and two keyword lanes; their keyword lanes are slowed instead)
  ];
}

/** Kept for a slower day: Philomena walks (see adultWalks). */
export function philomenaWalks(): Walk[] {
  return [philomenaWalk(DERPI, 15_000), philomenaWalk(FURBOORU, 15_000)];
}

/**
 * The pictures Wikimedia Commons' own reviewers picked: about 23,000 featured pictures and
 * 480,000 quality images, newest first. `before` is the time a file joined the category,
 * as a number (20261227180012).
 */
function commonsWalk(id: string, category: string, tag: string, gap: number): Walk {
  return {
    id: `walk:wikimedia:${id}`,
    source: 'wikimedia',
    label: `Wikimedia Commons, every ${tag}`,
    gap,
    async step(before) {
      const params = new URLSearchParams({
        action: 'query', generator: 'categorymembers', gcmtitle: `Category:${category}`, gcmtype: 'file', gcmsort: 'timestamp', gcmdir: 'older', gcmlimit: '50',
        prop: 'imageinfo', iiprop: 'url|size|mime|extmetadata', iiurlwidth: '960', format: 'json',
      });
      if (before) params.set('gcmstart', String(before));
      const data = await wikimediaRequest(params);
      const more = (data as { continue?: { gcmcontinue?: string } }).continue?.gcmcontinue;
      let next = more ? Number(more.replace(/\|.*$/, '').replace(/\D/g, '').slice(0, 14)) || undefined : undefined;
      // fifty files filed in the same second would be read for ever: step past it
      if (next && next === before) next--;
      const items = wikimediaItems(Object.values(data.query?.pages ?? {}), '', [tag]);
      // the featured ones go straight to the home feed's pool as well
      if (id === 'featured') feedPool(items.filter((x) => !x.mature));
      return { items, next };
    },
  };
}

/** The main crawl's walks: collections people chose, whole, beside the keyword lanes. */
export function mainWalks(): Walk[] {
  return [
    commonsWalk('featured', 'Featured_pictures_on_Wikimedia_Commons', 'featured picture', 6000),
    commonsWalk('quality', 'Quality_images', 'quality image', 8000),
    {
      id: 'walk:nga',
      source: 'nga',
      label: 'National Gallery of Art, open data',
      gap: 5000,
      step: (before) => ngaStep(before ?? 0),
    },
  ];
}
