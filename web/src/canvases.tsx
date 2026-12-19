import { useEffect, useState } from 'react';
import { PenTool, Plus, Users } from 'lucide-react';
import { canvasHref, createCanvas, listCanvases, myCanvases, type CanvasListing, type CanvasVisibility } from './canvas';
import { Modal } from './pages';
import { href, timeAgo } from './state';
import { Empty, Spinner } from './ui';

/*
 * Canvases: the public ones anyone can open (and the open ones anyone can draw
 * on), plus yours from this browser. A thread's canvas shows here once
 * something is on it.
 */
export function Canvases() {
  const [list, setList] = useState<CanvasListing[] | null>(null);
  const [error, setError] = useState(false);
  const [making, setMaking] = useState(false);
  const mine = myCanvases().filter((c) => !c.id.startsWith('t-'));
  useEffect(() => {
    let live = true;
    const load = () =>
      listCanvases().then(
        (l) => live && (setList(l), setError(false)),
        () => live && setError(true),
      );
    void load();
    // who's here changes: refresh now and then while the page is open
    const iv = setInterval(() => document.visibilityState === 'visible' && void load(), 15_000);
    return () => {
      live = false;
      clearInterval(iv);
    };
  }, []);
  return (
    <div className="canvases">
      <div className="head">
        <div>
          <h1 className="title">Canvases</h1>
          <p className="sub">Boards to arrange, draw and write on, alone or with anyone.</p>
        </div>
        <button className="btn primary" onClick={() => setMaking(true)}>
          <Plus size={16} /> New canvas
        </button>
      </div>

      {mine.length > 0 && (
        <>
          <h2 className="h2">Yours</h2>
          <div className="row wrap canvas-list">
            {mine.map((c) => (
              <a key={c.id} className="chip" href={canvasHref(c.id, c.key)}>
                <PenTool size={13} /> {c.title || 'Untitled canvas'}
              </a>
            ))}
          </div>
        </>
      )}

      <h2 className="h2">Open to everyone</h2>
      {error ? (
        <Empty title="Canvases can’t be reached right now." />
      ) : !list ? (
        <Spinner />
      ) : list.length === 0 ? (
        <Empty title="No public canvases yet. Start one.">
          <button className="btn primary" onClick={() => setMaking(true)}>
            <Plus size={16} /> New canvas
          </button>
        </Empty>
      ) : (
        <div className="canvas-grid">
          {list.map((c) => (
            <CanvasCard key={c.id} c={c} />
          ))}
        </div>
      )}
      {making && <NewCanvas onClose={() => setMaking(false)} />}
    </div>
  );
}

function CanvasCard({ c }: { c: CanvasListing }) {
  const thread = /^t-([a-z0-9]+)-(\d+)$/.exec(c.id);
  const title = c.title || (thread ? `/${thread[1]}/ thread ${thread[2]}` : 'Untitled canvas');
  return (
    <a className="canvas-card" href={canvasHref(c.id)}>
      <div className={`canvas-cover n${Math.min(c.cover.length, 4)}`}>
        {c.cover.length ? c.cover.slice(0, 4).map((src, i) => <img key={i} src={src} alt="" loading="lazy" decoding="async" />) : <PenTool size={22} />}
        {c.here > 0 && (
          <span className="canvas-here">
            <span className="occ-here-dot" aria-hidden="true" /> {c.here} here
          </span>
        )}
      </div>
      <div className="canvas-body">
        <strong>{title}</strong>
        <span className="dim small">
          {thread ? 'Thread canvas' : c.visibility === 'edit' ? 'Anyone can edit' : 'View only'} · {timeAgo(new Date(c.updated).toISOString())}
        </span>
      </div>
    </a>
  );
}

function NewCanvas({ onClose }: { onClose: () => void }) {
  const [title, setTitle] = useState('');
  const [vis, setVis] = useState<CanvasVisibility>('edit');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  return (
    <Modal title="New canvas" onClose={onClose}>
      <form
        className="share"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          try {
            const c = await createCanvas(title.trim() || 'Untitled canvas', vis);
            location.href = canvasHref(c.id, c.editKey);
          } catch (x) {
            setErr((x as Error).message);
            setBusy(false);
          }
        }}
      >
        <input className="field" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} placeholder="Name, e.g. Zine covers, Spring lookbook" aria-label="Canvas name" autoFocus />
        <div className="vis" role="radiogroup" aria-label="Who can see and edit">
          {(
            [
              ['edit', 'Anyone can edit', 'Listed in Canvases. Anyone can add, arrange and draw.'],
              ['view', 'Anyone can view', 'Listed. Only people with your edit link can draw.'],
              ['link', 'Private', 'Not listed. Share the edit link with whoever you like.'],
            ] as const
          ).map(([v, label, hint]) => (
            <button key={v} type="button" role="radio" aria-checked={vis === v} className={`vis-opt${vis === v ? ' on' : ''}`} onClick={() => setVis(v)}>
              <span className="vis-dot" aria-hidden="true" />
              <span>
                <strong>{label}</strong>
                <span className="dim">{hint}</span>
              </span>
            </button>
          ))}
        </div>
        {err && <p className="err">{err}</p>}
        <button className="btn primary" disabled={busy}>
          {vis === 'edit' ? <Users size={16} /> : <PenTool size={16} />} {busy ? 'Making…' : 'Make canvas'}
        </button>
        <p className="fine">
          Pictures come from openchan: your saved pictures, collections and boards. <a href={href.log()}>Moderation is public.</a>
        </p>
      </form>
    </Modal>
  );
}
