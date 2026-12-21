import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { ArrowLeft, Check, ChevronRight, ImagePlus, Share, Lock, MessageSquare, PenTool, Pin as PinIcon, Plus, SlidersHorizontal, X } from 'lucide-react';
import {
  allCatalogs,
  boards as loadBoards,
  catalog,
  fileThumb,
  isImage,
  postPins,
  searchPage,
  searchInSteps,
  submitPost,
  type Related,
  COLOURS,
  filtersKey,
  type Filters,
  thread as loadThread,
  type Board,
  type ChanPost,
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

/* ================================ Feed ================================ */

const HOME_TOPIC_LIST = TOPICS;
const HOME_TOPIC = HOME_TOPIC_LIST[Math.floor(Math.random() * HOME_TOPIC_LIST.length)];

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
type Snap = { pins: Pin[]; page: number; done: boolean; related: Related[]; origin?: Pin };
const snaps = new Map<string, Snap>();
const keepSnap = (key: string, s: Snap) => {
  snaps.delete(key);
  snaps.set(key, s);
  if (snaps.size > 6) snaps.delete(snaps.keys().next().value!);
};

const MAX_PAGES = 8;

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
  const similar = q?.startsWith('like:');
  const [pins, setPins] = useState<Pin[]>(() => (Date.now() - handover.at < 1500 ? handover.pins : []));
  const [page, setPage] = useState(1);
  const [busy, setBusy] = useState(false);
  /** page 1 has fully arrived (the fast half alone doesn't count): only then load page 2 */
  const [settled, setSettled] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [moreFailed, setMoreFailed] = useState(false);
  const [related, setRelated] = useState<Related[]>([]);
  /** "More like this": the picture the page starts from (its address is this page's) */
  const [origin, setOrigin] = useState<Pin | undefined>(undefined);
  /** tiles that hid themselves (broken image, visual duplicate): the viewer skips them */
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  const query = q || HOME_TOPIC;
  const gen = useRef(0);
  const [retryKey, setRetryKey] = useState(0);
  const cacheKey = `oc.feed:${q ? query.toLowerCase() : 'home'}:${mature ? 1 : 0}:${showAi ? 1 : 0}:${sk}`;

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
    setError(null);
    // back / forward: the feed as you left it, no refetch
    const snap = cameBack() && retryKey === 0 ? snaps.get(cacheKey) : undefined;
    // what the server is asked, minus size and shape (the grid can filter those itself at once)
    const base = `${query}|${mature}|${showAi}|${video}|${filters.color ?? ''}|${filters.kind ?? ''}|${filters.from ?? ''}`;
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
      setBusy(false);
      setSettled(true);
      return;
    }
    // stale-while-revalidate: paint the last result for this query instantly
    const cached = feedCache.get(cacheKey);
    if (cached.length) setPins(cached);
    else if (sameBase) {
      // only HD or shape changed: the tiles on screen are filtered at once, new ones join
    } else {
      // keep the old tiles, dimmed, until the first new ones replace them
      replaceNext.current = true;
      setStale(true);
    }
    setPage(1);
    setDone(false);
    setSettled(false);
    setRelated([]);
    setBusy(!cached.length);
    // board posts lead the home feed, but never hold it up: if the boards are slow,
    // the open web paints first and board posts join at the end when they come
    const chan = q || fk ? Promise.resolve<Pin[]>([]) : allCatalogs().then((ts) => ts.flatMap((t) => postPins(t).slice(0, 1)).slice(0, 12)).catch(() => [] as Pin[]);
    const chanSoon = Promise.race([chan, new Promise<null>((r) => setTimeout(() => r(null), 400))]);
    let chanShown = false;
    const withChan = async (s: Pin[]) => {
      const c = (await chanSoon)?.filter((p) => video || p.media !== 'video');
      if (c) chanShown = true;
      return [...(c ?? []), ...s];
    };
    // the index half paints at once (~0.1 s); live sources' pictures join at the end when they arrive
    const steps = similar || cached.length
      ? searchPage(query, 1, mature, showAi, filters)
      : searchInSteps(query, 1, mature, showAi, filters, (first) => {
          void withChan(first.pins).then((fresh) => {
            if (g !== gen.current) return;
            addPins(fresh);
            setBusy(false);
          });
        });
    steps
      .then(async ({ pins: s, related: rel, origin: o }) => {
        const fresh = await withChan(s);
        if (g !== gen.current) return;
        setRelated(q && !similar && !TOPICS.includes(q) ? rel : []);
        if (similar) setOrigin(o);
        addPins(fresh);
        if (!s.length) setDone(true);
        feedCache.put(cacheKey, fresh);
      })
      .catch(() => g === gen.current && !cached.length && setError('The feed is unreachable right now.'))
      .finally(() => {
        if (g !== gen.current) return;
        // nothing new came: don't leave the old query's tiles standing in for it
        if (replaceNext.current) {
          replaceNext.current = false;
          setPins([]);
        }
        setStale(false);
        setBusy(false);
        setSettled(true);
      });
    void chan.then((c) => {
      // arrived after the first page was painted: append, don't shove the grid down
      setTimeout(() => g === gen.current && !chanShown && c.length && addPins(c), 0);
    });
  }, [query, q, mature, showAi, sk, retryKey]); // eslint-disable-line react-hooks/exhaustive-deps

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
    if (topic !== query) void searchPage(topic, 1, mature, showAi, filters, true).catch(() => {});
  };

  // remember this feed for back / forward
  useEffect(() => {
    if (pins.length) keepSnap(cacheKey, { pins, page, done, related, origin });
  }, [pins, page, done, related, origin, cacheKey]);

  const more = useCallback(() => {
    if (busy || done || !settled || page >= MAX_PAGES) return;
    const g = gen.current;
    const next = page + 1;
    setBusy(true);
    setMoreFailed(false);
    // the next page's index half joins at once; its live pictures follow
    searchInSteps(query, next, mature, showAi, filters, (first) => g === gen.current && addPins(first.pins))
      .then(({ pins: s }) => {
        if (g !== gen.current) return;
        if (!s.length) setDone(true);
        addPins(s);
        setPage(next);
      })
      .catch(() => g === gen.current && setMoreFailed(true))
      .finally(() => g === gen.current && setBusy(false));
  }, [busy, done, settled, page, query, mature, showAi, sk]); // eslint-disable-line react-hooks/exhaustive-deps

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
  const end = done || page >= MAX_PAGES;
  /** old tiles standing in while the new query loads */
  const dim = stale && pins.length > 0;
  // the page has a title row (a search): the filters button sits there; otherwise at the end of the topics
  const titled = !!similar || (!!q && !TOPICS.includes(q));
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
          <a className={`chip${!q ? ' on' : ''}`} href={href.feed()} onPointerDown={goTo(HOME_TOPIC)} onClick={leave}>
            For you
          </a>
          {TOPICS.map((t) => (
            <a key={t} className={`chip${q === t ? ' on' : ''}`} href={href.feed(t)} onPointerDown={goTo(t)} onClick={leave}>
              {t}
            </a>
          ))}
        </ScrollRow>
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
        ) : q && !TOPICS.includes(q) ? (
          <h1 className="title">{q}</h1>
        ) : (
          <span />
        )}
        {titled && filtersToggle}
        <ScrollRow className="filter-row scroll" label="Filters">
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
          In the search: <kbd>-spider</kbd> leaves a word out, <kbd>"art deco"</kbd> keeps a phrase together.
        </p>
      </div>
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
      {!busy && !error && pins.length === 0 && <Empty title={q ? `Nothing for “${q}” yet. Try fewer words, or a related one.` : 'Nothing found.'} />}
      {dim && <div className="feed-progress" role="progressbar" aria-label="Loading" />}
      <div className={dim ? 'stale' : undefined}>
      <Masonry
        items={shown}
        aspect={pinAspect}
        keyOf={pinKey}
        render={(p, i) => <Tile key={p.id} pin={p} index={i} onOpen={openPin} dedupe={dedupe} onGone={hide} />}
      />
      </div>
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

/* =============================== Boards =============================== */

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

  return (
    <>
      <ScrollRow className="chips scroll" label="Boards">
        <a className={`chip${!board ? ' on' : ''}`} href={href.boards()}>
          All
        </a>
        <a className="chip" href={href.canvases()}>
          <PenTool size={13} /> Canvases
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
      {threads && threads.length > 0 && (
        <Masonry
          items={threads}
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
  const f = t.files[0];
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
        <button
          className="btn"
          onClick={() => void import('./canvasPage').then((m) => m.openThreadCanvas(board, id, pins.filter((p) => !/spoiler/.test(p.thumb)).map(m.pinImage)))}
          title="A shared canvas for this thread: anyone here can arrange, draw and annotate"
        >
          <PenTool size={15} /> Canvas
        </button>
      </div>
      {posts.map((p) => {
        const start = pinIndex;
        pinIndex += p.files.length;
        return <Post key={p.postId} p={p} isOp={p === op} onImage={(i) => open(start + i)} admin={isAdmin} onModerated={() => void refresh()} />;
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
    </div>
  );
}

function Post({ p, isOp, onImage, admin, onModerated }: { p: ChanPost; isOp: boolean; onImage: (i: number) => void; admin?: boolean; onModerated?: () => void }) {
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
      {p.files.length > 0 && (
        <div className={`files n${Math.min(p.files.length, 4)}`}>
          {p.files.map((f, i) => {
            // a lone image is shown large: use the original when it's light enough
            const big = p.files.length === 1 && isImage(f) && !f.spoiler && (f.size ?? Infinity) < 3_000_000;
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
              document.getElementById(`p${m[1]}`)!.scrollIntoView({ behavior: 'smooth', block: 'center' });
            }
          }}
        />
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
  const addFiles = (more: File[]) => setFiles((cur) => [...cur, ...more.filter((f) => /^(image|video)\//.test(f.type))].slice(0, 4));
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
  const [previews, setPreviews] = useState<{ url: string; video: boolean }[]>([]);
  useEffect(() => {
    const list = files.map((f) => ({ url: URL.createObjectURL(f), video: f.type.startsWith('video/') }));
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
        placeholder={newThread ? 'What is this about? (paste or drop images)' : 'Reply… (paste or drop images)'}
        value={message}
        onChange={(e) => setMessage(e.target.value)}
        rows={newThread ? 5 : 3}
        onKeyDown={(e) => (e.metaKey || e.ctrlKey) && e.key === 'Enter' && (e.currentTarget.form as HTMLFormElement).requestSubmit()}
      />
      {previews.length > 0 && (
        <div className="previews">
          {previews.map((p, i) => (
            <div key={p.url} className="preview">
              {p.video ? <video src={p.url} muted playsInline preload="metadata" /> : <img src={p.url} alt="" />}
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
          <ImagePlus size={16} /> Image
        </button>
        <input
          ref={fileRef}
          type="file"
          accept="image/*,video/*"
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

export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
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
      <div className="modal" role="dialog" aria-modal="true" aria-label={title} ref={ref}>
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
