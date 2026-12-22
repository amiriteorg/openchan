import { useEffect, useRef, type RefObject } from 'react';

/** Space between two pictures while swiping (matches .lb-slide in styles.css). */
export const SLIDE_GAP = 24;

export type Swipe = 'prev' | 'next' | 'down' | 'up' | null;

/**
 * What a lifted finger meant. Distance or a flick both count, but a flick has to be
 * going the way the finger went: dragging out and back again changes nothing.
 * dx, dy: how far (px); v: speed along the axis at the end (px/ms); w: screen width.
 */
export function swipeOf(axis: 'x' | 'y', dx: number, dy: number, v: number, w: number): Swipe {
  if (axis === 'x') {
    if (Math.abs(dx) < 16) return null;
    if (Math.sign(v) === -Math.sign(dx) && Math.abs(v) > 0.15) return null;
    if (Math.abs(dx) < Math.min(w * 0.28, 150) && Math.abs(v) < 0.3) return null;
    return dx > 0 ? 'prev' : 'next';
  }
  if (Math.sign(v) === -Math.sign(dy) && Math.abs(v) > 0.15) return null;
  if (dy > 100 || (dy > 30 && v > 0.45)) return 'down';
  if (dy < -50 || (dy < -20 && v < -0.35)) return 'up';
  return null;
}

export interface SwipeHandlers {
  /** false: the finger is doing something else (a zoomed picture is panned) */
  enabled: () => boolean;
  canPrev: boolean;
  canNext: boolean;
  /** details are open: down closes them, and the picture stays put */
  details: boolean;
  onPrev: () => void;
  onNext: () => void;
  onDown: () => void;
  onUp: () => void;
}

const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const EASE = 'cubic-bezier(0.2, 0.8, 0.25, 1)';

/**
 * One finger in the viewer: the pictures follow it. Sideways goes to the next or
 * previous one, down puts the picture back, up brings the details.
 *
 * The strip is moved directly, not through React: a drag never re-renders anything.
 * Native listeners, because React's touch listeners can't stop the browser's own pan.
 */
export function useSwipe(root: RefObject<HTMLElement | null>, handlers: SwipeHandlers) {
  const h = useRef(handlers);
  h.current = handlers;

  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const track = () => el.querySelector<HTMLElement>('.lb-track');
    const bar = () => el.querySelector<HTMLElement>('.lb-bar');

    type Drag = { x: number; y: number; dx: number; dy: number; axis: 'x' | 'y' | null; row: boolean; info: HTMLElement | null; at: number; last: number; v: number };
    let g: Drag | null = null;
    /** ends the running slide at once, landing where it was going */
    let land: (() => void) | null = null;

    const clear = () => {
      const t = track();
      if (t) t.style.transform = '';
      const b = bar();
      if (b) b.style.opacity = b.style.transition = '';
      el.style.background = '';
    };
    /** slide the strip to `x`, then `done` and the strip back at rest, all in one frame */
    const slide = (x: number, ms: number, done?: () => void) => {
      const t = track();
      const from = t?.style.transform || 'none';
      if (!x) {
        // back to rest: the caption and the backdrop return along with the picture
        const b = bar();
        if (b) b.style.opacity = b.style.transition = '';
        el.style.background = '';
      }
      const finish = () => {
        if (land !== finish) return;
        land = null;
        done?.();
        clear();
        anim?.cancel();
      };
      land = finish;
      const anim = t && !calm() ? t.animate([{ transform: from }, { transform: x ? `translate3d(${x}px, 0, 0)` : 'none' }], { duration: ms, easing: EASE, fill: 'forwards' }) : null;
      if (anim) anim.onfinish = finish;
      else finish();
    };
    const cancel = () => {
      if (g?.axis) slide(0, 200);
      g = null;
    };

    const start = (e: TouchEvent) => {
      // a new finger while the last swipe is still landing: that one is done
      land?.();
      const target = e.target as HTMLElement;
      if (e.touches.length > 1 || !h.current.enabled() || target.closest('[data-no-swipe], .collect-pop, .vp-full, input, textarea')) return cancel();
      const { clientX: x, clientY: y } = e.touches[0];
      g = { x, y, dx: 0, dy: 0, axis: null, row: !!target.closest('.lb-tags'), info: target.closest<HTMLElement>('.lb-info'), at: e.timeStamp, last: 0, v: 0 };
    };

    const move = (e: TouchEvent) => {
      if (!g) return;
      if (e.touches.length > 1) return cancel();
      const dx = e.touches[0].clientX - g.x;
      const dy = e.touches[0].clientY - g.y;
      if (!g.axis) {
        if (Math.hypot(dx, dy) < 8) return;
        const sideways = Math.abs(dx) > Math.abs(dy);
        // a row of tags scrolls sideways and the details scroll up and down by themselves;
        // a finger from the very edge is the browser's own back swipe
        if (sideways ? g.row || g.info || g.x < 18 : g.info && (dy < 0 || g.info.scrollTop > 0)) return void (g = null);
        g.axis = sideways ? 'x' : 'y';
        g.last = sideways ? dx : dy;
      }
      if (e.cancelable) e.preventDefault();
      const pos = g.axis === 'x' ? dx : dy;
      const dt = e.timeStamp - g.at;
      if (dt > 0) {
        g.v = 0.6 * ((pos - g.last) / dt) + 0.4 * g.v;
        g.at = e.timeStamp;
        g.last = pos;
      }
      g.dx = dx;
      g.dy = dy;
      const t = track();
      if (!t) return;
      if (g.axis === 'x') {
        // nothing further that way: the strip gives a little and holds
        const held = dx > 0 ? !h.current.canPrev : !h.current.canNext;
        t.style.transform = `translate3d(${held ? dx * 0.25 : dx}px, 0, 0)`;
      } else if (h.current.details) {
        t.style.transform = `translate3d(0, ${dy * 0.12}px, 0)`;
      } else if (dy > 0) {
        t.style.transform = `translate3d(${dx * 0.6}px, ${dy}px, 0) scale(${Math.max(0.7, 1 - dy / 1100)})`;
        el.style.background = `rgba(8, 8, 9, ${Math.max(0.2, 1 - dy / 420)})`;
        const b = bar();
        if (b) {
          b.style.transition = 'none';
          b.style.opacity = String(Math.max(0, 1 - dy / 160));
        }
      } else {
        t.style.transform = `translate3d(0, ${Math.max(-70, dy * 0.35)}px, 0)`;
      }
    };

    const end = (e: TouchEvent) => {
      if (!g || e.touches.length) return;
      const { axis, dx, dy, at } = g;
      // held still before lifting: not a flick
      const v = e.timeStamp - at > 90 ? 0 : g.v;
      g = null;
      if (!axis) return;
      const w = el.clientWidth;
      const what = swipeOf(axis, dx, dy, v, w);
      const c = h.current;
      if ((what === 'next' && c.canNext) || (what === 'prev' && c.canPrev)) {
        const to = (what === 'next' ? -1 : 1) * (w + SLIDE_GAP);
        // carry on at about the finger's speed, never slower than a quarter second
        const ms = Math.min(260, Math.max(130, (Math.abs(to - dx) / Math.max(1.4, Math.abs(v))) * 1.1));
        return slide(to, ms, what === 'next' ? c.onNext : c.onPrev);
      }
      // the viewer closes from where the finger left the picture
      if (what === 'down' && !c.details) return c.onDown();
      if (what === 'down') c.onDown();
      if (what === 'up' && !c.details) c.onUp();
      slide(0, 220);
    };

    const opt = { passive: false } as const;
    el.addEventListener('touchstart', start, opt);
    el.addEventListener('touchmove', move, opt);
    el.addEventListener('touchend', end, opt);
    el.addEventListener('touchcancel', cancel, opt);
    return () => {
      land = null;
      el.removeEventListener('touchstart', start);
      el.removeEventListener('touchmove', move);
      el.removeEventListener('touchend', end);
      el.removeEventListener('touchcancel', cancel);
    };
  }, [root]);
}
