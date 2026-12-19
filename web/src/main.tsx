import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import { Boards, Feed, Thread } from './pages';
import { Library } from './library';
import { PostSheet } from './post';
import { Account } from './account';
import { Admin } from './admin';
import { ModLog } from './log';
import { CanvasPage } from './canvasPage';
import { Canvases } from './canvases';
import { href, loadSession, useRoute } from './state';
import { TopBar } from './ui';
import { installViewportVars } from './viewport';
import { installHistory } from './history';

function App() {
  const route = useRoute();
  // a canvas takes the whole screen: no bars, no dock
  if (route.name === 'canvas') return <CanvasPage key={route.id} id={route.id} editKey={route.key} />;
  return (
    <>
      <TopBar route={route} />
      <main className="main">
        {route.name === 'feed' && <Feed key={route.q ?? ''} q={route.q} />}
        {route.name === 'boards' && <Boards key={route.board ?? ''} board={route.board} />}
        {route.name === 'thread' && <Thread key={`${route.board}/${route.id}`} board={route.board} id={route.id} />}
        {route.name === 'saved' && <Library key={route.collection ?? ''} collection={route.collection} />}
        {route.name === 'account' && <Account />}
        {route.name === 'admin' && <Admin key={route.tab ?? ''} tab={route.tab} />}
        {route.name === 'log' && <ModLog />}
        {route.name === 'canvases' && <Canvases />}
      </main>
      <PostSheet />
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

createRoot(document.getElementById('app')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
