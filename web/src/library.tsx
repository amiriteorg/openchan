import { useEffect, useState } from 'react';
import { ArrowLeft, Download, PenTool, Plus, Send, Sparkles, Trash2 } from 'lucide-react';
import { canvasHref, myCanvases } from './canvas';
import { openNewCanvas } from './canvasPage';
import type { Collection } from './api';
import { createCollection, deleteCollection, exportCollage, paletteOf, updateCollection } from './collections';
import { collectionsStore, href, openPost, savedStore, userStore, useStore } from './state';
import { Empty, Masonry, pinAspect, Tile, useLightbox } from './ui';

export function Library({ collection }: { collection?: string }) {
  const collections = useStore(collectionsStore);
  const c = collection ? collections.find((x) => x.id === collection) : undefined;
  if (collection) return c ? <CollectionView c={c} /> : <Empty title="That collection is gone." />;
  return <Overview collections={collections} />;
}

function Overview({ collections }: { collections: Collection[] }) {
  const saved = useStore(savedStore);
  const user = useStore(userStore);
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState('');
  const { open, view } = useLightbox(saved);
  return (
    <>
      <div className="head">
        <div>
          <h1 className="title">Library</h1>
          <p className="sub">
            {user ? `Synced to @${user.username}` : <>Kept on this device · <a className="u" href={href.account()}>sign in to sync</a></>}
          </p>
        </div>
      </div>

      <h2 className="h2">Collections</h2>
      <div className="coll-grid">
        {collections.map((c) => (
          <a key={c.id} className="coll" href={href.collection(c.id)}>
            <div className="coll-cover">
              {[0, 1, 2, 3].map((i) => (c.pins[i] ? <img key={i} src={c.pins[i].thumb} alt="" loading="lazy" /> : <span key={i} />))}
            </div>
            <strong>{c.name}</strong>
            <span className="dim">{c.pins.length} images</span>
          </a>
        ))}
        {naming ? (
          <form
            className="coll new"
            onSubmit={(e) => {
              e.preventDefault();
              const c = createCollection(name);
              setNaming(false);
              setName('');
              location.href = href.collection(c.id);
            }}
          >
            <input className="field" autoFocus placeholder="Name, e.g. Spring lookbook" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} />
            <button className="btn primary">Create</button>
          </form>
        ) : (
          <button className="coll new" onClick={() => setNaming(true)}>
            <Plus size={22} />
            <strong>New collection</strong>
            <span className="dim">Moodboards, references, lookbooks</span>
          </button>
        )}
      </div>

      <Canvases />

      <div className="h2-row">
        <h2 className="h2">Saved · {saved.length}</h2>
        {saved.length > 1 && href.likeThese(saved) && (
          <a className="chip" href={href.likeThese(saved)} title="A feed of pictures like the ones you saved">
            <Sparkles size={14} /> More like these
          </a>
        )}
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

function CollectionView({ c }: { c: Collection }) {
  const [palette, setPalette] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const [canvasErr, setCanvasErr] = useState<string | null>(null);
  const { open, view } = useLightbox(c.pins);
  const key = c.pins.map((p) => p.id).join(',');
  useEffect(() => {
    let live = true;
    paletteOf(c.pins).then((p) => live && setPalette(p));
    return () => {
      live = false;
    };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  const download = async () => {
    setBusy(true);
    try {
      const blob = await exportCollage(c, palette);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${c.name.replace(/[^\w-]+/g, '-') || 'moodboard'}.png`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <a className="back" href={href.saved()}>
        <ArrowLeft size={15} /> Library
      </a>
      <div className="head">
        <div className="grow">
          <input
            className="title-edit"
            value={c.name}
            onChange={(e) => updateCollection(c.id, (x) => ({ ...x, name: e.target.value.slice(0, 60) }))}
            aria-label="Collection name"
          />
          <input
            className="note-edit"
            value={c.note ?? ''}
            placeholder="Add a note — brief, direction, client…"
            onChange={(e) => updateCollection(c.id, (x) => ({ ...x, note: e.target.value.slice(0, 280) }))}
          />
        </div>
        <div className="row wrap">
          <button
            className="btn primary"
            onClick={async () => {
              if (c.canvas) return void (location.href = canvasHref(c.canvas.id, c.canvas.key));
              try {
                const made = await openNewCanvas(c.name, c.pins);
                updateCollection(c.id, (x) => ({ ...x, canvas: made }));
              } catch (e) {
                setCanvasErr((e as Error).message || 'The canvas couldn’t be created.');
              }
            }}
            title="Lay this collection out on a canvas: arrange, draw, annotate, share"
          >
            <PenTool size={16} /> {c.canvas ? 'Open canvas' : 'Canvas'}
          </button>
          {href.likeThese(c.pins) && (
            <a className="btn" href={href.likeThese(c.pins)} title="A feed of pictures like the ones in this collection">
              <Sparkles size={16} /> More like these
            </a>
          )}
          <button className="btn" onClick={download} disabled={busy || !c.pins.length}>
            <Download size={16} /> {busy ? 'Exporting…' : 'Export PNG'}
          </button>
          <button className="btn" disabled={!c.pins.length} onClick={() => openPost({ pins: c.pins, subject: c.name, message: c.note })}>
            <Send size={16} /> Post to a board
          </button>
          {confirm ? (
            <button
              className="btn danger"
              onClick={() => {
                deleteCollection(c.id);
                location.href = href.saved();
              }}
            >
              Delete for good
            </button>
          ) : (
            <button className="icon" aria-label="Delete collection" onClick={() => setConfirm(true)}>
              <Trash2 size={17} />
            </button>
          )}
        </div>
      </div>
      {canvasErr && <p className="err">{canvasErr}</p>}
      {palette.length > 0 && (
        <div className="palette">
          {palette.map((col) => (
            <button
              key={col}
              style={{ background: col }}
              title={`Copy ${col}`}
              onClick={() => {
                void navigator.clipboard?.writeText(col);
                setCopied(col);
                setTimeout(() => setCopied(null), 1200);
              }}
            >
              <span>{copied === col ? 'Copied' : col.toUpperCase()}</span>
            </button>
          ))}
        </div>
      )}
      {c.pins.length === 0 ? (
        <Empty title="Empty collection.">
          <p className="sub">Open any image in the feed and press Collect.</p>
        </Empty>
      ) : (
        <Masonry items={c.pins} aspect={pinAspect} render={(p, i) => <Tile key={p.id} pin={p} index={i} onOpen={() => open(i)} />} />
      )}
      {view}
    </>
  );
}

/** Canvases this browser can edit: moodboards made here or opened from an edit link. */
function Canvases() {
  const list = myCanvases().filter((c) => !c.id.startsWith('t-'));
  return (
    <>
      <h2 className="h2">Canvases</h2>
      <div className="row wrap canvas-list">
        {list.map((c) => (
          <a key={c.id} className="chip" href={canvasHref(c.id, c.key)}>
            <PenTool size={13} /> {c.title || 'Untitled canvas'}
          </a>
        ))}
        <button className="chip ghost" onClick={() => void openNewCanvas('Untitled canvas', []).catch((e: Error) => alert(e.message))}>
          <Plus size={14} /> New canvas
        </button>
        <a className="chip ghost" href={href.canvases()}>
          Public canvases
        </a>
      </div>
    </>
  );
}
