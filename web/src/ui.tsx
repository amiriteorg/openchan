import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowUpRight, Bookmark, ChevronLeft, ChevronRight, MessageSquare, Search, UserRound, X } from 'lucide-react';
import type { Pin } from './api';
import { href, matureStore, savedStore, toggleSaved, userStore, useStore, type Route } from './state';

/* ---------- top bar ---------- */

export function TopBar({ route }: { route: Route }) {
  const [q, setQ] = useState(route.name === 'feed' ? route.q ?? '' : '');
  useEffect(() => setQ(route.name === 'feed' ? route.q ?? '' : ''), [route]);
  const tab = (name: Route['name'], label: string, to: string) => (
    <a className={`tab${route.name === name || (name === 'boards' && route.name === 'thread') ? ' on' : ''}`} href={to}>
      {label}
    </a>
  );
  const tabs = (
    <>
      {tab('feed', 'Feed', href.feed())}
      {tab('boards', 'Boards', href.boards())}
      {tab('saved', 'Saved', href.saved())}
    </>
  );
  return (
    <>
      <header className="bar">
        <a className="logo" href={href.feed()} aria-label="openchan home">
          openchan
        </a>
        <form
          className="search"
          onSubmit={(e) => {
            e.preventDefault();
            location.href = href.feed(q.trim() || undefined);
          }}
        >
          <Search size={16} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search images" enterKeyHint="search" />
          {q && (
            <button type="button" className="icon ghost" onClick={() => setQ('')} aria-label="Clear">
              <X size={15} />
            </button>
          )}
        </form>
        <nav className="tabs">{tabs}</nav>
        <AccountMenu />
      </header>
      {/* mobile dock lives outside the header: backdrop-filter would trap a fixed child */}
      <nav className="dock">{tabs}</nav>
    </>
  );
}

/** Small avatar menu: account + the (deliberately tucked away) 18+ switch. */
function AccountMenu() {
  const user = useStore(userStore);
  const mature = useStore(matureStore);
  const [open, setOpen] = useState(false);
  const [ask, setAsk] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && (setOpen(false), setAsk(false));
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    addEventListener('mousedown', close);
    addEventListener('keydown', esc);
    return () => {
      removeEventListener('mousedown', close);
      removeEventListener('keydown', esc);
    };
  }, [open]);
  return (
    <div className="menu" ref={ref}>
      <button className={`avatar${user ? ' in' : ''}`} onClick={() => setOpen(!open)} aria-label="Account menu" aria-expanded={open}>
        {user ? user.username[0].toUpperCase() : <UserRound size={17} />}
      </button>
      {open && (
        <div className="menu-pop" role="menu">
          {user ? (
            <a className="menu-item head" href={href.account()}>
              <strong>@{user.username}</strong>
              <span className="dim">Account settings</span>
            </a>
          ) : (
            <a className="menu-item head" href={href.account()}>
              <strong>Sign in</strong>
              <span className="dim">Optional — syncs your saved images</span>
            </a>
          )}
          <div className="menu-sep" />
          {ask ? (
            <div className="menu-item confirm-row">
              <span>Show adult content? You must be 18+.</span>
              <span className="row">
                <button
                  className="chip on"
                  onClick={() => {
                    matureStore.set(true);
                    setAsk(false);
                  }}
                >
                  I'm 18+
                </button>
                <button className="chip" onClick={() => setAsk(false)}>
                  Cancel
                </button>
              </span>
            </div>
          ) : (
            <button className="menu-item switch-row" onClick={() => (mature ? matureStore.set(false) : setAsk(true))} role="menuitemcheckbox" aria-checked={mature}>
              <span>Adult content</span>
              <span className={`switch${mature ? ' on' : ''}`} />
            </button>
          )}
          <div className="menu-sep" />
          <a className="menu-item" href="/boards.html">Classic boards</a>
          <a className="menu-item" href="/feed/">Studio (moodboards, crawler)</a>
        </div>
      )}
    </div>
  );
}

/* ---------- masonry ---------- */

export function Masonry<T>({
  items,
  aspect,
  render,
  min = 220,
}: {
  items: T[];
  aspect: (t: T) => number;
  render: (t: T, i: number) => ReactNode;
  min?: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(() => Math.min(innerWidth, 1600));
  useLayoutEffect(() => {
    const el = ref.current!;
    setWidth(el.clientWidth);
    const ro = new ResizeObserver(([e]) => setWidth(Math.round(e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const gap = width < 640 ? 6 : 10;
  const cols = Math.max(2, Math.floor((width + gap) / ((width < 640 ? 150 : min) + gap)));
  const columns = useMemo(() => {
    const colW = (width - gap * (cols - 1)) / cols;
    const h = new Array(cols).fill(0);
    const out: { t: T; i: number }[][] = Array.from({ length: cols }, () => []);
    items.forEach((t, i) => {
      const a = Math.min(2.4, Math.max(0.45, aspect(t) || 1));
      let c = 0;
      for (let k = 1; k < cols; k++) if (h[k] < h[c] - 1) c = k;
      out[c].push({ t, i });
      h[c] += colW / a + gap;
    });
    return out;
  }, [items, cols, width, gap, aspect]);
  return (
    <div ref={ref} className="masonry" style={{ gap }}>
      {columns.map((col, c) => (
        <div key={c} className="col" style={{ gap }}>
          {col.map(({ t, i }) => render(t, i))}
        </div>
      ))}
    </div>
  );
}

export const pinAspect = (p: Pin) => (p.w && p.h ? p.w / p.h : 1);

/* ---------- pin tile ---------- */

export function Tile({ pin, index, onOpen }: { pin: Pin; index: number; onOpen: () => void }) {
  const saved = useStore(savedStore).some((p) => p.id === pin.id);
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  if (failed) return null;
  return (
    <figure className="tile" style={{ aspectRatio: String(Math.min(2.4, Math.max(0.45, pinAspect(pin)))) }}>
      <button className="hit" onClick={onOpen} aria-label={pin.title}>
        <img
          src={pin.thumb}
          srcSet={pin.srcset}
          sizes="(max-width: 640px) 50vw, 300px"
          alt=""
          loading={index < 8 ? 'eager' : 'lazy'}
          fetchPriority={index < 4 ? 'high' : 'auto'}
          decoding="async"
          className={loaded ? 'in' : ''}
          onLoad={() => setLoaded(true)}
          onError={() => setFailed(true)}
        />
      </button>
      <figcaption>
        <span className="src">
          {pin.thread && <MessageSquare size={12} />}
          {pin.source}
        </span>
        <button
          className={`icon save${saved ? ' on' : ''}`}
          onClick={() => toggleSaved(pin)}
          aria-label={saved ? 'Unsave' : 'Save'}
        >
          <Bookmark size={15} fill={saved ? 'currentColor' : 'none'} />
        </button>
      </figcaption>
    </figure>
  );
}

/* ---------- lightbox ---------- */

export function useLightbox(pins: Pin[]) {
  const [index, setIndex] = useState<number | null>(null);
  const open = useCallback((i: number) => setIndex(i), []);
  const view =
    index === null ? null : (
      <Lightbox pins={pins} index={index} onIndex={setIndex} onClose={() => setIndex(null)} />
    );
  return { open, view };
}

function Lightbox({
  pins,
  index,
  onIndex,
  onClose,
}: {
  pins: Pin[];
  index: number;
  onIndex: (i: number) => void;
  onClose: () => void;
}) {
  const pin = pins[index];
  const saved = useStore(savedStore).some((p) => p.id === pin?.id);
  const prev = () => index > 0 && onIndex(index - 1);
  const next = () => index < pins.length - 1 && onIndex(index + 1);
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if (e.key === 'ArrowLeft') prev();
      if (e.key === 'ArrowRight') next();
    };
    addEventListener('keydown', k);
    document.body.style.overflow = 'hidden';
    return () => {
      removeEventListener('keydown', k);
      document.body.style.overflow = '';
    };
  });
  useEffect(() => {
    // warm the neighbours
    [pins[index + 1], pins[index - 1]].forEach((p) => p && (new Image().src = p.full));
  }, [index, pins]);
  const touch = useRef<number | null>(null);
  if (!pin) return null;
  return (
    <div
      className="lb"
      onClick={(e) => e.target === e.currentTarget && onClose()}
      onTouchStart={(e) => (touch.current = e.touches[0].clientX)}
      onTouchEnd={(e) => {
        if (touch.current === null) return;
        const dx = e.changedTouches[0].clientX - touch.current;
        if (dx > 50) prev();
        if (dx < -50) next();
        touch.current = null;
      }}
    >
      <img key={pin.id} className="lb-img" src={pin.full} alt={pin.title} onClick={onClose} />
      <div className="lb-bar">
        <div className="lb-meta">
          <strong>{pin.title}</strong>
          <span>{pin.source}</span>
        </div>
        <div className="lb-actions">
          <button className={`btn${saved ? ' on' : ''}`} onClick={() => toggleSaved(pin)}>
            <Bookmark size={15} fill={saved ? 'currentColor' : 'none'} /> {saved ? 'Saved' : 'Save'}
          </button>
          {pin.thread ? (
            <a className="btn" href={href.thread(pin.thread.board, pin.thread.id)} onClick={onClose}>
              <MessageSquare size={15} /> Thread
            </a>
          ) : (
            pin.href && (
              <a className="btn" href={pin.href} target="_blank" rel="noreferrer noopener">
                <ArrowUpRight size={15} /> Source
              </a>
            )
          )}
          <button className="icon" onClick={onClose} aria-label="Close">
            <X size={18} />
          </button>
        </div>
      </div>
      {index > 0 && (
        <button className="lb-nav l icon" onClick={prev} aria-label="Previous">
          <ChevronLeft size={22} />
        </button>
      )}
      {index < pins.length - 1 && (
        <button className="lb-nav r icon" onClick={next} aria-label="Next">
          <ChevronRight size={22} />
        </button>
      )}
    </div>
  );
}

/* ---------- misc ---------- */

export function Sentinel({ onHit, active }: { onHit: () => void; active: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!active) return;
    const io = new IntersectionObserver(([e]) => e.isIntersecting && onHit(), { rootMargin: '1200px' });
    io.observe(ref.current!);
    return () => io.disconnect();
  }, [onHit, active]);
  return <div ref={ref} className="sentinel" />;
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <p className="empty-title">{title}</p>
      {children}
    </div>
  );
}

export function Spinner() {
  return <div className="spin" aria-label="Loading" />;
}
