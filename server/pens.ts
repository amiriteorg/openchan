import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { tagContent } from '../src/lib/contentTags';
import { writeAllowed } from './canvasApi';

/**
 * Pens: small pieces of living code (HTML/CSS/JS, or a GLSL shader) people make, run
 * and remix. data/pens.db keeps the source; whoever made one holds its edit key.
 *
 * Someone's code never runs as openchan. The server hands it out only as JSON; the app
 * passes it into /api/pen/frame, an empty page whose own policy puts it in an opaque
 * origin: no cookies, no storage, no network, no forms, no popups. And since no address
 * shows a pen as a page of its own, a pen can't pose as a site on this domain.
 */

export const PEN_LIMITS = { code: 100_000, title: 120, createPerHour: 20, savePerMinute: 30, readsPerMinute: 240, reportsToUnlist: 3 };
export type PenKind = 'web' | 'shader';

export interface Pen {
  id: string;
  title: string;
  kind: PenKind;
  html: string;
  css: string;
  js: string;
  listed: boolean;
  /** the pen this one was remixed from */
  parent?: string;
  created: number;
  updated: number;
}
type Row = { id: string; title: string; kind: string; html: string; css: string; js: string; listed: number; parent: string | null; created: number; updated: number; key_hash: string };

export class PenError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
const ID = /^[A-Za-z0-9_-]{10}$/;
const hash = (key: string) => crypto.createHash('sha256').update(`pen:${key}`).digest('hex');

export class PenStore {
  private db: DatabaseSync | null = null;
  private file: string;
  constructor(file = path.join(process.env.OPENCHAN_DATA_DIR || path.join(process.cwd(), 'data'), 'pens.db')) {
    this.file = file;
  }
  private open() {
    if (this.db) return this.db;
    if (this.file !== ':memory:') fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const db = new DatabaseSync(this.file);
    db.exec(`PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;
      CREATE TABLE IF NOT EXISTS pens (id TEXT PRIMARY KEY, title TEXT NOT NULL, kind TEXT NOT NULL, html TEXT NOT NULL, css TEXT NOT NULL, js TEXT NOT NULL,
        listed INTEGER NOT NULL, parent TEXT, created INTEGER NOT NULL, updated INTEGER NOT NULL, key_hash TEXT NOT NULL) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS pens_new ON pens(listed, updated);
      CREATE TABLE IF NOT EXISTS reports (pen TEXT NOT NULL, who TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (pen, who)) WITHOUT ROWID;`);
    return (this.db = db);
  }

  private clean(b: Record<string, unknown>, base?: Pen) {
    const s = (k: 'html' | 'css' | 'js') => (typeof b[k] === 'string' ? (b[k] as string) : (base?.[k] ?? ''));
    const code = { html: s('html'), css: s('css'), js: s('js') };
    if (code.html.length + code.css.length + code.js.length > PEN_LIMITS.code) throw new PenError(413, `A pen holds up to ${PEN_LIMITS.code / 1000} KB of code.`);
    if (!(code.html + code.css + code.js).trim()) throw new PenError(400, 'The pen is empty.');
    const title = (typeof b.title === 'string' ? b.title : (base?.title ?? '')).replace(/[\u0000-\u001f\u202a-\u202e]/g, ' ').trim().slice(0, PEN_LIMITS.title);
    // the same line as everywhere: nothing sexual near minors; and the gallery has no 18+ switch
    const t = tagContent({ source: 'pen', title, description: code.html.replace(/<[^>]+>/g, ' ').slice(0, 4000), tags: [] } as never);
    if (t.forbidden) throw new PenError(400, 'That can’t be posted here.');
    const listed = (typeof b.listed === 'boolean' ? b.listed : (base?.listed ?? false)) && !(t.item as { mature?: boolean }).mature;
    return { ...code, title, listed };
  }

  create(b: Record<string, unknown>): { pen: Pen; key: string } {
    const kind: PenKind = b.kind === 'shader' ? 'shader' : 'web';
    const c = this.clean(b);
    const parent = typeof b.parent === 'string' && ID.test(b.parent) && this.get(b.parent) ? b.parent : undefined;
    const id = crypto.randomBytes(8).toString('base64url').slice(0, 10);
    const key = crypto.randomBytes(18).toString('base64url');
    const now = Date.now();
    this.open().prepare('INSERT INTO pens VALUES (?,?,?,?,?,?,?,?,?,?,?)').run(id, c.title, kind, c.html, c.css, c.js, c.listed ? 1 : 0, parent ?? null, now, now, hash(key));
    return { pen: this.get(id)!, key };
  }
  private row(id: string) {
    return ID.test(id) ? (this.open().prepare('SELECT * FROM pens WHERE id = ?').get(id) as Row | undefined) : undefined;
  }
  private pen = (r: Row): Pen => ({
    id: r.id, title: r.title, kind: r.kind as PenKind, html: r.html, css: r.css, js: r.js, listed: !!r.listed, parent: r.parent ?? undefined, created: r.created, updated: r.updated,
  });
  get(id: string): Pen | undefined {
    const r = this.row(id);
    return r && this.pen(r);
  }
  owns(id: string, key: string | undefined): boolean {
    const r = this.row(id);
    if (!r || !key) return false;
    return crypto.timingSafeEqual(Buffer.from(r.key_hash), Buffer.from(hash(key)));
  }
  save(id: string, b: Record<string, unknown>): Pen {
    const base = this.get(id);
    if (!base) throw new PenError(404, 'No such pen.');
    const c = this.clean(b, base);
    // reported off the list: its owner can keep editing, only an admin lists it again
    const off = c.listed && !base.listed && this.reports(id) >= PEN_LIMITS.reportsToUnlist;
    this.open().prepare('UPDATE pens SET title=?, html=?, css=?, js=?, listed=?, updated=? WHERE id=?').run(c.title, c.html, c.css, c.js, c.listed && !off ? 1 : 0, Date.now(), id);
    return this.get(id)!;
  }
  /** the gallery: newest work first, code included (they run as small live previews) */
  list(limit = 24, before = Number.MAX_SAFE_INTEGER): Pen[] {
    return (this.open().prepare('SELECT * FROM pens WHERE listed = 1 AND updated < ? ORDER BY updated DESC LIMIT ?').all(before, Math.min(Math.max(limit, 1), 48)) as Row[]).map(this.pen);
  }
  remove(id: string): boolean {
    this.open().prepare('DELETE FROM reports WHERE pen = ?').run(id);
    return Number(this.open().prepare('DELETE FROM pens WHERE id = ?').run(id).changes) > 0;
  }
  private reports(id: string) {
    return (this.open().prepare('SELECT count(*) AS n FROM reports WHERE pen = ?').get(id) as { n: number }).n;
  }
  /** One report per network; a few of them take a pen off the public list until an admin looks. */
  report(id: string, who: string): number {
    if (!this.row(id)) throw new PenError(404, 'No such pen.');
    this.open().prepare('INSERT OR IGNORE INTO reports VALUES (?,?,?)').run(id, who, Date.now());
    const n = this.reports(id);
    if (n >= PEN_LIMITS.reportsToUnlist) this.open().prepare('UPDATE pens SET listed = 0 WHERE id = ?').run(id);
    return n;
  }
  close() {
    this.db?.close();
    this.db = null;
  }
}
export const penStore = new PenStore();

/* ---------------- the frame ---------------- */

/** Waits for its parent to hand it a document, once. Reloading the frame runs it again. */
const FRAME = `<!doctype html><meta charset="utf-8"><title>pen</title><script>
addEventListener('message', function on(e) {
  if (e.source !== parent || !e.data || e.data.oc !== 'run') return;
  removeEventListener('message', on);
  document.open(); document.write(e.data.doc); document.close();
});
parent.postMessage({ oc: 'ready' }, '*');
</script>`;
export const FRAME_CSP = [
  'sandbox allow-scripts allow-pointer-lock',
  "default-src 'none'",
  "script-src 'unsafe-inline' 'unsafe-eval' blob: data:",
  "style-src 'unsafe-inline' data:",
  'img-src data: blob: https://openchan.app',
  'media-src data: blob:',
  'font-src data:',
  'worker-src blob:',
  "connect-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
  "frame-src 'none'",
  "frame-ancestors 'self'",
].join('; ');

/* ---------------- HTTP ---------------- */

const spent = new Map<string, number[]>();
function allow(key: string, max: number, ms: number): boolean {
  const now = Date.now();
  const l = (spent.get(key) ?? []).filter((t) => t > now - ms);
  const ok = l.length < max;
  if (ok) l.push(now);
  spent.set(key, l);
  if (spent.size > 6000) for (const k of [...spent.keys()].slice(0, 3000)) spent.delete(k);
  return ok;
}

export async function handlePens(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  ctx: { cell: string; isAdmin: boolean; readJsonBody: (r: IncomingMessage) => Promise<Record<string, unknown>>; store?: PenStore },
): Promise<boolean> {
  const p = url.pathname.replace(/\/$/, '');
  if (p !== '/api/pen' && !p.startsWith('/api/pen/')) return false;
  const store = ctx.store ?? penStore;
  const send = (status: number, body: unknown) => {
    const s = JSON.stringify(body);
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Length': Buffer.byteLength(s) });
    res.end(s);
    return true;
  };
  const get = req.method === 'GET' || req.method === 'HEAD';
  if (p === '/api/pen/frame' && get) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=86400', 'Content-Security-Policy': FRAME_CSP, 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' });
    res.end(FRAME);
    return true;
  }
  try {
    if (get) {
      if (!allow(`r:${ctx.cell}`, PEN_LIMITS.readsPerMinute, 60_000)) return send(429, { error: 'Slow down.' });
      if (p === '/api/pen') return send(200, { pens: store.list(Number(url.searchParams.get('limit')) || 24, Number(url.searchParams.get('before')) || undefined) });
      const pen = store.get(p.slice('/api/pen/'.length));
      return pen ? send(200, { pen, owner: store.owns(pen.id, String(req.headers['x-pen-key'] ?? '')) }) : send(404, { error: 'That pen is gone.' });
    }
    if (req.method !== 'POST') return send(405, { error: 'method not allowed' });
    const bad = writeAllowed(req);
    if (bad) return send(403, { error: bad });
    if (p === '/api/pen') {
      if (!ctx.isAdmin && !allow(`c:${ctx.cell}`, PEN_LIMITS.createPerHour, 3600_000)) return send(429, { error: 'Too many new pens from your network. Try again later.' });
      return send(201, store.create(await ctx.readJsonBody(req)));
    }
    const [id, action] = p.slice('/api/pen/'.length).split('/');
    if (action === 'report') {
      if (!allow(`p:${ctx.cell}`, 10, 3600_000)) return send(429, { error: 'Slow down.' });
      store.report(id, ctx.cell);
      return send(200, { ok: true });
    }
    const mine = store.owns(id, String(req.headers['x-pen-key'] ?? ''));
    if (action === 'delete') {
      if (!mine && !ctx.isAdmin) return send(403, { error: 'Only its maker can delete a pen.' });
      return send(200, { deleted: store.remove(id) });
    }
    if (action === 'save') {
      if (!mine) return send(403, { error: 'Only its maker can change a pen. Remix it instead.' });
      if (!allow(`s:${ctx.cell}`, PEN_LIMITS.savePerMinute, 60_000)) return send(429, { error: 'Slow down.' });
      return send(200, { pen: store.save(id, await ctx.readJsonBody(req)) });
    }
    return send(404, { error: 'not found' });
  } catch (err) {
    if (err instanceof PenError) return send(err.status, { error: err.message });
    console.error('[pen]', err);
    return send(500, { error: 'Pens aren’t working right now.' });
  }
}
