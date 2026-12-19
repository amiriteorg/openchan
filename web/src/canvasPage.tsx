import { Suspense, useEffect, useRef, useState } from 'react';
import { Check, Lock, RotateCcw, Trash2, Unlock } from 'lucide-react';
import { CanvasEditor, canvasAdmin, createCanvas, getCanvas, rememberCanvas, threadCanvasId, type CanvasImage } from './canvas';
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

export function CanvasPage({ id, editKey }: { id: string; editKey?: string }) {
  const isAdmin = !!useStore(userStore)?.admin;
  const [meta, setMeta] = useState<{ title: string; kind: string; locked: boolean; canEdit: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picking, setPicking] = useState<((imgs: CanvasImage[]) => void) | null>(null);
  const thread = /^t-([a-z0-9]+)-(\d+)$/.exec(id);
  useEffect(() => {
    getCanvas(id, editKey).then(
      (c) => {
        setMeta({ title: c.title, kind: c.kind, locked: c.locked, canEdit: c.canEdit });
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
      {isAdmin && thread && <CanvasAdminBar id={id} locked={meta.locked} onChange={(locked) => setMeta({ ...meta, locked })} />}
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
