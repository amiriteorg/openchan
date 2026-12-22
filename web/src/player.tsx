/*
 * The viewer's video player. Every byte comes through /api/stream (relayed, never
 * stored) or a board's own file. A clip can come in several copies (sizes, formats, an
 * HLS playlist): the player opens the first this browser can play, moves on when one
 * fails or stalls, and converts on the server only as a last resort.
 *
 * Controls: tap shows them (and hides them), double-tap a side skips 10 s, the bar
 * scrubs with buffered progress, sound and speed and quality and captions sit in reach,
 * and the keyboard does the rest (space/K, J/L, ←/→ with Shift, ↑/↓, M, F, C, 0–9).
 */
import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { Captions, Check, ChevronLeft, Maximize, Minimize, Pause, PictureInPicture2, Play, RotateCcw, Settings, Volume1, Volume2, VolumeX } from 'lucide-react';
import type { Pin } from './api';
import { fmtDur, isHlsUrl, loadHls, mediaSourceCtor, NEEDS_CONVERT, playConverted } from './mediaUtil';

type Mode = 'native' | 'hls' | 'convert';
interface Src {
  url: string;
  type: string;
  h?: number;
  hls: boolean;
}
interface Attempt {
  src: Src;
  mode: Mode;
}

const coarse = () => typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
const apple = () => /Apple/.test(navigator.vendor || '');

/** The order to try a clip's copies in, for this browser. */
export function planFor(pin: Pin, v: HTMLVideoElement): Attempt[] {
  const all: Src[] = [
    { url: pin.stream!, type: pin.streamType ?? '', h: pin.streamH },
    ...(pin.alts ?? []).map((a) => ({ url: a.stream, type: a.type, h: a.h })),
  ].map((s) => ({ ...s, hls: isHlsUrl(s.url, s.type) }));
  const local = !pin.stream!.startsWith('/api/stream');
  const nativeHls = !!v.canPlayType('application/vnd.apple.mpegurl');
  const mse = !!mediaSourceCtor();
  // Safari plays HLS best itself; elsewhere hls.js (quality menu, split audio tracks)
  const forceJs = mse && localStorage.getItem('oc.hlsjs') === '1'; // for testing the hls.js path on Safari
  const hlsMode: Mode | null = nativeHls && !forceJs && (apple() || !mse) ? 'native' : mse ? 'hls' : nativeHls ? 'native' : null;
  const playable = (s: Src) => (s.hls ? !!hlsMode : !s.type || !!v.canPlayType(s.type));
  const plan: Attempt[] = all.filter(playable).map((src) => ({ src, mode: src.hls ? hlsMode! : 'native' }));
  if (!local) {
    // last resort: the server converts it as it streams (the first copy this browser can't open, else the first file)
    const direct = all.filter((s) => !s.hls);
    const conv = direct.find((s) => !playable(s)) ?? direct[0];
    if (conv) plan.push({ src: conv, mode: 'convert' });
  }
  return plan;
}

/** the element's subtitle tracks (an index loop: Safari's TextTrackList isn't iterable) */
function subtitleTracks(v: HTMLVideoElement): TextTrack[] {
  const out: TextTrack[] = [];
  for (let i = 0; i < v.textTracks.length; i++) {
    const t = v.textTracks[i];
    if (t.kind === 'subtitles' || t.kind === 'captions') out.push(t);
  }
  return out;
}

/* ---------- small persisted preferences ---------- */

interface Prefs {
  vol: number;
  muted: boolean;
  cc: boolean;
}
const PREFS = 'oc.player';
const readPrefs = (): Prefs => {
  try {
    return {
      vol: 1,
      muted: false,
      cc: false,
      ...JSON.parse(localStorage.getItem(PREFS) || '{}'),
    };
  } catch {
    return { vol: 1, muted: false, cc: false };
  }
};
const savePrefs = (p: Partial<Prefs>) => {
  try {
    localStorage.setItem(PREFS, JSON.stringify({ ...readPrefs(), ...p }));
  } catch {
    /* private mode */
  }
};
/** where each clip was left, for this visit */
const resumeAt = new Map<string, number>();

const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2];

type HlsInstance = {
  destroy(): void;
  levels: { height: number; bitrate: number }[];
  currentLevel: number;
  autoLevelEnabled: boolean;
  startLoad(): void;
  recoverMediaError(): void;
};

export function VideoPlayer({ pin, style, zoomed }: { pin: Pin; style?: CSSProperties; zoomed?: boolean }) {
  const a = Math.min(4, Math.max(0.25, pin.w && pin.h ? pin.w / pin.h : 16 / 9));
  const root = useRef<HTMLDivElement>(null);
  const vref = useRef<HTMLVideoElement>(null);
  const scrub = useRef<HTMLDivElement>(null);
  // the player is keyed by clip: the order is worked out once, against a probe element
  const plan = useRef<Attempt[]>(null as unknown as Attempt[]);
  plan.current ??= planFor(pin, document.createElement('video'));
  const [at, setAt] = useState(0);
  // the same copy again (after a hiccup mid-clip): bumps re-open it without moving on
  const [again, setAgain] = useState(0);
  const played = useRef(false);
  const retries = useRef({ at: -1, n: 0 });
  const carry = useRef<{ t: number; play: boolean } | null>(null);
  // a size picked from the menu that won't open goes back to the one that played
  const pickedFrom = useRef<number | null>(null);
  const hlsRef = useRef<HlsInstance | null>(null);

  const [shown, setShown] = useState(false); // first frame is up
  const [paused, setPaused] = useState(true);
  const [ended, setEnded] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [blocked, setBlocked] = useState(false); // the browser refused to start it, even silent
  const [failed, setFailed] = useState(false);
  const [time, setTime] = useState(0);
  const [dur, setDur] = useState(pin.dur ?? 0);
  const [buf, setBuf] = useState(0);
  const [muted, setMuted] = useState(false);
  const [vol, setVol] = useState(1);
  const [autoMuted, setAutoMuted] = useState(false);
  const [rate, setRate] = useState(1);
  const [loop, setLoop] = useState(false);
  const [levels, setLevels] = useState<{ height: number; i: number }[]>([]);
  const [level, setLevel] = useState(-1); // hls.js: -1 = auto
  const [autoH, setAutoH] = useState(0);
  const [tracks, setTracks] = useState(0);
  const [cc, setCc] = useState(false);
  const [full, setFull] = useState(false);
  const [menu, setMenu] = useState<null | 'main' | 'quality'>(null);
  const [active, setActive] = useState(true); // controls showing
  const [scrubbing, setScrubbing] = useState(false);
  const [tip, setTip] = useState<{ x: number; t: number } | null>(null);
  const [skip, setSkip] = useState<{
    side: 'l' | 'r';
    n: number;
    k: number;
  } | null>(null);
  const [remain, setRemain] = useState(false);

  const attempt = plan.current[at] as Attempt | undefined;
  const converting = attempt?.mode === 'convert';

  /* ---------- opening a copy ---------- */

  const next = useCallback(() => {
    const v = vref.current;
    if (!v) return;
    const back = pickedFrom.current;
    pickedFrom.current = null;
    // back to the copy that played, at the place and in the state of the moment it was left
    if (back != null) return setAt(back);
    carry.current = {
      t: v.currentTime || carry.current?.t || 0,
      play: !v.paused || !carry.current || carry.current.play,
    };
    setAt((i) => i + 1);
  }, []);

  useEffect(() => {
    const v = vref.current;
    if (!v) return;
    const a = plan.current[at];
    if (!a) return setFailed(true);
    played.current = false;
    if (retries.current.at !== at) retries.current = { at, n: 0 };
    setFailed(false);
    setWaiting(true);
    setLevels([]);
    setLevel(-1);
    let gone = false;
    let stop: (() => void) | null = null;
    const prefs = readPrefs();
    if (at === 0) {
      v.volume = prefs.vol;
      v.muted = prefs.muted;
      setCc(prefs.cc);
    }
    const resume = carry.current?.t ?? (at === 0 ? (resumeAt.get(pin.id) ?? 0) : 0);
    const wantPlay = carry.current?.play ?? true;
    const refused = () => {
      if (gone) return;
      setPaused(true);
      setWaiting(false);
      setBlocked(true);
    };
    const start = () => {
      if (gone) return;
      if (!wantPlay) return refused();
      v.play().catch((e: DOMException) => {
        // sound needs a tap first on most phones: start muted, say so, one tap unmutes
        if (e.name === 'NotAllowedError' && !v.muted) {
          v.muted = true;
          setAutoMuted(true);
          v.play().catch(() => refused());
        } else refused();
      });
    };
    const seekOnce = () => {
      const d = length();
      if (resume > 1 && (!d || resume < d - 2)) v.currentTime = resume;
    };
    v.addEventListener('loadedmetadata', seekOnce, { once: true });

    // a copy that shows nothing within 15 s is as good as gone: try the next one
    const watchdog = setTimeout(() => {
      if (!gone && v.readyState < 2 && plan.current[at + 1]) next();
    }, 15_000);
    const settled = () => clearTimeout(watchdog);
    v.addEventListener('loadeddata', settled, { once: true });

    if (a.mode === 'hls') {
      void loadHls().then((Hls) => {
        if (gone) return;
        if (!Hls.isSupported()) return next();
        // no worker: the page's policy allows scripts from openchan only, not blob: workers
        const h = new Hls({
          enableWorker: false,
          capLevelToPlayerSize: true,
          startLevel: -1,
          abrEwmaDefaultEstimate: 1_500_000,
          maxBufferLength: 30,
          maxMaxBufferLength: 120,
          backBufferLength: 30,
          startPosition: resume > 1 ? resume : -1,
          renderTextTracksNatively: true,
        });
        hlsRef.current = h as unknown as HlsInstance;
        let netRetry = 0;
        let mediaRetry = 0;
        h.on(Hls.Events.MANIFEST_PARSED, () => {
          setLevels(
            h.levels
              .map((l, i) => ({ height: l.height, i }))
              .filter((l) => l.height > 0)
              .sort((x, y) => y.height - x.height)
              .filter((l, k, arr) => arr.findIndex((o) => o.height === l.height) === k),
          );
          start();
        });
        h.on(Hls.Events.LEVEL_SWITCHED, (_e, d) => setAutoH(h.levels[d.level]?.height ?? 0));
        h.on(Hls.Events.ERROR, (_e, d) => {
          if (!d.fatal) return;
          if (d.type === Hls.ErrorTypes.NETWORK_ERROR && netRetry++ < 1) return h.startLoad();
          if (d.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRetry++ < 1) return h.recoverMediaError();
          next();
        });
        h.loadSource(a.src.url);
        h.attachMedia(v);
      });
      stop = () => {
        hlsRef.current?.destroy();
        hlsRef.current = null;
      };
    } else if (a.mode === 'convert') {
      stop = playConverted(v, `${a.src.url}&remux=1`, () => !gone && next(), pin.dur);
      start();
    } else {
      v.src = a.src.url;
      start();
    }
    return () => {
      gone = true;
      clearTimeout(watchdog);
      v.removeEventListener('loadedmetadata', seekOnce);
      v.removeEventListener('loadeddata', settled);
      stop?.();
      v.removeAttribute('src');
      v.load();
    };
  }, [at, again]); // eslint-disable-line react-hooks/exhaustive-deps

  // where it was left, for next time it opens during this visit
  useEffect(
    () => () => {
      const v = vref.current;
      const t = v?.currentTime ?? 0;
      const d = Number.isFinite(v?.duration) ? v!.duration : (pin.dur ?? 0);
      if (t > 5 && d && t < d - 8) resumeAt.set(pin.id, t);
      else resumeAt.delete(pin.id);
    },
    [pin.id, pin.dur],
  );

  /* ---------- element → state ---------- */

  const length = () => {
    const v = vref.current;
    if (!v) return 0;
    const own = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : 0;
    // fragmented MP4s can report nonsense (hours for a short clip): the source's figure wins when far off
    if (pin.dur && (!own || Math.abs(own - pin.dur) > Math.max(5, pin.dur * 0.25))) return pin.dur;
    return own || pin.dur || 0;
  };
  /** how far it can be moved to: the whole clip, or only what has arrived while converting */
  const reach = () => {
    const v = vref.current;
    if (!v) return 0;
    if (!converting) return length();
    const b = v.buffered;
    return b.length ? b.end(b.length - 1) : 0;
  };
  const bufferedAhead = (v: HTMLVideoElement) => {
    const b = v.buffered;
    for (let i = 0; i < b.length; i++) if (b.start(i) <= v.currentTime + 0.5 && b.end(i) >= v.currentTime) return b.end(i);
    return b.length ? b.end(b.length - 1) : 0;
  };

  useEffect(() => {
    const v = vref.current;
    if (!v) return;
    let stall: ReturnType<typeof setTimeout> | undefined;
    const on: Record<string, () => void> = {
      play: () => {
        setPaused(false);
        setEnded(false);
        setBlocked(false);
      },
      loadeddata: () => setShown(true),
      pause: () => setPaused(true),
      playing: () => {
        played.current = true;
        pickedFrom.current = null;
        setShown(true);
        setWaiting(false);
        clearTimeout(stall);
      },
      waiting: () => {
        setWaiting(true);
        // stuck mid-clip for 20 s with another copy to try: move over, keeping the place
        clearTimeout(stall);
        stall = setTimeout(() => {
          const a = plan.current[at];
          if (v.readyState < 3 && a && a.mode !== 'convert' && plan.current[at + 1]?.mode !== 'convert') next();
        }, 20_000);
      },
      canplay: () => setWaiting(false),
      seeked: () => setWaiting(false),
      ended: () => {
        setEnded(true);
        setPaused(true);
      },
      timeupdate: () => setTime(v.currentTime),
      durationchange: () => setDur(length()),
      loadedmetadata: () => {
        setDur(length());
        setTracks(subtitleTracks(v).length);
      },
      progress: () => {
        const d = length();
        setBuf(d ? Math.min(1, bufferedAhead(v) / d) : 0);
      },
      volumechange: () => {
        setMuted(v.muted);
        setVol(v.volume);
      },
      ratechange: () => setRate(v.playbackRate),
      error: () => {
        // hls.js has its own recovery
        if (plan.current[at]?.mode === 'hls') return;
        // a copy that was playing and broke (a dropped connection, a source saying "slow down"
        // on a seek): open it again where it was, twice, before giving up on it
        if (played.current && plan.current[at]?.mode === 'native' && retries.current.n < 2) {
          retries.current.n++;
          carry.current = {
            t: v.currentTime || carry.current?.t || 0,
            play: true,
          };
          setWaiting(true);
          setTimeout(() => setAgain((x) => x + 1), 1000 * retries.current.n);
          return;
        }
        next();
      },
    };
    for (const [k, f] of Object.entries(on)) v.addEventListener(k, f);
    const tt = () => setTracks(subtitleTracks(v).length);
    v.textTracks.addEventListener?.('addtrack', tt);
    return () => {
      clearTimeout(stall);
      for (const [k, f] of Object.entries(on)) v.removeEventListener(k, f);
      v.textTracks.removeEventListener?.('addtrack', tt);
    };
  }, [at]); // eslint-disable-line react-hooks/exhaustive-deps

  // the bar moves every frame while playing (time state only ticks a few times a second)
  useEffect(() => {
    const v = vref.current;
    const s = scrub.current;
    if (!v || !s || paused || scrubbing) return;
    let raf = 0;
    const tick = () => {
      const d = length();
      s.style.setProperty('--p', String(d ? Math.min(1, v.currentTime / d) : 0));
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [paused, scrubbing, at]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (scrubbing) return;
    const d = length();
    scrub.current?.style.setProperty('--p', String(d ? Math.min(1, time / d) : 0));
  }, [time, dur, scrubbing]); // eslint-disable-line react-hooks/exhaustive-deps

  // captions follow the switch (and new tracks as they appear)
  useEffect(() => {
    const v = vref.current;
    if (!v) return;
    const list = subtitleTracks(v);
    const lang = (navigator.language || 'en').slice(0, 2).toLowerCase();
    const pick = list.find((t) => t.language?.toLowerCase().startsWith(lang)) ?? list[0];
    for (const t of list) t.mode = cc && t === pick ? 'showing' : 'disabled';
  }, [cc, tracks]);

  /* ---------- fullscreen, picture in picture, lock screen ---------- */

  useEffect(() => {
    const f = () => setFull(document.fullscreenElement === root.current);
    document.addEventListener('fullscreenchange', f);
    return () => document.removeEventListener('fullscreenchange', f);
  }, []);

  useEffect(() => {
    const ms = navigator.mediaSession;
    if (!ms || typeof MediaMetadata === 'undefined') return;
    const v = vref.current!;
    ms.metadata = new MediaMetadata({
      title: pin.title || 'Video',
      artist: pin.creator || pin.source || 'openchan',
      artwork: pin.full ? [{ src: pin.full }] : [],
    });
    const set = (k: MediaSessionAction, f: MediaSessionActionHandler | null) => {
      try {
        ms.setActionHandler(k, f);
      } catch {
        /* not offered here */
      }
    };
    set('play', () => void v.play());
    set('pause', () => v.pause());
    set('seekbackward', () => seekBy(-10));
    set('seekforward', () => seekBy(10));
    set('seekto', (d) => d.seekTime != null && seekTo(d.seekTime));
    return () => {
      ms.metadata = null;
      (['play', 'pause', 'seekbackward', 'seekforward', 'seekto'] as MediaSessionAction[]).forEach((k) => set(k, null));
    };
  }, [pin.id]); // eslint-disable-line react-hooks/exhaustive-deps

  /* ---------- actions ---------- */

  const poke = useCallback(() => setActive(true), []);
  // controls fade after a moment of playing untouched (never while a menu or the scrubber is in use)
  useEffect(() => {
    if (!active || paused || menu || scrubbing) return;
    const t = setTimeout(() => setActive(false), coarse() ? 3200 : 2400);
    return () => clearTimeout(t);
  }, [active, paused, menu, scrubbing]);

  const toggle = () => {
    const v = vref.current;
    if (!v) return;
    if (v.paused || v.ended) {
      if (v.ended) v.currentTime = 0;
      void v.play().catch(() => {});
    } else v.pause();
    poke();
  };
  const seekTo = (t: number) => {
    const v = vref.current;
    if (!v) return;
    const target = Math.max(0, Math.min(t, Math.max(0, reach() - 0.25)));
    v.currentTime = target;
    setTime(target);
    setEnded(false);
  };
  const seekBy = (d: number) => seekTo((vref.current?.currentTime ?? 0) + d);
  const setMute = (m: boolean) => {
    const v = vref.current;
    if (!v) return;
    v.muted = m;
    if (!m && v.volume === 0) v.volume = 0.5;
    setAutoMuted(false);
    savePrefs({ muted: m, vol: v.volume });
  };
  const setVolume = (x: number) => {
    const v = vref.current;
    if (!v) return;
    v.volume = Math.max(0, Math.min(1, x));
    v.muted = v.volume === 0;
    setAutoMuted(false);
    savePrefs({ vol: v.volume, muted: v.muted });
  };
  const setSpeed = (r: number) => {
    const v = vref.current;
    if (v) v.playbackRate = r;
  };
  const pickQuality = (q: number) => {
    setMenu(null);
    const h = hlsRef.current;
    if (h) {
      h.currentLevel = q; // -1: back to automatic
      setLevel(q);
      return;
    }
    // a different file: carry the place and the playing state over
    const v = vref.current;
    if (!v || q === at) return;
    carry.current = { t: v.currentTime, play: !v.paused };
    pickedFrom.current = at;
    setAt(q);
  };
  const fullscreen = () => {
    const el = root.current;
    const v = vref.current as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null;
    if (!el || !v) return;
    if (document.fullscreenElement) return void document.exitFullscreen().catch(() => {});
    if (el.requestFullscreen) {
      el.requestFullscreen({ navigationUI: 'hide' }).catch(() => v.webkitEnterFullscreen?.());
      // a phone held sideways: let it turn
      (
        screen.orientation as ScreenOrientation & {
          lock?: (o: string) => Promise<void>;
        }
      )
        ?.lock?.(a >= 1 ? 'landscape' : 'portrait')
        .catch(() => {});
    } else v.webkitEnterFullscreen?.(); // iPhone: the system player
  };
  const pip = () => {
    const v = vref.current as
      | (HTMLVideoElement & {
          webkitSetPresentationMode?: (m: string) => void;
          webkitPresentationMode?: string;
        })
      | null;
    if (!v) return;
    if (document.pictureInPictureElement) return void document.exitPictureInPicture().catch(() => {});
    if (v.requestPictureInPicture) return void v.requestPictureInPicture().catch(() => {});
    v.webkitSetPresentationMode?.(v.webkitPresentationMode === 'picture-in-picture' ? 'inline' : 'picture-in-picture');
  };
  const canPip =
    typeof document !== 'undefined' && (!!document.pictureInPictureEnabled || 'webkitSetPresentationMode' in HTMLVideoElement.prototype) && !converting;

  /* ---------- keyboard ---------- */

  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  keys.current = (e) => {
    const t = e.target as HTMLElement | null;
    if (e.metaKey || e.ctrlKey || e.altKey || t?.closest('input, textarea, [contenteditable]')) return;
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    // a focused button takes its own space / enter
    if ((k === ' ' || k === 'Enter') && t?.closest('button, a')) return;
    let used = true;
    if (k === 'Escape' && menu) setMenu(null);
    else if (k === ' ' || k === 'k') toggle();
    else if (t?.closest('.vp-scrub') && (k === 'ArrowLeft' || k === 'ArrowRight')) seekBy(k === 'ArrowLeft' ? -5 : 5);
    else if (k === 'j') seekBy(-10);
    else if (k === 'l') seekBy(10);
    else if (e.shiftKey && k === 'ArrowLeft') seekBy(-5);
    else if (e.shiftKey && k === 'ArrowRight') seekBy(5);
    else if (k === 'ArrowUp') setVolume((vref.current?.volume ?? 1) + 0.1);
    else if (k === 'ArrowDown') setVolume((vref.current?.volume ?? 1) - 0.1);
    else if (k === 'm') setMute(!vref.current?.muted);
    else if (k === 'f') fullscreen();
    else if (k === 'c' && tracks) setCc((x) => (savePrefs({ cc: !x }), !x));
    else if (k === 'Home') seekTo(0);
    else if (k === 'End') seekTo(length());
    else if (/^[0-9]$/.test(k)) seekTo((length() * Number(k)) / 10);
    else if (k === '<' || k === '>') {
      const i = SPEEDS.indexOf(vref.current?.playbackRate ?? 1);
      const r = SPEEDS[Math.max(0, Math.min(SPEEDS.length - 1, (i < 0 ? 2 : i) + (k === '>' ? 1 : -1)))];
      if (vref.current) vref.current.playbackRate = r;
    } else used = false;
    if (!used) return;
    // the viewer's own keys (←/→ next picture, 0 zoom) stay theirs unless used here
    e.preventDefault();
    e.stopPropagation();
    poke();
  };
  useEffect(() => {
    const k = (e: KeyboardEvent) => keys.current(e);
    addEventListener('keydown', k, true);
    return () => removeEventListener('keydown', k, true);
  }, []);

  /* ---------- the picture: tap, double-tap, click ---------- */

  const lastTap = useRef<{ at: number; side: 'l' | 'c' | 'r' } | null>(null);
  // a single tap waits a moment: it may be the first of two (a skip), which shouldn't hide the bar
  const pendingTap = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(pendingTap.current), []);
  const downAt = useRef<{ x: number; y: number } | null>(null);
  const onSurface = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    // the end of a swipe or a pinch isn't a tap
    const d0 = downAt.current;
    downAt.current = null;
    if (!d0 || Math.hypot(e.clientX - d0.x, e.clientY - d0.y) > 10) return;
    const r = e.currentTarget.getBoundingClientRect();
    const fx = (e.clientX - r.left) / r.width;
    const side = fx < 0.33 ? 'l' : fx > 0.67 ? 'r' : 'c';
    const now = Date.now();
    const prev = lastTap.current;
    const double = !!prev && now - prev.at < 320 && prev.side === side;
    lastTap.current = { at: now, side };
    if (e.pointerType === 'mouse') {
      // a click plays or pauses; a double-click (both clicks toggled: net nothing) goes full screen
      toggle();
      if (double) {
        lastTap.current = null;
        fullscreen();
      }
      return;
    }
    // touch: a tap shows or hides the controls; two on a side skip 10 s (more taps, further)
    clearTimeout(pendingTap.current);
    if (double && side !== 'c') {
      seekBy(side === 'l' ? -10 : 10);
      setSkip((s) => ({
        side,
        n: s && s.side === side ? s.n + 10 : 10,
        k: now,
      }));
      return;
    }
    if (double) {
      lastTap.current = null;
      toggle();
      return;
    }
    if (skip && now - skip.k < 700) {
      // still tapping out skips: keep counting
      if (side !== 'c') {
        seekBy(side === 'l' ? -10 : 10);
        setSkip((s) => ({
          side,
          n: s && s.side === side ? s.n + 10 : 10,
          k: now,
        }));
      }
      return;
    }
    const wasPaused = paused;
    pendingTap.current = setTimeout(() => setActive((x) => !x || wasPaused), 260);
  };
  useEffect(() => {
    if (!skip) return;
    const t = setTimeout(() => setSkip(null), 700);
    return () => clearTimeout(t);
  }, [skip]);

  /* ---------- scrubber ---------- */

  const fracAt = (clientX: number) => {
    const r = scrub.current!.getBoundingClientRect();
    return Math.max(0, Math.min(1, (clientX - r.left) / r.width));
  };
  const wasPlaying = useRef(false);
  const lastPreview = useRef(0);
  const onScrubDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const v = vref.current;
    if (!v || !length()) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    wasPlaying.current = !v.paused;
    v.pause();
    setScrubbing(true);
    onScrubMove(e);
  };
  const onScrubMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = length();
    if (!d) return;
    const f = fracAt(e.clientX);
    const r = scrub.current!.getBoundingClientRect();
    if (scrubbing || e.type === 'pointerdown') {
      scrub.current!.style.setProperty('--p', String(f));
      setTip({ x: e.clientX - r.left, t: f * d });
      // a whole file can show the frame under the finger as it moves
      const v = vref.current;
      const now = performance.now();
      if (v && !hlsRef.current && !converting && now - lastPreview.current > 120) {
        lastPreview.current = now;
        const t = Math.min(f * d, reach() - 0.25);
        const fast = (v as HTMLVideoElement & { fastSeek?: (t: number) => void }).fastSeek;
        if (fast) fast.call(v, t);
        else v.currentTime = t;
      }
    } else if (e.pointerType === 'mouse') setTip({ x: e.clientX - r.left, t: f * d });
  };
  const onScrubUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!scrubbing) return;
    e.stopPropagation();
    setScrubbing(false);
    setTip(null);
    seekTo(fracAt(e.clientX) * length());
    if (wasPlaying.current) void vref.current?.play().catch(() => {});
    poke();
  };

  /* ---------- render ---------- */

  const nativeHls = plan.current.findIndex((p) => p.mode === 'native' && p.src.hls);
  const fixed = plan.current
    .map((p, i) => ({ p, i }))
    // an HLS stream's own pieces (PeerTube's "-fragmented" files) have no seek index: the stream covers those sizes
    .filter(({ p }) => p.mode === 'native' && !p.src.hls && p.src.h && !(nativeHls >= 0 && /-fragmented\.mp4/.test(p.src.url)))
    .filter(({ p }, k, arr) => arr.findIndex((o) => o.p.src.h === p.src.h) === k)
    .sort((x, y) => (y.p.src.h ?? 0) - (x.p.src.h ?? 0))
    .map(({ p, i }) => ({ label: `${p.src.h}p`, value: i }));
  // Safari plays HLS itself (no levels to pick): the adaptive stream is "Auto", beside the fixed sizes
  const qualityOpts: { label: string; value: number }[] = levels.length
    ? [{ label: autoH ? `Auto (${autoH}p)` : 'Auto', value: -1 }, ...levels.map((l) => ({ label: `${l.height}p`, value: l.i }))]
    : nativeHls >= 0 && fixed.length
      ? [{ label: 'Auto', value: nativeHls }, ...fixed]
      : fixed;
  const qualityNow = levels.length ? level : at;
  const qualityLabel = qualityOpts.find((o) => o.value === qualityNow)?.label ?? (attempt?.src.h ? `${attempt.src.h}p` : 'Auto');
  const showBar = (active || paused || !!menu || scrubbing) && !zoomed && !failed && (shown || blocked);
  const VolIcon = muted || vol === 0 ? VolumeX : vol < 0.5 ? Volume1 : Volume2;
  const d = dur || length();

  return (
    <div
      ref={root}
      className={`lb-frame lb-media vp${zoomed ? ' zoomed' : ''}${showBar ? ' vp-on' : ' vp-off'}${full ? ' vp-full' : ''}`}
      style={{ ...style, ['--a' as string]: String(a) }}
      onClick={(e) => e.stopPropagation()}
      onPointerMove={(e) => e.pointerType === 'mouse' && poke()}
    >
      {!shown && <img className="lb-img in" src={pin.full} alt={pin.title} decoding="async" />}
      <video
        ref={vref}
        className={`lb-video${shown ? ' in' : ''}`}
        poster={pin.full}
        playsInline
        loop={loop}
        preload="auto"
        aria-label={pin.title || 'Video'}
      />
      <div className="vp-surface" onPointerDown={(e) => (downAt.current = e.isPrimary ? { x: e.clientX, y: e.clientY } : null)} onPointerUp={onSurface} />

      {waiting && !failed && !(paused && (shown || blocked)) && <span className="vp-spin" aria-label="Loading" />}
      {paused && (shown || blocked) && !scrubbing && !failed && (
        <button className="vp-big" aria-label={ended ? 'Play again' : 'Play'} onClick={toggle}>
          {ended ? <RotateCcw size={30} /> : <Play size={32} fill="currentColor" strokeWidth={0} />}
        </button>
      )}
      {skip && (
        <span className={`vp-skip ${skip.side}`} key={skip.k} aria-hidden>
          {skip.side === 'l' ? `−${skip.n} s` : `+${skip.n} s`}
        </span>
      )}
      {autoMuted && muted && !failed && (
        <button className="vp-unmute" onClick={() => setMute(false)}>
          <VolumeX size={15} /> Tap for sound
        </button>
      )}
      {converting && !shown && !failed && <span className="lb-media-note">Converting while it streams…</span>}
      {failed && (
        <a className="lb-media-fail" href={pin.href} target="_blank" rel="noopener noreferrer">
          This one won’t play here. Open it where it came from
        </a>
      )}

      <div className="vp-bar" data-no-swipe onPointerDown={poke} aria-hidden={!showBar}>
        <div
          ref={scrub}
          className={`vp-scrub${scrubbing ? ' on' : ''}`}
          role="slider"
          tabIndex={showBar ? 0 : -1}
          aria-label="Seek"
          aria-valuemin={0}
          aria-valuemax={Math.round(d)}
          aria-valuenow={Math.round(time)}
          aria-valuetext={`${fmtDur(time)} of ${fmtDur(d)}`}
          onPointerDown={onScrubDown}
          onPointerMove={onScrubMove}
          onPointerUp={onScrubUp}
          onPointerCancel={onScrubUp}
          onPointerLeave={() => !scrubbing && setTip(null)}
        >
          <div className="vp-rail">
            <div className="vp-buf" style={{ transform: `scaleX(${buf})` }} />
            <div className="vp-fill" />
          </div>
          <div className="vp-thumb" />
          {tip && (
            <span className="vp-tip" style={{ left: tip.x }}>
              {fmtDur(tip.t)}
            </span>
          )}
        </div>
        <div className="vp-row">
          <button className="vp-btn" aria-label={paused ? 'Play' : 'Pause'} onClick={toggle}>
            {paused ? <Play size={20} fill="currentColor" strokeWidth={0} /> : <Pause size={20} fill="currentColor" strokeWidth={0} />}
          </button>
          <div className="vp-vol">
            <button className="vp-btn" aria-label={muted ? 'Unmute' : 'Mute'} onClick={() => setMute(!muted)}>
              <VolIcon size={20} />
            </button>
            <span className="vp-vol-slot">
              <input
                className="vp-vol-range"
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={muted ? 0 : vol}
                aria-label="Volume"
                onChange={(e) => setVolume(Number(e.target.value))}
                style={{ ['--v' as string]: String(muted ? 0 : vol) }}
              />
            </span>
          </div>
          <button className="vp-time" onClick={() => setRemain((x) => !x)} aria-label="Time">
            {remain && d ? `−${fmtDur(d - time)}` : fmtDur(time)}
            {d ? <span className="vp-dim"> / {fmtDur(d)}</span> : null}
          </button>
          <span className="vp-gap" />
          {tracks > 0 && (
            <button className={`vp-btn${cc ? ' on' : ''}`} aria-label="Captions" aria-pressed={cc} onClick={() => setCc((x) => (savePrefs({ cc: !x }), !x))}>
              <Captions size={20} />
            </button>
          )}
          <div className="vp-menu-wrap">
            <button className={`vp-btn${menu ? ' on' : ''}`} aria-label="Settings" aria-expanded={!!menu} onClick={() => setMenu(menu ? null : 'main')}>
              <Settings size={19} />
            </button>
            {menu && (
              <div className="vp-menu" role="menu" style={{ maxHeight: Math.max(132, (root.current?.clientHeight ?? 400) - 60) }}>
                {menu === 'main' && (
                  <>
                    <div className="vp-speeds" role="group" aria-label="Speed">
                      {SPEEDS.map((r) => (
                        <button key={r} className={`vp-chip${rate === r ? ' on' : ''}`} aria-pressed={rate === r} onClick={() => setSpeed(r)}>
                          {r === 1 ? '1×' : `${r}`.replace(/^0/, '') + '×'}
                        </button>
                      ))}
                    </div>
                    {qualityOpts.length > 1 && (
                      <button className="vp-mi" role="menuitem" onClick={() => setMenu('quality')}>
                        <span>Quality</span>
                        <span className="vp-dim">{qualityLabel}</span>
                      </button>
                    )}
                    <button className="vp-mi" role="menuitemcheckbox" aria-checked={loop} onClick={() => setLoop((x) => !x)}>
                      <span>Loop</span>
                      <span className={`switch sm${loop ? ' on' : ''}`} />
                    </button>
                  </>
                )}
                {menu === 'quality' && (
                  <>
                    <button className="vp-mi back" onClick={() => setMenu('main')}>
                      <ChevronLeft size={16} /> Quality
                    </button>
                    {qualityOpts.map((o) => (
                      <button key={o.value} className="vp-mi" role="menuitemradio" aria-checked={o.value === qualityNow} onClick={() => pickQuality(o.value)}>
                        <span>{o.label}</span>
                        {o.value === qualityNow && <Check size={16} />}
                      </button>
                    ))}
                  </>
                )}
              </div>
            )}
          </div>
          {canPip && (
            <button className="vp-btn" aria-label="Picture in picture" onClick={pip}>
              <PictureInPicture2 size={19} />
            </button>
          )}
          <button className="vp-btn" aria-label={full ? 'Exit full screen' : 'Full screen'} onClick={fullscreen}>
            {full ? <Minimize size={19} /> : <Maximize size={19} />}
          </button>
        </div>
      </div>
    </div>
  );
}
