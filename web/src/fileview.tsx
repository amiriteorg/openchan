import { useEffect, useMemo, useRef, useState } from 'react';
import { Copy, Download, ExternalLink, Play } from 'lucide-react';
import type { ChanFile } from './api';
import { CodeBlock } from './code';
import { parseTable, type FileKind } from './filetypes';
import { Modal } from './pages';
import { stashPen } from './penstash';
import { href } from './state';
import { Spinner } from './ui';

/** Opens a board file that isn't a picture: code, text, tables, SVG, PDF, 3D models, fonts. */
export function FileView({ f, kind, onClose }: { f: ChanFile; kind: FileKind; onClose: () => void }) {
  const url = `/file/${f.filename}`;
  const name = f.originalFilename || f.filename;
  const textual = kind === 'code' || kind === 'text' || kind === 'table';
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const [copied, setCopied] = useState(false);
  const [raw, setRaw] = useState(false);
  useEffect(() => {
    if (!textual) return;
    let live = true;
    fetch(url)
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error(String(r.status)))))
      .then((t) => live && setText(t), () => live && setError(true));
    return () => {
      live = false;
    };
  }, [url, textual]);
  const ext = (/\.([a-z0-9]+)$/i.exec(name)?.[1] ?? '').toLowerCase();
  const svg = ext === 'svg';
  const pen = text && (/^(html?|css|m?js|glsl|frag|svg)$/.test(ext) ? ext : null);
  return (
    <Modal title={name} onClose={onClose} wide>
      <div className="fileview">
        <div className="row wrap file-tools">
          {pen && (
            <a
              className="btn"
              href={href.pen('new')}
              onClick={() =>
                stashPen({
                  title: name,
                  kind: /glsl|frag/.test(ext) ? 'shader' : 'web',
                  html: /html?|svg/.test(ext) ? text! : '',
                  css: ext === 'css' ? text! : '',
                  js: /js|glsl|frag/.test(ext) ? text! : '',
                })
              }
            >
              <Play size={15} /> Run as a pen
            </a>
          )}
          {textual && text !== null && (
            <button
              className="btn"
              onClick={() =>
                void navigator.clipboard.writeText(text).then(() => {
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1200);
                })
              }
            >
              <Copy size={15} /> {copied ? 'Copied' : 'Copy'}
            </button>
          )}
          {(svg || kind === 'table') && text !== null && (
            <button className={`btn${raw ? ' on' : ''}`} aria-pressed={raw} onClick={() => setRaw(!raw)}>
              Source
            </button>
          )}
          {kind === 'pdf' && (
            <a className="btn primary" href={`${url}?inline`} target="_blank" rel="noopener">
              <ExternalLink size={15} /> Open
            </a>
          )}
          <a className="btn" href={url} download={name}>
            <Download size={15} /> Download
          </a>
        </div>
        {error && <p className="err">The file couldn’t be loaded.</p>}
        {textual && text === null && !error && <Spinner />}
        {text !== null &&
          (svg && !raw ? <Svg code={text} name={name} /> : kind === 'table' && !raw ? <Table text={text} tab={ext === 'tsv'} /> : <CodeBlock code={text.slice(0, 600_000)} numbers={kind !== 'text'} />)}
        {kind === 'model' && <Model url={url} stl={ext === 'stl'} />}
        {kind === 'font' && <Font url={url} />}
        {kind === 'pdf' && <p className="dim">Opens in your browser’s PDF reader, {f.sizeString}.</p>}
        {kind === 'other' && <p className="dim">There’s no preview for this kind of file.</p>}
      </div>
    </Modal>
  );
}

/** Drawn as an image, where scripts in it can't run and it can't load anything. */
function Svg({ code, name }: { code: string; name: string }) {
  const url = useMemo(() => URL.createObjectURL(new Blob([code], { type: 'image/svg+xml' })), [code]);
  useEffect(() => () => URL.revokeObjectURL(url), [url]);
  return <img className="svg-view" src={url} alt={name} />;
}

function Table({ text, tab }: { text: string; tab: boolean }) {
  const [head = [], ...rows] = useMemo(() => {
    const line = text.slice(0, text.indexOf('\n') >>> 0);
    return parseTable(text, tab ? '\t' : line.split(';').length > line.split(',').length ? ';' : ',');
  }, [text, tab]);
  return (
    <div className="table-view">
      <table>
        <thead>
          <tr>{head.map((c, i) => <th key={i}>{c}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>{r.map((c, k) => <td key={k}>{c}</td>)}</tr>
          ))}
        </tbody>
      </table>
      {rows.length >= 999 && <p className="dim">The first 999 rows. Download the file for the rest.</p>}
    </div>
  );
}

function Font({ url }: { url: string }) {
  const [state, setState] = useState<'loading' | 'ok' | 'bad'>('loading');
  const [text, setText] = useState('Sphinx of black quartz, judge my vow');
  const family = useRef(`oc-font-${Math.random().toString(36).slice(2)}`).current;
  useEffect(() => {
    let face: FontFace | null = null;
    fetch(url)
      .then((r) => r.arrayBuffer())
      .then((b) => new FontFace(family, b).load())
      .then((x) => {
        document.fonts.add((face = x));
        setState('ok');
      })
      .catch(() => setState('bad'));
    return () => void (face && document.fonts.delete(face));
  }, [url, family]);
  if (state === 'bad') return <p className="err">This browser can’t read that font.</p>;
  if (state === 'loading') return <Spinner />;
  return (
    <div className="font-view" style={{ fontFamily: family }}>
      <input value={text} onChange={(e) => setText(e.target.value)} aria-label="Sample text" className="field" style={{ fontFamily: 'inherit' }} />
      {[56, 34, 22, 15].map((s) => (
        <p key={s} style={{ fontSize: s }}>{text || ' '}</p>
      ))}
      <p style={{ fontSize: 26 }}>ABCDEFGHIJKLMNOPQRSTUVWXYZ abcdefghijklmnopqrstuvwxyz 0123456789 &amp;@!?§€$%</p>
    </div>
  );
}

function Model({ url, stl }: { url: string; stl: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<'loading' | 'ok' | 'bad'>('loading');
  useEffect(() => {
    let stop: (() => void) | undefined;
    let gone = false;
    import('./model3d')
      .then((m) => m.showModel(box.current!, url, stl))
      .then((s) => {
        if (gone) return s();
        stop = s;
        setState('ok');
      })
      .catch(() => !gone && setState('bad'));
    return () => {
      gone = true;
      stop?.();
    };
  }, [url, stl]);
  return (
    <>
      <div className="model-view" ref={box} data-no-swipe>
        {state === 'loading' && <Spinner />}
      </div>
      {state === 'bad' ? <p className="err">That model can’t be shown (compressed models aren’t supported).</p> : <p className="dim">Drag to turn, scroll or pinch to zoom.</p>}
    </>
  );
}
