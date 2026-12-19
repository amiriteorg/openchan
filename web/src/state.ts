import { useEffect, useState, useSyncExternalStore } from 'react';
import { auth, type Collection, type Me, type Pin } from './api';

/* ---------- routing (hash, so it never collides with jschan paths) ---------- */

export type Route =
  | { name: 'feed'; q?: string }
  | { name: 'boards'; board?: string }
  | { name: 'thread'; board: string; id: number }
  | { name: 'saved'; collection?: string }
  | { name: 'account' };

export function parseRoute(hash = location.hash): Route {
  if (location.pathname === '/account') return { name: 'account' };
  const [path, qs] = hash.replace(/^#\/?/, '').split('?');
  const seg = path.split('/').filter(Boolean).map(decodeURIComponent);
  if (seg[0] === 'saved') return { name: 'saved', collection: seg[1] };
  if (seg[0] === 'boards') return { name: 'boards', board: seg[1] };
  if (seg[0] === 't' && seg[1] && seg[2]) return { name: 'thread', board: seg[1], id: Number(seg[2]) };
  const q = new URLSearchParams(qs || '').get('q') || undefined;
  return { name: 'feed', q };
}

// absolute ("/#/…") so links also work from the real /account path
export const href = {
  feed: (q?: string) => (q ? `/#/?q=${encodeURIComponent(q)}` : '/#/'),
  boards: (b?: string) => (b ? `/#/boards/${b}` : '/#/boards'),
  thread: (b: string, id: number) => `/#/t/${b}/${id}`,
  saved: () => '/#/saved',
  collection: (id: string) => `/#/saved/${id}`,
  account: () => '/account',
};

export function useRoute(): Route {
  const [r, setR] = useState(parseRoute);
  useEffect(() => {
    const on = () => {
      setR(parseRoute());
      window.scrollTo({ top: 0 });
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

function readFeeds(): Record<string, FeedEntry> {
  try {
    const v = JSON.parse(localStorage.getItem(FEEDS_KEY) || '{}');
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}

/**
 * A few recent searches, in one bounded key. (It used to be a key per search,
 * which filled the browser's storage until saves silently stopped sticking.)
 */
export const feedCache = {
  get(key: string): Pin[] {
    const e = readFeeds()[key];
    return Array.isArray(e?.pins) ? e.pins : [];
  },
  put(key: string, pins: Pin[]) {
    const all = readFeeds();
    all[key] = { at: Date.now(), pins: pins.slice(0, 60) };
    const keep = Object.entries(all)
      .sort((a, b) => b[1].at - a[1].at)
      .slice(0, FEEDS_MAX);
    try {
      localStorage.setItem(FEEDS_KEY, JSON.stringify(Object.fromEntries(keep)));
    } catch {
      clearFeedCache(); // never let a cache crowd out saves
    }
  },
};

export function clearFeedCache() {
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

function persisted<T>(key: string, initial: T) {
  let value: T = initial;
  try {
    const raw = localStorage.getItem(key);
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    // a stored "null" or a value of the wrong shape falls back to the default
    if (parsed !== null && Array.isArray(parsed) === Array.isArray(initial) && typeof parsed === typeof initial) value = parsed as T;
  } catch {
    /* private mode or corrupt */
  }
  const subs = new Set<() => void>();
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

function memory<T>(initial: T) {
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
export const collectionsStore = persisted<Collection[]>('oc.collections', []);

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

/* ---------- account session + Saved sync ---------- */

let pushTimer: ReturnType<typeof setTimeout> | undefined;
let syncing = false;

export async function signedIn(user: Me | null) {
  userStore.set(user);
  if (!user) return;
  try {
    syncing = true;
    const server = await auth.getSaved();
    const local = savedStore.get();
    const seen = new Set<string>();
    const merged = [...local, ...server].filter((p) => p && !seen.has(p.id) && (seen.add(p.id), true));
    savedStore.set(merged);
    if (merged.length !== server.length) await auth.putSaved(merged);
    // collections: union by id, newest edit wins
    const remote = await auth.getCollections();
    const byId = new Map<string, Collection>();
    for (const c of [...remote, ...collectionsStore.get()]) {
      const cur = byId.get(c.id);
      if (!cur || c.updated > cur.updated) byId.set(c.id, c);
    }
    const all = [...byId.values()].sort((a, b) => b.updated - a.updated);
    collectionsStore.set(all);
    await auth.putCollections(all);
  } catch {
    /* offline: keep local */
  } finally {
    syncing = false;
  }
}

savedStore.subscribe(() => {
  if (syncing || !userStore.get()) return;
  clearTimeout(pushTimer);
  pushTimer = setTimeout(() => void auth.putSaved(savedStore.get()).catch(() => {}), 800);
});

let collTimer: ReturnType<typeof setTimeout> | undefined;
collectionsStore.subscribe(() => {
  if (syncing || !userStore.get()) return;
  clearTimeout(collTimer);
  collTimer = setTimeout(() => void auth.putCollections(collectionsStore.get()).catch(() => {}), 900);
});

export function loadSession() {
  auth.me().then(signedIn, () => userStore.set(null));
}

/* ---------- global "post" sheet ---------- */

export interface PostDraft {
  pins: Pin[];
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
export const recentStore = persisted<string[]>('oc.recent', []);
export function rememberSearch(q: string) {
  const s = q.trim();
  if (!s) return;
  recentStore.set([s, ...recentStore.get().filter((x) => x.toLowerCase() !== s.toLowerCase())].slice(0, 8));
}
