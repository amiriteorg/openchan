import { lazy, StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import { Boards, Feed, Thread } from './pages';
import { PostSheet } from './post';
import { href, loadSession, useRoute } from './state';
import { Spinner, TileMenuHost, TopBar } from './ui';

// pages most visits never open load on their own, so the feed's first paint doesn't wait
// for them; once the feed is up they're fetched in idle time, so opening one is instant
const pages = {
  library: () => import('./library'),
  account: () => import('./account'),
  admin: () => import('./admin'),
  log: () => import('./log'),
  canvasPage: () => import('./canvasPage'),
  canvases: () => import('./canvases'),
};
const Library = lazy(() => pages.library().then((m) => ({ default: m.Library })));
const Account = lazy(() => pages.account().then((m) => ({ default: m.Account })));
const Admin = lazy(() => pages.admin().then((m) => ({ default: m.Admin })));
const ModLog = lazy(() => pages.log().then((m) => ({ default: m.ModLog })));
const CanvasPage = lazy(() => pages.canvasPage().then((m) => ({ default: m.CanvasPage })));
const Canvases = lazy(() => pages.canvases().then((m) => ({ default: m.Canvases })));
const idle = (cb: () => void) => (typeof requestIdleCallback === 'function' ? requestIdleCallback(cb, { timeout: 4000 }) : setTimeout(cb, 2500));
addEventListener('load', () => setTimeout(() => idle(() => Object.values(pages).forEach((load) => void load().catch(() => {}))), 2500), { once: true });
import { installViewportVars } from './viewport';
import { installHistory } from './history';
import { installPinchGuard } from './peek';

function App() {
  const route = useRoute();
  // a canvas takes the whole screen: no bars, no dock
  if (route.name === 'canvas')
    return (
      <Suspense fallback={<Spinner />}>
        <CanvasPage key={route.id} id={route.id} editKey={route.key} />
      </Suspense>
    );
  return (
    <>
      <TopBar route={route} />
      <main className="main">
        <Suspense fallback={<Spinner />}>
        {route.name === 'feed' && <Feed key={route.q ?? ''} q={route.q} />}
        {route.name === 'boards' && <Boards key={route.board ?? ''} board={route.board} />}
        {route.name === 'thread' && <Thread key={`${route.board}/${route.id}`} board={route.board} id={route.id} />}
        {route.name === 'saved' && <Library key={route.collection ?? ''} collection={route.collection} />}
        {route.name === 'account' && <Account />}
        {route.name === 'admin' && <Admin key={route.tab ?? ''} tab={route.tab} />}
        {route.name === 'log' && <ModLog />}
        {route.name === 'canvases' && <Canvases />}
        </Suspense>
      </main>
      <PostSheet />
      <TileMenuHost />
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

createRoot(document.getElementById('app')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
