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
