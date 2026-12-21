/*
 * Moving pictures: GIFs loop silently for everyone; videos (with Videos on) play
 * in the viewer. Everything plays from /api/stream, which relays the source's
 * bytes (seeking included) and stores nothing, or from a board's own file.
 */
import { lazy, Suspense, useEffect, useRef, useState, type CSSProperties } from 'react';
import { Play } from 'lucide-react';
import type { Pin } from './api';
import { fmtDur, isHlsUrl, loadHls } from './mediaUtil';

const isHls = (p: Pin) => isHlsUrl(p.stream ?? '', p.streamType);
/** a .gif file plays in an <img>; everything else in a <video> */
export const isGifFile = (p: Pin) => p.streamType === 'image/gif' || (!p.streamType && /\.gif(\?|&|$)|\.gif%3F|\.gif&/i.test(p.stream ?? ''));
export { fmtDur };

/** The corner mark on a moving tile: GIF, or ▶ and its length. */
export function MediaBadge({ pin }: { pin: Pin }) {
  if (!pin.media) return null;
  return (
    <span className={`media-badge ${pin.media}`} aria-label={pin.media === 'gif' ? 'GIF' : 'Video'}>
      {pin.media === 'gif' ? (
        'GIF'
      ) : (
        <>
          <Play size={10} fill="currentColor" strokeWidth={0} />
          {pin.dur ? fmtDur(pin.dur) : null}
        </>
      )}
    </span>
  );
}

/* ---------- GIFs moving in the grid ---------- */

/** a few at a time, only while mostly on screen, never on Save-Data or reduced motion */
const MAX_LOOPING = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches ? 3 : 6;
let looping = 0;
const calm = () =>
  matchMedia('(prefers-reduced-motion: reduce)').matches || !!(navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData;

const inView = new Map<Element, (on: boolean) => void>();
let viewObs: IntersectionObserver | null = null;
function watchInView(el: Element, cb: (on: boolean) => void) {
  viewObs ??= new IntersectionObserver((es) => es.forEach((e) => inView.get(e.target)?.(e.intersectionRatio >= 0.5)), { threshold: [0, 0.5] });
  inView.set(el, cb);
  viewObs.observe(el);
  return () => {
    inView.delete(el);
    viewObs?.unobserve(el);
  };
}

/** Over a GIF tile's still frame: the loop itself, while the tile is in sight. */
export function TileMotion({ pin, tile }: { pin: Pin; tile: React.RefObject<HTMLElement | null> }) {
  const [on, setOn] = useState(false);
  const [shown, setShown] = useState(false);
  const holding = useRef(false);
  useEffect(() => {
    const el = tile.current;
    if (!el || pin.media !== 'gif' || !pin.stream || calm()) return;
    const stop = watchInView(el, (v) => {
      if (v && !holding.current && looping < MAX_LOOPING) {
        holding.current = true;
        looping++;
        setOn(true);
      } else if (!v && holding.current) {
        holding.current = false;
        looping--;
        setOn(false);
        setShown(false);
      }
    });
    return () => {
      stop();
      if (holding.current) looping--;
      holding.current = false;
    };
  }, [pin.media, pin.stream, tile]);
  if (!on || !pin.stream) return null;
  return isGifFile(pin) ? (
    <img className={`tile-motion${shown ? ' in' : ''}`} src={pin.stream} alt="" decoding="async" onLoad={() => setShown(true)} />
  ) : (
    <video
      className={`tile-motion${shown ? ' in' : ''}`}
      src={pin.stream}
      muted
      loop
      autoPlay
      playsInline
      disablePictureInPicture
      preload="auto"
      onPlaying={() => setShown(true)}
      onError={() => setOn(false)}
    />
  );
}

/* ---------- the viewer ---------- */

const VideoPlayer = lazy(() => import('./player').then((m) => ({ default: m.VideoPlayer })));

/**
 * The viewer's moving picture. A GIF (or a silent looping clip) loops by itself; a video
 * gets the player. The still poster shows until the first frame arrives.
 */
export function LbMedia({ pin, style, zoomed, onClick }: { pin: Pin; style?: CSSProperties; zoomed?: boolean; scale?: number; onClick: () => void }) {
  if (pin.media === 'video') {
    const a = Math.min(4, Math.max(0.25, pin.w && pin.h ? pin.w / pin.h : 16 / 9));
    return (
      // the player loads with the first video opened; until then, its poster
      <Suspense
        fallback={
          <div className="lb-frame lb-media vp" style={{ ...style, ['--a' as string]: String(a) }}>
            <img className="lb-img in" src={pin.full} alt={pin.title} decoding="async" />
          </div>
        }
      >
        <VideoPlayer pin={pin} style={style} zoomed={zoomed} />
      </Suspense>
    );
  }
  return <LbLoop pin={pin} style={style} zoomed={zoomed} onClick={onClick} />;
}

function LbLoop({ pin, style, zoomed, onClick }: { pin: Pin; style?: CSSProperties; zoomed?: boolean; onClick: () => void }) {
  const a = Math.min(4, Math.max(0.25, pin.w && pin.h ? pin.w / pin.h : 16 / 9));
  const vref = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  const [failed, setFailed] = useState(false);
  const [altTried, setAltTried] = useState(false);
  const stream = pin.stream!;

  useEffect(() => {
    const v = vref.current;
    if (!v || isGifFile(pin)) return;
    let hls: { destroy(): void } | null = null;
    let gone = false;
    v.muted = true;
    const start = () => void v.play().catch(() => {});
    if (isHls(pin) && !v.canPlayType('application/vnd.apple.mpegurl')) {
      void loadHls().then((Hls) => {
        if (gone) return;
        if (!Hls.isSupported()) return setFailed(true);
        const h = new Hls({ enableWorker: false, capLevelToPlayerSize: true, maxBufferLength: 20 });
        hls = h;
        h.on(Hls.Events.ERROR, (_e, d) => d.fatal && setFailed(true));
        h.loadSource(stream);
        h.attachMedia(v);
        start();
      });
    } else {
      v.src = stream;
      start();
    }
    return () => {
      gone = true;
      hls?.destroy();
      v.removeAttribute('src');
      v.load();
    };
  }, [stream]); // eslint-disable-line react-hooks/exhaustive-deps

  // a loop that won't open: its other copy, if it came with one
  const alt = pin.alts?.find((x) => x.stream !== stream);
  const onError = () => {
    const v = vref.current;
    if (v && alt && !altTried) {
      setAltTried(true);
      v.src = alt.stream;
      void v.play().catch(() => {});
      return;
    }
    setFailed(true);
  };

  return (
    <div className={`lb-frame lb-media${zoomed ? ' zoomed' : ''}`} style={{ ...style, ['--a' as string]: String(a) }} onClick={onClick}>
      {!playing && <img className="lb-img in" src={pin.full} alt={pin.title} decoding="async" />}
      {isGifFile(pin) ? (
        <img className={`lb-img${playing ? ' in' : ''}`} src={stream} alt={pin.title} decoding="async" onLoad={() => setPlaying(true)} onError={() => setFailed(true)} />
      ) : (
        <video
          ref={vref}
          className={`lb-video${playing ? ' in' : ''}`}
          poster={pin.full}
          playsInline
          loop
          muted
          preload="auto"
          disablePictureInPicture
          onPlaying={() => setPlaying(true)}
          onError={onError}
        />
      )}
      {failed && (
        <a className="lb-media-fail" href={pin.href} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()}>
          This one won’t play here. Open it where it came from
        </a>
      )}
    </div>
  );
}
