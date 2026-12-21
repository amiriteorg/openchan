import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, Check, CodeXml, Copy, Eye, Flag, GitFork, Maximize2, Play, Plus, Send, Trash2 } from 'lucide-react';
import { CodeEditor } from './code';
import { penDoc } from './pendoc';
import { stashPen, takePen, type PenCode } from './penstash';
import { href, openPost, persisted, timeAgo, userStore, useStore } from './state';
import { Empty, Sentinel, Spinner, useMobile } from './ui';

export interface Pen extends PenCode {
  id: string;
  listed: boolean;
  created: number;
  updated: number;
}
/** pens made in this browser, with the key that lets it change them */
const mineStore = persisted<{ id: string; key: string; title: string }[]>('oc.pens', []);

async function call<T>(path: string, body?: object, key?: string): Promise<T> {
  const r = await fetch(`/api/pen${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(key ? { 'X-Pen-Key': key } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const d = (await r.json().catch(() => ({}))) as T & { error?: string };
  if (!r.ok) throw new Error(d.error || `Failed (${r.status})`);
  return d;
}

type Log = { level: string; text: string };
/** Runs a pen in the sandbox. A new `run` number starts it over. */
export function PenFrame({ code, run = 0, title, onLog, still }: { code: Pick<PenCode, 'kind' | 'html' | 'css' | 'js'>; run?: number; title: string; onLog?: (l: Log) => void; still?: boolean }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const latest = useRef({ code, onLog });
  latest.current = { code, onLog };
  useEffect(() => {
    const on = (e: MessageEvent) => {
      const w = ref.current?.contentWindow;
      if (!w || e.source !== w || !e.data) return;
      // the frame's origin is opaque, so there's no name to post to: it holds only this pen anyway
      if (e.data.oc === 'ready') w.postMessage({ oc: 'run', doc: penDoc(latest.current.code) }, '*');
      if (e.data.oc === 'log') latest.current.onLog?.({ level: String(e.data.level), text: String(e.data.text) });
    };
    addEventListener('message', on);
    return () => removeEventListener('message', on);
  }, []);
  return <iframe key={run} ref={ref} className="pen-frame" src="/api/pen/frame" title={title} sandbox="allow-scripts allow-pointer-lock" allow="fullscreen" tabIndex={still ? -1 : undefined} />;
}

/** A small live copy that only runs while it's in sight. */
export function PenPreview({ pen }: { pen: Pen }) {
  const ref = useRef<HTMLDivElement>(null);
  const [on, setOn] = useState(false);
  useEffect(() => {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    let t: ReturnType<typeof setTimeout>;
    const io = new IntersectionObserver(([e]) => {
      clearTimeout(t);
      t = setTimeout(() => setOn(e.isIntersecting), e.isIntersecting ? 180 : 600);
    }, { threshold: 0.35 });
    io.observe(ref.current!);
    return () => (io.disconnect(), clearTimeout(t));
  }, []);
  return <div className="pen-preview" ref={ref}>{on ? <PenFrame code={pen} title={pen.title || 'Pen'} still /> : <Play size={22} />}</div>;
}

export function Pens() {
  const [list, setList] = useState<Pen[] | null>(null);
  const [error, setError] = useState(false);
  const [end, setEnd] = useState(false);
  const mine = useStore(mineStore);
  const load = useCallback((before?: number) => {
    setError(false);
    call<{ pens: Pen[] }>(`?limit=12${before ? `&before=${before}` : ''}`).then(
      (d) => {
        setList((l) => [...(before ? (l ?? []) : []), ...d.pens]);
        if (d.pens.length < 12) setEnd(true);
      },
      () => setError(true),
    );
  }, []);
  useEffect(() => load(), [load]);
  return (
    <div className="pens">
      <div className="head">
        <div>
          <h1 className="title">Pens</h1>
          <p className="sub">Small pieces of living code. Run one, look inside, make it yours.</p>
        </div>
        <a className="btn primary" href={href.pen('new')}>
          <Plus size={16} /> New pen
        </a>
      </div>
      {mine.length > 0 && (
        <>
          <h2 className="h2">Yours</h2>
          <div className="row wrap">
            {mine.map((p) => (
              <a key={p.id} className="chip" href={href.pen(p.id)}>
                {p.title || 'Untitled'}
              </a>
            ))}
          </div>
          <h2 className="h2">Everyone’s</h2>
        </>
      )}
      {error ? (
        <Empty title="Pens can’t be reached right now.">
          <button className="btn" onClick={() => load()}>
            Try again
          </button>
        </Empty>
      ) : !list ? (
        <Spinner />
      ) : list.length === 0 ? (
        <Empty title="No public pens yet. Make the first.">
          <div className="row wrap">
            {STARTERS.map((s) => (
              <a key={s.title} className="chip" href={href.pen('new')} onClick={() => stashPen(s)}>
                {s.title}
              </a>
            ))}
          </div>
        </Empty>
      ) : (
        <div className="pen-grid">
          {list.map((p) => (
            <a key={p.id} className="card pen-card" href={href.pen(p.id)}>
              <PenPreview pen={p} />
              <div className="card-body">
                <p className="card-title">{p.title || 'Untitled'}</p>
                <p className="meta">
                  <span className="tag">{p.kind === 'shader' ? 'Shader' : 'HTML'}</span> {timeAgo(new Date(p.updated).toISOString())}
                </p>
              </div>
            </a>
          ))}
        </div>
      )}
      <Sentinel onHit={() => list?.length && load(list[list.length - 1].updated)} active={!!list?.length && !end && !error} />
    </div>
  );
}

const BLANK: PenCode = { title: '', kind: 'web', html: '<h1>Hello</h1>\n', css: 'body {\n  display: grid;\n  place-items: center;\n  min-height: 100vh;\n  margin: 0;\n  font: 600 24px system-ui;\n}\n', js: '' };
const STARTERS: PenCode[] = [
  { ...BLANK, title: 'Blank page' },
  {
    title: 'Shader', kind: 'shader', html: '', css: '',
    js: 'void mainImage(out vec4 color, in vec2 at) {\n  vec2 p = (2.0 * at - iResolution.xy) / iResolution.y;\n  float d = length(p) * 3.0;\n  vec3 c = 0.5 + 0.5 * cos(iTime + d + vec3(0.0, 2.0, 4.0) + p.xyx);\n  color = vec4(c * smoothstep(0.0, 0.6, abs(sin(d * 3.0 - iTime))), 1.0);\n}\n',
  },
  {
    title: 'Canvas', kind: 'web', html: '<canvas></canvas>\n', css: 'body { margin: 0; background: #0b0b0c; }\ncanvas { display: block; }\n',
    js: "const c = document.querySelector('canvas');\nconst x = c.getContext('2d');\nconst dots = Array.from({ length: 160 }, (_, i) => i);\nfunction draw(t) {\n  c.width = innerWidth;\n  c.height = innerHeight;\n  for (const i of dots) {\n    const a = i * 2.4 + t / 4000;\n    const r = Math.sqrt(i) * Math.min(c.width, c.height) / 28;\n    x.fillStyle = `hsl(${i * 2 + t / 40} 80% 65%)`;\n    x.beginPath();\n    x.arc(c.width / 2 + r * Math.cos(a), c.height / 2 + r * Math.sin(a), 2 + i / 28, 0, 7);\n    x.fill();\n  }\n  requestAnimationFrame(draw);\n}\ndraw(0);\n",
  },
];

type Tab = 'html' | 'css' | 'js';
export function PenPage({ id, editKey }: { id: string; editKey?: string }) {
  const fresh = id === 'new';
  const [pen, setPen] = useState<Pen | null>(null);
  const [code, setCode] = useState<PenCode | null>(() => (fresh ? (takePen() ?? BLANK) : null));
  const [state, setState] = useState<'ok' | 'gone' | 'error'>('ok');
  const [tab, setTab] = useState<Tab>(() => (code?.kind === 'shader' || (code && !code.html && code.js) ? 'js' : 'html'));
  const [run, setRun] = useState(0);
  const [logs, setLogs] = useState<Log[]>([]);
  const [dirty, setDirty] = useState(fresh);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [sure, setSure] = useState(false);
  const mobile = useMobile();
  const [showCode, setShowCode] = useState(fresh);
  const mine = useStore(mineStore);
  const admin = !!useStore(userStore)?.admin;
  const key = mine.find((m) => m.id === id)?.key ?? editKey;
  const [owner, setOwner] = useState(fresh);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (fresh) return;
    call<{ pen: Pen; owner: boolean }>(`/${id}`, undefined, key).then(
      (d) => {
        setPen(d.pen);
        setCode(d.pen);
        setOwner(d.owner);
        if (d.pen.kind === 'shader' || !d.pen.html.trim()) setTab('js');
        // opened from an edit link: this browser can change it from now on
        if (d.owner && key && !mineStore.get().some((m) => m.id === id)) mineStore.set([{ id, key, title: d.pen.title }, ...mineStore.get()]);
      },
      (e: Error) => setState(/gone/.test(e.message) ? 'gone' : 'error'),
    );
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps

  // it runs again a moment after you stop typing
  const typed = useRef(false);
  useEffect(() => {
    if (!typed.current) return;
    const t = setTimeout(() => (setLogs([]), setRun((r) => r + 1)), 700);
    return () => clearTimeout(t);
  }, [code?.html, code?.css, code?.js, code?.kind]);
  useEffect(() => {
    if (!dirty || (fresh && !typed.current)) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    addEventListener('beforeunload', warn);
    return () => removeEventListener('beforeunload', warn);
  }, [dirty, fresh, code]);

  if (state !== 'ok') return <Empty title={state === 'gone' ? 'That pen is gone.' : 'Pens can’t be reached right now.'}><a className="btn" href={href.pens()}>All pens</a></Empty>;
  if (!code) return <Spinner />;
  const edit = (c: Partial<PenCode>) => {
    typed.current = true;
    setDirty(true);
    setCode({ ...code, ...c });
  };
  const again = () => (setLogs([]), setRun((r) => r + 1));
  const save = async (listed?: boolean) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const body = { title: code.title, kind: code.kind, html: code.html, css: code.css, js: code.js, parent: code.parent, ...(listed === undefined ? {} : { listed }) };
      if (owner && !fresh) {
        const d = await call<{ pen: Pen }>(`/${id}/save`, body, key);
        setPen(d.pen);
        setDirty(false);
        mineStore.set(mineStore.get().map((m) => (m.id === id ? { ...m, title: d.pen.title } : m)));
        setNote(listed !== undefined && d.pen.listed !== listed ? 'It can’t be listed publicly' : 'Saved');
      } else {
        const d = await call<{ pen: Pen; key: string }>('', body);
        mineStore.set([{ id: d.pen.id, key: d.key, title: d.pen.title }, ...mineStore.get()].slice(0, 200));
        setDirty(false);
        // out of the way of the "unsaved changes" question first
        setTimeout(() => location.replace(href.pen(d.pen.id)), 0);
      }
      setTimeout(() => setNote(null), 1800);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const link = `${location.origin}/${href.pen(id).slice(1)}`;
  const tabs: [Tab, string][] = code.kind === 'shader' ? [['js', 'Fragment']] : [['html', 'HTML'], ['css', 'CSS'], ['js', 'JS']];
  return (
    <div className={`pen${showCode ? ' with-code' : ''}`}>
      <div className="pen-head">
        <a className="icon" href={href.pens()} aria-label="All pens">
          <ArrowLeft size={18} />
        </a>
        <input className="title-edit" value={code.title} placeholder="Untitled" onChange={(e) => (setDirty(true), setCode({ ...code, title: e.target.value.slice(0, 120) }))} readOnly={!owner} aria-label="Title" />
        <div className="row pen-actions">
          <button className={`btn${showCode ? ' on' : ''}`} onClick={() => setShowCode(!showCode)} aria-pressed={showCode}>
            {mobile && showCode ? <><Eye size={15} /> Result</> : <><CodeXml size={16} /> Code</>}
          </button>
          <button className="icon" onClick={again} aria-label="Run again" title="Run again (⌘ Enter)">
            <Play size={17} />
          </button>
          <button className="icon" onClick={() => void box.current?.requestFullscreen?.().catch(() => {})} aria-label="Full screen">
            <Maximize2 size={16} />
          </button>
          {owner ? (
            <button className="btn primary" disabled={busy || !dirty} onClick={() => void save()}>
              {busy ? 'Saving…' : (note ?? (dirty ? 'Save' : 'Saved'))}
            </button>
          ) : (
            <button className="btn primary" onClick={() => (stashPen({ ...code, parent: id, title: code.title ? `${code.title} (remix)`.slice(0, 120) : '' }), (location.href = href.pen('new')))}>
              <GitFork size={15} /> Remix
            </button>
          )}
        </div>
      </div>
      {error && <p className="err">{error}</p>}
      <div className="pen-body">
        {showCode && (
          <div className="pen-code">
            <div className="row pen-tabs">
              <div className="seg-mini" role="tablist">
                {tabs.map(([t, l]) => (
                  <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>
                    {l}
                  </button>
                ))}
              </div>
              {fresh && (
                <div className="seg-mini" role="radiogroup" aria-label="Kind">
                  {(['web', 'shader'] as const).map((k) => (
                    <button
                      key={k}
                      role="radio"
                      aria-checked={code.kind === k}
                      className={code.kind === k ? 'on' : ''}
                      onClick={() => {
                        if (code.kind === k) return;
                        const s = k === 'shader' ? STARTERS[1] : BLANK;
                        edit({ kind: k, html: s.html, css: s.css, js: s.js });
                        setTab(k === 'shader' ? 'js' : 'html');
                      }}
                    >
                      {k === 'web' ? 'Page' : 'Shader'}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <CodeEditor key={tab} value={code[tab]} onChange={(v) => edit({ [tab]: v })} label={tabs.find(([t]) => t === tab)?.[1] ?? tab} onRun={again} />
          </div>
        )}
        {!(mobile && showCode) && (
          <div className="pen-result" ref={box}>
            <PenFrame code={code} run={run} title={code.title || 'Pen'} onLog={(l) => setLogs((x) => [...x.slice(-60), l])} />
          </div>
        )}
      </div>
      {logs.length > 0 && (
        <div className="pen-log" role="log" aria-label="Console">
          {logs.map((l, i) => (
            <div key={i} className={l.level === 'error' ? 'err' : l.level === 'warn' ? 'warn' : ''}>
              {l.text}
            </div>
          ))}
        </div>
      )}
      {!fresh && (
        <div className="row wrap pen-foot">
          <button className="chip" onClick={() => void navigator.clipboard.writeText(link).then(() => (setNote('Link copied'), setTimeout(() => setNote(null), 1500)))}>
            {note === 'Link copied' ? <Check size={14} /> : <Copy size={14} />} {note === 'Link copied' ? note : 'Copy link'}
          </button>
          <button className="chip" onClick={() => openPost({ pins: [], subject: code.title, message: link })}>
            <Send size={14} /> Post to a board
          </button>
          {owner && (
            <button className="chip" onClick={() => void save(!pen?.listed)} disabled={busy}>
              <Eye size={14} /> {pen?.listed ? 'Public. Make it unlisted' : 'Unlisted. Make it public'}
            </button>
          )}
          {code.parent && (
            <a className="chip" href={href.pen(code.parent)}>
              <GitFork size={14} /> Remixed from
            </a>
          )}
          {!owner && (
            <button className="chip" onClick={() => void call(`/${id}/report`, {}).then(() => setNote('Reported'), (e: Error) => setError(e.message))}>
              <Flag size={14} /> {note === 'Reported' ? 'Reported' : 'Report'}
            </button>
          )}
          {(owner || admin) && (
            <button
              className={`chip${sure ? ' on warn' : ''}`}
              onClick={() => {
                if (!sure) return setSure(true);
                call(`/${id}/delete`, {}, key).then(() => {
                  mineStore.set(mineStore.get().filter((m) => m.id !== id));
                  location.replace(href.pens());
                }, (e: Error) => setError(e.message));
              }}
            >
              <Trash2 size={14} /> {sure ? 'Delete for good' : 'Delete'}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** A pen linked in a post: its card, run on a tap. */
export function PenEmbed({ id }: { id: string }) {
  const [pen, setPen] = useState<Pen | null>(null);
  const [on, setOn] = useState(false);
  useEffect(() => void call<{ pen: Pen }>(`/${id}`).then((d) => setPen(d.pen), () => {}), [id]);
  if (!pen) return null;
  return (
    <div className="pen-embed">
      {on ? (
        <PenFrame code={pen} title={pen.title || 'Pen'} />
      ) : (
        <button onClick={() => setOn(true)} aria-label={`Run ${pen.title || 'pen'}`}>
          <Play size={26} />
        </button>
      )}
      <a className="pen-embed-name" href={href.pen(id)}>
        {pen.title || 'Untitled pen'} <span className="dim">{pen.kind === 'shader' ? 'Shader' : 'HTML'}</span>
      </a>
    </div>
  );
}
