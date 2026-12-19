import { useEffect, useState } from 'react';
import { boards } from './api';
import { href } from './state';
import { Empty, Spinner } from './ui';

/*
 * The public moderation log: every takedown from the feed and every
 * moderation action on the boards, newest first. What happened, where, when
 * and why — never who asked or who acted.
 */

interface PublicTakedown {
  at: number;
  what: string;
  from: string;
  reason: string;
  note?: string;
  removed: number;
  undone: number | null;
}
interface BoardLog {
  date: string;
  board: string;
  actions: string[];
  message?: string;
  posts: number[];
}
type Entry = { at: number; kind: 'takedown'; t: PublicTakedown } | { at: number; kind: 'board'; b: BoardLog };

const REASONS: Record<string, string> = {
  copyright: 'Copyright',
  illegal: 'Illegal content',
  privacy: 'Privacy',
  consent: 'Posted without consent',
  spam: 'Spam',
  other: 'Other',
};

async function boardLogs(): Promise<BoardLog[]> {
  const list = await boards().catch(() => []);
  const days = await Promise.all(
    list.map(async (b) => {
      const dates = await fetch(`/${b._id}/logs.json`).then((r) => (r.ok ? r.json() : []), () => []);
      // the last three days with activity per board
      return (dates as { date: { year: number; month: number; day: number } }[]).slice(0, 3).map((d) => ({ board: b._id, d: d.date }));
    }),
  );
  const pad = (x: number) => String(x).padStart(2, '0');
  const entries = await Promise.all(
    days.flat().map(({ board, d }) =>
      fetch(`/${board}/logs/${pad(d.month)}-${pad(d.day)}-${d.year}.json`).then(
        (r) => (r.ok ? r.json() : []),
        () => [],
      ),
    ),
  );
  return (entries.flat() as { date: string; board: string; actions?: string[]; message?: string; postLinks?: { postId: number }[] }[]).map((e) => ({
    date: e.date,
    board: e.board,
    actions: e.actions ?? [],
    message: e.message,
    posts: (e.postLinks ?? []).map((p) => p.postId),
  }));
}

export function ModLog() {
  const [entries, setEntries] = useState<Entry[] | null>(null);
  useEffect(() => {
    let live = true;
    Promise.all([
      fetch('/api/public/takedowns').then((r) => (r.ok ? r.json() : { takedowns: [] }), () => ({ takedowns: [] })),
      boardLogs(),
    ]).then(([t, b]) => {
      if (!live) return;
      const all: Entry[] = [
        ...(t.takedowns as PublicTakedown[]).map((x) => ({ at: x.at, kind: 'takedown' as const, t: x })),
        ...b.map((x) => ({ at: Date.parse(x.date), kind: 'board' as const, b: x })),
      ];
      setEntries(all.sort((a, c) => c.at - a.at));
    });
    return () => {
      live = false;
    };
  }, []);
  return (
    <div className="modlog">
      <div className="head">
        <div>
          <h1 className="title">Moderation log</h1>
          <p className="sub">Everything removed from openchan, and why. Removals are rare and public; nothing is hidden for being political, unpleasant or unpopular.</p>
        </div>
      </div>
      {entries === null ? (
        <Spinner />
      ) : entries.length === 0 ? (
        <Empty title="Nothing has been removed." />
      ) : (
        <ol className="log-list">
          {entries.map((e, i) => (
            <li key={i}>
              <time dateTime={new Date(e.at).toISOString()}>{new Date(e.at).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })}</time>
              {e.kind === 'takedown' ? (
                <span>
                  <strong>{REASONS[e.t.reason] ?? e.t.reason}</strong> · {e.t.what === 'one picture' ? 'one picture' : 'every picture'} from <bdi>{e.t.from || 'a source'}</bdi>
                  {e.t.removed > 1 ? ` (${e.t.removed.toLocaleString()})` : ''}
                  {e.t.note && <span className="dim"> · {e.t.note}</span>}
                  {e.t.undone && <span className="dim"> · reversed {new Date(e.t.undone).toLocaleDateString()}</span>}
                </span>
              ) : (
                <span>
                  <strong>{e.b.actions.join(', ') || 'Moderated'}</strong> · {e.b.posts.length === 1 ? `post ${e.b.posts[0]}` : `${e.b.posts.length} posts`} on{' '}
                  <a href={href.boards(e.b.board)}>/{e.b.board}/</a>
                  {e.b.message && <span className="dim"> · {e.b.message}</span>}
                </span>
              )}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
