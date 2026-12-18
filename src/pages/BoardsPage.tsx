import { useMemo, useState } from 'react';
import {
  ArrowRight,
  Copy,
  Plus,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type { Board, BoardKind, CanvasItem, Connector } from '../types';
import { NewBoardModal } from '../components/NewBoardModal';
import { KindIcon, Spinner } from '../components/primitives';
import { searchImages } from '../lib/api';
import {
  BACKGROUNDS,
  BOARD_KIND_META,
  boardImageCount,
  boardPreviewImages,
  boardSummary,
  newConnector,
  newImageItem,
  newNoteItem,
  newSwatchItem,
  newTextItem,
} from '../lib/boards';
import { insightFor } from '../lib/colors';
import { imageSrc } from '../lib/image';
import { boardHash, navigate } from '../lib/router';
import { useWorkspace } from '../lib/store';
import { useUI } from '../lib/ui-context';
import { cx, relTime } from '../lib/utils';

/* ------------------------------------------------------------------ */
/* Preview collages                                                    */
/* ------------------------------------------------------------------ */

function MoodboardPreview({ board }: { board: Board }) {
  const workspace = useWorkspace();
  const imgs = boardPreviewImages(board, 4, workspace.images);
  const bg = BACKGROUNDS.find((b) => b.id === board.bg) ?? BACKGROUNDS[0];
  const slots = [
    'left-[7%] top-[12%] h-[58%] w-[38%] -rotate-[4deg]',
    'left-[42%] top-[8%] h-[46%] w-[32%] rotate-[3deg]',
    'left-[62%] top-[42%] h-[48%] w-[30%] -rotate-[2deg]',
    'left-[16%] top-[58%] h-[34%] w-[32%] rotate-[2deg]',
  ];
  return (
    <div
      className="relative h-full w-full overflow-hidden"
      style={{
        backgroundColor: bg.fill,
        backgroundImage:
          bg.pattern === 'dots'
            ? `radial-gradient(${bg.patternColor} 1.2px, transparent 1.2px)`
            : bg.pattern === 'grid'
              ? `linear-gradient(${bg.patternColor} 1px, transparent 1px), linear-gradient(90deg, ${bg.patternColor} 1px, transparent 1px)`
              : undefined,
        backgroundSize: bg.pattern === 'dots' ? '16px 16px' : bg.pattern === 'grid' ? '22px 22px' : undefined,
      }}
    >
      {imgs.length === 0 ? (
        <div className="flex h-full w-full items-center justify-center" style={{ color: bg.mute }}>
          <KindIcon kind="moodboard" className="h-9 w-9 opacity-50" />
        </div>
      ) : (
        imgs.map((img, i) => (
          <div
            key={img.id}
            className={cx(
              'absolute overflow-hidden rounded-lg shadow-[0_12px_28px_-8px_rgba(0,0,0,0.5)] ring-1 ring-black/10 transition duration-500 group-hover:scale-[1.02]',
              slots[i],
            )}
          >
            <img
              src={imageSrc(img, 'thumb')}
              alt=""
              className="h-full w-full object-cover"
              draggable={false}
              loading="lazy"
            />
          </div>
        ))
      )}
      {board.items.some((i) => i.kind === 'note') && (
        <span className="absolute left-[52%] top-[62%] h-6 w-10 rotate-[5deg] rounded-[3px] bg-[#f4e07c] shadow-md" />
      )}
      <span
        className="absolute bottom-2.5 left-2.5 rounded-full px-2 py-0.5 font-mono text-[9px] uppercase tracking-[0.14em] backdrop-blur-sm"
        style={{ backgroundColor: 'rgba(0,0,0,0.35)', color: bg.ink }}
      >
        Canvas
      </span>
    </div>
  );
}

function StoryboardPreview({ board }: { board: Board }) {
  const workspace = useWorkspace();
  const shots = board.shots.slice(0, 3);
  const imgs = shots.map((s) => (s.imageId ? workspace.images[s.imageId] : undefined));
  return (
    <div className="relative h-full w-full overflow-hidden bg-[#fdfcf9]">
      <div className="absolute inset-0 bg-[radial-gradient(circle_at_30%_20%,rgba(255,90,44,0.12),transparent_55%)]" />
      <div className="relative flex h-full w-full items-center gap-2.5 px-4 pb-6 pt-4">
        {[0, 1, 2].map((i) => {
          const img = imgs[i];
          return (
            <div
              key={i}
              className={cx(
                'relative min-w-0 flex-1 overflow-hidden rounded-md border',
                i === 1 ? 'aspect-video' : 'aspect-video',
                img ? 'border-ink/12 bg-[#1b1b20]' : 'border-dashed border-ink/12 bg-ink/[0.025]',
              )}
            >
              {img ? (
                <img
                  src={imageSrc(img, 'thumb')}
                  alt=""
                  className="h-full w-full object-cover"
                  draggable={false}
                  loading="lazy"
                />
              ) : (
                <span className="flex h-full w-full items-center justify-center font-mono text-[10px] text-ink/20">
                  {String(i + 1).padStart(2, '0')}
                </span>
              )}
              <span className="absolute left-1.5 top-1.5 rounded bg-black/65 px-1.5 py-0.5 font-mono text-[9px] font-semibold text-white/80 backdrop-blur-sm">
                {String(i + 1).padStart(2, '0')}
              </span>
            </div>
          );
        })}
      </div>
      <div className="absolute inset-x-4 bottom-4 h-1 rounded-full bg-ink/[0.07]">
        <div className="h-full w-1/3 rounded-full bg-[#ff5a2c]" />
      </div>
      <div className="absolute bottom-2.5 left-2.5 font-mono text-[9px] uppercase tracking-[0.14em] text-ink/35">
        Sequence
      </div>
    </div>
  );
}

function ImageboardPreview({ board }: { board: Board }) {
  const workspace = useWorkspace();
  const imgs = boardPreviewImages(board, 6, workspace.images);
  return (
    <div className="relative h-full w-full overflow-hidden bg-[#fdfcf9] p-3.5">
      {imgs.length === 0 ? (
        <div className="flex h-full w-full items-center justify-center rounded-lg border border-dashed border-ink/10 text-ink/20">
          <KindIcon kind="imageboard" className="h-9 w-9 opacity-60" />
        </div>
      ) : (
        <div className="grid h-full w-full grid-cols-3 grid-rows-2 gap-1.5">
          {Array.from({ length: 6 }).map((_, i) => {
            const img = imgs[i];
            return (
              <div
                key={i}
                className={cx(
                  'overflow-hidden rounded-md bg-ink/[0.04]',
                  !img && 'border border-dashed border-ink/[0.07]',
                )}
              >
                {img && (
                  <img
                    src={imageSrc(img, 'thumb')}
                    alt=""
                    className="h-full w-full object-cover"
                    draggable={false}
                    loading="lazy"
                  />
                )}
              </div>
            );
          })}
        </div>
      )}
      <span className="absolute bottom-2.5 left-2.5 rounded-full bg-black/55 px-2 py-0.5 font-mono text-[9px] uppercase tracking-[0.14em] text-white/75 backdrop-blur-sm">
        Grid
      </span>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Board card                                                          */
/* ------------------------------------------------------------------ */

function BoardCard({
  board,
  onDuplicate,
  onDelete,
}: {
  board: Board;
  onDuplicate: () => void;
  onDelete: () => void;
}) {
  const [confirm, setConfirm] = useState(false);
  const meta = BOARD_KIND_META[board.kind];

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={() => navigate(boardHash(board.id))}
      onKeyDown={(e) => {
        if (e.key === 'Enter') navigate(boardHash(board.id));
      }}
      className="group relative flex cursor-pointer flex-col overflow-hidden rounded-[20px] border border-ink/[0.07] bg-[#fdfcf9] text-left transition duration-300 hover:-translate-y-1 hover:border-ink/20 hover:shadow-[0_28px_60px_-28px_rgba(20,19,17,0.22)]"
    >
      <div className="relative aspect-[16/10] w-full overflow-hidden border-b border-ink/[0.06]">
        {board.kind === 'moodboard' && <MoodboardPreview board={board} />}
        {board.kind === 'storyboard' && <StoryboardPreview board={board} />}
        {board.kind === 'imageboard' && <ImageboardPreview board={board} />}
        <div className="absolute right-2.5 top-2.5 z-10 flex items-center gap-1.5 opacity-0 transition group-hover:opacity-100">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onDuplicate();
            }}
            title="Duplicate board"
            aria-label="Duplicate board"
            className="flex h-8 w-8 items-center justify-center rounded-full border border-ink/15 bg-black/55 text-white/80 backdrop-blur-md transition hover:bg-black/80 hover:text-white"
          >
            <Copy className="h-3.5 w-3.5" />
          </button>
          {confirm ? (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onDelete();
              }}
              onMouseLeave={() => setConfirm(false)}
              className="flex h-8 items-center rounded-full border border-red-500/40 bg-red-500 px-3 text-xs font-semibold text-white backdrop-blur-md transition hover:bg-red-600"
            >
              Delete?
            </button>
          ) : (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setConfirm(true);
              }}
              title="Delete board"
              aria-label="Delete board"
              className="flex h-8 w-8 items-center justify-center rounded-full border border-ink/15 bg-black/55 text-white/80 backdrop-blur-md transition hover:border-red-400/50 hover:bg-red-500/80 hover:text-white"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      <div className="flex flex-1 flex-col p-4">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-ink/40">
            <KindIcon kind={board.kind} className="h-3.5 w-3.5 text-[#d9532a]" />
            {meta.label}
          </span>
          <span className="text-[11px] text-ink/30">{relTime(board.updatedAt)}</span>
        </div>
        <h3 className="mt-2 font-serif text-[24px] leading-[1.05] tracking-[-0.01em] text-[#141311]">
          {board.name}
        </h3>
        <p className="mt-1.5 line-clamp-2 text-[13px] leading-relaxed text-ink/40">
          {board.description || boardSummary(board)}
        </p>
        <div className="mt-3 flex items-center justify-between text-[11px] text-ink/35">
          <span>{boardSummary(board)}</span>
          <span className="flex h-6 w-6 items-center justify-center rounded-full bg-ink/[0.04] text-ink/40 transition group-hover:bg-[#ff5a2c] group-hover:text-[#190b05]">
            <ArrowRight className="h-3 w-3" />
          </span>
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Starter board                                                       */
/* ------------------------------------------------------------------ */

const STARTER_SLOTS = [
  { x: 620, y: 80, w: 310, h: 380 },
  { x: 960, y: 80, w: 250, h: 300 },
  { x: 1240, y: 80, w: 220, h: 280 },
  { x: 960, y: 410, w: 290, h: 220 },
  { x: 600, y: 490, w: 330, h: 250 },
  { x: 1270, y: 390, w: 200, h: 300 },
];

async function buildStarterBoard(workspace: ReturnType<typeof useWorkspace>): Promise<string> {
  const res = await searchImages('bauhaus', 1);
  const picks = res.results.filter((r) => r.thumbUrl).slice(0, STARTER_SLOTS.length);
  if (!picks.length) throw new Error('No images came back — try again in a moment');
  const items: CanvasItem[] = [];
  const connectors: Connector[] = [];
  const saved = picks.map((p) => workspace.ensureSaved(p));
  const title = newTextItem(80, 84, 1, '#1b1915', 'Bauhaus,\nunpacked');
  title.x = 76;
  title.y = 74;
  title.w = 470;
  title.h = 168;
  title.size = 76;
  title.rotation = 0;
  items.push(title);
  const note = newNoteItem(204, 340, 2, '#1b1915',
    'A starter board.\nMove the tiles, add a note, or swap in your own references.');
  note.x = 80;
  note.y = 276;
  note.w = 248;
  note.h = 164;
  note.rotation = -2;
  items.push(note);
  const swatchColors: string[] = [];
  for (const s of saved) {
    const p = insightFor(s).palette;
    for (const c of p) if (!swatchColors.includes(c) && swatchColors.length < 4) swatchColors.push(c);
  }
  if (swatchColors.length < 4) swatchColors.push('#dd3b26', '#f0c33c', '#1f4dbb', '#1b1915');
  const swatch = newSwatchItem(80 + 184, 570, 3, swatchColors.slice(0, 4), false);
  swatch.x = 80;
  swatch.y = 512;
  swatch.w = 368;
  swatch.h = 112;
  items.push(swatch);
  picks.forEach((p, i) => {
    const slot = STARTER_SLOTS[i];
    items.push(newImageItem(saved[i].id, slot.x, slot.y, slot.w, slot.h, 10 + i));
  });
  const firstImageItem = items.find((it) => it.kind === 'image');
  if (firstImageItem) {
    const cn = newConnector(note.id, firstImageItem.id, '#1b1915', 'arrow');
    connectors.push(cn);
  }
  const boardId = workspace.createBoard('moodboard', 'Bauhaus, unpacked');
  workspace.updateBoard(
    boardId,
    (b) => ({
      ...b,
      bg: 'paper',
      description: 'A starter canvas — geometry, primary colour and useful objects.',
      items,
      connectors,
      updatedAt: Date.now(),
    }),
    { history: false },
  );
  return boardId;
}

/* ------------------------------------------------------------------ */
/* Boards page                                                         */
/* ------------------------------------------------------------------ */

const TABS: { id: 'all' | BoardKind; label: string }[] = [
  { id: 'all', label: 'All boards' },
  { id: 'moodboard', label: 'Moodboards' },
  { id: 'storyboard', label: 'Storyboards' },
  { id: 'imageboard', label: 'Imageboards' },
];

export function BoardsPage() {
  const workspace = useWorkspace();
  const ui = useUI();
  const [tab, setTab] = useState<'all' | BoardKind>('all');
  const [modal, setModal] = useState<{ kind: BoardKind } | null>(null);
  const [starterLoading, setStarterLoading] = useState(false);

  const boards = workspace.boards;
  const counts = useMemo(() => {
    const c: Record<string, number> = { all: boards.length, moodboard: 0, storyboard: 0, imageboard: 0 };
    for (const b of boards) c[b.kind] = (c[b.kind] ?? 0) + 1;
    return c;
  }, [boards]);
  const shown = tab === 'all' ? boards : boards.filter((b) => b.kind === tab);

  const loadStarter = async () => {
    if (starterLoading) return;
    setStarterLoading(true);
    try {
      const id = await buildStarterBoard(workspace);
      ui.toast('Starter board loaded — make it yours', { tone: 'success' });
      navigate(boardHash(id));
    } catch (err) {
      ui.toast(err instanceof Error ? err.message : 'Could not build the starter board', {
        tone: 'error',
      });
    } finally {
      setStarterLoading(false);
    }
  };

  return (
    <div className="mx-auto max-w-[1480px] px-5 pb-20 pt-9 sm:px-8">
      <div className="flex flex-wrap items-end justify-between gap-5">
        <div>
          <p className="font-mono text-[11px] font-medium uppercase tracking-[0.2em] text-[#d9532a]">
            Your studio
          </p>
          <h1 className="mt-2 font-serif text-[48px] leading-[0.95] tracking-[-0.02em] text-[#141311] sm:text-[58px]">
            Boards
          </h1>
          <p className="mt-3 max-w-[460px] text-sm leading-relaxed text-ink/45">
            Moodboards for loose thinking, storyboards for sequence, imageboards for
            reference walls. Everything saves locally as you go.
          </p>
        </div>
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={loadStarter}
            disabled={starterLoading}
            className="inline-flex h-11 items-center gap-2 rounded-xl border border-ink/10 bg-ink/[0.04] px-4 text-sm font-medium text-ink/80 transition hover:border-ink/25 hover:bg-ink/[0.07] hover:text-ink disabled:opacity-60"
          >
            {starterLoading ? <Spinner className="h-4 w-4" /> : <Sparkles className="h-4 w-4 text-[#d9532a]" />}
            {starterLoading ? 'Building…' : 'Load a starter board'}
          </button>
          <button
            type="button"
            onClick={() => setModal({ kind: 'moodboard' })}
            className="inline-flex h-11 items-center gap-2 rounded-xl bg-[#ff5a2c] px-5 text-sm font-semibold text-[#180b05] transition hover:bg-[#ff6f45] active:scale-[0.98]"
          >
            <Plus className="h-4 w-4" />
            New board
          </button>
        </div>
      </div>

      {boards.length > 0 && (
        <div className="mt-8 flex flex-wrap items-center gap-1.5 border-b border-ink/[0.07] pb-3">
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={cx(
                'inline-flex items-center gap-2 rounded-full px-3.5 py-2 text-[13px] font-medium transition',
                tab === t.id
                  ? 'bg-[#141311] text-[#f6f4ef]'
                  : 'text-ink/50 hover:bg-ink/[0.05] hover:text-ink/85',
              )}
            >
              {t.label}
              <span
                className={cx(
                  'font-mono text-[10px]',
                  tab === t.id ? 'text-ink/45' : 'text-ink/30',
                )}
              >
                {counts[t.id] ?? 0}
              </span>
            </button>
          ))}
        </div>
      )}

      {boards.length === 0 ? (
        <div className="mt-10 overflow-hidden rounded-[28px] border border-ink/[0.08] bg-[radial-gradient(circle_at_20%_0%,rgba(255,90,44,0.12),transparent_45%),radial-gradient(circle_at_85%_100%,rgba(80,120,255,0.08),transparent_45%)] bg-[#fdfcf9] px-6 py-12 sm:px-12 sm:py-16">
          <div className="mx-auto max-w-[900px] text-center">
            <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.2em] text-ink/35">
              Nothing pinned yet
            </p>
            <h2 className="mt-3 font-serif text-[38px] leading-[1.02] tracking-[-0.01em] text-[#141311] sm:text-[48px]">
              A blank wall, <em className="italic">for now.</em>
            </h2>
            <p className="mx-auto mt-3 max-w-[480px] text-sm leading-relaxed text-ink/45">
              Pick a format to begin — or let OpenChan pull a starter moodboard together from
              live search results so you can see the canvas in motion.
            </p>
            <div className="mt-8 grid gap-3 text-left sm:grid-cols-3">
              {(['moodboard', 'storyboard', 'imageboard'] as BoardKind[]).map((k) => {
                const meta = BOARD_KIND_META[k];
                return (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setModal({ kind: k })}
                    className="group flex flex-col rounded-2xl border border-ink/[0.08] bg-ink/[0.025] p-4 text-left transition hover:-translate-y-0.5 hover:border-[#ff5a2c]/45 hover:bg-ink/[0.05]"
                  >
                    <span className="flex h-10 w-10 items-center justify-center rounded-xl border border-ink/10 bg-ink/[0.04] text-[#d9532a] transition group-hover:bg-[#ff5a2c] group-hover:text-[#190b05]">
                      <KindIcon kind={k} className="h-[18px] w-[18px]" />
                    </span>
                    <span className="mt-4 font-serif text-[22px] text-[#141311]">{meta.label}</span>
                    <span className="mt-1 text-xs leading-relaxed text-ink/45">{meta.blurb}</span>
                    <span className="mt-4 inline-flex items-center gap-1.5 text-xs font-medium text-[#d9532a]">
                      Start blank <ArrowRight className="h-3.5 w-3.5" />
                    </span>
                  </button>
                );
              })}
            </div>
            <div className="mt-7">
              <button
                type="button"
                onClick={loadStarter}
                disabled={starterLoading}
                className="inline-flex h-11 items-center gap-2 rounded-full border border-ink/12 bg-ink/[0.04] px-5 text-sm font-medium text-ink/80 transition hover:border-ink/25 hover:bg-ink/[0.08] hover:text-ink disabled:opacity-60"
              >
                {starterLoading ? <Spinner className="h-4 w-4" /> : <Sparkles className="h-4 w-4 text-[#d9532a]" />}
                {starterLoading ? 'Pulling images from open sources…' : 'Or build the “Bauhaus, unpacked” starter board'}
              </button>
            </div>
          </div>
        </div>
      ) : shown.length === 0 ? (
        <div className="mt-8 flex flex-col items-center justify-center rounded-3xl border border-dashed border-ink/10 px-6 py-16 text-center">
          <p className="font-serif text-3xl text-ink/75">No {BOARD_KIND_META[tab as BoardKind].plural.toLowerCase()} yet</p>
          <p className="mt-2 max-w-sm text-sm text-ink/40">
            Start one and it will show up here with a live preview.
          </p>
          <button
            type="button"
            onClick={() => setModal({ kind: (tab === 'all' ? 'moodboard' : tab) as BoardKind })}
            className="mt-5 inline-flex h-10 items-center gap-2 rounded-xl bg-[#ff5a2c] px-4 text-sm font-semibold text-[#180b05] transition hover:bg-[#ff6f45]"
          >
            <Plus className="h-4 w-4" />
            New {tab === 'all' ? 'board' : BOARD_KIND_META[tab as BoardKind].label.toLowerCase()}
          </button>
        </div>
      ) : (
        <div className="mt-7 grid gap-5 sm:grid-cols-2 xl:grid-cols-3">
          {shown.map((b) => (
            <BoardCard
              key={b.id}
              board={b}
              onDuplicate={() => {
                const id = workspace.duplicateBoard(b.id);
                if (id) ui.toast(`Duplicated “${b.name}”`);
              }}
              onDelete={() => {
                workspace.deleteBoard(b.id);
                ui.toast(`Deleted “${b.name}”`);
              }}
            />
          ))}
          <button
            type="button"
            onClick={() => setModal({ kind: 'moodboard' })}
            className="group flex min-h-[260px] flex-col items-center justify-center gap-3 rounded-[20px] border border-dashed border-ink/12 bg-ink/[0.015] text-ink/40 transition hover:border-[#ff5a2c]/50 hover:bg-[#ff5a2c]/[0.04] hover:text-ink/80"
          >
            <span className="flex h-11 w-11 items-center justify-center rounded-full border border-ink/12 bg-ink/[0.03] transition group-hover:border-[#ff5a2c] group-hover:bg-[#ff5a2c] group-hover:text-[#190b05]">
              <Plus className="h-5 w-5" />
            </span>
            <span className="font-serif text-xl">Start a new board</span>
          </button>
        </div>
      )}

      {modal && <NewBoardModal initialKind={modal.kind} onClose={() => setModal(null)} />}
    </div>
  );
}
