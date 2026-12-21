import { featureKeyOf, pinSeed, type Interest, type Pin, type TasteSeed } from './api';
import { matureStore, persisted, savedStore, signals } from './state';

/**
 * What "For you" goes by, kept in this browser and nowhere else: a short diary of
 * pictures saved, looked at, collected or hidden, and searches made. It fades by half
 * every three weeks. A request for the feed carries the strongest entries; the server
 * works out the page and forgets them (server/foryou.ts).
 */

interface Event {
  id: string;
  /** title and tags: enough to say what it was about */
  t: string;
  g?: string[];
  w: number;
  at: number;
  /** 18+: only sent along while the 18+ switch is on */
  m?: 1;
}
export type Mix = 0 | 1 | 2;
interface Taste {
  on: boolean;
  mix: Mix;
  mute: string[];
  ev: Event[];
  /** counts changes made in the Tune panel: the feed starts afresh on those, not on every save */
  rev: number;
}
const EMPTY: Taste = { on: true, mix: 1, mute: [], ev: [], rev: 0 };
export const tasteStore = persisted<Taste>('oc.taste', EMPTY);
const cur = (): Taste => ({ ...EMPTY, ...tasteStore.get() });

export type Signal = 'save' | 'unsave' | 'collect' | 'download' | 'post' | 'similar' | 'look' | 'study' | 'less';
const WEIGHT: Record<Signal, number> = { save: 4, unsave: -4, collect: 4, download: 3, post: 3, similar: 2.5, look: 0.7, study: 1.6, less: -5 };
const HALF_LIFE = 21 * 86400_000;
const KEEP = 260;

export function note(pin: Pin, s: Signal) {
  const t = cur();
  // board posts aren't in the index: nothing to match them with
  if (!t.on || pin.thread) return;
  const now = Date.now();
  const old = t.ev.find((e) => e.id === pin.id);
  const w = (old ? old.w * 0.5 ** ((now - old.at) / HALF_LIFE) : 0) + WEIGHT[s];
  const e: Event = { ...pinSeed(pin), w: Math.max(-8, Math.min(8, w)), at: now, ...(pin.mature ? { m: 1 as const } : {}) };
  // an undone save leaves nothing behind
  const rest = t.ev.filter((x) => x.id !== pin.id);
  tasteStore.set({ ...t, ev: (Math.abs(e.w) < 0.2 ? rest : [e, ...rest]).slice(0, KEEP) });
}

/** A search says what someone is after, less firmly than a save. */
export function noteSearch(q: string) {
  const t = cur();
  const text = q.replace(/(^|\s)-\S+/g, ' ').replace(/"/g, '').trim().toLowerCase();
  if (!t.on || text.length < 3 || text.length > 60 || /^(like|match):/.test(q)) return;
  const id = `q:${text}`;
  const e: Event = { id, t: text, g: [text], w: 1.8, at: Date.now(), ...(matureStore.get() ? { m: 1 as const } : {}) };
  tasteStore.set({ ...t, ev: [e, ...t.ev.filter((x) => x.id !== id)].slice(0, KEEP) });
}
signals.note = note;
signals.search = noteSearch;

const tune = (c: Partial<Taste>) => tasteStore.set({ ...cur(), ...c, rev: cur().rev + 1 });
export const setMix = (mix: Mix) => tune({ mix });
export const setLearning = (on: boolean) => tune({ on });
export const startOver = () => tune({ ev: [], mute: [] });
export const muteInterest = (i: Interest) => tune({ mute: [...new Set([i.label, ...cur().mute])].slice(0, 60) });
export const unmute = (label: string) => tune({ mute: cur().mute.filter((x) => featureKeyOf(x) !== featureKeyOf(label)) });

/** The strongest signs of interest right now, and what they asked for less of. */
export function seeds(): { seeds: TasteSeed[]; avoid: TasteSeed[]; mute: string[]; mix: Mix } {
  const t = cur();
  if (!t.on) return { seeds: [], avoid: [], mute: [], mix: 2 };
  const adult = matureStore.get();
  const now = Date.now();
  const faded = t.ev.filter((e) => adult || !e.m).map((e) => ({ id: e.id, t: e.t, g: e.g, w: e.w * 0.5 ** ((now - e.at) / HALF_LIFE) }));
  const known = new Set(faded.map((e) => e.id));
  // saves from before this existed, or from another device
  const saved = savedStore.get().filter((p) => p?.id && !p.thread && !known.has(p.id) && (adult || !p.mature)).slice(0, 40).map((p, i) => ({ ...pinSeed(p), w: 2.5 * 0.97 ** i }));
  const round = (e: TasteSeed) => ({ ...e, w: Math.round(Math.abs(e.w) * 100) / 100 });
  return {
    seeds: [...faded.filter((e) => e.w > 0.25), ...saved].sort((a, b) => b.w - a.w).slice(0, 80).map(round),
    avoid: faded.filter((e) => e.w < -0.5).sort((a, b) => a.w - b.w).slice(0, 40).map(round),
    mute: t.mute,
    mix: t.mix,
  };
}
/** Changes when the page should start afresh. */
export const tasteKey = () => String(cur().rev);

/* ---------------- already seen ---------------- */

const SEEN_MAX = 3000;
const seenStore = persisted<string[]>('oc.seen', []);
/** same as seenHash in server/foryou.ts */
export function seenHash(id: string): string {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36);
}
/** Everything scrolled past so far won't come back. Called when leaving or asking for more, not per tile. */
export function markSeen() {
  const got: string[] = [];
  for (const el of document.querySelectorAll<HTMLElement>('.masonry [data-pin]')) if (el.getBoundingClientRect().top < innerHeight * 0.9) got.push(seenHash(el.dataset.pin!));
  if (!got.length) return;
  const have = new Set(seenStore.get());
  const fresh = got.filter((h) => !have.has(h));
  if (fresh.length) seenStore.set([...fresh, ...seenStore.get()].slice(0, SEEN_MAX));
}
export const seenList = (also: Pin[]) => [...new Set([...also.map((p) => seenHash(p.id)), ...seenStore.get()])].slice(0, SEEN_MAX);

/* ---------------- the next visit, ready ---------------- */

const NEXT = 'oc.next';
type Next = { at: number; key: string; pins: Pin[]; interests: Interest[] };
/** A page fetched ahead: opening the app paints it at once, and it's always a new one. */
export function takeNext(key: string): Next | null {
  try {
    const n = JSON.parse(localStorage.getItem(NEXT) || 'null') as Next | null;
    localStorage.removeItem(NEXT);
    return n && n.key === key && n.pins.length > 10 && Date.now() - n.at < 3 * 86400_000 ? n : null;
  } catch {
    return null;
  }
}
export function keepNext(n: Next) {
  try {
    localStorage.setItem(NEXT, JSON.stringify(n));
  } catch {
    /* full or private: the next visit asks the server */
  }
}
