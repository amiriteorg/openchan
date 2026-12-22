import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type RefObject } from 'react';
import { ArrowRight } from 'lucide-react';
import { searchPage, type Pin } from './api';
import { paletteOf } from './collections';
import { MediaBadge } from './media';
import { fmtDur } from './mediaUtil';
import { href, matureStore, showAiStore, signals, useStore, useVeiled } from './state';

/** Where it's from, whose it is, how big. Each part isolated: a right-to-left name mustn't reorder "1280 × 1707". */
export function Facts({ pin }: { pin: Pin }) {
  const parts = [pin.source, pin.creator && pin.creator !== pin.source ? pin.creator : '', pin.w && pin.h ? `${pin.w} × ${pin.h}` : '', pin.dur ? fmtDur(pin.dur) : ''].filter(Boolean);
  return (
    <span className="lb-facts">
      {parts.map((part, i) => (
        <Fragment key={i}>
          {i > 0 && ' · '}
          <bdi>{part}</bdi>
        </Fragment>
      ))}
    </span>
  );
}

/** Why For you picked it, and the way to say no. */
export function Why({ pin, onLess }: { pin: Pin; onLess: () => void }) {
  if (!pin.why) return null;
  return (
    <span className="lb-why">
      <span>{pin.why.k === 'taste' ? <>Because you like <bdi>{pin.why.l}</bdi></> : pin.why.k === 'near' ? <>Not far from <bdi>{pin.why.l}</bdi></> : 'Something different'}</span>
      <button className="linkish" onClick={onLess}>
        Less like this
      </button>
    </span>
  );
}

/** The picture's own colours: tap one to copy it. */
export function Swatches({ pin }: { pin: Pin }) {
  const [cols, setCols] = useState<string[]>([]);
  const [copied, setCopied] = useState<string | null>(null);
  useEffect(() => {
    if (pin.warn) return;
    let live = true;
    // after the picture itself: swiping past quickly costs nothing
    const t = setTimeout(() => void paletteOf([pin], 5).then((c) => live && setCols([...new Set(c)]), () => {}), 350);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [pin]);
  if (!cols.length) return null;
  return (
    <span className="lb-colours" role="group" aria-label="Colours">
      {cols.map((c) => (
        <button
          key={c}
          style={{ background: c }}
          title={copied === c ? 'Copied' : `Copy ${c.toUpperCase()}`}
          aria-label={`Copy ${c}`}
          onClick={() =>
            void navigator.clipboard?.writeText(c.toUpperCase()).then(() => {
              setCopied(c);
              setTimeout(() => setCopied(null), 1100);
            })
          }
        />
      ))}
      {copied && <span className="lb-copied" role="status">{copied.toUpperCase()} copied</span>}
    </span>
  );
}

const canCompare = (pin: Pin) => !pin.thread && !pin.app;

/*
 * Pictures like this one, page after page. Kept per picture for the visit: swipe on and
 * back, and the list and the place in it are as they were.
 */
interface Like {
  pins: Pin[];
  page: number;
  end: boolean;
  busy: Promise<void> | null;
  failed: boolean;
  /** how many times it was asked: the end of the list is watched afresh after each */
  asked: number;
  scroll: number;
}
const likes = new Map<string, Like>();
function likeOf(key: string): Like {
  const had = likes.get(key);
  const l = had ?? { pins: [], page: 1, end: false, busy: null, failed: false, asked: 0, scroll: 0 };
  likes.delete(key);
  likes.set(key, l);
  if (likes.size > 30) likes.delete(likes.keys().next().value as string);
  return l;
}
const likeKey = (id: string) => `${id}|${matureStore.get()}|${showAiStore.get()}`;

/** The next stretch. The server answers with the sure matches first and the rest a moment later. */
function moreLike(id: string, tell: () => void): Promise<void> {
  const l = likeOf(likeKey(id));
  if (l.end) return Promise.resolve();
  if (l.busy) return l.busy.then(tell);
  l.failed = false;
  l.busy = (async () => {
    const have = new Set([id, ...l.pins.map((p) => p.id)]);
    for (let tries = 0; tries < 7; tries++) {
      // the very first ask takes what the server has in memory, so something's there at once
      const quick = l.page === 1 && !tries;
      const r = await searchPage(`like:${id}`, l.page, matureStore.get(), showAiStore.get(), {}, quick);
      const fresh = r.pins.filter((p) => !have.has(p.id) && have.add(p.id));
      if (fresh.length) {
        l.pins = [...l.pins, ...fresh];
        tell();
      }
      if (quick && r.partial) continue;
      if (r.end || (!r.partial && !r.pins.length) || l.page >= 60) l.end = true;
      if (!r.partial) {
        l.page++;
        return;
      }
      if (fresh.length >= 24) return;
      await new Promise((x) => setTimeout(x, 500 + tries * 500));
    }
    if (!l.pins.length) l.end = true;
  })()
    .catch(() => {
      l.failed = true;
    })
    .finally(() => {
      l.busy = null;
      l.asked++;
    });
  return l.busy.then(tell);
}

/** Someone is staying with a picture: its likes are looked up before they swipe up for them. */
export function warmLike(pin: Pin) {
  if (canCompare(pin) && !likeOf(likeKey(pin.id)).pins.length) void moreLike(pin.id, () => {});
}

const LikeTile = memo(function LikeTile({ pin, onShow }: { pin: Pin; onShow: (p: Pin) => void }) {
  const veiled = useVeiled(pin);
  const [ready, setReady] = useState(false);
  const [gone, setGone] = useState(false);
  const a = Math.min(1.9, Math.max(0.56, pin.w && pin.h ? pin.w / pin.h : 1));
  return (
    <button className={`lb-mini${veiled ? ' veiled' : ''}`} style={{ aspectRatio: String(a), background: pin.color }} onClick={() => !gone && onShow(pin)} aria-label={pin.title || 'Similar picture'}>
      {!gone && <img className={ready ? 'in' : ''} src={pin.thumb} srcSet={pin.srcset} sizes="(max-width: 760px) 50vw, 180px" alt="" loading="lazy" decoding="async" onLoad={() => setReady(true)} onError={() => setGone(true)} />}
      <MediaBadge pin={pin} />
    </button>
  );
});

/** Two columns, each picture under the shorter one: what's placed never moves when more arrive. */
function LikeGrid({ pin, box, onShow }: { pin: Pin; box: RefObject<HTMLDivElement | null>; onShow: (p: Pin) => void }) {
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const l = likeOf(likeKey(pin.id));
  const end = useRef<HTMLDivElement>(null);
  const live = useRef(true);
  const ask = useCallback(() => void moreLike(pin.id, () => live.current && redraw()), [pin.id]);
  useEffect(() => {
    live.current = true;
    return () => void (live.current = false);
  }, []);
  // nothing is asked until the details stay on a picture for a moment (swiping past costs nothing)
  useEffect(() => {
    if (l.pins.length) return;
    const t = setTimeout(ask, l.busy ? 0 : 250);
    return () => clearTimeout(t);
  }, [ask]); // eslint-disable-line react-hooks/exhaustive-deps
  // the next stretch is fetched about two screens before the end comes into view
  useEffect(() => {
    if (!end.current || l.end || l.failed || !l.pins.length) return;
    const io = new IntersectionObserver(([e]) => e.isIntersecting && ask(), { root: box.current, rootMargin: '0px 0px 1400px 0px' });
    io.observe(end.current);
    return () => io.disconnect();
  }, [l.pins.length, l.asked, l.end, l.failed, ask, box]);
  const cols = useMemo(() => {
    const out: Pin[][] = [[], []];
    const h = [0, 0];
    for (const p of l.pins) {
      const c = h[0] <= h[1] ? 0 : 1;
      out[c].push(p);
      h[c] += 1 / Math.min(1.9, Math.max(0.56, p.w && p.h ? p.w / p.h : 1)) + 0.03;
    }
    return out;
  }, [l.pins]);
  if (l.end && !l.pins.length) return <p className="lb-info-note">Nothing close enough to this one yet.</p>;
  return (
    <>
      <div className="lb-minis" aria-busy={!l.end}>
        {cols.map((col, c) => (
          <div key={c}>
            {col.map((p) => (
              <LikeTile key={p.id} pin={p} onShow={onShow} />
            ))}
            {!l.end && !l.failed && [0.8, 1.2].map((a) => <span key={a} className="lb-mini wait" style={{ aspectRatio: String(c ? a : 2 - a) }} />)}
          </div>
        ))}
      </div>
      <div ref={end} />
      {l.failed && (
        <button className="btn" onClick={() => (ask(), redraw())}>
          Try again
        </button>
      )}
      {l.end && <p className="lb-info-note">That’s everything like it.</p>}
    </>
  );
}

/**
 * Everything about the picture on screen: swipe up on phones, "i" or a click on the
 * caption elsewhere. A sheet under the picture, or a column beside it on wide screens.
 */
export function Details({ pin, onLeave, onShow, onLess, onTall }: { pin: Pin; onLeave: () => void; onShow: (p: Pin) => void; onLess: () => void; onTall: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const touched = useRef(false);
  useLayoutEffect(() => {
    // back at a picture whose likes were being looked through: the same place in them
    box.current?.scrollTo(0, likeOf(likeKey(pin.id)).scroll);
  }, [pin.id]);
  const go = useRef(onShow);
  go.current = onShow;
  const show = useCallback((p: Pin) => go.current(p), []);
  return (
    <div
      className="lb-info"
      ref={box}
      role="region"
      aria-label="Details"
      onTouchStart={() => (touched.current = true)}
      onWheel={() => (touched.current = true)}
      onScroll={(e) => {
        const y = e.currentTarget.scrollTop;
        likeOf(likeKey(pin.id)).scroll = y;
        // reading on: the sheet takes the screen (phones)
        if (touched.current && y > 24) onTall();
      }}
    >
      <h2 dir="auto">{pin.title || 'Untitled'}</h2>
      <Facts pin={pin} />
      <Why pin={pin} onLess={onLess} />
      {!!pin.tags?.length && (
        <div className="lb-info-tags">
          {pin.tags.map((t) => (
            <a key={t} href={href.feed(t)} onClick={onLeave}>
              {t}
            </a>
          ))}
        </div>
      )}
      <Swatches pin={pin} />
      {canCompare(pin) && (
        <>
          <div className="lb-info-head">
            <span>More like this</span>
            <a href={href.feed(`like:${pin.id}`)} onClick={() => (signals.note(pin, 'similar'), onLeave())}>
              Open as page <ArrowRight size={14} />
            </a>
          </div>
          <LikeGrid pin={pin} box={box} onShow={show} />
        </>
      )}
    </div>
  );
}
