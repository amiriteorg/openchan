/*
 * Pinching never zooms the app itself: two fingers on a picture zoom the picture.
 *
 * - Anywhere: the page's own pinch zoom is held off (iOS gesture events, a second
 *   finger's move, trackpad ctrl+wheel). The viewer and canvases zoom their content
 *   with their own handlers; those run first and aren't affected.
 * - On a feed tile: pinch to peek. The picture lifts out of the grid and follows
 *   the fingers, over a dimmed page; let go and it settles back.
 */

let endedAt = 0;
/** when the last peek ended (a tap right after it isn't a tap) */
export const peekEndedAt = () => endedAt;

/** places that zoom their own content: leave their gestures alone */
const OWN_ZOOM = '.lb, .excalidraw, .occ, [data-own-zoom]';

type Pt = { x: number; y: number };
const mid = (t: TouchList): Pt => ({ x: (t[0].clientX + t[1].clientX) / 2, y: (t[0].clientY + t[1].clientY) / 2 });
const dist = (t: TouchList) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY) || 1;

interface Peek {
  root: HTMLDivElement;
  pic: HTMLImageElement;
  d0: number;
  m0: Pt;
  /** the fingers' midpoint inside the picture, as a fraction: it stays under the fingers */
  ox: number;
  oy: number;
}

export function installPinchGuard() {
  if (typeof document === 'undefined') return;
  let peek: Peek | null = null;
  const owned = (e: Event) => !!(e.target as Element | null)?.closest?.(OWN_ZOOM);

  // Safari (iPhone, iPad, Mac trackpad): its own pinch events
  for (const type of ['gesturestart', 'gesturechange', 'gestureend']) {
    document.addEventListener(type, (e) => !owned(e) && e.preventDefault(), { passive: false });
  }
  // Chrome / Firefox trackpad pinch arrives as ctrl+wheel
  addEventListener('wheel', (e) => e.ctrlKey && !owned(e) && e.preventDefault(), { passive: false });

  const start = (e: TouchEvent) => {
    if (peek || e.touches.length !== 2 || owned(e)) return;
    const a = (e.touches[0].target as Element | null)?.closest?.('.tile');
    const b = (e.touches[1].target as Element | null)?.closest?.('.tile');
    const tile = (a || b) as HTMLElement | null;
    const img = tile?.querySelector<HTMLImageElement>('img.in');
    if (!tile || !img || tile.querySelector('.veil')) return;
    const r = img.getBoundingClientRect();
    const root = document.createElement('div');
    root.className = 'peek';
    const pic = document.createElement('img');
    pic.className = 'peek-pic';
    pic.alt = '';
    pic.src = img.currentSrc || img.src;
    Object.assign(pic.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
    root.appendChild(pic);
    document.body.appendChild(root);
    const m0 = mid(e.touches);
    const ox = Math.min(1, Math.max(0, (m0.x - r.left) / r.width));
    const oy = Math.min(1, Math.max(0, (m0.y - r.top) / r.height));
    pic.style.transformOrigin = `${ox * 100}% ${oy * 100}%`;
    peek = { root, pic, d0: dist(e.touches), m0, ox, oy };
    // the sharper picture takes over once it's in (it's usually warm already)
    const full = tile.dataset.full;
    if (full) {
      const hi = new Image();
      hi.decoding = 'async';
      hi.onload = () => peek?.pic === pic && (pic.src = full);
      hi.src = full;
    }
    tile.classList.add('peeking');
  };

  const move = (e: TouchEvent) => {
    if (peek) {
      e.preventDefault();
      if (e.touches.length < 2) return;
      const s = Math.min(5, Math.max(1, dist(e.touches) / peek.d0));
      const m = mid(e.touches);
      peek.pic.style.transform = `translate(${m.x - peek.m0.x}px, ${m.y - peek.m0.y}px) scale(${s})`;
      peek.root.style.setProperty('--dim', String(Math.min(0.82, (s - 1) * 0.9)));
      return;
    }
    // a second finger anywhere else: no zooming the app
    if (e.touches.length > 1 && !owned(e)) e.preventDefault();
  };

  const end = (e: TouchEvent) => {
    if (!peek || e.touches.length >= 2) return;
    const { root, pic } = peek;
    peek = null;
    endedAt = performance.now();
    root.classList.add('out');
    pic.style.transform = '';
    const done = () => {
      root.remove();
      document.querySelector('.tile.peeking')?.classList.remove('peeking');
    };
    pic.addEventListener('transitionend', done, { once: true });
    setTimeout(done, 400);
  };

  document.addEventListener('touchstart', start, { passive: true, capture: true });
  document.addEventListener('touchmove', move, { passive: false, capture: true });
  document.addEventListener('touchend', end, { capture: true });
  document.addEventListener('touchcancel', end, { capture: true });
}
