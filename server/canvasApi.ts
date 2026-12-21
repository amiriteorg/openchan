import type { IncomingMessage, ServerResponse } from 'node:http';
import { CANVAS_LIMITS, CanvasError, canvasStore, isCanvasId, type CanvasStore } from './canvasStore';

/**
 * /api/canvas — personal moodboards and thread canvases (see canvasStore.ts).
 *
 *   POST /api/canvas                 {title?}            → {id, editKey}           (10 / hour / cell)
 *   GET  /api/canvas/:id?since=<v>                       → state (thread ids auto-create)
 *   POST /api/canvas/:id/ops         {elements, files}   → {version, accepted, rejected}
 *        header X-Canvas-Key: <editKey> for personal canvases
 *   POST /api/canvas/:id/admin       {action, version?}  → admin only
 *
 * Clients poll GET ?since=<version> (2 s visible, 10 s hidden); no websockets.
 * Everything is JSON with Cache-Control: no-store; errors are {error}.
 */

export interface CanvasApiContext {
  /** stable per-network bucket for rate limits (e.g. api.ts clientCell(req)) */
  cell: string;
  isAdmin: boolean;
  /** for tests; defaults to the shared store */
  store?: CanvasStore;
}

/* ---------------- rate limits (process-local sliding windows) ---------------- */

const buckets = new Map<string, number[]>();

/** Spend `cost` from a sliding-window budget; false (and nothing spent) when over. */
function spend(key: string, budget: number, windowMs: number, cost = 1): boolean {
  const now = Date.now();
  const cutoff = now - windowMs;
  const list = (buckets.get(key) ?? []).filter((t) => t > cutoff);
  if (list.length + cost > budget) {
    buckets.set(key, list);
    return false;
  }
  for (let i = 0; i < cost; i++) list.push(now);
  buckets.set(key, list);
  if (buckets.size > 8000) {
    for (const [k, v] of buckets) {
      if (buckets.size <= 4000) break;
      if (!v.length || v[v.length - 1] <= now - 3_600_000) buckets.delete(k);
    }
  }
  return true;
}

export const CANVAS_RATES = {
  createPerHour: 10,
  opsPerMinute: 120,
  elementsPerHour: 3000,
  readsPerMinute: 240,
  adminPerMinute: 60,
};

/* ---------------- presence: who's on a canvas right now (memory only) ---------------- */

interface Presence {
  sid: string;
  x: number;
  y: number;
  name: string;
  color: string;
  tool?: string;
  at: number;
}
const PRESENCE_TTL = 9_000;
const presence = new Map<string, Map<string, Presence>>();

function livePresence(id: string): Map<string, Presence> | undefined {
  const m = presence.get(id);
  if (!m) return undefined;
  const cutoff = Date.now() - PRESENCE_TTL;
  for (const [k, v] of m) if (v.at < cutoff) m.delete(k);
  if (!m.size) presence.delete(id);
  return m.size ? m : undefined;
}

function notePresence(id: string, b: Record<string, unknown>) {
  const sid = typeof b.sid === 'string' && /^[a-z0-9]{8,32}$/i.test(b.sid) ? b.sid : null;
  const x = Number(b.x), y = Number(b.y);
  if (!sid || !Number.isFinite(x) || !Number.isFinite(y)) return;
  let m = presence.get(id);
  if (!m) {
    if (presence.size > 5000) return;
    presence.set(id, (m = new Map()));
  }
  if (!m.has(sid) && m.size >= 50) return;
  m.set(sid, {
    sid,
    x: Math.round(x * 10) / 10,
    y: Math.round(y * 10) / 10,
    name: (typeof b.name === 'string' ? b.name : 'anon').replace(/[^\p{L}\p{N} _.-]/gu, '').slice(0, 24) || 'anon',
    color: typeof b.color === 'string' && /^#[0-9a-f]{6}$/i.test(b.color) ? b.color : '#3b6bff',
    tool: typeof b.tool === 'string' ? b.tool.slice(0, 16) : undefined,
    at: Date.now(),
  });
}

/** Everyone else on the canvas (not the asker). */
function presenceOf(id: string, sid: string | null): Omit<Presence, 'at'>[] {
  const m = livePresence(id);
  if (!m) return [];
  return [...m.values()].filter((p) => p.sid !== sid).map(({ at: _at, ...p }) => p);
}
const presenceCount = (id: string) => livePresence(id)?.size ?? 0;

/** Tests: forget every bucket. */
export function resetCanvasRateLimits() {
  buckets.clear();
}

/* ---------------- HTTP helpers ---------------- */

function sendJson(res: ServerResponse, status: number, payload: unknown) {
  const body = JSON.stringify(payload);
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Length', String(Buffer.byteLength(body)));
  res.end(body);
}

const fail = (res: ServerResponse, status: number, error: string) => sendJson(res, status, { error });

class BodyError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function readBody(req: IncomingMessage, limit: number): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > limit) {
      reject(new BodyError(413, 'request too large'));
      req.resume();
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    req.on('data', (chunk: Buffer) => {
      if (done) return;
      size += chunk.length;
      if (size > limit) {
        done = true;
        reject(new BodyError(413, 'request too large'));
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      if (!size) return resolve({});
      try {
        const v = JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
        if (!v || typeof v !== 'object' || Array.isArray(v)) return reject(new BodyError(400, 'body must be a JSON object'));
        resolve(v as Record<string, unknown>);
      } catch {
        reject(new BodyError(400, 'invalid JSON'));
      }
    });
    req.on('error', () => {
      if (done) return;
      done = true;
      reject(new BodyError(400, 'request aborted'));
    });
  });
}

const header = (req: IncomingMessage, name: string): string | undefined => {
  const v = req.headers[name];
  return Array.isArray(v) ? v[0] : v;
};

/**
 * Writes are JSON only (a cross-site form can't send that without a preflight
 * we never answer) and, when the browser says where it came from, same-origin.
 */
export function writeAllowed(req: IncomingMessage): string | null {
  const ct = header(req, 'content-type') || '';
  if (!ct.toLowerCase().startsWith('application/json')) return 'Content-Type must be application/json';
  // Browsers set Sec-Fetch-Site themselves; it survives dev proxies that rewrite Host.
  const site = header(req, 'sec-fetch-site');
  if (site) return site === 'same-origin' || site === 'none' ? null : 'cross-site request refused';
  const origin = header(req, 'origin');
  if (origin && origin !== 'null') {
    let originHost = '';
    try {
      originHost = new URL(origin).host;
    } catch {
      return 'cross-site request refused';
    }
    const hosts = [header(req, 'host'), header(req, 'x-forwarded-host')].map((h) => (h || '').split(',')[0].trim()).filter(Boolean);
    if (!hosts.includes(originHost)) return 'cross-site request refused';
  }
  return null;
}

/* ---------------- router ---------------- */

export async function handleCanvasApi(req: IncomingMessage, res: ServerResponse, url: URL, ctx: CanvasApiContext): Promise<boolean> {
  const p = url.pathname;
  if (p !== '/api/canvas' && !p.startsWith('/api/canvas/')) return false;
  const store = ctx.store ?? canvasStore;
  const method = (req.method || 'GET').toUpperCase();
  const cell = ctx.cell || 'none';

  try {
    // POST /api/canvas → new personal canvas
    if (p === '/api/canvas' || p === '/api/canvas/') {
      // the public gallery: canvases open to everyone, most recently worked on first
      if (method === 'GET' || method === 'HEAD') {
        if (!spend(`read:${cell}`, CANVAS_RATES.readsPerMinute, 60_000)) return fail(res, 429, 'Slow down.'), true;
        const list = store.listPublic(Number(url.searchParams.get('limit')) || 60).map((c) => ({ ...c, here: presenceCount(c.id) }));
        return sendJson(res, 200, { canvases: list }), true;
      }
      if (method !== 'POST') return fail(res, 405, 'method not allowed'), true;
      const bad = writeAllowed(req);
      if (bad) return fail(res, 403, bad), true;
      if (!ctx.isAdmin && !spend(`create:${cell}`, CANVAS_RATES.createPerHour, 3_600_000))
        return fail(res, 429, 'Too many new canvases from your network. Try again later.'), true;
      const body = await readBody(req, 8_000);
      const out = store.create('personal', typeof body.title === 'string' ? body.title : '');
      if (body.visibility === 'view' || body.visibility === 'edit') store.setVisibility(out.id, body.visibility);
      return sendJson(res, 201, { ...out, ...store.meta(out.id) }), true;
    }

    const m = /^\/api\/canvas\/([^/]+)(?:\/(ops|admin|settings|presence))?\/?$/.exec(p);
    if (!m) return fail(res, 404, 'not found'), true;
    const id = decodeURIComponent(m[1]);
    const action = m[2];
    if (!isCanvasId(id)) return fail(res, 404, 'no such canvas'), true;
    const key = header(req, 'x-canvas-key');

    if (!action) {
      if (method !== 'GET' && method !== 'HEAD') return fail(res, 405, 'method not allowed'), true;
      if (!spend(`read:${cell}`, CANVAS_RATES.readsPerMinute, 60_000)) return fail(res, 429, 'Slow down.'), true;
      if (!store.meta(id)) store.ensureThread(id);
      const sinceRaw = url.searchParams.get('since');
      const since = sinceRaw !== null && /^\d{1,15}$/.test(sinceRaw) ? Number(sinceRaw) : undefined;
      const state = store.get(id, since);
      if (!state) return fail(res, 404, 'no such canvas'), true;
      const sid = header(req, 'x-canvas-session');
      return sendJson(res, 200, {
        ...state,
        canEdit: store.canEdit(id, key, ctx.isAdmin),
        // the owner (edit key holder) can change who sees and edits it
        isOwner: state.kind === 'personal' && store.checkKey(id, key),
        presence: presenceOf(id, sid ?? null),
      }), true;
    }

    if (method !== 'POST') return fail(res, 405, 'method not allowed'), true;
    const bad = writeAllowed(req);
    if (bad) return fail(res, 403, bad), true;

    if (action === 'presence') {
      if (!spend(`presence:${cell}`, 240, 60_000)) return fail(res, 429, 'Slow down.'), true;
      const body = await readBody(req, 2_000);
      notePresence(id, body);
      return sendJson(res, 200, { here: presenceCount(id) }), true;
    }

    if (action === 'settings') {
      if (!store.meta(id)) return fail(res, 404, 'no such canvas'), true;
      if (!ctx.isAdmin && !store.checkKey(id, key)) return fail(res, 403, 'Only the canvas’s owner can change this.'), true;
      const body = await readBody(req, 4_000);
      let meta = store.meta(id)!;
      if (typeof body.visibility === 'string') meta = store.setVisibility(id, body.visibility as never);
      if (typeof body.title === 'string') meta = store.setTitle(id, body.title);
      return sendJson(res, 200, meta), true;
    }

    if (action === 'ops') {
      if (!ctx.isAdmin && !spend(`ops:${cell}`, CANVAS_RATES.opsPerMinute, 60_000)) return fail(res, 429, 'Slow down.'), true;
      const body = await readBody(req, CANVAS_LIMITS.bodyBytes);
      if (!store.meta(id)) store.ensureThread(id);
      if (!store.meta(id)) return fail(res, 404, 'no such canvas'), true;
      if (!store.canEdit(id, key, ctx.isAdmin)) {
        const locked = store.meta(id)!.locked;
        return fail(res, 403, locked ? 'This canvas is locked.' : 'This link is view-only.'), true;
      }
      const n = Array.isArray(body.elements) ? body.elements.length : 0;
      if (n > CANVAS_LIMITS.elementsPerRequest) return fail(res, 413, `At most ${CANVAS_LIMITS.elementsPerRequest} elements per request.`), true;
      if (!ctx.isAdmin && n && !spend(`elements:${cell}`, CANVAS_RATES.elementsPerHour, 3_600_000, n))
        return fail(res, 429, 'Too many edits from your network this hour. Try again later.'), true;
      const result = store.applyOps(id, { elements: body.elements, files: body.files }, true);
      return sendJson(res, 200, result), true;
    }

    // admin
    if (!ctx.isAdmin) return fail(res, 403, 'admin only'), true;
    if (!spend(`admin:${cell}`, CANVAS_RATES.adminPerMinute, 60_000)) return fail(res, 429, 'Slow down.'), true;
    const body = await readBody(req, 8_000);
    const act = body.action;
    if (act !== 'delete' && !store.meta(id)) return fail(res, 404, 'no such canvas'), true;
    switch (act) {
      case 'lock':
      case 'unlock':
        return sendJson(res, 200, store.setLocked(id, act === 'lock')), true;
      case 'clear':
        return sendJson(res, 200, { version: store.clear(id) }), true;
      case 'revert': {
        const v = Number(body.version);
        if (!Number.isSafeInteger(v)) return fail(res, 400, 'version required'), true;
        return sendJson(res, 200, { version: store.revert(id, v) }), true;
      }
      case 'snapshots':
        return sendJson(res, 200, { snapshots: store.listSnapshots(id) }), true;
      case 'delete':
        return sendJson(res, 200, { deleted: store.remove(id) }), true;
      default:
        return fail(res, 400, 'unknown action (lock, unlock, clear, revert, snapshots, delete)'), true;
    }
  } catch (err) {
    if (err instanceof CanvasError || err instanceof BodyError) return fail(res, err.status, err.message), true;
    console.error('[canvas]', err);
    if (!res.headersSent) fail(res, 500, 'canvas error');
    return true;
  }
}
