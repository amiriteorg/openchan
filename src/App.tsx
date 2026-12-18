import { lazy, Suspense } from 'react';
import { Shell } from './components/Shell';
import { Spinner } from './components/primitives';
import { useRoute } from './lib/router';

const BoardPage = lazy(() => import('./pages/BoardPage').then((m) => ({ default: m.BoardPage })));
const BoardsPage = lazy(() => import('./pages/BoardsPage').then((m) => ({ default: m.BoardsPage })));
const DiscoverPage = lazy(() => import('./pages/Discover').then((m) => ({ default: m.DiscoverPage })));
const IndexPage = lazy(() => import('./pages/IndexPage').then((m) => ({ default: m.IndexPage })));
const LibraryPage = lazy(() => import('./pages/Library').then((m) => ({ default: m.LibraryPage })));
const ChanPage = lazy(() => import('./pages/ChanPage').then((m) => ({ default: m.ChanPage })));

function Loading() {
  return (
    <div className="flex min-h-[50vh] items-center justify-center gap-2 text-sm text-ink/40">
      <Spinner className="h-4 w-4" /> Loading…
    </div>
  );
}

export default function App() {
  const route = useRoute();

  if (route.name === 'board') {
    return (
      <Suspense fallback={<Loading />}>
        <BoardPage boardId={route.id} />
      </Suspense>
    );
  }

  return (
    <Shell route={route}>
      <Suspense fallback={<Loading />}>
        {route.name === 'discover' && <DiscoverPage query={route.q} />}
        {route.name === 'public' && <ChanPage />}
        {route.name === 'boards' && <BoardsPage />}
        {route.name === 'library' && <LibraryPage />}
        {route.name === 'index' && <IndexPage />}
      </Suspense>
    </Shell>
  );
}
