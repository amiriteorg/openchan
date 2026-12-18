import { useEffect, useState } from 'react';

export type Route =
  | { name: 'discover'; q?: string }
  | { name: 'library' }
  | { name: 'boards' }
  | { name: 'index' }
  | { name: 'board'; id: string }
  | { name: 'public'; boardId?: string; threadId?: string };

function parseHash(): Route {
  const raw = window.location.hash.replace(/^#\/?/, '');
  const [pathPart, queryPart] = raw.split('?');
  const params = new URLSearchParams(queryPart || '');
  const segments = pathPart.split('/').filter(Boolean);
  if (segments[0] === 'library') return { name: 'library' };
  if (segments[0] === 'boards') return { name: 'boards' };
  if (segments[0] === 'index') return { name: 'index' };
  if (segments[0] === 'public') {
    return {
      name: 'public',
      boardId: segments[1] ? decodeURIComponent(segments[1]) : undefined,
      threadId: segments[2] ? decodeURIComponent(segments[2]) : undefined,
    };
  }
  if (segments[0] === 'board' && segments[1]) {
    return { name: 'board', id: decodeURIComponent(segments[1]) };
  }
  const q = params.get('q');
  return { name: 'discover', q: q ? q : undefined };
}

export function navigate(hash: string) {
  const target = hash.startsWith('#') ? hash : `#${hash}`;
  if (window.location.hash === target) {
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    return;
  }
  window.location.hash = target;
}

export function discoverHash(q?: string): string {
  return q ? `#/discover?q=${encodeURIComponent(q)}` : '#/discover';
}

export function boardHash(id: string): string {
  return `#/board/${encodeURIComponent(id)}`;
}

export function publicHash(boardId?: string, threadId?: string): string {
  if (!boardId) return '#/public';
  return `#/public/${encodeURIComponent(boardId)}${threadId ? `/${encodeURIComponent(threadId)}` : ''}`;
}

export function useRoute(): Route {
  const [route, setRoute] = useState<Route>(() => parseHash());
  useEffect(() => {
    if (!window.location.hash) {
      window.history.replaceState(null, '', '#/discover');
    }
    const onChange = () => {
      setRoute(parseHash());
      window.scrollTo({ top: 0 });
    };
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);
  return route;
}
