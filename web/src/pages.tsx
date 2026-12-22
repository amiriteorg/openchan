import { Fragment, lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { ArrowLeft, Bell, BellRing, Check, ChevronRight, CodeXml, FileText, ImagePlus, Share, Lock, MessageSquare, PenTool, Pin as PinIcon, Plus, RefreshCw, SlidersHorizontal, Sparkles, X } from 'lucide-react';
import {
  allCatalogs,
  boards as loadBoards,
  catalog,
  fileThumb,
  forYou,
  isImage,
  isViewable,
  postPins,
  searchPage,
  searchInSteps,
  submitPost,
  type Related,
  COLOURS,
  filtersKey,
  type Filters,
  thread as loadThread,
  type AppCard,
  type Board,
  type ChanFile,
  type ChanPost,
  type Interest,
  type Pin,
} from './api';
import { feedCache, href, matureStore, showAiStore, timeAgo, userStore, useStore, videoStore } from './state';
import { PostModMenu, PostReportMenu } from './moderation';
import { cameBack, useBackClose } from './history';
import { Empty, Masonry, pinAspect, ScrollRow, Sentinel, Spinner, Tile, TOPICS, useDialogFocus, useLightbox } from './ui';
import { CreateBoard } from './boardpicker';
import { makeVisualDedupe } from './visualdup';
import { coarsePointer, useScrollLock } from './viewport';
import { SOURCE_GROUPS } from '../../src/lib/sourceGroups';
import { AppStrip } from './appcards';
import { keepNext, markSeen, muteInterest, seeds, seenList, setLearning, setMix, startOver, takeNext, tasteKey, tasteStore, unmute, type Mix } from './taste';
import { matchedFile } from './match';
import { isWatched, noteThreadSeen, toggleWatch, watchStore } from './watch';
import { asUpload, FileCard, fileKind, KindIcon, UPLOAD_ACCEPT } from './filekinds';

/* ================================ Feed ================================ */

type Shape = 'any' | 'portrait' | 'landscape' | 'square';
function passes(p: Pin, hd: boolean, shape: Shape) {
  const w = p.w ?? 0;
  const h = p.h ?? 0;
  if (hd && Math.max(w, h) < 1600) return false;
  if (shape === 'any') return true;
  if (!w || !h) return false;
  const a = w / h;
  return shape === 'portrait' ? a < 0.92 : shape === 'landscape' ? a > 1.08 : a >= 0.92 && a <= 1.08;
}

/** Designer filters survive navigation between searches (a colour hunt spans queries). */
let lastFilters: Filters = {};

/** What each feed had loaded, so back / forward returns to it instead of starting over. */
type Snap = { pins: Pin[]; page: number; done: boolean; related: Related[]; origin?: Pin; apps?: AppCard[] };
const snaps = new Map<string, Snap>();
const keepSnap = (key: string, s: Snap) => {
  snaps.delete(key);
  snaps.set(key, s);
  if (snaps.size > 6) snaps.delete(snaps.keys().next().value!);
};

/** a search runs out; the home feed goes on (each page is new, so this is hundreds of pictures) */
const MAX_PAGES = 8;
const MAX_HOME_PAGES = 40;
/** "more like this" goes on (server/similar.ts) */
const MAX_LIKE_PAGES = 60;

/** Board threads among the pictures: one every so often, never a block of them at the top. */
function weave(pins: Pin[], board: Pin[], every = 9): Pin[] {
  const out = [...pins];
  board.forEach((p, i) => out.splice(Math.min(out.length, 3 + i * every), 0, p));
  return out;
}

/** the last page's interests, for the Tune panel */
let lastInterests: Interest[] = [];
async function homePage(also: Pin[], mature: boolean, showAi: boolean, f: Filters) {
  const r = await forYou({ ...seeds(), seen: seenList(also) }, mature, showAi, f);
  lastInterests = r.interests;
  return r;
}

/** Scroll a sideways row (only sideways, never the page) so `el` is in sight, clear of the edge fade. */
function revealIn(row: HTMLElement, el: HTMLElement, pad = 48) {
  const c = el.getBoundingClientRect();
  const r = row.getBoundingClientRect();
  if (c.right > r.right - pad) row.scrollLeft += c.right - r.right + pad;
  else if (c.left < r.left + pad) row.scrollLeft = Math.max(0, row.scrollLeft + c.left - r.left - pad);
}

/** the tiles of the feed just left: a switch to another topic shows them dimmed instead of a blank page */
let handover: { pins: Pin[]; at: number } = { pins: [], at: 0 };

export function Feed({ q }: { q?: string }) {
  const mature = useStore(matureStore);
  const showAi = useStore(showAiStore);
  const [picked, setFiltersState] = useState<Filters>(lastFilters);
  const setFilters = (f: Filters) => {
    lastFilters = f;
    setFiltersState(f);
  };
  const video = useStore(videoStore);
  /** what the server is asked: the picked filters, plus clips when Videos is on */
  const filters = useMemo(() => (video ? { ...picked, video: true } : picked), [picked, video]);
  const fk = filtersKey(picked);
  /** everything that changes the results */
  const sk = `${fk}${video ? '|video' : ''}`;
  /** phones: the filter row folds away until asked for (or while a filter is on) */
  const [filtersOpen, setFiltersOpen] = useState(() => !!filtersKey(lastFilters));
  /** no search: For you */
  const home = !q;
  const similar = q?.startsWith('like:');
  /** reverse image search: pictures that are copies of one the visitor gave */
  const match = q?.startsWith('match:');
  const taste = useStore(tasteStore);
  const tk = home ? tasteKey() : '';
  void taste;
  const [tuning, setTuning] = useState(false);
  const [apps, setApps] = useState<AppCard[] | undefined>(undefined);
  const [pins, setPins] = useState<Pin[]>(() => (Date.now() - handover.at < 1500 ? handover.pins : []));
  const [page, setPage] = useState(1);
  const [busy, setBusy] = useState(false);
  /** page 1 has fully arrived (the fast half alone doesn't count): only then load page 2 */
  const [settled, setSettled] = useState(false);
  const [done, setDone] = useState(false);
  /** the quick places had nothing; the slow ones are still being asked */
  const [digging, setDigging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [moreFailed, setMoreFailed] = useState(false);
  const [related, setRelated] = useState<Related[]>([]);
  /** "More like this": the picture the page starts from (its address is this page's) */
  const [origin, setOrigin] = useState<Pin | undefined>(undefined);
  /** tiles that hid themselves (broken image, visual duplicate): the viewer skips them */
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  const query = q ?? '';
  const gen = useRef(0);
  const [retryKey, setRetryKey] = useState(0);
  const cacheKey = `oc.feed:${q ? query.toLowerCase() : `home:${tk}`}:${mature ? 1 : 0}:${showAi ? 1 : 0}:${sk}`;

  // one tile per picture: thread, id and canonical image keys all count
  const keysFor = (p: Pin) => [p.id, ...(p.thread ? [`t:${p.thread.board}:${p.thread.id}`] : []), ...(p.keys ?? [])];
  /** another query or filter is loading: the old tiles stay (dimmed) until the first new ones arrive, no blank page */
  const [stale, setStale] = useState(false);
  const replaceNext = useRef(false);
  const prevBase = useRef('');
  const addPins = (more: Pin[], front = false) => {
    // decided now, not inside the updater: the load's finally runs before React applies it
    const replace = replaceNext.current && more.length > 0;
    if (replace) {
      replaceNext.current = false;
      setStale(false);
    }
    setPins((prev) => {
      const cur = replace ? [] : prev;
      const seen = new Set(cur.flatMap(keysFor));
      const fresh: Pin[] = [];
      for (const p of more) {
        const ks = keysFor(p);
        if (ks.some((k) => seen.has(k))) continue;
        ks.forEach((k) => seen.add(k));
        fresh.push(p);
      }
      return fresh.length ? (front ? [...fresh, ...cur] : [...cur, ...fresh]) : cur;
    });
  };

  useEffect(() => {
    const g = ++gen.current;
    setGone(new Set());
    setMoreFailed(false);
    setDigging(false);
    setError(null);
    // back / forward: the feed as you left it, no refetch
    const snap = cameBack() && retryKey === 0 ? snaps.get(cacheKey) : undefined;
    // what the server is asked, minus size and shape (the grid can filter those itself at once)
    const base = `${query}|${mature}|${showAi}|${video}|${filters.color ?? ''}|${filters.kind ?? ''}|${filters.from ?? ''}|${filters.sort ?? ''}|${tk}`;
    const sameBase = base === prevBase.current;
    prevBase.current = base;
    replaceNext.current = false;
    setStale(false);
    if (snap) {
      setPins(snap.pins);
      setPage(snap.page);
      setDone(snap.done);
      setRelated(snap.related);
      setOrigin(snap.origin);
      setApps(snap.apps);
      setBusy(false);
      setSettled(true);
      return;
    }
    setPage(1);
    setDone(false);
    setSettled(false);
    setRelated([]);
    setApps(undefined);
    // board posts join the home feed, but never hold it up
    const chan = q || fk ? Promise.resolve<Pin[]>([]) : allCatalogs().then((ts) => ts.flatMap((t) => postPins(t).slice(0, 1)).filter((p) => video || p.media !== 'video').slice(0, 8)).catch(() => [] as Pin[]);
    const finish = () => {
      if (g !== gen.current) return;
      // nothing new came: don't leave the old query's tiles standing in for it
      if (replaceNext.current) {
        replaceNext.current = false;
        setPins([]);
      }
      setStale(false);
      setBusy(false);
      setDigging(false);
      setSettled(true);
    };
    const keepOld = () => {
      // keep the old tiles, dimmed, until the first new ones replace them
      replaceNext.current = true;
      setStale(true);
      setBusy(true);
    };

    if (home) {
      const key = `${mature}|${showAi}|${sk}|${tk}`;
      const ready = retryKey === 0 ? takeNext(key) : null;
      const prepare = (also: Pin[]) =>
        // the page after this one, for the next visit: opening openchan paints it without waiting
        setTimeout(() => {
          if (g === gen.current && navigator.onLine !== false) void homePage(also, mature, showAi, filters).then((r) => r.pins.length > 10 && keepNext({ at: Date.now(), key, pins: r.pins, interests: r.interests }), () => {});
        }, 2500);
      let undo: ReturnType<typeof setTimeout> | undefined;
      const paint = (list: Pin[]) => {
        addPins(list);
        void chan.then((c) => {
          if (g !== gen.current || !c.length) return;
          // woven in while the page is still at its top; otherwise at the end, so nothing jumps
          setPins((cur) => {
            const have = new Set(cur.map((p) => p.id));
            const more = c.filter((p) => !have.has(p.id));
            return scrollY < 40 ? weave(cur, more) : [...cur, ...more];
          });
        });
        undo = prepare(list);
      };
      if (ready) {
        lastInterests = ready.interests;
        replaceNext.current = pins.length > 0;
        paint(ready.pins);
        finish();
        return () => clearTimeout(undo);
      }
      if (!sameBase) keepOld();
      else setBusy(true);
      homePage([], mature, showAi, filters)
        .then((r) => {
          if (g !== gen.current) return;
          if (!r.pins.length) setDone(true);
          paint(r.pins);
          feedCache.put(cacheKey, r.pins);
        })
        .catch(() => {
          if (g !== gen.current) return;
          // no connection: the last feed is better than an apology
          const last = feedCache.get(cacheKey);
          if (last.length) addPins(last);
          else setError('The feed is unreachable right now.');
        })
        .finally(finish);
      return () => clearTimeout(undo);
    }

    // stale-while-revalidate: paint the last result for this query instantly
    const cached = feedCache.get(cacheKey);
    if (cached.length) setPins(cached);
    else if (sameBase) {
      // only HD or shape changed: the tiles on screen are filtered at once, new ones join
    } else keepOld();
    setBusy(!cached.length);
    // the index half paints at once (~0.1 s); live sources' pictures join at the end when they arrive.
    // A sorted page can't grow at the end: it comes whole
    const steps = similar || match || filters.sort || cached.length
      ? searchPage(query, 1, mature, showAi, filters)
      : searchInSteps(query, 1, mature, showAi, filters, (first) => {
          if (g !== gen.current) return;
          setApps(first.apps);
          addPins(first.pins);
          setBusy(false);
        });
    steps
      .then(async (r) => {
        // a rare search whose answer is still being dug up: ask again rather than say "nothing"
        // (the server picks up where it was, so each ask is short; past ten seconds what's here is the answer)
        const t0 = Date.now();
        for (let i = 0; i < 3 && r.short && g === gen.current && Date.now() - t0 < 7500; i++) {
          if (r.pins.length) addPins(r.pins);
          else setDigging(true);
          await new Promise((x) => setTimeout(x, 1600 + i * 600));
          r = await searchPage(query, 1, mature, showAi, filters);
        }
        return r;
      })
      .then(({ pins: s, related: rel, origin: o, apps: a }) => {
        if (g !== gen.current) return;
        setRelated(!similar && !match && !TOPICS.includes(query) ? rel : []);
        setApps(a);
        if (similar) setOrigin(o);
        addPins(s);
        if (!s.length || match) setDone(true);
        feedCache.put(cacheKey, s);
      })
      .catch(() => g === gen.current && !cached.length && setError('The feed is unreachable right now.'))
      .finally(finish);
  }, [query, q, mature, showAi, sk, tk, retryKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // what was scrolled past on the home feed doesn't come back
  useLayoutEffect(() => {
    if (!home) return;
    const away = () => document.visibilityState === 'hidden' && markSeen();
    document.addEventListener('visibilitychange', away);
    return () => {
      document.removeEventListener('visibilitychange', away);
      markSeen();
    };
  }, [home]);

  // opening the filters: what's picked is in sight, not scrolled off the end of its row
  useLayoutEffect(() => {
    if (!filtersOpen) return;
    for (const row of document.querySelectorAll<HTMLElement>('.filters .filter-row')) {
      const picked = [...row.querySelectorAll<HTMLElement>('[aria-pressed="true"]:not([data-default])')].pop();
      if (picked) revealIn(row, picked);
    }
  }, [filtersOpen]);

  // the chosen topic stays in sight (the row starts over on each topic): sideways only, never the page
  useLayoutEffect(() => {
    const on = document.querySelector<HTMLElement>('.chips.topics .chip.on');
    const row = on?.parentElement;
    if (!on || !row) return;
    revealIn(row, on);
  }, [q]);

  // switching topic from here: the next feed dims these tiles until its own arrive
  const leave = () => void (handover = { pins, at: Date.now() });
  // a finger on a topic chip: its first page is already on the way when the feed opens
  const goTo = (topic: string) => () => {
    leave();
    if (topic && topic !== query) void searchPage(topic, 1, mature, showAi, filters, true).catch(() => {});
  };

  // remember this feed for back / forward
  useEffect(() => {
    if (pins.length && !stale) keepSnap(cacheKey, { pins, page, done, related, origin, apps });
  }, [pins, page, done, related, origin, apps, stale, cacheKey]);

  const maxPages = home ? MAX_HOME_PAGES : similar ? MAX_LIKE_PAGES : MAX_PAGES;
  const more = useCallback(() => {
    if (busy || done || !settled || page >= maxPages) return;
    const g = gen.current;
    const next = page + 1;
    setBusy(true);
    setMoreFailed(false);
    if (home) markSeen();
    // the next page's index half joins at once; its live pictures follow
    const load: Promise<{ pins: Pin[]; partial?: boolean }> = home
      ? homePage(pins, mature, showAi, filters)
      : filters.sort || similar
        ? searchPage(query, next, mature, showAi, filters)
        : searchInSteps(query, next, mature, showAi, filters, (first) => g === gen.current && addPins(first.pins));
    load
      .then(({ pins: s, partial }) => {
        if (g !== gen.current) return;
        addPins(s);
        // still being looked up: the same page is asked for again when the end comes near
        if (similar && partial) return;
        if (!s.length) setDone(true);
        setPage(next);
      })
      .catch(() => g === gen.current && setMoreFailed(true))
      .finally(() => g === gen.current && setBusy(false));
  }, [busy, done, settled, page, query, mature, showAi, sk, home, pins]); // eslint-disable-line react-hooks/exhaustive-deps

  const hd = !!filters.hd;
  const shape: Shape = filters.shape ?? 'any';
  const shown = useMemo(() => (hd || shape !== 'any' ? pins.filter((p) => passes(p, hd, shape)) : pins), [pins, hd, shape]);
  const viewable = useMemo(() => (gone.size ? shown.filter((p) => !gone.has(p.id)) : shown), [shown, gone]);
  const { open, show, view } = useLightbox(viewable, more);
  // one callback for every tile, whatever the list is now (memoised tiles keep theirs)
  const latest = useRef({ open, viewable });
  latest.current = { open, viewable };
  const openPin = useCallback((p: Pin) => latest.current.open(latest.current.viewable.indexOf(p)), []);
  const hide = useCallback((id: string) => setGone((g) => (g.has(id) ? g : new Set(g).add(id))), []);
  // taken down from the viewer: gone from this grid at once
  useEffect(() => {
    const on = (e: Event) => {
      const id = (e as CustomEvent<string>).detail;
      setPins((cur) => cur.filter((p) => p.id !== id));
    };
    addEventListener('oc-removed', on);
    return () => removeEventListener('oc-removed', on);
  }, []);
  // one visual-duplicate registry per feed (new query = fresh registry)
  const dedupe = useMemo(() => makeVisualDedupe(), [query, mature, showAi, sk]);
  const end = done || page >= maxPages;
  /** old tiles standing in while the new query loads */
  const dim = stale && pins.length > 0;
  // the page has a title row (a search): the filters button sits there; otherwise at the end of the topics
  const titled = !!similar || !!match || (!!q && !TOPICS.includes(q));
  const filtersToggle = (
    <button
      className={`chip filters-toggle${filtersOpen ? ' on' : ''}`}
      onClick={() => setFiltersOpen(!filtersOpen)}
      aria-expanded={filtersOpen}
      aria-label={fk ? `Filters, ${fk.split('|').length} on` : 'Filters'}
    >
      <SlidersHorizontal size={15} />
      <span className="ft-label">Filters</span>
      {fk && <span className="ft-dot" aria-hidden="true" />}
    </button>
  );
  return (
    <>
<div className={`topics-bar${titled ? '' : ' with-toggle'}`}>
              <ScrollRow className={`chips scroll topics${q && !TOPICS.includes(q) ? ' searching' : ''}`} label="Topics">
          <a className={`chip${!q ? ' on' : ''}`} href={href.feed()} onPointerDown={leave} onClick={leave}>
            For you
          </a>
          <a className="chip" href={href.apps()}>
            Apps
          </a>
          {TOPICS.map((t) => (
            <a key={t} className={`chip${q === t ? ' on' : ''}`} href={href.feed(t)} onPointerDown={goTo(t)} onClick={leave}>
              {t}
            </a>
          ))}
        </ScrollRow>
        {home && (
          <button className="chip tune-btn" onClick={() => setTuning(true)} aria-label="Tune what For you shows" title="Tune what For you shows">
            <Sparkles size={15} />
            <span className="ft-label">Tune</span>
          </button>
        )}
        {!titled && filtersToggle}
      </div>
      <div className={`filters${filtersOpen ? ' open' : ''}`}>
        {similar ? (
          <div className="origin">
            {origin && (
              <button className="origin-pic" onClick={() => show(origin)} aria-label={`Open ${origin.title || 'the picture'}`} style={{ backgroundColor: origin.color }}>
                <img src={origin.thumb} alt="" decoding="async" />
              </button>
            )}
            <div className="origin-text">
              <h1 className="title">{q && q.slice(5).trim().includes(' ') ? 'More like these' : 'More like this'}</h1>
              {origin?.title && (
                <span className="origin-sub" dir="auto">
                  {origin.title}
                </span>
              )}
            </div>
            <ShareButton />
          </div>
        ) : match ? (
          <div className="origin">
            {matchedFile(q!) && (
              <span className="origin-pic">
                <img src={matchedFile(q!)} alt="Your picture" />
              </span>
            )}
            <div className="origin-text">
              <h1 className="title">Copies of your picture</h1>
              <span className="origin-sub">Compared by a 64-bit fingerprint made on your device. The picture itself isn’t sent.</span>
            </div>
          </div>
        ) : q && !TOPICS.includes(q) ? (
          <h1 className="title">{q}</h1>
        ) : null}
        {titled && filtersToggle}
        {!match && (<>
        <ScrollRow className="filter-row scroll" label="Filters">
          {!home && !similar && (
            <div className="seg-mini" role="group" aria-label="Sort">
              {([undefined, 'new', 'large'] as const).map((o) => (
                <button key={o ?? 'best'} className={filters.sort === o ? 'on' : ''} aria-pressed={filters.sort === o} data-default={!o || undefined} onClick={() => setFilters({ ...picked, sort: o })} title={o === 'new' ? 'Newest added first' : o === 'large' ? 'Most pixels first' : 'Best match first'}>
                  {o === 'new' ? 'Newest' : o === 'large' ? 'Largest' : 'Best'}
                </button>
              ))}
            </div>
          )}
          <div className="seg-mini" role="group" aria-label="Size">
            <button className={hd ? 'on' : ''} aria-pressed={hd} onClick={() => setFilters({ ...picked, hd: !hd || undefined })} title="Long edge 1600 px or more">
              HD
            </button>
          </div>
          <div className="seg-mini" role="group" aria-label="Shape">
            {(['any', 'portrait', 'landscape', 'square'] as Shape[]).map((s) => (
              <button
                key={s}
                className={shape === s ? 'on' : ''}
                aria-pressed={shape === s}
                data-default={s === 'any' || undefined}
                onClick={() => setFilters({ ...picked, shape: s === 'any' ? undefined : s })}
              >
                {s === 'any' ? 'All shapes' : s[0].toUpperCase() + s.slice(1)}
              </button>
            ))}
          </div>
          <div className="seg-mini" role="group" aria-label="Kind">
            {(['photo', 'graphic'] as const).map((k) => (
              <button
                key={k}
                className={filters.kind === k ? 'on' : ''}
                aria-pressed={filters.kind === k}
                onClick={() => setFilters({ ...picked, kind: filters.kind === k ? undefined : k })}
              >
                {k === 'photo' ? 'Photo' : 'Graphic'}
              </button>
            ))}
          </div>
        </ScrollRow>
        <ScrollRow className="filter-row scroll" label="From">
          <div className="seg-mini" role="group" aria-label="From">
            {[{ id: undefined, label: 'Everywhere' }, ...SOURCE_GROUPS].map((g) => (
              <button
                key={g.id ?? 'all'}
                className={filters.from === g.id ? 'on' : ''}
                aria-pressed={filters.from === g.id}
                data-default={!g.id || undefined}
                onClick={() => setFilters({ ...picked, from: g.id })}
              >
                {g.label}
              </button>
            ))}
          </div>
        </ScrollRow>
        <ScrollRow className="filter-row scroll colours" label="Colour">
          <div className="swatches" role="group" aria-label="Colour">
            {COLOURS.map((c) => (
              <button
                key={c.id}
                className={`swatch${filters.color === c.id ? ' on' : ''}`}
                style={{ background: c.hex }}
                title={c.id}
                aria-label={c.id}
                aria-pressed={filters.color === c.id}
                onClick={() => setFilters({ ...picked, color: filters.color === c.id ? undefined : c.id })}
              />
            ))}
          </div>
          {fk && (
            <button className="link-mini" onClick={() => setFilters({})}>
              Clear
            </button>
          )}
        </ScrollRow>
        <p className="filter-hint">
          In the search: <kbd>-spider</kbd> leaves a word out, <kbd>"art deco"</kbd> keeps a phrase together. Paste or drop a picture anywhere to find its copies.
        </p>
        </>)}
      </div>
      {tuning && <Tune interests={lastInterests} onClose={() => setTuning(false)} />}
      {apps && apps.length > 0 && !fk && <AppStrip apps={apps} q={query} />}
      {related.length > 0 && (
        <ScrollRow className="chips scroll related" label="Related searches">
          {related.map((r) => (
            <a key={r.q} className="chip ghost" href={href.feed(r.q)} onPointerDown={leave} onClick={leave}>
              {r.q.length > r.label.length ? `+ ${r.label}` : r.label}
            </a>
          ))}
        </ScrollRow>
      )}
      {error && (
        <Empty title={error}>
          <button className="btn" onClick={() => setRetryKey((k) => k + 1)}>
            Try again
          </button>
        </Empty>
      )}
      {!busy && !error && pins.length === 0 && <Empty title={match ? 'No copy of it among the pictures openchan knows.' : similar ? 'Nothing like it yet.' : q ? `Nothing for “${q}” yet. Try fewer words, or a related one.` : fk ? 'Nothing matches these filters.' : 'Nothing found.'} />}
      {dim && <div className="feed-progress" role="progressbar" aria-label="Loading" />}
      <div className={dim ? 'stale' : undefined}>
      <Masonry
        items={shown}
        aspect={pinAspect}
        keyOf={pinKey}
        render={(p, i) => <Tile key={p.id} pin={p} index={i} onOpen={openPin} dedupe={match ? undefined : dedupe} onGone={hide} />}
      />
      </div>
      {digging && <p className="digging" role="status">Nothing yet. Still asking the slower archives…</p>}
      {busy && !dim && <Spinner />}
      {!busy && pins.length > 0 && shown.length === 0 && <Empty title="Nothing matches these filters yet." />}
      {!busy && moreFailed && (
        <p className="feed-end">
          Couldn’t load more.{' '}
          <button className="linkish" onClick={more}>
            Retry
          </button>
        </p>
      )}
      {!busy && !moreFailed && settled && end && shown.length > 0 && <p className="feed-end">That’s everything for now.</p>}
      <Sentinel onHit={more} active={!busy && !end && !moreFailed && settled && pins.length > 0} />
      {view}
    </>
  );
}

const pinKey = (p: Pin) => p.id;

/** What For you goes by, and the few things there are to change about it. */
function Tune({ interests, onClose }: { interests: Interest[]; onClose: () => void }) {
  const t = useStore(tasteStore);
  const muted = new Set(t.mute ?? []);
  const shown = interests.filter((i) => !muted.has(i.label));
  const [sure, setSure] = useState(false);
  const on = t.on !== false;
  return (
    <Modal title="For you" onClose={onClose}>
      <div className="tune">
        <div className="seg three" role="radiogroup" aria-label="How far to stray">
          {(['Familiar', 'Balanced', 'Surprising'] as const).map((l, i) => (
            <button key={l} role="radio" aria-checked={on && (t.mix ?? 1) === i} disabled={!on} className={on && (t.mix ?? 1) === i ? 'on' : ''} onClick={() => setMix(i as Mix)}>
              {l}
            </button>
          ))}
        </div>
        <p className="dim">
          {!on
            ? 'A bit of everything, the same for anyone.'
            : [
                'Mostly what you like. A fifth is still from elsewhere.',
                'About half what you like, the rest near it or new to you.',
                'Mostly things you’ve shown no interest in.',
              ][t.mix ?? 1]}{' '}
          {on && 'No single interest fills more than a quarter of the feed.'}
        </p>
        {on && (
          <>
            <h2 className="h2">Your interests</h2>
            {shown.length ? (
              <div className="chips wrap">
                {shown.map((i) => (
                  <button key={i.key} className="chip" onClick={() => muteInterest(i)} aria-label={`Remove ${i.label}`} title="Remove">
                    {i.label} <X size={14} />
                  </button>
                ))}
              </div>
            ) : (
              <p className="dim">None yet. Save, open or search for things and they show up here.</p>
            )}
            {muted.size > 0 && (
              <>
                <h2 className="h2">Removed</h2>
                <div className="chips wrap">
                  {[...muted].map((l) => (
                    <button key={l} className="chip ghost" onClick={() => unmute(l)} aria-label={`Bring back ${l}`}>
                      <Plus size={14} /> {l}
                    </button>
                  ))}
                </div>
              </>
            )}
          </>
        )}
        <div className="menu-sep" />
        <button className="menu-item switch-row" onClick={() => setLearning(!on)} role="switch" aria-checked={on}>
          <span>
            Learn from what I do
            <span className="dim small">Kept on this device. Each request uses it once; the server stores nothing.</span>
          </span>
          <span className={`switch${on ? ' on' : ''}`} />
        </button>
        <button className="menu-item" disabled={!t.ev?.length && !muted.size} onClick={() => (sure ? (startOver(), onClose()) : setSure(true))}>
          {sure ? 'Tap again to forget everything' : 'Start over'}
          <RefreshCw size={16} />
        </button>
      </div>
    </Modal>
  );
}

/* =============================== Boards =============================== */

let boardOrder: 'active' | 'new' | 'replies' | 'files' = 'active';

export function Boards({ board }: { board?: string }) {
  const [list, setList] = useState<Board[]>([]);
  const [threads, setThreads] = useState<ChanPost[] | null>(null);
  const [composing, setComposing] = useState(false);
  const [creatingBoard, setCreatingBoard] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => void loadBoards().then(setList, () => setList([])), []);
  const load = useCallback(() => {
    setThreads(null);
    setFailed(false);
    (board ? catalog(board) : allCatalogs()).then(setThreads, () => setFailed(true));
  }, [board]);
  useEffect(load, [load]);
  const current = list.find((b) => b._id === board);
  const [order, setOrder] = useState<'active' | 'new' | 'replies' | 'files'>(boardOrder);
  const [find, setFind] = useState('');
  const watched = useStore(watchStore);
  const shown = useMemo(() => {
    const words = find.toLowerCase().split(/\s+/).filter(Boolean);
    const hits = (threads ?? []).filter((t) => {
      const text = `${t.subject ?? ''} ${t.nomarkup ?? ''} ${t.name ?? ''} ${t.files.map((f) => f.originalFilename).join(' ')}`.toLowerCase();
      return words.every((w) => text.includes(w));
    });
    const by = {
      active: (t: ChanPost) => Date.parse(t.bumped ?? t.date),
      new: (t: ChanPost) => Date.parse(t.date),
      replies: (t: ChanPost) => t.replyposts ?? 0,
      files: (t: ChanPost) => t.replyfiles ?? 0,
    }[order];
    // on its own board a pinned thread stays on top, whatever the order
    return hits.sort((a, b) => (board ? Number(b.sticky ?? 0) - Number(a.sticky ?? 0) : 0) || by(b) - by(a));
  }, [threads, order, find, board]);

  return (
    <>
      <ScrollRow className="chips scroll" label="Boards">
        <a className={`chip${!board ? ' on' : ''}`} href={href.boards()}>
          All
        </a>
        <a className="chip" href={href.canvases()}>
          <PenTool size={13} /> Canvases
        </a>
        <a className="chip" href={href.pens()}>
          <CodeXml size={14} /> Pens
        </a>
        {list.map((b) => (
          <a key={b._id} className={`chip${board === b._id ? ' on' : ''}`} href={href.boards(b._id)} title={b.settings.description}>
            /{b._id}/ <span className="dim">{b.settings.name}</span>
          </a>
        ))}
        <button className="chip ghost" onClick={() => setCreatingBoard(true)}>
          <Plus size={14} /> New board
        </button>
      </ScrollRow>
      <div className="head">
        <div>
          <h1 className="title">{current ? `/${current._id}/ ${current.settings.name}` : 'All boards'}</h1>
          <p className="sub">{current?.settings.description ?? 'Every thread, newest activity first.'}</p>
        </div>
        {board && (
          <button className="btn primary" onClick={() => setComposing(true)}>
            <Plus size={16} /> New thread
          </button>
        )}
      </div>
      {!board && watched.length > 0 && (
        <div className="watched">
          <h2 className="h2">Watching</h2>
          <div className="row wrap">
            {watched.map((w) => (
              <a key={`${w.board}/${w.id}`} className="chip" href={href.thread(w.board, w.id)}>
                <span className="dim">/{w.board}/</span> <span className="ellipsis">{w.title}</span>
                {w.now > w.seen && <span className="unread">{w.now - w.seen}</span>}
              </a>
            ))}
          </div>
        </div>
      )}
      {!!threads?.length && (
        <div className="board-tools">
          <div className="seg-mini" role="group" aria-label="Order">
            {([['active', 'Active'], ['new', 'New'], ['replies', 'Replies'], ['files', 'Images']] as const).map(([k, l]) => (
              <button key={k} className={order === k ? 'on' : ''} aria-pressed={order === k} onClick={() => setOrder((boardOrder = k))}>
                {l}
              </button>
            ))}
          </div>
          <input className="field board-find" type="search" placeholder={board ? `Find in /${board}/` : 'Find a thread'} aria-label="Find a thread" value={find} onChange={(e) => setFind(e.target.value)} />
        </div>
      )}
      {threads === null && !failed && <Spinner />}
      {failed && (
        <Empty title="The boards are unreachable right now.">
          <button className="btn" onClick={load}>
            Try again
          </button>
        </Empty>
      )}
      {threads?.length === 0 && (
        <Empty title={board ? 'No threads here yet.' : 'Quiet in here. Start something.'}>
          {board ? (
            <button className="btn primary" onClick={() => setComposing(true)}>
              <Plus size={16} /> Start one
            </button>
          ) : (
            <div className="board-starts">
              {list.map((b) => (
                <a key={b._id} className="board-start" href={href.boards(b._id)}>
                  <strong>
                    /{b._id}/ {b.settings.name}
                  </strong>
                  {b.settings.description && <span className="dim">{b.settings.description}</span>}
                  <ChevronRight size={18} className="go" aria-hidden="true" />
                </a>
              ))}
            </div>
          )}
        </Empty>
      )}
      {!!threads?.length && !shown.length && <Empty title={`No thread says “${find.trim()}”.`} />}
      {shown.length > 0 && (
        <Masonry
          items={shown}
          min={240}
          aspect={(t) => {
            const g = t.files[0]?.geometry;
            return g?.width && g?.height ? g.width / g.height : 1.4;
          }}
          render={(t) => <ThreadCard key={`${t.board}-${t.postId}`} t={t} showBoard={!board} />}
        />
      )}
      {creatingBoard && (
        <Modal title="New board" onClose={() => setCreatingBoard(false)}>
          <CreateBoard
            onCreated={(uri) => {
              setCreatingBoard(false);
              void loadBoards().then(setList);
              location.href = href.boards(uri);
            }}
          />
        </Modal>
      )}
      {composing && board && (
        <Modal onClose={() => setComposing(false)} title={`New thread on /${board}/`}>
          <Composer
            board={board}
            newThread
            onPosted={(id) => {
              setComposing(false);
              location.href = href.thread(board, id);
            }}
          />
        </Modal>
      )}
    </>
  );
}

function ThreadCard({ t, showBoard }: { t: ChanPost; showBoard: boolean }) {
  // a picture or video makes the card; other files are named under the text
  const f = t.files.find(isViewable);
  const other = t.files.find((x) => !isViewable(x));
  const title = t.subject || t.nomarkup?.split('\n')[0] || `No. ${t.postId}`;
  const g = f?.geometry;
  return (
    <a className="card" href={href.thread(t.board, t.postId)}>
      {f ? (
        <div className="card-img" style={{ aspectRatio: String(g?.width && g?.height ? Math.min(2.4, Math.max(0.5, g.width / g.height)) : 1) }}>
          <img src={fileThumb(f)} alt="" loading="lazy" decoding="async" />
        </div>
      ) : (
        <div className="card-text">{title}</div>
      )}
      <div className="card-body">
        {f && <p className="card-title">{title}</p>}
        {t.subject && t.nomarkup && <p className="card-snip">{t.nomarkup}</p>}
        {other && (
          <p className="card-file">
            <FileText size={13} /> <span className="ellipsis">{other.originalFilename || other.filename}</span>
          </p>
        )}
        <p className="meta">
          {!!t.sticky && <PinIcon size={12} />}
          {!!t.locked && <Lock size={12} />}
          {showBoard && <span className="tag">/{t.board}/</span>}
          <span>
            <MessageSquare size={12} /> {t.replyposts ?? 0}
          </span>
          <span>{timeAgo(t.bumped ?? t.date)}</span>
        </p>
      </div>
    </a>
  );
}

/* =============================== Thread =============================== */

export function Thread({ board, id }: { board: string; id: number }) {
  const [op, setOp] = useState<ChanPost | null>(null);
  const [missing, setMissing] = useState(false);
  const [unreachable, setUnreachable] = useState(false);
  const loaded = useRef(false);
  const refresh = useCallback(
    () =>
      loadThread(board, id)
        .then((t) => {
          loaded.current = true;
          setUnreachable(false);
          setOp(t);
          return t;
        })
        .catch((err: Error) => {
          // only a 404 means gone; a blip while refreshing keeps the thread (and your draft) on screen
          if (/HTTP 404/.test(err.message)) setMissing(true);
          else if (!loaded.current) setUnreachable(true);
          return null;
        }),
    [board, id],
  );
  useEffect(() => {
    setOp(null);
    setMissing(false);
    setUnreachable(false);
    loaded.current = false;
    void refresh();
    const iv = setInterval(() => document.visibilityState === 'visible' && void refresh(), 20000);
    return () => clearInterval(iv);
  }, [refresh]);

  const posts = useMemo(() => (op ? [op, ...(op.replies ?? [])] : []), [op]);
  const watched = isWatched(useStore(watchStore), board, id);
  // replies that came since the last visit get a line above them; it stays put while you read
  const firstNew = useRef<number | null | undefined>(undefined);
  if (op && firstNew.current === undefined) {
    const w = watchStore.get().find((x) => x.board === board && x.id === id);
    firstNew.current = w && w.seen < (op.replies?.length ?? 0) ? (op.replies?.[w.seen]?.postId ?? null) : null;
  }
  useEffect(() => {
    if (op && document.visibilityState === 'visible') noteThreadSeen(board, id, op.replies?.length ?? 0);
  }, [op, board, id]);
  /** which posts answer which: >>123 in one shows as a link back under the other */
  const answers = useMemo(() => {
    const m = new Map<number, number[]>();
    for (const p of posts)
      for (const q of new Set([...(p.nomarkup ?? '').matchAll(/>>(\d+)/g)].map((x) => Number(x[1])))) if (q !== p.postId) m.set(q, [...(m.get(q) ?? []), p.postId]);
    return m;
  }, [posts]);
  const peek = useQuotePeek(posts);
  const isAdmin = !!useStore(userStore)?.admin;
  const pins = useMemo(() => posts.flatMap(postPins), [posts]);
  const { open, view } = useLightbox(pins);

  if (missing) return <Empty title="This thread is gone."><a className="btn" href={href.boards(board)}>Back to /{board}/</a></Empty>;
  if (unreachable && !op)
    return (
      <Empty title="This thread can't be reached right now.">
        <button className="btn" onClick={() => void refresh()}>
          Try again
        </button>
      </Empty>
    );
  if (!op) return <Spinner />;

  let pinIndex = 0;
  return (
    <div className="thread">
      <a className="back" href={href.boards(board)}>
        <ArrowLeft size={15} /> /{board}/
      </a>
      <div className="thread-head">
        <div>
          <h1 className="title">{op.subject || `Thread No. ${op.postId}`}</h1>
          <p className="sub thread-meta">
            {posts.length - 1} {posts.length === 2 ? 'reply' : 'replies'} · {pins.length} {pins.length === 1 ? 'image' : 'images'} · started {timeAgo(op.date)}
            {op.locked ? ' · locked' : ''}
          </p>
        </div>
        <div className="row">
        <button className={`btn${watched ? ' on' : ''}`} onClick={() => toggleWatch(op)} aria-pressed={watched} title="Shows new replies under Boards. Kept on this device.">
          {watched ? <BellRing size={15} /> : <Bell size={15} />} {watched ? 'Watching' : 'Watch'}
        </button>
        <button
          className="btn"
          onClick={() => void import('./canvasPage').then((m) => m.openThreadCanvas(board, id, pins.filter((p) => !/spoiler/.test(p.thumb)).map(m.pinImage)))}
          title="A shared canvas for this thread: anyone here can arrange, draw and annotate"
        >
          <PenTool size={15} /> Canvas
        </button>
        </div>
      </div>
      {posts.map((p) => {
        const start = pinIndex;
        pinIndex += p.files.filter(isViewable).length;
        return <Fragment key={p.postId}>
          {p.postId === firstNew.current && <p className="new-line"><span>New since you last looked</span></p>}
          <Post p={p} answers={answers.get(p.postId)} isOp={p === op} onImage={(i) => open(start + i)} admin={isAdmin} onModerated={() => void refresh()} />
        </Fragment>;
      })}
      {op.locked ? (
        <p className="sub center">
          <Lock size={14} /> Locked — no new replies.
        </p>
      ) : (
        <div className="reply-box">
          <Composer
            board={board}
            thread={id}
            onPosted={async (pid) => {
              // you're in it now: hear about the answers
              toggleWatch(op, true);
              for (let i = 0; i < 6; i++) {
                const t = await refresh();
                if (t && (t.postId === pid || t.replies?.some((r) => r.postId === pid))) break;
                await new Promise((r) => setTimeout(r, 700));
              }
              requestAnimationFrame(() => document.getElementById(`p${pid}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }));
            }}
          />
        </div>
      )}
      {view}
      {peek}
    </div>
  );
}

/** Resting on a >>quote shows the post it means, without going there. */
function useQuotePeek(posts: ChanPost[]): ReactNode {
  const [at, setAt] = useState<{ p: ChanPost; x: number; y: number; up: boolean } | null>(null);
  const latest = useRef(posts);
  latest.current = posts;
  useEffect(() => {
    if (!matchMedia('(hover: hover)').matches) return;
    let t: ReturnType<typeof setTimeout>;
    const over = (e: MouseEvent) => {
      const a = (e.target as HTMLElement).closest?.<HTMLAnchorElement>('.thread a.quote, .thread a.answer');
      clearTimeout(t);
      if (!a) return setAt(null);
      const n = Number(a.getAttribute('href')?.match(/#p?(\d+)$/)?.[1] ?? a.dataset.no);
      const p = latest.current.find((x) => x.postId === n);
      const r = a.getBoundingClientRect();
      const up = r.top > innerHeight * 0.55;
      t = setTimeout(() => setAt(p ? { p, x: Math.min(r.left, innerWidth - 440), y: up ? innerHeight - r.top + 6 : r.bottom + 6, up } : null), 120);
    };
    const away = () => (clearTimeout(t), setAt(null));
    document.addEventListener('mouseover', over);
    addEventListener('scroll', away, { passive: true });
    return () => {
      away();
      document.removeEventListener('mouseover', over);
      removeEventListener('scroll', away);
    };
  }, []);
  if (!at) return null;
  const f = at.p.files.find(isViewable);
  return (
    <div className="quote-peek" style={{ left: Math.max(8, at.x), [at.up ? 'bottom' : 'top']: at.y }}>
      {f && <img src={fileThumb(f)} alt="" />}
      <div>
        <span className="dim">No. {at.p.postId}</span>
        <p>{(at.p.nomarkup ?? '').slice(0, 400) || at.p.subject}</p>
      </div>
    </div>
  );
}

const jump = (no: number) => {
  const el = document.getElementById(`p${no}`);
  el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  el?.classList.add('lit');
  setTimeout(() => el?.classList.remove('lit'), 1400);
};

const PenEmbed = lazy(() => import('./pens').then((m) => ({ default: m.PenEmbed })));

function Post({ p, isOp, onImage, admin, onModerated, answers }: { p: ChanPost; isOp: boolean; onImage: (i: number) => void; admin?: boolean; onModerated?: () => void; answers?: number[] }) {
  const seen = p.files.filter(isViewable);
  const others = p.files.filter((f) => !isViewable(f));
  const pens = [...new Set([...(p.nomarkup ?? '').matchAll(/#\/pen\/([A-Za-z0-9_-]{10})\b/g)].map((m) => m[1]))].slice(0, 2);
  return (
    <article id={`p${p.postId}`} className={`post${isOp ? ' op' : ''}`}>
      <header className="post-head">
        <span className="name">
          {p.name || 'Anonymous'}
          {p.tripcode && <span className="trip">{p.tripcode}</span>}
          {p.capcode && <span className="cap">{p.capcode}</span>}
        </span>
        <button className="dim no" title="Quote" onClick={() => dispatchEvent(new CustomEvent('oc-quote', { detail: p.postId }))}>
          No. {p.postId}
        </button>
        <span className="dim">{timeAgo(p.date)}</span>
        {admin && (
          <PostModMenu
            post={{ board: p.board, postId: p.postId, thread: isOp ? null : (p.thread ?? null), locked: !!p.locked, sticky: p.sticky, files: p.files.map((f) => ({ thumb: null, file: f.filename, spoiler: !!f.spoiler, type: f.mimetype ?? '' })) }}
            onDone={() => onModerated?.()}
          />
        )}
        {!admin && <PostReportMenu board={p.board} postId={p.postId} />}
      </header>
      {seen.length > 0 && (
        <div className={`files n${Math.min(seen.length, 4)}`}>
          {seen.map((f, i) => {
            // a lone image is shown large: use the original when it's light enough
            const big = seen.length === 1 && isImage(f) && !f.spoiler && (f.size ?? Infinity) < 3_000_000;
            const g = f.geometry;
            return (
              <button key={f.hash + i} className="file" onClick={() => onImage(i)} aria-label={f.originalFilename || 'image'}>
                <img
                  src={big ? `/file/${f.filename}` : fileThumb(f)}
                  width={big ? g?.width : undefined}
                  height={big ? g?.height : undefined}
                  alt=""
                  loading="lazy"
                  decoding="async"
                />
              </button>
            );
          })}
        </div>
      )}
      {others.length > 0 && (
        <div className="file-cards">
          {others.map((f) => (
            <FileCard key={f.hash} f={f} />
          ))}
        </div>
      )}
      {p.message && (
        <div
          className="msg"
          // jschan renders and sanitizes post markup server-side
          dangerouslySetInnerHTML={{ __html: p.message }}
          onClick={(e) => {
            const a = (e.target as HTMLElement).closest('a.quote') as HTMLAnchorElement | null;
            const m = a?.getAttribute('href')?.match(/#(\d+)$/);
            if (a && m && document.getElementById(`p${m[1]}`)) {
              e.preventDefault();
              jump(Number(m[1]));
            }
          }}
        />
      )}
      {pens.map((x) => (
        <Suspense key={x} fallback={null}>
          <PenEmbed id={x} />
        </Suspense>
      ))}
      {!!answers?.length && (
        <p className="answers">
          {answers.map((n) => (
            <a key={n} className="answer" data-no={n} href={`#p${n}`} onClick={(e) => (e.preventDefault(), jump(n))}>
              {'>>'}{n}
            </a>
          ))}
        </p>
      )}
    </article>
  );
}

/* ============================== Composer ============================== */

/**
 * Unsent drafts, per reply box (and one for new threads), kept for the tab's
 * session: closing the sheet, a stray Escape or switching board loses nothing.
 */
type Draft = { message: string; subject: string; files: File[] };
const drafts = new Map<string, Draft>();
const draftText = (key: string): Pick<Draft, 'message' | 'subject'> | null => {
  try {
    return JSON.parse(sessionStorage.getItem(`oc.draft.${key}`) || 'null');
  } catch {
    return null;
  }
};
/** Put files into a reply box's draft (a canvas posted to its thread). */
export function addReplyFiles(board: string, thread: number, files: File[]) {
  const key = `r:${board}:${thread}`;
  const cur = drafts.get(key) ?? { ...(draftText(key) ?? { message: '', subject: '' }), files: [] };
  keepDraft(key, { ...cur, files: [...cur.files, ...files].slice(0, 4) });
}

function keepDraft(key: string, d: Draft) {
  const empty = !d.message.trim() && !d.subject.trim() && !d.files.length;
  if (empty) drafts.delete(key);
  else drafts.set(key, d);
  try {
    if (empty) sessionStorage.removeItem(`oc.draft.${key}`);
    else sessionStorage.setItem(`oc.draft.${key}`, JSON.stringify({ message: d.message, subject: d.subject }));
  } catch {
    /* private mode */
  }
}

function postPassword() {
  let pw = localStorage.getItem('oc.pp');
  if (!pw) {
    pw = Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('');
    localStorage.setItem('oc.pp', pw);
  }
  return pw;
}

export function Composer({
  board,
  thread,
  newThread,
  onPosted,
  initialFiles,
  initialSubject,
  initialMessage,
}: {
  board: string;
  thread?: number;
  newThread?: boolean;
  onPosted: (postId: number) => void;
  initialFiles?: File[];
  initialSubject?: string;
  initialMessage?: string;
}) {
  // a draft carried in (an image, a collection) wins over the saved one
  const draftKey = thread ? `r:${board}:${thread}` : 'new';
  const carried = !!(initialFiles?.length || initialSubject || initialMessage);
  const saved = carried ? null : (drafts.get(draftKey) ?? draftText(draftKey));
  const [message, setMessage] = useState(initialMessage ?? saved?.message ?? '');
  const [subject, setSubject] = useState(initialSubject ?? saved?.subject ?? '');
  const [name, setName] = useState('');
  const [files, setFiles] = useState<File[]>(initialFiles ?? drafts.get(draftKey)?.files ?? []);
  useEffect(() => keepDraft(draftKey, { message, subject, files }), [draftKey, message, subject, files]);
  const [dragging, setDragging] = useState(false);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const addFiles = (more: File[]) => {
    const ok = more.map(asUpload).filter((f): f is File => !!f);
    if (ok.length < more.length) setError({ message: 'Boards take pictures, video, sound, text, code, PDFs, fonts and 3D models (.glb, .stl).' });
    setFiles((cur) => [...cur, ...ok].slice(0, 4));
  };
  useEffect(() => {
    if (!thread) return;
    const q = (e: Event) => {
      const id = (e as CustomEvent<number>).detail;
      setMessage((m) => `${m}${m && !m.endsWith('\n') ? '\n' : ''}>>${id}\n`);
      textRef.current?.focus();
      textRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    };
    const reply = () => {
      textRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      setTimeout(() => textRef.current?.focus(), 250);
    };
    addEventListener('oc-quote', q);
    addEventListener('oc-reply', reply);
    return () => {
      removeEventListener('oc-quote', q);
      removeEventListener('oc-reply', reply);
    };
  }, [thread]);
  const [sending, setSending] = useState(false);
  // Cmd/Ctrl+Enter submits even while the button is disabled: guard the send itself
  const sendingRef = useRef(false);
  const [error, setError] = useState<{ message: string; link?: string } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [previews, setPreviews] = useState<{ url: string; kind: ReturnType<typeof fileKind>; name: string }[]>([]);
  useEffect(() => {
    const list = files.map((f) => ({ url: URL.createObjectURL(f), kind: fileKind({ filename: f.name, originalFilename: f.name, mimetype: f.type }), name: f.name }));
    setPreviews(list);
    return () => list.forEach((p) => URL.revokeObjectURL(p.url));
  }, [files]);

  async function send(e: FormEvent) {
    e.preventDefault();
    if (sendingRef.current || (!message.trim() && !files.length)) return;
    sendingRef.current = true;
    setSending(true);
    setError(null);
    const form = new FormData();
    form.set('thread', thread ? String(thread) : '');
    form.set('name', name);
    form.set('subject', subject);
    form.set('message', message);
    form.set('postpassword', postPassword());
    files.forEach((f) => form.append('file', f));
    try {
      const r = await submitPost(board, form);
      if (r.ok && r.postId) {
        setMessage('');
        setSubject('');
        setFiles([]);
        keepDraft(draftKey, { message: '', subject: '', files: [] });
        onPosted(r.postId);
      } else {
        setError({ message: r.message || 'Post failed', link: r.link });
      }
    } catch {
      setError({ message: 'Network error — try again.' });
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  }

  return (
    <form
      className={`composer${dragging ? ' drag' : ''}`}
      onSubmit={send}
      onPaste={(e) => {
        const pasted = Array.from(e.clipboardData.files);
        if (pasted.length) {
          e.preventDefault();
          addFiles(pasted);
        }
      }}
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        addFiles(Array.from(e.dataTransfer.files));
      }}
    >
      {newThread && <input className="field" placeholder="Subject" value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={100} />}
      <textarea
        ref={textRef}
        className="field"
        placeholder={newThread ? 'What is this about? (paste or drop files, ``` around code)' : 'Reply… (paste or drop files, ``` around code)'}
        value={message}
        onChange={(e) => setMessage(e.target.value)}
        rows={newThread ? 5 : 3}
        onKeyDown={(e) => (e.metaKey || e.ctrlKey) && e.key === 'Enter' && (e.currentTarget.form as HTMLFormElement).requestSubmit()}
      />
      {previews.length > 0 && (
        <div className="previews">
          {previews.map((p, i) => (
            <div key={p.url} className="preview">
              {p.kind === 'video' ? <video src={p.url} muted playsInline preload="metadata" /> : p.kind === 'image' ? <img src={p.url} alt="" /> : <span className="preview-file"><KindIcon kind={p.kind} /><span>{p.name}</span></span>}
              <button type="button" className="icon" onClick={() => setFiles(files.filter((_, k) => k !== i))} aria-label="Remove">
                <X size={13} />
              </button>
            </div>
          ))}
        </div>
      )}
      {error && (
        <p className="err">
          {error.message}{' '}
          {error.link && (
            <a href={thread ? `/${board}/thread/${thread}.html` : `/${board}/index.html`}>Post from the classic form</a>
          )}
        </p>
      )}
      <div className="composer-row">
        <button type="button" className="btn" onClick={() => fileRef.current?.click()}>
          <ImagePlus size={16} /> File
        </button>
        <input
          ref={fileRef}
          type="file"
          accept={UPLOAD_ACCEPT}
          multiple
          hidden
          onChange={(e) => addFiles(Array.from(e.target.files ?? []))}
        />
        <input className="field name" placeholder="Name (optional)" value={name} onChange={(e) => setName(e.target.value)} maxLength={50} />
        <button className="btn primary" disabled={sending || (!message.trim() && !files.length)}>
          {sending ? 'Posting…' : newThread ? 'Post thread' : 'Reply'}
        </button>
      </div>
    </form>
  );
}

export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  useScrollLock();
  useBackClose(true, onClose);
  const ref = useRef<HTMLDivElement>(null);
  useDialogFocus(ref, false);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // Escape while typing leaves the field first; a second Escape closes
      const t = e.target as HTMLElement | null;
      if (t?.closest('input, textarea')) return void t.blur();
      closeRef.current();
    };
    addEventListener('keydown', k);
    return () => removeEventListener('keydown', k);
  }, []);
  return (
    <div className="modal-bg" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal${wide ? ' wide' : ''}`} role="dialog" aria-modal="true" aria-label={title} ref={ref}>
        <div className="modal-head">
          <strong>{title}</strong>
          <button className="icon" onClick={onClose} aria-label="Close">
            <X size={18} />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

/**
 * This page's address, to send on: the share sheet on phones, the clipboard elsewhere
 * (with a moment of "Copied" so the click visibly did something).
 */
function ShareButton() {
  const [copied, setCopied] = useState(false);
  const share = async () => {
    const url = location.href;
    if (coarsePointer() && typeof navigator.share === 'function') {
      try {
        await navigator.share({ url });
      } catch {
        /* dismissed */
      }
      return;
    }
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    } catch {
      /* no clipboard access: the address bar still has it */
    }
  };
  return (
    <button className={`chip share${copied ? ' on' : ''}`} onClick={share} aria-label={copied ? 'Link copied' : 'Share this page'}>
      {copied ? <Check size={15} /> : <Share size={15} />}
      <span className="ft-label">{copied ? 'Copied' : 'Share'}</span>
    </button>
  );
}
