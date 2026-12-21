import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ArrowUpRight, FolderPlus, Search, X } from 'lucide-react';
import { getApp, listApps, shotPin, type AppCard, type AppFull, type AppList } from './api';
import { AppIcon, AppTile, ShotImg } from './appcards';
import { createCollection } from './collections';
import { cameBack } from './history';
import { href } from './state';
import { Empty, ScrollRow, Sentinel, Spinner, useLightbox } from './ui';

/** How real apps and sites look: screens from the app stores, app by app (server/apps.ts). */
export function Apps({ id, q, platform, genre }: { id?: string; q?: string; platform?: string; genre?: string }) {
  return id ? <OneApp key={id} id={id} /> : <Browse q={q} platform={platform} genre={genre} />;
}

const kept = new Map<string, AppList>();

function Browse({ q = '', platform, genre }: { q?: string; platform?: string; genre?: string }) {
  const key = `${q}|${platform ?? ''}|${genre ?? ''}`;
  const [data, setData] = useState<AppList | null>(() => (cameBack() ? (kept.get(key) ?? null) : null));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [text, setText] = useState(q);
  const gen = useRef(0);
  const load = useCallback(() => {
    const g = ++gen.current;
    setError(false);
    setBusy(true);
    listApps({ q, platform, genre })
      .then((d) => {
        if (g !== gen.current) return;
        setData(d);
        kept.set(key, d);
        if (kept.size > 12) kept.delete(kept.keys().next().value!);
      }, () => g === gen.current && setError(true))
      .finally(() => g === gen.current && setBusy(false));
  }, [q, platform, genre, key]);
  useEffect(() => setText(q), [q]);
  useEffect(() => {
    const had = cameBack() ? kept.get(key) : undefined;
    if (had) return setData(had);
    load();
  }, [load, key]);
  const more = () => {
    if (!data || busy) return;
    const g = gen.current;
    setBusy(true);
    listApps({ q, platform, genre, offset: data.apps.length })
      .then((d) => {
        if (g !== gen.current) return;
        const have = new Set(data.apps.map((a) => a.id));
        const next = { ...data, total: d.apps.length ? data.total : data.apps.length, apps: [...data.apps, ...d.apps.filter((a) => !have.has(a.id))] };
        setData(next);
        kept.set(key, next);
      }, () => g === gen.current && setError(true))
      .finally(() => g === gen.current && setBusy(false));
  };
  return (
    <div className="apps">
      <div className="head">
        <div>
          <h1 className="title">Apps</h1>
          <p className="sub">How real apps and sites look, screen by screen.</p>
        </div>
        <form
          className="search apps-search"
          role="search"
          onSubmit={(e) => {
            e.preventDefault();
            location.href = href.apps({ q: text.trim(), platform });
            (document.activeElement as HTMLElement | null)?.blur();
          }}
        >
          <Search size={16} />
          <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Headspace, budgeting, onboarding…" type="search" enterKeyHint="search" aria-label="Search apps" autoCapitalize="none" autoCorrect="off" />
          {text && (
            <button type="button" className="icon ghost" aria-label="Clear" onClick={() => (setText(''), q && (location.href = href.apps({ platform, genre })))}>
              <X size={15} />
            </button>
          )}
        </form>
      </div>
      <ScrollRow className="chips scroll" label="Platform">
        {[{ id: undefined, label: 'All' }, ...(data?.platforms ?? [])].map((p) => (
          <a key={p.id ?? 'all'} className={`chip${platform === p.id ? ' on' : ''}`} href={href.apps({ q, platform: p.id })}>
            {p.label}
          </a>
        ))}
      </ScrollRow>
      <ScrollRow className="chips scroll tight" label="Category">
        {genre && (
          <a className="chip on" href={href.apps({ q, platform })} aria-label={`Leave ${genre}`}>
            {genre} <X size={13} />
          </a>
        )}
        {(data?.genres ?? []).filter((g) => g.id !== genre).map((g) => (
          <a key={g.id} className="chip ghost" href={href.apps({ q, platform, genre: g.id })}>
            {g.id}
          </a>
        ))}
      </ScrollRow>
      {error && !data ? (
        <Empty title="Apps can’t be reached right now.">
          <button className="btn" onClick={load}>
            Try again
          </button>
        </Empty>
      ) : !data ? (
        <Spinner />
      ) : data.apps.length === 0 ? (
        <Empty title={q ? `No app found for “${q}”.` : 'Nothing here yet.'} />
      ) : (
        <div className={`app-grid${busy && !data.apps.length ? ' stale' : ''}`}>
          {data.apps.map((a) => (
            <AppTile key={a.id} a={a} />
          ))}
        </div>
      )}
      {busy && data && <Spinner />}
      <Sentinel onHit={more} active={!!data && !busy && !error && data.apps.length < data.total} />
    </div>
  );
}

function OneApp({ id }: { id: string }) {
  const [d, setD] = useState<{ app: AppFull; like: AppCard[] } | null>(null);
  const [state, setState] = useState<'ok' | 'gone' | 'error'>('ok');
  const [ratios, setRatios] = useState<Record<number, number>>({});
  const [collected, setCollected] = useState(false);
  const load = useCallback(() => {
    setState('ok');
    getApp(id).then(setD, (e: Error) => setState(/404/.test(e.message) ? 'gone' : 'error'));
  }, [id]);
  useEffect(load, [load]);
  // the real shape, once the picture is here, so the viewer frames it right
  const pins = useMemo(
    () => (d ? d.app.shots.map((s, i) => { const p = shotPin(d.app, s, i); const r = ratios[i]; return r && Math.abs(r - p.w! / p.h!) > 0.01 ? { ...p, h: Math.round(p.w! / r) } : p; }) : []),
    [d, ratios],
  );
  const { open, view } = useLightbox(pins);
  if (state !== 'ok')
    return (
      <Empty title={state === 'gone' ? 'That app isn’t here.' : 'Apps can’t be reached right now.'}>
        {state === 'gone' ? <a className="btn" href={href.apps()}>All apps</a> : <button className="btn" onClick={load}>Try again</button>}
      </Empty>
    );
  if (!d) return <Spinner />;
  const { app, like } = d;
  const groups = [
    { label: '', list: app.shots.map((s, i) => ({ s, i })).filter((x) => !x.s.pad) },
    { label: 'iPad', list: app.shots.map((s, i) => ({ s, i })).filter((x) => x.s.pad) },
  ].filter((g) => g.list.length);
  return (
    <div className="one-app">
      <a className="back" href={href.apps()}>
        <ArrowLeft size={15} /> Apps
      </a>
      <div className="head">
        <div className="app-head">
          <AppIcon a={app} size={60} />
          <div>
            <h1 className="title">{app.name}</h1>
            <p className="sub">
              {[app.maker, app.genre].filter(Boolean).join(' · ')}
            </p>
          </div>
        </div>
        <div className="row wrap">
          <button
            className={`btn${collected ? ' on' : ''}`}
            disabled={collected}
            onClick={() => {
              createCollection(app.name.split(/[:–—]| - /)[0], pins);
              setCollected(true);
            }}
          >
            <FolderPlus size={16} /> {collected ? 'In your library' : 'Collect all'}
          </button>
          {app.url && (
            <a className="btn" href={app.url} target="_blank" rel="noopener noreferrer">
              <ArrowUpRight size={16} /> {app.platform === 'web' ? 'Theme' : 'Store'}
            </a>
          )}
        </div>
      </div>
      {app.blurb && <p className="app-blurb dim">{app.blurb}…</p>}
      {groups.map((g) => (
        <section key={g.label}>
          {g.label && groups.length > 1 && <h2 className="h2">{g.label}</h2>}
          <div className={`shots p-${app.platform}${g.label ? ' pad' : ''}`}>
            {g.list.map(({ s, i }) => (
              <button key={i} className="shot-btn" onClick={() => open(i)} aria-label={`${app.name}, screen ${i + 1}`}>
                <ShotImg s={s} platform={app.platform} onRatio={(r) => setRatios((x) => (x[i] ? x : { ...x, [i]: r }))} />
              </button>
            ))}
          </div>
        </section>
      ))}
      {like.length > 0 && (
        <>
          <h2 className="h2">More in {app.genre}</h2>
          <div className="app-grid">
            {like.map((a) => (
              <AppTile key={a.id} a={a} />
            ))}
          </div>
        </>
      )}
      {view}
    </div>
  );
}
