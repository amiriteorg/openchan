import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  ModLogEntry,
  PublicBoard,
  PublicBoardCatalog,
  PublicBoardSummary,
  PublicPost,
  PublicThread,
} from '../src/types';
import { classifyWebImageMature } from '../src/lib/webCrawl';

/**
 * Public anonymous boards. Flat JSON file on disk (data/public.json), atomic
 * writes on every mutation because post volume is low and durability matters
 * more than micro-batching. No accounts, no IPs, no cookies are stored — only
 * what posters choose to publish.
 */

interface PersistedPublic {
  version: number;
  savedAt: number;
  boards: PublicBoard[];
  posts: PublicPost[];
  modLog: ModLogEntry[];
}

const MAX_BOARDS = 80;
const MAX_POSTS_PER_BOARD = 8000;
const MAX_THREADS_RETURNED = 120;
const MAX_BODY = 4000;
const MAX_IMAGE_URL = 1200;
const FLAG_THRESHOLD = 3;

export interface NewPostInput {
  name?: string;
  subject?: string;
  body?: string;
  imageUrl?: string;
  thumbUrl?: string;
  width?: number;
  height?: number;
  tripcode?: string;
  sage?: boolean;
}

export class PublicStoreError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

function dataFile(): string {
  return path.join(process.cwd(), 'data', 'public.json');
}

function cleanText(raw: unknown, max: number): string {
  return typeof raw === 'string'
    ? raw.replace(/\r\n/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, max)
    : '';
}

function validHttpUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const s = raw.trim().slice(0, MAX_IMAGE_URL);
  if (!s) return undefined;
  try {
    const u = new URL(s);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return undefined;
    return u.toString();
  } catch {
    return undefined;
  }
}

function slugify(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24);
}

function tripcodeFor(secret: string): string | undefined {
  const s = secret.trim().replace(/^#/, '');
  if (!s) return undefined;
  return crypto.createHash('sha256').update(`openchan-trip:${s}`).digest('base64url').slice(0, 10);
}

export class PublicStore {
  private boards = new Map<string, PublicBoard>();
  private posts = new Map<string, PublicPost>();
  private modLog: ModLogEntry[] = [];
  private loaded = false;

  ensureLoaded() {
    if (this.loaded) return;
    this.loaded = true;
    try {
      const file = dataFile();
      if (fs.existsSync(file)) {
        const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as PersistedPublic;
        if (raw && Array.isArray(raw.boards)) {
          for (const b of raw.boards) {
            if (b && typeof b.id === 'string') this.boards.set(b.id, b);
          }
        }
        if (raw && Array.isArray(raw.posts)) {
          for (const p of raw.posts) {
            if (p && typeof p.id === 'string' && typeof p.boardId === 'string') this.posts.set(p.id, p);
          }
        }
        if (raw && Array.isArray(raw.modLog)) this.modLog = raw.modLog.slice(-1000);
      }
    } catch {
      // Corrupt file — keep the in-memory store empty until next save.
    }
    if (this.boards.size === 0) this.seed();
  }

  private seed() {
    const now = Date.now();
    const starters: PublicBoard[] = [
      {
        id: 'general',
        title: 'General',
        blurb: 'Anything visual — share an image, start a thread, keep it civil.',
        rules: 'Be kind. No illegal content. Label 18+ posts.',
        nsfw: false,
        createdAt: now,
      },
      {
        id: 'inspiration',
        title: 'Inspiration',
        blurb: 'Moodboards, palettes, references and found design.',
        rules: 'Credit the source when you can. Keep threads on-topic.',
        nsfw: false,
        createdAt: now,
      },
    ];
    for (const b of starters) this.boards.set(b.id, b);
    this.saveNow();
  }

  private saveNow() {
    this.ensureLoaded();
    try {
      const dir = path.dirname(dataFile());
      fs.mkdirSync(dir, { recursive: true });
      const payload: PersistedPublic = {
        version: 1,
        savedAt: Date.now(),
        boards: [...this.boards.values()],
        posts: [...this.posts.values()],
        modLog: this.modLog.slice(-1000),
      };
      const file = dataFile();
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(payload));
      fs.renameSync(tmp, file);
    } catch {
      // Disk might be read-only; in-memory store still works for this session.
    }
  }

  flush() {
    if (this.loaded) this.saveNow();
  }

  listBoards(): PublicBoardSummary[] {
    this.ensureLoaded();
    const counts = new Map<string, { threads: number; posts: number; last: number }>();
    for (const p of this.posts.values()) {
      if (p.removed) continue;
      const c = counts.get(p.boardId) ?? { threads: 0, posts: 0, last: 0 };
      c.posts++;
      if (p.threadId === null) c.threads++;
      if (p.createdAt > c.last) c.last = p.createdAt;
      counts.set(p.boardId, c);
    }
    return [...this.boards.values()]
      .map((b) => {
        const c = counts.get(b.id);
        return {
          ...b,
          threadCount: c?.threads ?? 0,
          postCount: c?.posts ?? 0,
          lastActivityAt: c?.last ?? b.createdAt,
        };
      })
      .sort((a, b) => b.lastActivityAt - a.lastActivityAt);
  }

  getBoard(id: string): PublicBoard | undefined {
    this.ensureLoaded();
    return this.boards.get(id);
  }

  private visiblePost(p: PublicPost, allowMature: boolean): boolean {
    if (p.removed) return false;
    if (p.mature && !allowMature) return false;
    return true;
  }

  getCatalog(boardId: string, allowMature: boolean): PublicBoardCatalog | undefined {
    this.ensureLoaded();
    const board = this.boards.get(boardId);
    if (!board) return undefined;
    const byThread = new Map<string, PublicPost[]>();
    for (const p of this.posts.values()) {
      if (p.boardId !== boardId || p.threadId === null) continue;
      if (!this.visiblePost(p, allowMature)) continue;
      const list = byThread.get(p.threadId);
      if (list) list.push(p);
      else byThread.set(p.threadId, [p]);
    }
    const threads: PublicThread[] = [];
    for (const p of this.posts.values()) {
      if (p.boardId !== boardId || p.threadId !== null) continue;
      if (!this.visiblePost(p, allowMature)) continue;
      const replies = (byThread.get(p.id) ?? []).sort((a, b) => a.createdAt - b.createdAt);
      const imageCount = (p.imageUrl ? 1 : 0) + replies.reduce((n, r) => n + (r.imageUrl ? 1 : 0), 0);
      threads.push({
        ...p,
        replies,
        replyCount: replies.length,
        imageCount,
      });
    }
    threads.sort((a, b) => b.bumpedAt - a.bumpedAt || b.createdAt - a.createdAt);
    return {
      board: { ...board, threadCount: threads.length, postCount: threads.reduce((n, t) => n + 1 + t.replyCount, 0) },
      threads: threads.slice(0, MAX_THREADS_RETURNED),
      modLog: this.modLog
        .filter((m) => m.boardId === boardId)
        .sort((a, b) => b.createdAt - a.createdAt)
        .slice(0, 60),
    };
  }

  createBoard(input: { id?: string; title?: string; blurb?: string; rules?: string; nsfw?: boolean }): PublicBoard {
    this.ensureLoaded();
    const title = cleanText(input.title, 60);
    if (title.length < 2) throw new PublicStoreError('Board title is too short');
    let id = slugify(cleanText(input.id, 28) || title);
    if (id.length < 2) throw new PublicStoreError('Board id must have at least 2 letters or numbers');
    if (this.boards.has(id)) {
      let n = 2;
      while (this.boards.has(`${id}-${n}`)) n++;
      id = `${id}-${n}`;
    }
    if (this.boards.size >= MAX_BOARDS) throw new PublicStoreError('Board limit reached', 409);
    const board: PublicBoard = {
      id,
      title,
      blurb: cleanText(input.blurb, 180) || 'A public anonymous board.',
      rules: cleanText(input.rules, 300) || 'Be kind. No illegal content.',
      nsfw: input.nsfw === true,
      createdAt: Date.now(),
    };
    this.boards.set(id, board);
    this.saveNow();
    return board;
  }

  private pruneBoard(boardId: string) {
    const list = [...this.posts.values()]
      .filter((p) => p.boardId === boardId)
      .sort((a, b) => a.createdAt - b.createdAt);
    const overflow = list.length - MAX_POSTS_PER_BOARD;
    if (overflow <= 0) return;
    const removed = new Set<string>();
    for (const p of list) {
      if (removed.size >= overflow) break;
      if (p.threadId !== null) {
        removed.add(p.id);
        this.posts.delete(p.id);
      }
    }
    // Still over limit: drop oldest whole threads.
    if (list.length - this.posts.size <= overflow) return;
    for (const p of list) {
      if (p.threadId !== null || !this.posts.has(p.id)) continue;
      this.posts.delete(p.id);
      for (const [pid, post] of this.posts) {
        if (post.threadId === p.id) this.posts.delete(pid);
      }
      const remaining = [...this.posts.values()].filter((x) => x.boardId === boardId).length;
      if (remaining <= MAX_POSTS_PER_BOARD) break;
    }
  }

  private buildPost(
    board: PublicBoard,
    input: NewPostInput,
    threadId: string | null,
  ): PublicPost {
    const body = cleanText(input.body, MAX_BODY);
    const imageUrl = validHttpUrl(input.imageUrl);
    if (!body && !imageUrl) throw new PublicStoreError('Add a message or an image URL');
    if (input.imageUrl && !imageUrl) throw new PublicStoreError('Image URL must be http(s)');
    const subject = cleanText(input.subject, 120);
    const name = cleanText(input.name, 40);
    const now = Date.now();
    const post: PublicPost = {
      id: `p_${now.toString(36)}_${crypto.randomBytes(4).toString('hex')}`,
      boardId: board.id,
      threadId,
      name: name || undefined,
      subject: subject || undefined,
      body,
      imageUrl: imageUrl || undefined,
      thumbUrl: validHttpUrl(input.thumbUrl) || imageUrl || undefined,
      width: Number.isFinite(Number(input.width)) && Number(input.width) > 0 ? Math.min(12000, Math.round(Number(input.width))) : undefined,
      height: Number.isFinite(Number(input.height)) && Number(input.height) > 0 ? Math.min(12000, Math.round(Number(input.height))) : undefined,
      tripcode: input.tripcode ? tripcodeFor(input.tripcode) : undefined,
      createdAt: now,
      bumpedAt: now,
    };
    if (imageUrl) {
      const mature = classifyWebImageMature({
        fullUrl: imageUrl,
        pageUrl: imageUrl,
        title: subject,
        description: body,
        sourceName: board.id,
      });
      if (mature) post.mature = true;
    }
    return post;
  }

  createThread(boardId: string, input: NewPostInput): PublicThread {
    this.ensureLoaded();
    const board = this.boards.get(boardId);
    if (!board) throw new PublicStoreError('Board not found', 404);
    const post = this.buildPost(board, input, null);
    this.posts.set(post.id, post);
    this.pruneBoard(boardId);
    this.saveNow();
    return { ...post, replies: [], replyCount: 0, imageCount: post.imageUrl ? 1 : 0 };
  }

  addReply(boardId: string, threadId: string, input: NewPostInput): PublicPost {
    this.ensureLoaded();
    const board = this.boards.get(boardId);
    if (!board) throw new PublicStoreError('Board not found', 404);
    const op = this.posts.get(threadId);
    if (!op || op.boardId !== boardId || op.threadId !== null || op.removed) {
      throw new PublicStoreError('Thread not found', 404);
    }
    const replies = [...this.posts.values()].filter((p) => p.threadId === threadId);
    if (replies.length >= 500) throw new PublicStoreError('Thread is full — start a new one', 409);
    const post = this.buildPost(board, input, threadId);
    this.posts.set(post.id, post);
    if (!input.sage) op.bumpedAt = post.createdAt;
    this.pruneBoard(boardId);
    this.saveNow();
    return post;
  }

  flagPost(postId: string): PublicPost {
    this.ensureLoaded();
    const post = this.posts.get(postId);
    if (!post || post.removed) throw new PublicStoreError('Post not found', 404);
    post.flagCount = Math.min(99, (post.flagCount ?? 0) + 1);
    if (post.flagCount >= FLAG_THRESHOLD) post.collapsed = true;
    this.saveNow();
    return post;
  }

  modAction(input: {
    boardId: string;
    postId: string;
    action: 'remove' | 'restore' | 'collapse';
    reason: string;
  }): { post: PublicPost; entry: ModLogEntry } {
    this.ensureLoaded();
    const board = this.boards.get(input.boardId);
    if (!board) throw new PublicStoreError('Board not found', 404);
    const post = this.posts.get(input.postId);
    if (!post || post.boardId !== input.boardId) throw new PublicStoreError('Post not found', 404);
    const reason = cleanText(input.reason, 400);
    if (reason.length < 2) throw new PublicStoreError('A public statement of reasons is required');
    if (input.action === 'remove') {
      post.removed = true;
      post.removedReason = reason;
    } else if (input.action === 'restore') {
      post.removed = false;
      post.collapsed = false;
      delete post.removedReason;
    } else if (input.action === 'collapse') {
      post.collapsed = !post.collapsed;
    } else {
      throw new PublicStoreError('Unknown moderation action');
    }
    const entry: ModLogEntry = {
      id: `m_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`,
      boardId: input.boardId,
      threadId: post.threadId,
      postId: post.id,
      action: input.action,
      reason,
      createdAt: Date.now(),
    };
    this.modLog.push(entry);
    if (this.modLog.length > 1000) this.modLog = this.modLog.slice(-1000);
    this.saveNow();
    return { post, entry };
  }

  /** Export the entire public state (used by /api/backup.json). */
  snapshot(): PersistedPublic {
    this.ensureLoaded();
    return {
      version: 1,
      savedAt: Date.now(),
      boards: [...this.boards.values()],
      posts: [...this.posts.values()],
      modLog: this.modLog.slice(-1000),
    };
  }

  latestPostsForFeed(limit = 40): { board: PublicBoard; post: PublicPost }[] {
    this.ensureLoaded();
    const out: { board: PublicBoard; post: PublicPost }[] = [];
    const sorted = [...this.posts.values()]
      .filter((p) => !p.removed && !p.collapsed)
      .sort((a, b) => b.createdAt - a.createdAt);
    for (const post of sorted) {
      const board = this.boards.get(post.boardId);
      if (!board) continue;
      out.push({ board, post });
      if (out.length >= limit) break;
    }
    return out;
  }
}

export const publicStore = new PublicStore();

process.once('beforeExit', () => {
  try {
    publicStore.flush();
  } catch {
    // ignore
  }
});
