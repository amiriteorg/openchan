import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  CircleStop,
  Globe,
  Play,
  Sparkles,
} from 'lucide-react';
import type { IndexStatusResponse, WebCrawlState } from '../types';
import { startWebCrawl, stopWebCrawl } from '../lib/api';
import { WEB_PRESETS, isAdultUrl } from '../lib/webCrawl';
import { useUI } from '../lib/ui-context';
import { cx, relTime } from '../lib/utils';
import { Spinner } from './primitives';

const LOG_TONE: Record<string, string> = {
  info: 'text-ink/55',
  ok: 'text-emerald-700',
  warn: 'text-amber-700',
  error: 'text-red-600',
};

function fmtTime(ts: number): string {
  try {
    return new Date(ts).toLocaleTimeString([], {
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return '';
  }
}

function ToggleRow({
  label,
  hint,
  on,
  onClick,
  disabled,
  tone = 'ink',
}: {
  label: string;
  hint?: string;
  on: boolean;
  onClick: () => void;
  disabled?: boolean;
  tone?: 'ink' | 'amber';
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      title={hint}
      className={cx(
        'flex w-full items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left text-xs font-medium transition',
        disabled
          ? 'cursor-not-allowed border-ink/[0.06] bg-ink/[0.015] text-ink/25'
          : tone === 'amber' && on
            ? 'border-amber-500/45 bg-amber-400/15 text-amber-800'
            : 'border-ink/10 bg-ink/[0.03] text-ink/60 hover:border-ink/25 hover:text-ink',
      )}
    >
      <span className="min-w-0 truncate">{label}</span>
      <span
        className={cx(
          'flex h-4 w-4 shrink-0 items-center justify-center rounded border',
          on
            ? tone === 'amber'
              ? 'border-amber-500 bg-amber-400 text-[#1c1403]'
              : 'border-[#141311] bg-[#141311] text-[#f6f4ef]'
            : 'border-ink/20',
        )}
      >
        {on && <Check className="h-3 w-3" />}
      </span>
    </button>
  );
}

function statusspeedLabel(running: boolean, pagesPerSec: number, imagesPerSec: number, elapsedSec: number): string {
  const elapsed = elapsedSec < 60 ? `${elapsedSec.toFixed(1)}s` : `${Math.floor(elapsedSec / 60)}m ${Math.round(elapsedSec % 60)}s`;
  if (!running && pagesPerSec === 0) return '';
  const rate = `${pagesPerSec.toFixed(1)} pages/s · ${imagesPerSec.toFixed(1)} images/s`;
  return running ? `${elapsed} elapsed · ${rate}` : `${elapsed} total · ${rate}`;
}

export function WebCrawlPanel({
  status,
  onStatus,
  matureEnabled,
  apiRunning = false,
}: {
  status: WebCrawlState;
  onStatus: (next: IndexStatusResponse) => void;
  matureEnabled: boolean;
  apiRunning?: boolean;
}) {
  const ui = useUI();
  const [seedsText, setSeedsText] = useState('');
  const [activePresets, setActivePresets] = useState<string[]>([]);
  const [maxPages, setMaxPages] = useState(24);
  const [maxDepth, setMaxDepth] = useState(1);
  const [maxImages, setMaxImages] = useState(200);
  const [workers, setWorkers] = useState(4);
  const [sameSite, setSameSite] = useState(true);
  const [respectRobots, setRespectRobots] = useState(true);
  const [forceMature, setForceMature] = useState(false);
  const [starting, setStarting] = useState(false);
  const [stopping, setStopping] = useState(false);
  const logRef = useRef<HTMLDivElement>(null);

  const running = status.running;
  const seeds = useMemo(
    () =>
      seedsText
        .split(/[\n,\s]+/)
        .map((s) => s.trim())
        .filter(Boolean),
    [seedsText],
  );
  const seedCount = seeds.length;
  const adultSeeds = useMemo(() => seeds.filter((s) => isAdultUrl(/^https?:\/\//i.test(s) ? s : `https://${s}`)), [seeds]);

  const logLen = status.log.length;
  useEffect(() => {
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [logLen, running]);

  const activePresetDefs = useMemo(
    () => WEB_PRESETS.filter((p) => activePresets.includes(p.id)),
    [activePresets],
  );

  const togglePreset = (id: string) => {
    const next = activePresets.includes(id)
      ? activePresets.filter((x) => x !== id)
      : [...activePresets, id];
    setActivePresets(next);
    const chosen = WEB_PRESETS.filter((p) => next.includes(p.id));
    if (!chosen.length) return;
    const urls = Array.from(new Set(chosen.flatMap((p) => p.urls))).slice(0, 96);
    setSeedsText(urls.join('\n'));
    setMaxPages(Math.max(24, ...chosen.map((p) => p.pages ?? 0)));
    setMaxDepth(Math.max(1, ...chosen.map((p) => p.depth ?? 0)));
    setMaxImages(Math.max(200, ...chosen.map((p) => p.images ?? 0)));
  };

  const start = async () => {
    if (starting || running) return;
    if (!seedCount) {
      ui.toast('Add at least one seed URL to crawl', { tone: 'error' });
      return;
    }
    if (apiRunning) {
      ui.toast('A channel crawl is already running — wait for it to finish', { tone: 'error' });
      return;
    }
    setStarting(true);
    try {
      const res = await startWebCrawl({
        seeds: seeds.slice(0, 96),
        maxPages,
        maxDepth,
        maxImages,
        workers,
        sameSite,
        respectRobots,
        mature: forceMature,
      });
      onStatus(res.status);
      ui.toast(res.message || 'Web crawl started', { tone: 'success' });
    } catch (err) {
      ui.toast(err instanceof Error ? err.message : 'Could not start the web crawl', { tone: 'error' });
    } finally {
      setStarting(false);
    }
  };

  const stop = async () => {
    if (stopping) return;
    setStopping(true);
    try {
      const res = await stopWebCrawl();
      onStatus(res.status);
      ui.toast('Stopping web crawl after the current page…');
    } catch (err) {
      ui.toast(err instanceof Error ? err.message : 'Could not stop the web crawl', { tone: 'error' });
    } finally {
      setStopping(false);
    }
  };

  const progress = status.maxPages > 0 ? Math.min(100, (status.pagesVisited / status.maxPages) * 100) : 0;
  const showProgress = running || status.pagesVisited > 0 || status.errors > 0;
  const elapsedSec = status.startedAt
    ? Math.max(0.25, ((status.finishedAt ?? Date.now()) - status.startedAt) / 1000)
    : 0;
  const pagesPerSec = elapsedSec > 0 ? status.pagesVisited / elapsedSec : 0;
  const imagesPerSec = elapsedSec > 0 ? status.imagesFound / elapsedSec : 0;

  return (
    <div className="mt-5 rounded-2xl border border-ink/[0.07] bg-[#fdfcf9] p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-start gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-ink/10 bg-[#f4f1ea] text-[#141311]">
            <Globe className="h-4.5 w-4.5" />
          </span>
          <div>
            <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.18em] text-[#d9532a]">
              Indiscriminate web crawler
            </p>
            <h2 className="mt-1 font-serif text-[26px] leading-none text-[#141311]">
              Crawl any site for images.
            </h2>
            <p className="mt-1.5 max-w-[640px] text-xs leading-relaxed text-ink/45">
              Point it at any http(s) page or direct image URL — chanboards, porn forums, adult
              galleries, boorus, design feeds, archives, the open web. It reads{' '}
              <code className="rounded bg-ink/[0.06] px-1 font-mono text-[10px] text-ink/65">robots.txt</code>,
              follows threads and pagination deep, and adds each image as a{' '}
              <span className="font-medium text-ink/65">Web crawl</span> item in your local index.
              Adult hosts and keywords are auto-tagged 18+.
            </p>
          </div>
        </div>
        {status.startedAt && (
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
            {running ? 'Web crawling' : 'Idle'}
          </span>
        )}
      </div>

      <div className="mt-4 grid gap-5 xl:grid-cols-[minmax(0,1fr)_408px]">
        {/* Seeds + options */}
        <div>
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="mr-1 inline-flex items-center gap-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-ink/35">
              <Sparkles className="h-3 w-3" /> Seed packs
              <span className="font-normal normal-case tracking-normal text-ink/25">· tap to combine</span>
            </span>
            {WEB_PRESETS.map((p) => {
              const on = activePresets.includes(p.id);
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => togglePreset(p.id)}
                  title={p.blurb}
                  aria-pressed={on}
                  className={cx(
                    'rounded-full border px-2.5 py-1 text-[11px] font-medium transition',
                    on
                      ? 'border-[#141311] bg-[#141311] text-[#f6f4ef]'
                      : p.adult
                        ? 'border-amber-500/35 text-amber-800 hover:border-amber-500/60 hover:bg-amber-400/10'
                        : 'border-ink/10 text-ink/55 hover:border-ink/25 hover:text-ink',
                  )}
                >
                  {p.label}
                </button>
              );
            })}
          </div>
          {activePresetDefs.length > 0 && (
            <p className="mt-1.5 text-[11px] leading-relaxed text-ink/40">
              <span className="font-medium text-ink/60">
                {activePresetDefs.length === 1
                  ? activePresetDefs[0].label
                  : `${activePresetDefs.length} packs merged`}
                {' · '}
              </span>
              {activePresetDefs.length === 1
                ? activePresetDefs[0].blurb
                : `recommended ${Math.max(24, ...activePresetDefs.map((p) => p.pages ?? 0))} pages · depth ${Math.max(1, ...activePresetDefs.map((p) => p.depth ?? 0))} · ${Math.max(200, ...activePresetDefs.map((p) => p.images ?? 0))} images · ${workers} lanes.`}
            </p>
          )}

          <label className="mt-3 block">
            <span className="mb-1.5 flex items-center justify-between font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-ink/35">
              <span>Seed URLs <span className="text-ink/20">· one per line, max 96</span></span>
              {seedCount > 0 && (
                <span className="normal-case tracking-normal text-ink/30">{seedCount} seeds</span>
              )}
            </span>
            <textarea
              value={seedsText}
              onChange={(e) => {
                setSeedsText(e.target.value.slice(0, 24000));
                setActivePresets([]);
              }}
              rows={4}
              placeholder={'https://example.com/gallery\nhttps://en.wikipedia.org/wiki/Bauhaus\nhttps://example.com/photo.jpg'}
              className="w-full resize-y rounded-xl border border-ink/10 bg-[#ffffff] p-3 font-mono text-xs leading-relaxed text-ink placeholder:text-ink/25 outline-none transition focus:border-[#ff5a2c]/60"
            />
          </label>

          {adultSeeds.length > 0 && (
            <div
              className={cx(
                'mt-2 flex items-start gap-2 rounded-xl border px-3 py-2 text-[11px] leading-relaxed',
                matureEnabled
                  ? 'border-amber-500/35 bg-amber-400/10 text-amber-800'
                  : 'border-amber-500/40 bg-amber-400/15 text-amber-900',
              )}
            >
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>
                {adultSeeds.length === 1 ? 'This seed looks adult' : `${adultSeeds.length} seeds look adult`} — their
                results will be tagged 18+ automatically.{' '}
                {matureEnabled
                  ? '18+ mode is on, so they’ll show up in search and browse.'
                  : 'Turn on 18+ mode in the sidebar to see them once indexed.'}
              </span>
            </div>
          )}

          <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
            <label className="block">
              <span className="mb-1.5 block font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-ink/35">
                Max pages
              </span>
              <span className="relative block">
                <select
                  value={maxPages}
                  onChange={(e) => setMaxPages(Number(e.target.value))}
                  className="h-10 w-full cursor-pointer appearance-none rounded-xl border border-ink/10 bg-[#ffffff] pl-3 pr-8 text-xs font-medium text-ink/80 outline-none transition hover:border-ink/20 focus:border-[#ff5a2c]/60"
                >
                  {[5, 12, 24, 40, 60, 80, 100, 120, 180, 300, 500, 1000, 1500, 2000, 3000, 5000].map((n) => (
                    <option key={n} value={n}>
                      {n} pages
                    </option>
                  ))}
                </select>
                <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink/40" />
              </span>
            </label>
            <label className="block">
              <span className="mb-1.5 block font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-ink/35">
                Follow depth
              </span>
              <span className="relative block">
                <select
                  value={maxDepth}
                  onChange={(e) => setMaxDepth(Number(e.target.value))}
                  className="h-10 w-full cursor-pointer appearance-none rounded-xl border border-ink/10 bg-[#ffffff] pl-3 pr-8 text-xs font-medium text-ink/80 outline-none transition hover:border-ink/20 focus:border-[#ff5a2c]/60"
                >
                  {[0, 1, 2, 3, 4, 5, 6, 7, 8].map((n) => (
                    <option key={n} value={n}>
                      {n === 0 ? 'Seeds only (no hops)' : `${n} hop${n === 1 ? '' : 's'}`}
                    </option>
                  ))}
                </select>
                <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink/40" />
              </span>
            </label>
            <label className="block">
              <span className="mb-1.5 block font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-ink/35">
                Max images
              </span>
              <span className="relative block">
                <select
                  value={maxImages}
                  onChange={(e) => setMaxImages(Number(e.target.value))}
                  className="h-10 w-full cursor-pointer appearance-none rounded-xl border border-ink/10 bg-[#ffffff] pl-3 pr-8 text-xs font-medium text-ink/80 outline-none transition hover:border-ink/20 focus:border-[#ff5a2c]/60"
                >
                  {[50, 100, 200, 300, 400, 500, 600, 800, 900, 1000, 1200, 1500, 2000, 3000, 5000, 8000, 10000, 12000, 15000, 20000].map((n) => (
                    <option key={n} value={n}>
                      {n} images
                    </option>
                  ))}
                </select>
                <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink/40" />
              </span>
            </label>
            <label className="block">
              <span className="mb-1.5 block font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-ink/35">
                Speed · lanes
              </span>
              <span className="relative block">
                <select
                  value={workers}
                  onChange={(e) => setWorkers(Number(e.target.value))}
                  title="Parallel requests across hosts; each host still gets a polite delay"
                  className="h-10 w-full cursor-pointer appearance-none rounded-xl border border-ink/10 bg-[#ffffff] pl-3 pr-8 text-xs font-medium text-ink/80 outline-none transition hover:border-ink/20 focus:border-[#ff5a2c]/60"
                >
                  {[
                    [1, '1 lane · polite'],
                    [2, '2 lanes'],
                    [4, '4 lanes'],
                    [6, '6 lanes'],
                    [8, '8 lanes · turbo'],
                  ].map(([n, label]) => (
                    <option key={n} value={n}>
                      {label}
                    </option>
                  ))}
                </select>
                <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink/40" />
              </span>
            </label>
          </div>

          <div className="mt-3 grid gap-2 sm:grid-cols-3">
            <ToggleRow
              label="Same site only"
              hint="Follow links only within each seed’s hostname"
              on={sameSite}
              onClick={() => setSameSite((v) => !v)}
              disabled={running}
            />
            <ToggleRow
              label="Respect robots.txt"
              hint="Obey Disallow and Crawl-delay rules (recommended)"
              on={respectRobots}
              onClick={() => setRespectRobots((v) => !v)}
              disabled={running}
            />
            <ToggleRow
              label="Tag all 18+"
              hint={
                matureEnabled
                  ? 'Mark everything found in this run as mature'
                  : '18+ items stay hidden until 18+ mode is turned on in the sidebar'
              }
              on={forceMature}
              onClick={() => setForceMature((v) => !v)}
              disabled={running}
              tone="amber"
            />
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-2">
            {running ? (
              <button
                type="button"
                onClick={() => void stop()}
                disabled={stopping}
                className="inline-flex h-11 items-center justify-center gap-2 rounded-xl border border-red-500/35 bg-red-500/10 px-5 text-sm font-semibold text-red-700 transition hover:bg-red-500/20 disabled:opacity-50"
              >
                {stopping ? <Spinner className="h-4 w-4" /> : <CircleStop className="h-4 w-4" />}
                Stop web crawl
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void start()}
                disabled={starting || seedCount === 0 || apiRunning}
                className="inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-[#ff5a2c] px-5 text-sm font-semibold text-[#180b05] transition hover:bg-[#ff6f45] active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40"
              >
                {starting ? <Spinner className="h-4 w-4" /> : <Play className="h-4 w-4" />}
                Crawl {seedCount ? `${seedCount} ${seedCount === 1 ? 'site' : 'sites'}` : 'web'}
              </button>
            )}
            <span className="text-[11px] leading-relaxed text-ink/35">
              Round-robin across seed sites with parallel lanes (one polite slot per host), so
              multi-site crawls run several times faster. Follows threads, attachments, pagination,
              rel=next and sitemaps priority-first; respects robots.txt and sends the source page as
              Referer.
            </span>
          </div>
        </div>

        {/* Progress + log */}
        <div className="flex min-w-0 flex-col">
          {showProgress && (
            <div className="rounded-xl border border-ink/[0.07] bg-[#f4f1ea] p-3.5">
              <div className="flex items-center justify-between gap-3 text-[11px] text-ink/55">
                <span className="font-mono">
                  {status.pagesVisited} / {status.maxPages} pages
                </span>
                <span className="font-mono">
                  {status.imagesFound} found · <span className="text-emerald-700">+{status.added} new</span>
                  {status.errors > 0 && <span className="text-amber-700"> · {status.errors} errors</span>}
                </span>
              </div>
              <div className="mt-1 flex items-center justify-between gap-3 font-mono text-[10px] text-ink/35">
                <span>
                  {statusspeedLabel(running, pagesPerSec, imagesPerSec, elapsedSec)}
                </span>
                <span>{status.queueLength} queued</span>
              </div>
              <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-ink/[0.07]">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-[#ff5a2c] to-[#ffb36b] transition-[width] duration-500"
                  style={{ width: `${progress}%` }}
                />
              </div>
              <p className="mt-2 truncate text-[11px] text-ink/45">
                {running
                  ? status.current
                    ? `Fetching: ${status.current}`
                    : status.queueLength > 0
                      ? `${status.queueLength} pages queued…`
                      : 'Warming up…'
                  : status.finishedAt
                    ? `${status.added} new images added · last run finished ${relTime(status.finishedAt)}`
                    : ''}
              </p>
            </div>
          )}

          <div className="mb-1.5 mt-3 flex items-center justify-between">
            <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-ink/35">
              Web crawl log
            </p>
            {status.log.length > 0 && (
              <span className="font-mono text-[10px] text-ink/25">{status.log.length} lines</span>
            )}
          </div>
          <div
            ref={logRef}
            className="h-48 flex-1 overflow-y-auto rounded-xl border border-ink/[0.07] bg-[#f4f1ea] p-3 font-mono text-[11px] leading-relaxed xl:max-h-none"
          >
            {status.log.length === 0 ? (
              <p className="text-ink/30">
                Nothing crawled yet. Paste a URL or pick a preset — the log narrates every page,
                skipped link and new image here.
              </p>
            ) : (
              status.log.map((entry, i) => (
                <p
                  key={`${entry.at}-${i}`}
                  className={cx('break-words', LOG_TONE[entry.level] ?? 'text-ink/55')}
                >
                  <span className="mr-2 text-ink/25">{fmtTime(entry.at)}</span>
                  {entry.text}
                </p>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
