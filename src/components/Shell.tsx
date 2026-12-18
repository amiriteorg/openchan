import { useEffect, useState, type ReactNode } from 'react';
import {
  Bookmark,
  ChevronRight,
  Compass,
  Database,
  Globe,
  LayoutGrid,
  Menu,
  Plus,
  X,
} from 'lucide-react';
import type { BoardKind, SourceInfo } from '../types';
import { fetchSourcesInfo } from '../lib/api';
import { getApiBase, isNativeApp, normalizeApiBase, setApiBase } from '../lib/apiBase';
import { navigate, type Route } from '../lib/router';
import { SOURCE_META } from '../lib/sources';
import { useWorkspace } from '../lib/store';
import { cx } from '../lib/utils';
import { NewBoardModal } from './NewBoardModal';
import { RatingToggle } from './Rating';
import { KindIcon, ModalShell, Spinner, Wordmark } from './primitives';

const NAV: {
  name: 'discover' | 'public' | 'boards' | 'library' | 'index';
  label: string;
  icon: typeof Compass;
  href: string;
}[] = [
  { name: 'discover', label: 'Discover', icon: Compass, href: '#/discover' },
  { name: 'public', label: 'Chan', icon: Globe, href: '#/public' },
  { name: 'boards', label: 'Boards', icon: LayoutGrid, href: '#/boards' },
  { name: 'library', label: 'Vault', icon: Bookmark, href: '#/library' },
  { name: 'index', label: 'Index', icon: Database, href: '#/index' },
];

function ServerConnection() {
  const native = isNativeApp();
  const [value, setValue] = useState(() => getApiBase());
  const [testing, setTesting] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  if (!native) return null;

  const apply = (next: string) => {
    const base = setApiBase(next);
    setNote(base ? `Saved ${base} — reloading…` : 'Reset to same-origin — reloading…');
    window.setTimeout(() => window.location.reload(), 250);
  };

  const test = async () => {
    setTesting(true);
    setNote(null);
    const base = normalizeApiBase(value);
    try {
      const res = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(5000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = (await res.json()) as { indexSize?: number };
      setNote(`Connected · ${body.indexSize ?? 0} images in the index`);
    } catch {
      setNote('Could not reach that server — check the address and that it is running');
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="mb-4 rounded-xl border border-ink/10 bg-ink/[0.025] p-3.5">
      <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-ink/35">
        Server connection
      </p>
      <p className="mt-1 text-xs leading-relaxed text-ink/45">
        This app talks to your OpenChan server for search, crawling and the image cache. On an
        Android emulator use <code className="font-mono text-[10px] text-ink/65">http://10.0.2.2:5173</code>;
        on a phone use your computer’s LAN address (e.g.{' '}
        <code className="font-mono text-[10px] text-ink/65">http://192.168.1.20:5173</code>) or your
        hosted domain.
      </p>
      <div className="mt-2.5 flex flex-wrap items-center gap-2">
        <input
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') apply(value);
          }}
          placeholder="http://10.0.2.2:5173"
          spellCheck={false}
          autoComplete="off"
          className="h-9 min-w-0 flex-1 rounded-lg border border-ink/10 bg-[#ffffff] px-3 font-mono text-xs text-ink placeholder:text-ink/25 outline-none transition focus:border-[#ff5a2c]/60"
          aria-label="Server base URL"
        />
        <button
          type="button"
          onClick={() => void test()}
          disabled={testing || !normalizeApiBase(value)}
          className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-ink/10 bg-ink/[0.04] px-3 text-xs font-medium text-ink/70 transition hover:bg-ink/10 disabled:opacity-40"
        >
          {testing && <Spinner className="h-3.5 w-3.5" />}
          Test
        </button>
        <button
          type="button"
          onClick={() => apply(value)}
          className="inline-flex h-9 items-center rounded-lg bg-[#141311] px-3.5 text-xs font-semibold text-[#f6f4ef] transition hover:bg-[#24221f]"
        >
          Save &amp; reload
        </button>
      </div>
      {note && <p className="mt-2 text-[11px] leading-relaxed text-ink/55">{note}</p>}
    </div>
  );
}

function SourcesModal({ onClose }: { onClose: () => void }) {
  const [sources, setSources] = useState<SourceInfo[] | null>(null);

  useEffect(() => {
    let alive = true;
    fetchSourcesInfo()
      .then((list) => {
        if (alive) setSources(list);
      })
      .catch(() => {
        if (alive) setSources([]);
      });
    return () => {
      alive = false;
    };
  }, []);

  const enabled = (sources ?? []).filter((s) => s.enabled !== false);
  const keyed = (sources ?? []).filter((s) => s.enabled === false);

  return (
    <ModalShell onClose={onClose} className="max-w-[580px]" label="Sources">
      <div className="overflow-hidden rounded-2xl border border-ink/10 bg-[#fdfcf9] shadow-[0_30px_90px_-20px_rgba(20,19,17,0.22)]">
        <div className="flex items-start justify-between gap-4 border-b border-ink/[0.07] p-5">
          <div>
            <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.18em] text-[#dd5426]">
              Open by default
            </p>
            <h2 className="mt-1 font-serif text-[28px] leading-none text-[#141311]">
              Where the images come from
            </h2>
          </div>
          <button
            onClick={onClose}
            className="flex h-8 w-8 items-center justify-center rounded-full text-ink/45 transition hover:bg-ink/10 hover:text-ink"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="max-h-[56vh] overflow-y-auto p-4">
          <p className="mb-4 px-1 text-sm leading-relaxed text-ink/50">
            OpenChan federates public image APIs and feeds, and the Index page adds an
            indiscriminate web crawler for any site you point it at — no logins, no tracking.
            Every image links back to its source and shows its licence. Raw means straight
            from the archive, unshaped by a recommendation feed.
          </p>
          <ServerConnection />
          {sources === null ? (
            <div className="flex items-center justify-center gap-2 py-10 text-sm text-ink/40">
              <Spinner className="h-4 w-4" /> Checking live sources…
            </div>
          ) : (
            <>
              <p className="mb-2 px-1 font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-ink/35">
                Live now · {enabled.length} {enabled.length === 1 ? 'source' : 'sources'}
              </p>
              <ul className="space-y-1.5">
                {enabled.map((s) => {
                  const meta = SOURCE_META[s.id];
                  return (
                    <li
                      key={s.id}
                      className="flex items-start gap-3 rounded-xl border border-ink/[0.06] bg-ink/[0.02] px-3.5 py-3"
                    >
                      <span
                        className="mt-1.5 h-2 w-2 shrink-0 rounded-full"
                        style={{ backgroundColor: meta?.tint ?? '#a8a29e' }}
                      />
                      <div className="min-w-0 flex-1">
                        <p className="flex flex-wrap items-center gap-2 text-sm font-medium text-ink/85">
                          {s.label}
                          {s.matureCapable && (
                            <span className="rounded-full border border-amber-500/35 bg-amber-400/15 px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-[0.1em] text-amber-800">
                              18+ capable
                            </span>
                          )}
                        </p>
                        <p className="mt-0.5 text-xs leading-relaxed text-ink/45">{s.blurb}</p>
                      </div>
                    </li>
                  );
                })}
              </ul>

              {keyed.length > 0 && (
                <>
                  <p className="mb-2 mt-5 px-1 font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-ink/35">
                    Unlock more sources with API keys
                  </p>
                  <ul className="space-y-1.5">
                    {keyed.map((s) => {
                      const meta = SOURCE_META[s.id];
                      return (
                        <li
                          key={s.id}
                          className="flex items-start gap-3 rounded-xl border border-dashed border-ink/[0.08] px-3.5 py-3"
                        >
                          <span
                            className="mt-1.5 h-2 w-2 shrink-0 rounded-full opacity-50"
                            style={{ backgroundColor: meta?.tint ?? '#a8a29e' }}
                          />
                          <div className="min-w-0 flex-1">
                            <p className="flex flex-wrap items-center gap-2 text-sm font-medium text-ink/65">
                              {s.label}
                              {s.requiresKey && (
                                <code className="rounded bg-ink/[0.06] px-1.5 py-0.5 font-mono text-[10px] text-[#d9532a]">
                                  {s.requiresKey}
                                </code>
                              )}
                            </p>
                            <p className="mt-0.5 text-xs leading-relaxed text-ink/40">{s.blurb}</p>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </>
              )}
            </>
          )}
        </div>
        <div className="border-t border-ink/[0.07] bg-ink/[0.02] px-5 py-3.5 text-xs leading-relaxed text-ink/40">
          SFW by default. An optional 18+ switch unlocks mature-rated results and images from
          adult sites, which are auto-tagged 18+.
        </div>
      </div>
    </ModalShell>
  );
}

function SidebarBody({
  route,
  onNewBoard,
  onSources,
  onNavigate,
}: {
  route: Route;
  onNewBoard: (kind?: BoardKind) => void;
  onSources: () => void;
  onNavigate?: () => void;
}) {
  const workspace = useWorkspace();
  const boards = workspace.boards;

  return (
    <div className="flex h-full min-h-0 flex-col px-3.5 pb-4 pt-5">
      <button
        type="button"
        onClick={() => {
          navigate('#/discover');
          onNavigate?.();
        }}
        className="px-2 text-left"
        aria-label="OpenChan home"
      >
        <Wordmark />
      </button>
      <p className="mt-2 px-2 font-mono text-[9px] uppercase tracking-[0.24em] text-ink/30">
        Visual research studio
      </p>

      <nav className="mt-6 space-y-1">
        {NAV.map((item) => {
          const active = route.name === item.name;
          const Icon = item.icon;
          return (
            <button
              key={item.name}
              type="button"
              onClick={() => {
                navigate(item.href);
                onNavigate?.();
              }}
              className={cx(
                'flex h-10 w-full items-center gap-3 rounded-xl px-3 text-sm font-medium transition',
                active
                  ? 'bg-[#141311] text-[#f6f4ef] shadow-sm'
                  : 'text-ink/60 hover:bg-ink/[0.05] hover:text-ink',
              )}
            >
              <Icon className="h-[18px] w-[18px]" />
              {item.label}
              {active && <span className="ml-auto h-1.5 w-1.5 rounded-full bg-[#ff5a2c]" />}
            </button>
          );
        })}
      </nav>

      <div className="mt-7 flex items-center justify-between px-2">
        <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.18em] text-ink/30">
          Your boards
        </span>
        <button
          type="button"
          onClick={() => onNewBoard('moodboard')}
          title="New board"
          aria-label="New board"
          className="flex h-6 w-6 items-center justify-center rounded-lg text-ink/45 transition hover:bg-ink/10 hover:text-ink"
        >
          <Plus className="h-3.5 w-3.5" />
        </button>
      </div>

      <div className="mt-2 min-h-0 flex-1 space-y-0.5 overflow-y-auto pr-1">
        {boards.length === 0 ? (
          <div className="px-2 py-2">
            <p className="text-xs leading-relaxed text-ink/30">
              Nothing here yet. Start a moodboard, storyboard or imageboard.
            </p>
            <button
              type="button"
              onClick={() => onNewBoard('moodboard')}
              className="mt-2.5 inline-flex items-center gap-1.5 rounded-lg border border-ink/10 px-2.5 py-1.5 text-xs font-medium text-ink/65 transition hover:border-[#ff5a2c]/50 hover:text-ink"
            >
              <Plus className="h-3.5 w-3.5" />
              New board
            </button>
          </div>
        ) : (
          boards.slice(0, 8).map((b) => (
            <button
              key={b.id}
              type="button"
              onClick={() => {
                navigate(`#/board/${encodeURIComponent(b.id)}`);
                onNavigate?.();
              }}
              className={cx(
                'flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[13px] transition',
                route.name === 'board' && route.id === b.id
                  ? 'bg-ink/[0.07] text-ink'
                  : 'text-ink/50 hover:bg-ink/[0.045] hover:text-ink/85',
              )}
            >
              <KindIcon kind={b.kind} className="h-3.5 w-3.5 shrink-0 opacity-70" />
              <span className="truncate">{b.name}</span>
            </button>
          ))
        )}
        {boards.length > 8 && (
          <button
            type="button"
            onClick={() => {
              navigate('#/boards');
              onNavigate?.();
            }}
            className="w-full rounded-lg px-2.5 py-2 text-left text-xs text-ink/35 transition hover:text-ink/70"
          >
            All {boards.length} boards →
          </button>
        )}
      </div>

      <div className="mt-auto shrink-0 space-y-2 pt-4">
        <RatingToggle variant="sidebar" />
        <button
          type="button"
          onClick={onSources}
          className="flex w-full items-center gap-2.5 rounded-xl border border-ink/[0.07] bg-ink/[0.025] px-3 py-2.5 text-left transition hover:border-ink/15 hover:bg-ink/[0.05]"
        >
          <span className="relative flex h-2 w-2 shrink-0">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-500 opacity-50" />
            <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-500" />
          </span>
          <span className="flex-1 text-xs font-medium text-ink/65">Open sources live</span>
          <ChevronRight className="h-3.5 w-3.5 text-ink/30" />
        </button>
        <p className="px-2 text-[10px] leading-relaxed text-ink/25">
          Raw open web, no algorithm. Every image stays credited.
        </p>
      </div>
    </div>
  );
}

export function Shell({ route, children }: { route: Route; children: ReactNode }) {
  const [newBoard, setNewBoard] = useState<{ kind: BoardKind } | null>(null);
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);

  return (
    <div className="flex h-full overflow-hidden bg-[#f6f4ef]">
      <aside className="hidden w-[236px] shrink-0 border-r border-ink/[0.06] bg-[#f8f6f1] md:block">
        <SidebarBody
          route={route}
          onNewBoard={(kind) => setNewBoard({ kind: kind ?? 'moodboard' })}
          onSources={() => setSourcesOpen(true)}
        />
      </aside>

      {mobileOpen && (
        <div className="fixed inset-0 z-[70] md:hidden">
          <div
            className="absolute inset-0 bg-black/65 backdrop-blur-sm animate-fade"
            onClick={() => setMobileOpen(false)}
          />
          <div className="relative h-full w-[272px] border-r border-ink/10 bg-[#f8f6f1] shadow-2xl animate-pop" style={{ paddingTop: 'env(safe-area-inset-top)' }}>
            <button
              type="button"
              onClick={() => setMobileOpen(false)}
              className="absolute right-3 top-4 z-10 flex h-8 w-8 items-center justify-center rounded-full text-ink/50 hover:bg-ink/10 hover:text-ink"
              aria-label="Close menu"
            >
              <X className="h-4 w-4" />
            </button>
            <SidebarBody
              route={route}
              onNewBoard={(kind) => {
                setMobileOpen(false);
                setNewBoard({ kind: kind ?? 'moodboard' });
              }}
              onSources={() => {
                setMobileOpen(false);
                setSourcesOpen(true);
              }}
              onNavigate={() => setMobileOpen(false)}
            />
          </div>
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="glass sticky top-0 z-40 flex min-h-14 shrink-0 items-center justify-between border-b border-ink/[0.06] px-4 pb-1 pt-[env(safe-area-inset-top)] md:hidden">
          <button
            type="button"
            onClick={() => setMobileOpen(true)}
            className="flex h-9 w-9 items-center justify-center rounded-full border border-ink/10 bg-ink/[0.03] text-ink/70 transition active:scale-95"
            aria-label="Open menu"
          >
            <Menu className="h-[18px] w-[18px]" />
          </button>
          <button type="button" onClick={() => navigate('#/discover')} aria-label="OpenChan home">
            <Wordmark />
          </button>
          <button
            type="button"
            onClick={() => setSourcesOpen(true)}
            className="flex h-9 w-9 items-center justify-center rounded-full border border-ink/10 bg-ink/[0.03] text-ink/60 transition active:scale-95"
            aria-label="Sources and server"
          >
            <span className="relative flex h-2 w-2">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-500 opacity-40" />
              <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-500" />
            </span>
          </button>
        </header>
        <main
          id="main-scroll"
          className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain pb-[calc(5.25rem+env(safe-area-inset-bottom))] md:pb-0"
          style={{ WebkitOverflowScrolling: 'touch' }}
        >
          {children}
        </main>

        {/* Floating mobile tab bar */}
        <nav
          className="pointer-events-none fixed inset-x-3 bottom-[max(0.7rem,env(safe-area-inset-bottom))] z-50 md:hidden"
          aria-label="Primary"
        >
          <div className="glass-light pointer-events-auto mx-auto flex max-w-md items-center gap-1 rounded-[22px] border border-ink/10 p-1.5 shadow-[0_18px_50px_-16px_rgba(20,19,17,0.32)]">
            {NAV.map((item) => {
              const active = route.name === item.name;
              const Icon = item.icon;
              return (
                <button
                  key={item.name}
                  type="button"
                  onClick={() => navigate(item.href)}
                  aria-current={active ? 'page' : undefined}
                  className={cx(
                    'flex flex-1 flex-col items-center gap-0.5 rounded-[16px] py-2 text-[10px] font-semibold transition-all duration-200 active:scale-95',
                    active
                      ? 'bg-[#141311] text-[#f6f4ef] shadow-sm'
                      : 'text-ink/50 hover:bg-ink/[0.05] hover:text-ink',
                  )}
                >
                  <Icon className="h-[18px] w-[18px]" />
                  {item.label}
                </button>
              );
            })}
          </div>
        </nav>
      </div>

      {newBoard && (
        <NewBoardModal initialKind={newBoard.kind} onClose={() => setNewBoard(null)} />
      )}
      {sourcesOpen && <SourcesModal onClose={() => setSourcesOpen(false)} />}
    </div>
  );
}
