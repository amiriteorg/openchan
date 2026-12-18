import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  ArrowLeft,
  ArrowUpRight,
  Flag,
  Globe,
  MessageSquare,
  Plus,
  RefreshCw,
  Rss,
  ShieldAlert,
  Wrench,
  X,
} from 'lucide-react';
import type {
  ModLogEntry,
  PublicBoard,
  PublicBoardCatalog,
  PublicBoardSummary,
  PublicPost,
  PublicThread,
} from '../types';
import { RatingToggle } from '../components/Rating';
import { Spinner } from '../components/primitives';
import {
  createPublicBoard,
  createPublicThread,
  fetchPublicBoard,
  fetchPublicBoards,
  flagPublicPost,
  modPublicPost,
  replyPublicThread,
  type PublicPostInput,
} from '../lib/api';
import { apiUrl } from '../lib/apiBase';
import { proxiedUrl } from '../lib/image';
import { navigate, publicHash } from '../lib/router';
import { useWorkspace } from '../lib/store';
import { useUI } from '../lib/ui-context';
import { cx, relTime } from '../lib/utils';

/* ------------------------------------------------------------------ */
/* Image + post building blocks                                        */
/* ------------------------------------------------------------------ */

function WebImage({ url, compact = false }: { url?: string; compact?: boolean }) {
  const [failed, setFailed] = useState(false);
  if (!url) return null;
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      className={cx(
        'block shrink-0 overflow-hidden rounded-xl border border-ink/[0.08] bg-ink/[0.04]',
        compact ? 'h-20 w-20' : 'w-full sm:w-[260px]',
      )}
      title="Open image source"
    >
      {failed ? (
        <span
          className={cx(
            'flex items-center justify-center font-mono text-[10px] text-ink/35',
            compact ? 'h-20 w-20' : 'h-40 w-full sm:h-48',
          )}
        >
          image unavailable
        </span>
      ) : (
        <img
          src={proxiedUrl(url, { any: true, w: compact ? 240 : 720 })}
          alt=""
          loading="lazy"
          draggable={false}
          onError={() => setFailed(true)}
          className={cx(
            'w-full object-cover',
            compact ? 'h-20 w-20' : 'max-h-[420px] sm:max-h-[360px]',
          )}
        />
      )}
    </a>
  );
}

function PostMeta({ post, board }: { post: PublicPost; board: PublicBoard }) {
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-ink/40">
      <span className="font-medium text-[#d9532a]">#{board.id}</span>
      <span className="font-medium text-ink/70">{post.name || 'Anonymous'}</span>
      {post.tripcode && (
        <span className="rounded bg-ink/[0.06] px-1.5 py-0.5 font-mono text-[10px] text-ink/55">
          !!{post.tripcode}
        </span>
      )}
      {post.mature && (
        <span className="rounded-full border border-amber-500/35 bg-amber-400/15 px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-[0.08em] text-amber-800">
          18+
        </span>
      )}
      <span>{relTime(post.createdAt)}</span>
    </div>
  );
}

function PostActions({
  boardId,
  post,
  onChanged,
  onReply,
  showReply,
}: {
  boardId: string;
  post: PublicPost;
  onChanged: () => void;
  onReply?: () => void;
  showReply?: boolean;
}) {
  const ui = useUI();
  const [modOpen, setModOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);

  const flag = async () => {
    try {
      const updated = await flagPublicPost(post.id);
      ui.toast(
        updated.collapsed
          ? `Flagged ${updated.flagCount ?? 0}× — post auto-collapsed`
          : `Flagged (${updated.flagCount ?? 1})`,
        { tone: 'success' },
      );
      onChanged();
    } catch (err) {
      ui.toast(err instanceof Error ? err.message : 'Could not flag', { tone: 'error' });
    }
  };

  const runMod = async (action: 'remove' | 'restore' | 'collapse') => {
    if (reason.trim().length < 2) {
      ui.toast('Write a public reason first', { tone: 'error' });
      return;
    }
    setBusy(true);
    try {
      const attempt = async () => {
        let key = sessionStorage.getItem('openchan.modKey') || undefined;
        try {
          return await modPublicPost({ boardId, postId: post.id, action, reason }, key);
        } catch (err) {
          if (err instanceof Error && /key/i.test(err.message)) {
            key = window.prompt('Moderator key') || undefined;
            if (!key) throw err;
            sessionStorage.setItem('openchan.modKey', key);
            return await modPublicPost({ boardId, postId: post.id, action, reason }, key);
          }
          throw err;
        }
      };
      await attempt();
      ui.toast(
        action === 'remove'
          ? 'Removed — reason posted to the mod log'
          : action === 'restore'
            ? 'Restored'
            : 'Collapse toggled',
        { tone: 'success' },
      );
      setReason('');
      setModOpen(false);
      onChanged();
    } catch (err) {
      ui.toast(err instanceof Error ? err.message : 'Moderation failed', { tone: 'error' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-2 space-y-2">
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={() => void flag()}
          className="inline-flex h-7 items-center gap-1 rounded-full border border-ink/10 px-2.5 text-[11px] font-medium text-ink/50 transition hover:border-ink/25 hover:text-ink"
        >
          <Flag className="h-3 w-3" />
          Flag{post.flagCount ? ` · ${post.flagCount}` : ''}
        </button>
        {onReply && (
          <button
            type="button"
            onClick={onReply}
            className="inline-flex h-7 items-center gap-1 rounded-full border border-ink/10 px-2.5 text-[11px] font-medium text-ink/50 transition hover:border-ink/25 hover:text-ink"
          >
            <MessageSquare className="h-3 w-3" />
            {showReply ? 'Close reply' : 'Reply'}
          </button>
        )}
        <button
          type="button"
          onClick={() => setModOpen((v) => !v)}
          className="inline-flex h-7 items-center gap-1 rounded-full border border-ink/10 px-2.5 text-[11px] font-medium text-ink/40 transition hover:border-ink/25 hover:text-ink"
        >
          <Wrench className="h-3 w-3" />
          Moderate
        </button>
      </div>
      {modOpen && (
        <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-ink/[0.08] bg-ink/[0.025] p-2">
          <input
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Statement of reasons (public)"
            className="h-8 min-w-[160px] flex-1 rounded-lg border border-ink/10 bg-white px-2.5 text-xs text-ink outline-none focus:border-[#ff5a2c]/60"
          />
          {post.removed ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => void runMod('restore')}
              className="h-8 rounded-lg bg-[#141311] px-3 text-xs font-semibold text-[#f6f4ef] disabled:opacity-40"
            >
              Restore
            </button>
          ) : (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={() => void runMod('remove')}
                className="h-8 rounded-lg bg-[#141311] px-3 text-xs font-semibold text-[#f6f4ef] disabled:opacity-40"
              >
                Remove
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void runMod('collapse')}
                className="h-8 rounded-lg border border-ink/15 px-3 text-xs font-medium text-ink/70 disabled:opacity-40"
              >
                {post.collapsed ? 'Uncollapse' : 'Collapse'}
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Forms                                                               */
/* ------------------------------------------------------------------ */

function NewBoardForm({ onCreated, onCancel }: { onCreated: (id: string) => void; onCancel: () => void }) {
  const ui = useUI();
  const [title, setTitle] = useState('');
  const [id, setId] = useState('');
  const [blurb, setBlurb] = useState('');
  const [rules, setRules] = useState('');
  const [nsfw, setNsfw] = useState(false);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    setBusy(true);
    try {
      const board = await createPublicBoard({
        id: id.trim() || undefined,
        title: title.trim(),
        blurb: blurb.trim() || undefined,
        rules: rules.trim() || undefined,
        nsfw,
      });
      ui.toast(`Board #${board.id} created`, { tone: 'success' });
      onCreated(board.id);
    } catch (err) {
      ui.toast(err instanceof Error ? err.message : 'Could not create board', { tone: 'error' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      onSubmit={(e) => void submit(e)}
      className="mt-4 animate-pop space-y-3 rounded-2xl border border-ink/10 bg-[#fdfcf9] p-4"
    >
      <div className="flex items-center justify-between">
        <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-ink/40">
          New public board
        </p>
        <button type="button" onClick={onCancel} aria-label="Close" className="text-ink/40 hover:text-ink">
          <X className="h-4 w-4" />
        </button>
      </div>
      <div className="grid gap-2.5 sm:grid-cols-2">
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Title (e.g. Film Photography)"
          className="h-10 rounded-xl border border-ink/10 bg-white px-3 text-sm outline-none focus:border-[#ff5a2c]/60"
        />
        <input
          value={id}
          onChange={(e) => setId(e.target.value.replace(/[^a-zA-Z0-9-]/g, '').toLowerCase())}
          placeholder="Slug (optional — e.g. photo)"
          className="h-10 rounded-xl border border-ink/10 bg-white px-3 font-mono text-sm outline-none focus:border-[#ff5a2c]/60"
        />
        <input
          value={blurb}
          onChange={(e) => setBlurb(e.target.value)}
          placeholder="Short description"
          className="h-10 rounded-xl border border-ink/10 bg-white px-3 text-sm outline-none focus:border-[#ff5a2c]/60 sm:col-span-2"
        />
        <input
          value={rules}
          onChange={(e) => setRules(e.target.value)}
          placeholder="Board rules"
          className="h-10 rounded-xl border border-ink/10 bg-white px-3 text-sm outline-none focus:border-[#ff5a2c]/60 sm:col-span-2"
        />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <label className="inline-flex items-center gap-2 text-xs text-ink/60">
          <input
            type="checkbox"
            checked={nsfw}
            onChange={(e) => setNsfw(e.target.checked)}
            className="h-4 w-4 accent-[#ff5a2c]"
          />
          18+ board (hidden while 18+ mode is off)
        </label>
        <button
          type="submit"
          disabled={busy || !title.trim()}
          className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[#ff5a2c] px-4 text-sm font-semibold text-[#180b05] transition hover:bg-[#ff6f45] disabled:opacity-40"
        >
          {busy && <Spinner className="h-3.5 w-3.5" />}
          Create board
        </button>
      </div>
    </form>
  );
}

function PostForm({
  mode,
  busy,
  onSubmit,
  onCancel,
  compact,
}: {
  mode: 'thread' | 'reply';
  busy: boolean;
  onSubmit: (input: PublicPostInput) => Promise<void>;
  onCancel?: () => void;
  compact?: boolean;
}) {
  const [name, setName] = useState('');
  const [tripcode, setTripcode] = useState('');
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [imageUrl, setImageUrl] = useState('');
  const [sage, setSage] = useState(false);
  const [preview, setPreview] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!body.trim() && !imageUrl.trim()) return;
    await onSubmit({
      name: name.trim() || undefined,
      tripcode: tripcode.trim() || undefined,
      subject: mode === 'thread' ? subject.trim() || undefined : undefined,
      body: body.trim(),
      imageUrl: imageUrl.trim() || undefined,
      sage: mode === 'reply' ? sage : undefined,
    });
    setName('');
    setTripcode('');
    setSubject('');
    setBody('');
    setImageUrl('');
    setSage(false);
    setPreview(false);
  };

  return (
    <form
      onSubmit={(e) => void submit(e)}
      className={cx(
        'space-y-2.5 rounded-2xl border border-ink/10 bg-[#fdfcf9] p-3.5',
        compact && 'rounded-xl p-3',
      )}
    >
      <div className="grid gap-2 sm:grid-cols-[1fr_1fr_1.3fr]">
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Name (optional)"
          maxLength={40}
          className="h-9 rounded-xl border border-ink/10 bg-white px-3 text-xs outline-none focus:border-[#ff5a2c]/60"
        />
        <input
          value={tripcode}
          onChange={(e) => setTripcode(e.target.value)}
          placeholder="Tripcode secret (optional)"
          type="password"
          autoComplete="off"
          className="h-9 rounded-xl border border-ink/10 bg-white px-3 text-xs outline-none focus:border-[#ff5a2c]/60"
        />
        {mode === 'thread' && (
          <input
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
            placeholder="Subject"
            maxLength={120}
            className="h-9 rounded-xl border border-ink/10 bg-white px-3 text-xs outline-none focus:border-[#ff5a2c]/60"
          />
        )}
      </div>
      <textarea
        value={body}
        onChange={(e) => setBody(e.target.value)}
        placeholder={mode === 'thread' ? 'Start a thread…' : 'Reply to this thread…'}
        rows={compact ? 2 : 3}
        maxLength={4000}
        className="w-full resize-y rounded-xl border border-ink/10 bg-white px-3 py-2 text-sm leading-relaxed outline-none focus:border-[#ff5a2c]/60"
      />
      <div className="flex flex-wrap items-center gap-2">
        <input
          value={imageUrl}
          onChange={(e) => {
            setImageUrl(e.target.value);
            setPreview(false);
          }}
          placeholder="Image URL (https://…)"
          className="h-9 min-w-[180px] flex-1 rounded-xl border border-ink/10 bg-white px-3 text-xs outline-none focus:border-[#ff5a2c]/60"
        />
        {imageUrl.trim().startsWith('http') && (
          <button
            type="button"
            onClick={() => setPreview((v) => !v)}
            className="h-9 rounded-xl border border-ink/10 px-3 text-xs font-medium text-ink/55 hover:border-ink/25 hover:text-ink"
          >
            {preview ? 'Hide preview' : 'Preview'}
          </button>
        )}
        {mode === 'reply' && (
          <label className="inline-flex items-center gap-1.5 text-[11px] text-ink/50">
            <input
              type="checkbox"
              checked={sage}
              onChange={(e) => setSage(e.target.checked)}
              className="h-3.5 w-3.5 accent-[#ff5a2c]"
            />
            Sage (don’t bump)
          </label>
        )}
        <button
          type="submit"
          disabled={busy || (!body.trim() && !imageUrl.trim())}
          className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[#141311] px-4 text-xs font-semibold text-[#f6f4ef] transition hover:bg-[#24221f] disabled:opacity-40"
        >
          {busy && <Spinner className="h-3.5 w-3.5" />}
          {mode === 'thread' ? 'Post thread' : 'Post reply'}
        </button>
        {onCancel && (
          <button
            type="button"
            onClick={onCancel}
            className="h-9 rounded-xl px-2.5 text-xs font-medium text-ink/45 hover:text-ink"
          >
            Cancel
          </button>
        )}
      </div>
      {preview && imageUrl.trim().startsWith('http') && (
        <div className="overflow-hidden rounded-xl border border-ink/[0.08]">
          <img
            src={proxiedUrl(imageUrl.trim(), { any: true, w: 720 })}
            alt=""
            className="max-h-56 w-auto object-contain"
          />
        </div>
      )}
    </form>
  );
}

/* ------------------------------------------------------------------ */
/* Thread view                                                         */
/* ------------------------------------------------------------------ */

function ThreadCard({
  board,
  thread,
  focus,
  onChanged,
}: {
  board: PublicBoard;
  thread: PublicThread;
  focus?: boolean;
  onChanged: () => void;
}) {
  const ui = useUI();
  const [showReply, setShowReply] = useState(!!focus);
  const [busy, setBusy] = useState(false);
  const [showAllReplies, setShowAllReplies] = useState(!!focus || thread.replyCount <= 3);

  const reply = async (input: PublicPostInput) => {
    setBusy(true);
    try {
      await replyPublicThread(board.id, thread.id, input);
      ui.toast('Reply posted', { tone: 'success' });
      setShowReply(false);
      onChanged();
    } catch (err) {
      ui.toast(err instanceof Error ? err.message : 'Could not reply', { tone: 'error' });
    } finally {
      setBusy(false);
    }
  };

  const replies = showAllReplies ? thread.replies : thread.replies.slice(0, 3);

  return (
    <article
      className={cx(
        'rounded-2xl border bg-[#fdfcf9] p-3.5 sm:p-4',
        focus ? 'border-[#ff5a2c]/40 shadow-[0_0_0_3px_rgba(255,90,44,0.07)]' : 'border-ink/[0.08]',
        thread.collapsed && 'opacity-60',
      )}
    >
      <div className="flex flex-col gap-3.5 sm:flex-row">
        <WebImage url={thread.imageUrl} />
        <div className="min-w-0 flex-1">
          <PostMeta post={thread} board={board} />
          {thread.subject && (
            <h3 className="mt-1 font-serif text-[24px] leading-tight text-[#141311]">
              {thread.subject}
            </h3>
          )}
          {thread.body && (
            <p className="mt-1.5 whitespace-pre-wrap break-words text-sm leading-relaxed text-ink/70">
              {thread.body}
            </p>
          )}
          {thread.collapsed && (
            <p className="mt-1 text-[11px] font-medium text-amber-700">
              Auto-collapsed after {thread.flagCount ?? 3} flags — still visible, just quiet.
            </p>
          )}
          <PostActions
            boardId={board.id}
            post={thread}
            onChanged={onChanged}
            onReply={() => setShowReply((v) => !v)}
            showReply={showReply}
          />
        </div>
      </div>

      {showReply && (
        <div className="mt-3">
          <PostForm mode="reply" busy={busy} onSubmit={reply} compact onCancel={() => setShowReply(false)} />
        </div>
      )}

      {thread.replies.length > 0 && (
        <div className="mt-3.5 space-y-2 border-t border-ink/[0.06] pt-3">
          {replies.map((r) => (
            <div key={r.id} className="flex gap-3 rounded-xl bg-ink/[0.022] p-2.5">
              {r.imageUrl && <WebImage url={r.imageUrl} compact />}
              <div className="min-w-0 flex-1">
                <PostMeta post={r} board={board} />
                {r.body && (
                  <p className="mt-1 whitespace-pre-wrap break-words text-[13px] leading-relaxed text-ink/70">
                    {r.body}
                  </p>
                )}
                <PostActions boardId={board.id} post={r} onChanged={onChanged} />
              </div>
            </div>
          ))}
          {thread.replyCount > replies.length && (
            <button
              type="button"
              onClick={() => setShowAllReplies(true)}
              className="text-xs font-medium text-[#d9532a] hover:underline"
            >
              Show all {thread.replyCount} replies
            </button>
          )}
        </div>
      )}
      {thread.replyCount > 0 && (
        <p className="mt-2 font-mono text-[10px] uppercase tracking-[0.12em] text-ink/30">
          {thread.replyCount} {thread.replyCount === 1 ? 'reply' : 'replies'}
          {thread.imageCount > 1 ? ` · ${thread.imageCount} images` : ''}
        </p>
      )}
    </article>
  );
}

function ModLog({ entries }: { entries: ModLogEntry[] }) {
  if (!entries.length) return null;
  return (
    <section className="mt-8 rounded-2xl border border-ink/[0.07] bg-ink/[0.02] p-4">
      <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-ink/35">
        Public mod log
      </p>
      <ul className="mt-2.5 space-y-2">
        {entries.map((m) => (
          <li key={m.id} className="text-xs leading-relaxed text-ink/55">
            <span
              className={cx(
                'mr-1.5 rounded-full px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-[0.08em]',
                m.action === 'remove'
                  ? 'bg-red-500/10 text-red-700'
                  : m.action === 'restore'
                    ? 'bg-emerald-500/10 text-emerald-700'
                    : 'bg-amber-500/10 text-amber-700',
              )}
            >
              {m.action}
            </span>
            <span className="font-mono text-[10px] text-ink/35">{m.postId.slice(0, 12)}</span> ·{' '}
            {m.reason}
            <span className="ml-1.5 text-ink/30">{relTime(m.createdAt)}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Page                                                                */
/* ------------------------------------------------------------------ */

export function PublicPage({ boardId, threadId }: { boardId?: string; threadId?: string }) {
  const workspace = useWorkspace();
  const ui = useUI();
  const mature = !!workspace.state.settings.matureEnabled;

  const [boards, setBoards] = useState<PublicBoardSummary[] | null>(null);
  const [catalog, setCatalog] = useState<PublicBoardCatalog | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const [newBoardOpen, setNewBoardOpen] = useState(false);
  const [newThreadOpen, setNewThreadOpen] = useState(false);
  const [posting, setPosting] = useState(false);

  useEffect(() => {
    if (boardId) return;
    let alive = true;
    setLoading(true);
    fetchPublicBoards()
      .then((list) => {
        if (!alive) return;
        setBoards(list);
        setError(null);
      })
      .catch((err: unknown) => {
        if (alive) setError(err instanceof Error ? err.message : 'Could not load boards');
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [boardId, nonce]);

  useEffect(() => {
    if (!boardId) {
      setCatalog(null);
      return;
    }
    let alive = true;
    setLoading(true);
    setError(null);
    fetchPublicBoard(boardId, mature)
      .then((data) => {
        if (!alive) return;
        setCatalog(data);
      })
      .catch((err: unknown) => {
        if (alive) {
          setCatalog(null);
          setError(err instanceof Error ? err.message : 'Could not load board');
        }
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [boardId, mature, nonce]);

  const refresh = useCallback(() => setNonce((n) => n + 1), []);

  const openBoard = catalog?.board;
  const gated = !!openBoard?.nsfw && !mature;

  const visibleThreads = useMemo(() => {
    if (!catalog) return [];
    if (threadId) return catalog.threads.filter((t) => t.id === threadId);
    return catalog.threads;
  }, [catalog, threadId]);

  const submitThread = async (input: PublicPostInput) => {
    if (!boardId) return;
    setPosting(true);
    try {
      await createPublicThread(boardId, input);
      ui.toast('Thread posted', { tone: 'success' });
      setNewThreadOpen(false);
      refresh();
    } catch (err) {
      ui.toast(err instanceof Error ? err.message : 'Could not post thread', { tone: 'error' });
    } finally {
      setPosting(false);
    }
  };

  /* -------------------------- catalog home -------------------------- */
  if (!boardId) {
    return (
      <div className="mx-auto max-w-[1280px] px-5 pb-24 pt-9 sm:px-8">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="font-mono text-[11px] font-medium uppercase tracking-[0.2em] text-[#dd5426]">
              Public boards · anonymous by default
            </p>
            <h1 className="mt-2 font-serif text-[46px] leading-[0.95] tracking-[-0.02em] text-[#141311] sm:text-[58px]">
              Say it with an <em className="italic">image.</em>
            </h1>
            <p className="mt-3 max-w-[560px] text-sm leading-relaxed text-ink/50">
              Read-heavy, no accounts, no IP logs. Every removal carries a public statement of
              reasons in the board’s mod log.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <RatingToggle variant="chip" />
            <button
              type="button"
              onClick={() => setNewBoardOpen((v) => !v)}
              className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[#141311] px-4 text-sm font-semibold text-[#f6f4ef] transition hover:bg-[#24221f]"
            >
              <Plus className="h-4 w-4" />
              New board
            </button>
          </div>
        </div>

        {newBoardOpen && (
          <NewBoardForm
            onCreated={(id) => {
              setNewBoardOpen(false);
              navigate(publicHash(id));
            }}
            onCancel={() => setNewBoardOpen(false)}
          />
        )}

        {loading && !boards ? (
          <div className="flex items-center justify-center gap-2 py-20 text-sm text-ink/40">
            <Spinner className="h-4 w-4" /> Loading boards…
          </div>
        ) : error ? (
          <div className="mt-8 rounded-2xl border border-ink/10 bg-ink/[0.02] p-8 text-center text-sm text-ink/55">
            {error}
          </div>
        ) : (
          <div className="mt-8 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {(boards ?? []).map((b) => {
              const hidden = b.nsfw && !mature;
              return (
                <button
                  key={b.id}
                  type="button"
                  onClick={() => navigate(publicHash(b.id))}
                  className="group flex min-h-[168px] flex-col rounded-2xl border border-ink/[0.08] bg-[#fdfcf9] p-4 text-left transition hover:-translate-y-0.5 hover:border-ink/20 hover:shadow-[0_18px_40px_-24px_rgba(20,19,17,0.28)]"
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 font-mono text-[11px] text-[#d9532a]">
                      <Globe className="h-3.5 w-3.5" />#{b.id}
                    </span>
                    <span className="flex items-center gap-1.5">
                      {b.nsfw && (
                        <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/35 bg-amber-400/15 px-2 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-[0.08em] text-amber-800">
                          <ShieldAlert className="h-2.5 w-2.5" />18+
                        </span>
                      )}
                      <ArrowUpRight className="h-4 w-4 text-ink/30 transition group-hover:text-ink" />
                    </span>
                  </div>
                  <h2 className="mt-2 font-serif text-[28px] leading-none text-[#141311]">
                    {b.title}
                  </h2>
                  <p className="mt-2 line-clamp-2 text-[13px] leading-relaxed text-ink/50">
                    {hidden ? '18+ board — enable 18+ mode to view.' : b.blurb}
                  </p>
                  <p className="mt-auto pt-3 font-mono text-[10px] uppercase tracking-[0.1em] text-ink/30">
                    {b.threadCount} threads · {b.postCount} posts · {relTime(b.lastActivityAt)}
                  </p>
                </button>
              );
            })}
          </div>
        )}

        <div className="mt-8 flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-ink/[0.07] pt-5 text-xs text-ink/45">
          <a className="inline-flex items-center gap-1.5 hover:text-ink" href={apiUrl('/api/public/feed.xml')} target="_blank" rel="noreferrer">
            <Rss className="h-3.5 w-3.5" /> RSS feed
          </a>
          <a className="hover:text-ink" href={apiUrl('/api/public/boards')} target="_blank" rel="noreferrer">
            JSON API
          </a>
          <a className="hover:text-ink" href={apiUrl('/api/backup.json')}>
            Download backup snapshot
          </a>
          <span className="text-ink/30">No accounts · no IP logs · public mod log</span>
        </div>
      </div>
    );
  }

  /* --------------------------- board view --------------------------- */
  return (
    <div className="mx-auto max-w-[1100px] px-5 pb-24 pt-7 sm:px-8">
      <button
        type="button"
        onClick={() => navigate('#/public')}
        className="inline-flex items-center gap-1.5 text-xs font-medium text-ink/45 transition hover:text-ink"
      >
        <ArrowLeft className="h-3.5 w-3.5" /> All public boards
      </button>

      {loading && !openBoard ? (
        <div className="flex items-center justify-center gap-2 py-20 text-sm text-ink/40">
          <Spinner className="h-4 w-4" /> Loading board…
        </div>
      ) : error || !openBoard ? (
        <div className="mt-6 rounded-2xl border border-ink/10 bg-ink/[0.02] p-8 text-center">
          <p className="font-serif text-3xl text-[#141311]">Board not found</p>
          <p className="mt-1 text-sm text-ink/45">{error ?? 'Try another board from the list.'}</p>
        </div>
      ) : (
        <>
          <div className="mt-4 flex flex-wrap items-start justify-between gap-4 border-b border-ink/[0.07] pb-5">
            <div className="min-w-0">
              <p className="inline-flex items-center gap-1.5 font-mono text-[11px] text-[#d9532a]">
                <Globe className="h-3.5 w-3.5" />#{openBoard.id}
              </p>
              <h1 className="mt-1 font-serif text-[38px] leading-none tracking-[-0.01em] text-[#141311] sm:text-[46px]">
                {openBoard.title}
              </h1>
              <p className="mt-2 max-w-[560px] text-sm leading-relaxed text-ink/50">
                {openBoard.blurb}
              </p>
              <p className="mt-1.5 text-xs text-ink/40">
                <span className="font-medium text-ink/55">Rules:</span> {openBoard.rules}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <RatingToggle variant="chip" />
              <a
                href={apiUrl(`/api/public/board/${encodeURIComponent(openBoard.id)}/feed.xml`)}
                target="_blank"
                rel="noreferrer"
                title="RSS feed"
                className="flex h-9 w-9 items-center justify-center rounded-xl border border-ink/10 text-ink/50 transition hover:border-ink/25 hover:text-ink"
              >
                <Rss className="h-4 w-4" />
              </a>
              <button
                type="button"
                onClick={refresh}
                title="Refresh board"
                className="flex h-9 w-9 items-center justify-center rounded-xl border border-ink/10 text-ink/50 transition hover:border-ink/25 hover:text-ink"
              >
                <RefreshCw className={cx('h-4 w-4', loading && 'animate-spin')} />
              </button>
              <button
                type="button"
                onClick={() => setNewThreadOpen((v) => !v)}
                className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[#141311] px-4 text-sm font-semibold text-[#f6f4ef] transition hover:bg-[#24221f]"
              >
                <Plus className="h-4 w-4" />
                New thread
              </button>
            </div>
          </div>

          {threadId && (
            <button
              type="button"
              onClick={() => navigate(publicHash(boardId))}
              className="mt-4 inline-flex items-center gap-1.5 text-xs font-medium text-ink/45 hover:text-ink"
            >
              <ArrowLeft className="h-3.5 w-3.5" /> Back to all threads
            </button>
          )}

          {gated ? (
            <div className="mt-6 flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-amber-400/30 bg-amber-400/[0.08] p-6">
              <div>
                <p className="font-serif text-2xl text-[#141311]">This board is 18+</p>
                <p className="mt-1 text-sm text-ink/55">
                  Turn on 18+ mode to see its threads.
                </p>
              </div>
              <RatingToggle variant="chip" />
            </div>
          ) : (
            <>
              {newThreadOpen && (
                <div className="mt-4">
                  <PostForm
                    mode="thread"
                    busy={posting}
                    onSubmit={submitThread}
                    onCancel={() => setNewThreadOpen(false)}
                  />
                </div>
              )}

              {loading && visibleThreads.length === 0 ? (
                <div className="flex items-center justify-center gap-2 py-16 text-sm text-ink/40">
                  <Spinner className="h-4 w-4" /> Loading threads…
                </div>
              ) : visibleThreads.length === 0 ? (
                <div className="mt-6 flex flex-col items-center rounded-2xl border border-dashed border-ink/12 px-6 py-16 text-center">
                  <p className="font-serif text-3xl text-[#141311]">
                    {threadId ? 'Thread not found' : 'No threads yet'}
                  </p>
                  <p className="mt-1.5 max-w-sm text-sm text-ink/45">
                    {threadId
                      ? 'It may have been removed. Check the public mod log below.'
                      : 'Start the first one — an image and a line are enough.'}
                  </p>
                </div>
              ) : (
                <div className="mt-5 space-y-4">
                  {visibleThreads.map((t) => (
                    <ThreadCard
                      key={t.id}
                      board={openBoard}
                      thread={t}
                      focus={t.id === threadId}
                      onChanged={refresh}
                    />
                  ))}
                </div>
              )}

              <ModLog entries={catalog?.modLog ?? []} />

              <div className="mt-6 flex flex-wrap items-center gap-x-4 gap-y-2 text-[11px] text-ink/35">
                <a
                  className="hover:text-ink"
                  href={apiUrl(`/api/public/board/${encodeURIComponent(openBoard.id)}`)}
                  target="_blank"
                  rel="noreferrer"
                >
                  Board JSON
                </a>
                <a
                  className="hover:text-ink"
                  href={apiUrl(`/api/public/board/${encodeURIComponent(openBoard.id)}/feed.xml`)}
                  target="_blank"
                  rel="noreferrer"
                >
                  RSS
                </a>
                <span>Anonymous · no IP logs · statements of reasons are public</span>
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}
