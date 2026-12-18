import { useEffect, useState, useSyncExternalStore } from 'react';
import { auth, type Me, type Pin } from './api';

/* ---------- routing (hash, so it never collides with jschan paths) ---------- */

export type Route =
  | { name: 'feed'; q?: string }
  | { name: 'boards'; board?: string }
  | { name: 'thread'; board: string; id: number }
  | { name: 'saved' }
  | { name: 'account' };

export function parseRoute(hash = location.hash): Route {
  if (location.pathname === '/account') return { name: 'account' };
  const [path, qs] = hash.replace(/^#\/?/, '').split('?');
  const seg = path.split('/').filter(Boolean).map(decodeURIComponent);
  if (seg[0] === 'saved') return { name: 'saved' };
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

function persisted<T>(key: string, initial: T) {
  let value: T = initial;
  try {
    const raw = localStorage.getItem(key);
    if (raw) value = JSON.parse(raw) as T;
  } catch {
    /* private mode */
  }
  const subs = new Set<() => void>();
  return {
    get: () => value,
    set(next: T) {
      value = next;
      try {
        localStorage.setItem(key, JSON.stringify(next));
      } catch {
        /* ignore */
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

export function useStore<T>(s: { get: () => T; subscribe: (f: () => void) => () => void }): T {
  return useSyncExternalStore(s.subscribe, s.get, s.get);
}

export function toggleSaved(pin: Pin) {
  const list = savedStore.get();
  savedStore.set(list.some((p) => p.id === pin.id) ? list.filter((p) => p.id !== pin.id) : [pin, ...list]);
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

export function loadSession() {
  auth.me().then(signedIn, () => userStore.set(null));
}
