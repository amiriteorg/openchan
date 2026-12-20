import { useEffect } from 'react';

/**
 * Safari on iPhone and iPad doesn't shrink the page when the keyboard opens:
 * fixed overlays end up behind it. The visual viewport does know, so mirror
 * its height and offset into CSS (--vvh, --vv-top) for sheets and dialogs.
 */
export function installViewportVars() {
  const vv = window.visualViewport;
  if (!vv) return;
  const root = document.documentElement.style;
  let raf = 0;
  const apply = () => {
    raf = 0;
    root.setProperty('--vvh', `${Math.round(vv.height)}px`);
    root.setProperty('--vv-top', `${Math.round(vv.offsetTop)}px`);
  };
  const on = () => (raf ||= requestAnimationFrame(apply));
  vv.addEventListener('resize', on);
  vv.addEventListener('scroll', on);
  apply();
}

/** Keep the page underneath still while an overlay is open (counts nested overlays). */
let locks = 0;
export function useScrollLock(active = true) {
  useEffect(() => {
    if (!active) return;
    if (locks++ === 0) document.documentElement.classList.add('locked');
    return () => {
      if (--locks === 0) document.documentElement.classList.remove('locked');
    };
  }, [active]);
}

export const coarsePointer = () => matchMedia('(pointer: coarse)').matches;

/**
 * A dark overlay (the viewer) is open: the browser's own chrome above the page (the
 * status-bar strip on iPhone) turns dark with it instead of staying light.
 */
let darks = 0;
export function useDarkChrome(active = true) {
  useEffect(() => {
    if (!active) return;
    const metas = [...document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')];
    if (darks++ === 0) {
      document.documentElement.classList.add('dark-chrome');
      for (const m of metas) {
        m.dataset.was ??= m.content;
        m.content = '#080809';
      }
    }
    return () => {
      if (--darks > 0) return;
      document.documentElement.classList.remove('dark-chrome');
      for (const m of metas) if (m.dataset.was) m.content = m.dataset.was;
    };
  }, [active]);
}
