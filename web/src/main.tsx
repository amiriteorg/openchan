import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import { Boards, Feed, Saved, Thread } from './pages';
import { Account } from './account';
import { loadSession, useRoute } from './state';
import { TopBar } from './ui';

function App() {
  const route = useRoute();
  return (
    <>
      <TopBar route={route} />
      <main className="main">
        {route.name === 'feed' && <Feed key={route.q ?? ''} q={route.q} />}
        {route.name === 'boards' && <Boards key={route.board ?? ''} board={route.board} />}
        {route.name === 'thread' && <Thread key={`${route.board}/${route.id}`} board={route.board} id={route.id} />}
        {route.name === 'saved' && <Saved />}
        {route.name === 'account' && <Account />}
      </main>
    </>
  );
}

loadSession();

createRoot(document.getElementById('app')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
