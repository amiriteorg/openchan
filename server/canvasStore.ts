import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { isValidOrderKey } from '../src/lib/orderKey';

/**
 * Canvases: personal moodboards and the shared canvas of a board thread, drawn
 * with Excalidraw in the web app. SQLite at data/canvas.db.
 *
 *   canvases   one row per canvas (kind, sha256 of the edit key, lock, version)
 *   elements   one row per Excalidraw element, the sanitized JSON plus the
 *              reconcile fields; `seq` is the canvas version that last changed
 *              it, so "what changed since N" is an index walk
 *   files      image references only: same-origin openchan image paths, never
 *              bytes or data: URLs (those would bypass the upload scanning)
 *   snapshots  the live elements every ~50 versions / 10 minutes, last 20 kept,
 *              for admin revert
 *
 * Merging follows Excalidraw's reconcileElements: an incoming element wins if
 * its version is higher, or the version is equal and its versionNonce lower.
 * Deletions are tombstones (isDeleted) so they reconcile like any other edit.
 */

export type CanvasKind = 'personal' | 'thread';

export const CANVAS_LIMITS = {
  liveElements: 4000,
  elementsPerRequest: 600,
  elementBytes: 20_000,
  /** freedraw / line / arrow JSON may be larger: they are bounded by the point cap */
  linearElementBytes: 160_000,
  points: 4000,
  textChars: 2000,
  files: 200,
  bodyBytes: 2_000_000,
  titleChars: 120,
  srcChars: 2048,
  linkChars: 2048,
  /** tombstones beyond this many rows are purged, oldest first */
  maxRows: 9000,
  snapshotEvery: 50,
  snapshotMs: 10 * 60_000,
  snapshotsKept: 20,
} as const;

export const ALLOWED_TYPES = new Set(['rectangle', 'ellipse', 'diamond', 'arrow', 'line', 'freedraw', 'text', 'image', 'frame']);
const LINEAR_TYPES = new Set(['arrow', 'line', 'freedraw']);

/** Keys an element may carry; anything else (customData included) is dropped. */
const ELEMENT_KEYS = new Set([
  'id', 'type', 'x', 'y', 'width', 'height', 'angle', 'strokeColor', 'backgroundColor', 'fillStyle',
  'strokeWidth', 'strokeStyle', 'roughness', 'opacity', 'groupIds', 'frameId', 'index', 'roundness',
  'seed', 'version', 'versionNonce', 'isDeleted', 'boundElements', 'updated', 'link', 'locked',
  // text
  'text', 'fontSize', 'fontFamily', 'textAlign', 'verticalAlign', 'containerId', 'originalText',
  'autoResize', 'lineHeight', 'baseline',
  // linear / freedraw
  'points', 'lastCommittedPoint', 'startBinding', 'endBinding', 'startArrowhead', 'endArrowhead',
  'elbowed', 'fixedSegments', 'startIsSpecial', 'endIsSpecial', 'pressures', 'simulatePressure', 'polygon',
  // image
  'fileId', 'status', 'scale', 'crop',
  // frame
  'name',
]);

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const FILE_SRC_RE = /^\/file\/(thumb\/)?[a-f0-9]{64}\.[a-z0-9]+$/;
const THREAD_ID_RE = /^t-([a-z0-9]{1,32})-(\d{1,12})$/;
const PERSONAL_ID_RE = /^p-[A-Za-z0-9_-]{16}$/;

/**
 * Who sees a personal canvas: 'link' (private: viewable by link, edited with
 * the key), 'view' (listed for everyone, edited with the key), 'edit' (listed,
 * anyone can draw). Thread canvases are always open to the thread.
 */
export type CanvasVisibility = 'link' | 'view' | 'edit';
export const VISIBILITIES: CanvasVisibility[] = ['link', 'view', 'edit'];

export interface CanvasListing {
  id: string;
  kind: CanvasKind;
  title: string;
  visibility: CanvasVisibility;
  updated: number;
  elementCount: number;
  /** up to four picture sources on it, for a cover */
  cover: string[];
}

export interface CanvasMeta {
  id: string;
  kind: CanvasKind;
  title: string;
  visibility: CanvasVisibility;
  locked: boolean;
  version: number;
  created: number;
  updated: number;
  elementCount: number;
}

export interface CanvasState extends CanvasMeta {
  /** canvas version this state is current to: poll with ?since=<version> */
  elements: Record<string, unknown>[];
  /** fileId → same-origin image path */
  files: Record<string, string>;
  /** true when only changes after `since` are included (tombstones too) */
  partial: boolean;
}

export interface CanvasOps {
  elements?: unknown;
  /** fileId → src, or [{id, src}] */
  files?: unknown;
}

export interface Rejection {
  id: string;
  reason: string;
}

export interface ApplyResult {
  version: number;
  accepted: number;
  rejected: Rejection[];
}

export interface SnapshotInfo {
  version: number;
  at: number;
  elementCount: number;
}

export class CanvasError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function dataDir(): string {
  return process.env.OPENCHAN_DATA_DIR || path.join(process.cwd(), 'data');
}

export function hashKey(key: string): string {
  return crypto.createHash('sha256').update(`canvas:${key}`).digest('hex');
}

/** A same-origin openchan image path: /api/img?… or a board file. */
export function isAllowedSrc(src: unknown): src is string {
  if (typeof src !== 'string' || !src || src.length > CANVAS_LIMITS.srcChars) return false;
  if (/[\s\\<>"']/.test(src)) return false;
  if (src.startsWith('/api/img?')) return true;
  return FILE_SRC_RE.test(src);
}

/** http(s) links and same-origin paths survive; javascript:, data:, //host… don't. */
export function safeLink(link: unknown): string | null {
  if (typeof link !== 'string') return null;
  const s = link.trim();
  if (!s || s.length > CANVAS_LIMITS.linkChars || /[\s<>"]/.test(s)) return null;
  if (s.startsWith('/') && !s.startsWith('//') && !s.startsWith('/\\')) return s;
  try {
    const u = new URL(s);
    if (u.protocol === 'http:' || u.protocol === 'https:') return u.toString();
  } catch {
    /* not a URL */
  }
  return null;
}

export function threadCanvasId(board: string, thread: string | number): string | null {
  const id = `t-${board}-${thread}`;
  return THREAD_ID_RE.test(id) ? id : null;
}

export function isCanvasId(id: string): boolean {
  return THREAD_ID_RE.test(id) || PERSONAL_ID_RE.test(id);
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function checkPoints(v: unknown): string | null {
  if (!Array.isArray(v)) return 'points';
  if (v.length > CANVAS_LIMITS.points) return 'too many points';
  for (const p of v) {
    if (!Array.isArray(p) || p.length !== 2 || !finite(p[0]) || !finite(p[1])) return 'points';
  }
  return null;
}

/** Strings bounded, nested values bounded. Returns a reason when something is out of range. */
function checkShallow(el: Record<string, unknown>): string | null {
  for (const [k, v] of Object.entries(el)) {
    if (typeof v === 'string') {
      const max = k === 'text' || k === 'originalText' ? CANVAS_LIMITS.textChars : k === 'link' ? CANVAS_LIMITS.linkChars : 200;
      if (v.length > max) return k === 'text' || k === 'originalText' ? 'text too long' : `${k} too long`;
    } else if (typeof v === 'number') {
      if (!Number.isFinite(v)) return `${k} not finite`;
    }
  }
  if (el.groupIds !== undefined && (!Array.isArray(el.groupIds) || el.groupIds.length > 50 || el.groupIds.some((g) => typeof g !== 'string' || g.length > 64)))
    return 'groupIds';
  if (el.boundElements != null && (!Array.isArray(el.boundElements) || el.boundElements.length > 500)) return 'boundElements';
  if (el.pressures !== undefined && (!Array.isArray(el.pressures) || el.pressures.length > CANVAS_LIMITS.points || el.pressures.some((p) => !finite(p))))
    return 'pressures';
  return null;
}

export type Sanitized = { ok: true; el: Record<string, unknown> } | { ok: false; id: string; reason: string };

/** Validate and clean one incoming element (pure; exported for tests). */
export function sanitizeElement(raw: unknown): Sanitized {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, id: '', reason: 'not an object' };
  const src = raw as Record<string, unknown>;
  const id = typeof src.id === 'string' ? src.id : '';
  if (!ID_RE.test(id)) return { ok: false, id: id.slice(0, 64), reason: 'bad id' };
  const type = src.type;
  if (typeof type !== 'string' || !ALLOWED_TYPES.has(type)) return { ok: false, id, reason: `type not allowed` };
  if (!Number.isSafeInteger(src.version) || (src.version as number) < 1) return { ok: false, id, reason: 'bad version' };
  if (!Number.isSafeInteger(src.versionNonce)) return { ok: false, id, reason: 'bad versionNonce' };
  const el: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(src)) if (ELEMENT_KEYS.has(k)) el[k] = v;
  el.isDeleted = src.isDeleted === true;
  for (const k of ['x', 'y', 'width', 'height']) {
    if (el[k] !== undefined && !finite(el[k])) return { ok: false, id, reason: `bad ${k}` };
    if (finite(el[k]) && Math.abs(el[k] as number) > 1e7) return { ok: false, id, reason: `${k} out of range` };
  }
  if ('link' in el) el.link = safeLink(el.link);
  // a malformed fractional index makes every Excalidraw client throw: drop it, clients re-index
  if (el.index != null && !isValidOrderKey(el.index)) el.index = null;
  const shallow = checkShallow(el);
  if (shallow) return { ok: false, id, reason: shallow };
  if (LINEAR_TYPES.has(type)) {
    const bad = checkPoints(el.points);
    if (bad) return { ok: false, id, reason: bad };
  } else if (el.points !== undefined) {
    delete el.points;
  }
  if (type === 'image') {
    if (el.fileId != null && (typeof el.fileId !== 'string' || !ID_RE.test(el.fileId))) return { ok: false, id, reason: 'bad fileId' };
    // the bytes live behind the image path; nothing here is ever "pending" upload
    el.status = 'saved';
  }
  const bytes = Buffer.byteLength(JSON.stringify(el));
  const cap = LINEAR_TYPES.has(type) ? CANVAS_LIMITS.linearElementBytes : CANVAS_LIMITS.elementBytes;
  if (bytes > cap) return { ok: false, id, reason: 'element too large' };
  return { ok: true, el };
}

function parseFiles(files: unknown): { ok: Map<string, string>; bad: Rejection[] } {
  const ok = new Map<string, string>();
  const bad: Rejection[] = [];
  if (files == null) return { ok, bad };
  const entries: [unknown, unknown][] = Array.isArray(files)
    ? files.map((f) => (f && typeof f === 'object' ? [(f as { id?: unknown }).id, (f as { src?: unknown }).src] : [undefined, undefined]))
    : typeof files === 'object'
      ? Object.entries(files as Record<string, unknown>).map(([k, v]) => [k, v && typeof v === 'object' ? (v as { src?: unknown }).src : v])
      : [];
  for (const [id, src] of entries.slice(0, CANVAS_LIMITS.files + 50)) {
    if (typeof id !== 'string' || !ID_RE.test(id)) {
      bad.push({ id: `file:${String(id).slice(0, 64)}`, reason: 'bad file id' });
    } else if (!isAllowedSrc(src)) {
      bad.push({ id: `file:${id}`, reason: 'file src must be an openchan image path' });
    } else ok.set(id, src);
  }
  return { ok, bad };
}

/** Excalidraw's rule: higher version wins; on a tie the lower versionNonce wins. */
export function incomingWins(stored: { version: number; nonce: number } | undefined, incoming: { version: number; nonce: number }): boolean {
  if (!stored) return true;
  if (incoming.version > stored.version) return true;
  return incoming.version === stored.version && incoming.nonce < stored.nonce;
}

const randomNonce = () => crypto.randomInt(0, 2 ** 31 - 1);

interface ElementRow {
  el_id: string;
  version: number;
  version_nonce: number;
  deleted: number;
  json: string;
  seq: number;
}

export class CanvasStore {
  private db: DatabaseSync | null = null;
  private file: string | null;
  private stmts = new Map<string, StatementSync>();

  /** `file` = path of the SQLite database, or ':memory:' for tests. */
  constructor(file?: string) {
    this.file = file ?? null;
  }

  private get dbFile() {
    return this.file ?? path.join(dataDir(), 'canvas.db');
  }

  ensureLoaded(): DatabaseSync {
    if (this.db) return this.db;
    const file = this.dbFile;
    if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
    const db = new DatabaseSync(file);
    this.db = db;
    db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA temp_store = MEMORY;
      PRAGMA foreign_keys = OFF;
      CREATE TABLE IF NOT EXISTS canvases (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        key_hash TEXT,
        title TEXT NOT NULL DEFAULT '',
        locked INTEGER NOT NULL DEFAULT 0,
        version INTEGER NOT NULL DEFAULT 0,
        created INTEGER NOT NULL,
        updated INTEGER NOT NULL,
        element_count INTEGER NOT NULL DEFAULT 0,
        snap_version INTEGER NOT NULL DEFAULT 0,
        snap_at INTEGER NOT NULL DEFAULT 0
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS elements (
        canvas_id TEXT NOT NULL,
        el_id TEXT NOT NULL,
        version INTEGER NOT NULL,
        version_nonce INTEGER NOT NULL,
        deleted INTEGER NOT NULL DEFAULT 0,
        json TEXT NOT NULL,
        seq INTEGER NOT NULL,
        z TEXT,
        PRIMARY KEY (canvas_id, el_id)
      ) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS elements_seq ON elements(canvas_id, seq);
      CREATE TABLE IF NOT EXISTS files (
        canvas_id TEXT NOT NULL,
        file_id TEXT NOT NULL,
        src TEXT NOT NULL,
        seq INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (canvas_id, file_id)
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS snapshots (
        canvas_id TEXT NOT NULL,
        version INTEGER NOT NULL,
        at INTEGER NOT NULL,
        json TEXT NOT NULL,
        PRIMARY KEY (canvas_id, version)
      ) WITHOUT ROWID;
    `);
    // added later: who can see / edit a personal canvas
    const cols = (db.prepare('PRAGMA table_info(canvases)').all() as { name: string }[]).map((c) => c.name);
    if (!cols.includes('visibility')) db.exec(`ALTER TABLE canvases ADD COLUMN visibility TEXT NOT NULL DEFAULT 'link'`);
    db.exec('CREATE INDEX IF NOT EXISTS canvases_public ON canvases(visibility, updated)');
    return db;
  }

  private st(sql: string): StatementSync {
    let s = this.stmts.get(sql);
    if (!s) {
      s = this.ensureLoaded().prepare(sql);
      this.stmts.set(sql, s);
    }
    return s;
  }

  transaction<T>(fn: () => T): T {
    const db = this.ensureLoaded();
    if (db.isTransaction) return fn();
    db.exec('BEGIN IMMEDIATE');
    try {
      const out = fn();
      db.exec('COMMIT');
      return out;
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  close() {
    this.stmts.clear();
    this.db?.close();
    this.db = null;
  }

  /* ---------------- canvases ---------------- */

  /**
   * New canvas. Personal canvases get a random id and an edit key (only its hash
   * is kept). Thread canvases have the deterministic id t-<board>-<thread>, no
   * key, and are created at most once (a second call returns the existing one).
   */
  create(kind: CanvasKind, title = '', threadRef?: { board: string; thread: string | number }): { id: string; editKey?: string } {
    const now = Date.now();
    const cleanTitle = String(title ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, CANVAS_LIMITS.titleChars);
    if (kind === 'thread') {
      if (!threadRef) throw new CanvasError(400, 'thread canvases need a board and thread');
      const id = threadCanvasId(threadRef.board, threadRef.thread);
      if (!id) throw new CanvasError(400, 'bad board or thread');
      this.st(
        `INSERT INTO canvases (id, kind, key_hash, title, created, updated) VALUES (?, 'thread', NULL, ?, ?, ?) ON CONFLICT(id) DO NOTHING`,
      ).run(id, cleanTitle || `/${threadRef.board}/ ${threadRef.thread}`, now, now);
      return { id };
    }
    if (kind !== 'personal') throw new CanvasError(400, 'bad kind');
    const id = `p-${crypto.randomBytes(12).toString('base64url')}`;
    const editKey = crypto.randomBytes(24).toString('base64url');
    this.st(`INSERT INTO canvases (id, kind, key_hash, title, created, updated) VALUES (?, 'personal', ?, ?, ?, ?)`).run(
      id,
      hashKey(editKey),
      cleanTitle || 'Untitled canvas',
      now,
      now,
    );
    return { id, editKey };
  }

  /** Thread canvases appear on first open; returns null for ids that aren't thread ids. */
  ensureThread(id: string): CanvasMeta | null {
    const m = THREAD_ID_RE.exec(id);
    if (!m) return null;
    const existing = this.meta(id);
    if (existing) return existing;
    this.create('thread', '', { board: m[1], thread: m[2] });
    return this.meta(id);
  }

  meta(id: string): CanvasMeta | null {
    const r = this.st('SELECT id, kind, title, visibility, locked, version, created, updated, element_count FROM canvases WHERE id = ?').get(id) as
      | { id: string; kind: CanvasKind; title: string; visibility: CanvasVisibility; locked: number; version: number; created: number; updated: number; element_count: number }
      | undefined;
    if (!r) return null;
    return {
      id: r.id,
      kind: r.kind,
      title: r.title,
      visibility: r.kind === 'thread' ? 'edit' : r.visibility,
      locked: !!r.locked,
      version: r.version,
      created: r.created,
      updated: r.updated,
      elementCount: r.element_count,
    };
  }

  /** Does `key` open this personal canvas for editing? (constant-time compare) */
  checkKey(id: string, key: string | null | undefined): boolean {
    if (!key || key.length > 200) return false;
    const r = this.st('SELECT key_hash FROM canvases WHERE id = ?').get(id) as { key_hash: string | null } | undefined;
    if (!r?.key_hash) return false;
    const a = Buffer.from(r.key_hash, 'hex');
    const b = Buffer.from(hashKey(key), 'hex');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  /** Personal: the edit key, or anyone when it's open to all. Thread: anyone. Locked: admins only. */
  canEdit(id: string, key: string | null | undefined, isAdmin: boolean): boolean {
    const m = this.meta(id);
    if (!m) return false;
    if (isAdmin) return true;
    if (m.locked) return false;
    return m.kind === 'thread' || m.visibility === 'edit' ? true : this.checkKey(id, key);
  }

  /** The owner (edit key) or an admin decides who sees and edits a personal canvas, and its name. */
  setVisibility(id: string, v: CanvasVisibility): CanvasMeta {
    if (!VISIBILITIES.includes(v)) throw new CanvasError(400, 'visibility must be link, view or edit');
    const m = this.meta(id);
    if (!m) throw new CanvasError(404, 'no such canvas');
    if (m.kind !== 'personal') throw new CanvasError(400, 'thread canvases are always open to the thread');
    this.st('UPDATE canvases SET visibility = ?, updated = ? WHERE id = ?').run(v, Date.now(), id);
    return this.meta(id)!;
  }

  setTitle(id: string, title: string): CanvasMeta {
    const m = this.meta(id);
    if (!m) throw new CanvasError(404, 'no such canvas');
    this.st('UPDATE canvases SET title = ? WHERE id = ?').run(String(title).replace(/\s+/g, ' ').trim().slice(0, CANVAS_LIMITS.titleChars), id);
    return this.meta(id)!;
  }

  /** Canvases open to everyone, most recently worked on first (thread canvases with something on them too). */
  listPublic(limit = 60): CanvasListing[] {
    const rows = this.st(
      `SELECT id, kind, title, visibility, updated, element_count FROM canvases
       WHERE element_count > 0 AND locked = 0 AND (visibility IN ('view', 'edit') OR kind = 'thread')
       ORDER BY updated DESC LIMIT ?`,
    ).all(Math.min(Math.max(limit, 1), 200)) as { id: string; kind: CanvasKind; title: string; visibility: CanvasVisibility; updated: number; element_count: number }[];
    return rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      title: r.title,
      visibility: r.kind === 'thread' ? 'edit' : r.visibility,
      updated: r.updated,
      elementCount: r.element_count,
      cover: (this.st('SELECT src FROM files WHERE canvas_id = ? ORDER BY seq LIMIT 4').all(r.id) as { src: string }[]).map((f) => f.src),
    }));
  }

  /**
   * Full state, or only what changed after canvas version `sinceSeq` (deleted
   * elements included then, so clients learn about deletions).
   */
  get(id: string, sinceSeq?: number): CanvasState | null {
    const m = this.meta(id);
    if (!m) return null;
    const partial = sinceSeq !== undefined && Number.isSafeInteger(sinceSeq) && sinceSeq >= 0 && sinceSeq <= m.version;
    const rows = (
      partial
        ? this.st('SELECT json FROM elements WHERE canvas_id = ? AND seq > ? ORDER BY z, el_id').all(id, sinceSeq!)
        : this.st('SELECT json FROM elements WHERE canvas_id = ? AND deleted = 0 ORDER BY z, el_id').all(id)
    ) as { json: string }[];
    const fileRows = (
      partial
        ? this.st('SELECT file_id, src FROM files WHERE canvas_id = ? AND seq > ?').all(id, sinceSeq!)
        : this.st('SELECT file_id, src FROM files WHERE canvas_id = ?').all(id)
    ) as { file_id: string; src: string }[];
    const files: Record<string, string> = {};
    for (const f of fileRows) files[f.file_id] = f.src;
    return { ...m, elements: rows.map((r) => JSON.parse(r.json) as Record<string, unknown>), files, partial };
  }

  /**
   * Reconcile a batch into the canvas. One version bump per batch that changed
   * anything. Throws CanvasError for whole-request problems (missing canvas,
   * no permission, too many elements in one request).
   */
  applyOps(id: string, ops: CanvasOps, canEdit: boolean): ApplyResult {
    const m = this.meta(id);
    if (!m) throw new CanvasError(404, 'no such canvas');
    if (!canEdit) throw new CanvasError(403, m.locked ? 'this canvas is locked' : 'not allowed to edit this canvas');
    const list = ops.elements == null ? [] : ops.elements;
    if (!Array.isArray(list)) throw new CanvasError(400, 'elements must be an array');
    if (list.length > CANVAS_LIMITS.elementsPerRequest) throw new CanvasError(413, `at most ${CANVAS_LIMITS.elementsPerRequest} elements per request`);

    const rejected: Rejection[] = [];
    const { ok: incomingFiles, bad: badFiles } = parseFiles(ops.files);
    rejected.push(...badFiles);

    return this.transaction(() => {
      const cur = this.meta(id)!;
      const next = cur.version + 1;
      let accepted = 0;
      let changedFiles = 0;

      // files first, so image elements in the same batch can refer to them
      const knownFiles = new Map<string, string>(
        (this.st('SELECT file_id, src FROM files WHERE canvas_id = ?').all(id) as { file_id: string; src: string }[]).map((r) => [r.file_id, r.src]),
      );
      for (const [fid, src] of incomingFiles) {
        const have = knownFiles.get(fid);
        if (have !== undefined) {
          if (have !== src) rejected.push({ id: `file:${fid}`, reason: 'file id already used for another image' });
          continue;
        }
        if (knownFiles.size >= CANVAS_LIMITS.files) {
          rejected.push({ id: `file:${fid}`, reason: `at most ${CANVAS_LIMITS.files} images per canvas` });
          continue;
        }
        this.st('INSERT INTO files (canvas_id, file_id, src, seq) VALUES (?, ?, ?, ?)').run(id, fid, src, next);
        knownFiles.set(fid, src);
        changedFiles++;
      }

      let live = (this.st('SELECT count(*) AS n FROM elements WHERE canvas_id = ? AND deleted = 0').get(id) as { n: number }).n;
      const getRow = this.st('SELECT version, version_nonce, deleted FROM elements WHERE canvas_id = ? AND el_id = ?');
      const upsert = this.st(
        `INSERT INTO elements (canvas_id, el_id, version, version_nonce, deleted, json, seq, z) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(canvas_id, el_id) DO UPDATE SET version = excluded.version, version_nonce = excluded.version_nonce,
           deleted = excluded.deleted, json = excluded.json, seq = excluded.seq, z = excluded.z`,
      );
      const seen = new Set<string>();
      for (const raw of list) {
        const s = sanitizeElement(raw);
        if (!s.ok) {
          rejected.push({ id: s.id, reason: s.reason });
          continue;
        }
        const el = s.el;
        const elId = el.id as string;
        if (seen.has(elId)) {
          rejected.push({ id: elId, reason: 'duplicate in request' });
          continue;
        }
        seen.add(elId);
        const deleted = el.isDeleted === true;
        if (el.type === 'image' && !deleted && (typeof el.fileId !== 'string' || !knownFiles.has(el.fileId))) {
          rejected.push({ id: elId, reason: 'image must refer to an openchan image (unknown fileId)' });
          continue;
        }
        const stored = getRow.get(id, elId) as { version: number; version_nonce: number; deleted: number } | undefined;
        const incoming = { version: el.version as number, nonce: el.versionNonce as number };
        if (!incomingWins(stored && { version: stored.version, nonce: stored.version_nonce }, incoming)) {
          rejected.push({ id: elId, reason: 'stale' });
          continue;
        }
        const wasLive = !!stored && !stored.deleted;
        if (!deleted && !wasLive && live >= CANVAS_LIMITS.liveElements) {
          rejected.push({ id: elId, reason: `canvas is full (${CANVAS_LIMITS.liveElements} elements)` });
          continue;
        }
        live += (deleted ? 0 : 1) - (wasLive ? 1 : 0);
        upsert.run(id, elId, incoming.version, incoming.nonce, deleted ? 1 : 0, JSON.stringify(el), next, typeof el.index === 'string' ? el.index.slice(0, 200) : null);
        accepted++;
      }

      if (!accepted && !changedFiles) return { version: cur.version, accepted, rejected };
      this.bump(id, next, live);
      this.maybeSnapshot(id, next);
      this.purgeTombstones(id);
      return { version: next, accepted, rejected };
    });
  }

  private bump(id: string, version: number, live?: number) {
    const n = live ?? (this.st('SELECT count(*) AS n FROM elements WHERE canvas_id = ? AND deleted = 0').get(id) as { n: number }).n;
    this.st('UPDATE canvases SET version = ?, updated = ?, element_count = ? WHERE id = ?').run(version, Date.now(), n, id);
  }

  private purgeTombstones(id: string) {
    const total = (this.st('SELECT count(*) AS n FROM elements WHERE canvas_id = ?').get(id) as { n: number }).n;
    const over = total - CANVAS_LIMITS.maxRows;
    if (over <= 0) return;
    this.st(
      'DELETE FROM elements WHERE canvas_id = ? AND el_id IN (SELECT el_id FROM elements WHERE canvas_id = ? AND deleted = 1 ORDER BY seq LIMIT ?)',
    ).run(id, id, over);
  }

  /* ---------------- snapshots ---------------- */

  private maybeSnapshot(id: string, version: number, force = false) {
    const r = this.st('SELECT snap_version, snap_at FROM canvases WHERE id = ?').get(id) as { snap_version: number; snap_at: number } | undefined;
    if (!r) return;
    const now = Date.now();
    const due = force || version - r.snap_version >= CANVAS_LIMITS.snapshotEvery || now - r.snap_at >= CANVAS_LIMITS.snapshotMs;
    if (!due || version === r.snap_version) return;
    this.snapshot(id, version, now);
  }

  private snapshot(id: string, version: number, now = Date.now()) {
    const els = (this.st('SELECT json FROM elements WHERE canvas_id = ? AND deleted = 0 ORDER BY z, el_id').all(id) as { json: string }[]).map((r) => r.json);
    const files = this.st('SELECT file_id, src FROM files WHERE canvas_id = ?').all(id) as { file_id: string; src: string }[];
    const json = `{"elements":[${els.join(',')}],"files":${JSON.stringify(Object.fromEntries(files.map((f) => [f.file_id, f.src])))}}`;
    this.st('INSERT INTO snapshots (canvas_id, version, at, json) VALUES (?, ?, ?, ?) ON CONFLICT(canvas_id, version) DO UPDATE SET at = excluded.at, json = excluded.json').run(
      id,
      version,
      now,
      json,
    );
    this.st('UPDATE canvases SET snap_version = ?, snap_at = ? WHERE id = ?').run(version, now, id);
    this.st(
      'DELETE FROM snapshots WHERE canvas_id = ? AND version NOT IN (SELECT version FROM snapshots WHERE canvas_id = ? ORDER BY version DESC LIMIT ?)',
    ).run(id, id, CANVAS_LIMITS.snapshotsKept);
  }

  listSnapshots(id: string): SnapshotInfo[] {
    const rows = this.st('SELECT version, at, json FROM snapshots WHERE canvas_id = ? ORDER BY version DESC').all(id) as { version: number; at: number; json: string }[];
    return rows.map((r) => ({ version: r.version, at: r.at, elementCount: (JSON.parse(r.json) as { elements: unknown[] }).elements.length }));
  }

  /* ---------------- admin ---------------- */

  setLocked(id: string, locked: boolean): CanvasMeta {
    if (!this.meta(id)) throw new CanvasError(404, 'no such canvas');
    this.st('UPDATE canvases SET locked = ?, updated = ? WHERE id = ?').run(locked ? 1 : 0, Date.now(), id);
    return this.meta(id)!;
  }

  /**
   * Rewrite the live scene to `target` (elements by id; missing ones deleted),
   * as ordinary edits with bumped versions so every open client reconciles to it.
   */
  private rewriteTo(id: string, target: Record<string, unknown>[], targetFiles?: Record<string, string>): number {
    const cur = this.meta(id)!;
    // keep a way back from whatever is being replaced
    if (cur.version > 0) this.snapshot(id, cur.version);
    const next = cur.version + 1;
    const rows = this.st('SELECT el_id, version, version_nonce, deleted, json, seq FROM elements WHERE canvas_id = ?').all(id) as unknown as ElementRow[];
    const byId = new Map(rows.map((r) => [r.el_id, r]));
    const upsert = this.st(
      `INSERT INTO elements (canvas_id, el_id, version, version_nonce, deleted, json, seq, z) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(canvas_id, el_id) DO UPDATE SET version = excluded.version, version_nonce = excluded.version_nonce,
         deleted = excluded.deleted, json = excluded.json, seq = excluded.seq, z = excluded.z`,
    );
    const wanted = new Set<string>();
    const now = Date.now();
    for (const el of target) {
      const elId = el.id as string;
      wanted.add(elId);
      const stored = byId.get(elId);
      const version = Math.max(stored?.version ?? 0, (el.version as number) ?? 0) + 1;
      const nonce = randomNonce();
      const out = { ...el, version, versionNonce: nonce, isDeleted: false, updated: now };
      upsert.run(id, elId, version, nonce, 0, JSON.stringify(out), next, typeof el.index === 'string' ? el.index : null);
    }
    for (const r of rows) {
      if (wanted.has(r.el_id) || r.deleted) continue;
      const version = r.version + 1;
      const nonce = randomNonce();
      const out: Record<string, unknown> = { ...(JSON.parse(r.json) as Record<string, unknown>), version, versionNonce: nonce, isDeleted: true, updated: now };
      upsert.run(id, r.el_id, version, nonce, 1, JSON.stringify(out), next, (out.index as string | undefined) ?? null);
    }
    if (targetFiles) {
      for (const [fid, src] of Object.entries(targetFiles)) {
        if (!isAllowedSrc(src)) continue;
        this.st('INSERT INTO files (canvas_id, file_id, src, seq) VALUES (?, ?, ?, ?) ON CONFLICT(canvas_id, file_id) DO NOTHING').run(id, fid, src, next);
      }
    }
    this.bump(id, next);
    this.purgeTombstones(id);
    return next;
  }

  clear(id: string): number {
    if (!this.meta(id)) throw new CanvasError(404, 'no such canvas');
    return this.transaction(() => this.rewriteTo(id, []));
  }

  revert(id: string, snapshotVersion: number): number {
    if (!this.meta(id)) throw new CanvasError(404, 'no such canvas');
    const row = this.st('SELECT json FROM snapshots WHERE canvas_id = ? AND version = ?').get(id, snapshotVersion) as { json: string } | undefined;
    if (!row) throw new CanvasError(404, 'no such snapshot');
    const snap = JSON.parse(row.json) as { elements: Record<string, unknown>[]; files: Record<string, string> };
    return this.transaction(() => this.rewriteTo(id, snap.elements, snap.files));
  }

  remove(id: string): boolean {
    return this.transaction(() => {
      const n = Number(this.st('DELETE FROM canvases WHERE id = ?').run(id).changes);
      this.st('DELETE FROM elements WHERE canvas_id = ?').run(id);
      this.st('DELETE FROM files WHERE canvas_id = ?').run(id);
      this.st('DELETE FROM snapshots WHERE canvas_id = ?').run(id);
      return n > 0;
    });
  }
}

export const canvasStore = new CanvasStore();
