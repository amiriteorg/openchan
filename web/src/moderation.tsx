import { useCallback, useEffect, useState } from 'react';
import { Ban, Check, EyeOff, Lock, MoreHorizontal, Pin as PinIcon, Trash2, Unlock } from 'lucide-react';
import { adminCall } from './admin';
import { href, timeAgo } from './state';
import { Empty, Spinner } from './ui';

/*
 * Board moderation through the gate's jschan bridge: the reports queue and the
 * newest posts, with one-tap actions. Every action carries a public reason,
 * which jschan writes to the board's public log (and our Moderation log page).
 */

export interface ModPost {
  board: string;
  postId: number;
  thread: number | null;
  subject: string | null;
  message: string | null;
  name: string;
  date: string;
  files: { thumb: string | null; file: string; spoiler: boolean; type: string }[];
  reports: { id: string; reason: string; date: string; global: boolean }[];
  locked?: boolean;
  sticky?: number;
  replies?: number;
  ipHash?: string;
}

export type ModAction = 'delete' | 'delete_file' | 'spoiler' | 'ban' | 'global_ban' | 'dismiss' | 'sticky' | 'unsticky' | 'lock' | 'unlock';

export function modAction(board: string, postIds: number[], action: ModAction, reason?: string, banDays?: number) {
  return adminCall<{ ok: boolean; message: string }>('/auth/admin/action', {
    board,
    postIds,
    action,
    reason: reason?.slice(0, 100) || undefined,
    banDays,
    logMessage: reason?.slice(0, 100) || undefined,
  });
}

export function Moderation() {
  const [view, setView] = useState<'reports' | 'recent'>('reports');
  const [posts, setPosts] = useState<ModPost[] | null>(null);
  const [page, setPage] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    setError(null);
    return adminCall<{ posts: ModPost[] }>(`/auth/admin/${view}?page=${page}`).then(
      (d) => setPosts(d.posts),
      (e: Error) => setError(e.message),
    );
  }, [view, page]);
  useEffect(() => {
    setPosts(null);
    void load();
    const iv = setInterval(() => document.visibilityState === 'visible' && void load(), 20_000);
    return () => clearInterval(iv);
  }, [load]);
  // acted on: leave the list at once (the next refresh confirms)
  const drop = (p: ModPost) => setPosts((cur) => cur?.filter((x) => !(x.board === p.board && x.postId === p.postId)) ?? null);
  return (
    <>
      <div className="row wrap">
        <div className="seg-mini" role="radiogroup" aria-label="Queue">
          <button role="radio" aria-checked={view === 'reports'} className={view === 'reports' ? 'on' : ''} onClick={() => (setView('reports'), setPage(1))}>
            Reports
          </button>
          <button role="radio" aria-checked={view === 'recent'} className={view === 'recent' ? 'on' : ''} onClick={() => (setView('recent'), setPage(1))}>
            Newest posts
          </button>
        </div>
        <span className="dim small">Reasons you give are public, in the board’s log.</span>
      </div>
      {error && <p className="err">{error}</p>}
      {!posts ? (
        <Spinner />
      ) : posts.length === 0 ? (
        <Empty title={view === 'reports' ? 'No open reports.' : 'No posts yet.'} />
      ) : (
        <ul className="mod-list">
          {posts.map((p) => (
            <ModCard key={`${p.board}:${p.postId}`} p={p} onDone={(action) => (action === 'sticky' || action === 'lock' || action === 'unlock' || action === 'unsticky' ? void load() : drop(p))} />
          ))}
        </ul>
      )}
      {posts && posts.length >= 20 && (
        <div className="row">
          {page > 1 && (
            <button className="btn" onClick={() => setPage(page - 1)}>
              Newer
            </button>
          )}
          <button className="btn" onClick={() => setPage(page + 1)}>
            Older
          </button>
        </div>
      )}
    </>
  );
}

function ModCard({ p, onDone }: { p: ModPost; onDone: (a: ModAction) => void }) {
  const threadId = p.thread ?? p.postId;
  return (
    <li className="mod-card">
      {p.files.length > 0 && (
      <div className="mod-files">
        {p.files.slice(0, 3).map((f, i) => (
          <a key={i} href={f.file} target="_blank" rel="noreferrer">
            {f.thumb ? <img src={f.thumb} alt="" loading="lazy" className={f.spoiler ? 'spoilered' : ''} /> : <span className="file-ph">{f.type.split('/')[1] ?? 'file'}</span>}
          </a>
        ))}
      </div>
      )}
      <div className="mod-body">
        <p className="mod-meta">
          <a href={`${href.thread(p.board, threadId)}`}>
            /{p.board}/ {p.thread ? `reply ${p.postId}` : `thread ${p.postId}`}
          </a>
          <span className="dim"> · {timeAgo(p.date)} · {p.name}</span>
          {p.ipHash && <span className="dim mono" title="Pseudonymous poster id (same poster, same id)"> · {p.ipHash.slice(0, 8)}</span>}
          {p.locked && <span className="tag">locked</span>}
          {!!p.sticky && <span className="tag">pinned</span>}
        </p>
        {p.subject && <strong>{p.subject}</strong>}
        {p.message && <p className="mod-msg">{p.message}</p>}
        {p.reports.length > 0 && (
          <p className="mod-reports">
            {p.reports.map((r) => (
              <span key={r.id} className="report">
                {r.global ? 'site' : 'board'}: {r.reason || 'no reason'}
              </span>
            ))}
          </p>
        )}
        <ModActions post={p} onDone={onDone} />
      </div>
    </li>
  );
}

/** The action row: quick buttons, a public reason, and the rarer actions behind "More". */
export function ModActions({ post, onDone, compact }: { post: Pick<ModPost, 'board' | 'postId' | 'thread' | 'reports' | 'locked' | 'sticky' | 'files'>; onDone: (a: ModAction) => void; compact?: boolean }) {
  const [reason, setReason] = useState('');
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState<ModAction | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const isOp = post.thread === null;
  const run = async (a: ModAction, days?: number) => {
    setBusy(a);
    setMsg(null);
    try {
      const r = await modAction(post.board, [post.postId], a, reason.trim() || defaultReason(a), days);
      setMsg({ ok: true, text: r.message || 'Done' });
      onDone(a);
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(null);
    }
  };
  const b = (a: ModAction, label: string, icon: React.ReactNode, cls = 'btn small', days?: number) => (
    <button className={cls} disabled={!!busy} onClick={() => void run(a, days)}>
      {icon} {busy === a ? '…' : label}
    </button>
  );
  return (
    <div className={`mod-actions${compact ? ' compact' : ''}`}>
      <input className="field small" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={100} placeholder="Public reason (optional)" aria-label="Public reason" />
      <div className="row wrap">
        {post.reports.length > 0 && b('dismiss', 'Dismiss', <Check size={13} />)}
        {b('delete', 'Delete', <Trash2 size={13} />, 'btn small danger')}
        {b('ban', 'Delete + ban 7 days', <Ban size={13} />, 'btn small', 7)}
        <button className="btn small ghost" onClick={() => setMore(!more)} aria-expanded={more} aria-label="More actions">
          <MoreHorizontal size={14} />
        </button>
      </div>
      {more && (
        <div className="row wrap">
          {post.files.length > 0 && b('spoiler', 'Spoiler images', <EyeOff size={13} />)}
          {post.files.length > 0 && b('delete_file', 'Delete images only', <Trash2 size={13} />)}
          {b('ban', 'Ban 30 days', <Ban size={13} />, 'btn small', 30)}
          {b('global_ban', 'Ban site-wide', <Ban size={13} />, 'btn small', 30)}
          {isOp && (post.locked ? b('unlock', 'Unlock', <Unlock size={13} />) : b('lock', 'Lock thread', <Lock size={13} />))}
          {isOp && (post.sticky ? b('unsticky', 'Unpin', <PinIcon size={13} />) : b('sticky', 'Pin thread', <PinIcon size={13} />))}
        </div>
      )}
      {msg && <p className={msg.ok ? 'small dim' : 'err small'}>{msg.text}</p>}
    </div>
  );
}

const defaultReason = (a: ModAction) =>
  a === 'ban' || a === 'global_ban' ? 'Rule violation' : a === 'delete' || a === 'delete_file' ? 'Removed by moderator' : undefined;

/** In a thread, for admins: a small "…" on each post that opens the action row. */
export function PostModMenu({ post, onDone }: { post: Pick<ModPost, 'board' | 'postId' | 'thread' | 'locked' | 'sticky' | 'files'>; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className="icon ghost mod-toggle" onClick={() => setOpen(!open)} aria-expanded={open} aria-label="Moderate this post" title="Moderate">
        <MoreHorizontal size={15} />
      </button>
      {open && (
        <div className="mod-inline">
          <ModActions post={{ ...post, reports: [] }} compact onDone={() => (setOpen(false), onDone())} />
        </div>
      )}
    </>
  );
}

const REPORT_REASONS = ['Spam', 'Illegal content', 'Harassment', 'Personal information', 'Off-topic'];

/** Everyone: report a post. It goes to the moderators' queue; the gate files it and limits it per network. */
export function PostReportMenu({ board, postId }: { board: string; postId: number }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [state, setState] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <>
      <button className="icon ghost mod-toggle" onClick={() => setOpen(!open)} aria-expanded={open} aria-label="Report this post" title="Report">
        <MoreHorizontal size={15} />
      </button>
      {open && (
        <div className="mod-inline report-form">
          {state?.ok ? (
            <p className="small dim">{state.text}</p>
          ) : (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!reason.trim()) return;
                setBusy(true);
                try {
                  const res = await fetch('/auth/report', {
                    method: 'POST',
                    credentials: 'same-origin',
                    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
                    body: JSON.stringify({ board, postId, reason: reason.trim() }),
                  });
                  const d = (await res.json().catch(() => ({}))) as { message?: string; error?: string };
                  setState(res.ok ? { ok: true, text: d.message || 'Reported.' } : { ok: false, text: d.error || 'The report didn’t go through.' });
                } catch {
                  setState({ ok: false, text: 'Network error. Try again.' });
                } finally {
                  setBusy(false);
                }
              }}
            >
              <span className="small strong">Report this post</span>
              <div className="chips wrap">
                {REPORT_REASONS.map((r) => (
                  <button type="button" key={r} className={`chip${reason === r ? ' on' : ''}`} onClick={() => setReason(r)}>
                    {r}
                  </button>
                ))}
              </div>
              <div className="row">
                <input className="field small grow" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={100} placeholder="Or say what’s wrong" aria-label="Reason" />
                <button className="btn small primary" disabled={busy || !reason.trim()}>
                  {busy ? 'Sending…' : 'Report'}
                </button>
              </div>
              {state && !state.ok && <p className="err small">{state.text}</p>}
              <p className="fine">Reports go to the moderators. Removals and their reasons are public in the moderation log.</p>
            </form>
          )}
        </div>
      )}
    </>
  );
}
