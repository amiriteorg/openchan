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
export async function createCanvas(title = ''): Promise<{ id: string; editKey: string; title: string }> {
  const out = await call<{ id: string; editKey: string; title: string }>('/api/canvas', { method: 'POST', body: JSON.stringify({ title }) });
  rememberCanvas(out.id, out.editKey, out.title);
  return out;
}

export function getCanvas(id: string, key?: string, since?: number, signal?: AbortSignal): Promise<CanvasState> {
  const q = since !== undefined ? `?since=${since}` : '';
  return call<CanvasState>(`/api/canvas/${encodeURIComponent(id)}${q}`, { signal }, key);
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
