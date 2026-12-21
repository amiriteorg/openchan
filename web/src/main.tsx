import { Component, lazy, StrictMode, Suspense, useEffect, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import { Boards, Feed, Thread } from './pages';
import { PostSheet } from './post';
import { href, loadSession, useRoute } from './state';
import { Empty, Spinner, TileMenuHost, TopBar } from './ui';

// pages most visits never open load on their own, so the feed's first paint doesn't wait
// for them; once the feed is up they're fetched in idle time, so opening one is instant
const pages = {
  library: () => import('./library'),
  account: () => import('./account'),
  admin: () => import('./admin'),
  log: () => import('./log'),
  canvasPage: () => import('./canvasPage'),
  canvases: () => import('./canvases'),
  apps: () => import('./apps'),
  pens: () => import('./pens'),
  connect: () => import('./connect'),
};
const Library = lazy(() => pages.library().then((m) => ({ default: m.Library })));
const Account = lazy(() => pages.account().then((m) => ({ default: m.Account })));
const Admin = lazy(() => pages.admin().then((m) => ({ default: m.Admin })));
const ModLog = lazy(() => pages.log().then((m) => ({ default: m.ModLog })));
const CanvasPage = lazy(() => pages.canvasPage().then((m) => ({ default: m.CanvasPage })));
const Canvases = lazy(() => pages.canvases().then((m) => ({ default: m.Canvases })));
const Apps = lazy(() => pages.apps().then((m) => ({ default: m.Apps })));
const Pens = lazy(() => pages.pens().then((m) => ({ default: m.Pens })));
const PenPage = lazy(() => pages.pens().then((m) => ({ default: m.PenPage })));
const Connect = lazy(() => pages.connect().then((m) => ({ default: m.Connect })));
const idle = (cb: () => void) => (typeof requestIdleCallback === 'function' ? requestIdleCallback(cb, { timeout: 4000 }) : setTimeout(cb, 2500));
addEventListener('load', () => setTimeout(() => idle(() => Object.values(pages).forEach((load) => void load().catch(() => {}))), 2500), { once: true });
import { installViewportVars } from './viewport';
import { installHistory } from './history';
import { installPinchGuard } from './peek';
import { installMatch } from './match';
import { installWatch } from './watch';
import './taste';

/**
 * A page that throws doesn't take the app with it: the bars stay, and the page says so.
 * After a new version is out, an open tab may ask for a piece of the old one that's gone;
 * that heals with one reload.
 */
const STALE = /dynamically imported module|Importing a module script failed|error loading dynamically|preload/i;
function reloadOnce(): boolean {
  try {
    if (Date.now() - Number(sessionStorage.getItem('oc.reloaded') || 0) < 60_000) return false;
    sessionStorage.setItem('oc.reloaded', String(Date.now()));
  } catch {
    return false;
  }
  location.reload();
  return true;
}
class Guard extends Component<{ children: ReactNode; at: string }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError = () => ({ failed: true });
  componentDidCatch(err: Error) {
    console.error('[openchan]', err);
    if (STALE.test(err.message) && navigator.onLine !== false) reloadOnce();
  }
  componentDidUpdate(prev: { at: string }) {
    if (prev.at !== this.props.at && this.state.failed) this.setState({ failed: false });
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <Empty title={navigator.onLine === false ? 'This page needs a connection.' : 'This page stopped working.'}>
        <button className="btn" onClick={() => location.reload()}>
          Reload
        </button>
      </Empty>
    );
  }
}

function Offline() {
  const [off, setOff] = useState(navigator.onLine === false);
  useEffect(() => {
    const on = () => setOff(navigator.onLine === false);
    addEventListener('online', on);
    addEventListener('offline', on);
    return () => (removeEventListener('online', on), removeEventListener('offline', on));
  }, []);
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => {
    let t: ReturnType<typeof setTimeout>;
    const on = (e: Event) => {
      setNote((e as CustomEvent<string>).detail);
      clearTimeout(t);
      t = setTimeout(() => setNote(null), 3500);
    };
    addEventListener('oc-note', on);
    return () => (removeEventListener('oc-note', on), clearTimeout(t));
  }, []);
  if (note) return <div className="offline" role="alert">{note}</div>;
  return off ? <div className="offline" role="status">You’re offline. What you’ve already loaded still works.</div> : null;
}

function App() {
  const route = useRoute();
  // a canvas takes the whole screen: no bars, no dock
  if (route.name === 'canvas')
    return (
      <Guard at={route.id}>
        <Suspense fallback={<Spinner />}>
          <CanvasPage key={route.id} id={route.id} editKey={route.key} />
        </Suspense>
      </Guard>
    );
  return (
    <>
      <TopBar route={route} />
      <main className="main">
        <Guard at={JSON.stringify(route)}>
        <Suspense fallback={<Spinner />}>
        {route.name === 'feed' && <Feed key={route.q ?? ''} q={route.q} />}
        {route.name === 'boards' && <Boards key={route.board ?? ''} board={route.board} />}
        {route.name === 'thread' && <Thread key={`${route.board}/${route.id}`} board={route.board} id={route.id} />}
        {route.name === 'saved' && <Library key={route.collection ?? ''} collection={route.collection} />}
        {route.name === 'account' && <Account />}
        {route.name === 'admin' && <Admin key={route.tab ?? ''} tab={route.tab} />}
        {route.name === 'log' && <ModLog />}
        {route.name === 'canvases' && <Canvases />}
        {route.name === 'apps' && <Apps id={route.id} q={route.q} platform={route.platform} genre={route.genre} />}
        {route.name === 'pens' && <Pens />}
        {route.name === 'pen' && <PenPage key={route.id} id={route.id} editKey={route.key} />}
        {route.name === 'connect' && <Connect />}
        </Suspense>
        </Guard>
      </main>
      <PostSheet />
      <TileMenuHost />
      <Offline />
    </>
  );
}

loadSession();
installViewportVars();

// openchan.app/?q=… (browser search engines, shared links) opens that search
{
  const dq = new URLSearchParams(location.search).get('q');
  if (dq && location.pathname === '/' && !location.hash.replace(/^#\/?/, '')) history.replaceState(null, '', href.feed(dq));
}

installHistory();
installPinchGuard();
installWatch();
installMatch(
  (q) => (location.href = href.feed(q)),
  (message) => dispatchEvent(new CustomEvent('oc-note', { detail: message })),
);
// opens without a connection, and through a restart of the server (web/public/sw.js)
if ('serviceWorker' in navigator && location.protocol === 'https:') addEventListener('load', () => setTimeout(() => void navigator.serviceWorker.register('/sw.js').catch(() => {}), 3000), { once: true });

createRoot(document.getElementById('app')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
