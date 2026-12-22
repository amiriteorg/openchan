import { useEffect, useState, useSyncExternalStore } from 'react';
import { auth, type Collection, type Me, type Pin } from './api';
import type { AdminTab } from './admin';

/** the edit key this browser holds for a canvas (see canvas/client.ts: oc.canvases) */
function canvasKeyFor(id: string): string | undefined {
  try {
    const list = JSON.parse(localStorage.getItem('oc.canvases') || '[]') as { id: string; key: string }[];
    return list.find((c) => c.id === id)?.key;
  } catch {
    return undefined;
  }
}
import { cameBack, restoreScroll, savedScroll } from './history';
import { merge3 } from './merge';

/* ---------- routing (hash, so it never collides with jschan paths) ---------- */

/** What someone does with pictures, told to the taste store (taste.ts plugs itself in). */
export const signals: { note: (pin: Pin, s: 'save' | 'unsave' | 'collect' | 'download' | 'post' | 'similar' | 'look' | 'study' | 'less') => void; search: (q: string) => void } = {
  note: () => {},
  search: () => {},
};

export type Route =
  | { name: 'feed'; q?: string }
  | { name: 'boards'; board?: string }
  | { name: 'thread'; board: string; id: number }
  | { name: 'saved'; collection?: string }
  | { name: 'admin'; tab?: AdminTab }
  | { name: 'log' }
  | { name: 'canvas'; id: string; key?: string }
  | { name: 'canvases' }
  | { name: 'apps'; id?: string; q?: string; platform?: string; genre?: string }
  | { name: 'pens' }
  | { name: 'pen'; id: string; key?: string }
  | { name: 'connect' }
  | { name: 'account' };

export function parseRoute(hash = location.hash): Route {
  if (location.pathname === '/account') return { name: 'account' };
  const [path, qs] = hash.replace(/^#\/?/, '').split('?');
  // a mangled link ("%E0%A4%A") mustn't blank the app
  const dec = (x: string) => {
    try {
      return decodeURIComponent(x);
    } catch {
      return x;
    }
  };
  const seg = path.split('/').filter(Boolean).map(dec);
  if (seg[0] === 'saved') return { name: 'saved', collection: seg[1] };
  if (seg[0] === 'admin') return { name: 'admin', tab: seg[1] as AdminTab | undefined };
  if (seg[0] === 'log') return { name: 'log' };
  if (seg[0] === 'canvases') return { name: 'canvases' };
  if (seg[0] === 'canvas' && seg[1]) return { name: 'canvas', id: seg[1], key: new URLSearchParams(qs || '').get('key') || canvasKeyFor(seg[1]) };
  if (seg[0] === 'apps') {
    const sp = new URLSearchParams(qs || '');
    return { name: 'apps', id: seg[1], q: sp.get('q') || undefined, platform: sp.get('platform') || undefined, genre: sp.get('genre') || undefined };
  }
  if (seg[0] === 'pens') return { name: 'pens' };
  if (seg[0] === 'pen') return { name: 'pen', id: seg[1] || 'new', key: new URLSearchParams(qs || '').get('key') || undefined };
  if (seg[0] === 'connect') return { name: 'connect' };
  if (seg[0] === 'boards') return { name: 'boards', board: seg[1] };
  if (seg[0] === 't' && seg[1] && seg[2]) return { name: 'thread', board: seg[1], id: Number(seg[2]) };
  const q = new URLSearchParams(qs || '').get('q') || undefined;
  return { name: 'feed', q };
}

// absolute ("/#/…") so links also work from the real /account path
export const href = {
  feed: (q?: string) => (q ? `/#/?q=${encodeURIComponent(q)}` : '/#/'),
  /** "More like these": a feed from a set of pictures (the indexed ones; board posts aren't) */
  likeThese: (pins: { id: string; thread?: unknown }[]) => {
    const ids: string[] = [];
    let len = 0;
    for (const p of pins) {
      if (p.thread || /\s/.test(p.id) || ids.length >= 16 || len + p.id.length > 1800) continue;
      ids.push(p.id);
      len += p.id.length + 1;
    }
    return ids.length ? `/#/?q=${encodeURIComponent(`like:${ids.join(' ')}`)}` : undefined;
  },
  boards: (b?: string) => (b ? `/#/boards/${b}` : '/#/boards'),
  thread: (b: string, id: number) => `/#/t/${b}/${id}`,
  saved: () => '/#/saved',
  collection: (id: string) => `/#/saved/${id}`,
  account: () => '/account',
  admin: (tab?: AdminTab) => (tab && tab !== 'overview' ? `/#/admin/${tab}` : '/#/admin'),
  log: () => '/#/log',
  canvases: () => '/#/canvases',
  apps: (o: { q?: string; platform?: string; genre?: string } = {}) => {
    const p = new URLSearchParams(Object.entries(o).filter((e): e is [string, string] => !!e[1]));
    return `/#/apps${p.size ? `?${p}` : ''}`;
  },
  app: (id: string) => `/#/apps/${encodeURIComponent(id)}`,
  pens: () => '/#/pens',
  pen: (id: string) => `/#/pen/${id}`,
  connect: () => '/#/connect',
};

export function useRoute(): Route {
  const [r, setR] = useState(parseRoute);
  useEffect(() => {
    const on = () => {
      // back / forward returns to where you were; a new page starts at the top
      const y = cameBack() ? savedScroll() : 0;
      setR(parseRoute());
      restoreScroll(y);
    };
    addEventListener('hashchange', on);
    return () => removeEventListener('hashchange', on);
  }, []);
  return r;
}

/* ---------- tiny persisted stores ---------- */

/* ---------- feed cache: last results per search, for an instant first paint ---------- */

const FEEDS_KEY = 'oc.feeds';
const FEEDS_MAX = 8;
type FeedEntry = { at: number; pins: Pin[] };

/** Read from storage once per page load; writes go to memory at once and to storage when idle. */
let feeds: Record<string, FeedEntry> | null = null;
function readFeeds(): Record<string, FeedEntry> {
  if (feeds) return feeds;
  try {
    const v = JSON.parse(localStorage.getItem(FEEDS_KEY) || '{}');
    feeds = v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch {
    feeds = {};
  }
  return feeds!;
}

let flushQueued = false;
function flushFeeds() {
  flushQueued = false;
  try {
    localStorage.setItem(FEEDS_KEY, JSON.stringify(feeds ?? {}));
  } catch {
    clearFeedCache(); // never let a cache crowd out saves
  }
}

/**
 * A few recent searches, in one bounded key. (It used to be a key per search,
 * which filled the browser's storage until saves silently stopped sticking.)
 * Kept in memory: parsing and re-writing ~0.5 MB of JSON on every feed switch
 * showed up as a long task on phones.
 */
addEventListener('pagehide', () => flushQueued && flushFeeds());

export const feedCache = {
  get(key: string): Pin[] {
    const e = readFeeds()[key];
    return Array.isArray(e?.pins) ? e.pins : [];
  },
  put(key: string, pins: Pin[]) {
    const all = readFeeds();
    all[key] = { at: Date.now(), pins: pins.slice(0, 60) };
    const keys = Object.keys(all).sort((a, b) => all[b].at - all[a].at);
    for (const k of keys.slice(FEEDS_MAX)) delete all[k];
    if (flushQueued) return;
    flushQueued = true;
    const idle = (cb: () => void) => (typeof requestIdleCallback === 'function' ? requestIdleCallback(cb, { timeout: 5000 }) : setTimeout(cb, 1500));
    idle(flushFeeds);
  },
};

export function clearFeedCache() {
  feeds = null;
  try {
    localStorage.removeItem(FEEDS_KEY);
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k?.startsWith('oc.feed:')) localStorage.removeItem(k);
    }
  } catch {
    /* private mode */
  }
}
// one-time cleanup of the old per-search keys
try {
  if (Object.keys(localStorage).some((k) => k.startsWith('oc.feed:'))) clearFeedCache();
} catch {
  /* private mode */
}

/* ---------- tiny persisted stores ---------- */

/** Set while applying a change made in another tab (so it isn't pushed to the server twice). */
export let fromOtherTab = false;

export function persisted<T>(key: string, initial: T) {
  const read = (raw: string | null): T => {
    try {
      const parsed = raw ? (JSON.parse(raw) as unknown) : null;
      // a stored "null" or a value of the wrong shape falls back to the default
      if (parsed !== null && Array.isArray(parsed) === Array.isArray(initial) && typeof parsed === typeof initial) return parsed as T;
    } catch {
      /* corrupt */
    }
    return initial;
  };
  let value: T = initial;
  try {
    value = read(localStorage.getItem(key));
  } catch {
    /* private mode */
  }
  const subs = new Set<() => void>();
  // another tab saved, unsaved or edited: follow it instead of overwriting it later
  addEventListener('storage', (e) => {
    if (e.key !== key || e.storageArea !== localStorage) return;
    value = read(e.newValue);
    fromOtherTab = true;
    try {
      subs.forEach((f) => f());
    } finally {
      fromOtherTab = false;
    }
  });
  return {
    get: () => value,
    set(next: T) {
      value = next;
      const raw = JSON.stringify(next);
      try {
        localStorage.setItem(key, raw);
      } catch {
        // storage full: drop the disposable feed cache and try once more
        clearFeedCache();
        try {
          localStorage.setItem(key, raw);
        } catch (err) {
          console.warn(`openchan: could not keep ${key}`, err);
        }
      }
      subs.forEach((f) => f());
    },
    subscribe(f: () => void) {
      subs.add(f);
      return () => subs.delete(f);
    },
  };
}

export function memory<T>(initial: T) {
  let value = initial;
  const subs = new Set<() => void>();
  return {
    get: () => value,
    set(next: T) {
      value = next;
      subs.forEach((f) => f());
    },
    subscribe(f: () => void) {
      subs.add(f);
      return () => subs.delete(f);
    },
  };
}

/** undefined = not checked yet, null = signed out */
export const userStore = memory<Me | null | undefined>(undefined);

export const savedStore = persisted<Pin[]>('oc.saved', []);
export const matureStore = persisted<boolean>('oc.18', false);
/** show images with evidence of AI generation (hidden by default) */
export const showAiStore = persisted<boolean>('oc.ai', false);
/** Videos: clips stream from their source through openchan (never stored); off until asked for */
export const videoStore = persisted<boolean>('oc.video', false);
export const collectionsStore = persisted<Collection[]>('oc.collections', []);
/** show warned (graphic, CW) pictures without the blur */
export const unblurStore = persisted<boolean>('oc.unblur', false);

/** Warned pictures opened this session (tap to view): stay open while you browse. */
const revealed = memory<ReadonlySet<string>>(new Set());
export const reveal = (id: string) => revealed.set(new Set(revealed.get()).add(id));
export function useVeiled(pin: Pin | undefined): boolean {
  const unblur = useSyncExternalStore(unblurStore.subscribe, unblurStore.get);
  const open = useSyncExternalStore(revealed.subscribe, () => !!pin && revealed.get().has(pin.id));
  return !!pin?.warn && !unblur && !open;
}

export function useStore<T>(s: { get: () => T; subscribe: (f: () => void) => () => void }): T {
  return useSyncExternalStore(s.subscribe, s.get, s.get);
}

/** Same picture? by id, or by any shared canonical image key. */
export function samePin(a: Pin, b: Pin): boolean {
  if (a.id === b.id) return true;
  const ka = a.keys ?? [];
  return !!b.keys?.some((k) => ka.includes(k));
}

export function toggleSaved(pin: Pin) {
  const list = savedStore.get();
  signals.note(pin, list.some((p) => samePin(p, pin)) ? 'unsave' : 'save');
  savedStore.set(list.some((p) => samePin(p, pin)) ? list.filter((p) => !samePin(p, pin)) : [pin, ...list]);
}

export function timeAgo(iso: string): string {
  const s = (Date.now() - Date.parse(iso)) / 1000;
  if (s < 60) return 'now';
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)}d`;
  return new Date(iso).toLocaleDateString();
}

/** Is this picture saved? One subscription per tile that only fires when its own answer changes. */
let savedIds = new Set<string>();
let savedKeys = new Set<string>();
const indexSaved = () => {
  const list = savedStore.get();
  savedIds = new Set(list.map((p) => p.id));
  savedKeys = new Set(list.flatMap((p) => p.keys ?? []));
};
indexSaved();
savedStore.subscribe(indexSaved);
export const isSaved = (pin: Pin) => savedIds.has(pin.id) || !!pin.keys?.some((k) => savedKeys.has(k));
export function useIsSaved(pin: Pin | undefined): boolean {
  return useSyncExternalStore(savedStore.subscribe, () => !!pin && isSaved(pin));
}

/* ---------- account session + Saved sync ---------- */

const baseKey = (user: string, what: string) => `oc.sync.${what}.${user}`;
function readBase(user: string, what: string): Set<string> {
  try {
    const v = JSON.parse(localStorage.getItem(baseKey(user, what)) || '[]');
    return new Set(Array.isArray(v) ? v.map(String) : []);
  } catch {
    return new Set();
  }
}
function writeBase(user: string, what: string, ids: string[]) {
  try {
    localStorage.setItem(baseKey(user, what), JSON.stringify(ids));
  } catch {
    /* full: the next sync just merges by union */
  }
}

let pushTimer: ReturnType<typeof setTimeout> | undefined;
let syncing = false;
let lastSync = 0;

async function syncNow(user: Me) {
  if (syncing) return;
  syncing = true;
  try {
    const server = await auth.getSaved();
    const saved = merge3(savedStore.get().filter(Boolean), server.filter(Boolean), readBase(user.username, 'saved'), (p) => p.id);
    savedStore.set(saved);
    if (saved.length !== server.length || saved.some((p, i) => p.id !== server[i]?.id)) await auth.putSaved(saved);
    writeBase(user.username, 'saved', saved.map((p) => p.id));

    const remote = await auth.getCollections();
    const all = merge3(collectionsStore.get(), remote, readBase(user.username, 'coll'), (c) => c.id, (l, r) => (r.updated > l.updated ? r : l)).sort(
      (a, b) => b.updated - a.updated,
    );
    collectionsStore.set(all);
    await auth.putCollections(all);
    writeBase(user.username, 'coll', all.map((c) => c.id));
    lastSync = Date.now();
  } catch {
    /* offline: keep local */
  } finally {
    syncing = false;
  }
}

export async function signedIn(user: Me | null) {
  userStore.set(user);
  if (user) await syncNow(user);
}

// picks up what another device changed when you come back to the tab
addEventListener('visibilitychange', () => {
  const user = userStore.get();
  if (document.visibilityState === 'visible' && user && Date.now() - lastSync > 60_000) void syncNow(user);
});

savedStore.subscribe(() => {
  const user = userStore.get();
  if (syncing || fromOtherTab || !user) return;
  clearTimeout(pushTimer);
  pushTimer = setTimeout(() => {
    const list = savedStore.get();
    auth.putSaved(list).then(() => writeBase(user.username, 'saved', list.map((p) => p.id)), () => {});
  }, 800);
});

let collTimer: ReturnType<typeof setTimeout> | undefined;
collectionsStore.subscribe(() => {
  const user = userStore.get();
  if (syncing || fromOtherTab || !user) return;
  clearTimeout(collTimer);
  collTimer = setTimeout(() => {
    const list = collectionsStore.get();
    auth.putCollections(list).then(() => writeBase(user.username, 'coll', list.map((c) => c.id)), () => {});
  }, 900);
});

export function loadSession() {
  auth.me().then(signedIn, () => userStore.set(null));
}

/* ---------- global "post" sheet ---------- */

export interface PostDraft {
  pins: Pin[];
  /** files ready to attach (e.g. a canvas exported as a picture) */
  files?: File[];
  /** preselect this board (e.g. when posting from inside it) */
  board?: string;
  subject?: string;
  message?: string;
}
export const postStore = memory<PostDraft | null>(null);
export const openPost = (draft: PostDraft = { pins: [] }) => postStore.set(draft);

/* ---------- one-handed layout ---------- */

export type Hand = 'left' | 'neutral' | 'right';
export const handStore = persisted<Hand>('oc.hand', 'right');
const applyHand = () => {
  document.documentElement.dataset.hand = handStore.get();
};
applyHand();
handStore.subscribe(applyHand);

export const searchSheetStore = memory<boolean>(false);
/** The long-press menu of a tile (phones): which picture, and how to hide its tile */
export const tileMenuStore = memory<{ pin: Pin; hide?: () => void } | null>(null);
export const recentStore = persisted<string[]>('oc.recent', []);
export function rememberSearch(q: string) {
  const s = q.trim();
  if (!s) return;
  signals.search(s);
  recentStore.set([s, ...recentStore.get().filter((x) => x.toLowerCase() !== s.toLowerCase())].slice(0, 8));
}
