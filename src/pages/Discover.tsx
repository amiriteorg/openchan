import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import {
  ArrowRight,
  ArrowUpRight,
  ChevronDown,
  CornerDownLeft,
  Database,
  RefreshCw,
  Search,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import type {
  ChannelCategory,
  ColorFamily,
  SearchResponse,
  SourceStat,
  WebImage,
  WebSourceId,
} from '../types';
import { FitToggle } from '../components/FitToggle';
import { ImageTile, clampAspect } from '../components/ImageTile';
import { Masonry } from '../components/Masonry';
import { RatingToggle } from '../components/Rating';
import { Spinner } from '../components/primitives';
import { searchImages } from '../lib/api';
import { CHANNEL_CATEGORIES } from '../lib/channels';
import { FAMILIES, insightFor, useAnalysisVersion } from '../lib/colors';
import { imagePixels, imageSrc } from '../lib/image';
import { discoverHash, navigate } from '../lib/router';
import { SOURCE_META, SOURCE_ORDER } from '../lib/sources';
import { useWorkspace } from '../lib/store';
import { DISCOVER_SORTS, MOOD_PACKS, QUICK_TAGS, type DiscoverSort, type MoodPack } from '../lib/tags';
import { useUI } from '../lib/ui-context';
import { cx, hashString } from '../lib/utils';

type Orientation = 'all' | 'landscape' | 'portrait' | 'square';

const SIZE_FILTERS: { id: 'all' | number; label: string; hint: string }[] = [
  { id: 'all', label: 'Any size', hint: 'No resolution filter' },
  { id: 800, label: '≥ 800 px', hint: 'Long edge at least 800 px' },
  { id: 1200, label: '≥ 1200 px', hint: 'Long edge at least 1200 px' },
  { id: 1920, label: '≥ 1920 px', hint: 'Full HD or better (long edge ≥ 1920 px)' },
  { id: 2560, label: '≥ 2560 px', hint: '2K+ or better (long edge ≥ 2560 px)' },
];

const HERO_QUERY = 'bauhaus';

/* ------------------------------------------------------------------ */
/* Search bar                                                          */
/* ------------------------------------------------------------------ */

function SearchBar({
  value,
  onChange,
  onSubmit,
  recent,
  size = 'md',
  autoFocus = false,
}: {
  value: string;
  onChange: (v: string) => void;
  onSubmit: (q: string) => void;
  recent: string[];
  size?: 'md' | 'lg';
  autoFocus?: boolean;
}) {
  const [focused, setFocused] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      e.preventDefault();
      inputRef.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    if (!focused) return;
    const onDown = (e: MouseEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setFocused(false);
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [focused]);

  const suggestions = useMemo(() => {
    const q = value.trim().toLowerCase();
    const pool = [...recent, ...QUICK_TAGS];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of pool) {
      const key = item.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      if (!q || key.includes(q)) out.push(item);
      if (out.length >= 6) break;
    }
    return out;
  }, [recent, value]);

  const submit = (e?: FormEvent) => {
    e?.preventDefault();
    const q = value.trim();
    if (!q) {
      inputRef.current?.focus();
      return;
    }
    setFocused(false);
    inputRef.current?.blur();
    onSubmit(q);
  };

  return (
    <div ref={wrapRef} className="relative w-full">
      <form
        onSubmit={submit}
        className={cx(
          'group flex w-full items-center gap-3 rounded-2xl border bg-ink/[0.045] transition duration-200',
          size === 'lg' ? 'h-14 rounded-[18px] pl-5 pr-2' : 'h-12 pl-4 pr-1.5',
          focused
            ? 'border-[#ff5a2c]/60 bg-ink/[0.07] shadow-[0_0_0_4px_rgba(255,90,44,0.08)]'
            : 'border-ink/10 hover:border-ink/20',
        )}
      >
        <Search className={cx('shrink-0 text-ink/35', size === 'lg' ? 'h-5 w-5' : 'h-[18px] w-[18px]')} />
        <input
          ref={inputRef}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onFocus={() => setFocused(true)}
          autoFocus={autoFocus}
          placeholder="Search the open web — brutalist, botanical, nebula…"
          className={cx(
            'min-w-0 flex-1 bg-transparent text-ink placeholder:text-ink/30 outline-none',
            size === 'lg' ? 'text-[16px]' : 'text-[15px]',
          )}
          aria-label="Search images"
          spellCheck={false}
          autoComplete="off"
        />
        {value && (
          <button
            type="button"
            onClick={() => {
              onChange('');
              inputRef.current?.focus();
            }}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-ink/35 transition hover:bg-ink/10 hover:text-ink/80"
            aria-label="Clear search"
          >
            <X className="h-4 w-4" />
          </button>
        )}
        {!focused && !value && (
          <kbd className="mr-1 hidden h-6 w-6 shrink-0 items-center justify-center rounded-md border border-ink/10 bg-ink/[0.04] font-mono text-[11px] text-ink/35 sm:flex">
            /
          </kbd>
        )}
        <button
          type="submit"
          className={cx(
            'flex shrink-0 items-center justify-center gap-1.5 rounded-xl bg-[#ff5a2c] font-semibold text-[#180b05] transition hover:bg-[#ff6f45] active:scale-95',
            size === 'lg' ? 'h-10 px-4 text-sm' : 'h-9 w-9',
          )}
          aria-label="Search"
        >
          {size === 'lg' ? (
            <>
              Search
              <ArrowRight className="h-4 w-4" />
            </>
          ) : (
            <ArrowRight className="h-4 w-4" />
          )}
        </button>
      </form>

      {focused && suggestions.length > 0 && (
        <div className="absolute inset-x-0 top-[calc(100%+8px)] z-50 overflow-hidden rounded-2xl border border-ink/10 bg-[#fdfcf9]/97 p-1.5 shadow-[0_30px_70px_-20px_rgba(20,19,17,0.22)] backdrop-blur-xl animate-pop">
          <p className="px-3 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-[0.16em] text-ink/35">
            {value.trim() ? 'Suggestions' : recent.length ? 'Recent & suggested' : 'Try a starting point'}
          </p>
          {suggestions.map((s) => (
            <button
              key={s}
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                onChange(s);
                setFocused(false);
                inputRef.current?.blur();
                onSubmit(s);
              }}
              className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-sm text-ink/75 transition hover:bg-ink/[0.06] hover:text-ink"
            >
              <Search className="h-3.5 w-3.5 text-ink/30" />
              <span className="flex-1 truncate">{s}</span>
              <CornerDownLeft className="h-3.5 w-3.5 text-ink/25" />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Mood pack art                                                       */
/* ------------------------------------------------------------------ */

function PackMotif({ motif }: { motif: MoodPack['motif'] }) {
  const base = 'pointer-events-none absolute inset-0 overflow-hidden';
  switch (motif) {
    case 'arch':
      return (
        <div className={base}>
          <div className="absolute -bottom-16 -right-10 h-[78%] w-[58%] rounded-t-full bg-white/15" />
          <div className="absolute -bottom-16 -right-2 h-[58%] w-[42%] rounded-t-full bg-black/20" />
          <div className="absolute bottom-[30%] left-7 h-px w-14 bg-white/25" />
          <div className="absolute bottom-[34%] left-7 h-px w-8 bg-white/15" />
        </div>
      );
    case 'swiss':
      return (
        <div className={base}>
          <div className="absolute -right-8 -top-2 h-28 w-28 rounded-full bg-[#e2352b]" />
          <div className="absolute left-5 top-[52px] h-2.5 w-16 bg-[#16161a]" />
          <div className="absolute left-5 top-[62px] h-1 w-10 bg-[#16161a]/60" />
          <div className="absolute bottom-5 right-5 h-3 w-3 bg-[#16161a]" />
        </div>
      );
    case 'bauhaus':
      return (
        <div className={base}>
          <div className="absolute right-4 top-[104px] h-32 w-32 rounded-full border-[13px] border-white/90" />
          <div className="absolute left-5 top-[92px] h-9 w-9 rotate-12 bg-[#15130f]/85" />
          <div className="absolute left-5 top-[144px] h-1.5 w-12 bg-white/85" />
        </div>
      );
    case 'leaf':
      return (
        <div className={base}>
          <div className="absolute -right-14 -top-14 h-56 w-56 rounded-full border border-white/15" />
          <div className="absolute -right-6 top-6 h-56 w-56 rounded-full border border-white/10" />
          <svg viewBox="0 0 120 160" className="absolute -bottom-4 right-4 h-[72%] w-auto opacity-40" fill="none">
            <path d="M60 155 C60 95 30 55 12 18 C64 22 105 58 102 116 C100 138 84 150 60 155 Z" fill="currentColor" fillOpacity="0.35" stroke="currentColor" strokeWidth="2" />
            <path d="M60 152 C58 110 52 70 28 34" stroke="currentColor" strokeWidth="2" />
          </svg>
        </div>
      );
    case 'stars':
      return (
        <div className={base}>
          <div className="absolute right-8 top-8 h-40 w-40 rounded-full border border-white/15" />
          <div className="absolute right-16 top-16 h-24 w-24 rounded-full border border-white/10" />
          {[
            [14, 18],
            [32, 42],
            [58, 14],
            [72, 36],
            [46, 64],
            [84, 62],
            [22, 76],
            [64, 84],
          ].map(([x, y], i) => (
            <span
              key={i}
              className="absolute rounded-full bg-white/70"
              style={{ left: `${x}%`, top: `${y}%`, width: i % 3 === 0 ? 3 : 2, height: i % 3 === 0 ? 3 : 2 }}
            />
          ))}
        </div>
      );
    case 'noir':
      return (
        <div className={base}>
          <div
            className="absolute -right-10 top-0 h-full w-[62%] opacity-45"
            style={{ background: 'linear-gradient(115deg, transparent 20%, rgba(255,245,220,0.32) 45%, transparent 62%)' }}
          />
          <div className="absolute bottom-6 right-6 h-20 w-20 rounded-full border border-white/15" />
          <div className="absolute left-6 top-8 h-px w-14 bg-white/30" />
        </div>
      );
    case 'wave':
      return (
        <div className={base}>
          <div className="absolute -right-7 top-[44px] h-24 w-24 rounded-full border-[5px] border-[#2b5074]/35" />
          <div className="absolute right-5 top-[52px] h-8 w-8 rounded-full bg-[#e5664f]/90" />
          <div className="absolute right-0 top-[92px] h-10 w-20 rounded-t-full border-t-[3px] border-[#2b5074]/45" />
          <div className="absolute right-4 top-[102px] h-7 w-12 rounded-t-full border-t-[2px] border-[#2b5074]/30" />
        </div>
      );
    case 'acid':
      return (
        <div className={base}>
          <div className="absolute -right-10 top-1/2 h-44 w-44 -translate-y-1/2 rounded-full border-[10px] border-white/25" />
          <div className="absolute -right-2 top-1/2 h-28 w-28 -translate-y-1/2 rounded-full border-[8px] border-white/30" />
          <div className="absolute left-6 top-[72px] h-9 w-9 rotate-45 rounded-lg bg-[#ffe14d]/85" />
        </div>
      );
    case 'type':
      return (
        <div className={base}>
          <span className="absolute -bottom-10 -right-2 font-serif text-[190px] leading-none text-[#17150f]/[0.08]">
            Aa
          </span>
          <div className="absolute left-6 top-8 h-px w-20 bg-black/25" />
        </div>
      );
    case 'still':
      return (
        <div className={base}>
          <div className="absolute right-8 top-8 h-28 w-28 rounded-full bg-[#e8b66b]/25 blur-xl" />
          <div className="absolute -bottom-8 right-3 h-32 w-32 rounded-t-full bg-[#0c0906]/55" />
          <div className="absolute bottom-6 left-0 right-0 h-px bg-white/15" />
        </div>
      );
    case 'eye':
      return (
        <div className={base}>
          <div className="absolute -right-8 -top-8 h-44 w-44 rounded-full border border-current opacity-[0.12]" />
          <div className="absolute right-2 top-7 flex h-[104px] w-[104px] items-center justify-center rounded-full border-2 border-current opacity-25">
            <div className="flex h-16 w-16 items-center justify-center rounded-full border border-current">
              <div className="h-6 w-6 rounded-full bg-current opacity-70" />
            </div>
          </div>
        </div>
      );
    case 'snapshot':
      return (
        <div className={base}>
          <div className="absolute right-7 top-6 h-24 w-20 -rotate-6 rounded-[3px] border border-current/25 bg-white/30 p-1.5 shadow-sm">
            <div className="h-14 w-full rounded-[2px] bg-current/20" />
          </div>
          <div className="absolute right-12 top-[62px] h-24 w-20 rotate-6 rounded-[3px] border border-current/25 bg-white/40 p-1.5 shadow-sm">
            <div className="h-14 w-full rounded-[2px] bg-current/20" />
          </div>
        </div>
      );
    default:
      return null;
  }
}

function PackCard({ pack, className }: { pack: MoodPack; className?: string }) {
  return (
    <button
      type="button"
      onClick={() => navigate(discoverHash(pack.query))}
      className={cx(
        'grain group relative flex flex-col justify-between overflow-hidden rounded-[20px] border border-ink/10 p-5 text-left shadow-[0_16px_40px_-24px_rgba(20,19,17,0.22)] transition duration-300 hover:-translate-y-1 hover:border-ink/25 hover:shadow-[0_30px_60px_-24px_rgba(20,19,17,0.22)]',
        className,
      )}
      style={{ background: pack.background, color: pack.ink }}
    >
      <PackMotif motif={pack.motif} />
      <div className="relative z-10 flex items-start justify-between gap-2">
        <span className="font-mono text-[10px] font-medium uppercase tracking-[0.16em] opacity-70">
          {pack.eyebrow}
        </span>
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-current/20 bg-black/10 opacity-70 transition duration-300 group-hover:rotate-45 group-hover:opacity-100">
          <ArrowUpRight className="h-3.5 w-3.5" />
        </span>
      </div>
      <div className="relative z-10">
        <h3 className="font-serif text-[34px] leading-[0.95] tracking-[-0.01em]">
          {pack.title}
          {pack.titleItalic && (
            <>
              {' '}
              <em className="font-normal italic opacity-90">{pack.titleItalic}</em>
            </>
          )}
        </h3>
        <p className="mt-2 hidden max-w-[280px] text-[13px] leading-snug opacity-75 sm:block">
          {pack.blurb}
        </p>
      </div>
    </button>
  );
}

/* ------------------------------------------------------------------ */
/* Live hero mosaic                                                    */
/* ------------------------------------------------------------------ */

const HERO_TILES = [
  ['flex-[1.35]', 0],
  ['flex-[1]', 1],
  ['flex-[1]', 2],
  ['flex-[1.35]', 3],
  ['flex-[1]', 4],
  ['flex-[1.25]', 5],
] as const;

function HeroOpenChan() {
  const [items, setItems] = useState<WebImage[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    searchImages(HERO_QUERY, 1)
      .then((res) => {
        if (cancelled) return;
        const picks = res.results.filter((r) => r.thumbUrl).slice(0, 6);
        setItems(picks);
        if (!picks.length) setFailed(true);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const columns: WebImage[][] = [[], [], []];
  (items ?? []).forEach((it, i) => columns[i % 3].push(it));

  return (
    <button
      type="button"
      onClick={() => navigate(discoverHash(HERO_QUERY))}
      className="group relative block w-full text-left"
      aria-label="Browse the live bauhaus search"
    >
      <div className="absolute -inset-4 -z-10 rounded-[36px] bg-[radial-gradient(closest-side,rgba(255,90,44,0.16),transparent)] blur-2xl" />
      <div className="relative rounded-[26px] border border-ink/10 bg-[#fdfcf9] p-2.5 shadow-[0_40px_90px_-30px_rgba(20,19,17,0.22)] transition duration-500 group-hover:border-ink/20">
        <div className="grid h-[300px] grid-cols-3 gap-2.5 sm:h-[420px] xl:h-[470px]">
          {failed ? (
            <div className="col-span-3 flex flex-col items-center justify-center gap-2 rounded-[18px] border border-dashed border-ink/10 bg-[radial-gradient(circle_at_30%_20%,#2a211c,#131316_65%)] text-center">
              <span className="font-serif text-3xl text-ink/75">A world of images</span>
              <span className="text-xs text-ink/40">Search eight open archives at once</span>
            </div>
          ) : (
            columns.map((col, ci) => (
              <div
                key={ci}
                className={cx('flex min-h-0 min-w-0 flex-col gap-2.5', ci === 1 && 'pt-6')}
              >
                {col.length === 0
                  ? [0, 1].map((k) => (
                      <div
                        key={k}
                        className={cx('shimmer rounded-[16px]', k === 0 ? 'flex-[1.3]' : 'flex-1')}
                      />
                    ))
                  : col.map((img, ri) => {
                      const flex = HERO_TILES[(ci + ri * 3) % HERO_TILES.length][0];
                      return (
                        <div
                          key={img.id}
                          className={cx(
                            'relative min-h-0 min-w-0 overflow-hidden rounded-[16px] bg-[#efebe3]',
                            flex,
                          )}
                        >
                          <img
                            src={imageSrc(img, 'thumb')}
                            alt={img.title}
                            loading="eager"
                            draggable={false}
                            className="h-full w-full object-cover transition duration-700 group-hover:scale-[1.03]"
                          />
                          <div className="absolute inset-0 bg-gradient-to-t from-black/75 via-transparent to-transparent opacity-0 transition duration-300 group-hover:opacity-100" />
                          <div className="absolute inset-x-0 bottom-0 translate-y-1 p-2.5 opacity-0 transition duration-300 group-hover:translate-y-0 group-hover:opacity-100">
                            <p className="line-clamp-1 text-[11px] font-medium text-white/95">
                              {img.title}
                            </p>
                            <p className="font-mono text-[9px] uppercase tracking-[0.12em] text-white/65">
                              {SOURCE_META[img.source as WebSourceId]?.short ?? img.sourceName}
                            </p>
                          </div>
                        </div>
                      );
                    })}
              </div>
            ))
          )}
        </div>
        <div className="pointer-events-none absolute bottom-5 left-5 flex items-center gap-2 rounded-full border border-ink/15 bg-black/55 py-1.5 pl-2.5 pr-3 text-[11px] font-medium text-white/85 shadow-lg backdrop-blur-md">
          <span className="relative flex h-2 w-2">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[#5ee2a0] opacity-60" />
            <span className="relative inline-flex h-2 w-2 rounded-full bg-[#5ee2a0]" />
          </span>
          Live mosaic · “{HERO_QUERY}” across open sources
        </div>
      </div>
    </button>
  );
}

/* ------------------------------------------------------------------ */
/* Results skeleton                                                    */
/* ------------------------------------------------------------------ */

const SKELETON_HEIGHTS = [280, 340, 240, 320, 260, 360, 230, 300, 350, 250, 330, 270];

function SkeletonFeed() {
  return (
    <div className="columns-2 gap-3.5 sm:columns-3 lg:columns-4 2xl:columns-5">
      {SKELETON_HEIGHTS.map((h, i) => (
        <div
          key={i}
          className="shimmer mb-3.5 w-full break-inside-avoid rounded-[14px]"
          style={{ height: h }}
        />
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Discover page                                                       */
/* ------------------------------------------------------------------ */

export function DiscoverPage({ query }: { query?: string }) {
  const workspace = useWorkspace();
  const ui = useUI();
  const addRecentSearch = workspace.addRecentSearch;
  const recent = workspace.state.recentSearches;
  const mature = !!workspace.state.settings.matureEnabled;

  const [input, setInput] = useState(query ?? '');
  const [nonce, setNonce] = useState(0);
  const [results, setResults] = useState<WebImage[]>([]);
  const [sources, setSources] = useState<SourceStat[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [indexedCount, setIndexedCount] = useState(0);
  const [packCat, setPackCat] = useState<'all' | ChannelCategory>('all');

  const [sourceFilter, setSourceFilter] = useState<'all' | WebSourceId>('all');
  const [orientation, setOrientation] = useState<Orientation>('all');
  const [family, setFamily] = useState<'all' | ColorFamily>('all');
  const [sizeFilter, setSizeFilter] = useState<'all' | number>('all');
  const [sort, setSort] = useState<DiscoverSort>('relevance');
  const [showFilters, setShowFilters] = useState(false);

  const analysisVersion = useAnalysisVersion();
  const queryRef = useRef(query);
  queryRef.current = query;
  const loadingMoreRef = useRef(false);
  const sentinelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setInput(query ?? '');
  }, [query]);

  useEffect(() => {
    if (!query) {
      setResults([]);
      setSources([]);
      setIndexedCount(0);
      setLoading(false);
      setError(null);
      setHasMore(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    setResults([]);
    setSources([]);
    setIndexedCount(0);
    setPage(1);
    setHasMore(false);
    setSourceFilter('all');
    setOrientation('all');
    setFamily('all');
    setSizeFilter('all');
    setSort('relevance');
    searchImages(query, 1, { mature })
      .then((res: SearchResponse) => {
        if (cancelled) return;
        setResults(res.results);
        setSources(res.sources);
        setIndexedCount(res.indexedCount ?? 0);
        setLoading(false);
        setHasMore(res.results.length > 0);
        addRecentSearch(query);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : 'Search failed');
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [query, nonce, mature, addRecentSearch]);

  const submitSearch = useCallback(
    (raw: string) => {
      const q = raw.trim().slice(0, 120);
      if (!q) return;
      if (q.toLowerCase() === (query ?? '').toLowerCase()) {
        setNonce((n) => n + 1);
      } else {
        navigate(discoverHash(q));
      }
    },
    [query],
  );

  const loadMore = useCallback(async () => {
    if (!query || loadingMoreRef.current || !hasMore || loading) return;
    const activeQuery = query;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    const nextPage = page + 1;
    try {
      const res = await searchImages(activeQuery, nextPage, { mature });
      if (queryRef.current !== activeQuery) return;
      setResults((prev) => {
        const seen = new Set(prev.map((r) => r.id));
        return [...prev, ...res.results.filter((r) => !seen.has(r.id))];
      });
      setPage(nextPage);
      setHasMore(res.results.length > 0 && nextPage < 16);
    } catch {
      if (queryRef.current === activeQuery) setHasMore(false);
    } finally {
      loadingMoreRef.current = false;
      setLoadingMore(false);
    }
  }, [hasMore, loading, mature, page, query]);

  // Endless feed: quietly pull the next page as the user nears the end.
  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || !query || !hasMore || loading || loadingMore) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) void loadMore();
      },
      { rootMargin: '900px 0px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [results.length, hasMore, loadMore, loading, loadingMore, query]);

  const filtered = useMemo(() => {
    void analysisVersion;
    const list = results.filter((r) => {
      if (sourceFilter !== 'all' && r.source !== sourceFilter) return false;
      const insight = insightFor(r);
      if (orientation !== 'all') {
        const a = insight.aspect;
        if (orientation === 'landscape' && !(a > 1.08)) return false;
        if (orientation === 'portrait' && !(a < 0.92)) return false;
        if (orientation === 'square' && (a < 0.92 || a > 1.08)) return false;
      }
      if (family !== 'all' && insight.family !== family) return false;
      if (sizeFilter !== 'all') {
        const w = Number(r.width) || 0;
        const h = Number(r.height) || 0;
        if (!w || !h || Math.max(w, h) < sizeFilter) return false;
      }
      return true;
    });
    if (sort === 'relevance') return list;
    const copy = [...list];
    if (sort === 'largest') {
      copy.sort((a, b) => imagePixels(b) - imagePixels(a));
    } else if (sort === 'color') {
      const order: ColorFamily[] = ['red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'pink', 'neutral'];
      copy.sort((a, b) => {
        const ia = insightFor(a);
        const ib = insightFor(b);
        const da = order.indexOf(ia.family);
        const db = order.indexOf(ib.family);
        if (da !== db) return da - db;
        if (ia.family === 'neutral') return ia.lightness - ib.lightness;
        return ia.hue - ib.hue || ia.lightness - ib.lightness;
      });
    } else if (sort === 'light') {
      copy.sort((a, b) => insightFor(b).lightness - insightFor(a).lightness);
    } else if (sort === 'random') {
      const seed = hashString(query ?? 'mosaic');
      copy.sort((a, b) => hashString(`${a.id}:${seed}`) - hashString(`${b.id}:${seed}`));
    }
    return copy;
  }, [analysisVersion, family, orientation, query, results, sizeFilter, sort, sourceFilter]);

  const activeFilterCount =
    (sourceFilter !== 'all' ? 1 : 0) +
    (orientation !== 'all' ? 1 : 0) +
    (family !== 'all' ? 1 : 0) +
    (sizeFilter !== 'all' ? 1 : 0) +
    (sort !== 'relevance' ? 1 : 0);
  const filtersActive = activeFilterCount > 0;
  const clearFilters = () => {
    setSourceFilter('all');
    setOrientation('all');
    setFamily('all');
    setSizeFilter('all');
    setSort('relevance');
  };

  const sourceChips = useMemo(() => {
    const map = new Map(sources.map((s) => [s.id, s]));
    return SOURCE_ORDER.map(
      (id) =>
        map.get(id) ?? {
          id,
          label: SOURCE_META[id].label,
          count: 0,
          ms: 0,
        },
    ).filter((s) => s.count > 0 || !!s.error);
  }, [sources]);

  const failedSources = sources.filter((s) => s.error);

  const packs = useMemo(
    () => (packCat === 'all' ? MOOD_PACKS : MOOD_PACKS.filter((p) => p.category === packCat)),
    [packCat],
  );
  const packCounts = useMemo(() => {
    const counts: Record<string, number> = { all: MOOD_PACKS.length };
    for (const p of MOOD_PACKS) counts[p.category] = (counts[p.category] ?? 0) + 1;
    return counts;
  }, []);

  const openTile = useCallback(
    (index: number) => {
      ui.openLightbox(filtered, index);
    },
    [filtered, ui],
  );

  const onHome = !query;

  const heroChips = useMemo(() => {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const c of [...recent.slice(0, 3), ...QUICK_TAGS.slice(0, 6)]) {
      const k = c.toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(c);
      if (out.length >= 7) break;
    }
    return out;
  }, [recent]);

  return (
    <div className="min-h-full">
      {/* Sticky search header — results only, so the home hero owns search */}
      {!onHome && (
        <div className="glass sticky top-0 z-40 border-b border-ink/[0.06]">
          <div className="mx-auto flex max-w-[1600px] items-center gap-2 px-4 py-3 sm:px-8">
            <div className="min-w-0 flex-1">
              <SearchBar
                value={input}
                onChange={setInput}
                onSubmit={submitSearch}
                recent={recent}
              />
            </div>
            <RatingToggle variant="chip" />
          </div>
        </div>
      )}

      {onHome ? (
        <div className="mx-auto max-w-[1600px] px-5 pb-20 sm:px-8">
          {/* Hero */}
          <section className="grid grid-cols-1 items-center gap-10 pb-14 pt-10 lg:grid-cols-[minmax(0,1.02fr)_minmax(0,0.98fr)] lg:gap-14 lg:pb-20 lg:pt-16">
            <div className="min-w-0 animate-rise">
              <p className="mb-5 flex items-center gap-2 font-mono text-[11px] font-medium uppercase tracking-[0.2em] text-[#d9532a]">
                <span className="h-1.5 w-1.5 rounded-full bg-[#ff5a2c]" />
                Visual research, without the algorithm
              </p>
              <h1 className="font-serif text-[46px] leading-[0.92] tracking-[-0.02em] text-[#141311] min-[400px]:text-[52px] sm:text-[68px] xl:text-[80px]">
                The visual internet,
                <br />
                <em className="italic text-[#141311]/90">sorted.</em>
              </h1>
              <p className="mt-5 max-w-[480px] text-[15px] leading-relaxed text-ink/55">
                Search 17 open archives, museums and feeds at once — then sort the keepers
                into moodboards, storyboards and imageboards. No algorithm, no account.
              </p>

              <div className="mt-7 flex max-w-[640px] items-center gap-2">
                <div className="min-w-0 flex-1">
                  <SearchBar
                    value={input}
                    onChange={setInput}
                    onSubmit={submitSearch}
                    recent={recent}
                    size="lg"
                  />
                </div>
                <RatingToggle variant="chip" />
              </div>

              <div className="mt-4 flex flex-wrap items-center gap-2">
                <span className="mr-1 font-mono text-[10px] uppercase tracking-[0.16em] text-ink/30">
                  Try
                </span>
                {heroChips.map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => submitSearch(c)}
                    className="rounded-full border border-ink/10 bg-ink/[0.03] px-3 py-1.5 text-xs text-ink/60 transition hover:border-[#ff5a2c]/50 hover:bg-[#ff5a2c]/10 hover:text-ink"
                  >
                    {c}
                  </button>
                ))}
              </div>

            </div>

            <div className="min-w-0 animate-rise [animation-delay:120ms]">
              <HeroOpenChan />
            </div>
          </section>

          {/* Mood packs */}
          <section className="border-t border-ink/[0.07] pt-12">
            <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
              <div>
                <p className="font-mono text-[11px] font-medium uppercase tracking-[0.2em] text-ink/35">
                  Start somewhere
                </p>
                <h2 className="mt-2 font-serif text-[34px] leading-none tracking-[-0.01em] text-[#141311] sm:text-[40px]">
                  {MOOD_PACKS.length} mood packs for <em className="italic">a blank page</em>
                </h2>
              </div>
              <p className="max-w-[300px] text-sm leading-relaxed text-ink/45">
                Twelve worlds, each one a ready-made live search across every source.
              </p>
            </div>

            <div className="no-scrollbar mb-5 flex items-center gap-1.5 overflow-x-auto pb-1">
              <button
                type="button"
                onClick={() => setPackCat('all')}
                className={cx(
                  'inline-flex shrink-0 items-center gap-2 rounded-full px-3.5 py-2 text-[13px] font-medium transition',
                  packCat === 'all'
                    ? 'bg-[#141311] text-[#f6f4ef]'
                    : 'border border-ink/10 text-ink/55 hover:border-ink/25 hover:text-ink',
                )}
              >
                All
                <span className={cx('font-mono text-[10px]', packCat === 'all' ? 'text-ink/45' : 'text-ink/30')}>
                  {packCounts.all}
                </span>
              </button>
              {CHANNEL_CATEGORIES.map((cat) => (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => setPackCat(cat.id)}
                  title={cat.blurb}
                  className={cx(
                    'inline-flex shrink-0 items-center gap-2 rounded-full px-3.5 py-2 text-[13px] font-medium transition',
                    packCat === cat.id
                      ? 'bg-[#141311] text-[#f6f4ef]'
                      : 'border border-ink/10 text-ink/55 hover:border-ink/25 hover:text-ink',
                  )}
                >
                  <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: cat.tint }} />
                  {cat.label}
                  <span className={cx('font-mono text-[10px]', packCat === cat.id ? 'text-ink/45' : 'text-ink/30')}>
                    {packCounts[cat.id] ?? 0}
                  </span>
                </button>
              ))}
            </div>

            <div className="grid auto-rows-[168px] grid-flow-dense grid-cols-2 gap-3.5 sm:auto-rows-[196px] lg:grid-cols-4 lg:gap-4">
              {packs.map((pack, i) => (
                <PackCard
                  key={pack.id}
                  pack={pack}
                  className={
                    i % 10 === 0
                      ? 'col-span-2 row-span-2'
                      : i % 10 === 2
                        ? 'row-span-2'
                        : i % 10 === 4 || i % 10 === 7
                          ? 'col-span-2'
                          : ''
                  }
                />
              ))}
            </div>
          </section>

          {/* Index teaser */}
          <section className="mt-14 overflow-hidden rounded-[24px] border border-ink/[0.08] bg-[linear-gradient(115deg,rgba(255,90,44,0.12),rgba(255,255,255,0.5)_45%,rgba(80,120,255,0.09))] bg-[#fdfcf9] p-6 sm:p-8">
            <div className="flex flex-wrap items-center justify-between gap-6">
              <div className="min-w-0 max-w-[660px]">
                <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.2em] text-[#d9532a]">
                  The crawler
                </p>
                <h2 className="mt-2 font-serif text-[32px] leading-none tracking-[-0.01em] text-[#141311] sm:text-[38px]">
                  Build your own index of the <em className="italic">open web</em>
                </h2>
                <p className="mt-3 text-sm leading-relaxed text-ink/50">
                  A polite crawler for any site — auto-tags 18+ content, stores metadata
                  locally and keeps every result searchable instantly.
                </p>
              </div>
              <button
                type="button"
                onClick={() => navigate('#/index')}
                className="inline-flex h-11 shrink-0 items-center gap-2 rounded-xl bg-[#ff5a2c] px-5 text-sm font-semibold text-[#180b05] transition hover:bg-[#ff6f45] active:scale-[0.98]"
              >
                <Database className="h-4 w-4" />
                Open the Index
              </button>
            </div>
          </section>
        </div>
      ) : (
        <div className="mx-auto max-w-[1600px] px-5 pb-24 pt-7 sm:px-8">
          {/* Results heading */}
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <div className="min-w-0">
              <h2 className="truncate font-serif text-[28px] leading-tight tracking-[-0.01em] text-[#141311] sm:text-[34px]">
                “{query}”
              </h2>
              <p className="mt-0.5 text-xs text-ink/40">
                {loading ? (
                  <span className="inline-flex items-center gap-1.5">
                    <Spinner className="h-3 w-3" /> Searching open sources…
                  </span>
                ) : error ? null : (
                  <>
                    {filtersActive
                      ? `${filtered.length} of ${results.length} shown`
                      : `${results.length} images`}
                    {indexedCount > 0 ? ` · ${indexedCount} local` : ''}
                    {mature ? (
                      <span className="ml-2 rounded-full border border-amber-500/35 bg-amber-400/15 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.08em] text-amber-800">
                        18+ on
                      </span>
                    ) : null}
                  </>
                )}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={() => setShowFilters((v) => !v)}
                aria-expanded={showFilters}
                className={cx(
                  'flex h-9 items-center gap-1.5 rounded-full border px-3.5 text-xs font-medium transition',
                  filtersActive || showFilters
                    ? 'border-[#ff5a2c]/50 bg-[#ff5a2c]/10 text-[#b8451f]'
                    : 'border-ink/10 text-ink/60 hover:border-ink/25 hover:text-ink',
                )}
              >
                <SlidersHorizontal className="h-3.5 w-3.5" />
                Filters
                {activeFilterCount > 0 ? ` · ${activeFilterCount}` : ''}
              </button>
              <button
                type="button"
                onClick={() => setNonce((n) => n + 1)}
                className="flex h-9 w-9 items-center justify-center rounded-full border border-ink/10 text-ink/50 transition hover:border-ink/25 hover:bg-ink/[0.05] hover:text-ink"
                title="Run this search again"
                aria-label="Refresh search"
              >
                <RefreshCw className={cx('h-3.5 w-3.5', loading && 'animate-spin')} />
              </button>
            </div>
          </div>

          {/* Filters — one collapsible panel on every screen so images lead */}
          {showFilters && (
            <div className="mt-4 animate-pop space-y-3 rounded-2xl border border-ink/[0.07] bg-[#fdfcf9] p-3.5 sm:p-4">
              {/* sources */}
              <div className="flex items-start gap-3">
                <span className="mt-1.5 hidden w-16 shrink-0 font-mono text-[10px] font-medium uppercase tracking-[0.16em] text-ink/30 sm:block">
                  Sources
                </span>
                <div className="no-scrollbar flex flex-1 items-center gap-1.5 overflow-x-auto pb-0.5">
                  <button
                    type="button"
                    onClick={() => setSourceFilter('all')}
                    className={cx(
                      'shrink-0 whitespace-nowrap rounded-full px-3 py-1.5 text-xs font-medium transition',
                      sourceFilter === 'all'
                        ? 'bg-[#141311] text-[#f6f4ef]'
                        : 'border border-ink/10 text-ink/55 hover:border-ink/25 hover:text-ink',
                    )}
                  >
                    All sources
                  </button>
                  {sourceChips.map((s) => {
                    const meta = SOURCE_META[s.id];
                    const has = s.count > 0;
                    const active = sourceFilter === s.id;
                    return (
                      <button
                        key={s.id}
                        type="button"
                        disabled={!has}
                        onClick={() => setSourceFilter(active ? 'all' : s.id)}
                        title={
                          s.error
                            ? `${meta.label}: ${s.error}`
                            : `${meta.label} — ${s.total ? `${s.total.toLocaleString()} total matches` : `${s.count} on this page`}`
                        }
                        className={cx(
                          'inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3 py-1.5 text-xs font-medium transition',
                          active
                            ? 'bg-[#141311] text-[#f6f4ef]'
                            : has
                              ? 'border border-ink/10 text-ink/60 hover:border-ink/25 hover:text-ink'
                              : 'cursor-default border border-ink/[0.05] text-ink/25',
                        )}
                      >
                        <span
                          className="h-1.5 w-1.5 rounded-full"
                          style={{ backgroundColor: has ? meta.tint : 'rgba(255,255,255,0.2)' }}
                        />
                        {meta.short}
                        <span className={cx('font-mono text-[10px]', active ? 'text-ink/50' : 'text-ink/30')}>
                          {s.error ? '—' : s.count}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="h-px bg-ink/[0.05]" />

              {/* orientation + colour + size */}
              <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
                <div className="flex items-center gap-2.5">
                  <span className="font-mono text-[10px] font-medium uppercase tracking-[0.16em] text-ink/30">
                    Shape
                  </span>
                  <div className="flex items-center gap-1">
                    {(
                      [
                        ['all', 'Any'],
                        ['landscape', 'Landscape'],
                        ['portrait', 'Portrait'],
                        ['square', 'Square'],
                      ] as [Orientation, string][]
                    ).map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => setOrientation(id)}
                        className={cx(
                          'rounded-lg px-2.5 py-1.5 text-xs font-medium transition',
                          orientation === id
                            ? 'bg-ink/[0.11] text-ink'
                            : 'text-ink/45 hover:bg-ink/[0.05] hover:text-ink/80',
                        )}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex items-center gap-2.5">
                  <span className="font-mono text-[10px] font-medium uppercase tracking-[0.16em] text-ink/30">
                    Colour
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setFamily('all')}
                      className={cx(
                        'rounded-lg px-2.5 py-1.5 text-xs font-medium transition',
                        family === 'all'
                          ? 'bg-ink/[0.11] text-ink'
                          : 'text-ink/45 hover:bg-ink/[0.05] hover:text-ink/80',
                      )}
                    >
                      Any
                    </button>
                    {FAMILIES.map((f) => (
                      <button
                        key={f.id}
                        type="button"
                        title={f.label}
                        aria-label={`Filter by ${f.label}`}
                        aria-pressed={family === f.id}
                        onClick={() => setFamily(family === f.id ? 'all' : f.id)}
                        className={cx(
                          'relative h-6 w-6 rounded-full transition duration-150 hover:scale-110',
                          family === f.id
                            ? 'ring-2 ring-ink ring-offset-2 ring-offset-[#f6f4ef]'
                            : family !== 'all' && 'opacity-45 hover:opacity-90',
                        )}
                        style={{ backgroundColor: f.color }}
                      />
                    ))}
                  </div>
                </div>

                <div className="flex items-center gap-2.5">
                  <span className="font-mono text-[10px] font-medium uppercase tracking-[0.16em] text-ink/30">
                    Size
                  </span>
                  <div className="relative">
                    <select
                      value={String(sizeFilter)}
                      onChange={(e) =>
                        setSizeFilter(e.target.value === 'all' ? 'all' : Number(e.target.value))
                      }
                      title="Minimum long-edge resolution"
                      className="h-8 cursor-pointer appearance-none rounded-lg border border-ink/10 bg-[#ffffff] pl-2.5 pr-7 text-xs font-medium text-ink/75 outline-none transition hover:border-ink/20 focus:border-[#ff5a2c]/60"
                      aria-label="Filter by minimum size"
                    >
                      {SIZE_FILTERS.map((s) => (
                        <option key={String(s.id)} value={String(s.id)} title={s.hint}>
                          {s.label}
                        </option>
                      ))}
                    </select>
                    <ChevronDown className="pointer-events-none absolute right-2 top-1/2 h-3 w-3 -translate-y-1/2 text-ink/40" />
                  </div>
                </div>
              </div>

              <div className="h-px bg-ink/[0.05]" />

              {/* sort + layout + clear */}
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                <div className="flex items-center gap-2.5">
                  <span className="font-mono text-[10px] font-medium uppercase tracking-[0.16em] text-ink/30">
                    Sort
                  </span>
                  <div className="relative">
                    <select
                      value={sort}
                      onChange={(e) => setSort(e.target.value as DiscoverSort)}
                      className="h-8 cursor-pointer appearance-none rounded-lg border border-ink/10 bg-[#ffffff] pl-2.5 pr-7 text-xs font-medium text-ink/75 outline-none transition hover:border-ink/20 focus:border-[#ff5a2c]/60"
                      aria-label="Sort results"
                    >
                      {DISCOVER_SORTS.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.label}
                        </option>
                      ))}
                    </select>
                    <ChevronDown className="pointer-events-none absolute right-2 top-1/2 h-3 w-3 -translate-y-1/2 text-ink/40" />
                  </div>
                </div>
                <FitToggle />
                {filtersActive && (
                  <button
                    type="button"
                    onClick={clearFilters}
                    className="ml-auto inline-flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs font-medium text-[#d9532a] transition hover:bg-[#ff5a2c]/10"
                  >
                    <X className="h-3.5 w-3.5" />
                    Clear filters
                    <span className="rounded-full bg-[#ff5a2c]/15 px-1.5 font-mono text-[10px]">
                      {activeFilterCount}
                    </span>
                  </button>
                )}
              </div>
            </div>
          )}

          {failedSources.length > 0 && !loading && !error && (
            <p className="mt-4 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-amber-700/80">
              <span className="inline-block h-1.5 w-1.5 rounded-full bg-amber-500" />
              Some sources sat this one out:
              {failedSources.map((s) => (
                <span key={s.id} className="text-amber-800/75">
                  {SOURCE_META[s.id].short} ({s.error})
                </span>
              ))}
              — results below are from the rest.
            </p>
          )}

          {/* Body */}
          <div className="mt-6">
            {loading ? (
              <SkeletonFeed />
            ) : error ? (
              <div className="flex flex-col items-center justify-center rounded-3xl border border-ink/10 bg-ink/[0.02] px-6 py-20 text-center">
                <p className="font-serif text-3xl text-[#141311]">Search hit a snag</p>
                <p className="mt-2 max-w-md text-sm text-ink/45">{error}</p>
                <button
                  type="button"
                  onClick={() => setNonce((n) => n + 1)}
                  className="mt-6 inline-flex h-10 items-center gap-2 rounded-xl bg-[#ff5a2c] px-4 text-sm font-semibold text-[#180b05] transition hover:bg-[#ff6f45]"
                >
                  <RefreshCw className="h-4 w-4" />
                  Try again
                </button>
              </div>
            ) : filtered.length === 0 ? (
              <div className="flex flex-col items-center justify-center rounded-3xl border border-ink/10 bg-ink/[0.02] px-6 py-20 text-center">
                <p className="font-serif text-3xl text-[#141311]">
                  {results.length === 0 ? 'Nothing surfaced for that one' : 'No images match those filters'}
                </p>
                <p className="mt-2 max-w-md text-sm text-ink/45">
                  {results.length === 0
                    ? 'Try a broader word, a single noun, or a different spelling — every source indexes things differently.'
                    : 'Loosen the shape, colour or size filter, or clear them to see everything again.'}
                </p>
                <div className="mt-6 flex flex-wrap justify-center gap-2">
                  {results.length === 0 ? (
                    QUICK_TAGS.slice(0, 4).map((q) => (
                      <button
                        key={q}
                        type="button"
                        onClick={() => submitSearch(q)}
                        className="rounded-full border border-ink/10 px-3 py-1.5 text-xs text-ink/65 transition hover:border-[#ff5a2c]/50 hover:text-ink"
                      >
                        {q}
                      </button>
                    ))
                  ) : (
                    <button
                      type="button"
                      onClick={clearFilters}
                      className="inline-flex h-10 items-center gap-2 rounded-xl bg-[#141311] px-4 text-sm font-semibold text-[#f6f4ef] transition hover:bg-[#e9e5dc]"
                    >
                      Clear filters
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <>
                <Masonry
                  items={filtered}
                  get={(image) => {
                    const insight = insightFor(image);
                    return { key: image.id, aspect: clampAspect(insight.aspect) };
                  }}
                  render={(image, index) => (
                    <ImageTile image={image} index={index} onOpen={openTile} />
                  )}
                  minColWidth={228}
                  gap={14}
                  maxCols={6}
                />

                <div ref={sentinelRef} aria-hidden className="h-px w-full" />
                <div className="mt-8 flex flex-col items-center gap-3 sm:mt-10">
                  {hasMore ? (
                    loadingMore ? (
                      <span className="inline-flex items-center gap-2 text-xs text-ink/45">
                        <Spinner className="h-4 w-4" />
                        Pulling more images…
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={loadMore}
                        className="inline-flex h-11 items-center gap-2 rounded-full border border-ink/12 bg-ink/[0.04] px-6 text-sm font-medium text-ink/80 transition hover:border-ink/25 hover:bg-ink/[0.08] hover:text-ink"
                      >
                        Load more images
                        <ArrowRight className="h-4 w-4" />
                      </button>
                    )
                  ) : (
                    <p className="text-xs text-ink/30">
                      {results.length > 0
                        ? 'End of this thread — try another word to wander further.'
                        : ''}
                    </p>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
