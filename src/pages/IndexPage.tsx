import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Check,
  ChevronDown,
  CircleStop,
  Database,
  Eraser,
  Play,
  Plus,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import type {
  ChannelCategory,
  IndexStatusResponse,
  IndexedImage,
} from '../types';
import { FitToggle } from '../components/FitToggle';
import { ImageTile, clampAspect } from '../components/ImageTile';
import { WebCrawlPanel } from '../components/WebCrawlPanel';
import { Masonry } from '../components/Masonry';
import { Spinner } from '../components/primitives';
import {
  clearIndex,
  fetchIndexStatus,
  searchIndex,
  startCrawl,
  stopCrawl,
} from '../lib/api';
import {
  CHANNELS,
  CHANNEL_CATEGORIES,
  categoryMeta,
  channelsByCategory,
} from '../lib/channels';
import { insightFor } from '../lib/colors';
import { discoverHash, navigate } from '../lib/router';
import { sourceShort, sourceTint } from '../lib/sources';
import { useWorkspace } from '../lib/store';
import { useUI } from '../lib/ui-context';
import { cx, relTime } from '../lib/utils';

function formatBytes(n: number): string {
  if (!n) return '0 KB';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function fmtTime(ts: number): string {
  try {
    return new Date(ts).toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch {
    return '';
  }
}

const LOG_TONE: Record<string, string> = {
  info: 'text-ink/55',
  ok: 'text-emerald-700',
  warn: 'text-amber-700',
  error: 'text-red-600',
};

type IndexOrientation = 'all' | 'landscape' | 'portrait' | 'square';
type IndexSort = 'relevance' | 'newest' | 'largest';

const INDEX_SIZES: { id: 'all' | number; label: string }[] = [
  { id: 'all', label: 'Any size' },
  { id: 800, label: '≥ 800 px' },
  { id: 1200, label: '≥ 1200 px' },
  { id: 1920, label: '≥ 1920 px' },
  { id: 2560, label: '≥ 2560 px' },
];

const INDEX_SHAPES: [IndexOrientation, string][] = [
  ['all', 'Any'],
  ['landscape', 'Landscape'],
  ['portrait', 'Portrait'],
  ['square', 'Square'],
];

const INDEX_SORTS: { id: IndexSort; label: string }[] = [
  { id: 'relevance', label: 'Relevance' },
  { id: 'newest', label: 'Newest first' },
  { id: 'largest', label: 'Largest first' },
];

export function IndexPage() {
  const workspace = useWorkspace();
  const ui = useUI();
  const mature = !!workspace.state.settings.matureEnabled;

  const [status, setStatus] = useState<IndexStatusResponse | null>(null);
  const [statusErr, setStatusErr] = useState<string | null>(null);
  const [selected, setSelected] = useState<string[]>(() => CHANNELS.map((c) => c.id));
  const [pages, setPages] = useState(1);
  const [customQueries, setCustomQueries] = useState('');
  const [matureCrawl, setMatureCrawl] = useState(false);
  const [starting, setStarting] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);

  const [idxQuery, setIdxQuery] = useState('');
  const [idxTag, setIdxTag] = useState<string | null>(null);
  const [idxSource, setIdxSource] = useState('all');
  const [idxOrientation, setIdxOrientation] = useState<IndexOrientation>('all');
  const [idxMinDim, setIdxMinDim] = useState<'all' | number>('all');
  const [idxSort, setIdxSort] = useState<IndexSort>('relevance');
  const [items, setItems] = useState<IndexedImage[]>([]);
  const [total, setTotal] = useState(0);
  const [browsing, setBrowsing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const logRef = useRef<HTMLDivElement>(null);

  const refreshStatus = useCallback(async () => {
    try {
      const st = await fetchIndexStatus();
      setStatus(st);
      setStatusErr(null);
    } catch (err) {
      setStatusErr(err instanceof Error ? err.message : 'Could not reach the index');
    }
  }, []);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  const running = status?.crawl.running ?? false;
  const webRunning = status?.webCrawl.running ?? false;
  const anyRunning = running || webRunning;

  useEffect(() => {
    if (!anyRunning) return;
    const id = window.setInterval(() => {
      void refreshStatus();
    }, 1000);
    return () => window.clearInterval(id);
  }, [anyRunning, refreshStatus]);

  // auto-scroll crawl log
  const logLen = status?.crawl.log.length ?? 0;
  useEffect(() => {
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [logLen, running]);

  const stats = status?.stats;
  const indexVersion = `${stats?.total ?? 0}:${stats?.lastIndexedAt ?? 0}`;

  // Browse the index (debounced server search)
  useEffect(() => {
    let alive = true;
    const t = window.setTimeout(async () => {
      setBrowsing(true);
      try {
        const res = await searchIndex({
          q: idxQuery.trim(),
          tag: idxTag ?? undefined,
          source: idxSource !== 'all' ? idxSource : undefined,
          orientation: idxOrientation !== 'all' ? idxOrientation : undefined,
          minDim: idxMinDim !== 'all' ? Number(idxMinDim) : undefined,
          sort: idxSort,
          mature,
          limit: 48,
          offset: 0,
        });
        if (!alive) return;
        setItems(res.items);
        setTotal(res.total);
      } catch {
        if (alive) {
          setItems([]);
          setTotal(0);
        }
      } finally {
        if (alive) setBrowsing(false);
      }
    }, 260);
    return () => {
      alive = false;
      window.clearTimeout(t);
    };
  }, [idxQuery, idxTag, idxSource, idxOrientation, idxMinDim, idxSort, mature, indexVersion]);

  const loadMore = async () => {
    if (loadingMore) return;
    setLoadingMore(true);
    try {
      const res = await searchIndex({
        q: idxQuery.trim(),
        tag: idxTag ?? undefined,
        source: idxSource !== 'all' ? idxSource : undefined,
        orientation: idxOrientation !== 'all' ? idxOrientation : undefined,
        minDim: idxMinDim !== 'all' ? Number(idxMinDim) : undefined,
        sort: idxSort,
        mature,
        limit: 48,
        offset: items.length,
      });
      setItems((prev) => {
        const seen = new Set(prev.map((i) => i.id));
        return [...prev, ...res.items.filter((i) => !seen.has(i.id))];
      });
      setTotal(res.total);
    } catch {
      // ignore
    } finally {
      setLoadingMore(false);
    }
  };

  const idxActiveCount =
    (idxTag ? 1 : 0) +
    (idxSource !== 'all' ? 1 : 0) +
    (idxOrientation !== 'all' ? 1 : 0) +
    (idxMinDim !== 'all' ? 1 : 0) +
    (idxSort !== 'relevance' ? 1 : 0);
  const clearIndexFilters = () => {
    setIdxQuery('');
    setIdxTag(null);
    setIdxSource('all');
    setIdxOrientation('all');
    setIdxMinDim('all');
    setIdxSort('relevance');
  };

  const grouped = useMemo(() => channelsByCategory(), []);

  const toggleChannel = (id: string) => {
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const toggleCategory = (cat: ChannelCategory) => {
    const ids = grouped[cat].map((c) => c.id);
    const allOn = ids.every((id) => selected.includes(id));
    setSelected((prev) =>
      allOn ? prev.filter((id) => !ids.includes(id)) : Array.from(new Set([...prev, ...ids])),
    );
  };

  const customList = customQueries
    .split(/[\n,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const jobCount = (selected.length + customList.length) * pages;

  const start = async () => {
    if (starting || running) return;
    if (!selected.length && !customList.length) {
      ui.toast('Pick at least one channel or add a custom query', { tone: 'error' });
      return;
    }
    setStarting(true);
    try {
      const res = await startCrawl({
        channels: selected,
        queries: customList,
        pages,
        mature: mature && matureCrawl,
      });
      setStatus(res.status);
      ui.toast(res.message || 'Crawl started', { tone: 'success' });
    } catch (err) {
      ui.toast(err instanceof Error ? err.message : 'Could not start the crawl', { tone: 'error' });
    } finally {
      setStarting(false);
    }
  };

  const stop = async () => {
    if (stopping) return;
    setStopping(true);
    try {
      const res = await stopCrawl();
      setStatus(res.status);
      ui.toast('Stopping after the current job…');
    } catch (err) {
      ui.toast(err instanceof Error ? err.message : 'Could not stop', { tone: 'error' });
    } finally {
      setStopping(false);
    }
  };

  const clear = async () => {
    if (clearing) return;
    setClearing(true);
    try {
      const res = await clearIndex();
      setStatus(res.status);
      setConfirmClear(false);
      setIdxTag(null);
      setIdxSource('all');
      ui.toast('Index cleared');
    } catch (err) {
      ui.toast(err instanceof Error ? err.message : 'Could not clear the index', { tone: 'error' });
    } finally {
      setClearing(false);
    }
  };

  const sourcesWithCounts = stats?.bySource ?? [];
  const maxSourceCount = Math.max(1, ...sourcesWithCounts.map((s) => s.count));

  return (
    <div className="mx-auto max-w-[1560px] px-5 pb-24 pt-9 sm:px-8">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-5">
        <div>
          <p className="font-mono text-[11px] font-medium uppercase tracking-[0.2em] text-[#dd5426]">
            The crawler
          </p>
          <h1 className="mt-2 font-serif text-[48px] leading-[0.95] tracking-[-0.02em] text-[#141311] sm:text-[58px]">
            Index the <em className="italic">open web.</em>
          </h1>
          <p className="mt-3 max-w-[620px] text-sm leading-relaxed text-ink/45">
            OpenChan walks every channel across every enabled source — and now crawls arbitrary
            websites and adult sites for images — politely, in parallel lanes per host. Normalized
            metadata lands in <code className="rounded bg-ink/[0.06] px-1.5 py-0.5 font-mono text-[11px] text-ink/65">data/index.json</code> on your machine. Search results
            already feed the index automatically; this is where you push it further, watch it
            run, and browse what it found.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => void refreshStatus()}
            title="Refresh status"
            aria-label="Refresh status"
            className="flex h-11 w-11 items-center justify-center rounded-xl border border-ink/10 bg-ink/[0.03] text-ink/55 transition hover:border-ink/25 hover:text-ink"
          >
            <RefreshCw className={cx('h-4 w-4', anyRunning && 'animate-spin')} />
          </button>
          {confirmClear ? (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => void clear()}
                disabled={clearing || anyRunning}
                className="inline-flex h-11 items-center gap-2 rounded-xl bg-red-500 px-4 text-sm font-semibold text-white transition hover:bg-red-600 disabled:opacity-40"
              >
                {clearing ? <Spinner className="h-4 w-4" /> : <Eraser className="h-4 w-4" />}
                Yes, clear {stats?.total ?? 0} items
              </button>
              <button
                type="button"
                onClick={() => setConfirmClear(false)}
                className="h-11 rounded-xl px-3 text-sm font-medium text-ink/55 transition hover:bg-ink/[0.05] hover:text-ink"
              >
                Cancel
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmClear(true)}
              disabled={!stats || stats.total === 0}
              className="inline-flex h-11 items-center gap-2 rounded-xl border border-ink/10 bg-ink/[0.03] px-4 text-sm font-medium text-ink/65 transition hover:border-red-500/40 hover:bg-red-500/10 hover:text-red-600 disabled:cursor-not-allowed disabled:opacity-35"
            >
              <Eraser className="h-4 w-4" />
              Clear index
            </button>
          )}
          {running ? (
            <button
              type="button"
              onClick={() => void stop()}
              disabled={stopping}
              className="inline-flex h-11 items-center gap-2 rounded-xl border border-red-400/35 bg-red-500/15 px-5 text-sm font-semibold text-red-700 transition hover:bg-red-500/20 disabled:opacity-50"
            >
              {stopping ? <Spinner className="h-4 w-4" /> : <CircleStop className="h-4 w-4" />}
              Stop crawl
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void start()}
              disabled={starting || !status || jobCount === 0}
              className="inline-flex h-11 items-center gap-2 rounded-xl bg-[#ff5a2c] px-5 text-sm font-semibold text-[#180b05] transition hover:bg-[#ff6f45] active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40"
            >
              {starting ? <Spinner className="h-4 w-4" /> : <Play className="h-4 w-4" />}
              Start crawl · {jobCount} {jobCount === 1 ? 'job' : 'jobs'}
            </button>
          )}
        </div>
      </div>

      {statusErr && !status && (
        <div className="mt-8 flex flex-col items-center justify-center rounded-3xl border border-ink/10 bg-ink/[0.02] px-6 py-16 text-center">
          <p className="font-serif text-3xl text-[#141311]">The index server isn’t answering</p>
          <p className="mt-2 text-sm text-ink/45">{statusErr}</p>
          <button
            type="button"
            onClick={() => void refreshStatus()}
            className="mt-5 inline-flex h-10 items-center gap-2 rounded-xl bg-[#ff5a2c] px-4 text-sm font-semibold text-[#180b05] transition hover:bg-[#ff6f45]"
          >
            <RefreshCw className="h-4 w-4" /> Try again
          </button>
        </div>
      )}

      {status && stats && (
        <>
          {/* Stats */}
          <div className="mt-8 grid grid-cols-2 gap-3 lg:grid-cols-5">
            <div className="rounded-2xl border border-ink/[0.07] bg-[linear-gradient(150deg,rgba(255,90,44,0.10),rgba(255,255,255,0.6))] p-4">
              <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-[#d9532a]">
                Images indexed
              </p>
              <p className="mt-2 font-serif text-[40px] leading-none text-[#141311]">
                {stats.total.toLocaleString()}
              </p>
              <p className="mt-2 text-[11px] text-ink/35">
                {stats.lastIndexedAt ? `last added ${relTime(stats.lastIndexedAt)}` : 'nothing yet — run a crawl'}
              </p>
            </div>
            <div className="rounded-2xl border border-ink/[0.07] bg-[#fdfcf9] p-4">
              <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-ink/35">
                Channels crawled
              </p>
              <p className="mt-2 font-serif text-[40px] leading-none text-[#141311]">
                {stats.channelsCrawled}
                <span className="text-[22px] text-ink/25"> / {CHANNELS.length}</span>
              </p>
              <p className="mt-2 text-[11px] text-ink/35">
                {stats.queries} {stats.queries === 1 ? 'query' : 'queries'} in memory
              </p>
            </div>
            <div className="rounded-2xl border border-ink/[0.07] bg-[#fdfcf9] p-4">
              <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-ink/35">
                Sources represented
              </p>
              <p className="mt-2 font-serif text-[40px] leading-none text-[#141311]">
                {stats.bySource.length}
              </p>
              <p className="mt-2 truncate text-[11px] text-ink/35">
                {stats.bySource
                  .slice(0, 2)
                  .map((s) => s.label)
                  .join(', ') || 'waiting for first crawl'}
              </p>
            </div>
            <div className="rounded-2xl border border-ink/[0.07] bg-[#fdfcf9] p-4">
              <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-ink/35">
                Mature-rated items
              </p>
              <p className="mt-2 font-serif text-[40px] leading-none text-[#141311]">
                {stats.mature}
              </p>
              <p className="mt-2 text-[11px] text-ink/35">
                {mature ? 'visible — 18+ mode is on' : 'hidden until 18+ mode is on'}
              </p>
            </div>
            <div className="rounded-2xl border border-ink/[0.07] bg-[#fdfcf9] p-4">
              <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-ink/35">
                Index on disk
              </p>
              <p className="mt-2 font-serif text-[40px] leading-none text-[#141311]">
                {formatBytes(stats.sizeBytes)}
              </p>
              <p className="mt-2 truncate font-mono text-[10px] text-ink/35">data/index.json</p>
            </div>
          </div>

          {/* Source distribution */}
          {stats.bySource.length > 0 && (
            <div className="mt-4 flex flex-wrap gap-x-5 gap-y-2.5 rounded-2xl border border-ink/[0.07] bg-ink/[0.02] px-4 py-3.5">
              <span className="flex items-center gap-2 font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-ink/30">
                <Activity className="h-3.5 w-3.5" /> By source
              </span>
              {stats.bySource.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => setIdxSource(idxSource === s.id ? 'all' : s.id)}
                  title={`Filter index by ${s.label}`}
                  className="group flex min-w-[130px] flex-1 basis-[150px] flex-col gap-1.5"
                >
                  <span className="flex items-center justify-between gap-2 text-[11px]">
                    <span className="inline-flex items-center gap-1.5 font-medium text-ink/65 group-hover:text-ink">
                      <span
                        className="h-1.5 w-1.5 rounded-full"
                        style={{ backgroundColor: sourceTint(s.id) }}
                      />
                      {sourceShort(s.id)}
                    </span>
                    <span className="font-mono text-[10px] text-ink/35">{s.count}</span>
                  </span>
                  <span className="h-1 overflow-hidden rounded-full bg-ink/[0.06]">
                    <span
                      className="block h-full rounded-full transition-all"
                      style={{
                        width: `${Math.max(4, (s.count / maxSourceCount) * 100)}%`,
                        backgroundColor: sourceTint(s.id),
                        opacity: idxSource === 'all' || idxSource === s.id ? 1 : 0.3,
                      }}
                    />
                  </span>
                </button>
              ))}
            </div>
          )}

          <WebCrawlPanel
            status={status.webCrawl}
            onStatus={setStatus}
            matureEnabled={mature}
            apiRunning={running}
          />

          <div className="mt-5 grid gap-5 xl:grid-cols-[408px_minmax(0,1fr)]">
            {/* Crawl console */}
            <div className="flex flex-col rounded-2xl border border-ink/[0.07] bg-ink/[0.02] p-4 sm:p-5">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.18em] text-ink/35">
                    Crawl plan
                  </p>
                  <h2 className="mt-1 font-serif text-[26px] leading-none text-[#141311]">
                    What should we index?
                  </h2>
                </div>
                {status.crawl.startedAt && (
                  <span
                    className={cx(
                      'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-mono text-[10px] font-semibold uppercase tracking-[0.12em]',
                      running
                        ? 'border-emerald-500/35 bg-emerald-400/15 text-emerald-700'
                        : 'border-ink/10 bg-ink/[0.03] text-ink/40',
                    )}
                  >
                    <span
                      className={cx(
                        'h-1.5 w-1.5 rounded-full',
                        running ? 'animate-pulse bg-emerald-500' : 'bg-ink/25',
                      )}
                    />
                    {running ? 'Crawling' : 'Idle'}
                  </span>
                )}
              </div>

              {/* Progress */}
              {(running || status.crawl.totalJobs > 0) && (
                <div className="mt-4 rounded-xl border border-ink/[0.07] bg-ink/[0.04] p-3.5">
                  <div className="flex items-center justify-between gap-3 text-[11px] text-ink/55">
                    <span className="font-mono">
                      {status.crawl.doneJobs} / {status.crawl.totalJobs} jobs
                    </span>
                    <span className="font-mono">
                      {status.crawl.found} found · <span className="text-emerald-700">+{status.crawl.added} new</span>
                      {status.crawl.errors > 0 && (
                        <span className="text-amber-700"> · {status.crawl.errors} skipped</span>
                      )}
                    </span>
                  </div>
                  <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-ink/[0.07]">
                    <div
                      className="h-full rounded-full bg-gradient-to-r from-[#ff5a2c] to-[#ffb36b] transition-[width] duration-500"
                      style={{
                        width: `${
                          status.crawl.totalJobs
                            ? Math.min(100, (status.crawl.doneJobs / status.crawl.totalJobs) * 100)
                            : 0
                        }%`,
                      }}
                    />
                  </div>
                  <p className="mt-2 truncate text-[11px] text-ink/40">
                    {running
                      ? status.crawl.current
                        ? `Crawling: ${status.crawl.current}`
                        : 'Warming up the next job…'
                      : status.crawl.finishedAt
                        ? `Last run finished ${relTime(status.crawl.finishedAt)}`
                        : ''}
                  </p>
                </div>
              )}

              {/* Channels */}
              <div className="mt-4 flex items-center justify-between">
                <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-ink/35">
                  Channels · {selected.length}/{CHANNELS.length} selected
                </p>
                <div className="flex items-center gap-2 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setSelected(CHANNELS.map((c) => c.id))}
                    className="text-ink/45 transition hover:text-ink"
                  >
                    Select all
                  </button>
                  <span className="text-ink/15">·</span>
                  <button
                    type="button"
                    onClick={() => setSelected([])}
                    className="text-ink/45 transition hover:text-ink"
                  >
                    None
                  </button>
                </div>
              </div>
              <div className="mt-2.5 space-y-3">
                {CHANNEL_CATEGORIES.map((cat) => {
                  const chs = grouped[cat.id];
                  const onCount = chs.filter((c) => selected.includes(c.id)).length;
                  return (
                    <div key={cat.id}>
                      <div className="flex items-center justify-between">
                        <button
                          type="button"
                          onClick={() => toggleCategory(cat.id)}
                          className="inline-flex items-center gap-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.14em] transition hover:opacity-80"
                          style={{ color: cat.tint }}
                          title={cat.blurb}
                        >
                          <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: cat.tint }} />
                          {cat.label}
                          <span className="text-ink/25">
                            {onCount}/{chs.length}
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={() => toggleCategory(cat.id)}
                          className="text-[10px] text-ink/30 transition hover:text-ink/75"
                        >
                          {onCount === chs.length ? 'none' : 'all'}
                        </button>
                      </div>
                      <div className="mt-1.5 flex flex-wrap gap-1.5">
                        {chs.map((ch) => {
                          const on = selected.includes(ch.id);
                          return (
                            <button
                              key={ch.id}
                              type="button"
                              onClick={() => toggleChannel(ch.id)}
                              title={`${ch.blurb} · searches “${ch.query}”`}
                              className={cx(
                                'rounded-full border px-2.5 py-1 text-[11px] font-medium transition',
                                on
                                  ? 'border-[#ff5a2c]/55 bg-[#ff5a2c]/12 text-ink'
                                  : 'border-ink/10 text-ink/40 hover:border-ink/25 hover:text-ink/75',
                              )}
                            >
                              {ch.title}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Custom queries */}
              <div className="mt-4">
                <label className="mb-1.5 block font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-ink/35">
                  Custom queries <span className="text-ink/20">· comma separated</span>
                </label>
                <textarea
                  value={customQueries}
                  onChange={(e) => setCustomQueries(e.target.value.slice(0, 600))}
                  rows={2}
                  placeholder="e.g. crime scene, mugshot, rainy neon, tarot deck…"
                  className="w-full resize-none rounded-xl border border-ink/10 bg-ink/[0.03] p-3 text-xs leading-relaxed text-ink placeholder:text-ink/25 outline-none transition focus:border-[#ff5a2c]/60 focus:bg-ink/[0.05]"
                />
              </div>

              {/* Options */}
              <div className="mt-3.5 grid grid-cols-2 gap-3">
                <label className="block">
                  <span className="mb-1.5 block font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-ink/35">
                    Pages per query
                  </span>
                  <span className="relative block">
                    <select
                      value={pages}
                      onChange={(e) => setPages(Number(e.target.value))}
                      className="h-10 w-full cursor-pointer appearance-none rounded-xl border border-ink/10 bg-[#ffffff] pl-3 pr-8 text-xs font-medium text-ink/80 outline-none transition hover:border-ink/20 focus:border-[#ff5a2c]/60"
                    >
                      {[1, 2, 3, 4, 5].map((n) => (
                        <option key={n} value={n}>
                          {n} {n === 1 ? 'page' : 'pages'}
                        </option>
                      ))}
                    </select>
                    <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink/40" />
                  </span>
                </label>
                <div>
                  <span className="mb-1.5 block font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-ink/35">
                    18+ sources
                  </span>
                  <button
                    type="button"
                    disabled={!mature}
                    onClick={() => setMatureCrawl((v) => !v)}
                    title={
                      mature
                        ? 'Include mature-rated results from sources that support a rating'
                        : 'Turn on 18+ mode in the sidebar to crawl mature-rated sources'
                    }
                    className={cx(
                      'flex h-10 w-full items-center justify-between gap-2 rounded-xl border px-3 text-xs font-medium transition',
                      !mature
                        ? 'cursor-not-allowed border-ink/[0.06] bg-ink/[0.015] text-ink/30'
                        : matureCrawl
                          ? 'border-amber-500/45 bg-amber-400/15 text-amber-800'
                          : 'border-ink/10 bg-ink/[0.03] text-ink/55 hover:border-ink/25 hover:text-ink',
                    )}
                  >
                    <span className="truncate">
                      {!mature ? 'Locked — enable 18+' : matureCrawl ? 'Included' : 'SFW only'}
                    </span>
                    <span
                      className={cx(
                        'flex h-4 w-4 shrink-0 items-center justify-center rounded border',
                        mature && matureCrawl
                          ? 'border-amber-400 bg-amber-400 text-[#1c1403]'
                          : 'border-ink/20',
                      )}
                    >
                      {mature && matureCrawl && <Check className="h-3 w-3" />}
                    </span>
                  </button>
                </div>
              </div>

              <p className="mt-2.5 text-[11px] leading-relaxed text-ink/30">
                {jobCount} {jobCount === 1 ? 'job' : 'jobs'} · one job queries every enabled source
                for one page, then pauses ~0.7s. Queries already in the index are still re-crawled
                to pick up new results. Stop any time — progress is saved after every job.
              </p>

              {/* Action */}
              <div className="mt-4">
                {running ? (
                  <button
                    type="button"
                    onClick={() => void stop()}
                    disabled={stopping}
                    className="flex h-11 w-full items-center justify-center gap-2 rounded-xl border border-red-400/35 bg-red-500/15 text-sm font-semibold text-red-700 transition hover:bg-red-500/20 disabled:opacity-50"
                  >
                    {stopping ? <Spinner className="h-4 w-4" /> : <CircleStop className="h-4 w-4" />}
                    Stop crawl
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => void start()}
                    disabled={starting || jobCount === 0}
                    className="flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-[#ff5a2c] text-sm font-semibold text-[#180b05] transition hover:bg-[#ff6f45] active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    {starting ? <Spinner className="h-4 w-4" /> : <Play className="h-4 w-4" />}
                    Start crawl · {jobCount} {jobCount === 1 ? 'job' : 'jobs'}
                  </button>
                )}
              </div>

              {/* Log */}
              <div className="mt-4">
                <div className="mb-1.5 flex items-center justify-between">
                  <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-ink/35">
                    Crawl log
                  </p>
                  {status.crawl.log.length > 0 && (
                    <span className="font-mono text-[10px] text-ink/25">
                      {status.crawl.log.length} lines
                    </span>
                  )}
                </div>
                <div
                  ref={logRef}
                  className="h-44 overflow-y-auto rounded-xl border border-ink/[0.07] bg-[#f4f1ea] p-3 font-mono text-[11px] leading-relaxed"
                >
                  {status.crawl.log.length === 0 ? (
                    <p className="text-ink/25">
                      Nothing crawled yet. Pick a few channels and hit start — the log will
                      narrate every query, page and source here.
                    </p>
                  ) : (
                    status.crawl.log.map((entry, i) => (
                      <p key={`${entry.at}-${i}`} className={cx('break-words', LOG_TONE[entry.level] ?? 'text-ink/55')}>
                        <span className="mr-2 text-ink/25">{fmtTime(entry.at)}</span>
                        {entry.text}
                      </p>
                    ))
                  )}
                </div>
              </div>

              {/* Optional keys */}
              <div className="mt-4 border-t border-ink/[0.07] pt-3.5">
                <p className="mb-2 font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-ink/30">
                  Optional API keys
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {status.configured.map((c) => (
                    <span
                      key={c.env}
                      title={c.label}
                      className={cx(
                        'inline-flex items-center gap-1.5 rounded-md border px-2 py-1 font-mono text-[9px]',
                        c.configured
                          ? 'border-emerald-500/25 bg-emerald-400/10 text-emerald-700'
                          : 'border-ink/[0.07] text-ink/30',
                      )}
                    >
                      <span
                        className={cx(
                          'h-1 w-1 rounded-full',
                          c.configured ? 'bg-emerald-500' : 'bg-ink/20',
                        )}
                      />
                      {c.env}
                    </span>
                  ))}
                </div>
              </div>
            </div>

            {/* Browse index */}
            <div className="min-w-0 rounded-2xl border border-ink/[0.07] bg-ink/[0.02] p-4 sm:p-5">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div>
                  <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.18em] text-ink/35">
                    Indexed &amp; searchable
                  </p>
                  <h2 className="mt-1 font-serif text-[26px] leading-none text-[#141311]">
                    Browse the index
                  </h2>
                </div>
                <span className="text-xs text-ink/35">
                  {browsing && items.length === 0 ? 'Searching…' : `${total.toLocaleString()} ${total === 1 ? 'match' : 'matches'}`}
                </span>
              </div>

              <div className="mt-4 flex flex-wrap items-center gap-2">
                <div className="relative min-w-[200px] flex-1">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink/30" />
                  <input
                    value={idxQuery}
                    onChange={(e) => setIdxQuery(e.target.value)}
                    placeholder="Search titles, tags, creators, crawl queries…"
                    className="h-10 w-full rounded-xl border border-ink/10 bg-ink/[0.04] pl-9 pr-8 text-sm text-ink placeholder:text-ink/25 outline-none transition focus:border-[#ff5a2c]/60 focus:bg-ink/[0.06]"
                  />
                  {idxQuery && (
                    <button
                      type="button"
                      onClick={() => setIdxQuery('')}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-full p-1 text-ink/35 hover:text-ink"
                      aria-label="Clear index search"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
                <div className="relative">
                  <select
                    value={idxSource}
                    onChange={(e) => setIdxSource(e.target.value)}
                    className="h-10 cursor-pointer appearance-none rounded-xl border border-ink/10 bg-[#ffffff] pl-3 pr-8 text-xs font-medium text-ink/80 outline-none transition hover:border-ink/20 focus:border-[#ff5a2c]/60"
                    aria-label="Filter index by source"
                  >
                    <option value="all">All sources</option>
                    {sourcesWithCounts.map((s) => (
                      <option key={s.id} value={s.id}>
                        {sourceShort(s.id)} ({s.count})
                      </option>
                    ))}
                  </select>
                  <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink/40" />
                </div>
              </div>

              <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2.5">
                <div className="flex items-center gap-1">
                  <span className="mr-1 font-mono text-[10px] font-medium uppercase tracking-[0.16em] text-ink/30">
                    Shape
                  </span>
                  {INDEX_SHAPES.map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setIdxOrientation(id)}
                      aria-pressed={idxOrientation === id}
                      className={cx(
                        'rounded-lg px-2 py-1 text-[11px] font-medium transition',
                        idxOrientation === id
                          ? 'bg-ink/[0.11] text-ink'
                          : 'text-ink/45 hover:bg-ink/[0.05] hover:text-ink/80',
                      )}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <div className="relative">
                  <select
                    value={String(idxMinDim)}
                    onChange={(e) =>
                      setIdxMinDim(e.target.value === 'all' ? 'all' : Number(e.target.value))
                    }
                    aria-label="Filter index by minimum size"
                    className="h-8 cursor-pointer appearance-none rounded-lg border border-ink/10 bg-[#ffffff] pl-2.5 pr-7 text-[11px] font-medium text-ink/75 outline-none transition hover:border-ink/20 focus:border-[#ff5a2c]/60"
                  >
                    {INDEX_SIZES.map((s) => (
                      <option key={String(s.id)} value={String(s.id)}>
                        {s.label}
                      </option>
                    ))}
                  </select>
                  <ChevronDown className="pointer-events-none absolute right-2 top-1/2 h-3 w-3 -translate-y-1/2 text-ink/40" />
                </div>
                <div className="relative">
                  <select
                    value={idxSort}
                    onChange={(e) => setIdxSort(e.target.value as IndexSort)}
                    aria-label="Sort index results"
                    className="h-8 cursor-pointer appearance-none rounded-lg border border-ink/10 bg-[#ffffff] pl-2.5 pr-7 text-[11px] font-medium text-ink/75 outline-none transition hover:border-ink/20 focus:border-[#ff5a2c]/60"
                  >
                    {INDEX_SORTS.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.label}
                      </option>
                    ))}
                  </select>
                  <ChevronDown className="pointer-events-none absolute right-2 top-1/2 h-3 w-3 -translate-y-1/2 text-ink/40" />
                </div>
                <div className="ml-auto flex flex-wrap items-center gap-2">
                  <FitToggle />
                  {idxActiveCount > 0 && (
                    <button
                      type="button"
                      onClick={clearIndexFilters}
                      className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-[11px] font-medium text-[#d9532a] transition hover:bg-[#ff5a2c]/10"
                    >
                      <X className="h-3.5 w-3.5" />
                      Clear
                      <span className="rounded-full bg-[#ff5a2c]/15 px-1.5 font-mono text-[10px]">
                        {idxActiveCount}
                      </span>
                    </button>
                  )}
                </div>
              </div>

              {stats.topTags.length > 0 && (
                <div className="mt-3 flex items-start gap-2">
                  <span className="mt-1.5 hidden shrink-0 font-mono text-[10px] font-medium uppercase tracking-[0.16em] text-ink/30 sm:block">
                    Tags
                  </span>
                  <div className="no-scrollbar flex flex-1 flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setIdxTag(null)}
                      className={cx(
                        'rounded-full px-2.5 py-1 text-[11px] font-medium transition',
                        idxTag === null
                          ? 'bg-[#141311] text-[#f6f4ef]'
                          : 'border border-ink/10 text-ink/50 hover:border-ink/25 hover:text-ink',
                      )}
                    >
                      All
                    </button>
                    {stats.topTags.slice(0, 16).map((t) => {
                      const active = idxTag === t.tag;
                      return (
                        <button
                          key={t.tag}
                          type="button"
                          onClick={() => setIdxTag(active ? null : t.tag)}
                          className={cx(
                            'inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium transition',
                            active
                              ? 'bg-[#ff5a2c] text-white'
                              : 'border border-ink/10 text-ink/55 hover:border-ink/25 hover:text-ink',
                          )}
                        >
                          {t.tag}
                          <span className={cx('font-mono text-[9px]', active ? 'text-white/75' : 'text-ink/30')}>
                            {t.count}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="mt-5">
                {items.length === 0 ? (
                  <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-ink/10 px-6 py-16 text-center">
                    <span className="flex h-12 w-12 items-center justify-center rounded-2xl border border-ink/10 bg-ink/[0.04] text-[#dd5426]">
                      <Database className="h-5 w-5" />
                    </span>
                    <h3 className="mt-4 font-serif text-[28px] leading-tight text-[#141311]">
                      {stats.total === 0 ? 'The index is empty' : 'Nothing in the index matches'}
                    </h3>
                    <p className="mt-2 max-w-[380px] text-sm leading-relaxed text-ink/45">
                      {stats.total === 0
                        ? 'Start a crawl on the left, or just search in Discover — every live search automatically saves its results here.'
                        : 'Try a broader word, a different source, shape or minimum size — or clear the filters.'}
                    </p>
                    <div className="mt-5 flex flex-wrap justify-center gap-2">
                      {stats.total === 0 ? (
                        <>
                          <button
                            type="button"
                            onClick={() => navigate(discoverHash())}
                            className="inline-flex h-10 items-center gap-2 rounded-xl bg-[#ff5a2c] px-4 text-sm font-semibold text-[#180b05] transition hover:bg-[#ff6f45]"
                          >
                            <Search className="h-4 w-4" /> Search Discover
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          onClick={clearIndexFilters}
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
                      items={items}
                      get={(image) => {
                        const insight = insightFor(image);
                        return { key: image.id, aspect: clampAspect(insight.aspect) };
                      }}
                      render={(image, index) => (
                        <ImageTile
                          image={image}
                          index={index}
                          onOpen={(i) => ui.openLightbox(items, i)}
                        />
                      )}
                      minColWidth={196}
                      gap={12}
                      maxCols={4}
                    />
                    {items.length < total && (
                      <div className="mt-6 flex justify-center">
                        <button
                          type="button"
                          onClick={() => void loadMore()}
                          disabled={loadingMore}
                          className="inline-flex h-10 items-center gap-2 rounded-full border border-ink/12 bg-ink/[0.04] px-5 text-sm font-medium text-ink/80 transition hover:border-ink/25 hover:bg-ink/[0.08] hover:text-ink disabled:opacity-50"
                        >
                          {loadingMore ? (
                            <>
                              <Spinner className="h-4 w-4" /> Loading…
                            </>
                          ) : (
                            <>
                              <Plus className="h-4 w-4" /> Show more ({total - items.length} left)
                            </>
                          )}
                        </button>
                      </div>
                    )}
                    {items.length > 0 && items.some((i) => i.queries?.length) && (
                      <p className="mt-4 text-center text-[11px] text-ink/25">
                        Indexed items remember the crawl queries that found them — search for
                        “{items[0].queries?.[0]}” above to pull the whole set.
                      </p>
                    )}
                  </>
                )}
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
