import { allCatalogs, type ChanPost } from './api';
import { persisted, useStore } from './state';

/** Threads someone follows, kept on this device: which have replies they haven't seen. */
export interface Watched {
  board: string;
  id: number;
  title: string;
  /** replies there were when they last looked, and now */
  seen: number;
  now: number;
}
export const watchStore = persisted<Watched[]>('oc.watch', []);
const same = (w: Watched, board: string, id: number) => w.board === board && w.id === id;
export const isWatched = (list: Watched[], board: string, id: number) => list.some((w) => same(w, board, id));

export function toggleWatch(t: ChanPost, on?: boolean) {
  const list = watchStore.get();
  const has = isWatched(list, t.board, t.postId);
  if (on === has) return;
  const n = t.replies?.length ?? t.replyposts ?? 0;
  watchStore.set(
    has
      ? list.filter((w) => !same(w, t.board, t.postId))
      : [{ board: t.board, id: t.postId, title: (t.subject || t.nomarkup?.split('\n')[0] || `No. ${t.postId}`).slice(0, 80), seen: n, now: n }, ...list].slice(0, 60),
  );
}
/** The thread is open in front of them: nothing in it is new any more. */
export function noteThreadSeen(board: string, id: number, replies: number) {
  const list = watchStore.get();
  if (list.some((w) => same(w, board, id) && (w.seen !== replies || w.now !== replies))) watchStore.set(list.map((w) => (same(w, board, id) ? { ...w, seen: replies, now: replies } : w)));
}
export const useUnread = () => useStore(watchStore).reduce((n, w) => n + Math.max(0, w.now - w.seen), 0);

async function check() {
  const list = watchStore.get();
  if (!list.length || document.visibilityState !== 'visible') return;
  const threads = await allCatalogs().catch(() => null);
  if (!threads) return;
  const now = new Map(threads.map((t) => [`${t.board}/${t.postId}`, t.replyposts ?? 0]));
  const cur = watchStore.get();
  const next = cur.map((w) => ({ ...w, now: Math.max(w.seen, now.get(`${w.board}/${w.id}`) ?? w.now) }));
  if (next.some((w, i) => w.now !== cur[i].now)) watchStore.set(next);
}
export function installWatch() {
  setTimeout(() => void check(), 6000);
  setInterval(() => void check(), 90_000);
  addEventListener('visibilitychange', () => setTimeout(() => void check(), 500));
}
