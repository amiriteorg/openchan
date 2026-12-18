import { useCallback, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  Download,
  GripVertical,
  Maximize2,
  Plus,
  Trash2,
} from 'lucide-react';
import type { Board, SavedImage } from '../types';
import { EditorTopBar } from '../components/EditorTopBar';
import { ImagePicker } from '../components/ImagePicker';
import { Spinner } from '../components/primitives';
import { BOARD_KIND_META } from '../lib/boards';
import {
  allTagsOf,
  colorOrder,
  insightFor,
  useAnalysisVersion,
} from '../lib/colors';
import { exportImageboardPng } from '../lib/export';
import { imageSrc } from '../lib/image';
import { discoverHash, navigate } from '../lib/router';
import { sourceShort, sourceTint } from '../lib/sources';
import { useWorkspace } from '../lib/store';
import { useUI } from '../lib/ui-context';
import { cx, relTime } from '../lib/utils';

type BoardSort = 'manual' | 'newest' | 'title' | 'color' | 'source';

const SORTS: { id: BoardSort; label: string }[] = [
  { id: 'manual', label: 'Manual order' },
  { id: 'newest', label: 'Recently saved' },
  { id: 'title', label: 'Title A–Z' },
  { id: 'color', label: 'Colour sweep' },
  { id: 'source', label: 'Source' },
];

const COLUMN_OPTIONS = [2, 3, 4, 5];

export function ImageboardEditor({ board }: { board: Board }) {
  const workspace = useWorkspace();
  const ui = useUI();
  const { updateBoard } = workspace;
  const [pickerOpen, setPickerOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [activeTag, setActiveTag] = useState<string | null>(null);
  const [sort, setSort] = useState<BoardSort>('manual');
  const [dragId, setDragId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);
  const analysisVersion = useAnalysisVersion();
  void analysisVersion;

  const tagCounts = useMemo(() => {
    const counts = new Map<string, { label: string; count: number; custom: boolean }>();
    for (const id of board.imageIds) {
      const img = workspace.images[id];
      if (!img) continue;
      for (const t of allTagsOf(img)) {
        const key = t.toLowerCase();
        const entry = counts.get(key);
        if (entry) {
          entry.count++;
          if (img.customTags.includes(t)) entry.custom = true;
        } else {
          counts.set(key, { label: t, count: 1, custom: img.customTags.includes(t) });
        }
      }
    }
    return [...counts.entries()]
      .map(([key, v]) => ({ key, ...v }))
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
      .slice(0, 16);
  }, [board.imageIds, workspace.images]);

  const displayImages = useMemo(() => {
    void analysisVersion;
    let list = board.imageIds
      .map((id) => workspace.images[id])
      .filter((x): x is SavedImage => !!x);
    if (activeTag) {
      list = list.filter((img) => allTagsOf(img).some((t) => t.toLowerCase() === activeTag));
    }
    if (sort === 'newest') list = [...list].sort((a, b) => b.savedAt - a.savedAt);
    else if (sort === 'title') list = [...list].sort((a, b) => a.title.localeCompare(b.title));
    else if (sort === 'source')
      list = [...list].sort(
        (a, b) => a.sourceName.localeCompare(b.sourceName) || b.savedAt - a.savedAt,
      );
    else if (sort === 'color')
      list = [...list].sort((a, b) => {
        const ia = insightFor(a);
        const ib = insightFor(b);
        const da = colorOrder(ia.family);
        const db = colorOrder(ib.family);
        if (da !== db) return da - db;
        return ia.hue - ib.hue || ia.lightness - ib.lightness;
      });
    return list;
  }, [activeTag, analysisVersion, board.imageIds, sort, workspace.images]);

  const canReorder = sort === 'manual' && !activeTag;

  const appendImages = (picked: SavedImage[]) => {
    if (!picked.length) return;
    let added = 0;
    updateBoard(board.id, (b) => {
      const next = [...b.imageIds];
      for (const img of picked) {
        if (!next.includes(img.id)) {
          next.push(img.id);
          added++;
        }
      }
      if (!added) return b;
      return { ...b, imageIds: next, updatedAt: Date.now() };
    });
    setActiveTag(null);
    if (added < picked.length) {
      ui.toast(`${added} added · ${picked.length - added} already on the board`, { tone: 'success' });
    } else {
      ui.toast(`${added} ${added === 1 ? 'image' : 'images'} added`, { tone: 'success' });
    }
  };

  const removeFromBoard = (id: string) => {
    updateBoard(board.id, (b) => ({
      ...b,
      imageIds: b.imageIds.filter((x) => x !== id),
      updatedAt: Date.now(),
    }));
    ui.toast('Removed from imageboard — ⌘Z to undo');
  };

  const reorder = (fromId: string, toId: string) => {
    if (fromId === toId) return;
    updateBoard(board.id, (b) => {
      const from = b.imageIds.indexOf(fromId);
      const to = b.imageIds.indexOf(toId);
      if (from < 0 || to < 0) return b;
      const next = [...b.imageIds];
      next.splice(from, 1);
      next.splice(to, 0, fromId);
      return { ...b, imageIds: next, updatedAt: Date.now() };
    });
  };

  const setColumns = (n: number) => {
    updateBoard(board.id, (b) => ({ ...b, columns: n, updatedAt: Date.now() }));
  };

  const onExport = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      await exportImageboardPng(board, workspace.images);
      ui.toast('Imageboard contact sheet exported as PNG', { tone: 'success' });
    } catch (err) {
      ui.toast(err instanceof Error ? err.message : 'Export failed', { tone: 'error' });
    } finally {
      setExporting(false);
    }
  };

  const openAt = (img: SavedImage) => {
    const idx = displayImages.findIndex((x) => x.id === img.id);
    ui.openLightbox(displayImages, idx < 0 ? 0 : idx);
  };

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[#f6f4ef]">
      <EditorTopBar
        board={board}
        canUndo={workspace.canUndo(board.id)}
        canRedo={workspace.canRedo(board.id)}
        onUndo={() => workspace.undoBoard(board.id)}
        onRedo={() => workspace.redoBoard(board.id)}
      >
        <button
          type="button"
          onClick={onExport}
          disabled={exporting || board.imageIds.length === 0}
          className="inline-flex h-9 items-center gap-2 rounded-lg bg-[#ff5a2c] px-3.5 text-[13px] font-semibold text-[#180b05] transition hover:bg-[#ff6f45] active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40"
        >
          {exporting ? <Spinner className="h-3.5 w-3.5" /> : <Download className="h-3.5 w-3.5" />}
          <span className="hidden sm:inline">Export sheet</span>
        </button>
      </EditorTopBar>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-[1520px] px-4 pb-24 pt-7 sm:px-8">
          {/* header */}
          <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-4">
            <div className="min-w-0 flex-1">
              <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.2em] text-[#d9532a]">
                {BOARD_KIND_META.imageboard.label} · {board.imageIds.length}{' '}
                {board.imageIds.length === 1 ? 'image' : 'images'}
                {tagCounts.length > 0 ? ` · ${tagCounts.length} tags` : ''}
              </p>
              <h1 className="mt-2 font-serif text-[40px] leading-[0.98] tracking-[-0.015em] text-[#141311] sm:text-[48px]">
                {board.name}
              </h1>
              <input
                value={board.description}
                onChange={(e) =>
                  updateBoard(
                    board.id,
                    (b) => ({ ...b, description: e.target.value.slice(0, 300) }),
                    { history: false },
                  )
                }
                placeholder="What is this reference wall about?"
                className="mt-2 w-full max-w-[680px] border-0 bg-transparent p-0 text-sm text-ink/50 placeholder:text-ink/25 outline-none focus:text-ink/80"
              />
            </div>
            <button
              type="button"
              onClick={() => setPickerOpen(true)}
              className="inline-flex h-10 items-center gap-2 rounded-xl bg-[#ff5a2c] px-4 text-[13px] font-semibold text-[#180b05] transition hover:bg-[#ff6f45] active:scale-[0.98]"
            >
              <Plus className="h-4 w-4" />
              Add images
            </button>
          </div>

          {board.imageIds.length === 0 ? (
            <div className="mt-9 flex flex-col items-center justify-center rounded-3xl border border-dashed border-ink/12 bg-[radial-gradient(circle_at_50%_0%,rgba(255,90,44,0.09),transparent_55%)] px-6 py-20 text-center">
              <span className="flex h-12 w-12 items-center justify-center rounded-2xl border border-ink/10 bg-ink/[0.04] text-[#d9532a]">
                <Plus className="h-5 w-5" />
              </span>
              <h2 className="mt-4 font-serif text-[34px] leading-tight text-[#141311]">
                Pin up your references
              </h2>
              <p className="mt-2 max-w-[440px] text-sm leading-relaxed text-ink/45">
                An imageboard is a tagged, sortable wall. Add images from your vault or upload
                them, then filter by colour, mood or your own tags.
              </p>
              <div className="mt-6 flex flex-wrap justify-center gap-2.5">
                <button
                  type="button"
                  onClick={() => setPickerOpen(true)}
                  className="inline-flex h-11 items-center gap-2 rounded-xl bg-[#ff5a2c] px-5 text-sm font-semibold text-[#180b05] transition hover:bg-[#ff6f45]"
                >
                  <Plus className="h-4 w-4" />
                  Add images
                </button>
                <button
                  type="button"
                  onClick={() => navigate(discoverHash())}
                  className="inline-flex h-11 items-center gap-2 rounded-xl border border-ink/12 bg-ink/[0.04] px-4 text-sm font-medium text-ink/80 transition hover:bg-ink/[0.08]"
                >
                  Browse the open web
                </button>
              </div>
            </div>
          ) : (
            <>
              {/* toolbar */}
              <div className="mt-7 space-y-3 rounded-2xl border border-ink/[0.07] bg-ink/[0.02] p-3.5">
                <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-[10px] font-medium uppercase tracking-[0.16em] text-ink/30">
                      Sort
                    </span>
                    <div className="relative">
                      <select
                        value={sort}
                        onChange={(e) => setSort(e.target.value as BoardSort)}
                        className="h-9 cursor-pointer appearance-none rounded-xl border border-ink/10 bg-[#ffffff] pl-3 pr-8 text-xs font-medium text-ink/80 outline-none transition hover:border-ink/20 focus:border-[#ff5a2c]/60"
                        aria-label="Sort imageboard"
                      >
                        {SORTS.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.label}
                          </option>
                        ))}
                      </select>
                      <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink/40" />
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-[10px] font-medium uppercase tracking-[0.16em] text-ink/30">
                      Columns
                    </span>
                    <div className="flex rounded-xl border border-ink/10 bg-ink/[0.05] p-0.5">
                      {COLUMN_OPTIONS.map((n) => (
                        <button
                          key={n}
                          type="button"
                          onClick={() => setColumns(n)}
                          className={cx(
                            'h-8 w-9 rounded-lg text-xs font-semibold transition',
                            board.columns === n
                              ? 'bg-[#141311] text-[#f6f4ef]'
                              : 'text-ink/45 hover:text-ink/85',
                          )}
                          aria-pressed={board.columns === n}
                        >
                          {n}
                        </button>
                      ))}
                    </div>
                  </div>
                  <span className="ml-auto text-xs text-ink/35">
                    {displayImages.length} of {board.imageIds.length} shown
                    {canReorder ? ' · drag the grip to reorder' : ''}
                  </span>
                </div>

                {tagCounts.length > 0 && (
                  <>
                    <div className="h-px bg-ink/[0.05]" />
                    <div className="flex items-start gap-2.5">
                      <span className="mt-1.5 hidden w-12 shrink-0 font-mono text-[10px] font-medium uppercase tracking-[0.16em] text-ink/30 sm:block">
                        Tags
                      </span>
                      <div className="no-scrollbar flex flex-1 flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => setActiveTag(null)}
                          className={cx(
                            'rounded-full px-2.5 py-1 text-[11px] font-medium transition',
                            activeTag === null
                              ? 'bg-[#141311] text-[#f6f4ef]'
                              : 'border border-ink/10 text-ink/50 hover:border-ink/25 hover:text-ink',
                          )}
                        >
                          All
                        </button>
                        {tagCounts.map((t) => {
                          const active = activeTag === t.key;
                          return (
                            <button
                              key={t.key}
                              type="button"
                              onClick={() => setActiveTag(active ? null : t.key)}
                              className={cx(
                                'inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium transition',
                                active
                                  ? 'bg-[#ff5a2c] text-white'
                                  : t.custom
                                    ? 'border border-[#ff5a2c]/30 bg-[#ff5a2c]/[0.07] text-[#b8451f] hover:border-[#ff5a2c]/60'
                                    : 'border border-ink/10 text-ink/55 hover:border-ink/25 hover:text-ink',
                              )}
                            >
                              {t.label}
                              <span className={cx('font-mono text-[9px]', active ? 'text-ink/50' : 'text-ink/30')}>
                                {t.count}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </>
                )}
              </div>

              {displayImages.length === 0 ? (
                <div className="mt-8 flex flex-col items-center justify-center rounded-3xl border border-dashed border-ink/10 px-6 py-16 text-center">
                  <p className="font-serif text-3xl text-ink/75">No images carry that tag</p>
                  <p className="mt-2 text-sm text-ink/40">Clear the tag filter to see the whole wall.</p>
                  <button
                    type="button"
                    onClick={() => setActiveTag(null)}
                    className="mt-5 inline-flex h-10 items-center gap-2 rounded-xl bg-[#141311] px-4 text-sm font-semibold text-[#f6f4ef] transition hover:bg-[#e9e5dc]"
                  >
                    Clear filters
                  </button>
                </div>
              ) : (
                <div
                  className="mt-6 grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-[repeat(var(--cols),minmax(0,1fr))]"
                  style={{ ['--cols' as string]: String(board.columns) }}
                >
                  {displayImages.map((img, index) => {
                    const palette = img.palette ?? [];
                    const tags = allTagsOf(img);
                    const tint = sourceTint(img.source);
                    return (
                      <div
                        key={img.id}
                        onDragOver={(e) => {
                          if (!dragId) return;
                          e.preventDefault();
                          e.dataTransfer.dropEffect = 'move';
                          if (dragOverId !== img.id) setDragOverId(img.id);
                        }}
                        onDragLeave={() => {
                          if (dragOverId === img.id) setDragOverId(null);
                        }}
                        onDrop={(e) => {
                          e.preventDefault();
                          const fromId = e.dataTransfer.getData('text/mosaic-tile') || dragId;
                          setDragOverId(null);
                          setDragId(null);
                          if (fromId && fromId !== img.id) reorder(fromId, img.id);
                        }}
                        className={cx(
                          'group animate-tile relative flex flex-col overflow-hidden rounded-2xl border bg-[#fdfcf9] transition duration-200',
                          dragOverId === img.id && dragId !== img.id
                            ? 'border-[#ff5a2c] shadow-[0_0_0_3px_rgba(255,90,44,0.16)]'
                            : 'border-ink/[0.07] hover:border-ink/20 hover:shadow-[0_22px_50px_-26px_rgba(20,19,17,0.22)]',
                          dragId === img.id && 'opacity-40',
                        )}
                        style={{ animationDelay: `${Math.min(index, 12) * 26}ms` }}
                      >
                        <div className="relative aspect-[4/5] w-full overflow-hidden bg-[#efebe3]">
                          <button
                            type="button"
                            onClick={() => openAt(img)}
                            className="block h-full w-full cursor-zoom-in"
                            aria-label={`Open ${img.title}`}
                          >
                            <img
                              src={imageSrc(img, 'thumb')}
                              alt={img.title}
                              loading="lazy"
                              draggable={false}
                              className="h-full w-full object-cover transition duration-500 group-hover:scale-[1.035]"
                            />
                          </button>
                          <div className="pointer-events-none absolute inset-x-0 top-0 h-16 bg-gradient-to-b from-black/50 to-transparent opacity-0 transition group-hover:opacity-100" />
                          <div className="absolute right-2 top-2 flex items-center gap-1.5 opacity-0 transition group-hover:opacity-100 group-focus-within:opacity-100">
                            <button
                              type="button"
                              onClick={() => openAt(img)}
                              title="Inspect image"
                              aria-label="Inspect image"
                              className="flex h-7 w-7 items-center justify-center rounded-full border border-ink/15 bg-black/55 text-white/85 backdrop-blur-md transition hover:bg-black/80 hover:text-white"
                            >
                              <Maximize2 className="h-3 w-3" />
                            </button>
                            <button
                              type="button"
                              onClick={() => removeFromBoard(img.id)}
                              title="Remove from this imageboard"
                              aria-label="Remove from this imageboard"
                              className="flex h-7 w-7 items-center justify-center rounded-full border border-ink/15 bg-black/55 text-white/85 backdrop-blur-md transition hover:border-red-400/50 hover:bg-red-500/85 hover:text-white"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          </div>
                          {canReorder && (
                            <div
                              draggable
                              onDragStart={(e) => {
                                e.dataTransfer.effectAllowed = 'move';
                                e.dataTransfer.setData('text/mosaic-tile', img.id);
                                const card = (e.currentTarget as HTMLElement).closest('.group') as HTMLElement | null;
                                if (card) e.dataTransfer.setDragImage(card, 40, 30);
                                setDragId(img.id);
                              }}
                              onDragEnd={() => {
                                setDragId(null);
                                setDragOverId(null);
                              }}
                              title="Drag to reorder"
                              className="absolute left-2 top-2 flex h-7 w-7 cursor-grab items-center justify-center rounded-full border border-ink/15 bg-black/55 text-white/80 opacity-0 backdrop-blur-md transition hover:bg-black/80 hover:text-white active:cursor-grabbing group-hover:opacity-100"
                            >
                              <GripVertical className="h-3.5 w-3.5" />
                            </div>
                          )}
                          {palette.length > 0 && (
                            <div className="absolute bottom-0 left-0 right-0 flex h-1.5">
                              {palette.slice(0, 6).map((hex, i) => (
                                <span key={`${hex}-${i}`} className="flex-1" style={{ backgroundColor: hex }} />
                              ))}
                            </div>
                          )}
                        </div>
                        <div className="flex flex-1 flex-col p-3.5">
                          <div className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.12em] text-ink/35">
                            <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: tint }} />
                            {sourceShort(img.source)}
                            <span className="ml-auto normal-case tracking-normal text-ink/25">
                              {relTime(img.savedAt)}
                            </span>
                          </div>
                          <button type="button" onClick={() => openAt(img)} className="mt-1.5 text-left">
                            <p className="line-clamp-1 text-sm font-medium text-ink/90">{img.title}</p>
                            <p className="mt-0.5 line-clamp-1 text-xs text-ink/40">
                              {img.creator || 'Unknown maker'}
                            </p>
                          </button>
                          {tags.length > 0 && (
                            <div className="mt-2.5 flex flex-wrap gap-1">
                              {tags.slice(0, 4).map((t) => {
                                const custom = img.customTags.includes(t);
                                const active = activeTag === t.toLowerCase();
                                return (
                                  <button
                                    key={t}
                                    type="button"
                                    onClick={() => setActiveTag(active ? null : t.toLowerCase())}
                                    className={cx(
                                      'rounded-full border px-2 py-0.5 text-[10px] font-medium transition',
                                      active
                                        ? 'border-[#ff5a2c] bg-[#ff5a2c] text-white'
                                        : custom
                                          ? 'border-[#ff5a2c]/35 bg-[#ff5a2c]/10 text-[#b8451f] hover:border-[#ff5a2c]/60'
                                          : 'border-ink/[0.08] text-ink/50 hover:border-ink/25 hover:text-ink/85',
                                    )}
                                  >
                                    {t}
                                  </button>
                                );
                              })}
                              {tags.length > 4 && (
                                <span className="rounded-full px-1.5 py-0.5 text-[10px] text-ink/30">
                                  +{tags.length - 4}
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                  <button
                    type="button"
                    onClick={() => setPickerOpen(true)}
                    className="flex min-h-[220px] flex-col items-center justify-center gap-2.5 rounded-2xl border border-dashed border-ink/12 bg-ink/[0.015] text-ink/40 transition hover:border-[#ff5a2c]/50 hover:bg-[#ff5a2c]/[0.04] hover:text-ink/80"
                  >
                    <span className="flex h-10 w-10 items-center justify-center rounded-full border border-ink/12">
                      <Plus className="h-4 w-4" />
                    </span>
                    <span className="text-sm font-medium">Add more images</span>
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {pickerOpen && (
        <ImagePicker
          title="Add images to the imageboard"
          actionLabel="Add to board"
          onClose={() => setPickerOpen(false)}
          onPick={appendImages}
        />
      )}
    </div>
  );
}
