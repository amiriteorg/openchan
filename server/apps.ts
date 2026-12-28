import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { tagContent } from '../src/lib/contentTags';
import { hostBlocked, itemBlocked } from './adminSettings';
import { fetchJson, stripHtml } from './util';

/**
 * App screens: how real apps and sites look, app by app (the "Apps" tab).
 *
 *   ios / ipad   App Store charts in six countries, plus Apple's open search for
 *                anything asked for that isn't here yet
 *   mac          the Mac App Store, by subject
 *   desktop      Flathub (open source desktop apps, plain window screenshots)
 *   web          WordPress.org themes (whole page designs)
 *
 * All public, keyless catalogues. Only addresses are kept (data/apps.db, a few MB);
 * pictures go through the image proxy like any other. The list lives in memory, so
 * searching it takes about a millisecond.
 */

export type Platform = 'ios' | 'mac' | 'desktop' | 'web';
export const PLATFORMS: { id: Platform; label: string }[] = [
  { id: 'ios', label: 'iPhone & iPad' },
  { id: 'mac', label: 'Mac' },
  { id: 'desktop', label: 'Linux' },
  { id: 'web', label: 'Web' },
];

export interface Shot {
  /** grid size and viewer size, at the source */
  s: string;
  l: string;
  w?: number;
  h?: number;
  /** an iPad screen of an iPhone app */
  pad?: boolean;
}
export interface AppEntry {
  id: string;
  platform: Platform;
  name: string;
  maker: string;
  genre: string;
  icon: string;
  url: string;
  blurb: string;
  /** how many people rated or installed it: orders the list */
  pop: number;
  shots: Shot[];
  at: number;
}

/* ---------------- parsers ---------------- */

interface ItunesApp {
  trackId?: number;
  trackName?: string;
  artistName?: string;
  sellerName?: string;
  primaryGenreName?: string;
  genres?: string[];
  artworkUrl512?: string;
  artworkUrl100?: string;
  trackViewUrl?: string;
  description?: string;
  userRatingCount?: number;
  screenshotUrls?: string[];
  ipadScreenshotUrls?: string[];
  kind?: string;
}
/** Apple's image server resizes by file name: .../320x480bb.jpg → fit inside this box. */
const apple = (u: string, w: number, h: number) => u.replace(/\/[^/]+$/, `/${w}x${h}bb.jpg`);

export function itunesApp(a: ItunesApp): AppEntry | null {
  if (!a.trackId || !a.trackName) return null;
  const mac = a.kind === 'mac-software';
  const phone = (a.screenshotUrls ?? []).slice(0, 10);
  const pad = mac ? [] : (a.ipadScreenshotUrls ?? []).slice(0, 6);
  const shots: Shot[] = [
    ...phone.map((u) => (mac ? { s: apple(u, 720, 720), l: apple(u, 2880, 1800) } : { s: apple(u, 600, 1300), l: apple(u, 1290, 2796) })),
    ...pad.map((u) => ({ s: apple(u, 720, 960), l: apple(u, 2048, 2732), pad: true })),
  ];
  if (!shots.length) return null;
  return {
    id: `${mac ? 'mac' : 'ios'}-${a.trackId}`,
    platform: mac ? 'mac' : 'ios',
    name: a.trackName.slice(0, 120),
    maker: (a.sellerName || a.artistName || '').slice(0, 80),
    genre: a.primaryGenreName || 'Other',
    icon: apple(a.artworkUrl512 || a.artworkUrl100 || '', 160, 160),
    url: (a.trackViewUrl || '').replace(/\?.*$/, ''),
    blurb: stripHtml(a.description ?? '').replace(/\s+/g, ' ').slice(0, 260),
    pop: a.userRatingCount ?? 0,
    shots,
    at: Date.now(),
  };
}

interface FlatHit { app_id?: string; name?: string; summary?: string; icon?: string; developer_name?: string; main_categories?: string | string[]; installs_last_month?: number }
interface FlatShot { sizes?: { width?: string; height?: string; src?: string }[] }
const FLAT_GENRE: Record<string, string> = {
  audiovideo: 'Photo & Video', graphics: 'Graphics & Design', network: 'Social Networking', office: 'Productivity', development: 'Developer Tools',
  education: 'Education', game: 'Games', utility: 'Utilities', system: 'Utilities', science: 'Education',
};
export function flathubApp(h: FlatHit, shots: FlatShot[]): AppEntry | null {
  if (!h.app_id || !h.name) return null;
  const list: Shot[] = [];
  for (const s of shots.slice(0, 8)) {
    const sizes = (s.sizes ?? []).filter((x) => x.src).sort((a, b) => Number(b.width) - Number(a.width));
    if (!sizes.length) continue;
    const big = sizes[0];
    const small = [...sizes].reverse().find((x) => Number(x.width) >= 600) ?? big;
    list.push({ s: small.src!, l: big.src!, w: Number(big.width) || undefined, h: Number(big.height) || undefined });
  }
  if (!list.length) return null;
  const cat = ([] as string[]).concat(h.main_categories ?? [])[0]?.toLowerCase() ?? '';
  return {
    id: `desktop-${h.app_id}`, platform: 'desktop', name: h.name, maker: h.developer_name ?? '', genre: FLAT_GENRE[cat] ?? 'Utilities', icon: h.icon ?? '',
    url: `https://flathub.org/apps/${h.app_id}`, blurb: (h.summary ?? '').slice(0, 260), pop: h.installs_last_month ?? 0, shots: list, at: Date.now(),
  };
}

interface WpTheme { name?: string; slug?: string; author?: { display_name?: string } | string; screenshot_url?: string; num_ratings?: number; homepage?: string; description?: string; tags?: Record<string, string> }
export function themeApp(t: WpTheme, rank: number): AppEntry | null {
  if (!t.slug || !t.name || !t.screenshot_url) return null;
  const u = t.screenshot_url.replace(/^\/\//, 'https://');
  const tags = Object.values(t.tags ?? {});
  const genre = tags.find((x) => /^(Blog|E-Commerce|Education|Entertainment|Food & Drink|Holiday|News|Photography|Portfolio)$/i.test(x)) ?? 'Website';
  return {
    id: `web-${t.slug}`, platform: 'web', name: t.name, maker: typeof t.author === 'object' ? (t.author.display_name ?? '') : (t.author ?? ''), genre, icon: '',
    url: t.homepage || `https://wordpress.org/themes/${t.slug}/`, blurb: stripHtml(t.description ?? '').replace(/\s+/g, ' ').slice(0, 260), pop: Math.max(1, 5000 - rank),
    shots: [{ s: u, l: u, w: 1200, h: 900 }], at: Date.now(),
  };
}

/* ---------------- the library ---------------- */

const words = (s: string) => s.toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '').split(/[^\p{L}\p{N}]+/u).filter(Boolean);

export class AppStore {
  private apps = new Map<string, AppEntry>();
  private db: DatabaseSync | null = null;
  private file: string;
  private hay = new Map<string, { name: string; words: string[]; rest: Set<string> }>();

  constructor(file = path.join(process.env.OPENCHAN_DATA_DIR || path.join(process.cwd(), 'data'), 'apps.db')) {
    this.file = file;
  }
  private open(): DatabaseSync {
    if (this.db) return this.db;
    if (this.file !== ':memory:') fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const db = new DatabaseSync(this.file);
    db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; CREATE TABLE IF NOT EXISTS apps (id TEXT PRIMARY KEY, data TEXT NOT NULL) WITHOUT ROWID; CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL) WITHOUT ROWID;');
    this.db = db;
    for (const r of db.prepare('SELECT data FROM apps').all() as { data: string }[]) this.remember(JSON.parse(r.data) as AppEntry);
    return db;
  }
  /** a name's first word → the apps called that: named() runs on every search */
  private byFirst = new Map<string, Set<string>>();
  private remember(a: AppEntry) {
    const was = this.hay.get(a.id)?.words[0];
    if (was) this.byFirst.get(was)?.delete(a.id);
    this.apps.set(a.id, a);
    const w = words(a.name);
    if (w[0]) (this.byFirst.get(w[0]) ?? this.byFirst.set(w[0], new Set()).get(w[0])!).add(a.id);
    this.hay.set(a.id, { name: w.join(' '), words: w, rest: new Set(words(`${a.maker} ${a.genre} ${a.blurb}`)) });
  }
  get size() {
    this.open();
    return this.apps.size;
  }
  put(list: (AppEntry | null)[]): number {
    const db = this.open();
    const ins = db.prepare('INSERT OR REPLACE INTO apps (id, data) VALUES (?, ?)');
    let n = 0;
    db.exec('BEGIN');
    try {
      for (const a of list) {
        if (!a) continue;
        // the same rules as every other picture; app stores don't sell what these forbid
        const t = tagContent({ source: 'apps', title: a.name, description: a.blurb, tags: [a.genre] } as never);
        if (t.forbidden || (t.item as { mature?: boolean }).mature) continue;
        // the same app from another country's chart: keep the entry with more ratings (its home market)
        const old = this.apps.get(a.id);
        if (old && old.pop > a.pop) continue;
        ins.run(a.id, JSON.stringify(a));
        this.remember(a);
        n++;
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    return n;
  }
  meta<T>(k: string): T | undefined {
    const r = this.open().prepare('SELECT v FROM meta WHERE k = ?').get(k) as { v: string } | undefined;
    return r ? (JSON.parse(r.v) as T) : undefined;
  }
  setMeta(k: string, v: unknown) {
    this.open().prepare('INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)').run(k, JSON.stringify(v));
  }

  private shown = (a: AppEntry) => !itemBlocked({ id: `app:${a.id}`, pageUrl: a.url, thumbUrl: a.shots[0]?.s }) && !hostBlocked('apps.apple.com');
  get(id: string): AppEntry | undefined {
    this.open();
    const a = this.apps.get(id);
    return a && this.shown(a) ? a : undefined;
  }

  /** Name matches first, then maker, genre and description; popular ones first within each. */
  search(opts: { q?: string; platform?: string; genre?: string; limit?: number; offset?: number }): { apps: AppEntry[]; total: number; genres: { id: string; n: number }[] } {
    this.open();
    const q = words(opts.q ?? '');
    const phrase = q.join(' ');
    const hits: { a: AppEntry; s: number }[] = [];
    const genres = new Map<string, number>();
    for (const a of this.apps.values()) {
      if (opts.platform && a.platform !== opts.platform) continue;
      let s = Math.log10(a.pop + 1);
      if (q.length) {
        const h = this.hay.get(a.id)!;
        let inName = 0;
        let elsewhere = 0;
        for (const w of q) {
          if (h.words.some((x) => x === w || (w.length > 2 && x.startsWith(w)))) inName++;
          else if (h.rest.has(w) || h.rest.has(`${w}s`)) elsewhere++;
        }
        if (inName + elsewhere < q.length) continue;
        s += 4 * inName + 1.5 * elsewhere + (h.name === phrase ? 12 : h.name.startsWith(phrase) ? 6 : 0);
      }
      genres.set(a.genre, (genres.get(a.genre) ?? 0) + 1);
      if (opts.genre && a.genre !== opts.genre) continue;
      if (this.shown(a)) hits.push({ a, s });
    }
    hits.sort((x, y) => y.s - x.s || (x.a.id < y.a.id ? -1 : 1));
    // with no search, the charts of six countries and four platforms take turns
    const list = q.length || opts.platform ? hits.map((x) => x.a) : interleaveBy(hits.map((x) => x.a), (a) => a.platform);
    const offset = opts.offset ?? 0;
    return {
      apps: list.slice(offset, offset + (opts.limit ?? 24)),
      total: list.length,
      genres: [...genres].sort((a, b) => b[1] - a[1]).slice(0, 24).map(([id, n]) => ({ id, n })),
    };
  }

  /** The app someone means when they type its name, or nothing. */
  named(q: string): AppEntry | undefined {
    this.open();
    const w = words(q);
    const phrase = w.join(' ');
    if (phrase.length < 3) return undefined;
    const exact = (a: AppEntry) => Number(this.hay.get(a.id)!.name === phrase);
    // the phone app is the one people mean when there are several, then the exact name, then the popular one
    const apps = [...(this.byFirst.get(w[0]) ?? [])]
      .map((id) => this.apps.get(id)!)
      .filter((a) => a.pop > 20_000 && this.shown(a))
      .sort((a, b) => Number(b.platform === 'ios') - Number(a.platform === 'ios') || exact(b) - exact(a) || b.pop - a.pop);
    return apps.find((a) => {
      const name = this.hay.get(a.id)!.name;
      // "spotify" for "Spotify: Music and Podcasts", never "music" for some app called Music
      return (name === phrase || (name.startsWith(`${phrase} `) && /^[^:–—-]+[:–—-]/.test(a.name) && words(a.name.split(/[:–—-]/)[0]).join(' ') === phrase));
    });
  }
  close() {
    this.db?.close();
    this.db = null;
  }
}

function interleaveBy<T>(list: T[], key: (t: T) => string): T[] {
  const lanes = new Map<string, T[]>();
  for (const t of list) (lanes.get(key(t)) ?? lanes.set(key(t), []).get(key(t))!).push(t);
  // phones lead (three of every five), the others share the rest
  const order = ['ios', 'ios', 'web', 'ios', 'mac', 'ios', 'ios', 'desktop'];
  const at = new Map<string, number>();
  const out: T[] = [];
  for (let miss = 0, i = 0; miss < order.length; i++) {
    const k = order[i % order.length];
    const n = at.get(k) ?? 0;
    const t = lanes.get(k)?.[n];
    if (!t) {
      miss++;
      continue;
    }
    miss = 0;
    at.set(k, n + 1);
    out.push(t);
  }
  return out;
}

export const appStore = new AppStore();

/* ---------------- filling it ---------------- */

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms).unref());
/** Apple allows about 20 calls a minute: everything asked of it goes through one line, visitors first. */
let appleFree = 0;
async function appleJson<T>(url: string, urgent = false): Promise<T> {
  const gap = urgent ? 0 : 4500;
  const at = Math.max(Date.now(), appleFree + gap);
  if (urgent && at - Date.now() > 4000) throw new Error('busy');
  appleFree = Math.max(appleFree, at) + (urgent ? 1500 : 0);
  if (at > Date.now()) await wait(at - Date.now());
  return fetchJson<T>(url, { timeout: 9000 });
}

// every App Store category but Games: a game's store pictures are posters, not screens
const GENRES = [6000, 6002, 6003, 6004, 6005, 6006, 6007, 6008, 6009, 6010, 6011, 6012, 6013, 6015, 6016, 6017, 6018, 6020, 6023, 6024, 6026, 6027];
const COUNTRIES = ['us', 'jp', 'de', 'gb', 'fr', 'kr'];
const MAC_TERMS = ['design', 'photo editor', 'video', 'music', 'writing', 'notes', 'calendar', 'email', 'developer', 'code', 'terminal', 'finance', 'productivity', 'todo', 'weather', 'pdf', 'screenshot', 'menu bar', 'drawing', '3d', 'font', 'color', 'database', 'git', 'markdown', 'reader', 'news', 'health', 'focus', 'timer', 'mind map', 'project', 'diagram', 'backup', 'browser', 'chat', 'podcast', 'photos', 'cad', 'icon'];
const WEEK = 7 * 86400_000;

type Step = { key: string; run: () => Promise<(AppEntry | null)[]> };
function steps(): Step[] {
  const out: Step[] = [];
  const ids = (d: { feed?: { entry?: unknown } }) =>
    ([] as { id?: { attributes?: Record<string, string> } }[]).concat((d.feed?.entry as never) ?? []).map((e) => e.id?.attributes?.['im:id']).filter((x): x is string => !!x);
  for (const c of COUNTRIES)
    for (const g of GENRES)
      for (const chart of c === 'us' ? ['topfreeapplications', 'topgrossingapplications', 'toppaidapplications'] : ['topfreeapplications'])
        out.push({
          key: `ios:${c}:${g}:${chart}`,
          run: async () => {
            const list = ids(await appleJson(`https://itunes.apple.com/${c}/rss/${chart}/limit=100/genre=${g}/json`)).filter((id) => {
              const have = appStore.get(`ios-${id}`);
              return !have || Date.now() - have.at > WEEK;
            });
            if (!list.length) return [];
            const d = await appleJson<{ results?: ItunesApp[] }>(`https://itunes.apple.com/lookup?id=${list.join(',')}&country=${c}`);
            return (d.results ?? []).map(itunesApp);
          },
        });
  for (const t of MAC_TERMS)
    out.push({ key: `mac:${t}`, run: async () => ((await appleJson<{ results?: ItunesApp[] }>(`https://itunes.apple.com/search?term=${encodeURIComponent(t)}&entity=macSoftware&limit=60&country=us`)).results ?? []).map(itunesApp) });
  for (let p = 1; p <= 10; p++)
    out.push({
      key: `web:${p}`,
      run: async () => {
        await wait(2000);
        const d = await fetchJson<{ themes?: WpTheme[] }>(`https://api.wordpress.org/themes/info/1.2/?action=query_themes&request[per_page]=100&request[page]=${p}&request[browse]=popular&request[fields][tags]=1&request[fields][description]=1`, { timeout: 20_000 });
        return (d.themes ?? []).map((t, i) => themeApp(t, (p - 1) * 100 + i));
      },
    });
  for (let p = 1; p <= 8; p++)
    out.push({
      key: `desktop:${p}`,
      run: async () => {
        const d = await fetchJson<{ hits?: FlatHit[] }>(`https://flathub.org/api/v2/collection/popular?page=${p}&per_page=100`, { timeout: 20_000 });
        const list: (AppEntry | null)[] = [];
        for (const h of d.hits ?? []) {
          if (!h.app_id || /game/i.test(String(h.main_categories))) continue;
          await wait(1200);
          const a = await fetchJson<{ screenshots?: FlatShot[] }>(`https://flathub.org/api/v2/appstream/${encodeURIComponent(h.app_id)}`, { timeout: 12_000 }).catch(() => null);
          if (a) list.push(flathubApp(h, a.screenshots ?? []));
        }
        return list;
      },
    });
  // turn by turn, so every platform has something within minutes
  const by = new Map<string, Step[]>();
  for (const s of out) {
    const k = s.key.split(':')[0];
    (by.get(k) ?? by.set(k, []).get(k)!).push(s);
  }
  const mixed: Step[] = [];
  while ([...by.values()].some((l) => l.length)) for (const [k, l] of by) mixed.push(...l.splice(0, k === 'ios' ? 3 : 1));
  return mixed;
}

let started = false;
export function startApps() {
  if (started || process.env.OPENCHAN_APPS === '0') return;
  started = true;
  void (async () => {
    await wait(20_000);
    for (;;) {
      const done = appStore.meta<Record<string, number>>('done') ?? {};
      for (const s of steps()) {
        if (Date.now() - (done[s.key] ?? 0) < WEEK) continue;
        try {
          appStore.put(await s.run());
          done[s.key] = Date.now();
          appStore.setMeta('done', done);
        } catch (err) {
          console.error(`[apps] ${s.key}:`, err instanceof Error ? err.message : err);
          await wait(30_000);
        }
      }
      await wait(3600_000);
    }
  })();
}

const asked = new Map<string, Promise<void>>();
/** Something the library has little on: ask Apple's own search, once per wording. */
export function lookFor(q: string, platform?: string): Promise<void> {
  const mac = platform === 'mac';
  if (platform && platform !== 'ios' && !mac) return Promise.resolve();
  const key = `${mac ? 'mac' : 'ios'}:${words(q).join(' ')}`;
  if (key.length < 6) return Promise.resolve();
  let p = asked.get(key);
  if (!p) {
    p = appleJson<{ results?: ItunesApp[] }>(`https://itunes.apple.com/search?term=${encodeURIComponent(q.slice(0, 60))}&entity=${mac ? 'macSoftware' : 'software'}&limit=50&country=us`, true)
      .then((d) => void appStore.put((d.results ?? []).filter((a) => a.primaryGenreName !== 'Games').map(itunesApp)))
      .catch(() => void asked.delete(key));
    asked.set(key, p);
    if (asked.size > 3000) asked.delete(asked.keys().next().value!);
  }
  return p;
}

/** Searches that are about interfaces: the results page leads with a row of apps. */
export const UI_INTENT = /\b(ui|ux|app|apps|screen|screens|onboarding|dashboard|login|sign ?up|sign ?in|paywall|checkout|settings page|mobile design|web ?design|interface|landing page|website|profile page|empty state|chat ui|wireframe)\b/i;
export const uiWords = (q: string) =>
  q.replace(/\b(ui|ux|apps?|screens?|mobile|design|interface|web ?design|website|ideas?|inspiration|examples?|page|kit|dark mode)\b/gi, ' ').replace(/\s+/g, ' ').trim();
