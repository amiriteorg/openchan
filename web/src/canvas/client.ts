/**
 * Canvas HTTP client and small helpers. No Excalidraw here: this file is safe
 * to import from the main bundle (index.ts re-exports it).
 */

export interface CanvasState {
  id: string;
  kind: 'personal' | 'thread';
  title: string;
  locked: boolean;
  version: number;
  created: number;
  updated: number;
  elementCount: number;
  elements: Record<string, unknown>[];
  files: Record<string, string>;
  partial: boolean;
  canEdit: boolean;
  /** link: private · view: listed, edited with the key · edit: listed, anyone draws */
  visibility: CanvasVisibility;
  /** this browser holds the edit key (can change visibility and title) */
  isOwner?: boolean;
  /** everyone else here right now */
  presence?: CanvasPresence[];
}

export type CanvasVisibility = 'link' | 'view' | 'edit';
export interface CanvasPresence {
  sid: string;
  x: number;
  y: number;
  name: string;
  color: string;
  tool?: string;
}
export interface CanvasListing {
  id: string;
  kind: 'personal' | 'thread';
  title: string;
  visibility: CanvasVisibility;
  updated: number;
  elementCount: number;
  cover: string[];
  here: number;
}

/** One id per tab, so the server can tell you apart from the others on a canvas. */
export function sessionId(): string {
  try {
    let s = sessionStorage.getItem('oc.csid');
    if (!s) sessionStorage.setItem('oc.csid', (s = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, '0')).join('')));
    return s;
  } catch {
    return 'anon00000000';
  }
}

export interface OpsResult {
  version: number;
  accepted: number;
  rejected: { id: string; reason: string }[];
}

export interface CanvasImage {
  src: string;
  w?: number;
  h?: number;
  title?: string;
}

export class CanvasHttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function call<T>(path: string, init: RequestInit = {}, key?: string): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body) headers.set('Content-Type', 'application/json');
  if (key) headers.set('X-Canvas-Key', key);
  const res = await fetch(path, { ...init, headers, credentials: 'same-origin', cache: 'no-store' });
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    /* empty or not JSON */
  }
  if (!res.ok) throw new CanvasHttpError(res.status, (body as { error?: string } | null)?.error || `HTTP ${res.status}`);
  return body as T;
}

/** New personal canvas. Keep the editKey: it is the only way to edit it later. */
export async function createCanvas(title = '', visibility: CanvasVisibility = 'link'): Promise<{ id: string; editKey: string; title: string }> {
  const out = await call<{ id: string; editKey: string; title: string }>('/api/canvas', { method: 'POST', body: JSON.stringify({ title, visibility }) });
  rememberCanvas(out.id, out.editKey, out.title);
  return out;
}

export function getCanvas(id: string, key?: string, since?: number, signal?: AbortSignal): Promise<CanvasState> {
  const q = since !== undefined ? `?since=${since}` : '';
  return call<CanvasState>(`/api/canvas/${encodeURIComponent(id)}${q}`, { signal, headers: { 'X-Canvas-Session': sessionId() } }, key);
}

export function sendPresence(id: string, p: { x: number; y: number; name: string; color: string; tool?: string }): Promise<unknown> {
  return call(`/api/canvas/${encodeURIComponent(id)}/presence`, { method: 'POST', body: JSON.stringify({ sid: sessionId(), ...p }) }).catch(() => null);
}

export function canvasSettings(id: string, key: string | undefined, s: { visibility?: CanvasVisibility; title?: string }): Promise<CanvasState> {
  return call<CanvasState>(`/api/canvas/${encodeURIComponent(id)}/settings`, { method: 'POST', body: JSON.stringify(s) }, key);
}

export function listCanvases(): Promise<CanvasListing[]> {
  return call<{ canvases: CanvasListing[] }>('/api/canvas').then((d) => d.canvases);
}

export function sendOps(id: string, key: string | undefined, elements: unknown[], files: Record<string, string>, keepalive = false): Promise<OpsResult> {
  return call<OpsResult>(
    `/api/canvas/${encodeURIComponent(id)}/ops`,
    { method: 'POST', body: JSON.stringify({ elements, files }), keepalive },
    key,
  );
}

export type CanvasAdminAction = 'lock' | 'unlock' | 'clear' | 'revert' | 'snapshots' | 'delete';

export function canvasAdmin(id: string, action: CanvasAdminAction, version?: number): Promise<unknown> {
  return call(`/api/canvas/${encodeURIComponent(id)}/admin`, { method: 'POST', body: JSON.stringify({ action, version }) });
}

/** The shared canvas of a thread (created on first open). */
export function threadCanvasId(board: string, thread: number | string): string {
  return `t-${board}-${thread}`;
}

/**
 * Links. Hash routes never reach the server, so the edit key rides in the
 * fragment (`?key=` inside `#/canvas/<id>`) and only ever leaves the browser as
 * the X-Canvas-Key header.
 */
export function canvasHref(id: string, editKey?: string): string {
  return `/#/canvas/${encodeURIComponent(id)}${editKey ? `?key=${encodeURIComponent(editKey)}` : ''}`;
}

/** {id, key} from a hash like "#/canvas/p-abc?key=…" (key also accepted as "#key=…"). */
export function parseCanvasHash(hash = location.hash): { id: string; key?: string } | null {
  const m = /^#\/?canvas\/([^?#/]+)(?:\?(.*))?$/.exec(hash);
  if (!m) return null;
  let id = m[1];
  try {
    id = decodeURIComponent(id);
  } catch {
    /* keep raw */
  }
  const key = new URLSearchParams(m[2] || '').get('key') || canvasKey(id) || undefined;
  return { id, key };
}

/* ---------- edit keys this browser holds (localStorage) ---------- */

const KEYS = 'oc.canvases';
export interface MyCanvas {
  id: string;
  key: string;
  title: string;
  at: number;
}

export function myCanvases(): MyCanvas[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEYS) || '[]') as MyCanvas[];
    return Array.isArray(v) ? v.filter((c) => c && typeof c.id === 'string' && typeof c.key === 'string') : [];
  } catch {
    return [];
  }
}

export function rememberCanvas(id: string, key: string, title = '') {
  try {
    const rest = myCanvases().filter((c) => c.id !== id);
    localStorage.setItem(KEYS, JSON.stringify([{ id, key, title, at: Date.now() }, ...rest].slice(0, 200)));
  } catch {
    /* private mode */
  }
}

export function forgetCanvas(id: string) {
  try {
    localStorage.setItem(KEYS, JSON.stringify(myCanvases().filter((c) => c.id !== id)));
  } catch {
    /* ignore */
  }
}

export function canvasKey(id: string): string | undefined {
  return myCanvases().find((c) => c.id === id)?.key;
}
