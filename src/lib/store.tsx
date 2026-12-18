import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type {
  Board,
  BoardKind,
  CanvasItem,
  SavedImage,
  Shot,
  WebImage,
  WorkspaceState,
} from '../types';
import {
  defaultBoard,
  findDefaultImagePosition,
  imageItemSize,
  newImageItem,
  newShot,
  nextZ,
} from './boards';
import { analyzeSrc, autoTagsFor, getAnalysis, insightFor } from './colors';
import { imageSrc, processUploadFile } from './image';
import { deleteUpload, saveUpload } from './uploads';
import { normalizeTag, uid } from './utils';

const STORAGE_KEY = 'mosaic.workspace.v1';

function emptyState(): WorkspaceState {
  return { boards: [], images: {}, recentSearches: [], settings: {} };
}

function normalizeSaved(raw: Record<string, unknown>): SavedImage | null {
  if (!raw || typeof raw.id !== 'string') return null;
  const arr = (v: unknown): string[] =>
    Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  return {
    id: raw.id,
    source: (raw.source as SavedImage['source']) ?? 'upload',
    sourceName: typeof raw.sourceName === 'string' ? raw.sourceName : 'Saved',
    via: typeof raw.via === 'string' ? raw.via : undefined,
    nativeId: typeof raw.nativeId === 'string' ? raw.nativeId : raw.id,
    title: typeof raw.title === 'string' ? raw.title : 'Untitled',
    creator: typeof raw.creator === 'string' ? raw.creator : undefined,
    date: typeof raw.date === 'string' ? raw.date : undefined,
    license: typeof raw.license === 'string' ? raw.license : 'See source',
    licenseUrl: typeof raw.licenseUrl === 'string' ? raw.licenseUrl : undefined,
    pageUrl: typeof raw.pageUrl === 'string' ? raw.pageUrl : '',
    thumbUrl: typeof raw.thumbUrl === 'string' ? raw.thumbUrl : '',
    fullUrl: typeof raw.fullUrl === 'string' ? raw.fullUrl : '',
    originalUrl: typeof raw.originalUrl === 'string' ? raw.originalUrl : undefined,
    width: typeof raw.width === 'number' ? raw.width : undefined,
    height: typeof raw.height === 'number' ? raw.height : undefined,
    description: typeof raw.description === 'string' ? raw.description : undefined,
    tags: arr(raw.tags),
    palette: Array.isArray(raw.palette)
      ? raw.palette.filter((x): x is string => typeof x === 'string')
      : undefined,
    sourceQuery: typeof raw.sourceQuery === 'string' ? raw.sourceQuery : undefined,
    savedAt: typeof raw.savedAt === 'number' ? raw.savedAt : Date.now(),
    customTags: arr(raw.customTags),
    autoTags: arr(raw.autoTags),
    uploaded: !!raw.uploaded,
  };
}

function normalizeShot(raw: unknown): Shot {
  const r = (raw ?? {}) as Partial<Shot>;
  return {
    id: typeof r.id === 'string' ? r.id : uid('s'),
    imageId: typeof r.imageId === 'string' ? r.imageId : undefined,
    title: typeof r.title === 'string' ? r.title : '',
    action: typeof r.action === 'string' ? r.action : '',
    camera: typeof r.camera === 'string' ? r.camera : '',
    duration: typeof r.duration === 'number' && r.duration > 0 ? r.duration : 3,
  };
}

export function normalizeBoard(raw: unknown): Board {
  const r = (raw ?? {}) as Record<string, unknown>;
  const kind: BoardKind =
    r.kind === 'storyboard' || r.kind === 'imageboard' ? r.kind : 'moodboard';
  const aspectIds = ['16:9', '2.39:1', '3:2', '4:3', '1:1', '9:16'];
  const columns = [2, 3, 4, 5, 6];
  return {
    id: typeof r.id === 'string' ? r.id : uid('b'),
    kind,
    name: typeof r.name === 'string' && r.name.trim() ? r.name : 'Untitled board',
    description: typeof r.description === 'string' ? r.description : '',
    createdAt: typeof r.createdAt === 'number' ? r.createdAt : Date.now(),
    updatedAt: typeof r.updatedAt === 'number' ? r.updatedAt : Date.now(),
    imageIds: Array.isArray(r.imageIds)
      ? r.imageIds.filter((x): x is string => typeof x === 'string')
      : [],
    items: Array.isArray(r.items)
      ? (r.items as CanvasItem[]).filter(
          (i) => i && typeof i.id === 'string' && typeof i.kind === 'string',
        )
      : [],
    connectors: Array.isArray(r.connectors)
      ? (r.connectors as Board['connectors']).filter(
          (c) => c && typeof c.id === 'string' && typeof c.from === 'string' && typeof c.to === 'string',
        )
      : [],
    bg: typeof r.bg === 'string' ? r.bg : 'ink',
    shots: Array.isArray(r.shots) ? r.shots.map(normalizeShot) : [],
    aspect: aspectIds.includes(String(r.aspect)) ? (r.aspect as Board['aspect']) : '16:9',
    columns:
      typeof r.columns === 'number' && columns.includes(r.columns) ? r.columns : 4,
    viewport:
      r.viewport &&
      typeof (r.viewport as { x?: number }).x === 'number' &&
      typeof (r.viewport as { y?: number }).y === 'number' &&
      typeof (r.viewport as { scale?: number }).scale === 'number'
        ? (r.viewport as Board['viewport'])
        : undefined,
  };
}

function loadInitialState(): WorkspaceState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return emptyState();
    const parsed = JSON.parse(raw) as Partial<WorkspaceState>;
    const images: Record<string, SavedImage> = {};
    if (parsed.images && typeof parsed.images === 'object') {
      for (const [key, val] of Object.entries(parsed.images)) {
        const img = normalizeSaved(val as unknown as Record<string, unknown>);
        if (img) images[key] = img;
      }
    }
    return {
      boards: Array.isArray(parsed.boards) ? parsed.boards.map(normalizeBoard) : [],
      images,
      recentSearches: Array.isArray(parsed.recentSearches)
        ? parsed.recentSearches.filter((x): x is string => typeof x === 'string').slice(0, 8)
        : [],
      settings: parsed.settings && typeof parsed.settings === 'object' ? parsed.settings : {},
    };
  } catch {
    return emptyState();
  }
}

interface HistoryEntry {
  past: Board[];
  future: Board[];
}

interface WorkspaceApi {
  state: WorkspaceState;
  /** Newest-updated first. */
  boards: Board[];
  images: Record<string, SavedImage>;
  ensureSaved: (image: WebImage | SavedImage) => SavedImage;
  isSaved: (id: string) => boolean;
  updateSaved: (id: string, patch: Partial<SavedImage>) => void;
  addCustomTag: (id: string, tag: string) => void;
  removeCustomTag: (id: string, tag: string) => void;
  deleteSavedImage: (id: string) => void;
  createBoard: (kind: BoardKind, name?: string) => string;
  updateBoard: (
    id: string,
    fn: (board: Board) => Board,
    opts?: { history?: boolean },
  ) => void;
  checkpointBoard: (id: string) => void;
  undoBoard: (id: string) => boolean;
  redoBoard: (id: string) => boolean;
  canUndo: (id: string) => boolean;
  canRedo: (id: string) => boolean;
  deleteBoard: (id: string) => void;
  duplicateBoard: (id: string) => string | null;
  addImageToBoard: (boardId: string, image: WebImage | SavedImage) => boolean;
  addRecentSearch: (q: string) => void;
  updateSettings: (patch: Partial<WorkspaceState['settings']>) => void;
  addUpload: (file: File) => Promise<SavedImage>;
}

const WorkspaceContext = createContext<WorkspaceApi | null>(null);

export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<WorkspaceState>(() => loadInitialState());
  const stateRef = useRef(state);
  const historyRef = useRef<Record<string, HistoryEntry>>({});
  const [histVersion, setHistVersion] = useState(0);

  const commit = useCallback((next: WorkspaceState) => {
    stateRef.current = next;
    setState(next);
  }, []);

  // Debounced persistence + flush on page hide.
  useEffect(() => {
    const t = window.setTimeout(() => {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      } catch {
        // Storage full or unavailable — session still works.
      }
    }, 220);
    return () => window.clearTimeout(t);
  }, [state]);

  useEffect(() => {
    const flush = () => {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(stateRef.current));
      } catch {
        // ignore
      }
    };
    window.addEventListener('pagehide', flush);
    return () => window.removeEventListener('pagehide', flush);
  }, []);

  const bumpHist = useCallback(() => setHistVersion((v) => v + 1), []);

  const pushHistory = useCallback((id: string, snapshot: Board) => {
    const h =
      historyRef.current[id] ?? (historyRef.current[id] = { past: [], future: [] });
    const last = h.past[h.past.length - 1];
    if (!last || JSON.stringify(last) !== JSON.stringify(snapshot)) {
      h.past.push(snapshot);
      if (h.past.length > 60) h.past.shift();
    }
    h.future = [];
    bumpHist();
  }, [bumpHist]);

  const updateBoard: WorkspaceApi['updateBoard'] = useCallback(
    (id, fn, opts) => {
      const prev = stateRef.current;
      const idx = prev.boards.findIndex((b) => b.id === id);
      if (idx < 0) return;
      const cur = prev.boards[idx];
      const nextBoard = fn(cur);
      if (nextBoard === cur) return;
      if (opts?.history !== false) pushHistory(id, cur);
      const boards = prev.boards.slice();
      boards[idx] = nextBoard;
      commit({ ...prev, boards });
    },
    [commit, pushHistory],
  );

  const checkpointBoard = useCallback(
    (id: string) => {
      const board = stateRef.current.boards.find((b) => b.id === id);
      if (board) pushHistory(id, board);
    },
    [pushHistory],
  );

  const undoBoard = useCallback(
    (id: string): boolean => {
      const h = historyRef.current[id];
      if (!h) return false;
      const prev = stateRef.current;
      const idx = prev.boards.findIndex((b) => b.id === id);
      if (idx < 0) return false;
      const cur = prev.boards[idx];
      const curJson = JSON.stringify(cur);
      while (h.past.length) {
        const snapshot = h.past.pop()!;
        if (JSON.stringify(snapshot) === curJson) continue;
        h.future.push(cur);
        const boards = prev.boards.slice();
        boards[idx] = { ...snapshot, updatedAt: Date.now() };
        commit({ ...prev, boards });
        bumpHist();
        return true;
      }
      bumpHist();
      return false;
    },
    [bumpHist, commit],
  );

  const redoBoard = useCallback(
    (id: string): boolean => {
      const h = historyRef.current[id];
      if (!h) return false;
      const prev = stateRef.current;
      const idx = prev.boards.findIndex((b) => b.id === id);
      if (idx < 0) return false;
      const cur = prev.boards[idx];
      const curJson = JSON.stringify(cur);
      while (h.future.length) {
        const snapshot = h.future.pop()!;
        if (JSON.stringify(snapshot) === curJson) continue;
        h.past.push(cur);
        const boards = prev.boards.slice();
        boards[idx] = { ...snapshot, updatedAt: Date.now() };
        commit({ ...prev, boards });
        bumpHist();
        return true;
      }
      bumpHist();
      return false;
    },
    [bumpHist, commit],
  );

  const canUndo = useCallback(
    (id: string): boolean => {
      void histVersion;
      const h = historyRef.current[id];
      return !!h && h.past.length > 0;
    },
    [histVersion],
  );

  const canRedo = useCallback(
    (id: string): boolean => {
      void histVersion;
      const h = historyRef.current[id];
      return !!h && h.future.length > 0;
    },
    [histVersion],
  );

  const updateSaved = useCallback(
    (id: string, patch: Partial<SavedImage>) => {
      const prev = stateRef.current;
      const cur = prev.images[id];
      if (!cur) return;
      commit({ ...prev, images: { ...prev.images, [id]: { ...cur, ...patch } } });
    },
    [commit],
  );

  const ensureSaved = useCallback(
    (image: WebImage | SavedImage): SavedImage => {
      const prev = stateRef.current;
      const existing = prev.images[image.id];
      if (existing) return existing;
      const analysis = getAnalysis(image.id);
      const incoming = image as Partial<SavedImage>;
      const saved: SavedImage = {
        ...(image as WebImage),
        savedAt: typeof incoming.savedAt === 'number' ? incoming.savedAt : Date.now(),
        customTags: Array.isArray(incoming.customTags) ? incoming.customTags : [],
        autoTags: autoTagsFor(image, analysis),
        palette: image.palette ?? analysis?.palette,
        uploaded: image.source === 'upload' || !!incoming.uploaded,
      };
      commit({ ...prev, images: { ...prev.images, [saved.id]: saved } });
      if (!analysis) {
        const src = imageSrc(image, 'thumb');
        if (src) {
          analyzeSrc(image.id, src)
            .then((res) => {
              if (!res) return;
              const now = stateRef.current;
              const cur = now.images[saved.id];
              if (!cur) return;
              commit({
                ...now,
                images: {
                  ...now.images,
                  [saved.id]: {
                    ...cur,
                    autoTags: autoTagsFor(cur, res),
                    palette: res.palette,
                  },
                },
              });
            })
            .catch(() => {});
        }
      }
      return saved;
    },
    [commit],
  );

  const isSaved = useCallback((id: string) => !!state.images[id], [state.images]);

  const addCustomTag = useCallback(
    (id: string, raw: string) => {
      const tag = normalizeTag(raw);
      if (!tag) return;
      const prev = stateRef.current;
      const cur = prev.images[id];
      if (!cur) return;
      const lower = tag.toLowerCase();
      if (cur.customTags.some((t) => t.toLowerCase() === lower)) return;
      if (cur.tags.some((t) => t.toLowerCase() === lower)) return;
      if (cur.autoTags.some((t) => t.toLowerCase() === lower)) return;
      commit({
        ...prev,
        images: {
          ...prev.images,
          [id]: { ...cur, customTags: [...cur.customTags, tag] },
        },
      });
    },
    [commit],
  );

  const removeCustomTag = useCallback(
    (id: string, tag: string) => {
      const prev = stateRef.current;
      const cur = prev.images[id];
      if (!cur) return;
      commit({
        ...prev,
        images: {
          ...prev.images,
          [id]: { ...cur, customTags: cur.customTags.filter((t) => t !== tag) },
        },
      });
    },
    [commit],
  );

  const deleteSavedImage = useCallback(
    (id: string) => {
      const prev = stateRef.current;
      const img = prev.images[id];
      if (!img) return;
      const images = { ...prev.images };
      delete images[id];
      const boards = prev.boards.map((b) => {
        if (b.kind === 'imageboard') {
          if (!b.imageIds.includes(id)) return b;
          return { ...b, imageIds: b.imageIds.filter((x) => x !== id) };
        }
        if (b.kind === 'storyboard') {
          if (!b.shots.some((s) => s.imageId === id)) return b;
          return {
            ...b,
            shots: b.shots.map((s) => (s.imageId === id ? { ...s, imageId: undefined } : s)),
          };
        }
        const removed = new Set(
          b.items
            .filter((i) => i.kind === 'image' && i.imageId === id)
            .map((i) => i.id),
        );
        if (!removed.size) return b;
        return {
          ...b,
          items: b.items.filter((i) => !removed.has(i.id)),
          connectors: b.connectors.filter((c) => !removed.has(c.from) && !removed.has(c.to)),
        };
      });
      commit({ ...prev, images, boards });
      if (img.uploaded) void deleteUpload(id);
    },
    [commit],
  );

  const createBoard = useCallback(
    (kind: BoardKind, name?: string): string => {
      const board = defaultBoard(kind, name);
      const prev = stateRef.current;
      commit({ ...prev, boards: [board, ...prev.boards] });
      return board.id;
    },
    [commit],
  );

  const deleteBoard = useCallback(
    (id: string) => {
      const prev = stateRef.current;
      delete historyRef.current[id];
      commit({ ...prev, boards: prev.boards.filter((b) => b.id !== id) });
      bumpHist();
    },
    [bumpHist, commit],
  );

  const duplicateBoard = useCallback(
    (id: string): string | null => {
      const prev = stateRef.current;
      const src = prev.boards.find((b) => b.id === id);
      if (!src) return null;
      const copy: Board = JSON.parse(JSON.stringify(src)) as Board;
      copy.id = uid('b');
      copy.name = `${src.name} copy`;
      copy.createdAt = Date.now();
      copy.updatedAt = Date.now();
      const map = new Map<string, string>();
      copy.items = copy.items.map((it) => {
        const nid = uid('it');
        map.set(it.id, nid);
        return { ...it, id: nid };
      });
      copy.connectors = copy.connectors
        .map((c) => ({
          ...c,
          id: uid('cn'),
          from: map.get(c.from) ?? c.from,
          to: map.get(c.to) ?? c.to,
        }))
        .filter((c) => map.has(c.from) && map.has(c.to));
      copy.shots = copy.shots.map((s) => ({ ...s, id: uid('s') }));
      commit({ ...prev, boards: [copy, ...prev.boards] });
      return copy.id;
    },
    [commit],
  );

  const addImageToBoard = useCallback(
    (boardId: string, image: WebImage | SavedImage): boolean => {
      const saved = ensureSaved(image);
      let added = false;
      updateBoard(
        boardId,
        (board) => {
          const t = Date.now();
          if (board.kind === 'imageboard') {
            if (board.imageIds.includes(saved.id)) return board;
            added = true;
            return { ...board, imageIds: [...board.imageIds, saved.id], updatedAt: t };
          }
          if (board.kind === 'storyboard') {
            added = true;
            return { ...board, shots: [...board.shots, newShot(saved.id)], updatedAt: t };
          }
          const insight = insightFor(saved);
          const { w, h } = imageItemSize(insight.aspect);
          const pos = findDefaultImagePosition(board.items);
          const item = newImageItem(saved.id, pos.x, pos.y, w, h, nextZ(board.items));
          added = true;
          return { ...board, items: [...board.items, item], updatedAt: t };
        },
        { history: true },
      );
      return added;
    },
    [ensureSaved, updateBoard],
  );

  const addRecentSearch = useCallback(
    (q: string) => {
      const term = q.trim();
      if (!term) return;
      const prev = stateRef.current;
      const next = [
        term,
        ...prev.recentSearches.filter((x) => x.toLowerCase() !== term.toLowerCase()),
      ].slice(0, 8);
      if (JSON.stringify(next) === JSON.stringify(prev.recentSearches)) return;
      commit({ ...prev, recentSearches: next });
    },
    [commit],
  );

  const updateSettings = useCallback(
    (patch: Partial<WorkspaceState['settings']>) => {
      const prev = stateRef.current;
      commit({ ...prev, settings: { ...prev.settings, ...patch } });
    },
    [commit],
  );

  const addUpload = useCallback(
    async (file: File): Promise<SavedImage> => {
      const { dataUrl, width, height } = await processUploadFile(file);
      const id = `upload:${uid('u')}`;
      await saveUpload(id, dataUrl);
      const analysis = await analyzeSrc(id, dataUrl);
      const title =
        file.name
          .replace(/\.[a-z0-9]{2,5}$/i, '')
          .replace(/[_-]+/g, ' ')
          .trim() || 'Upload';
      const saved: SavedImage = {
        id,
        source: 'upload',
        sourceName: 'Upload',
        nativeId: id,
        title,
        creator: 'You',
        license: 'Your upload',
        pageUrl: '',
        thumbUrl: '',
        fullUrl: '',
        width,
        height,
        tags: [],
        customTags: [],
        autoTags: analysis?.tags ?? [],
        palette: analysis?.palette ?? [],
        savedAt: Date.now(),
        uploaded: true,
      };
      const prev = stateRef.current;
      commit({ ...prev, images: { ...prev.images, [id]: saved } });
      return saved;
    },
    [commit],
  );

  const boards = useMemo(
    () => [...state.boards].sort((a, b) => b.updatedAt - a.updatedAt),
    [state.boards],
  );

  const api = useMemo<WorkspaceApi>(
    () => ({
      state,
      boards,
      images: state.images,
      ensureSaved,
      isSaved,
      updateSaved,
      addCustomTag,
      removeCustomTag,
      deleteSavedImage,
      createBoard,
      updateBoard,
      checkpointBoard,
      undoBoard,
      redoBoard,
      canUndo,
      canRedo,
      deleteBoard,
      duplicateBoard,
      addImageToBoard,
      addRecentSearch,
      updateSettings,
      addUpload,
    }),
    [
      state,
      boards,
      ensureSaved,
      isSaved,
      updateSaved,
      addCustomTag,
      removeCustomTag,
      deleteSavedImage,
      createBoard,
      updateBoard,
      checkpointBoard,
      undoBoard,
      redoBoard,
      canUndo,
      canRedo,
      deleteBoard,
      duplicateBoard,
      addImageToBoard,
      addRecentSearch,
      updateSettings,
      addUpload,
    ],
  );

  return <WorkspaceContext.Provider value={api}>{children}</WorkspaceContext.Provider>;
}

export function useWorkspace(): WorkspaceApi {
  const ctx = useContext(WorkspaceContext);
  if (!ctx) throw new Error('useWorkspace must be used inside WorkspaceProvider');
  return ctx;
}
