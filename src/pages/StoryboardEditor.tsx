import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  Copy,
  Download,
  GripVertical,
  ImagePlus,
  Pause,
  Play,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import type { AspectId, Board, SavedImage, Shot } from '../types';
import { EditorTopBar } from '../components/EditorTopBar';
import { ImagePicker } from '../components/ImagePicker';
import { Spinner, Wordmark } from '../components/primitives';
import { ASPECTS, BOARD_KIND_META, aspectRatio, newShot } from '../lib/boards';
import { insightFor } from '../lib/colors';
import { exportStoryboardPng } from '../lib/export';
import { imageSrc } from '../lib/image';
import { discoverHash } from '../lib/router';
import { useWorkspace } from '../lib/store';
import { useUI } from '../lib/ui-context';
import { clamp, cx, formatDuration, uid } from '../lib/utils';

/* ------------------------------------------------------------------ */
/* Present mode                                                        */
/* ------------------------------------------------------------------ */

function useFitSize(ratio: number) {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const cw = el.clientWidth;
      const ch = el.clientHeight;
      const w = Math.min(cw, ch * ratio);
      const h = w / ratio;
      setSize({ w: Math.max(0, Math.floor(w)), h: Math.max(0, Math.floor(h)) });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ratio]);
  return { ref, size };
}

function StoryboardPresent({ board, onClose }: { board: Board; onClose: () => void }) {
  const workspace = useWorkspace();
  const shots = board.shots;
  const ratio = aspectRatio(board.aspect);
  const { ref: fitRef, size } = useFitSize(ratio);
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [progress, setProgress] = useState(0);
  const progressRef = useRef(0);
  const lastTickRef = useRef(0);
  const safeIndex = Math.min(index, Math.max(0, shots.length - 1));
  const shot = shots[safeIndex];
  const img = shot?.imageId ? workspace.images[shot.imageId] : undefined;

  const go = useCallback(
    (dir: number) => {
      progressRef.current = 0;
      setProgress(0);
      setIndex((i) => {
        if (!shots.length) return 0;
        const next = i + dir;
        if (next < 0) return 0;
        if (next > shots.length - 1) return shots.length - 1;
        return next;
      });
    },
    [shots.length],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        go(1);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        go(-1);
      } else if (e.key === ' ') {
        e.preventDefault();
        setPlaying((p) => !p);
      }
    };
    window.addEventListener('keydown', onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [go, onClose]);

  useEffect(() => {
    if (!playing || !shot) return;
    lastTickRef.current = performance.now();
    const id = window.setInterval(() => {
      const now = performance.now();
      const dt = (now - lastTickRef.current) / 1000;
      lastTickRef.current = now;
      const dur = Math.max(0.5, shot.duration || 3);
      const next = progressRef.current + dt / dur;
      if (next >= 1) {
        if (safeIndex < shots.length - 1) {
          progressRef.current = 0;
          setProgress(0);
          setIndex(safeIndex + 1);
        } else {
          progressRef.current = 1;
          setProgress(1);
          setPlaying(false);
        }
      } else {
        progressRef.current = next;
        setProgress(next);
      }
    }, 60);
    return () => window.clearInterval(id);
  }, [playing, safeIndex, shot, shots.length]);

  if (!shots.length) return null;

  return (
    <div className="fixed inset-0 z-[95] flex flex-col bg-[#f6f4ef] text-ink animate-fade">
      <div className="flex h-14 shrink-0 items-center justify-between px-4 sm:px-6">
        <div className="flex items-center gap-3">
          <Wordmark compact />
          <span className="font-mono text-[10px] uppercase tracking-[0.2em] text-ink/35">
            Presenting
          </span>
          <span className="hidden truncate font-serif text-lg text-ink/80 sm:inline">
            {board.name}
          </span>
        </div>
        <div className="flex items-center gap-3">
          <span className="font-mono text-[11px] tracking-[0.1em] text-ink/45">
            {String(safeIndex + 1).padStart(2, '0')} / {String(shots.length).padStart(2, '0')}
          </span>
          <button
            type="button"
            onClick={onClose}
            className="flex h-9 items-center gap-2 rounded-full border border-ink/12 bg-ink/[0.04] px-3.5 text-xs font-medium text-ink/70 transition hover:bg-ink/10 hover:text-ink"
          >
            <X className="h-3.5 w-3.5" />
            Exit
          </button>
        </div>
      </div>

      <div ref={fitRef} className="flex min-h-0 flex-1 items-center justify-center px-4 sm:px-8">
        <div
          className="relative overflow-hidden rounded-lg bg-[#fdfcf9] shadow-[0_40px_120px_-30px_rgba(20,19,17,0.22)] ring-1 ring-ink/10"
          style={{ width: size.w || '80%', height: size.h || '60%' }}
        >
          {img ? (
            <img
              key={shot.id + img.id}
              src={imageSrc(img, 'full')}
              alt={shot.title || img.title}
              draggable={false}
              className="h-full w-full object-cover animate-fade"
            />
          ) : (
            <div className="flex h-full w-full flex-col items-center justify-center gap-2 bg-[radial-gradient(circle_at_30%_20%,#1f1b18,#0c0c0e_65%)]">
              <span className="font-mono text-xs uppercase tracking-[0.24em] text-ink/30">
                Frame {String(safeIndex + 1).padStart(2, '0')}
              </span>
              <span className="font-serif text-3xl text-ink/40">No image yet</span>
            </div>
          )}
          <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/35 via-transparent to-black/10" />
          <span className="absolute left-4 top-4 rounded-lg bg-[#ff5a2c] px-2.5 py-1 font-mono text-xs font-bold text-[#190b05] shadow-lg">
            {String(safeIndex + 1).padStart(2, '0')}
          </span>
        </div>
      </div>

      <div className="mx-auto w-full max-w-4xl shrink-0 px-5 pb-5 pt-4 sm:px-8 sm:pb-7">
        <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
          <div className="min-w-0 flex-1">
            <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-ink/40">
              Shot {String(safeIndex + 1).padStart(2, '0')}
              {shot.camera.trim() ? ` · ${shot.camera.trim()}` : ''}
              {` · ${Math.round((shot.duration || 3) * 10) / 10}s`}
            </p>
            <h2 className="mt-1.5 font-serif text-[30px] leading-[1.02] tracking-[-0.01em] text-[#141311] sm:text-[36px]">
              {shot.title.trim() || img?.title || `Frame ${String(safeIndex + 1).padStart(2, '0')}`}
            </h2>
            {shot.action.trim() && (
              <p className="mt-2 max-w-[680px] text-sm leading-relaxed text-ink/55">
                {shot.action.trim()}
              </p>
            )}
          </div>
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => go(-1)}
              disabled={safeIndex === 0}
              className="flex h-11 w-11 items-center justify-center rounded-full border border-ink/12 bg-ink/[0.04] text-ink/75 transition hover:bg-ink/10 hover:text-ink disabled:opacity-25"
              aria-label="Previous shot"
            >
              <ArrowLeft className="h-4.5 w-4.5" />
            </button>
            <button
              type="button"
              onClick={() => {
                if (!playing && safeIndex === shots.length - 1 && progress >= 1) {
                  progressRef.current = 0;
                  setProgress(0);
                  setIndex(0);
                }
                setPlaying((p) => !p);
              }}
              className="flex h-12 w-12 items-center justify-center rounded-full bg-[#ff5a2c] text-white shadow-[0_10px_30px_-8px_rgba(255,90,44,0.6)] transition hover:bg-[#ff6f45] active:scale-95"
              aria-label={playing ? 'Pause' : 'Play'}
            >
              {playing ? <Pause className="h-5 w-5" /> : <Play className="h-5 w-5 translate-x-[1px]" />}
            </button>
            <button
              type="button"
              onClick={() => go(1)}
              disabled={safeIndex >= shots.length - 1}
              className="flex h-11 w-11 items-center justify-center rounded-full border border-ink/12 bg-ink/[0.04] text-ink/75 transition hover:bg-ink/10 hover:text-ink disabled:opacity-25"
              aria-label="Next shot"
            >
              <ArrowRight className="h-4.5 w-4.5" />
            </button>
          </div>
        </div>
        <div className="mt-4 flex items-center gap-3">
          <div className="h-1 flex-1 overflow-hidden rounded-full bg-ink/10">
            <div
              className="h-full rounded-full bg-[#ff5a2c] transition-[width] duration-75"
              style={{
                width: `${clamp(
                  ((safeIndex + (playing || progress > 0 ? progress : 0)) / shots.length) * 100,
                  0,
                  100,
                )}%`,
              }}
            />
          </div>
          <span className="hidden font-mono text-[10px] uppercase tracking-[0.14em] text-ink/30 sm:inline">
            ← → navigate · space play
          </span>
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Shot card                                                           */
/* ------------------------------------------------------------------ */

function ShotCard({
  shot,
  index,
  total,
  board,
  dragOver,
  dragging,
  onDragStart,
  onDragEnd,
  onDragOverCard,
  onDragLeaveCard,
  onDropCard,
  onPatch,
  onPickImage,
  onRemove,
  onDuplicate,
  onMove,
  onOpenImage,
}: {
  shot: Shot;
  index: number;
  total: number;
  board: Board;
  dragOver: boolean;
  dragging: boolean;
  onDragStart: (e: React.DragEvent) => void;
  onDragEnd: () => void;
  onDragOverCard: (e: React.DragEvent) => void;
  onDragLeaveCard: () => void;
  onDropCard: (e: React.DragEvent) => void;
  onPatch: (patch: Partial<Shot>, history?: boolean) => void;
  onPickImage: () => void;
  onRemove: () => void;
  onDuplicate: () => void;
  onMove: (dir: number) => void;
  onOpenImage: () => void;
}) {
  const workspace = useWorkspace();
  const cardRef = useRef<HTMLDivElement>(null);
  const img = shot.imageId ? workspace.images[shot.imageId] : undefined;
  const num = String(index + 1).padStart(2, '0');
  const ratio = aspectRatio(board.aspect);

  return (
    <div
      ref={cardRef}
      onDragOver={onDragOverCard}
      onDragLeave={onDragLeaveCard}
      onDrop={onDropCard}
      className={cx(
        'group relative rounded-2xl border bg-[#fdfcf9] p-3 transition duration-200',
        dragOver
          ? 'border-[#ff5a2c] bg-[#ff5a2c]/[0.05] shadow-[0_0_0_3px_rgba(255,90,44,0.15)]'
          : 'border-ink/[0.07] hover:border-ink/15',
        dragging && 'opacity-40',
      )}
    >
      {/* frame */}
      <div
        className="relative w-full overflow-hidden rounded-xl border border-ink/10 bg-[#f6f4ef]"
        style={{ aspectRatio: String(ratio) }}
      >
        {img ? (
          <button
            type="button"
            onClick={onOpenImage}
            className="block h-full w-full cursor-zoom-in"
            aria-label={`Open frame ${num}`}
          >
            <img
              src={imageSrc(img, 'thumb')}
              alt={shot.title || img.title}
              draggable={false}
              className="h-full w-full object-cover transition duration-500 group-hover:scale-[1.015]"
            />
          </button>
        ) : (
          <button
            type="button"
            onClick={onPickImage}
            className="flex h-full w-full flex-col items-center justify-center gap-2 text-ink/35 transition hover:bg-ink/[0.03] hover:text-ink/70"
          >
            <span className="flex h-10 w-10 items-center justify-center rounded-full border border-dashed border-ink/20">
              <ImagePlus className="h-4 w-4" />
            </span>
            <span className="font-mono text-[10px] uppercase tracking-[0.18em]">
              Choose a frame
            </span>
          </button>
        )}
        <span className="pointer-events-none absolute left-3 top-3 flex h-8 min-w-8 items-center justify-center rounded-lg bg-[#ff5a2c] px-2 font-mono text-xs font-bold text-[#190b05] shadow-md">
          {num}
        </span>
        {img && (
          <button
            type="button"
            onClick={onPickImage}
            className="absolute bottom-3 right-3 flex h-8 items-center gap-1.5 rounded-full border border-ink/15 bg-black/55 px-3 text-[11px] font-medium text-white/85 backdrop-blur-md transition hover:bg-black/80 hover:text-white"
          >
            <ImagePlus className="h-3.5 w-3.5" />
            Swap
          </button>
        )}
        {/* hover controls */}
        <div className="absolute right-3 top-3 flex items-center gap-1 opacity-0 transition group-hover:opacity-100 group-focus-within:opacity-100">
          <button
            type="button"
            onClick={() => onMove(-1)}
            disabled={index === 0}
            title="Move earlier"
            aria-label="Move shot earlier"
            className="flex h-8 w-8 items-center justify-center rounded-full border border-ink/15 bg-black/55 text-white/80 backdrop-blur-md transition hover:bg-black/80 hover:text-white disabled:opacity-30"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => onMove(1)}
            disabled={index === total - 1}
            title="Move later"
            aria-label="Move shot later"
            className="flex h-8 w-8 items-center justify-center rounded-full border border-ink/15 bg-black/55 text-white/80 backdrop-blur-md transition hover:bg-black/80 hover:text-white disabled:opacity-30"
          >
            <ArrowRight className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={onDuplicate}
            title="Duplicate shot"
            aria-label="Duplicate shot"
            className="flex h-8 w-8 items-center justify-center rounded-full border border-ink/15 bg-black/55 text-white/80 backdrop-blur-md transition hover:bg-black/80 hover:text-white"
          >
            <Copy className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={onRemove}
            title="Delete shot"
            aria-label="Delete shot"
            className="flex h-8 w-8 items-center justify-center rounded-full border border-ink/15 bg-black/55 text-white/80 backdrop-blur-md transition hover:border-red-400/50 hover:bg-red-500/85 hover:text-white"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
        {/* drag handle */}
        <div
          draggable
          onDragStart={(e) => {
            if (cardRef.current) e.dataTransfer.setDragImage(cardRef.current, 40, 30);
            e.dataTransfer.effectAllowed = 'move';
            e.dataTransfer.setData('text/mosaic-shot', shot.id);
            onDragStart(e);
          }}
          onDragEnd={onDragEnd}
          title="Drag to reorder"
          className="absolute bottom-3 left-3 flex h-8 w-8 cursor-grab items-center justify-center rounded-full border border-ink/15 bg-black/55 text-white/70 opacity-0 backdrop-blur-md transition hover:bg-black/80 hover:text-white active:cursor-grabbing group-hover:opacity-100"
        >
          <GripVertical className="h-3.5 w-3.5" />
        </div>
      </div>

      {/* fields */}
      <div className="mt-3 space-y-1.5 px-0.5">
        <div className="flex items-center gap-2">
          <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-[#d9532a]">
            Shot {num}
          </span>
          <span className="h-px flex-1 bg-ink/[0.06]" />
          <label className="flex items-center gap-1 text-[11px] text-ink/35">
            Duration
            <input
              type="number"
              min={0.5}
              max={120}
              step={0.5}
              value={shot.duration}
              onChange={(e) => {
                const v = parseFloat(e.target.value);
                onPatch({ duration: Number.isFinite(v) ? clamp(v, 0.5, 120) : 3 }, false);
              }}
              className="h-7 w-12 rounded-md border border-ink/10 bg-ink/[0.04] px-1.5 text-right font-mono text-[11px] text-ink/80 outline-none focus:border-[#ff5a2c]/60"
              aria-label="Shot duration in seconds"
            />
            s
          </label>
        </div>
        <input
          value={shot.title}
          onChange={(e) => onPatch({ title: e.target.value.slice(0, 90) }, false)}
          placeholder="Shot title…"
          className="w-full border-0 bg-transparent p-0 text-[17px] font-semibold text-ink/90 placeholder:text-ink/25 outline-none"
        />
        <textarea
          value={shot.action}
          onChange={(e) => onPatch({ action: e.target.value.slice(0, 400) }, false)}
          rows={2}
          placeholder="What happens in this frame — action, expression, motion…"
          className="w-full resize-none border-0 bg-transparent p-0 text-[13px] leading-relaxed text-ink/55 placeholder:text-ink/25 outline-none"
        />
        <div className="flex items-center gap-2 rounded-lg border border-ink/[0.07] bg-ink/[0.025] px-2.5 py-1.5 focus-within:border-[#ff5a2c]/50">
          <span className="shrink-0 font-mono text-[9px] font-semibold uppercase tracking-[0.14em] text-ink/30">
            Camera
          </span>
          <input
            value={shot.camera}
            onChange={(e) => onPatch({ camera: e.target.value.slice(0, 80) }, false)}
            placeholder="Wide — slow push in"
            className="min-w-0 flex-1 border-0 bg-transparent text-xs text-ink/70 placeholder:text-ink/25 outline-none"
          />
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Storyboard editor                                                   */
/* ------------------------------------------------------------------ */

export function StoryboardEditor({ board }: { board: Board }) {
  const workspace = useWorkspace();
  const ui = useUI();
  const { updateBoard, checkpointBoard } = workspace;
  const [picker, setPicker] = useState<null | { mode: 'append' } | { mode: 'replace'; shotId: string }>(null);
  const [presenting, setPresenting] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [dragId, setDragId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);

  const shots = board.shots;
  const filled = shots.filter((s) => s.imageId && workspace.images[s.imageId]).length;
  const runtime = shots.reduce((sum, s) => sum + (s.duration || 0), 0);

  const patchShot = useCallback(
    (shotId: string, patch: Partial<Shot>, history = true) => {
      updateBoard(
        board.id,
        (b) => ({
          ...b,
          shots: b.shots.map((s) => (s.id === shotId ? { ...s, ...patch } : s)),
          updatedAt: Date.now(),
        }),
        { history },
      );
    },
    [board.id, updateBoard],
  );

  const addEmptyShot = () => {
    updateBoard(board.id, (b) => ({
      ...b,
      shots: [...b.shots, newShot()],
      updatedAt: Date.now(),
    }));
    ui.toast('Blank shot added');
  };

  const removeShot = (id: string) => {
    updateBoard(board.id, (b) => ({
      ...b,
      shots: b.shots.filter((s) => s.id !== id),
      updatedAt: Date.now(),
    }));
    ui.toast('Shot removed — ⌘Z to undo');
  };

  const duplicateShot = (id: string) => {
    updateBoard(board.id, (b) => {
      const idx = b.shots.findIndex((s) => s.id === id);
      if (idx < 0) return b;
      const copy = { ...b.shots[idx], id: uid('s') };
      const next = [...b.shots];
      next.splice(idx + 1, 0, copy);
      return { ...b, shots: next, updatedAt: Date.now() };
    });
  };

  const moveShot = (id: string, dir: number) => {
    updateBoard(board.id, (b) => {
      const idx = b.shots.findIndex((s) => s.id === id);
      const to = idx + dir;
      if (idx < 0 || to < 0 || to >= b.shots.length) return b;
      const next = [...b.shots];
      [next[idx], next[to]] = [next[to], next[idx]];
      return { ...b, shots: next, updatedAt: Date.now() };
    });
  };

  const reorderShot = (fromId: string, toId: string) => {
    if (fromId === toId) return;
    updateBoard(board.id, (b) => {
      const from = b.shots.findIndex((s) => s.id === fromId);
      const to = b.shots.findIndex((s) => s.id === toId);
      if (from < 0 || to < 0) return b;
      const next = [...b.shots];
      const [moved] = next.splice(from, 1);
      next.splice(to, 0, moved);
      return { ...b, shots: next, updatedAt: Date.now() };
    });
  };

  const appendImages = (picked: SavedImage[]) => {
    if (!picked.length) return;
    updateBoard(board.id, (b) => {
      let nextShots = [...b.shots];
      let images = [...picked];
      const lone = nextShots.length === 1 ? nextShots[0] : null;
      if (
        lone &&
        !lone.imageId &&
        !lone.title.trim() &&
        !lone.action.trim() &&
        !lone.camera.trim()
      ) {
        nextShots = [{ ...lone, imageId: images[0].id }];
        images = images.slice(1);
      }
      for (const img of images) nextShots.push(newShot(img.id));
      return { ...b, shots: nextShots, updatedAt: Date.now() };
    });
    ui.toast(`${picked.length} ${picked.length === 1 ? 'frame' : 'frames'} added`, { tone: 'success' });
  };

  const replaceImage = (shotId: string, img: SavedImage) => {
    patchShot(shotId, { imageId: img.id });
  };

  const onExport = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      await exportStoryboardPng(board, workspace.images);
      ui.toast('Storyboard sheet exported as PNG', { tone: 'success' });
    } catch (err) {
      ui.toast(err instanceof Error ? err.message : 'Export failed', { tone: 'error' });
    } finally {
      setExporting(false);
    }
  };

  const canPresent = shots.some((s) => s.imageId);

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
          onClick={() => setPresenting(true)}
          disabled={!canPresent}
          className="inline-flex h-9 items-center gap-2 rounded-lg border border-ink/12 bg-ink/[0.04] px-3.5 text-[13px] font-medium text-ink/80 transition hover:border-ink/25 hover:bg-ink/[0.08] hover:text-ink disabled:cursor-not-allowed disabled:opacity-35"
        >
          <Play className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">Present</span>
        </button>
        <button
          type="button"
          onClick={onExport}
          disabled={exporting || filled === 0}
          className="inline-flex h-9 items-center gap-2 rounded-lg bg-[#ff5a2c] px-3.5 text-[13px] font-semibold text-[#180b05] transition hover:bg-[#ff6f45] active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40"
        >
          {exporting ? <Spinner className="h-3.5 w-3.5" /> : <Download className="h-3.5 w-3.5" />}
          <span className="hidden sm:inline">Export sheet</span>
        </button>
      </EditorTopBar>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-[1420px] px-4 pb-24 pt-7 sm:px-8">
          {/* header */}
          <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-4">
            <div className="min-w-0 flex-1">
              <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.2em] text-[#d9532a]">
                {BOARD_KIND_META.storyboard.label} · {shots.length} {shots.length === 1 ? 'frame' : 'frames'} ·{' '}
                {formatDuration(runtime)} runtime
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
                placeholder="Add a logline or treatment note…"
                className="mt-2 w-full max-w-[680px] border-0 bg-transparent p-0 text-sm text-ink/50 placeholder:text-ink/25 outline-none focus:text-ink/80"
              />
            </div>
            <div className="flex flex-wrap items-center gap-2.5">
              <label className="flex items-center gap-2 text-xs text-ink/40">
                <span className="font-mono text-[10px] font-medium uppercase tracking-[0.16em] text-ink/30">
                  Frame ratio
                </span>
                <span className="relative">
                  <select
                    value={board.aspect}
                    onChange={(e) =>
                      updateBoard(board.id, (b) => ({
                        ...b,
                        aspect: e.target.value as AspectId,
                        updatedAt: Date.now(),
                      }))
                    }
                    className="h-9 cursor-pointer appearance-none rounded-xl border border-ink/10 bg-[#ffffff] pl-3 pr-8 text-xs font-medium text-ink/80 outline-none transition hover:border-ink/20 focus:border-[#ff5a2c]/60"
                  >
                    {ASPECTS.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.label}
                      </option>
                    ))}
                  </select>
                  <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink/40" />
                </span>
              </label>
              <button
                type="button"
                onClick={() => setPicker({ mode: 'append' })}
                className="inline-flex h-10 items-center gap-2 rounded-xl bg-[#ff5a2c] px-4 text-[13px] font-semibold text-[#180b05] transition hover:bg-[#ff6f45] active:scale-[0.98]"
              >
                <Plus className="h-4 w-4" />
                Add frames
              </button>
            </div>
          </div>

          {shots.length === 0 ? (
            <div className="mt-9 flex flex-col items-center justify-center rounded-3xl border border-dashed border-ink/12 bg-[radial-gradient(circle_at_50%_0%,rgba(255,90,44,0.09),transparent_55%)] px-6 py-20 text-center">
              <span className="flex h-12 w-12 items-center justify-center rounded-2xl border border-ink/10 bg-ink/[0.04] text-[#d9532a]">
                <ImagePlus className="h-5 w-5" />
              </span>
              <h2 className="mt-4 font-serif text-[34px] leading-tight text-[#141311]">
                Every sequence starts with a frame
              </h2>
              <p className="mt-2 max-w-[430px] text-sm leading-relaxed text-ink/45">
                Pull images from your vault or upload some, then add titles, action notes and
                camera moves. Present the board full-screen when it’s time to pitch.
              </p>
              <div className="mt-6 flex flex-wrap justify-center gap-2.5">
                <button
                  type="button"
                  onClick={() => setPicker({ mode: 'append' })}
                  className="inline-flex h-11 items-center gap-2 rounded-xl bg-[#ff5a2c] px-5 text-sm font-semibold text-[#180b05] transition hover:bg-[#ff6f45]"
                >
                  <Plus className="h-4 w-4" />
                  Add frames
                </button>
                <button
                  type="button"
                  onClick={addEmptyShot}
                  className="inline-flex h-11 items-center gap-2 rounded-xl border border-ink/12 bg-ink/[0.04] px-4 text-sm font-medium text-ink/80 transition hover:bg-ink/[0.08]"
                >
                  Add an empty shot
                </button>
              </div>
            </div>
          ) : (
            <>
              <div className="mt-7 grid gap-5 lg:grid-cols-2">
                {shots.map((shot, i) => (
                  <ShotCard
                    key={shot.id}
                    shot={shot}
                    index={i}
                    total={shots.length}
                    board={board}
                    dragging={dragId === shot.id}
                    dragOver={dragOverId === shot.id && dragId !== null && dragId !== shot.id}
                    onDragStart={() => {
                      checkpointBoard(board.id);
                      setDragId(shot.id);
                    }}
                    onDragEnd={() => {
                      setDragId(null);
                      setDragOverId(null);
                    }}
                    onDragOverCard={(e) => {
                      if (!dragId) return;
                      e.preventDefault();
                      e.dataTransfer.dropEffect = 'move';
                      if (dragOverId !== shot.id) setDragOverId(shot.id);
                    }}
                    onDragLeaveCard={() => {
                      if (dragOverId === shot.id) setDragOverId(null);
                    }}
                    onDropCard={(e) => {
                      e.preventDefault();
                      const fromId = e.dataTransfer.getData('text/mosaic-shot') || dragId;
                      setDragOverId(null);
                      setDragId(null);
                      if (fromId && fromId !== shot.id) reorderShot(fromId, shot.id);
                    }}
                    onPatch={(patch, history) => patchShot(shot.id, patch, history)}
                    onPickImage={() => setPicker({ mode: 'replace', shotId: shot.id })}
                    onRemove={() => removeShot(shot.id)}
                    onDuplicate={() => duplicateShot(shot.id)}
                    onMove={(dir) => moveShot(shot.id, dir)}
                    onOpenImage={() => {
                      const img = shot.imageId ? workspace.images[shot.imageId] : undefined;
                      if (img) ui.openLightbox([img], 0);
                    }}
                  />
                ))}
              </div>

              <div className="mt-5 grid gap-4 sm:grid-cols-2">
                <button
                  type="button"
                  onClick={addEmptyShot}
                  className="flex min-h-[96px] items-center justify-center gap-2 rounded-2xl border border-dashed border-ink/12 bg-ink/[0.015] text-sm font-medium text-ink/45 transition hover:border-ink/25 hover:bg-ink/[0.04] hover:text-ink/80"
                >
                  <Plus className="h-4 w-4" />
                  Add an empty shot
                </button>
                <button
                  type="button"
                  onClick={() => setPicker({ mode: 'append' })}
                  className="flex min-h-[96px] items-center justify-center gap-2 rounded-2xl border border-dashed border-[#ff5a2c]/35 bg-[#ff5a2c]/[0.035] text-sm font-medium text-[#d9532a] transition hover:border-[#ff5a2c]/70 hover:bg-[#ff5a2c]/[0.08] hover:text-ink"
                >
                  <ImagePlus className="h-4 w-4" />
                  Add frames from vault or upload
                </button>
              </div>
            </>
          )}

          {shots.length > 0 && filled === 0 && (
            <p className="mt-8 text-center text-xs text-ink/30">
              Tip: click any empty frame to pick an image, or drag the grip on a filled frame to
              reorder the sequence. Want more variety?{' '}
              <a
                href={discoverHash('cinematic')}
                className="text-[#d9532a] underline decoration-[#ff8a68]/30 underline-offset-2 hover:text-[#b8451f]"
              >
                Search the open web
              </a>
              .
            </p>
          )}
        </div>
      </div>

      {picker && (
        <ImagePicker
          title={picker.mode === 'append' ? 'Add frames' : 'Choose a frame'}
          multiple={picker.mode === 'append'}
          actionLabel={picker.mode === 'append' ? 'Add frames' : 'Use this frame'}
          onClose={() => setPicker(null)}
          onPick={(picked) => {
            if (picker.mode === 'append') appendImages(picked);
            else if (picked[0]) replaceImage(picker.shotId, picked[0]);
          }}
        />
      )}

      {presenting && <StoryboardPresent board={board} onClose={() => setPresenting(false)} />}
    </div>
  );
}
