import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';

/** Viewer zoom: scale about the frame's centre, then translate (CSS: translate(x, y) scale(s)). */
export type Zoom = { s: number; x: number; y: number };
type Pt = { x: number; y: number };
export const IDENTITY: Zoom = { s: 1, x: 0, y: 0 };
export const MAX_ZOOM = 6;
/** The picture on screen: its neighbours wait on either side of it. */
const FRAME = '.lb-slide.cur .lb-frame';

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v)) || 0; // no -0

/** Keep the picture covering its own frame: never pan an edge past the frame's edge. */
export function clampPan(z: Zoom, w: number, h: number): Zoom {
  const mx = ((z.s - 1) * w) / 2;
  const my = ((z.s - 1) * h) / 2;
  return { s: z.s, x: clamp(z.x, -mx, mx), y: clamp(z.y, -my, my) };
}

/**
 * Scale to `s1` so the picture point that was under `from` ends up under `to`
 * (a pinch whose fingers also move). `c` is the frame's untransformed centre.
 */
export function pinchTo(z: Zoom, s1: number, from: Pt, to: Pt, c: Pt, w: number, h: number): Zoom {
  const s = clamp(s1, 1, MAX_ZOOM);
  const lx = (from.x - c.x - z.x) / z.s;
  const ly = (from.y - c.y - z.y) / z.s;
  return clampPan({ s, x: to.x - c.x - s * lx, y: to.y - c.y - s * ly }, w, h);
}

/** Zoom about a fixed point (cursor, keyboard: the centre). */
export const zoomAt = (z: Zoom, s1: number, p: Pt, c: Pt, w: number, h: number) => pinchTo(z, s1, p, p, c, w, h);

export const isZoomed = (z: Zoom) => z.s > 1.001;

/**
 * Pinch and pan for the viewer, wired with native listeners (React's touch and
 * wheel listeners are passive, so they can't stop the page from zooming).
 * Touch: two-finger pinch, one-finger pan while zoomed. Mac: trackpad pinch
 * (Safari gesture events; ctrl+wheel elsewhere), scroll or drag to pan.
 */
export function usePinchZoom(root: RefObject<HTMLElement | null>, resetKey: unknown) {
  const [zoom, setZoomState] = useState<Zoom>(IDENTITY);
  const cur = useRef<Zoom>(IDENTITY);
  const dragged = useRef(false);
  const set = useCallback((z: Zoom) => {
    const n = isZoomed(z) ? z : IDENTITY;
    cur.current = n;
    setZoomState(n);
  }, []);
  useEffect(() => set(IDENTITY), [resetKey, set]);

  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const frame = () => el.querySelector<HTMLElement>(FRAME);
    /** untransformed centre and size of the frame */
    const geom = () => {
      const f = frame();
      if (!f) return null;
      const r = f.getBoundingClientRect();
      const z = cur.current;
      return { c: { x: r.left + r.width / 2 - z.x, y: r.top + r.height / 2 - z.y }, w: f.offsetWidth, h: f.offsetHeight };
    };
    const mid = (t: TouchList): Pt => ({ x: (t[0].clientX + t[1].clientX) / 2, y: (t[0].clientY + t[1].clientY) / 2 });
    const dist = (t: TouchList) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY) || 1;

    let pinch: { z0: Zoom; d0: number; m0: Pt; g: NonNullable<ReturnType<typeof geom>> } | null = null;
    let pan: { p0: Pt; z0: Zoom; w: number; h: number } | null = null;
    let touching = false;
    const startPan = (p: Pt) => {
      const g = geom();
      if (g && isZoomed(cur.current)) pan = { p0: p, z0: cur.current, w: g.w, h: g.h };
    };

    const ts = (e: TouchEvent) => {
      touching = true;
      if (e.touches.length === 2) {
        const g = geom();
        if (g) pinch = { z0: cur.current, d0: dist(e.touches), m0: mid(e.touches), g };
        pan = null;
      } else if (e.touches.length === 1) startPan({ x: e.touches[0].clientX, y: e.touches[0].clientY });
    };
    const tm = (e: TouchEvent) => {
      if (pinch && e.touches.length >= 2) {
        e.preventDefault();
        const { z0, d0, m0, g } = pinch;
        set(pinchTo(z0, (z0.s * dist(e.touches)) / d0, m0, mid(e.touches), g.c, g.w, g.h));
      } else if (pan && e.touches.length === 1) {
        e.preventDefault();
        const t = e.touches[0];
        set(clampPan({ s: pan.z0.s, x: pan.z0.x + t.clientX - pan.p0.x, y: pan.z0.y + t.clientY - pan.p0.y }, pan.w, pan.h));
      }
    };
    const te = (e: TouchEvent) => {
      if (e.touches.length < 2 && pinch) {
        pinch = null;
        if (cur.current.s < 1.05) set(IDENTITY);
        // one finger still down: carry on as a pan
        if (e.touches.length === 1) startPan({ x: e.touches[0].clientX, y: e.touches[0].clientY });
      }
      if (e.touches.length === 0) {
        pan = null;
        touching = false;
      }
    };

    // Safari's own pinch events (Mac trackpad; on iPhone/iPad touch events above do the work)
    type GestureEvt = UIEvent & { scale: number; clientX: number; clientY: number };
    let gesture: { z0: Zoom; g: NonNullable<ReturnType<typeof geom>> } | null = null;
    const gs = (e: Event) => {
      e.preventDefault();
      const g = geom();
      gesture = !touching && g ? { z0: cur.current, g } : null;
    };
    const gc = (e: Event) => {
      e.preventDefault();
      if (!gesture) return;
      const ge = e as GestureEvt;
      const { z0, g } = gesture;
      set(zoomAt(z0, z0.s * ge.scale, { x: ge.clientX, y: ge.clientY }, g.c, g.w, g.h));
    };
    const ge = (e: Event) => {
      e.preventDefault();
      gesture = null;
    };

    // ctrl+wheel is how Chrome and Firefox report a trackpad pinch; plain wheel pans when zoomed
    const wh = (e: WheelEvent) => {
      const g = geom();
      if (!g) return;
      if (e.ctrlKey) {
        e.preventDefault();
        set(zoomAt(cur.current, cur.current.s * Math.exp(-e.deltaY * 0.01), { x: e.clientX, y: e.clientY }, g.c, g.w, g.h));
      } else if (isZoomed(cur.current)) {
        e.preventDefault();
        const z = cur.current;
        set(clampPan({ s: z.s, x: z.x - e.deltaX, y: z.y - e.deltaY }, g.w, g.h));
      }
    };

    // mouse drag pans while zoomed; a drag must not count as the click that closes the viewer
    let mdrag: { p0: Pt; z0: Zoom; w: number; h: number } | null = null;
    const pd = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse' || !isZoomed(cur.current) || !frame()?.contains(e.target as Node)) return;
      const g = geom();
      if (!g) return;
      e.preventDefault();
      mdrag = { p0: { x: e.clientX, y: e.clientY }, z0: cur.current, w: g.w, h: g.h };
      dragged.current = false;
    };
    const pm = (e: PointerEvent) => {
      if (!mdrag) return;
      const dx = e.clientX - mdrag.p0.x;
      const dy = e.clientY - mdrag.p0.y;
      if (Math.abs(dx) + Math.abs(dy) > 3) dragged.current = true;
      set(clampPan({ s: mdrag.z0.s, x: mdrag.z0.x + dx, y: mdrag.z0.y + dy }, mdrag.w, mdrag.h));
    };
    const pu = () => (mdrag = null);

    const opt = { passive: false } as const;
    el.addEventListener('touchstart', ts, opt);
    el.addEventListener('touchmove', tm, opt);
    el.addEventListener('touchend', te, opt);
    el.addEventListener('touchcancel', te, opt);
    el.addEventListener('gesturestart', gs, opt);
    el.addEventListener('gesturechange', gc, opt);
    el.addEventListener('gestureend', ge, opt);
    el.addEventListener('wheel', wh, opt);
    el.addEventListener('pointerdown', pd);
    addEventListener('pointermove', pm);
    addEventListener('pointerup', pu);
    return () => {
      el.removeEventListener('touchstart', ts);
      el.removeEventListener('touchmove', tm);
      el.removeEventListener('touchend', te);
      el.removeEventListener('touchcancel', te);
      el.removeEventListener('gesturestart', gs);
      el.removeEventListener('gesturechange', gc);
      el.removeEventListener('gestureend', ge);
      el.removeEventListener('wheel', wh);
      el.removeEventListener('pointerdown', pd);
      removeEventListener('pointermove', pm);
      removeEventListener('pointerup', pu);
    };
  }, [root, set]);

  /** Keyboard and buttons: zoom by a factor about the frame's centre. */
  const step = useCallback(
    (factor: number) => {
      const f = root.current?.querySelector<HTMLElement>(FRAME);
      if (!f) return;
      const r = f.getBoundingClientRect();
      const z = cur.current;
      const c = { x: r.left + r.width / 2 - z.x, y: r.top + r.height / 2 - z.y };
      set(zoomAt(z, z.s * factor, c, c, f.offsetWidth, f.offsetHeight));
    },
    [root, set],
  );
  /** True once after a mouse drag, so the click that ends it is ignored. */
  const consumeDrag = useCallback(() => {
    const d = dragged.current;
    dragged.current = false;
    return d;
  }, []);
  return { zoom, zoomRef: cur, set, step, consumeDrag };
}
