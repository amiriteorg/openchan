import { Suspense, useEffect, useRef, useState } from 'react';
import { Check, Lock, RotateCcw, Trash2, Unlock } from 'lucide-react';
import { CanvasEditor, canvasAdmin, canvasSettings, createCanvas, getCanvas, rememberCanvas, threadCanvasId, type CanvasImage, type CanvasVisibility } from './canvas';
import { canvasHref } from './canvas';
import type { Pin } from './api';
import { collectionsStore, href, openPost, savedStore, userStore, useStore } from './state';
import { addReplyFiles, Modal } from './pages';
import { Empty, Spinner } from './ui';

/*
 * Canvases: a full-screen Excalidraw board. Personal ones belong to whoever
 * holds the edit key (kept in this browser, and in the link you share to
 * collaborate); thread canvases are shared by everyone in the thread.
 * Pictures only ever come from openchan (saved, collections, the thread).
 */

/** Pictures to lay out on a canvas the first time it opens (handed over by whoever created it). */
const seeds = new Map<string, CanvasImage[]>();
export const pinImage = (p: Pin): CanvasImage => ({ src: p.full, w: p.w, h: p.h, title: p.title });

/** Make a personal canvas from some pictures and go to it. */
export async function openNewCanvas(title: string, pins: Pin[]): Promise<{ id: string; key: string }> {
  const c = await createCanvas(title);
  rememberCanvas(c.id, c.editKey, title);
  seeds.set(c.id, pins.slice(0, 60).map(pinImage));
  location.href = canvasHref(c.id, c.editKey);
  return { id: c.id, key: c.editKey };
}

/** Open a thread's shared canvas, laying out the thread's pictures if it's new. */
export function openThreadCanvas(board: string, thread: number, images: CanvasImage[]) {
  const id = threadCanvasId(board, thread);
  seeds.set(id, images.slice(0, 40));
  location.href = canvasHref(id);
}

type Meta = { title: string; kind: string; locked: boolean; canEdit: boolean; visibility: CanvasVisibility; isOwner: boolean };

export function CanvasPage({ id, editKey }: { id: string; editKey?: string }) {
  const user = useStore(userStore);
  const isAdmin = !!user?.admin;
  const [meta, setMeta] = useState<Meta | null>(null);
  const [sharing, setSharing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [picking, setPicking] = useState<((imgs: CanvasImage[]) => void) | null>(null);
  const thread = /^t-([a-z0-9]+)-(\d+)$/.exec(id);
  useEffect(() => {
    getCanvas(id, editKey).then(
      (c) => {
        setMeta({ title: c.title, kind: c.kind, locked: c.locked, canEdit: c.canEdit, visibility: c.visibility, isOwner: !!c.isOwner });
        if (editKey && c.kind === 'personal') rememberCanvas(id, editKey, c.title);
      },
      (e: Error) => setError(e.message),
    );
  }, [id, editKey]);
  useEffect(() => {
    document.documentElement.classList.add('on-canvas');
    return () => document.documentElement.classList.remove('on-canvas');
  }, []);
  if (error) return <Empty title={/404/.test(error) ? 'This canvas doesn’t exist.' : 'The canvas can’t be reached right now.'} />;
  if (!meta) return <Spinner />;
  const back = () => (history.length > 1 ? history.back() : (location.href = thread ? href.thread(thread[1], Number(thread[2])) : href.saved()));
  return (
    <div className="canvas-page">
      <Suspense fallback={<Spinner />}>
        <CanvasEditor
          canvasId={id}
          editKey={editKey}
          readOnly={!meta.canEdit}
          title={meta.title || (thread ? `/${thread[1]}/ thread ${thread[2]}` : 'Canvas')}
          seedPins={seeds.get(id)}
          onClose={back}
          me={user?.username}
          shareLabel={meta.kind === 'thread' ? 'Shared' : meta.visibility === 'link' ? 'Share' : meta.visibility === 'edit' ? 'Open to all' : 'Public'}
          onShare={() => setSharing(true)}
          onRequestImages={() => new Promise<CanvasImage[]>((resolve) => setPicking(() => resolve))}
          onPost={(png) => {
            if (thread) {
              // into this thread's reply box, ready to send
              addReplyFiles(thread[1], Number(thread[2]), [png]);
              location.href = href.thread(thread[1], Number(thread[2]));
              setTimeout(() => dispatchEvent(new CustomEvent('oc-reply')), 600);
            } else {
              location.href = href.boards();
              setTimeout(() => openPost({ pins: [], files: [png], subject: meta.title.slice(0, 100) }), 50);
            }
          }}
        />
      </Suspense>
      {sharing && (
        <SharePanel id={id} editKey={editKey} meta={meta} onChange={(m) => setMeta({ ...meta, ...m })} onClose={() => setSharing(false)}>
          {isAdmin && <CanvasAdminBar id={id} locked={meta.locked} onChange={(locked) => setMeta({ ...meta, locked })} />}
        </SharePanel>
      )}
      {picking && (
        <PicturePicker
          onDone={(imgs) => {
            picking(imgs);
            setPicking(null);
          }}
        />
      )}
    </div>
  );
}

/** Admins on a thread canvas: lock it, roll it back, or clear it. */
function CanvasAdminBar({ id, locked, onChange }: { id: string; locked: boolean; onChange: (locked: boolean) => void }) {
  const [msg, setMsg] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>, done: string) => {
    try {
      await fn();
      setMsg(done);
    } catch (e) {
      setMsg((e as Error).message);
    }
  };
  return (
    <div className="canvas-admin">
      {locked ? (
        <button className="btn small" onClick={() => void run(() => canvasAdmin(id, 'unlock').then(() => onChange(false)), 'Unlocked')}>
          <Unlock size={13} /> Unlock
        </button>
      ) : (
        <button className="btn small" onClick={() => void run(() => canvasAdmin(id, 'lock').then(() => onChange(true)), 'Locked')}>
          <Lock size={13} /> Lock
        </button>
      )}
      <button
        className="btn small"
        onClick={() =>
          void run(async () => {
            const snaps = (await canvasAdmin(id, 'snapshots')) as { snapshots?: { version: number }[] };
            const prev = snaps.snapshots?.[1] ?? snaps.snapshots?.[0];
            if (!prev) throw new Error('No earlier version');
            await canvasAdmin(id, 'revert', prev.version);
            location.reload();
          }, 'Rolled back')
        }
      >
        <RotateCcw size={13} /> Roll back
      </button>
      <button className="btn small danger" onClick={() => confirm('Clear everything on this canvas?') && void run(() => canvasAdmin(id, 'clear').then(() => location.reload()), 'Cleared')}>
        <Trash2 size={13} /> Clear
      </button>
      {msg && <span className="small">{msg}</span>}
    </div>
  );
}

/** Pick pictures from Saved and your collections (the only places a canvas takes pictures from, besides links). */
export function PicturePicker({ onDone }: { onDone: (imgs: CanvasImage[]) => void }) {
  const saved = useStore(savedStore);
  const collections = useStore(collectionsStore);
  const [from, setFrom] = useState<string>('saved');
  const [picked, setPicked] = useState<Map<string, Pin>>(new Map());
  const list = from === 'saved' ? saved : (collections.find((c) => c.id === from)?.pins ?? []);
  const doneRef = useRef(false);
  const finish = (imgs: CanvasImage[]) => {
    if (doneRef.current) return;
    doneRef.current = true;
    onDone(imgs);
  };
  return (
    <Modal title="Add pictures" onClose={() => finish([])}>
      <div className="chips scroll picker-from">
        <button className={`chip${from === 'saved' ? ' on' : ''}`} onClick={() => setFrom('saved')}>
          Saved · {saved.length}
        </button>
        {collections.map((c) => (
          <button key={c.id} className={`chip${from === c.id ? ' on' : ''}`} onClick={() => setFrom(c.id)}>
            {c.name} · {c.pins.length}
          </button>
        ))}
      </div>
      {list.length === 0 ? (
        <p className="dim pad">Nothing here yet. Save pictures from the feed, then add them.</p>
      ) : (
        <div className="picker-grid">
          {list.map((p) => {
            const on = picked.has(p.id);
            return (
              <button
                key={p.id}
                className={`picker-item${on ? ' on' : ''}`}
                aria-pressed={on}
                onClick={() => {
                  const next = new Map(picked);
                  if (on) next.delete(p.id);
                  else next.set(p.id, p);
                  setPicked(next);
                }}
              >
                <img src={p.thumb} alt={p.title} loading="lazy" />
                {on && (
                  <span className="picker-check">
                    <Check size={14} />
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}
      <div className="row picker-foot">
        <span className="dim small">Paste or drop an openchan picture link onto the canvas to add it too.</span>
        <button className="btn primary" disabled={!picked.size} onClick={() => finish([...picked.values()].map(pinImage))}>
          Add {picked.size || ''}
        </button>
      </div>
    </Modal>
  );
}

const VIS: [CanvasVisibility, string, string][] = [
  ['link', 'Private', 'Only people you send the edit link to can draw. Anyone with the plain link can look.'],
  ['view', 'Anyone can view', 'Listed in Canvases. Only people with the edit link can draw.'],
  ['edit', 'Anyone can edit', 'Listed in Canvases. Anyone can add, arrange and draw.'],
];

/** Who sees and edits this canvas, its name, and the links to hand out. */
function SharePanel({
  id,
  editKey,
  meta,
  onChange,
  onClose,
  children,
}: {
  id: string;
  editKey?: string;
  meta: Meta;
  onChange: (m: Partial<Meta>) => void;
  onClose: () => void;
  /** admins: moderation controls */
  children?: React.ReactNode;
}) {
  const [title, setTitle] = useState(meta.title);
  const [copied, setCopied] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const owner = meta.isOwner && meta.kind === 'personal';
  const viewLink = `${location.origin}${canvasHref(id)}`;
  const editLink = editKey ? `${location.origin}${canvasHref(id, editKey)}` : null;
  const copy = async (what: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(what);
      setTimeout(() => setCopied(null), 1500);
    } catch {
      setErr('Couldn’t copy: select the link and copy it.');
    }
  };
  const save = async (s: { visibility?: CanvasVisibility; title?: string }) => {
    try {
      const m = await canvasSettings(id, editKey, s);
      onChange({ visibility: m.visibility, title: m.title });
      if (s.title !== undefined && editKey) rememberCanvas(id, editKey, m.title);
      setErr(null);
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  return (
    <Modal title={meta.kind === 'thread' ? 'Thread canvas' : 'Share canvas'} onClose={onClose}>
      <div className="share">
        {meta.kind === 'thread' ? (
          <p className="sub">Everyone in the thread can arrange, draw and write here. Moderators can lock it or roll it back.</p>
        ) : owner ? (
          <>
            <form
              className="row"
              onSubmit={(e) => {
                e.preventDefault();
                void save({ title });
              }}
            >
              <input className="field grow" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} placeholder="Name this canvas" aria-label="Canvas name" />
              <button className="btn" disabled={title.trim() === meta.title}>
                Rename
              </button>
            </form>
            <div className="vis" role="radiogroup" aria-label="Who can see and edit">
              {VIS.map(([v, label, hint]) => (
                <button key={v} type="button" role="radio" aria-checked={meta.visibility === v} className={`vis-opt${meta.visibility === v ? ' on' : ''}`} onClick={() => void save({ visibility: v })}>
                  <span className="vis-dot" aria-hidden="true" />
                  <span>
                    <strong>{label}</strong>
                    <span className="dim">{hint}</span>
                  </span>
                </button>
              ))}
            </div>
          </>
        ) : (
          <p className="sub">{meta.visibility === 'edit' ? 'Open to everyone: anyone can add and draw.' : 'You can look; the owner decides who draws.'}</p>
        )}
        <div className="share-links">
          <button className="btn" onClick={() => void copy('view', viewLink)}>
            {copied === 'view' ? 'Copied' : 'Copy link'}
          </button>
          {owner && editLink && meta.visibility !== 'edit' && (
            <button className="btn" onClick={() => void copy('edit', editLink)} title="Whoever has this link can draw on the canvas">
              {copied === 'edit' ? 'Copied' : 'Copy edit link'}
            </button>
          )}
        </div>
        {owner && meta.visibility !== 'edit' && <p className="fine">The edit link lets anyone who has it draw here. Send it only to people you want to make this with.</p>}
        {err && <p className="err">{err}</p>}
        {children && (
          <div className="share-mod">
            <span className="small strong">Moderate</span>
            {children}
          </div>
        )}
      </div>
    </Modal>
  );
}
