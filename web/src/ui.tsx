import { lazy, memo, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { ArrowUpRight, Ban, Camera, LayoutPanelTop, ThumbsDown, Bookmark, EyeOff, Check, Compass, Download, Heart, LayoutGrid, ChevronLeft, ChevronRight, ChevronUp, FolderPlus, MessageSquare, PenSquare, Plus, Search, Send, Sparkles, UserRound, X } from 'lucide-react';
import { createCollection, downloadPin, toggleInCollection } from './collections';
import { Details, Facts, Swatches, warmLike, Why } from './details';
import { SLIDE_GAP, useSwipe } from './swipe';
import { matchFile } from './match';
import { useUnread } from './watch';
import { hashWhenIdle, serverHash } from './visualdup';
import { suggest, type Pin } from './api';
import { createPortal, flushSync } from 'react-dom';
import { coarsePointer, useDarkChrome, useScrollLock } from './viewport';
import { isZoomed, usePinchZoom } from './zoom';
import { LbMedia, MediaBadge, TileMotion } from './media';
import { peekEndedAt } from './peek';
import { overlayOpen, useBackClose } from './history';
import {
  collectionsStore,
  handStore,
  href,
  matureStore,
  memory,
  openPost,
  recentStore,
  rememberSearch,
  samePin,
  searchSheetStore,
  showAiStore,
  signals,
  videoStore,
  tileMenuStore,
  toggleSaved,
  reveal,
  unblurStore,
  useIsSaved,
  useVeiled,
  userStore,
  useStore,
  type Hand,
  type Route,
} from './state';

/* ---------- top bar + thumb dock ---------- */

export const TOPICS = [
  'Web design', 'UI', 'Typography', 'Posters', 'Branding', 'Packaging', 'Fashion', 'Streetwear', 'Interiors',
  'Architecture', 'Illustration', 'Photography', 'Documentary', '3D', 'Textures', 'Color', 'Art', 'Film', 'Nature', 'Space', 'Vintage', 'Dark',
];

function useMedia(query: string) {
  const [m, setM] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const mq = matchMedia(query);
    const on = () => setM(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [query]);
  return m;
}
/** like:<id> routes are "More like this", not something the user typed */
export const visibleQuery = (q?: string) => (q && !/^(like|match):/.test(q) ? q : '');

export const useMobile = () => useMedia('(max-width: 760px)');

export function TopBar({ route }: { route: Route }) {
  const [q, setQ] = useState(route.name === 'feed' ? visibleQuery(route.q) : '');
  useEffect(() => setQ(route.name === 'feed' ? visibleQuery(route.q) : ''), [route]);
  const searchOpen = useStore(searchSheetStore);
  // phones: the header slides away while scrolling down, back on the way up
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    let last = scrollY;
    // the page's scrollable end, read again only when passed (reading it on every scroll
    // event forced a layout while pictures were arriving)
    let end = 0;
    const on = () => {
      const y = scrollY;
      // Safari's rubber-band bounce reports scroll past either end: ignore it
      if (y < 0) return;
      if (y > end && y > (end = document.documentElement.scrollHeight - innerHeight)) return;
      if (Math.abs(y - last) < 8) return;
      setHidden(y > last && y > 90);
      last = y;
    };
    addEventListener('scroll', on, { passive: true });
    return () => removeEventListener('scroll', on);
  }, []);
  useEffect(() => setHidden(false), [route]);

  const inBoard = route.name === 'boards' || route.name === 'thread' ? route.board : undefined;
  const post = () => {
    if (route.name === 'thread') dispatchEvent(new CustomEvent('oc-reply'));
    else openPost({ pins: [], board: inBoard });
  };
  const unread = useUnread();
  const on = (name: Route['name']) =>
    route.name === name || (name === 'boards' && ['thread', 'canvases', 'pens', 'pen'].includes(route.name)) || (name === 'feed' && route.name === 'apps' && !matchMedia('(min-width: 761px)').matches);
  const tab = (name: Route['name'], label: string, to: string) => (
    <a className={`tab${on(name) ? ' on' : ''}`} href={to} aria-current={on(name) ? 'page' : undefined}>
      {label}
      {name === 'boards' && unread > 0 && <span className="unread" aria-label={`${unread} new replies`}>{unread > 99 ? '99+' : unread}</span>}
    </a>
  );
  return (
    <>
      <header className={`bar${hidden ? ' hide' : ''}`}>
        <a className="logo" href={href.feed()} aria-label="openchan home">
          <Mark />
          openchan
        </a>
        <SearchBox q={q} setQ={setQ} />
        <nav className="tabs">
          {tab('feed', 'Feed', href.feed())}
          {tab('apps', 'Apps', href.apps())}
          {tab('boards', 'Boards', href.boards())}
          {tab('saved', 'Library', href.saved())}
        </nav>
        <button className="post-btn" onClick={post} aria-label="New thread" title="New thread">
          <PenSquare size={17} />
        </button>
        <AccountMenu />
      </header>
      {/* thumb dock (phones). Order follows the left / neutral / right hand setting. */}
      <nav className="dock" aria-label="Main">
        <a className={`dock-item d-feed${on('feed') ? ' on' : ''}`} href={href.feed()}>
          <Compass size={21} />
          <span>Feed</span>
        </a>
        <a className={`dock-item d-boards${on('boards') ? ' on' : ''}`} href={href.boards()}>
          <span className="dock-icon">
            <LayoutGrid size={21} />
            {unread > 0 && <span className="unread" aria-label={`${unread} new replies`}>{unread > 99 ? '99+' : unread}</span>}
          </span>
          <span>Boards</span>
        </a>
        <button className={`dock-item d-search${searchOpen ? ' on' : ''}`} onClick={() => flushSync(() => searchSheetStore.set(true))}>
          <Search size={21} />
          <span>Search</span>
        </button>
        <button className="dock-item d-post" onClick={post} aria-label={route.name === 'thread' ? 'Reply' : 'New thread'}>
          <span className="post-dot">{route.name === 'thread' ? <MessageSquare size={20} /> : <Plus size={22} />}</span>
          <span>{route.name === 'thread' ? 'Reply' : 'Post'}</span>
        </button>
        <a className={`dock-item d-library${on('saved') ? ' on' : ''}`} href={href.saved()}>
          <Bookmark size={21} />
          <span>Library</span>
        </a>
      </nav>
      {searchOpen && <SearchSheet initial={route.name === 'feed' ? visibleQuery(route.q) : ''} />}
    </>
  );
}

/** The openchan mark: an open frame with a post slipping out of its corner. */
export function Mark({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden="true">
      <path d="M26 8H22A14 14 0 0 0 8 22V42A14 14 0 0 0 22 56H42A14 14 0 0 0 56 42V38" fill="none" stroke="currentColor" strokeWidth="8" strokeLinecap="round" />
      <rect x="36" y="8" width="20" height="20" rx="5.5" fill="currentColor" />
    </svg>
  );
}

/** Suggestions for what's being typed: index tags and earlier searches, fetched after a short pause. */
function useSuggestions(q: string, enabled = true): string[] {
  const [list, setList] = useState<string[]>([]);
  useEffect(() => {
    if (!enabled || q.trim().length < 2) {
      setList([]);
      return;
    }
    let live = true;
    const t = setTimeout(() => suggest(q, matureStore.get()).then((s) => live && setList(s.filter((x) => x !== q.trim().toLowerCase()).slice(0, 7))), 110);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [q, enabled]);
  return list;
}

/** The typed part in normal weight, the completion in bold (reads like a finished thought). */
function Completion({ text, typed }: { text: string; typed: string }) {
  const t = typed.trim().toLowerCase();
  return text.startsWith(t) && t ? (
    <>
      <span className="typed">{text.slice(0, t.length)}</span>
      {text.slice(t.length)}
    </>
  ) : (
    <>{text}</>
  );
}

/** Find where a picture is from: its fingerprint is made here, only that is sent (match.ts). */
function MatchButton({ onGo }: { onGo?: () => void }) {
  const pick = useRef<HTMLInputElement>(null);
  const [bad, setBad] = useState<string | null>(null);
  return (
    <>
      <button type="button" className={`icon ghost cam${bad ? ' bad' : ''}`} onClick={() => pick.current?.click()} aria-label="Search with a picture" title={bad ?? 'Search with a picture: find its copies and where it’s from'}>
        <Camera size={17} />
      </button>
      <input
        ref={pick}
        type="file"
        accept="image/*"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (!f) return;
          matchFile(f).then(
            (q) => {
              onGo?.();
              location.href = href.feed(q);
            },
            (err: Error) => (setBad(err.message), setTimeout(() => setBad(null), 4000)),
          );
        }}
      />
      {bad && <span className="cam-bad" role="alert">{bad}</span>}
    </>
  );
}

/** Desktop search: suggestions drop down as you type; arrows to move, Enter to go, Esc to close. */
function SearchBox({ q, setQ }: { q: string; setQ: (v: string) => void }) {
  const [focused, setFocused] = useState(false);
  const [typing, setTyping] = useState(false);
  const [active, setActive] = useState(-1);
  const list = useSuggestions(q, focused && typing);
  const open = focused && typing && list.length > 0;
  useEffect(() => setActive(-1), [list]);
  const input = useRef<HTMLInputElement>(null);
  // "/" jumps to search from anywhere (unless already typing somewhere)
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.key !== '/' || e.metaKey || e.ctrlKey || overlayOpen() || t?.closest('input, textarea, [contenteditable]')) return;
      e.preventDefault();
      input.current?.focus();
      input.current?.select();
    };
    addEventListener('keydown', k);
    return () => removeEventListener('keydown', k);
  }, []);
  const go = (s: string) => {
    const v = s.trim();
    rememberSearch(v);
    setTyping(false);
    setQ(v);
    (document.activeElement as HTMLElement | null)?.blur();
    location.href = href.feed(v || undefined);
  };
  return (
    <form
      className={`search${open ? ' open' : ''}`}
      role="search"
      onSubmit={(e) => {
        e.preventDefault();
        go(active >= 0 && open ? list[active] : q);
      }}
    >
      <Search size={16} />
      <input
        ref={input}
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          setTyping(true);
        }}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onKeyDown={(e) => {
          if (!open) return;
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setActive((a) => (a + 1) % list.length);
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setActive((a) => (a <= 0 ? list.length - 1 : a - 1));
          } else if (e.key === 'Escape') {
            setTyping(false);
          }
        }}
        placeholder="Search images"
        title={'Search (press /). -word leaves a word out, "two words" keeps a phrase'}
        type="search"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        enterKeyHint="search"
        role="combobox"
        aria-expanded={open}
        aria-controls="search-suggest"
        aria-autocomplete="list"
        aria-activedescendant={active >= 0 ? `sg-${active}` : undefined}
      />
      {q && (
        <button type="button" className="icon ghost" onClick={() => setQ('')} aria-label="Clear">
          <X size={15} />
        </button>
      )}
      <MatchButton />
      {open && (
        <ul className="suggest" id="search-suggest" role="listbox">
          {list.map((s, i) => (
            <li
              key={s}
              id={`sg-${i}`}
              role="option"
              aria-selected={i === active}
              className={i === active ? 'on' : ''}
              onMouseDown={(e) => {
                e.preventDefault();
                go(s);
              }}
              onMouseEnter={() => setActive(i)}
            >
              <Search size={14} />
              <span>
                <Completion text={s} typed={q} />
              </span>
            </li>
          ))}
        </ul>
      )}
    </form>
  );
}

/** Phone search: a bottom sheet whose input sits mid-screen, above the keyboard. */
function SearchSheet({ initial }: { initial: string }) {
  const [q, setQ] = useState(initial);
  const recent = useStore(recentStore);
  const suggestions = useSuggestions(q, q !== initial);
  const close = () => searchSheetStore.set(false);
  useScrollLock();
  useBackClose(true, close);
  const ref = useRef<HTMLDivElement>(null);
  useDialogFocus(ref, false);
  const go = (s?: string) => {
    if (s) rememberSearch(s);
    close();
    location.href = href.feed(s?.trim() || undefined);
  };
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && close();
    addEventListener('keydown', k);
    return () => removeEventListener('keydown', k);
  }, []);
  return (
    <div className="sheet-bg" onClick={(e) => e.target === e.currentTarget && close()}>
      <div className="sheet search-sheet" role="dialog" aria-modal="true" aria-label="Search" ref={ref}>
        <form
          className="sheet-search"
          onSubmit={(e) => {
            e.preventDefault();
            go(q);
          }}
        >
          <Search size={18} />
          <input
            autoFocus
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onFocus={(e) => {
              // the old query is selected, so typing starts a new search (like Safari's address bar)
              const el = e.currentTarget;
              requestAnimationFrame(() => el.setSelectionRange(0, el.value.length));
            }}
            placeholder="Search images"
            type="search"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="search"
          />
          {q && (
            <button type="button" className="icon ghost" onClick={() => setQ('')} aria-label="Clear">
              <X size={16} />
            </button>
          )}
          <MatchButton onGo={close} />
        </form>
        {suggestions.length > 0 && (
          <ul className="sheet-suggest" aria-label="Suggestions">
            {suggestions.map((s) => (
              <li key={s}>
                <button className="sg-go" onClick={() => go(s)}>
                  <Search size={16} />
                  <span>
                    <Completion text={s} typed={q} />
                  </span>
                </button>
                <button className="icon ghost fill-in" onClick={() => setQ(`${s} `)} aria-label={`Add “${s}” and keep typing`}>
                  <ArrowUpRight size={16} />
                </button>
              </li>
            ))}
          </ul>
        )}
        {suggestions.length === 0 && recent.length > 0 && (
          <>
            <p className="sheet-label">
              Recent
              <button className="linkish" onClick={() => recentStore.set([])}>
                Clear
              </button>
            </p>
            <div className="chips wrap">
              {recent.map((r) => (
                <button key={r} className="chip" onClick={() => go(r)}>
                  {r}
                </button>
              ))}
            </div>
          </>
        )}
        <p className="sheet-label">Topics</p>
        <div className="chips wrap">
          {TOPICS.map((t) => (
            <button key={t} className="chip" onClick={() => go(t)}>
              {t}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

/** Small avatar menu: account + the (deliberately tucked away) 18+ switch. */
function AccountMenu() {
  const user = useStore(userStore);
  const mature = useStore(matureStore);
  const hand = useStore(handStore);
  const showAi = useStore(showAiStore);
  const video = useStore(videoStore);
  const unblur = useStore(unblurStore);
  const mobile = useMobile();
  const [open, setOpen] = useState(false);
  const [ask, setAsk] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  useScrollLock(open && mobile);
  useBackClose(open && mobile, () => setOpen(false));
  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => {
      const n = e.target as Node;
      if (ref.current?.contains(n) || popRef.current?.contains(n)) return;
      setOpen(false);
      setAsk(false);
    };
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    addEventListener('pointerdown', close);
    addEventListener('keydown', esc);
    return () => {
      removeEventListener('pointerdown', close);
      removeEventListener('keydown', esc);
    };
  }, [open]);

  const body = (
    <div className={mobile ? 'sheet menu-sheet' : 'menu-pop'} role="dialog" aria-label="Account and settings" ref={popRef}>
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
      <div className="menu-item hand-row">
        <span>Hand</span>
        <div className="seg-mini" role="radiogroup" aria-label="Which hand do you hold your phone with">
          {(['left', 'neutral', 'right'] as Hand[]).map((h) => (
            <button key={h} role="radio" aria-checked={hand === h} className={hand === h ? 'on' : ''} onClick={() => handStore.set(h)}>
              {h === 'left' ? 'Left' : h === 'right' ? 'Right' : 'Neutral'}
            </button>
          ))}
        </div>
      </div>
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
        <button className="menu-item switch-row" onClick={() => (mature ? matureStore.set(false) : setAsk(true))} role="switch" aria-checked={mature}>
          <span>Adult content</span>
          <span className={`switch${mature ? ' on' : ''}`} />
        </button>
      )}
      <button className="menu-item switch-row" onClick={() => unblurStore.set(!unblur)} role="switch" aria-checked={!unblur}>
        <span>
          Blur warned images
          <span className="dim small">Graphic and content-warned pictures</span>
        </span>
        <span className={`switch${!unblur ? ' on' : ''}`} />
      </button>
      <button className="menu-item switch-row" onClick={() => showAiStore.set(!showAi)} role="switch" aria-checked={showAi}>
        <span>
          AI-generated images
          <span className="dim small">{showAi ? 'Shown, marked' : 'Hidden'}</span>
        </span>
        <span className={`switch${showAi ? ' on' : ''}`} />
      </button>
      <button className="menu-item switch-row" onClick={() => videoStore.set(!video)} role="switch" aria-checked={video}>
        <span>
          Videos
          <span className="dim small">{video ? 'Streamed from the source, never stored' : 'Off. GIFs still play'}</span>
        </span>
        <span className={`switch${video ? ' on' : ''}`} />
      </button>
      <div className="menu-sep" />
      {user?.admin && (
        <a className="menu-item" href={href.admin()}>
          Admin
        </a>
      )}
      <a className="menu-item" href={href.connect()} onClick={() => setOpen(false)}>
        Connect an AI assistant
      </a>
      <a className="menu-item" href={href.log()}>
        Moderation log
      </a>
    </div>
  );

  return (
    <div className="menu" ref={ref}>
      <button className={`avatar${user ? ' in' : ''}`} onClick={() => setOpen(!open)} aria-label="Account and settings" aria-expanded={open}>
        {user ? user.username[0].toUpperCase() : <UserRound size={17} />}
      </button>
      {open &&
        (mobile
          ? createPortal(
              <div className="sheet-bg" onClick={(e) => e.target === e.currentTarget && setOpen(false)}>
                {body}
              </div>,
              document.body,
            )
          : body)}
    </div>
  );
}

// admins only: its code loads when the form is first opened
const TakedownForm = lazy(() => import('./admin').then((m) => ({ default: m.TakedownForm })));

/* ---------- masonry ---------- */

let lastGridWidth = 0;
function contentWidth(el: HTMLElement | null): number {
  if (!el) return 0;
  const cs = getComputedStyle(el);
  return Math.round(el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight));
}

/**
 * Columns, shortest first. With `keyOf`, a picture keeps its column for as
 * long as it's in the list: a tile that drops out (failed to load, a
 * duplicate) leaves its own column a little shorter instead of reshuffling
 * every picture after it, and the next page fills the short column first.
 */
export function Masonry<T>({
  items,
  aspect,
  render,
  min = 220,
  keyOf,
}: {
  items: T[];
  aspect: (t: T) => number;
  render: (t: T, i: number) => ReactNode;
  min?: number;
  keyOf?: (t: T) => string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  // the grid's real width from the start (not the window's, minus padding later): a wrong
  // guess laid out every tile twice before the first paint
  const [width, setWidth] = useState(() => lastGridWidth || contentWidth(document.querySelector<HTMLElement>('.main')) || Math.min(innerWidth, 1600));
  useLayoutEffect(() => {
    const el = ref.current!;
    setWidth((lastGridWidth = el.clientWidth));
    const ro = new ResizeObserver(([e]) => setWidth((lastGridWidth = Math.round(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const gap = width < 640 ? 6 : 10;
  const cols = Math.max(2, Math.floor((width + gap) / ((width < 640 ? 150 : min) + gap)));
  const placed = useRef<{ cols: number; at: Map<string, number> }>({ cols, at: new Map() });
  const columns = useMemo(() => {
    const colW = (width - gap * (cols - 1)) / cols;
    const h = new Array(cols).fill(0);
    const out: { t: T; i: number }[][] = Array.from({ length: cols }, () => []);
    const memo = placed.current;
    const keys = keyOf ? items.map(keyOf) : [];
    // a new column count, or a mostly different list (new filters): lay out afresh
    const kept = keyOf ? keys.filter((k) => memo.at.has(k)).length : 0;
    if (!keyOf || memo.cols !== cols || kept < memo.at.size * 0.7) {
      memo.cols = cols;
      memo.at = new Map();
    }
    const next = new Map<string, number>();
    items.forEach((t, i) => {
      const a = Math.min(2.4, Math.max(0.45, aspect(t) || 1));
      let c = keyOf ? (memo.at.get(keys[i]) ?? -1) : -1;
      if (c < 0) {
        c = 0;
        for (let k = 1; k < cols; k++) if (h[k] < h[c] - 1) c = k;
      }
      if (keyOf) next.set(keys[i], c);
      out[c].push({ t, i });
      h[c] += colW / a + gap;
    });
    memo.at = next;
    return out;
  }, [items, cols, width, gap, aspect, keyOf]);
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

export const pinAspect = (p: Pin) => (p.w && p.h ? p.w / p.h : (p.ratio ?? 1));

/* ---------- pin tile ---------- */

/*
 * Pictures start loading about two screens before they scroll in. Safari's own
 * lazy loading waits until a tile is nearly visible, so a quick flick on a phone
 * outran it and showed rows of colour blocks. One shared observer for every tile.
 */
type Near = 'high' | 'low';
const nearCallbacks = new Map<Element, (p: Near) => void>();
let nearObserver: IntersectionObserver | null = null;
/**
 * The reach starts at one screen ahead, so the first screenful isn't queued behind
 * thirty pictures nobody sees yet (on a slow line that halved the time to a full
 * first screen), and widens to four screens ahead (two behind) once the page has
 * had a moment or the user starts scrolling.
 */
let wide = false;
function makeObserver() {
  return new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        // on screen now: first in line; further ahead: after everything visible
        const r = e.boundingClientRect;
        const visible = r.bottom > 0 && r.top < innerHeight;
        nearCallbacks.get(e.target)?.(visible ? 'high' : 'low');
        nearCallbacks.delete(e.target);
        nearObserver!.unobserve(e.target);
      }
    },
    { rootMargin: wide ? '200% 0px 400% 0px' : '0px 0px 100% 0px' },
  );
}
function widen() {
  if (wide) return;
  wide = true;
  removeEventListener('scroll', widen);
  const old = nearObserver;
  nearObserver = makeObserver();
  old?.disconnect();
  for (const el of nearCallbacks.keys()) nearObserver.observe(el);
}
function whenNear(el: Element, cb: (p: Near) => void): () => void {
  if (!nearObserver) {
    nearObserver = makeObserver();
    if (!wide) {
      addEventListener('scroll', widen, { passive: true, once: true });
      setTimeout(widen, 1800);
    }
  }
  nearCallbacks.set(el, cb);
  nearObserver.observe(el);
  return () => {
    nearCallbacks.delete(el);
    nearObserver?.unobserve(el);
  };
}

/** Memoised: opening the viewer or loading the next page doesn't re-render hundreds of tiles. */
export const Tile = memo(TileView);

function TileView({
  pin,
  index,
  onOpen,
  dedupe,
  onGone,
}: {
  pin: Pin;
  index: number;
  /** keep it stable (useCallback): it's how memo knows nothing changed */
  onOpen: (pin: Pin) => void;
  /** visual near-duplicate check (feed only): true hides this tile */
  dedupe?: (id: string, h: bigint | null) => boolean;
  /** told when this tile hides itself (broken image, duplicate), so the viewer skips it too */
  onGone?: (id: string) => void;
}) {
  const saved = useIsSaved(pin);
  const veiled = useVeiled(pin);
  const figRef = useRef<HTMLElement>(null);
  const [near, setNear] = useState<Near | false>(index < 6 ? 'high' : false);
  useEffect(() => (near || !figRef.current ? undefined : whenNear(figRef.current, setNear)), [near]);
  const [loaded, setLoaded] = useState(false);
  // already in the browser's cache: show it at once, no fade
  const [instant, setInstant] = useState(false);
  const imgRef = useRef<HTMLImageElement>(null);
  // some sources don't say how big a picture is: its own shape, once it's here, instead of a square cut from it
  const [ratio, setRatio] = useState(0);
  const measure = (img: HTMLImageElement) => {
    if ((pin.w && pin.h) || pin.ratio || !img.naturalHeight) return;
    // (not under someone's eyes: the column would jump)
    const r = img.getBoundingClientRect();
    if (r.bottom < 0 || r.top > innerHeight) setRatio(img.naturalWidth / img.naturalHeight);
  };
  useLayoutEffect(() => {
    const img = imgRef.current;
    if (!near || !img?.complete || !img.naturalWidth) return;
    setInstant(true);
    measure(img);
  }, [near]);
  const [failed, setFailed] = useState(false);
  // a finger held still on a tile: its menu (save, collect, more like this, hide), not the viewer
  const held = useRef(false);
  // one quiet retry: a slow source often answers the second time (the proxy kept working on it)
  const [attempt, setAttempt] = useState(0);
  const gone = () => {
    setFailed(true);
    onGone?.(pin.id);
  };
  if (failed) return null;
  const retry = attempt ? `${pin.thumb.includes('?') ? '&' : '?'}retry=${attempt}` : '';
  return (
    <figure
      ref={figRef}
      className="tile"
      data-pin={pin.id}
      data-full={pin.full}
      style={{ aspectRatio: String(Math.min(2.4, Math.max(0.45, ratio || pinAspect(pin)))), backgroundColor: loaded ? undefined : pin.color }}
    >
      <button
        className="hit"
        onClick={(e) => {
          if (held.current) {
            held.current = false;
            return e.preventDefault();
          }
          // the lifted fingers of a pinch-to-peek aren't a tap
          if (performance.now() - peekEndedAt() < 400) return e.preventDefault();
          onOpen(pin);
        }}
        onContextMenu={(e) => coarsePointer() && e.preventDefault()}
        aria-label={pin.title || 'Image'}
        // the viewer image starts loading on intent: a hovering mouse, or a finger that rests
        // (not one that's scrolling past: the browser cancels the pointer when a scroll starts)
        onPointerEnter={(e) => {
          if (e.pointerType !== 'mouse') return;
          const t = setTimeout(() => warmFull(pin), 120);
          e.currentTarget.addEventListener('pointerleave', () => clearTimeout(t), { once: true });
        }}
        onPointerDown={(e) => {
          if (e.pointerType === 'mouse') return;
          const el = e.currentTarget;
          held.current = false;
          const t = setTimeout(() => warmFull(pin), 90);
          const x0 = e.clientX;
          const y0 = e.clientY;
          const lp = setTimeout(() => {
            // two fingers came down: that's a pinch to peek, not a hold
            if (performance.now() - peekEndedAt() < 600 || document.querySelector('.peek')) return;
            held.current = true;
            tileMenuStore.set({ pin, hide: onGone ? gone : undefined });
          }, 480);
          const stop = () => {
            clearTimeout(t);
            clearTimeout(lp);
            el.removeEventListener('pointermove', move);
          };
          // a scroll or drag isn't a hold (the browser usually cancels the pointer anyway)
          const move = (m: PointerEvent) => Math.hypot(m.clientX - x0, m.clientY - y0) > 8 && clearTimeout(lp);
          el.addEventListener('pointermove', move);
          el.addEventListener('pointercancel', stop, { once: true });
          el.addEventListener('pointerleave', stop, { once: true });
          el.addEventListener(
            'pointerup',
            () => {
              clearTimeout(lp);
              // the lifted finger's click lands on the menu's backdrop: that isn't "close"
              if (held.current) liftedAt = performance.now();
            },
            { once: true },
          );
        }}
      >
        <img
          src={near ? pin.thumb + retry : undefined}
          srcSet={near && !retry ? pin.srcset : undefined}
          sizes={GRID_SIZES}
          alt=""
          loading="eager"
          fetchPriority={near === 'high' ? 'high' : 'low'}
          ref={imgRef}
          decoding="async"
          className={`${loaded ? 'in' : ''}${instant ? ' instant' : ''}${veiled ? ' veiled' : ''}`}
          onLoad={(e) => {
            setLoaded(true);
            measure(e.currentTarget);
            if (!dedupe) return;
            const sh = serverHash(pin.dh);
            if (sh !== null) {
              if (dedupe(pin.id, sh)) gone();
            } else hashWhenIdle(e.currentTarget, (h) => dedupe(pin.id, h) && gone());
          }}
          onError={() => {
            if (attempt >= 1) return gone();
            setTimeout(() => setAttempt((a) => a + 1), 1500);
          }}
        />
      </button>
      {veiled && (
        <button className="veil" onClick={() => reveal(pin.id)} aria-label={`${pin.warn}. Show the picture`}>
          <EyeOff size={18} />
          <span className="veil-why" dir="auto">
            {pin.warn}
          </span>
          <span className="veil-tap">Tap to view</span>
        </button>
      )}
      {!veiled && <TileMotion pin={pin} tile={figRef} />}
      <MediaBadge pin={pin} />
      {pin.ai === 'ai' || pin.ai === 'likely' ? (
        <span className="ai-badge" title={pin.ai === 'ai' ? 'Evidence of AI generation' : 'Sized like an AI generator output'}>
          {pin.ai === 'ai' ? 'AI' : 'AI?'}
        </span>
      ) : null}
      <figcaption>
        <span className="src">
          {pin.thread && <MessageSquare size={12} />}
          {pin.source}
        </span>
        <button
          className={`icon save${saved ? ' on' : ''}`}
          onClick={() => toggleSaved(pin)}
          aria-label={saved ? 'Unsave' : 'Save'}
          aria-pressed={saved}
        >
          <Bookmark size={15} fill={saved ? 'currentColor' : 'none'} />
        </button>
      </figcaption>
    </figure>
  );
}

/* ---------- long-press menu (phones) ---------- */

let liftedAt = 0;

/** Mounted once (main.tsx); shows the menu of whichever tile was held. */
export function TileMenuHost() {
  const cur = useStore(tileMenuStore);
  if (!cur) return null;
  return createPortal(<TileMenu key={cur.pin.id} pin={cur.pin} hide={cur.hide} onClose={() => tileMenuStore.set(null)} />, document.body);
}

function TileMenu({ pin, hide, onClose }: { pin: Pin; hide?: () => void; onClose: () => void }) {
  useScrollLock();
  useBackClose(true, onClose);
  const saved = useIsSaved(pin);
  const collections = useStore(collectionsStore);
  const [collecting, setCollecting] = useState(false);
  const [copied, setCopied] = useState(false);
  const like = href.feed(`like:${pin.id}`);
  const share = async () => {
    const url = new URL(like, location.href).toString();
    if (typeof navigator.share === 'function') {
      try {
        await navigator.share({ url, title: pin.title || undefined });
        onClose();
      } catch {
        /* dismissed */
      }
      return;
    }
    await navigator.clipboard?.writeText(url).catch(() => {});
    setCopied(true);
    setTimeout(onClose, 700);
  };
  return (
    <div className="sheet-bg" onClick={(e) => e.target === e.currentTarget && performance.now() - liftedAt > 400 && onClose()}>
      <div className="sheet menu-sheet tile-menu" role="dialog" aria-label="Picture actions">
        <div className="tm-head">
          <img src={pin.thumb} alt="" style={{ backgroundColor: pin.color }} />
          <div>
            <strong dir="auto">{pin.title || 'Untitled'}</strong>
            <span className="dim">{pin.source}</span>
          </div>
        </div>
        <button
          className="menu-item"
          onClick={() => {
            toggleSaved(pin);
            onClose();
          }}
        >
          {saved ? 'Saved — remove' : 'Save'}
          <Bookmark size={18} fill={saved ? 'currentColor' : 'none'} />
        </button>
        {collecting ? (
          <>
            {collections.map((c) => {
              const has = c.pins.some((p) => samePin(p, pin));
              return (
                <button key={c.id} className="menu-item sub" onClick={() => toggleInCollection(c.id, pin)} aria-pressed={has}>
                  {c.name || 'Untitled'}
                  {has ? <Check size={18} /> : <Plus size={18} />}
                </button>
              );
            })}
            <button
              className="menu-item sub"
              onClick={() => {
                createCollection('New collection', [pin]);
              }}
            >
              New collection
              <FolderPlus size={18} />
            </button>
          </>
        ) : (
          <button className="menu-item" onClick={() => setCollecting(true)}>
            Add to a collection
            <FolderPlus size={18} />
          </button>
        )}
        {pin.app && (
          <a className="menu-item" href={href.app(pin.app)} onClick={onClose}>
            All its screens
            <LayoutPanelTop size={18} />
          </a>
        )}
        {!pin.thread && !pin.app && (
          <a className="menu-item" href={like} onClick={() => (signals.note(pin, 'similar'), onClose())}>
            More like this
            <Sparkles size={18} />
          </a>
        )}
        {pin.href && (
          <a className="menu-item" href={pin.href} target="_blank" rel="noopener noreferrer" onClick={onClose}>
            Open where it came from
            <ArrowUpRight size={18} />
          </a>
        )}
        {!pin.thread && !pin.app && (
          <button className="menu-item" onClick={share}>
            {copied ? 'Link copied' : 'Share'}
            {copied ? <Check size={18} /> : <Send size={18} />}
          </button>
        )}
        {hide && (
          <button
            className="menu-item"
            onClick={() => {
              signals.note(pin, 'less');
              hide();
              onClose();
            }}
          >
            {pin.thread ? 'Hide from this feed' : 'Less like this'}
            {pin.thread ? <EyeOff size={18} /> : <ThumbsDown size={18} />}
          </button>
        )}
      </div>
    </div>
  );
}

/* ---------- image warming ---------- */

const warmed = new Set<string>();
/** Start loading the viewer image before it's opened (hover on desktop, touch on phones). */
export function warmFull(pin: Pin) {
  if (warmed.has(pin.full)) return;
  warmed.add(pin.full);
  if (warmed.size > 400) warmed.delete(warmed.values().next().value as string);
  const img = new Image();
  img.decoding = 'async';
  img.src = pin.full;
}

/* ---------- lightbox ---------- */

const GRID_SIZES = '(max-width: 640px) 50vw, 300px';

/**
 * The viewer shows the grid tile at once (the browser already has it, same
 * srcset and sizes), then fades the full-size image in over it.
 */
function LbImage({ pin, style, zoomed, scale = 1, onClick }: { pin: Pin; style?: CSSProperties; zoomed?: boolean; scale?: number; onClick: () => void }) {
  const [ready, setReady] = useState(false);
  // the big copy can't be had (a dead link): the grid's own copy stands in
  const [lost, setLost] = useState(false);
  const veiled = useVeiled(pin);
  // zoomed in past the viewer's copy: the original takes over once it's in, for the detail
  const [sharp, setSharp] = useState<string | null>(null);
  const wantSharp = scale > 1.4 && !!pin.orig && pin.orig !== pin.full && (!pin.w || pin.w > 1700);
  useEffect(() => {
    if (!wantSharp || sharp) return;
    const hi = new Image();
    hi.decoding = 'async';
    hi.onload = () => void hi.decode().catch(() => {}).then(() => setSharp(pin.orig!));
    hi.src = pin.orig!;
  }, [wantSharp]); // eslint-disable-line react-hooks/exhaustive-deps
  const a = Math.min(4, Math.max(0.25, pinAspect(pin)));
  return (
    <div className={`lb-frame${zoomed ? ' zoomed' : ''}${veiled ? ' veiled' : ''}`} style={{ ...style, ['--a' as string]: String(a) }} onClick={onClick}>
      {!ready && pin.srcset && <img className="lb-ph" src={pin.thumb} srcSet={pin.srcset} sizes={GRID_SIZES} alt="" decoding="async" />}
      <img className={`lb-img${ready ? ' in' : ''}`} src={sharp ?? (lost ? pin.thumb : pin.full)} alt={pin.title} decoding="async"
        // decoded before it's shown, off the page's own thread: a swipe never waits for it
        onLoad={(e) => void e.currentTarget.decode().catch(() => {}).then(() => setReady(true))}
        onError={() => setLost(true)}
      />
      {veiled && (
        <button
          className="veil"
          onClick={(e) => {
            e.stopPropagation();
            reveal(pin.id);
          }}
        >
          <EyeOff size={22} />
          <span className="veil-why" dir="auto">
            {pin.warn}
          </span>
          <span className="veil-tap">Tap to view</span>
        </button>
      )}
    </div>
  );
}

/**
 * The viewer follows the picture, not its position: if the list changes while
 * it's open (a page loads, you unsave it in Library), the same picture stays on
 * screen, and one that left the list stays viewable where it was.
 */
/**
 * The tile grows into the viewer and shrinks back into the grid (a same-page view
 * transition: Safari 18+, Chrome; elsewhere the viewer simply appears). The picture
 * carries one shared name, held by the tile or by the viewer, never both at once.
 */
type Transition = { finished: Promise<void>; ready: Promise<void> };
type ViewTransitionDoc = Document & { startViewTransition?: (cb: () => Promise<void> | void) => Transition };
/** Opening and closing in quick succession cuts the first animation short: that's fine, not an error. */
const settled = (t: Transition, done: () => void) => {
  t.ready.catch(() => {});
  t.finished.catch(() => {}).then(done);
};
const tileImg = (id: string) => document.querySelector<HTMLImageElement>(`[data-pin="${CSS.escape(id)}"] img.in`);
function morph(tile: HTMLElement | null, update: () => void, settle?: () => HTMLImageElement | null) {
  const doc = document as ViewTransitionDoc;
  if (!tile || !doc.startViewTransition || matchMedia('(prefers-reduced-motion: reduce)').matches) return update();
  const r = tile.getBoundingClientRect();
  // off screen (or nearly): nothing to grow from or shrink into
  if (r.bottom < 0 || r.top > innerHeight) return update();
  tile.style.viewTransitionName = 'oc-pic';
  const t = doc.startViewTransition(async () => {
    tile.style.viewTransitionName = '';
    flushSync(update);
    // the viewer's first frame is the tile's own (cached) picture: let it decode first
    const img = settle?.();
    if (img && !img.complete) await Promise.race([img.decode().catch(() => {}), new Promise((r) => setTimeout(r, 120))]);
  });
  settled(t, () => (tile.style.viewTransitionName = ''));
}

type Shown = { pin: Pin; i: number; extra?: { pin: Pin; after: string }[] } | null;

/**
 * The viewer for a list of pictures. What it's showing lives in the viewer's own host, not
 * in the page: turning to the next picture redraws the viewer, never the grid behind it.
 */
export function useLightbox(pins: Pin[], onNearEnd?: () => void) {
  const [shown] = useState(() => memory<Shown>(null));
  const latest = useRef(pins);
  latest.current = pins;
  const open = useCallback(
    (i: number) => {
      const pin = latest.current[i];
      if (!pin) return;
      morph(tileImg(pin.id), () => shown.set({ pin, i }), () => document.querySelector<HTMLImageElement>('.lb-slide.cur .lb-frame img'));
    },
    [shown],
  );
  /** a picture that isn't in the grid (a page's own picture): it leads the viewer's list */
  const show = useCallback((pin: Pin) => shown.set({ pin, i: 0 }), [shown]);
  return { open, show, view: <LightboxHost shown={shown} pins={pins} onNearEnd={onNearEnd} /> };
}

function LightboxHost({ shown, pins, onNearEnd }: { shown: ReturnType<typeof memory<Shown>>; pins: Pin[]; onNearEnd?: () => void }) {
  const cur = useStore(shown);
  const setCur = shown.set;
  if (!cur) return null;
  // ones opened from another picture's details sit right after that one, wherever else they are
  let all = pins;
  for (const x of cur.extra ?? []) {
    all = all.filter((p) => p.id !== x.pin.id);
    const at = all.findIndex((p) => p.id === x.after) + 1;
    if (at) all = [...all.slice(0, at), x.pin, ...all.slice(at)];
  }
  const found = all.findIndex((p) => p.id === cur.pin.id);
  const at = Math.min(cur.i, all.length);
  const list = found >= 0 ? all : [...all.slice(0, at), cur.pin, ...all.slice(at)];
  const index = found >= 0 ? found : at;
  return (
    <Lightbox
      pins={list}
      index={index}
      onIndex={(n) => {
        if (!list[n]) return;
        setCur({ pin: list[n], i: n, extra: cur.extra });
        // swiping towards the end of what's loaded: fetch the next page
        if (n >= list.length - 4) onNearEnd?.();
      }}
      // from "More like this": it slots in after this one, so back is a swipe away
      onShow={(pin) => setCur({ pin, i: index + 1, extra: [...(cur.extra ?? []).filter((x) => x.pin.id !== pin.id), { pin, after: cur.pin.id }] })}
      onClose={() => {
        const id = cur.pin.id;
        const img = tileImg(id);
        const back = () => {
          setCur(null);
          // leave the grid where the last picture viewed is
          requestAnimationFrame(() => document.querySelector(`[data-pin="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'nearest' }));
        };
        // the grid is scroll-locked under the viewer: only a tile in sight can take the picture back
        if (!img) return back();
        const r = img.getBoundingClientRect();
        if (r.bottom < 0 || r.top > innerHeight) return back();
        const doc = document as ViewTransitionDoc;
        if (!doc.startViewTransition || matchMedia('(prefers-reduced-motion: reduce)').matches) return back();
        const t = doc.startViewTransition(() => {
          flushSync(() => setCur(null));
          img.style.viewTransitionName = 'oc-pic';
        });
        settled(t, () => (img.style.viewTransitionName = ''));
      }}
    />
  );
}

/**
 * Keyboard focus for a dialog: moves in when it opens (to `first`, or the
 * dialog itself), cycles inside on Tab, and goes back where it was on close.
 */
export function useDialogFocus(ref: { current: HTMLElement | null }, focusFirst = true) {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const before = document.activeElement as HTMLElement | null;
    const focusables = () =>
      Array.from(el.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), input:not([disabled]), textarea, select, [tabindex]:not([tabindex="-1"])')).filter(
        (n) => n.offsetParent !== null || n === document.activeElement,
      );
    if (!el.contains(document.activeElement)) {
      if (focusFirst) (el.querySelector<HTMLElement>('[data-autofocus]') ?? el).focus({ preventScroll: true });
    }
    const trap = (e: KeyboardEvent) => {
      if (e.key !== 'Tab') return;
      const f = focusables();
      if (!f.length) return;
      const first = f[0];
      const last = f[f.length - 1];
      if (e.shiftKey && (document.activeElement === first || !el.contains(document.activeElement))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (document.activeElement === last || !el.contains(document.activeElement))) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', trap);
    return () => {
      document.removeEventListener('keydown', trap);
      if (before && document.contains(before)) before.focus({ preventScroll: true });
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
}

function Lightbox({
  pins,
  index,
  onIndex,
  onShow,
  onClose,
}: {
  pins: Pin[];
  index: number;
  onIndex: (i: number) => void;
  onShow: (pin: Pin) => void;
  onClose: () => void;
}) {
  const pin = pins[index];
  const saved = useIsSaved(pin);
  const isAdmin = !!useStore(userStore)?.admin;
  const prev = () => index > 0 && onIndex(index - 1);
  const next = () => index < pins.length - 1 && onIndex(index + 1);
  const lbRef = useRef<HTMLDivElement>(null);
  // pinch (touch, trackpad), ctrl+scroll, + / - / 0 keys; resets on every new picture
  const { zoom, zoomRef, set: setZoom, step, consumeDrag } = usePinchZoom(lbRef, pin?.id);
  const zoomed = isZoomed(zoom);
  /** the details: a sheet on phones, a column on wide screens; they stay open from picture to picture */
  const [more, setMore] = useState(false);
  /** phones: the details fill the screen once they're being read through */
  const [tall, setTall] = useState(false);
  /** phones: a tap clears everything but the picture; another brings it back */
  const [bare, setBare] = useState(false);
  const closeMore = () => {
    setMore(false);
    setTall(false);
  };
  // one listener for the viewer's life; it reads the latest handlers through a ref
  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  keys.current = (e) => {
    if ((e.target as HTMLElement | null)?.closest('input, textarea')) return;
    if (e.key === 'Escape') return more ? closeMore() : onClose();
    if (e.key === 'i' && !e.metaKey && !e.ctrlKey) return more ? closeMore() : setMore(true);
    if (e.key === 's' && !e.metaKey && !e.ctrlKey && !e.altKey && !e.repeat && pin) toggleSaved(pin);
    if (e.key === 'ArrowUp' && !more) setMore(true);
    if (e.key === 'ArrowLeft') prev();
    if (e.key === 'ArrowRight') next();
    if (e.key === '+' || e.key === '=') step(1.6);
    if (e.key === '-') step(1 / 1.6);
    if (e.key === '0') setZoom({ s: 1, x: 0, y: 0 });
  };
  useEffect(() => {
    const k = (e: KeyboardEvent) => keys.current(e);
    addEventListener('keydown', k);
    return () => removeEventListener('keydown', k);
  }, []);
  useScrollLock();
  useDarkChrome();
  useBackClose(true, onClose);
  useDialogFocus(lbRef);
  // the picture gets whatever room the caption bar leaves (it wraps on iPad, grows with tags)
  const barRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const bar = barRef.current;
    if (!bar) return;
    // no measuring here: the observer's first report comes in the same frame, after the
    // browser's own layout, instead of forcing one in the middle of opening the viewer
    const ro = new ResizeObserver(([e]) => {
      const h = Math.ceil(e.borderBoxSize?.[0]?.blockSize ?? bar.offsetHeight);
      // a sheet over most of the screen covers the picture; it doesn't squeeze it
      if (h < innerHeight * 0.68) lbRef.current?.style.setProperty('--bar-h', `${h}px`);
    });
    ro.observe(bar);
    return () => ro.disconnect();
  }, [!pin]);
  useEffect(() => {
    // warm the neighbours (two ahead: swiping forward is the common case)
    [pins[index + 1], pins[index + 2], pins[index - 1]].forEach((p) => p && warmFull(p));
  }, [index, pins]);
  // the pictures either side, in place for the finger: after the opening animation, not during it
  const [sides, setSides] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setSides(true), 320);
    return () => clearTimeout(t);
  }, []);
  // staying with a picture: what's like it is looked up before it's asked for
  useEffect(() => {
    if (!pin || pin.warn) return;
    const t = setTimeout(() => warmLike(pin), 1400);
    return () => clearTimeout(t);
  }, [pin?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  // time spent with a picture is the quietest sign of liking it (kept on this device: taste.ts)
  useEffect(() => {
    if (!pin) return;
    const t0 = performance.now();
    return () => {
      const s = (performance.now() - t0) / 1000;
      if (document.visibilityState === 'visible' && s > 2.5 && s < 600) signals.note(pin, s > 9 ? 'study' : 'look');
    };
  }, [pin?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const lastTap = useRef(0);
  const tapTimer = useRef(0);
  useEffect(() => () => clearTimeout(tapTimer.current), [pin?.id]);
  const [burst, setBurst] = useState(false);
  useSwipe(lbRef, {
    enabled: () => !isZoomed(zoomRef.current),
    canPrev: index > 0,
    canNext: index < pins.length - 1,
    details: more,
    // in the same frame as the strip going back to rest: the picture doesn't blink
    onPrev: () => flushSync(prev),
    onNext: () => flushSync(next),
    // one step back at a time: the full sheet, the half one, the viewer
    onDown: () => (tall ? setTall(false) : more ? closeMore() : onClose()),
    onUp: () => {
      setBare(false);
      setMore(true);
    },
  });
  const veiledNow = useVeiled(pin);
  if (!pin) return null;
  // a video has its own controls to show and hide
  const clear = bare && !more && !(pin.media === 'video' && !veiledNow);
  const tapped = () => {
    if (consumeDrag()) return;
    const now = Date.now();
    const double = now - lastTap.current < 300;
    lastTap.current = double ? 0 : now;
    // zoomed in: a click (or double-tap) goes back to the whole picture
    if (isZoomed(zoomRef.current)) {
      if (!coarsePointer() || double) setZoom({ s: 1, x: 0, y: 0 });
      return;
    }
    if (!coarsePointer()) return onClose();
    // double-tap saves; a single tap shows only the picture (once it can't become a double)
    clearTimeout(tapTimer.current);
    if (double) {
      if (!saved) toggleSaved(pin);
      setBurst(true);
      setTimeout(() => setBurst(false), 650);
    } else tapTimer.current = window.setTimeout(() => (more ? closeMore() : setBare((b) => !b)), 300);
  };
  const less = () => {
    signals.note(pin, 'less');
    dispatchEvent(new CustomEvent('oc-removed', { detail: pin.id }));
    if (index < pins.length - 1) onIndex(index + 1);
    else onClose();
  };
  return (
    <div
      ref={lbRef}
      className={`lb${zoomed ? ' zoomed' : ''}${more ? ' more' : ''}${more && tall ? ' tall' : ''}${clear ? ' bare' : ''}${sides ? ' settled' : ''}`}
      role="dialog"
      aria-modal="true"
      aria-label={pin.title || 'Image viewer'}
      tabIndex={-1}
    >
      <div className="lb-track">
        {[-1, 0, 1].map((d) => {
          const p = pins[index + d];
          if (!p || (d && (!sides || p.id === pin.id))) return null;
          // a GIF or clip plays (once any warning is lifted), and only on screen; a still is a picture
          const Frame = !d && p.media && p.stream && !veiledNow ? LbMedia : LbImage;
          return (
            <div
              key={p.id}
              className={`lb-slide${d ? '' : ' cur'}`}
              style={d ? { left: `calc(${d} * (100% + ${SLIDE_GAP}px))` } : undefined}
              inert={d !== 0}
              onClick={(e) => e.target === e.currentTarget && tapped()}
            >
              <Frame
                pin={p}
                zoomed={!d && zoomed}
                scale={d ? 1 : zoom.s}
                style={!d && zoomed ? { transform: `translate(${zoom.x}px, ${zoom.y}px) scale(${zoom.s})` } : undefined}
                onClick={tapped}
              />
            </div>
          );
        })}
      </div>
      {burst && (
        <span className="lb-burst" aria-hidden>
          <Heart size={84} fill="currentColor" />
        </span>
      )}
      <div className="lb-bar" ref={barRef}>
        {more ? (
          <Details
            key={pin.id}
            pin={pin}
            onLeave={onClose}
            onShow={(p) => {
              setTall(false);
              onShow(p);
            }}
            onLess={less}
            onTall={() => setTall(true)}
          />
        ) : (
          <div className="lb-meta">
            <button className="lb-open" onClick={() => setMore(true)} aria-label="Details" title="Details (I)">
              <strong dir="auto">{pin.title}</strong>
              <ChevronUp size={16} />
            </button>
            <Facts pin={pin} />
            <Why pin={pin} onLess={less} />
            <ScrollRow key={pin.id} className="lb-tags scroll">
              {pin.tags?.map((t) => (
                <a key={t} href={href.feed(t)} onClick={onClose}>
                  {t}
                </a>
              ))}
              <Swatches pin={pin} />
            </ScrollRow>
          </div>
        )}
        <div className="lb-actions">
          <button className={`btn a-save${saved ? ' on' : ''}`} onClick={() => toggleSaved(pin)} aria-pressed={saved} aria-keyshortcuts="s">
            <Bookmark size={15} fill={saved ? 'currentColor' : 'none'} /> {saved ? 'Saved' : 'Save'}
          </button>
          <CollectMenu pin={pin} />
          <DownloadButton key={pin.id} pin={pin} />
          {isAdmin && !pin.thread && <TakedownButton pin={pin} onDone={onClose} />}
          {pin.app && (
            <a className="btn" href={href.app(pin.app)} onClick={onClose} title="All its screens">
              <LayoutPanelTop size={15} /> App
            </a>
          )}
          {!pin.thread && !pin.app && (
            <a className="btn" href={href.feed(`like:${pin.id}`)} onClick={() => (signals.note(pin, 'similar'), onClose())} title="More like this">
              <Sparkles size={15} /> Similar
            </a>
          )}
          {!pin.thread && (
            <button className="btn" onClick={() => (signals.note(pin, 'post'), onClose(), openPost({ pins: [pin], subject: pin.title.slice(0, 100), message: pin.href ? `Source: ${pin.href}` : undefined }))}>
              <Send size={15} /> Post
            </button>
          )}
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
          <button className="icon a-close" onClick={onClose} aria-label="Close">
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

/**
 * A sideways-scrolling row (topics, filters, related searches). Touch and
 * trackpads scroll it natively; with a mouse, arrows appear on hover at
 * whichever end has more. The fade follows the same edges.
 */
export function ScrollRow({ className, label, children }: { className: string; label?: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ l: false, r: false });
  useLayoutEffect(() => {
    const el = ref.current!;
    const update = () => {
      const l = el.scrollLeft > 2;
      const r = el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
      setEdges((e) => (e.l === l && e.r === r ? e : { l, r }));
    };
    update();
    el.addEventListener('scroll', update, { passive: true });
    const ro = new ResizeObserver(update);
    ro.observe(el);
    const mo = new MutationObserver(update);
    mo.observe(el, { childList: true, subtree: true });
    return () => {
      el.removeEventListener('scroll', update);
      ro.disconnect();
      mo.disconnect();
    };
  }, []);
  const by = (dir: number) => ref.current?.scrollBy({ left: dir * ref.current.clientWidth * 0.75, behavior: 'smooth' });
  return (
    <div className={`row-wrap${edges.l ? ' at-l' : ''}${edges.r ? ' at-r' : ''}`}>
      <div ref={ref} className={className} role={label ? 'group' : undefined} aria-label={label}>
        {children}
      </div>
      {edges.l && (
        <button className="row-arrow l" onClick={() => by(-1)} aria-label="Scroll left" tabIndex={-1}>
          <ChevronLeft size={16} />
        </button>
      )}
      {edges.r && (
        <button className="row-arrow r" onClick={() => by(1)} aria-label="Scroll right" tabIndex={-1}>
          <ChevronRight size={16} />
        </button>
      )}
    </div>
  );
}

export function Sentinel({ onHit, active }: { onHit: () => void; active: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!active) return;
    // the next page is asked for about four screens before the end, so its pictures are warm when you get there
    const io = new IntersectionObserver(([e]) => e.isIntersecting && onHit(), { rootMargin: '0px 0px 400% 0px' });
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
  return <div className="spin" role="status" aria-label="Loading" />;
}

/** "Collect" in the lightbox: add to / remove from any collection, or start one. */
function CollectMenu({ pin }: { pin: Pin }) {
  const collections = useStore(collectionsStore);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const inAny = collections.some((c) => c.pins.some((p) => samePin(p, pin)));
  useEffect(() => {
    if (!open) return;
    // capture: runs before the viewer's own Escape, and stops it
    const k = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      setOpen(false);
    };
    addEventListener('keydown', k, true);
    return () => removeEventListener('keydown', k, true);
  }, [open]);
  return (
    <div className="collect">
      <button className={`btn${inAny ? ' on' : ''}`} onClick={() => setOpen(!open)} aria-expanded={open}>
        <FolderPlus size={15} /> Collect
      </button>
      {open && (
        <div className="collect-pop" onClick={(e) => e.stopPropagation()}>
          {collections.map((c) => {
            const has = c.pins.some((p) => samePin(p, pin));
            return (
              <button key={c.id} className="menu-item" onClick={() => toggleInCollection(c.id, pin)}>
                <span>{c.name}</span>
                {has ? <Check size={15} /> : <span className="dim">{c.pins.length}</span>}
              </button>
            );
          })}
          <form
            className="row"
            onSubmit={(e) => {
              e.preventDefault();
              if (!name.trim()) return;
              createCollection(name, [pin]);
              setName('');
            }}
          >
            <input className="field" placeholder="New collection" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} />
            <button className="icon" aria-label="Create collection">
              <Plus size={17} />
            </button>
          </form>
        </div>
      )}
    </div>
  );
}

/** Admins: take a picture down from the viewer (reason + public note), and drop it from the grid. */
function TakedownButton({ pin, onDone }: { pin: Pin; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="collect">
      <button className={`btn${open ? ' on' : ''}`} onClick={() => setOpen(!open)} aria-expanded={open} title="Remove from openchan, with a public log entry">
        <Ban size={15} /> Take down
      </button>
      {open && (
        <div className="collect-pop takedown-pop" onClick={(e) => e.stopPropagation()}>
          <Suspense fallback={<Spinner />}>
            <TakedownForm
              preset={{ target: pin.id, url: pin.orig ?? pin.full, pageUrl: pin.href }}
              onDone={() => {
                dispatchEvent(new CustomEvent('oc-removed', { detail: pin.id }));
                onDone();
              }}
            />
          </Suspense>
        </div>
      )}
    </div>
  );
}

/**
 * Mac: a plain download. iPhone and iPad: the share sheet, which has "Save Image"
 * (to Photos) and "Save to Files". If fetching took too long for Safari to still
 * count the tap, the file is kept and the next tap shares it at once.
 */
function DownloadButton({ pin }: { pin: Pin }) {
  const [state, setState] = useState<'idle' | 'busy' | 'ready' | 'error'>('idle');
  const file = useRef<File | null>(null);
  const share = async (f: File) => {
    try {
      await navigator.share({ files: [f] });
      setState('idle');
    } catch (e) {
      // NotAllowedError: the tap expired while fetching; AbortError: the sheet was dismissed
      setState((e as Error).name === 'NotAllowedError' ? 'ready' : 'idle');
    }
  };
  return (
    <button
      className="btn"
      title="Download original"
      disabled={state === 'busy'}
      onClick={async () => {
        if (file.current) return share(file.current);
        setState('busy');
        try {
          const f = await downloadPin(pin, coarsePointer() && typeof navigator.canShare === 'function');
          if (f && navigator.canShare({ files: [f] })) {
            file.current = f;
            return share(f);
          }
          setState('idle');
        } catch {
          setState('error');
          setTimeout(() => setState('idle'), 2000);
        }
      }}
    >
      <Download size={15} /> {state === 'busy' ? 'Saving…' : state === 'error' ? 'Failed' : state === 'ready' ? 'Save' : 'Download'}
    </button>
  );
}
