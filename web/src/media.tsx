/*
 * Moving pictures: GIFs loop silently for everyone; videos (with Videos on) play
 * in the viewer. Everything plays from /api/stream, which relays the source's
 * bytes (seeking included) and stores nothing, or from a board's own file.
 */
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Play } from 'lucide-react';
import type { Pin } from './api';

const HLS = /mpegurl/i;
const isHls = (p: Pin) => HLS.test(p.streamType ?? '') || /\.m3u8(\?|&|$)|%2Em3u8/i.test(p.stream ?? '');
/** a .gif file plays in an <img>; everything else in a <video> */
export const isGifFile = (p: Pin) => p.streamType === 'image/gif' || (!p.streamType && /\.gif(\?|&|$)|\.gif%3F|\.gif&/i.test(p.stream ?? ''));
/** containers browsers can't open: the relay converts them while they stream */
const NEEDS_CONVERT = /x-matroska|x-msvideo|x-flv|x-ms-wmv|x-ms-asf|video\/mpeg|3gpp|x-m4v-unknown/i;

export const fmtDur = (s: number) => {
  const t = Math.round(s);
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const ss = String(t % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
};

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

type HlsCtor = (typeof import('hls.js/light'))['default'];
let hlsLib: Promise<HlsCtor> | null = null;
const loadHls = () => (hlsLib ??= import('hls.js/light').then((m) => m.default));

/**
 * A converted stream (fragmented MP4 of unknown length) can't be seeked by bytes, and
 * Safari won't play a file it can't fetch in ranges. So it is fed to the element through
 * Media Source (ManagedMediaSource on iPhone) as it arrives; elsewhere, plain src.
 */
type MSCtor = typeof MediaSource;
function playConverted(v: HTMLVideoElement, url: string, onFail: () => void): () => void {
  const MS = ((window as unknown as { ManagedMediaSource?: MSCtor }).ManagedMediaSource ?? window.MediaSource) as MSCtor | undefined;
  const ctl = new AbortController();
  if (!MS) {
    v.src = url;
    return () => ctl.abort();
  }
  const ms = new MS();
  // ManagedMediaSource needs remote playback (AirPlay) off, or it won't attach
  (v as HTMLVideoElement & { disableRemotePlayback: boolean }).disableRemotePlayback = true;
  const objUrl = URL.createObjectURL(ms);
  v.src = objUrl;
  ms.addEventListener(
    'sourceopen',
    async () => {
      try {
        const res = await fetch(url, { signal: ctl.signal });
        if (!res.ok || !res.body) throw new Error(String(res.status));
        const reader = res.body.getReader();
        let sb: SourceBuffer | null = null;
        let head = new Uint8Array(0);
        const append = (chunk: Uint8Array) =>
          new Promise<void>((ok, bad) => {
            const go = () => {
              try {
                sb!.addEventListener('updateend', () => ok(), { once: true });
                sb!.appendBuffer(chunk as BufferSource);
              } catch (e) {
                // full: drop what's already been watched, then try again
                if ((e as DOMException).name === 'QuotaExceededError' && v.currentTime > 12) {
                  sb!.addEventListener('updateend', go, { once: true });
                  sb!.remove(0, v.currentTime - 10);
                } else bad(e);
              }
            };
            go();
          });
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!sb) {
            // the codecs come from the first bytes (the init segment): audio only if there is any
            const merged = new Uint8Array(head.length + value.length);
            merged.set(head);
            merged.set(value, head.length);
            head = merged;
            if (head.length < 4096) continue;
            const audio = new TextDecoder('latin1').decode(head.subarray(0, 65536)).includes('mp4a');
            sb = ms.addSourceBuffer(`video/mp4; codecs="avc1.640028${audio ? ', mp4a.40.2' : ''}"`);
            await append(head);
            continue;
          }
          await append(value);
        }
        if (!sb && head.length) {
          sb = ms.addSourceBuffer('video/mp4; codecs="avc1.640028, mp4a.40.2"');
          await append(head);
        }
        if (ms.readyState === 'open') ms.endOfStream();
      } catch {
        if (!ctl.signal.aborted) onFail();
      }
    },
    { once: true },
  );
  return () => {
    ctl.abort();
    URL.revokeObjectURL(objUrl);
  };
}

/**
 * The viewer's player. GIFs loop silently; videos start playing (with sound when the
 * browser allows it, else muted) with the source's own controls. The still poster shows
 * until the first frame arrives.
 */
export function LbMedia({ pin, style, zoomed, onClick }: { pin: Pin; style?: CSSProperties; zoomed?: boolean; scale?: number; onClick: () => void }) {
  const a = Math.min(4, Math.max(0.25, pin.w && pin.h ? pin.w / pin.h : 16 / 9));
  const vref = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  const [failed, setFailed] = useState(false);
  const [converting, setConverting] = useState(false);
  const stopConvert = useRef<(() => void) | null>(null);
  const gif = pin.media === 'gif';
  const stream = pin.stream!;
  const local = !stream.startsWith('/api/stream');

  useEffect(() => {
    const v = vref.current;
    if (!v || isGifFile(pin)) return;
    let hls: { destroy(): void } | null = null;
    let gone = false;
    stopConvert.current = null;
    const start = () => {
      if (gif) v.muted = true;
      v.play().catch(() => {
        // sound needs a tap first on most phones: start muted, the controls unmute
        v.muted = true;
        v.play().catch(() => {});
      });
    };
    if (isHls(pin) && !v.canPlayType('application/vnd.apple.mpegurl')) {
      void loadHls().then((Hls) => {
        if (gone) return;
        if (!Hls.isSupported()) return setFailed(true);
        // no worker: the page's policy allows scripts from openchan only, not blob: workers
        const h = new Hls({ enableWorker: false, capLevelToPlayerSize: true, maxBufferLength: 30 });
        hls = h;
        h.on(Hls.Events.ERROR, (_e, d) => d.fatal && setFailed(true));
        h.loadSource(stream);
        h.attachMedia(v);
        start();
      });
    } else {
      const convert = !local && !!pin.streamType && NEEDS_CONVERT.test(pin.streamType) && !v.canPlayType(pin.streamType);
      setConverting(convert);
      if (convert) stopConvert.current = playConverted(v, `${stream}&remux=1`, () => setFailed(true));
      else v.src = stream;
      start();
    }
    return () => {
      gone = true;
      hls?.destroy();
      stopConvert.current?.();
      v.removeAttribute('src');
      v.load();
    };
  }, [stream]); // eslint-disable-line react-hooks/exhaustive-deps

  const onError = () => {
    const v = vref.current;
    if (!v) return;
    // the browser couldn't open it as is: one more try, converted on the way
    if (!local && !isHls(pin) && !converting) {
      setConverting(true);
      stopConvert.current = playConverted(v, `${stream}&remux=1`, () => setFailed(true));
      v.play().catch(() => {
        v.muted = true;
        v.play().catch(() => {});
      });
      return;
    }
    setFailed(true);
  };

  return (
    <div className={`lb-frame lb-media${zoomed ? ' zoomed' : ''}`} style={{ ...style, ['--a' as string]: String(a) }} onClick={gif ? onClick : undefined}>
      {!playing && <img className="lb-img in" src={pin.full} alt={pin.title} decoding="async" />}
      {isGifFile(pin) ? (
        <img className={`lb-img${playing ? ' in' : ''}`} src={stream} alt={pin.title} decoding="async" onLoad={() => setPlaying(true)} onError={() => setFailed(true)} />
      ) : (
        <video
          ref={vref}
          className={`lb-video${playing ? ' in' : ''}`}
          poster={pin.full}
          playsInline
          loop={gif}
          muted={gif}
          controls={!gif}
          preload="auto"
          disablePictureInPicture={gif}
          onPlaying={() => setPlaying(true)}
          onError={onError}
          onClick={(e) => e.stopPropagation()}
        />
      )}
      {failed && (
        <a className="lb-media-fail" href={pin.href} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()}>
          This one won’t play here. Open it where it came from
        </a>
      )}
      {converting && !playing && !failed && <span className="lb-media-note">Converting while it streams…</span>}
    </div>
  );
}
