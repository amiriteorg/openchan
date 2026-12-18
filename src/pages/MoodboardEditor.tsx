import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  AlignHorizontalJustifyCenter,
  AlignHorizontalJustifyEnd,
  AlignHorizontalJustifyStart,
  AlignHorizontalSpaceAround,
  AlignVerticalJustifyCenter,
  AlignVerticalJustifyEnd,
  AlignVerticalJustifyStart,
  AlignVerticalSpaceAround,
  ArrowDown,
  ArrowUp,
  Check,
  Copy,
  CornerDownLeft,
  Download,
  Frame,
  Hand,
  Image as ImageIcon,
  Keyboard,
  Layers,
  Maximize2,
  Minus,
  MousePointer2,
  Palette,
  PanelRight,
  PanelRightClose,
  Plus,
  Sparkles,
  Spline,
  StickyNote,
  Trash2,
  Type,
  Upload,
  X,
} from 'lucide-react';
import type {
  Board,
  CanvasItem,
  Connector,
  FrameItem,
  ImageItem,
  NoteItem,
  SavedImage,
  SwatchItem,
  TextItem,
} from '../types';
import { EditorTopBar } from '../components/EditorTopBar';
import { ImagePicker } from '../components/ImagePicker';
import { ModalShell, Spinner } from '../components/primitives';
import {
  ACCENT,
  BACKGROUNDS,
  CONNECTOR_COLORS,
  FONT_STACKS,
  NOTE_COLORS,
  TEXT_COLORS,
  backgroundOf,
  boundingBox,
  connectorGeometry,
  imageItemSize,
  newConnector,
  newFrameItem,
  newImageItem,
  newNoteItem,
  newSwatchItem,
  newTextItem,
  nextZ,
  noteInk,
  rectsIntersect,
  type RectBox,
} from '../lib/boards';
import {
  analyzeElement,
  getAnalysis,
  insightFor,
  useAnalysis,
} from '../lib/colors';
import { exportMoodboardPng } from '../lib/export';
import { imageSrc } from '../lib/image';
import { navigate } from '../lib/router';
import { useWorkspace } from '../lib/store';
import { SHORTCUTS, QUICK_TAGS } from '../lib/tags';
import { useUI } from '../lib/ui-context';
import {
  clamp,
  cx,
  isTypingTarget,
  normalizeTag,
  relTime,
  uid,
} from '../lib/utils';

type Tool = 'select' | 'hand' | 'note' | 'text' | 'swatch' | 'frame' | 'connect';
type HandleId = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';

interface Viewport {
  x: number;
  y: number;
  scale: number;
}

const MIN_SCALE = 0.12;
const MAX_SCALE = 4;

const TOOL_ITEMS: {
  id: Tool;
  icon: typeof MousePointer2;
  label: string;
  key: string;
  divider?: boolean;
}[] = [
  { id: 'select', icon: MousePointer2, label: 'Select', key: 'V' },
  { id: 'hand', icon: Hand, label: 'Hand / pan', key: 'H' },
  { id: 'note', icon: StickyNote, label: 'Sticky note', key: 'N', divider: true },
  { id: 'text', icon: Type, label: 'Text', key: 'T' },
  { id: 'swatch', icon: Palette, label: 'Colour swatch', key: 'S' },
  { id: 'frame', icon: Frame, label: 'Section frame', key: 'F' },
  { id: 'connect', icon: Spline, label: 'Connector', key: 'C', divider: true },
];

const HANDLES: { id: HandleId; className: string; cursor: string }[] = [
  { id: 'nw', className: '-left-[5px] -top-[5px]', cursor: 'nwse-resize' },
  { id: 'n', className: 'left-1/2 -top-[5px] -translate-x-1/2', cursor: 'ns-resize' },
  { id: 'ne', className: '-right-[5px] -top-[5px]', cursor: 'nesw-resize' },
  { id: 'e', className: '-right-[5px] top-1/2 -translate-y-1/2', cursor: 'ew-resize' },
  { id: 'se', className: '-bottom-[5px] -right-[5px]', cursor: 'nwse-resize' },
  { id: 's', className: 'left-1/2 -bottom-[5px] -translate-x-1/2', cursor: 'ns-resize' },
  { id: 'sw', className: '-bottom-[5px] -left-[5px]', cursor: 'nesw-resize' },
  { id: 'w', className: '-left-[5px] top-1/2 -translate-y-1/2', cursor: 'ew-resize' },
];

/* ------------------------------------------------------------------ */
/* Small inspector pieces                                              */
/* ------------------------------------------------------------------ */

function Label({ children }: { children: React.ReactNode }) {
  return (
    <p className="mb-1.5 text-[10px] font-semibold uppercase tracking-[0.16em] text-ink/35">
      {children}
    </p>
  );
}

function Segmented<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: { id: T; label: React.ReactNode; title?: string }[];
  onChange: (v: T) => void;
}) {
  return (
    <div className="flex rounded-lg border border-ink/10 bg-ink/[0.05] p-0.5">
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          title={o.title}
          onClick={() => onChange(o.id)}
          className={cx(
            'flex h-7 flex-1 items-center justify-center gap-1 rounded-md px-1.5 text-[11px] font-medium transition',
            value === o.id
              ? 'bg-[#141311] text-[#f6f4ef]'
              : 'text-ink/50 hover:text-ink/90',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

function Swatches({
  colors,
  value,
  onChange,
}: {
  colors: string[];
  value?: string;
  onChange: (hex: string) => void;
}) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {colors.map((c) => (
        <button
          key={c}
          type="button"
          onClick={() => onChange(c)}
          title={c}
          className={cx(
            'h-6 w-6 rounded-full border border-ink/15 transition hover:scale-110',
            value?.toLowerCase() === c.toLowerCase() &&
              'ring-2 ring-white ring-offset-2 ring-offset-[#101013]',
          )}
          style={{ backgroundColor: c }}
          aria-label={`Colour ${c}`}
        />
      ))}
    </div>
  );
}

function Range({
  label,
  value,
  min,
  max,
  step = 1,
  suffix = '',
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  suffix?: string;
  onChange: (v: number) => void;
}) {
  return (
    <div>
      <div className="mb-1 flex items-center justify-between">
        <Label>{label}</Label>
        <span className="font-mono text-[10px] text-ink/45">
          {Math.round(value * 100) / 100}
          {suffix}
        </span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(parseFloat(e.target.value))}
        className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-ink/10 accent-[#ff5a2c]"
      />
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Moodboard canvas                                                    */
/* ------------------------------------------------------------------ */

export function MoodboardEditor({ board }: { board: Board }) {
  const workspace = useWorkspace();
  const ui = useUI();
  const { updateBoard, checkpointBoard, addUpload } = workspace;

  const rootRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const boardRef = useRef(board);
  boardRef.current = board;

  const [tool, setTool] = useState<Tool>('select');
  const toolRef = useRef(tool);
  toolRef.current = tool;
  const [selection, setSelection] = useState<{ type: 'items'; ids: string[] } | null>(null);
  const selectionRef = useRef(selection);
  selectionRef.current = selection;
  const [selectedConnector, setSelectedConnector] = useState<string | null>(null);
  const selectedConnectorRef = useRef(selectedConnector);
  selectedConnectorRef.current = selectedConnector;
  const [editingId, setEditingId] = useState<string | null>(null);
  const editingIdRef = useRef(editingId);
  editingIdRef.current = editingId;

  const [viewport, setViewportState] = useState<Viewport>(() => board.viewport ?? { x: 0, y: 0, scale: 1 });
  const viewportRef = useRef(viewport);
  viewportRef.current = viewport;
  const applyViewport = useCallback((vp: Viewport) => {
    viewportRef.current = vp;
    setViewportState(vp);
  }, []);

  const [guides, setGuides] = useState<{ v: number[]; h: number[] }>({ v: [], h: [] });
  const [marquee, setMarquee] = useState<RectBox | null>(null);
  const [connectDraft, setConnectDraft] = useState<{ fromId: string; x: number; y: number } | null>(null);
  const [spaceDown, setSpaceDown] = useState(false);
  const spaceRef = useRef(false);
  const [dragOver, setDragOver] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [confirmClear, setConfirmClear] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [activeTagInput, setActiveTagInput] = useState('');
  const clipboardRef = useRef<{ items: CanvasItem[]; connectors: Connector[] } | null>(null);
  const initRef = useRef(false);

  const bg = backgroundOf(board.bg);
  const items = board.items;
  const itemMap = useMemo(() => new Map(items.map((i) => [i.id, i])), [items]);
  const sortedItems = useMemo(() => [...items].sort((a, b) => a.z - b.z), [items]);
  const selectedItems = useMemo(
    () =>
      selection?.type === 'items'
        ? items.filter((i) => selection.ids.includes(i.id))
        : [],
    [items, selection],
  );
  const activeConnector = selectedConnector
    ? board.connectors.find((c) => c.id === selectedConnector) ?? null
    : null;

  /* ---------------- viewport helpers ---------------- */

  const clientToWorld = useCallback((clientX: number, clientY: number) => {
    const rect = rootRef.current?.getBoundingClientRect();
    const left = rect?.left ?? 0;
    const top = rect?.top ?? 0;
    const vp = viewportRef.current;
    return { x: (clientX - left - vp.x) / vp.scale, y: (clientY - top - vp.y) / vp.scale };
  }, []);

  const viewportCenterWorld = useCallback(() => {
    const el = rootRef.current;
    const w = el?.clientWidth ?? 900;
    const h = el?.clientHeight ?? 600;
    const vp = viewportRef.current;
    return { x: (w / 2 - vp.x) / vp.scale, y: (h / 2 - vp.y) / vp.scale };
  }, []);

  const fitView = useCallback(() => {
    const el = rootRef.current;
    if (!el) return;
    const W = el.clientWidth;
    const H = el.clientHeight;
    const b = boardRef.current;
    if (!b.items.length) {
      applyViewport({ x: 0, y: 0, scale: 1 });
      return;
    }
    const box = boundingBox(b.items)!;
    const pad = clamp(Math.min(W, H) * 0.12, 36, 90);
    const scale = clamp(
      Math.min((W - pad * 2) / Math.max(box.w, 1), (H - pad * 2) / Math.max(box.h, 1)),
      MIN_SCALE,
      1.5,
    );
    applyViewport({
      x: (W - box.w * scale) / 2 - box.x * scale,
      y: (H - box.h * scale) / 2 - box.y * scale,
      scale: Math.round(scale * 100) / 100,
    });
  }, [applyViewport]);

  const zoomAtCenter = useCallback(
    (factor: number) => {
      const el = rootRef.current;
      const W = el?.clientWidth ?? 900;
      const H = el?.clientHeight ?? 600;
      const vp = viewportRef.current;
      const nextScale = clamp(vp.scale * factor, MIN_SCALE, MAX_SCALE);
      const k = nextScale / vp.scale;
      applyViewport({
        scale: nextScale,
        x: W / 2 - (W / 2 - vp.x) * k,
        y: H / 2 - (H / 2 - vp.y) * k,
      });
    },
    [applyViewport],
  );

  useEffect(() => {
    if (initRef.current) return;
    initRef.current = true;
    const narrow = (rootRef.current?.clientWidth ?? 1200) < 640;
    if (board.viewport && !narrow) {
      applyViewport(board.viewport);
    } else if (board.items.length > 0) {
      requestAnimationFrame(() => fitView());
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Persist viewport quietly
  useEffect(() => {
    const t = window.setTimeout(() => {
      const cur = boardRef.current;
      const vp = viewportRef.current;
      const prev = cur.viewport;
      if (prev && prev.x === vp.x && prev.y === vp.y && prev.scale === vp.scale) return;
      workspace.updateBoard(
        cur.id,
        (b) => ({ ...b, viewport: { x: Math.round(vp.x), y: Math.round(vp.y), scale: vp.scale } }),
        { history: false },
      );
    }, 500);
    return () => window.clearTimeout(t);
  }, [viewport, workspace]);

  // Wheel: pan / pinch-zoom
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const vp = viewportRef.current;
      const rect = el.getBoundingClientRect();
      if (e.ctrlKey || e.metaKey) {
        const factor = Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.04 : 0.011));
        const nextScale = clamp(vp.scale * factor, MIN_SCALE, MAX_SCALE);
        const px = e.clientX - rect.left;
        const py = e.clientY - rect.top;
        const k = nextScale / vp.scale;
        applyViewport({
          scale: nextScale,
          x: px - (px - vp.x) * k,
          y: py - (py - vp.y) * k,
        });
      } else {
        applyViewport({
          ...vp,
          x: vp.x - (e.shiftKey && e.deltaX === 0 ? e.deltaY : e.deltaX),
          y: vp.y - (e.shiftKey && e.deltaX === 0 ? 0 : e.deltaY),
        });
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [applyViewport]);

  /* ---------------- item mutations ---------------- */

  const patchItem = useCallback(
    (id: string, patch: Partial<CanvasItem>, history = true) => {
      updateBoard(
        boardRef.current.id,
        (b) => ({
          ...b,
          items: b.items.map((it) => (it.id === id ? ({ ...it, ...patch } as CanvasItem) : it)),
          updatedAt: Date.now(),
        }),
        { history },
      );
    },
    [updateBoard],
  );

  const finishEditing = useCallback(() => {
    const id = editingIdRef.current;
    if (!id) return;
    editingIdRef.current = null;
    setEditingId(null);
    const b = boardRef.current;
    const it = b.items.find((i) => i.id === id);
    if (it && (it.kind === 'note' || it.kind === 'text') && !it.text.trim()) {
      updateBoard(
        b.id,
        (bb) => ({
          ...bb,
          items: bb.items.filter((i) => i.id !== id),
          connectors: bb.connectors.filter((c) => c.from !== id && c.to !== id),
        }),
        { history: false },
      );
      setSelection((prev) =>
        prev?.type === 'items' ? { ...prev, ids: prev.ids.filter((x) => x !== id) } : prev,
      );
    }
  }, [updateBoard]);

  const beginEdit = useCallback((id: string) => {
    checkpointBoard(boardRef.current.id);
    editingIdRef.current = id;
    setEditingId(id);
    setSelection({ type: 'items', ids: [id] });
    setSelectedConnector(null);
  }, [checkpointBoard]);

  const deleteSelection = useCallback(() => {
    const b = boardRef.current;
    const connId = selectedConnectorRef.current;
    if (connId) {
      updateBoard(
        b.id,
        (bb) => ({ ...bb, connectors: bb.connectors.filter((c) => c.id !== connId), updatedAt: Date.now() }),
      );
      setSelectedConnector(null);
      return;
    }
    const sel = selectionRef.current;
    if (!sel || !sel.ids.length) return;
    const set = new Set(sel.ids);
    updateBoard(b.id, (bb) => ({
      ...bb,
      items: bb.items.filter((i) => !set.has(i.id)),
      connectors: bb.connectors.filter((c) => !set.has(c.from) && !set.has(c.to)),
      updatedAt: Date.now(),
    }));
    setSelection(null);
  }, [updateBoard]);

  const changeZ = useCallback(
    (ids: string[], mode: 'front' | 'back' | 'forward' | 'backward') => {
      if (!ids.length) return;
      updateBoard(boardRef.current.id, (b) => {
        const set = new Set(ids);
        const order = [...b.items].sort((a, c) => a.z - c.z);
        let next = order;
        if (mode === 'front') {
          next = [...order.filter((i) => !set.has(i.id)), ...order.filter((i) => set.has(i.id))];
        } else if (mode === 'back') {
          next = [...order.filter((i) => set.has(i.id)), ...order.filter((i) => !set.has(i.id))];
        } else if (mode === 'forward') {
          next = [...order];
          for (let i = next.length - 2; i >= 0; i--) {
            if (set.has(next[i].id) && !set.has(next[i + 1].id)) {
              [next[i], next[i + 1]] = [next[i + 1], next[i]];
            }
          }
        } else {
          next = [...order];
          for (let i = 1; i < next.length; i++) {
            if (set.has(next[i].id) && !set.has(next[i - 1].id)) {
              [next[i], next[i - 1]] = [next[i - 1], next[i]];
            }
          }
        }
        const zMap = new Map(next.map((it, idx) => [it.id, idx + 1]));
        return {
          ...b,
          items: b.items.map((it) => ({ ...it, z: zMap.get(it.id) ?? it.z })),
          updatedAt: Date.now(),
        };
      });
    },
    [updateBoard],
  );

  const duplicateSelection = useCallback(() => {
    const sel = selectionRef.current;
    if (!sel || !sel.ids.length) return;
    const b = boardRef.current;
    const picked = b.items.filter((i) => sel.ids.includes(i.id));
    if (!picked.length) return;
    const map = new Map<string, string>();
    let z = nextZ(b.items);
    const copies = picked.map((it) => {
      const nid = uid('it');
      map.set(it.id, nid);
      return { ...it, id: nid, x: it.x + 26, y: it.y + 26, z: z++ };
    });
    const conns = b.connectors
      .filter((c) => map.has(c.from) && map.has(c.to))
      .map((c) => ({ ...c, id: uid('cn'), from: map.get(c.from)!, to: map.get(c.to)! }));
    updateBoard(b.id, (bb) => ({
      ...bb,
      items: [...bb.items, ...copies],
      connectors: [...bb.connectors, ...conns],
      updatedAt: Date.now(),
    }));
    setSelection({ type: 'items', ids: copies.map((c) => c.id) });
    setSelectedConnector(null);
  }, [updateBoard]);

  const copySelection = useCallback(() => {
    const sel = selectionRef.current;
    if (!sel || !sel.ids.length) return;
    const b = boardRef.current;
    const picked = b.items.filter((i) => sel.ids.includes(i.id));
    if (!picked.length) return;
    const set = new Set(picked.map((i) => i.id));
    clipboardRef.current = {
      items: picked.map((i) => ({ ...i })),
      connectors: b.connectors.filter((c) => set.has(c.from) && set.has(c.to)),
    };
    ui.toast(`Copied ${picked.length} ${picked.length === 1 ? 'item' : 'items'}`);
  }, [ui]);

  const pasteClipboard = useCallback(
    (at?: { x: number; y: number }) => {
      const clip = clipboardRef.current;
      if (!clip || !clip.items.length) return;
      const b = boardRef.current;
      const box = boundingBox(clip.items)!;
      const center = at ?? { x: box.x + box.w / 2 + 34, y: box.y + box.h / 2 + 34 };
      const dx = center.x - (box.x + box.w / 2);
      const dy = center.y - (box.y + box.h / 2);
      const map = new Map<string, string>();
      let z = nextZ(b.items);
      const copies = clip.items.map((it) => {
        const nid = uid('it');
        map.set(it.id, nid);
        return { ...it, id: nid, x: it.x + dx, y: it.y + dy, z: z++ };
      });
      const conns = clip.connectors.map((c) => ({
        ...c,
        id: uid('cn'),
        from: map.get(c.from) ?? c.from,
        to: map.get(c.to) ?? c.to,
      }));
      updateBoard(b.id, (bb) => ({
        ...bb,
        items: [...bb.items, ...copies],
        connectors: [...bb.connectors, ...conns],
        updatedAt: Date.now(),
      }));
      setSelection({ type: 'items', ids: copies.map((c) => c.id) });
      setSelectedConnector(null);
      setTool('select');
    },
    [updateBoard],
  );

  const nudge = useCallback(
    (dx: number, dy: number) => {
      const sel = selectionRef.current;
      if (!sel || !sel.ids.length) return;
      updateBoard(boardRef.current.id, (b) => ({
        ...b,
        items: b.items.map((it) => (sel.ids.includes(it.id) ? { ...it, x: it.x + dx, y: it.y + dy } : it)),
        updatedAt: Date.now(),
      }));
    },
    [updateBoard],
  );

  const alignSelected = useCallback(
    (mode: 'left' | 'hcenter' | 'right' | 'top' | 'vcenter' | 'bottom') => {
      const sel = selectionRef.current;
      if (!sel || sel.ids.length < 2) return;
      const ids = new Set(sel.ids);
      updateBoard(boardRef.current.id, (b) => {
        const picked = b.items.filter((i) => ids.has(i.id));
        if (picked.length < 2) return b;
        const minX = Math.min(...picked.map((i) => i.x));
        const maxX = Math.max(...picked.map((i) => i.x + i.w));
        const minY = Math.min(...picked.map((i) => i.y));
        const maxY = Math.max(...picked.map((i) => i.y + i.h));
        const cxMid = (minX + maxX) / 2;
        const cyMid = (minY + maxY) / 2;
        return {
          ...b,
          items: b.items.map((it) => {
            if (!ids.has(it.id)) return it;
            switch (mode) {
              case 'left':
                return { ...it, x: minX };
              case 'hcenter':
                return { ...it, x: Math.round(cxMid - it.w / 2) };
              case 'right':
                return { ...it, x: maxX - it.w };
              case 'top':
                return { ...it, y: minY };
              case 'vcenter':
                return { ...it, y: Math.round(cyMid - it.h / 2) };
              default:
                return { ...it, y: maxY - it.h };
            }
          }),
          updatedAt: Date.now(),
        };
      });
    },
    [updateBoard],
  );

  const distributeSelected = useCallback(
    (axis: 'h' | 'v') => {
      const sel = selectionRef.current;
      if (!sel || sel.ids.length < 3) return;
      const ids = new Set(sel.ids);
      updateBoard(boardRef.current.id, (b) => {
        const picked = b.items.filter((i) => ids.has(i.id));
        if (picked.length < 3) return b;
        const key = axis === 'h' ? 'x' : 'y';
        const size = axis === 'h' ? 'w' : 'h';
        const sortedP = [...picked].sort((a, c) => a[key] + a[size] / 2 - (c[key] + c[size] / 2));
        const start = sortedP[0][key];
        const end = sortedP[sortedP.length - 1][key] + sortedP[sortedP.length - 1][size];
        const totalSize = sortedP.reduce((s, it) => s + it[size], 0);
        const gap = (end - start - totalSize) / (sortedP.length - 1);
        const pos = new Map<string, number>();
        let cursor = start;
        for (const it of sortedP) {
          pos.set(it.id, Math.round(cursor));
          cursor += it[size] + gap;
        }
        return {
          ...b,
          items: b.items.map((it) => (pos.has(it.id) ? { ...it, [key]: pos.get(it.id)! } : it)),
          updatedAt: Date.now(),
        };
      });
    },
    [updateBoard],
  );

  const tidyItems = useCallback(
    (onlyIds?: string[]) => {
      const b = boardRef.current;
      const only = onlyIds ? new Set(onlyIds) : null;
      const movable = b.items.filter((i) => i.kind !== 'frame' && (!only || only.has(i.id)));
      if (!movable.length) return;
      const sortedT = [...movable].sort((a, c) => a.y - c.y || a.x - c.x);
      const n = sortedT.length;
      const cols = n <= 2 ? n : n <= 4 ? 2 : n <= 9 ? 3 : 4;
      const colW = 300;
      const gap = 28;
      const startX = 90;
      const startY = 90;
      const heights = new Array<number>(cols).fill(0);
      const layout = new Map<string, { x: number; y: number; w: number; h: number; rotation: number }>();
      sortedT.forEach((it) => {
        let c = 0;
        for (let k = 1; k < cols; k++) if (heights[k] < heights[c] - 1) c = k;
        const x = startX + c * (colW + gap);
        const y = startY + heights[c];
        let w = colW;
        let h = it.h;
        if (it.kind === 'image') {
          const ratio = clamp(it.h / Math.max(1, it.w), 0.58, 1.65);
          h = Math.round(colW * ratio);
        } else if (it.kind === 'note') {
          w = 260;
          h = 190;
        } else if (it.kind === 'text') {
          h = Math.max(70, it.h);
        } else if (it.kind === 'swatch') {
          h = 112;
        }
        layout.set(it.id, { x, y, w, h, rotation: 0 });
        heights[c] += h + gap;
      });
      updateBoard(b.id, (bb) => ({
        ...bb,
        items: bb.items.map((it) => {
          const u = layout.get(it.id);
          return u ? { ...it, ...u } : it;
        }),
        updatedAt: Date.now(),
      }));
      window.requestAnimationFrame(() => fitView());
    },
    [fitView, updateBoard],
  );

  /* ---------------- creation tools ---------------- */

  const addImagesToBoard = useCallback(
    (picked: SavedImage[], at?: { x: number; y: number }) => {
      const b = boardRef.current;
      if (!picked.length) return;
      const base = at ?? viewportCenterWorld();
      let z = nextZ(b.items);
      const created: CanvasItem[] = [];
      picked.forEach((img, idx) => {
        const insight = insightFor(img);
        const { w, h } = imageItemSize(insight.aspect);
        created.push(
          newImageItem(
            img.id,
            Math.round(base.x - w / 2 + idx * 38),
            Math.round(base.y - h / 2 + idx * 34),
            w,
            h,
            z++,
          ),
        );
      });
      updateBoard(b.id, (bb) => ({
        ...bb,
        items: [...bb.items, ...created],
        updatedAt: Date.now(),
      }));
      setSelection({ type: 'items', ids: created.map((c) => c.id) });
      setSelectedConnector(null);
      setTool('select');
      if (!at) window.requestAnimationFrame(() => fitView());
    },
    [fitView, updateBoard, viewportCenterWorld],
  );

  const handleFiles = useCallback(
    async (files: File[], at?: { x: number; y: number }) => {
      const created: SavedImage[] = [];
      for (const file of files) {
        if (!file.type.startsWith('image/')) continue;
        try {
          created.push(await addUpload(file));
        } catch (err) {
          ui.toast(err instanceof Error ? err.message : 'Upload failed', { tone: 'error' });
        }
      }
      if (created.length) {
        addImagesToBoard(created, at);
        ui.toast(`${created.length} ${created.length === 1 ? 'image' : 'images'} added`, {
          tone: 'success',
        });
      }
    },
    [addImagesToBoard, addUpload, ui],
  );

  const createNoteAt = useCallback(
    (x: number, y: number, text = '') => {
      const b = boardRef.current;
      const item = newNoteItem(x, y, nextZ(b.items), backgroundOf(b.bg).ink, text);
      updateBoard(b.id, (bb) => ({ ...bb, items: [...bb.items, item], updatedAt: Date.now() }));
      setSelection({ type: 'items', ids: [item.id] });
      setSelectedConnector(null);
      setTool('select');
      if (!text) {
        checkpointBoard(b.id);
        editingIdRef.current = item.id;
        setEditingId(item.id);
      }
      return item;
    },
    [checkpointBoard, updateBoard],
  );

  const createTextAt = useCallback(
    (x: number, y: number, text = 'Big idea') => {
      const b = boardRef.current;
      const item = newTextItem(x, y, nextZ(b.items), backgroundOf(b.bg).ink, text);
      updateBoard(b.id, (bb) => ({ ...bb, items: [...bb.items, item], updatedAt: Date.now() }));
      setSelection({ type: 'items', ids: [item.id] });
      setSelectedConnector(null);
      setTool('select');
      checkpointBoard(b.id);
      editingIdRef.current = item.id;
      setEditingId(item.id);
      return item;
    },
    [checkpointBoard, updateBoard],
  );

  const paletteForSelection = useCallback((): string[] => {
    const b = boardRef.current;
    const sel = selectionRef.current;
    const order = sel ? b.items.filter((i) => sel.ids.includes(i.id)) : [];
    const all = [...order, ...b.items.filter((i) => !order.includes(i))];
    for (const it of all) {
      if (it.kind === 'image') {
        const s = workspace.images[it.imageId];
        const a = getAnalysis(it.imageId);
        const p = a?.palette ?? s?.palette;
        if (p && p.length) return p.slice(0, 5);
      }
      if (it.kind === 'swatch' && it.colors.length) return it.colors.slice(0, 5);
    }
    return ['#ff5a2c', '#f3ecdc', '#16161a', '#7fb0ff', '#f2cf4a'];
  }, [workspace.images]);

  const createSwatchAt = useCallback(
    (x: number, y: number, colors?: string[]) => {
      const b = boardRef.current;
      const item = newSwatchItem(x, y, nextZ(b.items), colors ?? paletteForSelection(), true);
      updateBoard(b.id, (bb) => ({ ...bb, items: [...bb.items, item], updatedAt: Date.now() }));
      setSelection({ type: 'items', ids: [item.id] });
      setSelectedConnector(null);
      setTool('select');
      return item;
    },
    [paletteForSelection, updateBoard],
  );

  const createFrameAt = useCallback(
    (x: number, y: number) => {
      const b = boardRef.current;
      const minZ = b.items.reduce((m, i) => Math.min(m, i.z), 1);
      const item = newFrameItem(Math.round(x - 260), Math.round(y - 210), minZ - 1);
      item.title = 'SECTION';
      updateBoard(b.id, (bb) => ({ ...bb, items: [...bb.items, item], updatedAt: Date.now() }));
      setSelection({ type: 'items', ids: [item.id] });
      setSelectedConnector(null);
      setTool('select');
      return item;
    },
    [updateBoard],
  );

  /* ---------------- pointer gestures ---------------- */

  const startPan = useCallback(
    (e: { clientX: number; clientY: number }) => {
      const vp = viewportRef.current;
      const start = { x: e.clientX, y: e.clientY, vx: vp.x, vy: vp.y };
      const move = (ev: PointerEvent) => {
        applyViewport({ ...viewportRef.current, x: start.vx + (ev.clientX - start.x), y: start.vy + (ev.clientY - start.y) });
      };
      const up = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
    },
    [applyViewport],
  );

  const startMarquee = useCallback(
    (e: { clientX: number; clientY: number; shiftKey: boolean }) => {
      const startWorld = clientToWorld(e.clientX, e.clientY);
      const base = e.shiftKey && selectionRef.current ? selectionRef.current.ids : [];
      let cur = startWorld;
      let moved = false;
      const move = (ev: PointerEvent) => {
        const w = clientToWorld(ev.clientX, ev.clientY);
        cur = w;
        if (Math.hypot(w.x - startWorld.x, w.y - startWorld.y) * viewportRef.current.scale > 4) moved = true;
        if (moved) {
          setMarquee({
            x: Math.min(startWorld.x, w.x),
            y: Math.min(startWorld.y, w.y),
            w: Math.abs(w.x - startWorld.x),
            h: Math.abs(w.y - startWorld.y),
          });
        }
      };
      const up = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        setMarquee(null);
        if (!moved) return;
        const rect: RectBox = {
          x: Math.min(startWorld.x, cur.x),
          y: Math.min(startWorld.y, cur.y),
          w: Math.abs(cur.x - startWorld.x),
          h: Math.abs(cur.y - startWorld.y),
        };
        const hits = boardRef.current.items
          .filter((it) => it.kind !== 'frame' && rectsIntersect(it, rect))
          .map((it) => it.id);
        const ids = Array.from(new Set([...base, ...hits]));
        if (ids.length) {
          setSelection({ type: 'items', ids });
          setSelectedConnector(null);
        }
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
    },
    [clientToWorld],
  );

  const startConnect = useCallback(
    (from: CanvasItem, e: { clientX: number; clientY: number }) => {
      const move = (ev: PointerEvent) => {
        const w = clientToWorld(ev.clientX, ev.clientY);
        setConnectDraft({ fromId: from.id, x: w.x, y: w.y });
      };
      const up = (ev: PointerEvent) => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        setConnectDraft(null);
        const el = document.elementFromPoint(ev.clientX, ev.clientY);
        const target = (el as HTMLElement | null)?.closest('[data-item-id]') as HTMLElement | null;
        const toId = target?.dataset.itemId;
        const b = boardRef.current;
        if (toId && toId !== from.id) {
          const exists = b.connectors.some((c) => c.from === from.id && c.to === toId);
          if (exists) {
            ui.toast('Those two are already connected');
          } else {
            const cn = newConnector(from.id, toId, bg.ink === '#1b1915' || bg.ink === '#241c12' ? '#1b1915' : ACCENT, 'arrow');
            updateBoard(b.id, (bb) => ({ ...bb, connectors: [...bb.connectors, cn], updatedAt: Date.now() }));
            setSelectedConnector(cn.id);
            setSelection(null);
          }
        }
        if (toolRef.current === 'connect') setTool('select');
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
    },
    [bg.ink, clientToWorld, ui, updateBoard],
  );

  const onBgPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget && !(e.target as HTMLElement).dataset.bg) {
      // clicks on overlays (toolbar etc.) shouldn't hit canvas logic
      const inWorld = (e.target as HTMLElement).closest('[data-world-bg]');
      if (!inWorld) return;
    }
    if (editingId) finishEditing();
    if (e.button === 2) return;
    const isPan = tool === 'hand' || spaceRef.current || e.button === 1;
    if (isPan) {
      startPan(e);
      return;
    }
    const w = clientToWorld(e.clientX, e.clientY);
    if (tool === 'select') {
      setSelection(null);
      setSelectedConnector(null);
      startMarquee(e);
      return;
    }
    if (tool === 'note') {
      createNoteAt(w.x, w.y);
    } else if (tool === 'text') {
      createTextAt(w.x, w.y);
    } else if (tool === 'swatch') {
      createSwatchAt(w.x, w.y);
    } else if (tool === 'frame') {
      createFrameAt(w.x, w.y);
    } else if (tool === 'connect') {
      setTool('select');
    }
  };

  const onItemPointerDown = (e: ReactPointerEvent, item: CanvasItem) => {
    if (e.button === 2) return;
    if (tool === 'hand' || spaceRef.current || e.button === 1) {
      e.stopPropagation();
      startPan(e);
      return;
    }
    e.stopPropagation();
    if (tool === 'connect') {
      startConnect(item, e);
      return;
    }
    if (tool !== 'select') return;
    if (editingIdRef.current === item.id) return;
    if (editingIdRef.current) finishEditing();

    const curSel = selectionRef.current;
    let ids = curSel ? curSel.ids : [];
    setSelectedConnector(null);
    if (e.shiftKey) {
      ids = ids.includes(item.id) ? ids.filter((x) => x !== item.id) : [...ids, item.id];
      setSelection(ids.length ? { type: 'items', ids } : null);
      return;
    }
    if (!ids.includes(item.id)) ids = [item.id];
    setSelection({ type: 'items', ids });

    const startWorld = clientToWorld(e.clientX, e.clientY);
    const movingIds = new Set(ids);
    const b0 = boardRef.current;
    const starts = b0.items
      .filter((it) => movingIds.has(it.id))
      .map((it) => ({ id: it.id, x: it.x, y: it.y, w: it.w, h: it.h }));
    const primary = starts.find((s) => s.id === item.id) ?? starts[0];
    const others = b0.items.filter((it) => !movingIds.has(it.id) && it.kind !== 'frame');
    let moved = false;

    const move = (ev: PointerEvent) => {
      const w = clientToWorld(ev.clientX, ev.clientY);
      let dx = w.x - startWorld.x;
      let dy = w.y - startWorld.y;
      if (!moved) {
        if (Math.hypot(dx, dy) * viewportRef.current.scale < 3) return;
        moved = true;
        checkpointBoard(b0.id);
      }
      let gv: number[] = [];
      let gh: number[] = [];
      if (!ev.altKey && primary) {
        const th = 7 / viewportRef.current.scale;
        const candX = [primary.x + dx, primary.x + dx + primary.w / 2, primary.x + dx + primary.w];
        const candY = [primary.y + dy, primary.y + dy + primary.h / 2, primary.y + dy + primary.h];
        let bestX: { d: number; line: number } | null = null;
        let bestY: { d: number; line: number } | null = null;
        for (const t of others) {
          const tx = [t.x, t.x + t.w / 2, t.x + t.w];
          const ty = [t.y, t.y + t.h / 2, t.y + t.h];
          for (const line of tx) {
            for (const c of candX) {
              const d = line - c;
              if (Math.abs(d) <= th && (!bestX || Math.abs(d) < Math.abs(bestX.d))) bestX = { d, line };
            }
          }
          for (const line of ty) {
            for (const c of candY) {
              const d = line - c;
              if (Math.abs(d) <= th && (!bestY || Math.abs(d) < Math.abs(bestY.d))) bestY = { d, line };
            }
          }
        }
        if (bestX) {
          dx += bestX.d;
          gv = [bestX.line];
        }
        if (bestY) {
          dy += bestY.d;
          gh = [bestY.line];
        }
      }
      setGuides({ v: gv, h: gh });
      const map = new Map(starts.map((s) => [s.id, s]));
      updateBoard(
        b0.id,
        (b) => ({
          ...b,
          items: b.items.map((it) => {
            const s = map.get(it.id);
            return s
              ? { ...it, x: Math.round((s.x + dx) * 10) / 10, y: Math.round((s.y + dy) * 10) / 10 }
              : it;
          }),
          updatedAt: Date.now(),
        }),
        { history: false },
      );
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      setGuides({ v: [], h: [] });
      if (!moved && ids.length > 1) {
        setSelection({ type: 'items', ids: [item.id] });
      }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const startResize = (e: ReactPointerEvent, item: CanvasItem, handle: HandleId) => {
    e.stopPropagation();
    if (editingIdRef.current) finishEditing();
    const startWorld = clientToWorld(e.clientX, e.clientY);
    const orig = { x: item.x, y: item.y, w: item.w, h: item.h };
    const aspect = orig.w / Math.max(1, orig.h);
    const isImage = item.kind === 'image';
    const minW = item.kind === 'note' ? 110 : 44;
    const minH = item.kind === 'note' ? 84 : item.kind === 'text' ? 34 : 44;
    let moved = false;
    const move = (ev: PointerEvent) => {
      const w = clientToWorld(ev.clientX, ev.clientY);
      const dx = w.x - startWorld.x;
      const dy = w.y - startWorld.y;
      if (!moved) {
        if (Math.hypot(dx, dy) * viewportRef.current.scale < 2) return;
        moved = true;
        checkpointBoard(boardRef.current.id);
      }
      let l = orig.x;
      let t = orig.y;
      let r = orig.x + orig.w;
      let btm = orig.y + orig.h;
      if (handle.includes('w')) l += dx;
      if (handle.includes('e')) r += dx;
      if (handle.includes('n')) t += dy;
      if (handle.includes('s')) btm += dy;
      const corner = handle.length === 2;
      let nw = Math.max(minW, r - l);
      let nh = Math.max(minH, btm - t);
      if (isImage && corner && !ev.shiftKey) {
        // maintain aspect ratio
        const ratio = nw / nh;
        if (ratio > aspect) nw = nh * aspect;
        else nh = nw / aspect;
        nw = Math.max(minW, nw);
        nh = Math.max(minH, nh);
        if (handle.includes('w')) l = r - nw;
        else r = l + nw;
        if (handle.includes('n')) t = btm - nh;
        else btm = t + nh;
      } else {
        if (r - l < minW) {
          if (handle.includes('w')) l = r - minW;
          else r = l + minW;
        }
        if (btm - t < minH) {
          if (handle.includes('n')) t = btm - minH;
          else btm = t + minH;
        }
      }
      nw = r - l;
      nh = btm - t;
      updateBoard(
        boardRef.current.id,
        (bb) => ({
          ...bb,
          items: bb.items.map((it) =>
            it.id === item.id
              ? { ...it, x: Math.round(l), y: Math.round(t), w: Math.max(20, Math.round(nw)), h: Math.max(20, Math.round(nh)) }
              : it,
          ),
          updatedAt: Date.now(),
        }),
        { history: false },
      );
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  /* ---------------- keyboard ---------------- */

  const actionsRef = useRef<Record<string, (...args: never[]) => void>>({});
  actionsRef.current = {
    undo: () => workspace.undoBoard(boardRef.current.id),
    redo: () => workspace.redoBoard(boardRef.current.id),
    duplicate: duplicateSelection,
    copy: copySelection,
    delete: deleteSelection,
    fit: fitView,
    zoomIn: () => zoomAtCenter(1.2),
    zoomOut: () => zoomAtCenter(1 / 1.2),
    escape: () => {
      if (editingIdRef.current) return;
      setTool('select');
      setSelection(null);
      setSelectedConnector(null);
    },
    noteAtCenter: () => {
      const c = viewportCenterWorld();
      createNoteAt(c.x, c.y);
    },
    textAtCenter: () => {
      const c = viewportCenterWorld();
      createTextAt(c.x, c.y);
    },
    swatchAtCenter: () => {
      const c = viewportCenterWorld();
      createSwatchAt(c.x, c.y);
    },
    frameAtCenter: () => {
      const c = viewportCenterWorld();
      createFrameAt(c.x, c.y);
    },
    nudgeLeft: () => nudge(-1, 0),
    nudgeRight: () => nudge(1, 0),
    nudgeUp: () => nudge(0, -1),
    nudgeDown: () => nudge(0, 1),
    nudgeLeft10: () => nudge(-10, 0),
    nudgeRight10: () => nudge(10, 0),
    nudgeUp10: () => nudge(0, -10),
    nudgeDown10: () => nudge(0, 10),
    zBack: () => changeZ(selectionRef.current?.ids ?? [], 'backward'),
    zForward: () => changeZ(selectionRef.current?.ids ?? [], 'forward'),
    shortcuts: () => setShortcutsOpen((s) => !s),
    commitText: () => undefined,
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target)) {
        if (e.key === 'Escape') {
          (e.target as HTMLElement).blur();
        }
        return;
      }
      const mod = e.metaKey || e.ctrlKey;
      const A = actionsRef.current;
      if (e.code === 'Space') {
        if (!spaceRef.current) {
          spaceRef.current = true;
          setSpaceDown(true);
        }
        e.preventDefault();
        return;
      }
      if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) A.redo();
        else A.undo();
        return;
      }
      if (mod && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        A.redo();
        return;
      }
      if (mod && e.key.toLowerCase() === 'd') {
        e.preventDefault();
        A.duplicate();
        return;
      }
      if (mod && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        const ids = boardRef.current.items.map((i) => i.id);
        if (ids.length) {
          setSelection({ type: 'items', ids });
          setSelectedConnector(null);
        }
        return;
      }
      if (mod && e.key.toLowerCase() === 'c') {
        e.preventDefault();
        A.copy();
        return;
      }
      if (mod && e.key.toLowerCase() === 'v') {
        if (clipboardRef.current) {
          e.preventDefault();
          pasteClipboard();
        }
        return;
      }
      if (mod && e.key === '0') {
        e.preventDefault();
        A.fit();
        return;
      }
      if (mod && (e.key === '=' || e.key === '+')) {
        e.preventDefault();
        A.zoomIn();
        return;
      }
      if (mod && (e.key === '-' || e.key === '_')) {
        e.preventDefault();
        A.zoomOut();
        return;
      }
      if (mod) return;
      const key = e.key.toLowerCase();
      if (key === 'v') setTool('select');
      else if (key === 'h') setTool('hand');
      else if (key === 'n') {
        e.preventDefault();
        A.noteAtCenter();
      } else if (key === 't') {
        e.preventDefault();
        A.textAtCenter();
      } else if (key === 's') {
        e.preventDefault();
        A.swatchAtCenter();
      } else if (key === 'f') {
        e.preventDefault();
        A.frameAtCenter();
      } else if (key === 'c') setTool('connect');
      else if (key === 'delete' || key === 'backspace') {
        e.preventDefault();
        A.delete();
      } else if (key === 'escape') {
        A.escape();
      } else if (key === '[') {
        e.preventDefault();
        A.zBack();
      } else if (key === ']') {
        e.preventDefault();
        A.zForward();
      } else if (key === '?') {
        A.shortcuts();
      } else if (key === 'arrowleft') {
        e.preventDefault();
        if (e.shiftKey) A.nudgeLeft10();
        else A.nudgeLeft();
      } else if (key === 'arrowright') {
        e.preventDefault();
        if (e.shiftKey) A.nudgeRight10();
        else A.nudgeRight();
      } else if (key === 'arrowup') {
        e.preventDefault();
        if (e.shiftKey) A.nudgeUp10();
        else A.nudgeUp();
      } else if (key === 'arrowdown') {
        e.preventDefault();
        if (e.shiftKey) A.nudgeDown10();
        else A.nudgeDown();
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        spaceRef.current = false;
        setSpaceDown(false);
      }
    };
    const onBlur = () => {
      spaceRef.current = false;
      setSpaceDown(false);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, [changeZ, pasteClipboard]);

  // OS clipboard paste (files / text)
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      if (isTypingTarget(e.target)) return;
      const files = Array.from(e.clipboardData?.files ?? []);
      if (files.length) {
        e.preventDefault();
        void handleFiles(files, viewportCenterWorld());
        return;
      }
      const text = e.clipboardData?.getData('text/plain') ?? '';
      if (text.trim()) {
        e.preventDefault();
        const c = viewportCenterWorld();
        const b = boardRef.current;
        const item = newNoteItem(c.x, c.y, nextZ(b.items), backgroundOf(b.bg).ink, text.trim().slice(0, 400));
        updateBoard(b.id, (bb) => ({ ...bb, items: [...bb.items, item], updatedAt: Date.now() }));
        setSelection({ type: 'items', ids: [item.id] });
        setSelectedConnector(null);
        setTool('select');
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [handleFiles, updateBoard, viewportCenterWorld]);

  /* ---------------- export / misc ---------------- */

  const onExport = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      if (editingId) finishEditing();
      await exportMoodboardPng(boardRef.current, workspace.images);
      ui.toast('Moodboard exported as PNG', { tone: 'success' });
    } catch (err) {
      ui.toast(err instanceof Error ? err.message : 'Export failed', { tone: 'error' });
    } finally {
      setExporting(false);
    }
  };

  const addTagToSelectedImage = (imageId: string) => {
    const tag = normalizeTag(activeTagInput);
    if (!tag) return;
    const saved = workspace.images[imageId];
    if (!saved) return;
    workspace.addCustomTag(saved.id, tag);
    setActiveTagInput('');
  };

  const canUndo = workspace.canUndo(board.id);
  const canRedo = workspace.canRedo(board.id);

  /* ---------------- render ---------------- */

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[#f6f4ef]">
      <EditorTopBar
        board={board}
        canUndo={canUndo}
        canRedo={canRedo}
        onUndo={() => workspace.undoBoard(board.id)}
        onRedo={() => workspace.redoBoard(board.id)}
      >
        <button
          type="button"
          onClick={() => setShortcutsOpen(true)}
          title="Keyboard shortcuts (?)"
          aria-label="Keyboard shortcuts"
          className="hidden h-9 w-9 items-center justify-center rounded-lg border border-ink/10 bg-ink/[0.03] text-ink/55 transition hover:border-ink/25 hover:text-ink sm:flex"
        >
          <Keyboard className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={() => setInspectorOpen((v) => !v)}
          title="Toggle inspector"
          aria-label="Toggle inspector"
          className={cx(
            'hidden h-9 w-9 items-center justify-center rounded-lg border transition lg:flex',
            inspectorOpen
              ? 'border-ink/10 bg-ink/[0.03] text-ink/55 hover:border-ink/25 hover:text-ink'
              : 'border-[#ff5a2c]/50 bg-[#ff5a2c]/10 text-[#d9532a]',
          )}
        >
          {inspectorOpen ? <PanelRightClose className="h-4 w-4" /> : <PanelRight className="h-4 w-4" />}
        </button>
        <button
          type="button"
          onClick={onExport}
          disabled={exporting || board.items.length === 0}
          className="inline-flex h-9 items-center gap-2 rounded-lg bg-[#ff5a2c] px-3.5 text-[13px] font-semibold text-[#180b05] transition hover:bg-[#ff6f45] active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40"
        >
          {exporting ? <Spinner className="h-3.5 w-3.5" /> : <Download className="h-3.5 w-3.5" />}
          <span className="hidden sm:inline">Export PNG</span>
        </button>
      </EditorTopBar>

      <div className="flex min-h-0 flex-1">
        {/* Canvas area */}
        <div
          ref={rootRef}
          className={cx(
            'canvas-root relative min-w-0 flex-1 overflow-hidden',
            tool === 'hand' || spaceDown ? (spaceDown ? 'canvas-grabbing' : 'canvas-grab') : tool === 'select' ? 'cursor-default' : tool === 'connect' ? 'cursor-crosshair' : 'cursor-copy',
          )}
          style={{
            backgroundColor: bg.fill,
            backgroundImage:
              bg.pattern === 'dots' && viewport.scale > 0.3
                ? `radial-gradient(${bg.patternColor} 1.35px, transparent 1.5px)`
                : bg.pattern === 'grid' && viewport.scale > 0.3
                  ? `linear-gradient(${bg.patternColor} 1px, transparent 1px), linear-gradient(90deg, ${bg.patternColor} 1px, transparent 1px)`
                  : undefined,
            backgroundSize:
              bg.pattern === 'dots'
                ? `${24 * viewport.scale}px ${24 * viewport.scale}px`
                : `${32 * viewport.scale}px ${32 * viewport.scale}px`,
            backgroundPosition: `${viewport.x}px ${viewport.y}px`,
          }}
          onPointerDown={onBgPointerDown}
          onDragOver={(e) => {
            if (e.dataTransfer.types.includes('Files')) {
              e.preventDefault();
              setDragOver(true);
            }
          }}
          onDragLeave={(e) => {
            if (e.currentTarget === e.target) setDragOver(false);
          }}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(false);
            const files = Array.from(e.dataTransfer.files ?? []);
            if (files.length) void handleFiles(files, clientToWorld(e.clientX, e.clientY));
          }}
        >
          {/* world layer */}
          <div
            data-world-bg="true"
            className="absolute left-0 top-0"
            style={{
              transform: `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.scale})`,
              transformOrigin: '0 0',
            }}
          >
            {sortedItems.map((item) => {
              if (item.kind === 'frame') {
                const f = item as FrameItem;
                const selected = selection?.type === 'items' && selection.ids.includes(f.id);
                return (
                  <div
                    key={f.id}
                    data-item-id={f.id}
                    className="pointer-events-none absolute"
                    style={{
                      left: f.x,
                      top: f.y,
                      width: f.w,
                      height: f.h,
                      transform: f.rotation ? `rotate(${f.rotation}deg)` : undefined,
                      zIndex: f.z,
                      outline: selected ? `2px solid ${ACCENT}` : undefined,
                      outlineOffset: 2,
                      borderRadius: 18,
                    }}
                    onPointerDown={(e) => onItemPointerDown(e, f)}
                  >
                    <div
                      className="pointer-events-none absolute inset-0 rounded-[18px] border"
                      style={{
                        borderColor: selected ? f.color : `${f.color}99`,
                        backgroundColor: `${f.color}12`,
                        borderWidth: 1.6,
                      }}
                    />
                    <div
                      data-frame-label="true"
                      className="pointer-events-auto absolute -top-3 left-3 flex max-w-[80%] cursor-grab items-center gap-1.5 rounded-md border px-2 py-1 font-mono text-[11px] font-semibold uppercase tracking-[0.12em] shadow-sm"
                      style={{ borderColor: `${f.color}66`, backgroundColor: bg.fill, color: f.color }}
                      onPointerDown={(e) => onItemPointerDown(e, f)}
                      onDoubleClick={(e) => {
                        e.stopPropagation();
                        const next = window.prompt('Section name', f.title);
                        if (next !== null) patchItem(f.id, { title: next.slice(0, 40) || 'SECTION' });
                      }}
                    >
                      {f.title || 'SECTION'}
                    </div>
                    {selected && (
                      <>
                        {HANDLES.map((h) => (
                          <span
                            key={h.id}
                            className={cx('pointer-events-auto absolute h-2.5 w-2.5 rounded-full border-[1.5px] border-[#ff5a2c] bg-white shadow', h.className)}
                            style={{ cursor: h.cursor }}
                            onPointerDown={(e) => startResize(e, f, h.id)}
                          />
                        ))}
                      </>
                    )}
                  </div>
                );
              }
              return (
                <CanvasItemNode
                  key={item.id}
                  item={item}
                  selected={selection?.type === 'items' && selection.ids.includes(item.id)}
                  singleSelected={selection?.type === 'items' && selection.ids.length === 1 && selection.ids[0] === item.id}
                  editing={editingId === item.id}
                  tool={tool}
                  spaceDown={spaceDown}
                  onPointerDown={(e) => onItemPointerDown(e, item)}
                  onDoubleClick={(e) => {
                    if (item.kind === 'note' || item.kind === 'text') {
                      e.stopPropagation();
                      beginEdit(item.id);
                    }
                  }}
                  onResize={(e, h) => startResize(e, item, h)}
                  onConnectStart={(e) => {
                    e.stopPropagation();
                    startConnect(item, e);
                  }}
                  onTextChange={(text) => patchItem(item.id, { text } as Partial<CanvasItem>, false)}
                  onFinishEdit={finishEditing}
                />
              );
            })}

            {/* marquee */}
            {marquee && (
              <div
                className="pointer-events-none absolute rounded border border-[#ff5a2c] bg-[#ff5a2c]/10"
                style={{ left: marquee.x, top: marquee.y, width: marquee.w, height: marquee.h, zIndex: 500000 }}
              />
            )}

            {/* alignment guides */}
            {guides.v.map((x, i) => (
              <div
                key={`gv-${i}`}
                className="pointer-events-none absolute w-px bg-[#ff5a2c]"
                style={{ left: x, top: -20000, height: 40000, zIndex: 500001 }}
              />
            ))}
            {guides.h.map((y, i) => (
              <div
                key={`gh-${i}`}
                className="pointer-events-none absolute h-px bg-[#ff5a2c]"
                style={{ left: -20000, top: y, width: 40000, zIndex: 500001 }}
              />
            ))}

            {/* connectors */}
            <ConnectorsLayer
              board={board}
              itemMap={itemMap}
              selectedId={selectedConnector}
              bgFill={bg.fill}
              draft={connectDraft}
              onSelect={(id) => {
                setSelectedConnector(id);
                setSelection(null);
                if (editingId) finishEditing();
                if (toolRef.current === 'connect') setTool('select');
              }}
            />
          </div>

          {/* Empty state */}
          {items.length === 0 && !dragOver && (
            <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center p-6">
              <div className="pointer-events-auto w-full max-w-[480px] rounded-[24px] border border-ink/10 bg-[#fdfcf9]/85 p-7 text-center shadow-[0_30px_80px_-30px_rgba(20,19,17,0.22)] backdrop-blur-xl animate-pop">
                <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl border border-ink/10 bg-ink/[0.04] text-[#d9532a]">
                  <Layers className="h-5 w-5" />
                </span>
                <h2 className="mt-4 font-serif text-[30px] leading-tight text-[#141311]">
                  Start your moodboard
                </h2>
                <p className="mx-auto mt-2 max-w-[360px] text-sm leading-relaxed text-ink/45">
                  Pull images from your vault or the open web, or use the tools on the left to
                  place notes, type, colour swatches and arrows.
                </p>
                <div className="mt-5 flex flex-wrap justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => setPickerOpen(true)}
                    className="inline-flex h-10 items-center gap-2 rounded-xl bg-[#ff5a2c] px-4 text-sm font-semibold text-[#180b05] transition hover:bg-[#ff6f45]"
                  >
                    <ImageIcon className="h-4 w-4" />
                    Add from vault
                  </button>
                  <button
                    type="button"
                    onClick={() => fileRef.current?.click()}
                    className="inline-flex h-10 items-center gap-2 rounded-xl border border-ink/12 bg-ink/[0.04] px-4 text-sm font-medium text-ink/80 transition hover:bg-ink/[0.08]"
                  >
                    <Upload className="h-4 w-4" />
                    Upload
                  </button>
                  <button
                    type="button"
                    onClick={() => navigate(`#/discover?q=${encodeURIComponent(QUICK_TAGS[0])}`)}
                    className="inline-flex h-10 items-center gap-2 rounded-xl border border-ink/12 bg-ink/[0.04] px-4 text-sm font-medium text-ink/80 transition hover:bg-ink/[0.08]"
                  >
                    Browse the web
                  </button>
                </div>
                <p className="mt-4 text-[11px] text-ink/30">
                  Tip: drop files anywhere on the canvas, or paste an image or text with ⌘V.
                </p>
              </div>
            </div>
          )}

          {/* Drop overlay */}
          {dragOver && (
            <div className="pointer-events-none absolute inset-3 z-40 flex items-center justify-center rounded-3xl border-2 border-dashed border-[#ff5a2c] bg-[#ff5a2c]/[0.08] backdrop-blur-sm">
              <div className="rounded-2xl bg-[#fdfcf9]/90 px-5 py-3 text-sm font-medium text-ink shadow-xl">
                Drop images to add them to the board
              </div>
            </div>
          )}

          {/* Floating tool rail */}
          <div className="glass absolute left-3 top-1/2 z-30 flex -translate-y-1/2 flex-col items-center rounded-2xl border border-ink/10 p-1.5 shadow-[0_18px_44px_-16px_rgba(20,19,17,0.22)] sm:left-4">
            {TOOL_ITEMS.map((t) => {
              const Icon = t.icon;
              const active = tool === t.id;
              return (
                <div key={t.id} className="contents">
                  {t.divider && <span className="my-1 h-px w-6 bg-ink/10" />}
                  <button
                    type="button"
                    onClick={() => {
                      if (editingId) finishEditing();
                      setTool(t.id);
                    }}
                    className={cx(
                      'group relative flex h-9 w-9 items-center justify-center rounded-xl transition',
                      active
                        ? 'bg-[#ff5a2c] text-white shadow-sm'
                        : 'text-ink/55 hover:bg-ink/10 hover:text-ink',
                    )}
                    aria-label={t.label}
                    aria-pressed={active}
                  >
                    <Icon className="h-[17px] w-[17px]" />
                    <span className="pointer-events-none absolute left-[calc(100%+10px)] z-50 hidden whitespace-nowrap rounded-lg border border-ink/10 bg-[#f4f1ea] px-2.5 py-1.5 text-xs font-medium text-ink shadow-xl group-hover:block">
                      {t.label}{' '}
                      <span className="ml-1 font-mono text-[10px] text-ink/40">{t.key}</span>
                    </span>
                  </button>
                </div>
              );
            })}
            <span className="my-1 h-px w-6 bg-ink/10" />
            <div className="group relative">
              <button
                type="button"
                onClick={() => setPickerOpen(true)}
                className="flex h-9 w-9 items-center justify-center rounded-xl text-ink/55 transition hover:bg-ink/10 hover:text-ink"
                aria-label="Add from vault"
              >
                <ImageIcon className="h-[17px] w-[17px]" />
              </button>
              <span className="pointer-events-none absolute left-[calc(100%+10px)] z-50 hidden whitespace-nowrap rounded-lg border border-ink/10 bg-[#f4f1ea] px-2.5 py-1.5 text-xs font-medium text-ink shadow-xl group-hover:block">
                Add from vault
              </span>
            </div>
            <div className="group relative">
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                className="flex h-9 w-9 items-center justify-center rounded-xl text-ink/55 transition hover:bg-ink/10 hover:text-ink"
                aria-label="Upload images"
              >
                <Upload className="h-[17px] w-[17px]" />
              </button>
              <span className="pointer-events-none absolute left-[calc(100%+10px)] z-50 hidden whitespace-nowrap rounded-lg border border-ink/10 bg-[#f4f1ea] px-2.5 py-1.5 text-xs font-medium text-ink shadow-xl group-hover:block">
                Upload images
              </span>
            </div>
          </div>

          {/* Zoom controls */}
          <div className="glass absolute bottom-4 left-4 z-30 flex items-center gap-0.5 rounded-xl border border-ink/10 p-1 shadow-[0_16px_40px_-16px_rgba(20,19,17,0.22)]">
            <button
              type="button"
              onClick={() => zoomAtCenter(1 / 1.2)}
              className="flex h-8 w-8 items-center justify-center rounded-lg text-ink/60 transition hover:bg-ink/10 hover:text-ink"
              title="Zoom out (⌘−)"
              aria-label="Zoom out"
            >
              <Minus className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => zoomAtCenter(1 / viewport.scale)}
              className="h-8 min-w-[52px] rounded-lg px-1 font-mono text-[11px] font-medium text-ink/65 transition hover:bg-ink/10 hover:text-ink"
              title="Reset zoom to 100%"
            >
              {Math.round(viewport.scale * 100)}%
            </button>
            <button
              type="button"
              onClick={() => zoomAtCenter(1.2)}
              className="flex h-8 w-8 items-center justify-center rounded-lg text-ink/60 transition hover:bg-ink/10 hover:text-ink"
              title="Zoom in (⌘+)"
              aria-label="Zoom in"
            >
              <Plus className="h-4 w-4" />
            </button>
            <span className="mx-1 h-4 w-px bg-ink/10" />
            <button
              type="button"
              onClick={fitView}
              className="flex h-8 w-8 items-center justify-center rounded-lg text-ink/60 transition hover:bg-ink/10 hover:text-ink"
              title="Fit board to screen (⌘0)"
              aria-label="Fit board to screen"
            >
              <Maximize2 className="h-3.5 w-3.5" />
            </button>
          </div>

          {/* Selection quick bar */}
          {selection && selectedItems.length > 0 && (
            <div className="glass pointer-events-auto absolute bottom-4 left-1/2 z-30 flex max-w-[calc(100%-24px)] -translate-x-1/2 items-center gap-1 overflow-x-auto rounded-2xl border border-ink/10 p-1.5 shadow-[0_20px_50px_-18px_rgba(20,19,17,0.22)]">
              <span className="px-2 font-mono text-[10px] uppercase tracking-[0.12em] text-ink/45">
                {selectedItems.length} selected
              </span>
              {selectedItems.length > 1 && (
                <>
                  <span className="mx-0.5 h-5 w-px bg-ink/10" />
                  <SelBtn title="Align left" onClick={() => alignSelected('left')}>
                    <AlignHorizontalJustifyStart className="h-4 w-4" />
                  </SelBtn>
                  <SelBtn title="Align horizontal centres" onClick={() => alignSelected('hcenter')}>
                    <AlignHorizontalJustifyCenter className="h-4 w-4" />
                  </SelBtn>
                  <SelBtn title="Align right" onClick={() => alignSelected('right')}>
                    <AlignHorizontalJustifyEnd className="h-4 w-4" />
                  </SelBtn>
                  <span className="mx-0.5 h-5 w-px bg-ink/10" />
                  <SelBtn title="Align top" onClick={() => alignSelected('top')}>
                    <AlignVerticalJustifyStart className="h-4 w-4" />
                  </SelBtn>
                  <SelBtn title="Align vertical centres" onClick={() => alignSelected('vcenter')}>
                    <AlignVerticalJustifyCenter className="h-4 w-4" />
                  </SelBtn>
                  <SelBtn title="Align bottom" onClick={() => alignSelected('bottom')}>
                    <AlignVerticalJustifyEnd className="h-4 w-4" />
                  </SelBtn>
                  {selectedItems.length > 2 && (
                    <>
                      <span className="mx-0.5 h-5 w-px bg-ink/10" />
                      <SelBtn title="Distribute horizontally" onClick={() => distributeSelected('h')}>
                        <AlignHorizontalSpaceAround className="h-4 w-4" />
                      </SelBtn>
                      <SelBtn title="Distribute vertically" onClick={() => distributeSelected('v')}>
                        <AlignVerticalSpaceAround className="h-4 w-4" />
                      </SelBtn>
                    </>
                  )}
                  <SelBtn title="Tidy selection into a grid" onClick={() => tidyItems(selection.ids)}>
                    <Sparkles className="h-4 w-4" />
                  </SelBtn>
                </>
              )}
              {selectedItems.length === 1 && selectedItems[0].kind === 'image' && (
                <SelBtn
                  title="Add palette swatches from this image"
                  onClick={() => {
                    const it = selectedItems[0] as ImageItem;
                    const p = getAnalysis(it.imageId)?.palette ?? workspace.images[it.imageId]?.palette;
                    if (!p || !p.length) {
                      ui.toast('Palette is still being computed — try again in a second');
                      return;
                    }
                    const sw = newSwatchItem(it.x + it.w + 24 + (p.length * 92) / 2, it.y + 60, nextZ(boardRef.current.items), p.slice(0, 5), true);
                    updateBoard(boardRef.current.id, (b) => ({ ...b, items: [...b.items, sw], updatedAt: Date.now() }));
                    setSelection({ type: 'items', ids: [sw.id] });
                  }}
                >
                  <Palette className="h-4 w-4" />
                </SelBtn>
              )}
              <span className="mx-0.5 h-5 w-px bg-ink/10" />
              <SelBtn title="Send backward ([)" onClick={() => changeZ(selection.ids, 'backward')}>
                <ArrowDown className="h-4 w-4" />
              </SelBtn>
              <SelBtn title="Bring forward (])" onClick={() => changeZ(selection.ids, 'forward')}>
                <ArrowUp className="h-4 w-4" />
              </SelBtn>
              <SelBtn title="Duplicate (⌘D)" onClick={duplicateSelection}>
                <Copy className="h-4 w-4" />
              </SelBtn>
              <SelBtn title="Delete (⌫)" danger onClick={deleteSelection}>
                <Trash2 className="h-4 w-4" />
              </SelBtn>
            </div>
          )}

          {selectedConnector && activeConnector && (
            <div className="glass absolute bottom-4 left-1/2 z-30 flex -translate-x-1/2 items-center gap-1 rounded-2xl border border-ink/10 p-1.5 shadow-xl">
              <span className="px-2 font-mono text-[10px] uppercase tracking-[0.12em] text-ink/45">
                Connector
              </span>
              <SelBtn title="Delete connector (⌫)" danger onClick={deleteSelection}>
                <Trash2 className="h-4 w-4" />
              </SelBtn>
            </div>
          )}
        </div>

        {/* Inspector */}
        {inspectorOpen && (
          <aside className="hidden w-[300px] shrink-0 flex-col overflow-y-auto border-l border-ink/[0.07] bg-[#fdfcf9] lg:flex">
            {selection && selectedItems.length === 1 && selectedItems[0].kind === 'image' ? (
              (() => {
                const it = selectedItems[0] as ImageItem;
                const img = workspace.images[it.imageId];
                const analysis = getAnalysis(it.imageId);
                const palette = analysis?.palette ?? img?.palette ?? [];
                return (
                  <div className="space-y-5 p-4">
                    <div>
                      <Label>Image</Label>
                      <div className="overflow-hidden rounded-xl border border-ink/10 bg-[#f4f1ea]">
                        <img
                          src={imageSrc(img, 'thumb')}
                          alt={img?.title ?? ''}
                          className="h-32 w-full object-cover"
                          draggable={false}
                        />
                      </div>
                      <p className="mt-2 line-clamp-1 text-[13px] font-medium text-ink/85">
                        {img?.title ?? 'Missing image'}
                      </p>
                      <p className="mt-0.5 line-clamp-1 text-[11px] text-ink/35">
                        {img?.creator ? `${img.creator} · ` : ''}
                        {img?.license ?? ''}
                      </p>
                    </div>

                    {palette.length > 0 && (
                      <div>
                        <Label>Palette</Label>
                        <div className="flex h-8 overflow-hidden rounded-lg border border-ink/10">
                          {palette.slice(0, 6).map((hex, i) => (
                            <span key={`${hex}-${i}`} className="flex-1" style={{ backgroundColor: hex }} title={hex} />
                          ))}
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            const sw = newSwatchItem(it.x + it.w + 24 + (palette.length * 92) / 2, it.y + 60, nextZ(boardRef.current.items), palette.slice(0, 5), true);
                            updateBoard(boardRef.current.id, (b) => ({ ...b, items: [...b.items, sw], updatedAt: Date.now() }));
                            setSelection({ type: 'items', ids: [sw.id] });
                          }}
                          className="mt-2 flex h-8 w-full items-center justify-center gap-1.5 rounded-lg border border-ink/10 bg-ink/[0.03] text-xs font-medium text-ink/70 transition hover:border-ink/25 hover:text-ink"
                        >
                          <Palette className="h-3.5 w-3.5" />
                          Place swatches on canvas
                        </button>
                      </div>
                    )}

                    {img && (
                      <div>
                        <Label>Your tags</Label>
                        <div className="mb-2 flex flex-wrap gap-1">
                          {img.customTags.length === 0 && img.autoTags.length === 0 && (
                            <span className="text-[11px] text-ink/30">No tags yet</span>
                          )}
                          {img.customTags.map((t) => (
                            <span key={t} className="inline-flex items-center gap-1 rounded-full border border-[#ff5a2c]/40 bg-[#ff5a2c]/10 py-0.5 pl-2 pr-1 text-[11px] text-[#b8451f]">
                              #{t}
                              <button
                                type="button"
                                onClick={() => workspace.removeCustomTag(img.id, t)}
                                className="rounded-full p-0.5 hover:bg-ink/10"
                                aria-label={`Remove tag ${t}`}
                              >
                                <X className="h-2.5 w-2.5" />
                              </button>
                            </span>
                          ))}
                          {img.autoTags.map((t) => (
                            <span key={t} className="rounded-full bg-ink/[0.06] px-2 py-0.5 text-[11px] text-ink/55">
                              {t}
                            </span>
                          ))}
                        </div>
                        <form
                          onSubmit={(e) => {
                            e.preventDefault();
                            addTagToSelectedImage(img.id);
                          }}
                          className="flex gap-1.5"
                        >
                          <input
                            value={activeTagInput}
                            onChange={(e) => setActiveTagInput(e.target.value)}
                            placeholder="Add a tag…"
                            maxLength={28}
                            className="h-8 min-w-0 flex-1 rounded-lg border border-ink/10 bg-ink/[0.04] px-2.5 text-xs text-ink placeholder:text-ink/25 outline-none focus:border-[#ff5a2c]/60"
                          />
                          <button
                            type="submit"
                            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-ink/10 text-ink/60 transition hover:bg-ink/10 hover:text-ink"
                            aria-label="Add tag"
                          >
                            <Plus className="h-3.5 w-3.5" />
                          </button>
                        </form>
                      </div>
                    )}

                    <div>
                      <Label>Fit</Label>
                      <Segmented
                        value={it.fit}
                        options={[
                          { id: 'cover', label: 'Cover' },
                          { id: 'contain', label: 'Contain' },
                        ]}
                        onChange={(v) => patchItem(it.id, { fit: v })}
                      />
                    </div>
                    <Range
                      label="Corner radius"
                      value={it.radius}
                      min={0}
                      max={40}
                      suffix="px"
                      onChange={(v) => patchItem(it.id, { radius: Math.round(v) }, false)}
                    />
                    <Range
                      label="Rotation"
                      value={it.rotation}
                      min={-45}
                      max={45}
                      suffix="°"
                      onChange={(v) => patchItem(it.id, { rotation: v }, false)}
                    />
                    <div>
                      <Label>Caption</Label>
                      <input
                        value={it.caption ?? ''}
                        onChange={(e) => patchItem(it.id, { caption: e.target.value.slice(0, 80) }, false)}
                        placeholder="Add a polaroid caption…"
                        className="h-9 w-full rounded-lg border border-ink/10 bg-ink/[0.04] px-2.5 text-xs text-ink placeholder:text-ink/25 outline-none focus:border-[#ff5a2c]/60"
                      />
                    </div>

                    <LayerButtons
                      onZ={(mode) => changeZ([it.id], mode)}
                      onDuplicate={duplicateSelection}
                      onDelete={deleteSelection}
                      frame={false}
                    />
                  </div>
                );
              })()
            ) : selection && selectedItems.length === 1 && selectedItems[0].kind === 'note' ? (
              (() => {
                const it = selectedItems[0] as NoteItem;
                return (
                  <div className="space-y-5 p-4">
                    <div>
                      <Label>Sticky note</Label>
                      <textarea
                        value={it.text}
                        onChange={(e) => patchItem(it.id, { text: e.target.value.slice(0, 600) } as Partial<CanvasItem>, false)}
                        onFocus={() => checkpointBoard(boardRef.current.id)}
                        rows={5}
                        placeholder="Write something…"
                        className="w-full resize-none rounded-xl border border-ink/10 bg-ink/[0.04] p-3 font-hand text-xl leading-tight text-ink placeholder:text-ink/25 outline-none focus:border-[#ff5a2c]/60"
                        style={{ color: noteInk(it.color) === '#f3f0e8' ? '#f3f0e8' : undefined }}
                      />
                    </div>
                    <div>
                      <Label>Paper colour</Label>
                      <Swatches
                        colors={NOTE_COLORS.map((c) => c.value)}
                        value={it.color}
                        onChange={(c) => patchItem(it.id, { color: c })}
                      />
                    </div>
                    <Range
                      label="Rotation"
                      value={it.rotation}
                      min={-20}
                      max={20}
                      suffix="°"
                      onChange={(v) => patchItem(it.id, { rotation: v }, false)}
                    />
                    <LayerButtons
                      onZ={(mode) => changeZ([it.id], mode)}
                      onDuplicate={duplicateSelection}
                      onDelete={deleteSelection}
                      frame={false}
                    />
                  </div>
                );
              })()
            ) : selection && selectedItems.length === 1 && selectedItems[0].kind === 'text' ? (
              (() => {
                const it = selectedItems[0] as TextItem;
                return (
                  <div className="space-y-5 p-4">
                    <div>
                      <Label>Text</Label>
                      <textarea
                        value={it.text}
                        onChange={(e) => patchItem(it.id, { text: e.target.value.slice(0, 600) } as Partial<CanvasItem>, false)}
                        onFocus={() => checkpointBoard(boardRef.current.id)}
                        rows={3}
                        placeholder="Type something…"
                        className="w-full resize-none rounded-xl border border-ink/10 bg-ink/[0.04] p-3 text-sm leading-snug text-ink placeholder:text-ink/25 outline-none focus:border-[#ff5a2c]/60"
                      />
                    </div>
                    <div>
                      <Label>Typeface</Label>
                      <Segmented
                        value={it.font}
                        options={[
                          { id: 'serif', label: <span className="font-serif text-[15px]">Serif</span> },
                          { id: 'sans', label: 'Sans' },
                          { id: 'mono', label: 'Mono' },
                        ]}
                        onChange={(v) => patchItem(it.id, { font: v })}
                      />
                    </div>
                    <Range
                      label="Size"
                      value={it.size}
                      min={14}
                      max={180}
                      suffix="px"
                      onChange={(v) => patchItem(it.id, { size: Math.round(v) }, false)}
                    />
                    <div>
                      <Label>Weight</Label>
                      <Segmented
                        value={String(it.weight) as '400' | '500' | '600'}
                        options={[
                          { id: '400', label: 'Regular' },
                          { id: '500', label: 'Medium' },
                          { id: '600', label: 'Semibold' },
                        ]}
                        onChange={(v) => patchItem(it.id, { weight: Number(v) as 400 | 500 | 600 })}
                      />
                    </div>
                    <div>
                      <Label>Align</Label>
                      <Segmented
                        value={it.align}
                        options={[
                          { id: 'left', label: 'Left' },
                          { id: 'center', label: 'Centre' },
                          { id: 'right', label: 'Right' },
                        ]}
                        onChange={(v) => patchItem(it.id, { align: v })}
                      />
                    </div>
                    <div>
                      <Label>Colour</Label>
                      <Swatches
                        colors={TEXT_COLORS}
                        value={it.color}
                        onChange={(c) => patchItem(it.id, { color: c })}
                      />
                      <input
                        type="color"
                        value={it.color}
                        onChange={(e) => patchItem(it.id, { color: e.target.value }, false)}
                        className="mt-2 h-7 w-full cursor-pointer rounded-lg border border-ink/10 bg-transparent"
                        aria-label="Custom text colour"
                      />
                    </div>
                    <Range
                      label="Rotation"
                      value={it.rotation}
                      min={-30}
                      max={30}
                      suffix="°"
                      onChange={(v) => patchItem(it.id, { rotation: v }, false)}
                    />
                    <LayerButtons
                      onZ={(mode) => changeZ([it.id], mode)}
                      onDuplicate={duplicateSelection}
                      onDelete={deleteSelection}
                      frame={false}
                    />
                  </div>
                );
              })()
            ) : selection && selectedItems.length === 1 && selectedItems[0].kind === 'swatch' ? (
              (() => {
                const it = selectedItems[0] as SwatchItem;
                return (
                  <div className="space-y-5 p-4">
                    <div>
                      <Label>Swatch</Label>
                      <div className="flex h-16 overflow-hidden rounded-xl border border-ink/10">
                        {it.colors.map((c, i) => (
                          <span key={`${c}-${i}`} className="flex-1" style={{ backgroundColor: c }} />
                        ))}
                      </div>
                      <div className="mt-2 flex flex-wrap gap-1">
                        {it.colors.map((c, i) => (
                          <span key={`${c}-${i}`} className="rounded bg-ink/[0.05] px-1.5 py-0.5 font-mono text-[10px] text-ink/50">
                            {c.replace('#', '').toUpperCase()}
                          </span>
                        ))}
                      </div>
                    </div>
                    <div>
                      <Label>Layout</Label>
                      <Segmented
                        value={it.layout}
                        options={[
                          { id: 'row', label: 'Row' },
                          { id: 'stack', label: 'Stack' },
                          { id: 'grid', label: 'Grid' },
                        ]}
                        onChange={(v) => patchItem(it.id, { layout: v })}
                      />
                    </div>
                    <label className="flex cursor-pointer items-center justify-between rounded-xl border border-ink/10 bg-ink/[0.03] px-3 py-2.5 text-xs text-ink/70">
                      Show hex codes
                      <input
                        type="checkbox"
                        checked={it.showHex}
                        onChange={(e) => patchItem(it.id, { showHex: e.target.checked })}
                        className="h-4 w-4 accent-[#ff5a2c]"
                      />
                    </label>
                    <p className="text-[11px] leading-relaxed text-ink/30">
                      Swatches are pulled from the palette of the selected or most recent image.
                      Select an image first, then press S on the canvas for its palette.
                    </p>
                    <LayerButtons
                      onZ={(mode) => changeZ([it.id], mode)}
                      onDuplicate={duplicateSelection}
                      onDelete={deleteSelection}
                      frame={false}
                    />
                  </div>
                );
              })()
            ) : selection && selectedItems.length === 1 && selectedItems[0].kind === 'frame' ? (
              (() => {
                const it = selectedItems[0] as FrameItem;
                return (
                  <div className="space-y-5 p-4">
                    <div>
                      <Label>Section label</Label>
                      <input
                        value={it.title}
                        onChange={(e) => patchItem(it.id, { title: e.target.value.slice(0, 40) }, false)}
                        className="h-9 w-full rounded-lg border border-ink/10 bg-ink/[0.04] px-2.5 text-sm text-ink outline-none focus:border-[#ff5a2c]/60"
                      />
                    </div>
                    <div>
                      <Label>Accent</Label>
                      <Swatches
                        colors={[ACCENT, '#f3ecdc', '#6aa8ff', '#7ed6a6', '#f2cf4a', '#f39ac0', '#16161a']}
                        value={it.color}
                        onChange={(c) => patchItem(it.id, { color: c })}
                      />
                    </div>
                    <p className="text-[11px] leading-relaxed text-ink/30">
                      Sections sit behind your images and notes. Drag the label to move the frame;
                      double-click the label to rename it.
                    </p>
                    <LayerButtons
                      onZ={(mode) => changeZ([it.id], mode)}
                      onDuplicate={duplicateSelection}
                      onDelete={deleteSelection}
                      frame
                    />
                  </div>
                );
              })()
            ) : selection && selectedItems.length > 1 ? (
              <div className="space-y-5 p-4">
                <div>
                  <Label>Selection</Label>
                  <p className="font-serif text-2xl leading-tight text-[#141311]">
                    {selectedItems.length} elements
                  </p>
                  <p className="mt-1 text-xs leading-relaxed text-ink/35">
                    Align or distribute from the bar below the canvas, or tidy everything into a
                    calm grid.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => tidyItems(selection.ids)}
                  className="flex h-10 w-full items-center justify-center gap-2 rounded-xl bg-[#141311] text-sm font-semibold text-[#f6f4ef] transition hover:bg-[#e9e5dc]"
                >
                  <Sparkles className="h-4 w-4" />
                  Tidy into a grid
                </button>
                <div>
                  <Label>Align</Label>
                  <div className="grid grid-cols-3 gap-1.5">
                    {(
                      [
                        ['left', 'Left'],
                        ['hcenter', 'H-centre'],
                        ['right', 'Right'],
                        ['top', 'Top'],
                        ['vcenter', 'V-centre'],
                        ['bottom', 'Bottom'],
                      ] as const
                    ).map(([m, label]) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => alignSelected(m)}
                        className="h-8 rounded-lg border border-ink/10 bg-ink/[0.03] text-[11px] font-medium text-ink/65 transition hover:border-ink/25 hover:text-ink"
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
                <div>
                  <Label>Distribute</Label>
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      disabled={selectedItems.length < 3}
                      onClick={() => distributeSelected('h')}
                      className="h-8 rounded-lg border border-ink/10 bg-ink/[0.03] text-[11px] font-medium text-ink/65 transition hover:border-ink/25 hover:text-ink disabled:opacity-35"
                    >
                      Horizontally
                    </button>
                    <button
                      type="button"
                      disabled={selectedItems.length < 3}
                      onClick={() => distributeSelected('v')}
                      className="h-8 rounded-lg border border-ink/10 bg-ink/[0.03] text-[11px] font-medium text-ink/65 transition hover:border-ink/25 hover:text-ink disabled:opacity-35"
                    >
                      Vertically
                    </button>
                  </div>
                </div>
                <LayerButtons
                  onZ={(mode) => changeZ(selection.ids, mode)}
                  onDuplicate={duplicateSelection}
                  onDelete={deleteSelection}
                  frame={false}
                />
              </div>
            ) : activeConnector ? (
              <div className="space-y-5 p-4">
                <div>
                  <Label>Connector</Label>
                  <p className="font-serif text-2xl leading-tight text-[#141311]">Flow arrow</p>
                </div>
                <div>
                  <Label>Style</Label>
                  <Segmented
                    value={activeConnector.style}
                    options={[
                      { id: 'arrow', label: 'Arrow' },
                      { id: 'line', label: 'Line' },
                      { id: 'dashed', label: 'Dashed' },
                    ]}
                    onChange={(v) =>
                      updateBoard(board.id, (b) => ({
                        ...b,
                        connectors: b.connectors.map((c) => (c.id === activeConnector.id ? { ...c, style: v } : c)),
                        updatedAt: Date.now(),
                      }))
                    }
                  />
                </div>
                <div>
                  <Label>Colour</Label>
                  <Swatches
                    colors={CONNECTOR_COLORS}
                    value={activeConnector.color}
                    onChange={(c) =>
                      updateBoard(board.id, (b) => ({
                        ...b,
                        connectors: b.connectors.map((cn) => (cn.id === activeConnector.id ? { ...cn, color: c } : cn)),
                        updatedAt: Date.now(),
                      }))
                    }
                  />
                </div>
                <div>
                  <Label>Label</Label>
                  <input
                    value={activeConnector.label ?? ''}
                    onChange={(e) =>
                      updateBoard(
                        board.id,
                        (b) => ({
                          ...b,
                          connectors: b.connectors.map((cn) =>
                            cn.id === activeConnector.id ? { ...cn, label: e.target.value.slice(0, 40) } : cn,
                          ),
                          updatedAt: Date.now(),
                        }),
                        { history: false },
                      )
                    }
                    placeholder="e.g. leads to, then…"
                    className="h-9 w-full rounded-lg border border-ink/10 bg-ink/[0.04] px-2.5 text-xs text-ink placeholder:text-ink/25 outline-none focus:border-[#ff5a2c]/60"
                  />
                </div>
                <button
                  type="button"
                  onClick={deleteSelection}
                  className="flex h-10 w-full items-center justify-center gap-2 rounded-xl border border-red-500/25 bg-red-500/10 text-sm font-medium text-red-700 transition hover:bg-red-400/20"
                >
                  <Trash2 className="h-4 w-4" />
                  Delete connector
                </button>
              </div>
            ) : (
              /* Board inspector */
              <div className="space-y-5 p-4">
                <div>
                  <Label>Board</Label>
                  <p className="font-serif text-2xl leading-tight text-[#141311]">{board.name}</p>
                  <p className="mt-1 text-[11px] text-ink/30">
                    Edited {relTime(board.updatedAt)} · {items.length} {items.length === 1 ? 'element' : 'elements'}
                  </p>
                </div>
                <div>
                  <Label>Description</Label>
                  <textarea
                    value={board.description}
                    onChange={(e) =>
                      updateBoard(board.id, (b) => ({ ...b, description: e.target.value.slice(0, 300) }), { history: false })
                    }
                    rows={3}
                    placeholder="What is this board for?"
                    className="w-full resize-none rounded-xl border border-ink/10 bg-ink/[0.04] p-3 text-xs leading-relaxed text-ink placeholder:text-ink/25 outline-none focus:border-[#ff5a2c]/60"
                  />
                </div>
                <div>
                  <Label>Background</Label>
                  <div className="grid grid-cols-2 gap-2">
                    {BACKGROUNDS.map((b) => {
                      const active = board.bg === b.id;
                      return (
                        <button
                          key={b.id}
                          type="button"
                          onClick={() => updateBoard(board.id, (bb) => ({ ...bb, bg: b.id, updatedAt: Date.now() }))}
                          className={cx(
                            'group relative h-[58px] overflow-hidden rounded-xl border text-left transition',
                            active ? 'border-[#ff5a2c] ring-2 ring-[#ff5a2c]/40' : 'border-ink/10 hover:border-ink/30',
                          )}
                          style={{
                            backgroundColor: b.fill,
                            backgroundImage:
                              b.pattern === 'dots'
                                ? `radial-gradient(${b.patternColor} 1.2px, transparent 1.4px)`
                                : b.pattern === 'grid'
                                  ? `linear-gradient(${b.patternColor} 1px, transparent 1px), linear-gradient(90deg, ${b.patternColor} 1px, transparent 1px)`
                                  : undefined,
                            backgroundSize: b.pattern === 'dots' ? '12px 12px' : '16px 16px',
                          }}
                        >
                          <span
                            className="absolute bottom-1.5 left-2 font-mono text-[9px] font-semibold uppercase tracking-[0.14em]"
                            style={{ color: b.ink }}
                          >
                            {b.label}
                          </span>
                          {active && (
                            <span className="absolute right-1.5 top-1.5 flex h-4 w-4 items-center justify-center rounded-full bg-[#ff5a2c] text-white">
                              <Check className="h-2.5 w-2.5" />
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
                <div className="space-y-2">
                  <button
                    type="button"
                    onClick={() => tidyItems()}
                    disabled={items.filter((i) => i.kind !== 'frame').length === 0}
                    className="flex h-10 w-full items-center justify-center gap-2 rounded-xl border border-ink/10 bg-ink/[0.03] text-sm font-medium text-ink/75 transition hover:border-ink/25 hover:bg-ink/[0.06] hover:text-ink disabled:opacity-35"
                  >
                    <Sparkles className="h-4 w-4 text-[#d9532a]" />
                    Tidy canvas into a grid
                  </button>
                  <button
                    type="button"
                    onClick={() => setPickerOpen(true)}
                    className="flex h-10 w-full items-center justify-center gap-2 rounded-xl border border-ink/10 bg-ink/[0.03] text-sm font-medium text-ink/75 transition hover:border-ink/25 hover:bg-ink/[0.06] hover:text-ink"
                  >
                    <ImageIcon className="h-4 w-4" />
                    Add images from vault
                  </button>
                </div>
                <div className="rounded-xl border border-ink/[0.07] bg-ink/[0.02] p-3">
                  <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-ink/35">
                    Gestures
                  </p>
                  <ul className="mt-2 space-y-1.5 text-[11px] leading-relaxed text-ink/40">
                    <li>Scroll to pan · ⌘/Ctrl + scroll to zoom</li>
                    <li>Space + drag to pan from anywhere</li>
                    <li>Drag on empty space to marquee-select</li>
                    <li>Double-click a note or text to edit</li>
                  </ul>
                  <button
                    type="button"
                    onClick={() => setShortcutsOpen(true)}
                    className="mt-2.5 inline-flex items-center gap-1.5 text-[11px] font-medium text-[#d9532a] transition hover:text-[#b8451f]"
                  >
                    <Keyboard className="h-3.5 w-3.5" />
                    All shortcuts
                  </button>
                </div>
                <div className="border-t border-ink/[0.07] pt-4">
                  {confirmClear ? (
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          checkpointBoard(board.id);
                          updateBoard(board.id, (b) => ({ ...b, items: [], connectors: [], updatedAt: Date.now() }), { history: false });
                          setSelection(null);
                          setSelectedConnector(null);
                          setConfirmClear(false);
                          ui.toast('Canvas cleared — ⌘Z to undo');
                        }}
                        className="h-9 flex-1 rounded-lg bg-red-500/85 text-xs font-semibold text-white transition hover:bg-red-600"
                      >
                        Yes, clear canvas
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmClear(false)}
                        className="h-9 flex-1 rounded-lg border border-ink/10 text-xs font-medium text-ink/60 transition hover:bg-ink/[0.05]"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmClear(true)}
                      disabled={items.length === 0}
                      className="flex h-9 w-full items-center justify-center gap-2 rounded-lg text-xs font-medium text-ink/35 transition hover:bg-red-400/10 hover:text-red-700 disabled:opacity-30"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      Clear canvas
                    </button>
                  )}
                </div>
              </div>
            )}
          </aside>
        )}
      </div>

      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          if (files.length) void handleFiles(files, viewportCenterWorld());
          e.currentTarget.value = '';
        }}
      />

      {pickerOpen && (
        <ImagePicker
          title="Add images to the moodboard"
          onClose={() => setPickerOpen(false)}
          onPick={(picked) => addImagesToBoard(picked, viewportCenterWorld())}
        />
      )}

      {shortcutsOpen && (
        <ModalShell onClose={() => setShortcutsOpen(false)} className="max-w-[640px]" label="Keyboard shortcuts">
          <div className="overflow-hidden rounded-2xl border border-ink/10 bg-[#fdfcf9] shadow-2xl">
            <div className="flex items-center justify-between border-b border-ink/[0.07] p-5">
              <div>
                <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.18em] text-[#d9532a]">
                  Canvas cheatsheet
                </p>
                <h2 className="mt-1 font-serif text-[28px] leading-none text-[#141311]">
                  Shortcuts &amp; gestures
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setShortcutsOpen(false)}
                className="flex h-8 w-8 items-center justify-center rounded-full text-ink/45 hover:bg-ink/10 hover:text-ink"
                aria-label="Close"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="max-h-[60vh] overflow-y-auto p-4">
              {['Tools', 'Canvas', 'Edit', 'View'].map((group) => (
                <div key={group} className="mb-4 last:mb-0">
                  <p className="mb-1.5 px-1 font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-ink/30">
                    {group}
                  </p>
                  <div className="grid gap-1 sm:grid-cols-2">
                    {SHORTCUTS.filter((s) => s.group === group).map((s) => (
                      <div
                        key={s.keys + s.label}
                        className="flex items-center justify-between gap-3 rounded-lg border border-ink/[0.05] bg-ink/[0.02] px-3 py-2"
                      >
                        <span className="text-xs text-ink/60">{s.label}</span>
                        <span className="shrink-0 rounded-md border border-ink/10 bg-ink/[0.05] px-1.5 py-0.5 font-mono text-[10px] text-ink/70">
                          {s.keys}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </ModalShell>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Selection bar button                                                */
/* ------------------------------------------------------------------ */

function SelBtn({
  title,
  onClick,
  danger,
  children,
}: {
  title: string;
  onClick: () => void;
  danger?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      onClick={onClick}
      className={cx(
        'flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition',
        danger
          ? 'text-ink/60 hover:bg-red-500/15 hover:text-red-700'
          : 'text-ink/60 hover:bg-ink/10 hover:text-ink',
      )}
    >
      {children}
    </button>
  );
}

function LayerButtons({
  onZ,
  onDuplicate,
  onDelete,
  frame,
}: {
  onZ: (mode: 'front' | 'back' | 'forward' | 'backward') => void;
  onDuplicate: () => void;
  onDelete: () => void;
  frame?: boolean;
}) {
  return (
    <div className="space-y-2 border-t border-ink/[0.07] pt-4">
      {!frame && (
        <div>
          <Label>Layers</Label>
          <div className="grid grid-cols-4 gap-1.5">
            {(
              [
                ['front', 'Front'],
                ['forward', 'Up'],
                ['backward', 'Down'],
                ['back', 'Back'],
              ] as const
            ).map(([m, label]) => (
              <button
                key={m}
                type="button"
                onClick={() => onZ(m)}
                className="h-8 rounded-lg border border-ink/10 bg-ink/[0.03] text-[11px] font-medium text-ink/60 transition hover:border-ink/25 hover:text-ink"
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      )}
      <div className="flex gap-2">
        <button
          type="button"
          onClick={onDuplicate}
          className="flex h-9 flex-1 items-center justify-center gap-1.5 rounded-lg border border-ink/10 bg-ink/[0.03] text-xs font-medium text-ink/70 transition hover:border-ink/25 hover:text-ink"
        >
          <Copy className="h-3.5 w-3.5" />
          Duplicate
        </button>
        <button
          type="button"
          onClick={onDelete}
          className="flex h-9 flex-1 items-center justify-center gap-1.5 rounded-lg border border-red-500/25 bg-red-500/[0.07] text-xs font-medium text-red-700 transition hover:bg-red-500/15"
        >
          <Trash2 className="h-3.5 w-3.5" />
          Delete
        </button>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Connector layer                                                     */
/* ------------------------------------------------------------------ */

function ConnectorsLayer({
  board,
  itemMap,
  selectedId,
  bgFill,
  draft,
  onSelect,
}: {
  board: Board;
  itemMap: Map<string, CanvasItem>;
  selectedId: string | null;
  bgFill: string;
  draft: { fromId: string; x: number; y: number } | null;
  onSelect: (id: string) => void;
}) {
  return (
    <svg
      className="pointer-events-none absolute left-0 top-0 overflow-visible"
      width={1}
      height={1}
      style={{ overflow: 'visible', zIndex: 400000 }}
    >
      {board.connectors.map((c) => {
        const a = itemMap.get(c.from);
        const b = itemMap.get(c.to);
        if (!a || !b) return null;
        const g = connectorGeometry(a, b);
        const selected = selectedId === c.id;
        const size = 12;
        const ang = g.endAngle;
        const bx = g.x2 - Math.cos(ang) * size;
        const by = g.y2 - Math.sin(ang) * size;
        const px = Math.cos(ang + Math.PI / 2) * (size * 0.55);
        const py = Math.sin(ang + Math.PI / 2) * (size * 0.55);
        return (
          <g key={c.id}>
            <path
              d={g.path}
              fill="none"
              stroke="transparent"
              strokeWidth={18}
              style={{ pointerEvents: 'stroke', cursor: 'pointer' }}
              onPointerDown={(e) => {
                e.stopPropagation();
                onSelect(c.id);
              }}
            />
            {selected && (
              <path
                d={g.path}
                fill="none"
                stroke={ACCENT}
                strokeOpacity={0.3}
                strokeWidth={8}
                strokeLinecap="round"
                style={{ pointerEvents: 'none' }}
              />
            )}
            <path
              d={g.path}
              fill="none"
              stroke={c.color}
              strokeWidth={2.6}
              strokeLinecap="round"
              strokeDasharray={c.style === 'dashed' ? '8 7' : undefined}
              style={{ pointerEvents: 'none' }}
            />
            {c.style === 'arrow' && (
              <polygon
                points={`${g.x2},${g.y2} ${bx + px},${by + py} ${bx - px},${by - py}`}
                fill={c.color}
                style={{ pointerEvents: 'none' }}
              />
            )}
            {c.label && (
              <text
                x={g.midX}
                y={g.midY}
                textAnchor="middle"
                dominantBaseline="central"
                fontSize={14}
                fontWeight={600}
                fill={c.color}
                stroke={bgFill}
                strokeWidth={6}
                paintOrder="stroke"
                strokeLinejoin="round"
                style={{ pointerEvents: 'none', fontFamily: '"Inter Variable", sans-serif' }}
              >
                {c.label}
              </text>
            )}
          </g>
        );
      })}
      {draft &&
        (() => {
          const from = itemMap.get(draft.fromId);
          if (!from) return null;
          const cx = from.x + from.w / 2;
          const cy = from.y + from.h / 2;
          return (
            <g>
              <line
                x1={cx}
                y1={cy}
                x2={draft.x}
                y2={draft.y}
                stroke={ACCENT}
                strokeWidth={2.4}
                strokeDasharray="7 6"
                strokeLinecap="round"
              />
              <circle cx={draft.x} cy={draft.y} r={5} fill={ACCENT} />
            </g>
          );
        })()}
    </svg>
  );
}

/* ------------------------------------------------------------------ */
/* Canvas item node                                                    */
/* ------------------------------------------------------------------ */

function CanvasItemNode({
  item,
  selected,
  singleSelected,
  editing,
  tool,
  spaceDown,
  onPointerDown,
  onDoubleClick,
  onResize,
  onConnectStart,
  onTextChange,
  onFinishEdit,
}: {
  item: Exclude<CanvasItem, FrameItem>;
  selected: boolean;
  singleSelected: boolean;
  editing: boolean;
  tool: Tool;
  spaceDown: boolean;
  onPointerDown: (e: ReactPointerEvent) => void;
  onDoubleClick: (e: React.MouseEvent) => void;
  onResize: (e: ReactPointerEvent, h: HandleId) => void;
  onConnectStart: (e: ReactPointerEvent) => void;
  onTextChange: (text: string) => void;
  onFinishEdit: () => void;
}) {
  const workspace = useWorkspace();
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);

  const showHandles = singleSelected && !editing && tool === 'select' && !spaceDown;
  const showNub = singleSelected && !editing && (tool === 'select' || tool === 'connect') && !spaceDown;

  const cursor =
    tool === 'hand' || spaceDown
      ? 'grab'
      : tool === 'connect'
        ? 'crosshair'
        : tool === 'select'
          ? editing
            ? 'text'
            : 'move'
          : 'default';

  return (
    <div
      data-item-id={item.id}
      className={cx('absolute', selected && 'z-[1]')}
      style={{
        left: item.x,
        top: item.y,
        width: item.w,
        height: item.h,
        transform: item.rotation ? `rotate(${item.rotation}deg)` : undefined,
        zIndex: item.z,
        outline: selected ? `2px solid ${ACCENT}` : undefined,
        outlineOffset: 2,
        borderRadius: item.kind === 'image' ? (item as ImageItem).radius ?? 12 : item.kind === 'swatch' ? 12 : item.kind === 'note' ? 4 : undefined,
        cursor,
      }}
      onPointerDown={onPointerDown}
      onDoubleClick={onDoubleClick}
    >
      {item.kind === 'image' &&
        (() => {
          const it = item as ImageItem;
          const img = workspace.images[it.imageId];
          const src = imageSrc(img, 'thumb');
          const radius = it.radius ?? 12;
          const inner = (
            <>
              {!loaded && !failed && <div className="shimmer absolute inset-0" />}
              {failed || !src ? (
                <div className="flex h-full w-full items-center justify-center bg-[#efebe3] text-ink/25">
                  <ImageIcon className="h-8 w-8" />
                </div>
              ) : (
                <img
                  src={src}
                  alt={img?.title ?? ''}
                  draggable={false}
                  onLoad={(e) => {
                    setLoaded(true);
                    analyzeElement(it.imageId, e.currentTarget);
                  }}
                  onError={() => setFailed(true)}
                  className={cx(
                    'pointer-events-none h-full w-full select-none transition-opacity duration-300',
                    it.fit === 'contain' ? 'object-contain' : 'object-cover',
                    loaded ? 'opacity-100' : 'opacity-0',
                  )}
                  style={{ borderRadius: it.caption ? 0 : radius }}
                />
              )}
            </>
          );
          if (it.caption) {
            return (
              <div
                className="flex h-full w-full flex-col overflow-hidden bg-[#f4f0e6] shadow-[0_10px_30px_-12px_rgba(0,0,0,0.5)]"
                style={{ borderRadius: radius }}
              >
                <div className="relative min-h-0 flex-1 overflow-hidden bg-[#f4f1ea]">{inner}</div>
                <div className="flex h-9 shrink-0 items-center justify-center truncate px-2 font-hand text-[19px] leading-none text-[#1c1a16]">
                  {it.caption}
                </div>
              </div>
            );
          }
          return (
            <div
              className="relative h-full w-full overflow-hidden bg-[#f4f1ea] shadow-[0_10px_30px_-14px_rgba(0,0,0,0.55)]"
              style={{ borderRadius: radius }}
            >
              {inner}
            </div>
          );
        })()}

      {item.kind === 'note' &&
        (() => {
          const it = item as NoteItem;
          const ink = noteInk(it.color);
          return (
            <div
              className="relative h-full w-full overflow-hidden rounded-[4px] shadow-[0_14px_30px_-12px_rgba(0,0,0,0.55)]"
              style={{ backgroundColor: it.color }}
            >
              {editing ? (
                <textarea
                  autoFocus
                  value={it.text}
                  onChange={(e) => onTextChange(e.target.value.slice(0, 600))}
                  onBlur={onFinishEdit}
                  onFocus={(e) => e.currentTarget.select()}
                  onPointerDown={(e) => e.stopPropagation()}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') e.currentTarget.blur();
                  }}
                  placeholder="Write something…"
                  className="h-full w-full resize-none bg-transparent p-4 text-center font-hand leading-[0.98] outline-none placeholder:opacity-35"
                  style={{ color: ink, fontSize: Math.max(18, Math.min(30, it.w / 9)), caretColor: ink }}
                />
              ) : (
                <div
                  className="flex h-full w-full items-center justify-center overflow-hidden whitespace-pre-wrap p-4 text-center font-hand leading-[0.98]"
                  style={{ color: ink, fontSize: Math.max(18, Math.min(30, it.w / 9)) }}
                >
                  {it.text || <span className="opacity-30">Double-click to write…</span>}
                </div>
              )}
            </div>
          );
        })()}

      {item.kind === 'text' &&
        (() => {
          const it = item as TextItem;
          const font = it.font === 'serif' ? FONT_STACKS.serif : it.font === 'mono' ? FONT_STACKS.mono : FONT_STACKS.sans;
          return (
            <div className="relative h-full w-full">
              {editing ? (
                <textarea
                  autoFocus
                  value={it.text}
                  onChange={(e) => onTextChange(e.target.value.slice(0, 600))}
                  onBlur={onFinishEdit}
                  onFocus={(e) => e.currentTarget.select()}
                  onPointerDown={(e) => e.stopPropagation()}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') e.currentTarget.blur();
                  }}
                  className="h-full w-full resize-none overflow-hidden bg-transparent leading-[1.04] outline-none"
                  style={{
                    color: it.color,
                    fontFamily: font,
                    fontSize: it.size,
                    fontWeight: it.weight,
                    textAlign: it.align,
                    caretColor: it.color,
                  }}
                />
              ) : (
                <div
                  className="h-full w-full whitespace-pre-wrap leading-[1.04]"
                  style={{
                    color: it.color,
                    fontFamily: font,
                    fontSize: it.size,
                    fontWeight: it.weight,
                    textAlign: it.align,
                  }}
                >
                  {it.text || <span className="opacity-30">Double-click to type…</span>}
                </div>
              )}
            </div>
          );
        })()}

      {item.kind === 'swatch' &&
        (() => {
          const it = item as SwatchItem;
          const colors = it.colors.length ? it.colors : ['#ff5a2c'];
          const blocks: { hex: string; style: React.CSSProperties }[] = [];
          if (it.layout === 'stack') {
            const bh = 100 / colors.length;
            colors.forEach((c, i) => blocks.push({ hex: c, style: { top: `${i * bh}%`, left: 0, width: '100%', height: `${bh}%` } }));
          } else if (it.layout === 'grid') {
            const cols = 2;
            const rows = Math.ceil(colors.length / cols);
            const bw = 100 / cols;
            const bh = 100 / rows;
            colors.forEach((c, i) =>
              blocks.push({
                hex: c,
                style: {
                  top: `${Math.floor(i / cols) * bh}%`,
                  left: `${(i % cols) * bw}%`,
                  width: `${bw}%`,
                  height: `${bh}%`,
                },
              }),
            );
          } else {
            const bw = 100 / colors.length;
            colors.forEach((c, i) => blocks.push({ hex: c, style: { top: 0, left: `${i * bw}%`, width: `${bw}%`, height: '100%' } }));
          }
          return (
            <div className="relative h-full w-full overflow-hidden rounded-[12px] shadow-[0_10px_30px_-14px_rgba(0,0,0,0.55)]">
              {blocks.map((b, i) => (
                <div key={`${b.hex}-${i}`} className="absolute" style={{ ...b.style, backgroundColor: b.hex }} />
              ))}
              {it.showHex &&
                blocks.map((b, i) => (
                  <span
                    key={`hex-${b.hex}-${i}`}
                    className="pointer-events-none absolute flex items-end justify-center pb-1.5 font-mono text-[10px] font-medium"
                    style={{
                      ...b.style,
                      color: readableInkLocal(b.hex),
                    }}
                  >
                    {it.w * (parseFloat(String(b.style.width)) / 100) >= 44 ? b.hex.replace('#', '').toUpperCase() : ''}
                  </span>
                ))}
            </div>
          );
        })()}

      {/* selection handles */}
      {showHandles &&
        HANDLES.map((h) => (
          <span
            key={h.id}
            className={cx(
              'absolute z-10 h-2.5 w-2.5 rounded-full border-[1.5px] border-[#ff5a2c] bg-white shadow-[0_1px_4px_rgba(0,0,0,0.4)]',
              h.className,
            )}
            style={{ cursor: h.cursor }}
            onPointerDown={(e) => onResize(e, h.id)}
          />
        ))}

      {/* connector nub */}
      {showNub && (
        <button
          type="button"
          title="Drag to connect to another element"
          aria-label="Drag to connect"
          className="absolute -right-3.5 top-1/2 z-10 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-full border border-[#ff5a2c]/70 bg-[#ffffff] text-[#d9532a] shadow-md transition hover:scale-110 hover:bg-[#ff5a2c] hover:text-[#190b05]"
          style={{ cursor: 'crosshair' }}
          onPointerDown={(e) => onConnectStart(e)}
        >
          <CornerDownLeft className="h-3 w-3 -rotate-45" />
        </button>
      )}
    </div>
  );
}

function readableInkLocal(hex: string): string {
  const h = hex.replace('#', '');
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
  const n = parseInt(full.slice(0, 6), 16);
  if (!Number.isFinite(n)) return '#fff';
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  const lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  return lum > 0.58 ? '#16161a' : '#f5f2ea';
}
