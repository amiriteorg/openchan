import './assetPath'; // must run before Excalidraw registers its fonts
import excalidrawCss from '@excalidraw/excalidraw/index.css?url';
import canvasCss from './canvas.css?url';
import {
  CaptureUpdateAction,
  Excalidraw,
  FONT_FAMILY,
  MainMenu,
  convertToExcalidrawElements,
  exportToBlob,
  exportToSvg,
  reconcileElements,
  restoreElements,
  viewportCoordsToSceneCoords,
} from '@excalidraw/excalidraw';
import type { ExcalidrawElement, FileId, OrderedExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import type { AppState, BinaryFileData, ExcalidrawImperativeAPI, ExcalidrawInitialDataState } from '@excalidraw/excalidraw/types';
import type { ClipboardData } from '@excalidraw/excalidraw/clipboard';
import type { RemoteExcalidrawElement } from '@excalidraw/excalidraw/data/reconcile';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CanvasHttpError, getCanvas, sendOps, sendPresence, sessionId, type CanvasImage, type CanvasState } from './client';
import { fileIdFor, loadImage, masonry, openchanSrc, openchanSrcFromHtml } from './images';
import { isValidOrderKey } from '../../../src/lib/orderKey';

export interface CanvasEditorProps {
  canvasId: string;
  /** personal canvases: the edit key (from the link fragment / local storage) */
  editKey?: string;
  readOnly?: boolean;
  title?: string;
  /** pictures to lay out in a grid when the canvas is empty (and editable) */
  seedPins?: CanvasImage[];
  onClose?: () => void;
  /** "Add images" button: resolve with openchan pictures (search, saved, boards) */
  onRequestImages?: () => Promise<CanvasImage[]>;
  /** "Post to a board": the canvas as a PNG, sized for posting */
  onPost?: (png: File) => void;
  /** your name on other people's screens (signed-in username), otherwise "Guest" */
  me?: string;
  /** the Share button: its label, and what it opens (a button on wide screens, a menu item on phones) */
  shareLabel?: string;
  onShare?: () => void;
}

type Status = 'loading' | 'saved' | 'saving' | 'offline' | 'readonly' | 'paused';

const DEBOUNCE_MS = 400;
const POLL_VISIBLE_MS = 2000;
const POLL_HIDDEN_MS = 10_000;
const BATCH_ELEMENTS = 400;
const BATCH_BYTES = 1_500_000;
const FILES_ONLY_HINT = 'Add pictures from openchan (search, saved, boards)';

/** Calm defaults: architect lines, the normal sans, muted ink, rounded corners like the app. */
const STYLE_DEFAULTS: Partial<AppState> = {
  currentItemRoughness: 0,
  currentItemFontFamily: FONT_FAMILY.Nunito,
  currentItemStrokeColor: '#495057',
  currentItemBackgroundColor: 'transparent',
  currentItemStrokeWidth: 1,
  currentItemRoundness: 'round',
  currentItemFillStyle: 'solid',
  currentItemFontSize: 20,
  viewBackgroundColor: '#fafafa',
};

/** Load stylesheets as <link>s (CSP: style-src 'self'); removed again on unmount. */
function useStylesheets(urls: string[]): boolean {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const links = urls.map((href) => {
      const l = document.createElement('link');
      l.rel = 'stylesheet';
      l.href = href;
      l.dataset.ocCanvas = '';
      return l;
    });
    let left = links.length;
    const done = () => {
      if (--left === 0) setReady(true);
    };
    for (const l of links) {
      l.addEventListener('load', done, { once: true });
      l.addEventListener('error', done, { once: true });
      document.head.appendChild(l);
    }
    return () => links.forEach((l) => l.remove());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return ready;
}

function useColorScheme(): 'light' | 'dark' {
  const q = useMemo(() => matchMedia('(prefers-color-scheme: dark)'), []);
  const [dark, setDark] = useState(q.matches);
  useEffect(() => {
    const on = () => setDark(q.matches);
    q.addEventListener('change', on);
    return () => q.removeEventListener('change', on);
  }, [q]);
  return dark ? 'dark' : 'light';
}

function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Server elements → Excalidraw elements (a malformed order key would make every update throw). */
function fromServer(elements: Record<string, unknown>[]) {
  const clean = elements.map((el) => (el.index == null || isValidOrderKey(el.index) ? el : { ...el, index: null }));
  return restoreElements(clean as unknown as ExcalidrawElement[], null, { refreshDimensions: false, repairBindings: true });
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'canvas';

/** A colour per person, steady for the tab's session. */
const PRESENCE_COLORS = ['#e5484d', '#f76b15', '#e2a336', '#30a46c', '#12a594', '#3b6bff', '#8e4ec6', '#d6409f'];
const colorFor = (sid: string) => PRESENCE_COLORS[parseInt(sid.slice(0, 6), 16) % PRESENCE_COLORS.length];

export default function CanvasEditor({ canvasId, editKey, readOnly = false, title, seedPins, onClose, onRequestImages, onPost, me, shareLabel, onShare }: CanvasEditorProps) {
  /* ---------- presence: other people's cursors, and how many are here ---------- */
  const [others, setOthers] = useState(0);
  const othersRef = useRef(0);
  const myName = useMemo(() => me || `Guest ${sessionId().slice(0, 3).toUpperCase()}`, [me]);
  const myColor = useMemo(() => colorFor(sessionId()), []);
  const presencePointer = useRef<{ x: number; y: number; tool?: string; at: number } | null>(null);
  const lastSent = useRef(0);
  const pushPresence = useCallback(
    (force = false) => {
      const p = presencePointer.current;
      if (!p || document.hidden) return;
      const now = Date.now();
      if (!force && now - lastSent.current < 250) return;
      lastSent.current = now;
      void sendPresence(canvasId, { x: p.x, y: p.y, tool: p.tool, name: myName, color: myColor });
    },
    [canvasId, myName, myColor],
  );
  useEffect(() => {
    // still here while not moving: a heartbeat so you keep counting as present
    const iv = setInterval(() => pushPresence(true), 4000);
    return () => clearInterval(iv);
  }, [pushPresence]);
  const cssReady = useStylesheets([excalidrawCss, canvasCss]);
  const theme = useColorScheme();

  const [initial, setInitial] = useState<ExcalidrawInitialDataState | null>(null);
  const [gone, setGone] = useState<string | null>(null);
  const [canEdit, setCanEdit] = useState(false);
  const [status, setStatus] = useState<Status>('loading');
  const [name, setName] = useState(title || '');
  const [toast, setToast] = useState<string | null>(null);

  const wrapRef = useRef<HTMLDivElement>(null);
  const apiRef = useRef<ExcalidrawImperativeAPI | null>(null);
  /** element id → version the server is known to hold */
  const synced = useRef(new Map<string, number>());
  const since = useRef(0);
  const fileSrc = useRef(new Map<string, string>());
  const serverFiles = useRef(new Set<string>());
  const requestedFiles = useRef(new Set<string>());
  const canEditRef = useRef(false);
  const inflight = useRef(false);
  const again = useRef(false);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryDelay = useRef(0);
  const seeded = useRef(false);
  /** live elements the server had at first load: seeds only go into a canvas that was empty */
  const initialLive = useRef(-1);
  const alive = useRef(true);
  const lastPointer = useRef<{ clientX: number; clientY: number } | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 3200);
  }, []);

  const setEditable = useCallback(
    (v: boolean) => {
      const next = v && !readOnly;
      canEditRef.current = next;
      setCanEdit(next);
      if (!next) setStatus('readonly');
    },
    [readOnly],
  );

  /* ---------- files: src → data: URL, handed to Excalidraw ---------- */

  const ensureFiles = useCallback((files: Record<string, string>) => {
    const want: [string, string][] = [];
    for (const [fid, src] of Object.entries(files)) {
      fileSrc.current.set(fid, src);
      serverFiles.current.add(fid);
      if (!requestedFiles.current.has(fid)) {
        requestedFiles.current.add(fid);
        want.push([fid, src]);
      }
    }
    for (const [fid, src] of want) {
      loadImage(src).then((img) => {
        if (!img) {
          requestedFiles.current.delete(fid); // try again on a later poll
          return;
        }
        apiRef.current?.addFiles([{ id: fid as FileId, dataURL: img.dataURL as BinaryFileData['dataURL'], mimeType: img.mimeType as BinaryFileData['mimeType'], created: Date.now() }]);
      });
    }
  }, []);

  /* ---------- push local changes ---------- */

  const flush = useCallback(async (): Promise<void> => {
    const api = apiRef.current;
    if (!api || !canEditRef.current) return;
    if (inflight.current) {
      again.current = true;
      return;
    }
    const changed = api.getSceneElementsIncludingDeleted().filter((el) => {
      const s = synced.current.get(el.id);
      if (s === el.version) return false;
      // drawn and deleted before it was ever saved: nothing to tell anyone
      return !(s === undefined && el.isDeleted);
    });
    if (!changed.length) {
      setStatus((s) => (s === 'saving' || s === 'offline' || s === 'paused' ? 'saved' : s));
      return;
    }
    inflight.current = true;
    setStatus('saving');
    let retry = false;
    try {
      let i = 0;
      while (i < changed.length) {
        const batch: unknown[] = [];
        const sent: [string, number][] = [];
        const files: Record<string, string> = {};
        let bytes = 0;
        while (i < changed.length && batch.length < BATCH_ELEMENTS) {
          const el = changed[i];
          const json = JSON.parse(JSON.stringify(el)) as Record<string, unknown>; // a frozen copy: Excalidraw mutates in place
          const size = JSON.stringify(json).length;
          if (batch.length && bytes + size > BATCH_BYTES) break;
          batch.push(json);
          sent.push([el.id, el.version]);
          bytes += size;
          if (el.type === 'image' && el.fileId && !serverFiles.current.has(el.fileId)) {
            const src = fileSrc.current.get(el.fileId);
            if (src) files[el.fileId] = src;
          }
          i++;
        }
        try {
          const res = await sendOps(canvasId, editKey, batch, files);
          for (const fid of Object.keys(files)) serverFiles.current.add(fid);
          const bad = res.rejected.filter((r) => r.reason !== 'stale');
          if (bad.length) showToast(bad.some((r) => /image|file/.test(r.reason)) ? FILES_ONLY_HINT : `Couldn't save ${bad.length === 1 ? 'one item' : `${bad.length} items`}: ${bad[0].reason}`);
        } catch (err) {
          if (err instanceof CanvasHttpError && (err.status === 400 || err.status === 413)) {
            showToast(`Couldn't save: ${err.message}`); // don't resend the same thing forever
          } else throw err;
        }
        for (const [id, v] of sent) synced.current.set(id, v);
      }
      retryDelay.current = 0;
      setStatus('saved');
    } catch (err) {
      if (err instanceof CanvasHttpError && err.status === 403) {
        setEditable(false);
        showToast(err.message);
      } else if (err instanceof CanvasHttpError && err.status === 404) {
        setGone('This canvas no longer exists.');
      } else {
        const limited = err instanceof CanvasHttpError && err.status === 429;
        setStatus(limited ? 'paused' : 'offline');
        if (limited) showToast(err.message);
        retryDelay.current = Math.min(30_000, Math.max(limited ? 10_000 : 2000, retryDelay.current * 2));
        retry = true;
      }
    } finally {
      inflight.current = false;
    }
    if (!alive.current) return;
    if (retry) {
      if (saveTimer.current) clearTimeout(saveTimer.current);
      saveTimer.current = setTimeout(() => void flush(), retryDelay.current);
    } else if (again.current) {
      again.current = false;
      void flush();
    }
  }, [canvasId, editKey, setEditable, showToast]);

  const scheduleFlush = useCallback(() => {
    if (!canEditRef.current) return;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => void flush(), DEBOUNCE_MS);
  }, [flush]);

  /* ---------- merge remote changes ---------- */

  const applyRemote = useCallback(
    (st: CanvasState) => {
      const api = apiRef.current;
      if (!api) return;
      since.current = st.version;
      if (st.presence) {
        othersRef.current = st.presence.length;
        setOthers(st.presence.length);
        const collaborators = new Map(
          st.presence.map((p) => [
            p.sid,
            { pointer: { x: p.x, y: p.y, tool: p.tool === 'laser' ? 'laser' : 'pointer' }, username: p.name, color: { background: p.color, stroke: p.color }, id: p.sid },
          ]),
        );
        api.updateScene({ collaborators: collaborators as never, captureUpdate: CaptureUpdateAction.NEVER });
      }
      setEditable(st.canEdit);
      if (st.title) setName((n) => n || st.title);
      ensureFiles(st.files);
      if (!st.elements.length) return;
      const local = api.getSceneElementsIncludingDeleted() as OrderedExcalidrawElement[];
      const remote = fromServer(st.elements);
      const merged = reconcileElements(local, remote as unknown as RemoteExcalidrawElement[], api.getAppState());
      try {
        api.updateScene({ elements: merged, captureUpdate: CaptureUpdateAction.NEVER });
      } catch (err) {
        console.error('[canvas] could not apply remote changes', err);
        return;
      }
      const byId = new Map(merged.map((e) => [e.id, e]));
      for (const r of remote) {
        const m = byId.get(r.id);
        // only adopted copies count as saved; a local edit that won stays dirty
        if (m && m.version === r.version && m.versionNonce === r.versionNonce) synced.current.set(r.id, r.version);
      }
    },
    [ensureFiles, setEditable],
  );

  /* ---------- images in ---------- */

  const addImages = useCallback(
    async (list: CanvasImage[], at?: { x: number; y: number }, fit = false) => {
      const api = apiRef.current;
      if (!api || !canEditRef.current) return;
      const items = list.map((p) => ({ ...p, src: openchanSrc(p.src) })).filter((p): p is CanvasImage & { src: string } => !!p.src);
      if (!items.length) {
        showToast(FILES_ONLY_HINT);
        return;
      }
      const loaded = await Promise.all(items.map((p) => loadImage(p.src)));
      const ok = items.map((p, i) => ({ p, img: loaded[i] })).filter((x) => x.img) as { p: CanvasImage & { src: string }; img: NonNullable<(typeof loaded)[number]> }[];
      if (ok.length < items.length) showToast(`Couldn't load ${items.length - ok.length === 1 ? 'one picture' : `${items.length - ok.length} pictures`}`);
      if (!ok.length || !apiRef.current) return;

      const st = api.getAppState();
      const center = at ?? {
        x: -st.scrollX + st.width / 2 / st.zoom.value,
        y: -st.scrollY + st.height / 2 / st.zoom.value,
      };
      const colW = ok.length === 1 ? 360 : 280;
      const boxes = masonry(ok.map(({ p, img }) => ({ w: p.w || img.width, h: p.h || img.height })), 0, 0, colW);
      const right = Math.max(...boxes.map((b) => b.x + b.width));
      const bottom = Math.max(...boxes.map((b) => b.y + b.height));
      const dx = center.x - right / 2;
      const dy = center.y - bottom / 2;

      const files: BinaryFileData[] = ok.map(({ p, img }) => {
        const id = fileIdFor(p.src);
        fileSrc.current.set(id, p.src);
        requestedFiles.current.add(id);
        return { id: id as FileId, dataURL: img.dataURL as BinaryFileData['dataURL'], mimeType: img.mimeType as BinaryFileData['mimeType'], created: Date.now() };
      });
      api.addFiles(files);
      const els = convertToExcalidrawElements(
        ok.map(({ p }, i) => ({
          type: 'image' as const,
          x: Math.round(boxes[i].x + dx),
          y: Math.round(boxes[i].y + dy),
          width: boxes[i].width,
          height: boxes[i].height,
          fileId: fileIdFor(p.src) as FileId,
          status: 'saved' as const,
          strokeColor: 'transparent',
          backgroundColor: 'transparent',
          roughness: 0,
        })),
      );
      api.updateScene({
        elements: [...api.getSceneElementsIncludingDeleted(), ...els],
        // pictures you add arrive selected (ready to move); a new canvas's layout doesn't
        appState: { selectedElementIds: fit ? {} : Object.fromEntries(els.map((e) => [e.id, true])) } as Partial<AppState> as AppState,
        captureUpdate: CaptureUpdateAction.IMMEDIATELY,
      });
      // the whole layout in view, with a margin (after the scene has laid out)
      if (fit) requestAnimationFrame(() => api.scrollToContent(els, { fitToViewport: true, viewportZoomFactor: 0.86, animate: false }));
      scheduleFlush();
    },
    [scheduleFlush, showToast],
  );

  /* ---------- load + poll ---------- */

  useEffect(() => {
    alive.current = true;
    let pollTimer: ReturnType<typeof setTimeout> | null = null;
    let ctl: AbortController | null = null;

    // someone else is here: cursors and edits every 0.7 s instead of every 2 s
    const schedulePoll = (ms = document.hidden ? POLL_HIDDEN_MS : othersRef.current > 0 ? 700 : POLL_VISIBLE_MS) => {
      if (pollTimer) clearTimeout(pollTimer);
      if (alive.current) pollTimer = setTimeout(poll, ms);
    };

    async function poll() {
      if (!alive.current) return;
      if (!apiRef.current) return schedulePoll();
      ctl = new AbortController();
      try {
        const st = await getCanvas(canvasId, editKey, since.current, ctl.signal);
        if (!alive.current) return;
        if (!st.partial) {
          // the server started over (deleted and re-created): adopt its scene
          synced.current.clear();
        }
        applyRemote(st);
        setStatus((s) => (s === 'offline' ? (canEditRef.current ? 'saved' : 'readonly') : s));
      } catch (err) {
        if (!alive.current || (err as Error).name === 'AbortError') return;
        if (err instanceof CanvasHttpError && err.status === 404) {
          setGone('This canvas no longer exists.');
          return;
        }
        if (!(err instanceof CanvasHttpError && err.status === 429)) setStatus('offline');
      }
      schedulePoll();
    }

    (async () => {
      try {
        const st = await getCanvas(canvasId, editKey);
        if (!alive.current) return;
        since.current = st.version;
        const elements = fromServer(st.elements);
        for (const el of elements) synced.current.set(el.id, el.version);
        initialLive.current = elements.filter((el) => !el.isDeleted).length;
        for (const [fid, src] of Object.entries(st.files)) {
          fileSrc.current.set(fid, src);
          serverFiles.current.add(fid);
        }
        setName((n) => n || st.title);
        setEditable(st.canEdit);
        if (st.canEdit && !readOnly) setStatus('saved');
        setInitial({
          elements,
          appState: { ...STYLE_DEFAULTS, viewModeEnabled: !(st.canEdit && !readOnly) } as ExcalidrawInitialDataState['appState'],
          scrollToContent: true,
        });
        schedulePoll();
      } catch (err) {
        if (!alive.current) return;
        if (err instanceof CanvasHttpError && err.status === 404) setGone('No canvas here.');
        else {
          setStatus('offline');
          setGone('Couldn’t open this canvas. Check your connection and try again.');
        }
      }
    })();

    const onVisible = () => {
      if (!document.hidden) schedulePoll(0);
      else void flush();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      alive.current = false;
      if (pollTimer) clearTimeout(pollTimer);
      ctl?.abort();
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [canvasId, editKey, readOnly, applyRemote, flush, setEditable]);

  // last edits on the way out (tab closed / navigated away)
  useEffect(() => {
    const onHide = () => {
      const api = apiRef.current;
      if (!api || !canEditRef.current) return;
      const changed = api.getSceneElementsIncludingDeleted().filter((el) => synced.current.get(el.id) !== el.version && !(el.isDeleted && !synced.current.has(el.id)));
      if (!changed.length) return;
      const files: Record<string, string> = {};
      for (const el of changed) if (el.type === 'image' && el.fileId && !serverFiles.current.has(el.fileId) && fileSrc.current.has(el.fileId)) files[el.fileId] = fileSrc.current.get(el.fileId)!;
      // keepalive bodies are capped at 64 KB by browsers
      if (JSON.stringify(changed).length < 60_000) sendOps(canvasId, editKey, changed as unknown[], files, true).catch(() => {});
    };
    addEventListener('pagehide', onHide);
    return () => {
      removeEventListener('pagehide', onHide);
      if (saveTimer.current) clearTimeout(saveTimer.current);
      if (toastTimer.current) clearTimeout(toastTimer.current);
      onHide();
    };
  }, [canvasId, editKey]);

  // Excalidraw hands over its API after mounting: then load pictures and seed
  const [apiReady, setApiReady] = useState(false);
  const onApi = useCallback((api: ExcalidrawImperativeAPI) => {
    apiRef.current = api;
    setApiReady(true);
  }, []);
  useEffect(() => {
    if (apiReady) ensureFiles(Object.fromEntries(fileSrc.current));
  }, [apiReady, ensureFiles]);
  useEffect(() => {
    const api = apiRef.current;
    if (!apiReady || !api || seeded.current || !canEdit || !seedPins?.length || initialLive.current !== 0) return;
    seeded.current = true;
    void addImages(seedPins, { x: 0, y: 0 }, true);
  }, [apiReady, canEdit, seedPins, addImages]);

  // an existing canvas opens with everything on it in view (phones especially: 100% shows a corner)
  const fitted = useRef(false);
  useEffect(() => {
    const api = apiRef.current;
    if (!apiReady || !api || fitted.current || initialLive.current <= 0) return;
    fitted.current = true;
    requestAnimationFrame(() => api.scrollToContent(undefined, { fitToViewport: true, viewportZoomFactor: 0.9, animate: false }));
  }, [apiReady]);

  /* ---------- paste / drop: openchan pictures only ---------- */

  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap || !initial) return;
    const inField = () => {
      const a = document.activeElement;
      return !!a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || (a as HTMLElement).isContentEditable);
    };
    const onPasteCapture = (e: ClipboardEvent) => {
      const a = document.activeElement;
      if (a && a !== document.body && !wrap.contains(a)) return;
      if (inField()) return;
      const dt = e.clipboardData;
      if (!dt) return;
      const text = dt.getData('text/plain');
      if (text.includes('excalidraw/clipboard')) return; // our own copy/paste: onPaste below vets it
      const src = openchanSrc(text) || openchanSrcFromHtml(dt.getData('text/html'));
      const hasFiles = dt.files.length > 0 || Array.from(dt.types).includes('Files');
      const hasHtmlImages = /<img\b/i.test(dt.getData('text/html'));
      if (!src && !hasFiles && !hasHtmlImages) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (!canEditRef.current) return;
      if (src) {
        const p = lastPointer.current;
        const at = p ? viewportCoordsToSceneCoords(p, apiRef.current!.getAppState()) : undefined;
        void addImages([{ src }], at);
      } else showToast(FILES_ONLY_HINT);
    };
    const onDragOver = (e: DragEvent) => {
      const types = Array.from(e.dataTransfer?.types || []);
      if (types.includes('Files') || types.includes('text/uri-list') || types.includes('text/html')) {
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = canEditRef.current ? 'copy' : 'none';
      }
    };
    const onDrop = (e: DragEvent) => {
      const dt = e.dataTransfer;
      if (!dt) return;
      const uri = dt.getData('text/uri-list').split(/\r?\n/).find((l) => l && !l.startsWith('#'));
      const src = openchanSrc(uri) || openchanSrcFromHtml(dt.getData('text/html')) || openchanSrc(dt.getData('text/plain'));
      const hasFiles = dt.files.length > 0 || Array.from(dt.types).includes('Files');
      if (!src && !hasFiles) return;
      e.preventDefault();
      e.stopPropagation();
      if (!canEditRef.current) return;
      if (src) void addImages([{ src }], viewportCoordsToSceneCoords(e, apiRef.current!.getAppState()));
      else showToast(FILES_ONLY_HINT);
    };
    const onPointer = (e: PointerEvent) => {
      lastPointer.current = { clientX: e.clientX, clientY: e.clientY };
    };
    // window capture runs before Excalidraw's document paste listener
    window.addEventListener('paste', onPasteCapture, true);
    wrap.addEventListener('dragover', onDragOver, true);
    wrap.addEventListener('drop', onDrop, true);
    wrap.addEventListener('pointermove', onPointer, { passive: true });
    return () => {
      window.removeEventListener('paste', onPasteCapture, true);
      wrap.removeEventListener('dragover', onDragOver, true);
      wrap.removeEventListener('drop', onDrop, true);
      wrap.removeEventListener('pointermove', onPointer);
    };
  }, [initial, addImages, showToast]);

  /** Excalidraw-to-Excalidraw paste: images whose picture we can't name are left out. */
  const onPaste = useCallback(
    (data: ClipboardData) => {
      if (!data.elements?.length) return true;
      const keep = data.elements.filter((el) => el.type !== 'image' || (el.fileId && fileSrc.current.has(el.fileId)));
      if (keep.length === data.elements.length) return true;
      showToast(FILES_ONLY_HINT);
      if (!keep.length) return false;
      (data as { elements?: readonly ExcalidrawElement[] }).elements = keep;
      return true;
    },
    [showToast],
  );

  /* ---------- export ---------- */

  const exportPng = useCallback(async () => {
    const api = apiRef.current;
    if (!api || !api.getSceneElements().length) return showToast('Nothing to export yet');
    try {
      const blob = await exportToBlob({
        elements: api.getSceneElements(),
        appState: { ...api.getAppState(), exportBackground: true, exportWithDarkMode: false },
        files: api.getFiles(),
        mimeType: 'image/png',
        exportPadding: 32,
        getDimensions: (w: number, h: number) => {
          const scale = Math.max(0.1, Math.min(2, 8000 / Math.max(w, h)));
          return { width: w * scale, height: h * scale, scale };
        },
      });
      download(blob, `${slug(name)}.png`);
    } catch (err) {
      showToast(`Export failed: ${(err as Error).message}`);
    }
  }, [name, showToast]);

  // the same picture as Export PNG, kept to a size a board accepts (long side ≤ 4000 px)
  const postPng = useCallback(async () => {
    const api = apiRef.current;
    if (!api || !onPost) return;
    if (!api.getSceneElements().length) return showToast('Nothing to post yet');
    try {
      const blob = await exportToBlob({
        elements: api.getSceneElements(),
        appState: { ...api.getAppState(), exportBackground: true, exportWithDarkMode: false },
        files: api.getFiles(),
        mimeType: 'image/png',
        exportPadding: 32,
        getDimensions: (w: number, h: number) => {
          const scale = Math.max(0.1, Math.min(2, 4000 / Math.max(w, h)));
          return { width: w * scale, height: h * scale, scale };
        },
      });
      onPost(new File([blob], `${slug(name)}.png`, { type: 'image/png' }));
    } catch (err) {
      showToast(`Couldn’t make the picture: ${(err as Error).message}`);
    }
  }, [name, onPost, showToast]);

  const exportSvg = useCallback(async () => {
    const api = apiRef.current;
    if (!api || !api.getSceneElements().length) return showToast('Nothing to export yet');
    try {
      const svg = await exportToSvg({
        elements: api.getSceneElements(),
        appState: { ...api.getAppState(), exportBackground: true, exportWithDarkMode: false },
        files: api.getFiles(),
        exportPadding: 32,
      });
      download(new Blob([new XMLSerializer().serializeToString(svg)], { type: 'image/svg+xml' }), `${slug(name)}.svg`);
    } catch (err) {
      showToast(`Export failed: ${(err as Error).message}`);
    }
  }, [name, showToast]);

  const requestImages = useCallback(async () => {
    if (!onRequestImages) return;
    try {
      const picked = await onRequestImages();
      if (picked?.length) await addImages(picked);
    } catch {
      /* picker closed */
    }
  }, [onRequestImages, addImages]);

  const close = useCallback(async () => {
    if (saveTimer.current) clearTimeout(saveTimer.current);
    // give the last edits a moment to land
    await Promise.race([flush(), new Promise((r) => setTimeout(r, 1500))]);
    onClose?.();
  }, [flush, onClose]);

  const onChange = useCallback(() => {
    if (canEditRef.current) scheduleFlush();
  }, [scheduleFlush]);

  const statusText: Record<Status, string> = {
    loading: 'Loading…',
    saved: 'Saved',
    saving: 'Saving…',
    offline: 'Offline',
    paused: 'Paused',
    readonly: 'View only',
  };

  const renderTopRightUI = useCallback(
    // phones: the shape toolbar shares this row, so only a small close button (the rest is in the menu)
    (isMobile: boolean) => (
      <div className={`occ-top${isMobile ? ' occ-top--mobile' : ''}`}>
        {others > 0 && (
          <span className="occ-here" title={`${others + 1} people on this canvas`}>
            <span className="occ-here-dot" aria-hidden="true" />
            {isMobile ? others + 1 : `${others + 1} here`}
          </span>
        )}
        {!isMobile && (
          <span className={`occ-status occ-status--${status}`} role="status" aria-live="polite">
            {statusText[status]}
          </span>
        )}
        {!isMobile && onShare && (
          <button type="button" className="occ-btn" onClick={onShare}>
            {shareLabel ?? 'Share'}
          </button>
        )}
        {!isMobile && canEdit && onRequestImages && (
          <button type="button" className="occ-btn" onClick={requestImages}>
            Add images
          </button>
        )}
        {onClose && (
          <button type="button" className="occ-btn occ-btn--icon" onClick={close} aria-label="Close canvas" title="Close">
            <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
              <path d="M6 6l12 12M18 6L6 18" stroke="currentColor" strokeWidth="2" strokeLinecap="round" fill="none" />
            </svg>
          </button>
        )}
      </div>
    ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [status, canEdit, onRequestImages, onClose, requestImages, close, others, onShare, shareLabel],
  );

  return (
    <div ref={wrapRef} className="occ" data-theme={theme}>
      {gone ? (
        <div className="occ-empty">
          <p>{gone}</p>
          {onClose && (
            <button type="button" className="occ-btn" onClick={onClose}>
              Close
            </button>
          )}
        </div>
      ) : !cssReady || !initial ? (
        <div className="occ-empty" aria-busy="true">
          <span className="occ-spinner" />
        </div>
      ) : (
        <Excalidraw
          excalidrawAPI={onApi}
          initialData={initial}
          onChange={onChange}
          onPaste={onPaste}
          theme={theme}
          name={name || 'Canvas'}
          viewModeEnabled={!canEdit}
          langCode="en"
          aiEnabled={false}
          validateEmbeddable={false}
          autoFocus
          handleKeyboardGlobally={false}
          detectScroll
          generateIdForFile={() => {
            throw new Error(FILES_ONLY_HINT); // files never get this far (see the paste/drop guard)
          }}
          UIOptions={{
            canvasActions: {
              changeViewBackgroundColor: false,
              clearCanvas: false,
              export: false,
              loadScene: false,
              saveToActiveFile: false,
              toggleTheme: false,
              saveAsImage: false,
            },
            tools: { image: false },
          }}
          onPointerUpdate={({ pointer }) => {
            presencePointer.current = { x: pointer.x, y: pointer.y, tool: pointer.tool, at: Date.now() };
            pushPresence();
          }}
          renderTopRightUI={renderTopRightUI}
        >
          <MainMenu>
            {onShare && <MainMenu.Item onSelect={onShare}>{shareLabel === 'Shared' ? 'About this canvas' : 'Share and visibility'}</MainMenu.Item>}
            {onPost && <MainMenu.Item onSelect={postPng}>Post to a board</MainMenu.Item>}
            <MainMenu.Item onSelect={exportPng}>Export PNG</MainMenu.Item>
            <MainMenu.Item onSelect={exportSvg}>Export SVG</MainMenu.Item>
            {canEdit && onRequestImages && <MainMenu.Item onSelect={requestImages}>Add images</MainMenu.Item>}
            <MainMenu.DefaultItems.SearchMenu />
            {onClose && <MainMenu.Separator />}
            {onClose && <MainMenu.Item onSelect={close}>Close</MainMenu.Item>}
          </MainMenu>
        </Excalidraw>
      )}
      {/* phones: adding pictures is the canvas's main move, so it floats in reach of a thumb
          (the top row is full with the shape tools there) */}
      {!gone && initial && canEdit && onRequestImages && (
        <button type="button" className="occ-fab" onClick={requestImages} aria-label="Add images" title="Add images">
          <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7" />
            <path d="M16 5h6M19 2v6" />
            <circle cx="9" cy="9" r="2" />
            <path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21" />
          </svg>
        </button>
      )}
      {(status === 'offline' || status === 'paused') && <div className="occ-badge">{statusText[status]}</div>}
      {toast && (
        <div className="occ-toast" role="status">
          {toast}
        </div>
      )}
    </div>
  );
}
