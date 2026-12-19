import { useEffect, useRef } from 'react';

/*
 * Back button support.
 *
 * Every open overlay (viewer, sheet, dialog) owns one history entry, so the
 * back button / swipe closes it instead of leaving the page. Each entry is
 * numbered, which tells a step back from a step forward, and lets a stale
 * overlay entry (one closed by following a link) be skipped over.
 *
 * Pages remember their scroll position per entry; coming back to an entry
 * restores it once the page is tall enough again.
 */

type Entry = { id: string; close: () => void };
const overlays: Entry[] = [];
const nonce = Math.random().toString(36).slice(2, 7);
let seq = 0;
let idx = 0;
let ownBacks = 0; // history.back() calls we made ourselves (UI close), not the user
let traversal = false;
const scrolls = new Map<number, number>();

interface OcState {
  ocIdx?: number;
  ocOverlay?: string;
}
const state = (): OcState => (history.state && typeof history.state === 'object' ? (history.state as OcState) : {});

/** Number the current entry if it's new (a link, a typed URL). */
function stamp() {
  const s = state();
  if (typeof s.ocIdx === 'number') idx = s.ocIdx;
  else history.replaceState({ ...s, ocIdx: ++idx }, '');
}

export function installHistory() {
  if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
  const s = state();
  idx = typeof s.ocIdx === 'number' ? s.ocIdx : 0;
  stamp();
  let lastY = scrollY;
  addEventListener('scroll', () => {
    // a locked page (overlay open) reports 0 on some browsers: keep the real position
    if (!document.documentElement.classList.contains('locked')) lastY = scrollY;
    scrolls.set(idx, lastY);
  }, { passive: true });

  addEventListener('popstate', () => {
    const s = state();
    if (ownBacks > 0) {
      ownBacks--;
      if (typeof s.ocIdx === 'number') idx = s.ocIdx;
      return;
    }
    if (typeof s.ocIdx !== 'number') {
      // a fresh navigation (some browsers fire popstate for hash links)
      traversal = false;
      history.replaceState({ ...s, ocIdx: ++idx }, '');
      return;
    }
    const back = s.ocIdx < idx;
    idx = s.ocIdx;
    traversal = true;
    // back with something open: close the top overlay and stay on the page
    if (back && overlays.length) {
      overlays.pop()!.close();
      return;
    }
    // landed on the entry of an overlay that's no longer open: keep going
    if (s.ocOverlay && !overlays.some((o) => o.id === s.ocOverlay)) {
      if (back) history.back();
      else history.forward();
    }
  });
  addEventListener('hashchange', () => {
    // hash links don't always fire popstate: a new, unnumbered entry is a fresh navigation
    if (typeof state().ocIdx !== 'number') {
      traversal = false;
      stamp();
    }
  });
}

/** True while showing a page reached with back / forward (restore it, don't refetch). */
export const cameBack = () => traversal;

/** Scroll position last seen on the current history entry. */
export const savedScroll = () => scrolls.get(idx);

/**
 * Scroll back to where this entry was left, as soon as the page is tall
 * enough. Gives up after a few seconds or as soon as the user scrolls.
 */
export function restoreScroll(y: number | undefined) {
  if (!y) return void scrollTo({ top: 0 });
  let frames = 0;
  let stop = false;
  const quit = () => (stop = true);
  const opts = { once: true, passive: true } as const;
  addEventListener('wheel', quit, opts);
  addEventListener('touchstart', quit, opts);
  addEventListener('keydown', quit, { once: true });
  const tick = () => {
    if (stop) return;
    const max = document.documentElement.scrollHeight - innerHeight;
    if (max >= y - 2) return void scrollTo({ top: y });
    scrollTo({ top: max });
    if (++frames < 240) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

export const overlayOpen = () => overlays.length > 0;

/**
 * Give an overlay its own history entry while `active`: back closes it.
 * Closing it any other way (✕, Escape, a tap outside) removes the entry again.
 */
export function useBackClose(active: boolean, close: () => void) {
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    if (!active) return;
    const id = `${nonce}.${++seq}`;
    const entry: Entry = { id, close: () => closeRef.current() };
    const cur = state();
    // one overlay handing over to the next (viewer → post sheet): reuse the entry
    if (cur.ocOverlay && !overlays.some((o) => o.id === cur.ocOverlay)) history.replaceState({ ...cur, ocOverlay: id } satisfies OcState, '');
    else history.pushState({ ocIdx: ++idx, ocOverlay: id } satisfies OcState, '');
    overlays.push(entry);
    return () => {
      const i = overlays.indexOf(entry);
      if (i < 0) return; // closed by the back button: its entry is already gone
      overlays.splice(i, 1);
      // closed from the page: take the entry back off, unless a link already moved on
      // (a timeout, not a microtask: a link's own navigation lands after its click handlers)
      setTimeout(() => {
        if (state().ocOverlay === id) {
          ownBacks++;
          history.back();
        }
      }, 0);
    };
  }, [active]);
}
