import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { ArrowLeft, ImagePlus, Lock, MessageSquare, Pin as PinIcon, Plus, X } from 'lucide-react';
import {
  allCatalogs,
  boards as loadBoards,
  catalog,
  fileThumb,
  isImage,
  postPins,
  search,
  submitPost,
  thread as loadThread,
  type Board,
  type ChanPost,
  type Pin,
} from './api';
import { href, matureStore, savedStore, timeAgo, userStore, useStore } from './state';
import { Empty, Masonry, pinAspect, Sentinel, Spinner, Tile, useLightbox } from './ui';

/* ================================ Feed ================================ */

const TOPICS = ['Art', 'Architecture', 'Photography', 'Design', 'Fashion', 'Film', 'Nature', 'Space', 'Street', 'Interiors', 'Vintage', 'Dark'];
const HOME_TOPIC = TOPICS[Math.floor(Math.random() * TOPICS.length)];

export function Feed({ q }: { q?: string }) {
  const mature = useStore(matureStore);
  const [pins, setPins] = useState<Pin[]>([]);
  const [page, setPage] = useState(1);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const query = q || HOME_TOPIC;
  const gen = useRef(0);

  // board posts can arrive twice (catalog + search): key them by thread
  const keyOf = (p: Pin) => (p.thread ? `t:${p.thread.board}:${p.thread.id}` : p.id);
  const addPins = (more: Pin[]) =>
    setPins((cur) => {
      const seen = new Set(cur.map(keyOf));
      return [...cur, ...more.filter((p) => !seen.has(keyOf(p)) && (seen.add(keyOf(p)), true))];
    });

  useEffect(() => {
    const g = ++gen.current;
    setPins([]);
    setPage(1);
    setDone(false);
    setError(null);
    setBusy(true);
    const chan = q ? Promise.resolve<Pin[]>([]) : allCatalogs().then((ts) => ts.flatMap((t) => postPins(t).slice(0, 1)));
    Promise.all([chan, search(query, 1, mature)])
      .then(([c, s]) => {
        if (g !== gen.current) return;
        // board posts lead the home feed, then the open web
        addPins([...c.slice(0, 12), ...s]);
        if (!s.length) setDone(true);
      })
      .catch(() => g === gen.current && setError('The feed is unreachable right now.'))
      .finally(() => g === gen.current && setBusy(false));
  }, [query, q, mature]);

  const more = useCallback(() => {
    if (busy || done || page >= 8) return;
    const g = gen.current;
    const next = page + 1;
    setBusy(true);
    search(query, next, mature)
      .then((s) => {
        if (g !== gen.current) return;
        if (!s.length) setDone(true);
        addPins(s);
        setPage(next);
      })
      .catch(() => setDone(true))
      .finally(() => g === gen.current && setBusy(false));
  }, [busy, done, page, query, mature]);

  const { open, view } = useLightbox(pins);
  return (
    <>
      <div className="chips scroll">
        <a className={`chip${!q ? ' on' : ''}`} href={href.feed()}>
          For you
        </a>
        {TOPICS.map((t) => (
          <a key={t} className={`chip${q === t ? ' on' : ''}`} href={href.feed(t)}>
            {t}
          </a>
        ))}
      </div>
      {q && !TOPICS.includes(q) && <h1 className="title">{q}</h1>}
      {error && <Empty title={error} />}
      {!busy && !error && pins.length === 0 && <Empty title="Nothing found." />}
      <Masonry items={pins} aspect={pinAspect} render={(p, i) => <Tile key={p.id} pin={p} index={i} onOpen={() => open(i)} />} />
      {busy && <Spinner />}
      <Sentinel onHit={more} active={!busy && !done && pins.length > 0} />
      {view}
    </>
  );
}

/* =============================== Boards =============================== */

export function Boards({ board }: { board?: string }) {
  const [list, setList] = useState<Board[]>([]);
  const [threads, setThreads] = useState<ChanPost[] | null>(null);
  const [composing, setComposing] = useState(false);
  useEffect(() => void loadBoards().then(setList), []);
  const load = useCallback(() => {
    setThreads(null);
    (board ? catalog(board) : allCatalogs()).then(setThreads);
  }, [board]);
  useEffect(load, [load]);
  const current = list.find((b) => b._id === board);

  return (
    <>
      <div className="chips scroll">
        <a className={`chip${!board ? ' on' : ''}`} href={href.boards()}>
          All
        </a>
        {list.map((b) => (
          <a key={b._id} className={`chip${board === b._id ? ' on' : ''}`} href={href.boards(b._id)} title={b.settings.description}>
            /{b._id}/ <span className="dim">{b.settings.name}</span>
          </a>
        ))}
      </div>
      <div className="head">
        <div>
          <h1 className="title">{current ? `/${current._id}/ ${current.settings.name}` : 'All boards'}</h1>
          <p className="sub">{current?.settings.description ?? 'Every thread, newest activity first.'}</p>
        </div>
        {board && (
          <button className="btn primary" onClick={() => setComposing(true)}>
            <Plus size={16} /> New thread
          </button>
        )}
      </div>
      {threads === null && <Spinner />}
      {threads?.length === 0 && (
        <Empty title="No threads yet.">
          {board ? (
            <button className="btn primary" onClick={() => setComposing(true)}>
              <Plus size={16} /> Start one
            </button>
          ) : (
            <p className="sub">Pick a board above to start a thread.</p>
          )}
        </Empty>
      )}
      {threads && threads.length > 0 && (
        <Masonry
          items={threads}
          min={240}
          aspect={(t) => {
            const g = t.files[0]?.geometry;
            return g?.width && g?.height ? g.width / g.height : 1.4;
          }}
          render={(t) => <ThreadCard key={`${t.board}-${t.postId}`} t={t} showBoard={!board} />}
        />
      )}
      {composing && board && (
        <Modal onClose={() => setComposing(false)} title={`New thread on /${board}/`}>
          <Composer
            board={board}
            newThread
            onPosted={(id) => {
              setComposing(false);
              location.hash = href.thread(board, id);
            }}
          />
        </Modal>
      )}
    </>
  );
}

function ThreadCard({ t, showBoard }: { t: ChanPost; showBoard: boolean }) {
  const f = t.files[0];
  const title = t.subject || t.nomarkup?.split('\n')[0] || `No. ${t.postId}`;
  const g = f?.geometry;
  return (
    <a className="card" href={href.thread(t.board, t.postId)}>
      {f ? (
        <div className="card-img" style={{ aspectRatio: String(g?.width && g?.height ? Math.min(2.4, Math.max(0.5, g.width / g.height)) : 1) }}>
          <img src={fileThumb(f)} alt="" loading="lazy" decoding="async" />
        </div>
      ) : (
        <div className="card-text">{title}</div>
      )}
      <div className="card-body">
        {f && <p className="card-title">{title}</p>}
        {t.subject && t.nomarkup && <p className="card-snip">{t.nomarkup}</p>}
        <p className="meta">
          {!!t.sticky && <PinIcon size={12} />}
          {!!t.locked && <Lock size={12} />}
          {showBoard && <span className="tag">/{t.board}/</span>}
          <span>
            <MessageSquare size={12} /> {t.replyposts ?? 0}
          </span>
          <span>{timeAgo(t.bumped ?? t.date)}</span>
        </p>
      </div>
    </a>
  );
}

/* =============================== Thread =============================== */

export function Thread({ board, id }: { board: string; id: number }) {
  const [op, setOp] = useState<ChanPost | null>(null);
  const [missing, setMissing] = useState(false);
  const refresh = useCallback(
    () =>
      loadThread(board, id)
        .then((t) => (setOp(t), t))
        .catch(() => (setMissing(true), null)),
    [board, id],
  );
  useEffect(() => {
    setOp(null);
    setMissing(false);
    void refresh();
    const iv = setInterval(() => document.visibilityState === 'visible' && void refresh(), 20000);
    return () => clearInterval(iv);
  }, [refresh]);

  const posts = useMemo(() => (op ? [op, ...(op.replies ?? [])] : []), [op]);
  const pins = useMemo(() => posts.flatMap(postPins), [posts]);
  const { open, view } = useLightbox(pins);

  if (missing) return <Empty title="This thread is gone."><a className="btn" href={href.boards(board)}>Back to /{board}/</a></Empty>;
  if (!op) return <Spinner />;

  let pinIndex = 0;
  return (
    <div className="thread">
      <a className="back" href={href.boards(board)}>
        <ArrowLeft size={15} /> /{board}/
      </a>
      <h1 className="title">{op.subject || `Thread No. ${op.postId}`}</h1>
      {posts.map((p) => {
        const start = pinIndex;
        pinIndex += p.files.length;
        return <Post key={p.postId} p={p} isOp={p === op} onImage={(i) => open(start + i)} />;
      })}
      {op.locked ? (
        <p className="sub center">
          <Lock size={14} /> Locked — no new replies.
        </p>
      ) : (
        <div className="reply-box">
          <Composer
            board={board}
            thread={id}
            onPosted={async (pid) => {
              for (let i = 0; i < 6; i++) {
                const t = await refresh();
                if (t && (t.postId === pid || t.replies?.some((r) => r.postId === pid))) break;
                await new Promise((r) => setTimeout(r, 700));
              }
              requestAnimationFrame(() => document.getElementById(`p${pid}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }));
            }}
          />
        </div>
      )}
      <p className="fine">
        <a href={`/${board}/thread/${id}.html`}>Classic view</a> · report and moderation tools live there.
      </p>
      {view}
    </div>
  );
}

function Post({ p, isOp, onImage }: { p: ChanPost; isOp: boolean; onImage: (i: number) => void }) {
  return (
    <article id={`p${p.postId}`} className={`post${isOp ? ' op' : ''}`}>
      <header className="post-head">
        <span className="name">
          {p.name || 'Anonymous'}
          {p.tripcode && <span className="trip">{p.tripcode}</span>}
          {p.capcode && <span className="cap">{p.capcode}</span>}
        </span>
        <span className="dim">No. {p.postId}</span>
        <span className="dim">{timeAgo(p.date)}</span>
      </header>
      {p.files.length > 0 && (
        <div className={`files n${Math.min(p.files.length, 4)}`}>
          {p.files.map((f, i) => {
            // a lone image is shown large: use the original when it's light enough
            const big = p.files.length === 1 && isImage(f) && !f.spoiler && (f.size ?? Infinity) < 3_000_000;
            const g = f.geometry;
            return (
              <button key={f.hash + i} className="file" onClick={() => onImage(i)} aria-label={f.originalFilename || 'image'}>
                <img
                  src={big ? `/file/${f.filename}` : fileThumb(f)}
                  width={big ? g?.width : undefined}
                  height={big ? g?.height : undefined}
                  alt=""
                  loading="lazy"
                  decoding="async"
                />
              </button>
            );
          })}
        </div>
      )}
      {p.message && (
        <div
          className="msg"
          // jschan renders and sanitizes post markup server-side
          dangerouslySetInnerHTML={{ __html: p.message }}
          onClick={(e) => {
            const a = (e.target as HTMLElement).closest('a.quote') as HTMLAnchorElement | null;
            const m = a?.getAttribute('href')?.match(/#(\d+)$/);
            if (a && m && document.getElementById(`p${m[1]}`)) {
              e.preventDefault();
              document.getElementById(`p${m[1]}`)!.scrollIntoView({ behavior: 'smooth', block: 'center' });
            }
          }}
        />
      )}
    </article>
  );
}

/* ============================== Composer ============================== */

function postPassword() {
  let pw = localStorage.getItem('oc.pp');
  if (!pw) {
    pw = Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('');
    localStorage.setItem('oc.pp', pw);
  }
  return pw;
}

function Composer({
  board,
  thread,
  newThread,
  onPosted,
}: {
  board: string;
  thread?: number;
  newThread?: boolean;
  onPosted: (postId: number) => void;
}) {
  const [message, setMessage] = useState('');
  const [subject, setSubject] = useState('');
  const [name, setName] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<{ message: string; link?: string } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const previews = useMemo(() => files.map((f) => URL.createObjectURL(f)), [files]);
  useEffect(() => () => previews.forEach(URL.revokeObjectURL), [previews]);

  async function send(e: FormEvent) {
    e.preventDefault();
    if (!message.trim() && !files.length) return;
    setSending(true);
    setError(null);
    const form = new FormData();
    form.set('thread', thread ? String(thread) : '');
    form.set('name', name);
    form.set('subject', subject);
    form.set('message', message);
    form.set('postpassword', postPassword());
    files.forEach((f) => form.append('file', f));
    try {
      const r = await submitPost(board, form);
      if (r.ok && r.postId) {
        setMessage('');
        setSubject('');
        setFiles([]);
        onPosted(r.postId);
      } else {
        setError({ message: r.message || 'Post failed', link: r.link });
      }
    } catch {
      setError({ message: 'Network error — try again.' });
    } finally {
      setSending(false);
    }
  }

  return (
    <form className="composer" onSubmit={send}>
      {newThread && <input className="field" placeholder="Subject" value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={100} />}
      <textarea
        className="field"
        placeholder={newThread ? 'What is this about?' : 'Reply…'}
        value={message}
        onChange={(e) => setMessage(e.target.value)}
        rows={newThread ? 5 : 3}
        onKeyDown={(e) => (e.metaKey || e.ctrlKey) && e.key === 'Enter' && (e.currentTarget.form as HTMLFormElement).requestSubmit()}
      />
      {previews.length > 0 && (
        <div className="previews">
          {previews.map((u, i) => (
            <div key={u} className="preview">
              <img src={u} alt="" />
              <button type="button" className="icon" onClick={() => setFiles(files.filter((_, k) => k !== i))} aria-label="Remove">
                <X size={13} />
              </button>
            </div>
          ))}
        </div>
      )}
      {error && (
        <p className="err">
          {error.message}{' '}
          {error.link && (
            <a href={thread ? `/${board}/thread/${thread}.html` : `/${board}/index.html`}>Post from the classic form</a>
          )}
        </p>
      )}
      <div className="composer-row">
        <button type="button" className="btn" onClick={() => fileRef.current?.click()}>
          <ImagePlus size={16} /> Image
        </button>
        <input
          ref={fileRef}
          type="file"
          accept="image/*,video/*"
          multiple
          hidden
          onChange={(e) => setFiles([...files, ...Array.from(e.target.files ?? [])].slice(0, 4))}
        />
        <input className="field name" placeholder="Name (optional)" value={name} onChange={(e) => setName(e.target.value)} maxLength={50} />
        <button className="btn primary" disabled={sending || (!message.trim() && !files.length)}>
          {sending ? 'Posting…' : newThread ? 'Post thread' : 'Reply'}
        </button>
      </div>
    </form>
  );
}

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    addEventListener('keydown', k);
    return () => removeEventListener('keydown', k);
  }, [onClose]);
  return (
    <div className="modal-bg" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-label={title}>
        <div className="modal-head">
          <strong>{title}</strong>
          <button className="icon" onClick={onClose} aria-label="Close">
            <X size={18} />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

/* ================================ Saved ================================ */

export function Saved() {
  const saved = useStore(savedStore);
  const user = useStore(userStore);
  const { open, view } = useLightbox(saved);
  return (
    <>
      <div className="head">
        <div>
          <h1 className="title">Saved</h1>
          <p className="sub">{saved.length ? `${saved.length} image${saved.length === 1 ? '' : 's'} · ` : ''}
            {user ? `synced to @${user.username}` : <>kept on this device · <a className="u" href={href.account()}>sign in to sync</a></>}</p>
        </div>
      </div>
      {saved.length === 0 ? (
        <Empty title="Nothing saved yet.">
          <p className="sub">Tap the bookmark on any image.</p>
        </Empty>
      ) : (
        <Masonry items={saved} aspect={pinAspect} render={(p, i) => <Tile key={p.id} pin={p} index={i} onOpen={() => open(i)} />} />
      )}
      {view}
    </>
  );
}
