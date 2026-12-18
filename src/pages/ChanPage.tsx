import { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowUpRight, Images, MessageSquare, PenSquare, RefreshCw } from 'lucide-react';
import { Masonry } from '../components/Masonry';
import { Spinner } from '../components/primitives';
import { apiUrl } from '../lib/apiBase';
import { navigate } from '../lib/router';
import { cx, relTime } from '../lib/utils';

/* jschan's public JSON (served straight from its static output by openchan-gate). */
interface ChanBoard {
  _id: string;
  settings: { name: string; description?: string; sfw?: boolean };
  ppd?: number;
  sequence_value?: number;
}
interface ChanFile {
  filename: string;
  hash: string;
  thumbextension?: string;
  hasThumb?: boolean;
  spoiler?: boolean;
  geometry?: { width?: number; height?: number; thumbwidth?: number; thumbheight?: number };
}
interface ChanThread {
  board: string;
  postId: number;
  subject?: string | null;
  nomarkup?: string | null;
  name?: string;
  date: string;
  bumped?: string;
  sticky?: number;
  replyposts?: number;
  replyfiles?: number;
  files: ChanFile[];
}

const ALL = '__all';

function threadUrl(t: ChanThread) {
  return apiUrl(`/${t.board}/thread/${t.postId}.html`);
}

function thumbOf(f: ChanFile) {
  if (f.spoiler) return apiUrl('/file/spoiler.png');
  if (f.hasThumb && f.thumbextension) return apiUrl(`/file/thumb/${f.hash}${f.thumbextension}`);
  return apiUrl(`/file/${f.filename}`);
}

function aspectOf(t: ChanThread) {
  const g = t.files[0]?.geometry;
  if (g?.width && g?.height) return g.width / g.height;
  if (g?.thumbwidth && g?.thumbheight) return g.thumbwidth / g.thumbheight;
  return t.files.length ? 1 : 1.6;
}

async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(apiUrl(path), { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as T;
}

export function ChanPage() {
  const [boards, setBoards] = useState<ChanBoard[]>([]);
  const [active, setActive] = useState<string>(ALL);
  const [threads, setThreads] = useState<ChanThread[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [onlyImages, setOnlyImages] = useState(false);

  useEffect(() => {
    getJson<{ boards: ChanBoard[] }>('/boards.json')
      .then((d) => setBoards(d.boards ?? []))
      .catch(() => setError('Boards are unreachable right now.'));
  }, []);

  const load = useCallback(async () => {
    if (!boards.length) return;
    setLoading(true);
    setError(null);
    try {
      const ids = active === ALL ? boards.map((b) => b._id) : [active];
      const lists = await Promise.all(
        ids.map((id) => getJson<ChanThread[]>(`/${id}/catalog.json`).catch(() => [] as ChanThread[])),
      );
      const merged = lists
        .flat()
        .sort((a, b) => Date.parse(b.bumped ?? b.date) - Date.parse(a.bumped ?? a.date));
      setThreads(merged);
    } catch {
      setError('Could not load threads.');
    } finally {
      setLoading(false);
    }
  }, [active, boards]);

  useEffect(() => {
    void load();
  }, [load]);

  const shown = useMemo(
    () => (onlyImages ? threads.filter((t) => t.files.length > 0) : threads),
    [onlyImages, threads],
  );
  const activeBoard = boards.find((b) => b._id === active);
  const postTarget = active === ALL ? '/boards.html' : `/${active}/index.html#postform`;

  return (
    <div className="mx-auto max-w-[1400px] px-3 pb-24 pt-4 sm:px-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <p className="font-mono text-[10px] uppercase tracking-[0.24em] text-ink/40">Imageboards · live</p>
          <h1 className="mt-1 font-serif text-[44px] leading-[0.95] tracking-[-0.02em] text-[#141311] sm:text-[56px]">
            {activeBoard ? `/${activeBoard._id}/` : 'Chan'}
          </h1>
          <p className="mt-2 max-w-xl text-[14px] text-ink/55">
            {activeBoard?.settings.description ??
              'Anonymous threads from every OpenChan board, laid out like a feed. Tap a card to join the thread.'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setOnlyImages((v) => !v)}
            className={cx(
              'inline-flex h-9 items-center gap-1.5 rounded-full border px-3.5 text-[13px] font-semibold transition',
              onlyImages ? 'border-[#141311] bg-[#141311] text-[#f6f4ef]' : 'border-ink/10 bg-white text-ink/70 hover:text-ink',
            )}
          >
            <Images className="h-4 w-4" /> Images only
          </button>
          <button
            type="button"
            onClick={() => void load()}
            className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-ink/10 bg-white text-ink/70 transition hover:text-ink"
            aria-label="Refresh"
          >
            <RefreshCw className={cx('h-4 w-4', loading && 'animate-spin')} />
          </button>
          <a
            href={apiUrl(postTarget)}
            className="inline-flex h-9 items-center gap-1.5 rounded-full bg-[#141311] px-4 text-[13px] font-semibold text-[#f6f4ef] transition hover:opacity-90"
          >
            <PenSquare className="h-4 w-4" /> {active === ALL ? 'Pick a board' : 'New thread'}
          </a>
        </div>
      </header>

      <nav className="no-scrollbar -mx-3 mt-5 flex gap-1.5 overflow-x-auto px-3 pb-1 sm:mx-0 sm:px-0">
        {[{ _id: ALL, settings: { name: 'All boards' } } as ChanBoard, ...boards].map((b) => (
          <button
            key={b._id}
            type="button"
            onClick={() => setActive(b._id)}
            title={b.settings.description}
            className={cx(
              'h-9 flex-none rounded-full px-4 text-[13px] font-semibold transition',
              active === b._id
                ? 'bg-[#141311] text-[#f6f4ef] shadow-sm'
                : 'border border-ink/10 bg-white text-ink/65 hover:text-ink',
            )}
          >
            {b._id === ALL ? 'All boards' : `/${b._id}/ ${b.settings.name}`}
          </button>
        ))}
      </nav>

      <div className="mt-5">
        {error && <p className="rounded-2xl bg-white p-6 text-center text-sm text-ink/60">{error}</p>}
        {loading && !threads.length && (
          <div className="flex justify-center py-20">
            <Spinner />
          </div>
        )}
        {!loading && !error && shown.length === 0 && (
          <div className="rounded-[22px] border border-ink/10 bg-white px-6 py-16 text-center">
            <p className="font-serif text-[28px] text-[#141311]">Quiet in here.</p>
            <p className="mt-2 text-sm text-ink/55">Start the first thread — images posted here show up in the Feed too.</p>
            <a
              href={apiUrl(postTarget)}
              className="mt-5 inline-flex h-10 items-center gap-1.5 rounded-full bg-[#141311] px-5 text-[13px] font-semibold text-[#f6f4ef]"
            >
              <PenSquare className="h-4 w-4" /> {active === ALL ? 'Pick a board' : 'New thread'}
            </a>
          </div>
        )}
        {shown.length > 0 && (
          <Masonry
            items={shown}
            get={(t) => ({ key: `${t.board}-${t.postId}`, aspect: aspectOf(t) })}
            render={(t) => <ThreadCard thread={t} showBoard={active === ALL} />}
          />
        )}
      </div>

      <p className="mt-10 text-center text-[12px] text-ink/40">
        Classic views:{' '}
        <a className="underline" href={apiUrl('/boards.html')}>boards</a> ·{' '}
        <a className="underline" href={apiUrl('/overboard.html')}>overboard</a> ·{' '}
        <button type="button" className="underline" onClick={() => navigate('#/discover')}>
          back to the feed
        </button>
      </p>
    </div>
  );
}

function ThreadCard({ thread: t, showBoard }: { thread: ChanThread; showBoard: boolean }) {
  const file = t.files[0];
  const title = t.subject || (t.nomarkup ? t.nomarkup.split('\n')[0].slice(0, 80) : `No. ${t.postId}`);
  const snippet = t.subject && t.nomarkup ? t.nomarkup : t.nomarkup?.split('\n').slice(1).join(' ');
  return (
    <a
      href={threadUrl(t)}
      className="group block overflow-hidden rounded-[18px] border border-ink/[0.07] bg-white shadow-[0_1px_2px_rgba(20,19,17,0.04)] transition duration-200 hover:-translate-y-0.5 hover:shadow-[0_18px_40px_-18px_rgba(20,19,17,0.35)]"
    >
      {file ? (
        <div className="relative w-full overflow-hidden bg-ink/[0.04]" style={{ aspectRatio: String(Math.min(2.6, Math.max(0.42, aspectOf(t)))) }}>
          <img
            src={thumbOf(file)}
            alt={title}
            loading="lazy"
            decoding="async"
            className="h-full w-full object-cover transition duration-500 group-hover:scale-[1.03]"
          />
          {t.files.length + (t.replyfiles ?? 0) > 1 && (
            <span className="absolute right-2 top-2 rounded-full bg-black/55 px-2 py-0.5 text-[11px] font-semibold text-white backdrop-blur">
              {t.files.length + (t.replyfiles ?? 0)} images
            </span>
          )}
        </div>
      ) : (
        <div className="bg-[#f3f0e8] px-4 pb-2 pt-5 font-serif text-[22px] leading-[1.1] text-[#141311]">“{title}”</div>
      )}
      <div className="px-3.5 pb-3 pt-2.5">
        {file && <p className="line-clamp-2 text-[14px] font-semibold leading-snug text-[#141311]">{title}</p>}
        {snippet && <p className="mt-1 line-clamp-3 text-[13px] leading-snug text-ink/60">{snippet}</p>}
        <div className="mt-2 flex items-center gap-2 text-[11.5px] font-medium text-ink/45">
          {showBoard && <span className="rounded-full bg-ink/[0.06] px-2 py-0.5 text-ink/70">/{t.board}/</span>}
          <span className="inline-flex items-center gap-1">
            <MessageSquare className="h-3.5 w-3.5" /> {t.replyposts ?? 0}
          </span>
          <span>{relTime(Date.parse(t.bumped ?? t.date))}</span>
          <ArrowUpRight className="ml-auto h-3.5 w-3.5 opacity-0 transition group-hover:opacity-100" />
        </div>
      </div>
    </a>
  );
}
