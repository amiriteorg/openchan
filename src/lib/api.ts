import type {
  IndexSearchResponse,
  IndexStartPayload,
  IndexStatusResponse,
  ModLogEntry,
  PublicBoard,
  PublicBoardCatalog,
  PublicBoardSummary,
  PublicPost,
  PublicThread,
  SearchResponse,
  SourceInfo,
  WebCrawlOptions,
} from '../types';
import { apiUrl } from './apiBase';

const cache = new Map<string, { at: number; data: SearchResponse }>();
const TTL = 10 * 60 * 1000;

export async function searchImages(
  query: string,
  page = 1,
  opts: { mature?: boolean; indexOnly?: boolean } = {},
): Promise<SearchResponse> {
  const key = `${query.trim().toLowerCase().replace(/\s+/g, ' ')}::${page}::${opts.mature ? 1 : 0}::${opts.indexOnly ? 1 : 0}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL) return hit.data;
  const params = new URLSearchParams({ q: query, page: String(page) });
  if (opts.mature) params.set('mature', '1');
  if (opts.indexOnly) params.set('indexOnly', '1');
  let res: Response;
  try {
    res = await fetch(apiUrl(`/api/search?${params.toString()}`));
  } catch {
    throw new Error('Could not reach the search server');
  }
  if (!res.ok) {
    let msg = `Search failed (${res.status})`;
    try {
      const body = (await res.json()) as { error?: string };
      if (body.error) msg = body.error;
    } catch {
      // ignore
    }
    throw new Error(msg);
  }
  const data = (await res.json()) as SearchResponse;
  cache.set(key, { at: Date.now(), data });
  if (cache.size > 70) {
    const first = cache.keys().next().value as string | undefined;
    if (first) cache.delete(first);
  }
  return data;
}

async function readError(res: Response): Promise<string> {
  let msg = `Request failed (${res.status})`;
  try {
    const body = (await res.json()) as { error?: string };
    if (body.error) msg = body.error;
  } catch {
    // ignore
  }
  return msg;
}

async function postJson<T>(url: string, body: unknown, headers?: Record<string, string>): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(headers ?? {}) },
      body: JSON.stringify(body ?? {}),
    });
  } catch {
    throw new Error('Could not reach the server');
  }
  if (!res.ok) throw new Error(await readError(res));
  return (await res.json()) as T;
}

export async function fetchSourcesInfo(): Promise<SourceInfo[]> {
  const res = await fetch(apiUrl('/api/sources'));
  if (!res.ok) throw new Error(await readError(res));
  const data = (await res.json()) as { sources: SourceInfo[] };
  return data.sources;
}

export async function fetchIndexStatus(): Promise<IndexStatusResponse> {
  const res = await fetch(apiUrl('/api/index/status'));
  if (!res.ok) throw new Error(await readError(res));
  return (await res.json()) as IndexStatusResponse;
}

export async function startCrawl(
  payload: IndexStartPayload,
): Promise<{ ok: boolean; message?: string; status: IndexStatusResponse }> {
  return postJson(apiUrl('/api/index/start'), payload);
}

export async function stopCrawl(): Promise<{ ok: boolean; status: IndexStatusResponse }> {
  return postJson(apiUrl('/api/index/stop'), {});
}

export async function startWebCrawl(
  payload: WebCrawlOptions,
): Promise<{ ok: boolean; message?: string; status: IndexStatusResponse }> {
  return postJson(apiUrl('/api/web/start'), payload);
}

export async function stopWebCrawl(): Promise<{ ok: boolean; status: IndexStatusResponse }> {
  return postJson(apiUrl('/api/web/stop'), {});
}

export async function clearIndex(): Promise<{ ok: boolean; status: IndexStatusResponse }> {
  return postJson(apiUrl('/api/index/clear'), {});
}

export async function searchIndex(params: {
  q?: string;
  tag?: string;
  source?: string;
  query?: string;
  orientation?: 'landscape' | 'portrait' | 'square';
  minDim?: number;
  sort?: 'relevance' | 'newest' | 'largest';
  mature?: boolean;
  limit?: number;
  offset?: number;
}): Promise<IndexSearchResponse> {
  const sp = new URLSearchParams();
  if (params.q) sp.set('q', params.q);
  if (params.tag) sp.set('tag', params.tag);
  if (params.source) sp.set('source', params.source);
  if (params.query) sp.set('query', params.query);
  if (params.orientation) sp.set('orientation', params.orientation);
  if (params.minDim) sp.set('minDim', String(params.minDim));
  if (params.sort && params.sort !== 'relevance') sp.set('sort', params.sort);
  if (params.mature) sp.set('mature', '1');
  if (params.limit) sp.set('limit', String(params.limit));
  if (params.offset) sp.set('offset', String(params.offset));
  const res = await fetch(apiUrl(`/api/index/search?${sp.toString()}`));
  if (!res.ok) throw new Error(await readError(res));
  return (await res.json()) as IndexSearchResponse;
}


/* ------------------------------------------------------------------ */
/* Public anonymous boards                                             */
/* ------------------------------------------------------------------ */

export interface PublicPostInput {
  name?: string;
  subject?: string;
  body?: string;
  imageUrl?: string;
  width?: number;
  height?: number;
  tripcode?: string;
  sage?: boolean;
}

export async function fetchPublicBoards(): Promise<PublicBoardSummary[]> {
  const res = await fetch(apiUrl('/api/public/boards'));
  if (!res.ok) throw new Error(await readError(res));
  const data = (await res.json()) as { boards: PublicBoardSummary[] };
  return data.boards;
}

export async function fetchPublicBoard(
  boardId: string,
  mature: boolean,
): Promise<PublicBoardCatalog> {
  const q = mature ? '?mature=1' : '';
  const res = await fetch(apiUrl(`/api/public/board/${encodeURIComponent(boardId)}${q}`));
  if (!res.ok) throw new Error(await readError(res));
  return (await res.json()) as PublicBoardCatalog;
}

export async function createPublicBoard(input: {
  id?: string;
  title: string;
  blurb?: string;
  rules?: string;
  nsfw?: boolean;
}): Promise<PublicBoard> {
  const data = await postJson<{ board: PublicBoard }>(apiUrl('/api/public/boards'), input);
  return data.board;
}

export async function createPublicThread(
  boardId: string,
  input: PublicPostInput,
): Promise<PublicThread> {
  const data = await postJson<{ thread: PublicThread }>(
    apiUrl(`/api/public/board/${encodeURIComponent(boardId)}/thread`),
    input,
  );
  return data.thread;
}

export async function replyPublicThread(
  boardId: string,
  threadId: string,
  input: PublicPostInput,
): Promise<PublicPost> {
  const data = await postJson<{ post: PublicPost }>(
    apiUrl(
      `/api/public/board/${encodeURIComponent(boardId)}/thread/${encodeURIComponent(threadId)}`,
    ),
    input,
  );
  return data.post;
}

export async function flagPublicPost(postId: string): Promise<PublicPost> {
  const data = await postJson<{ post: PublicPost }>(apiUrl('/api/public/post/flag'), { postId });
  return data.post;
}

export async function modPublicPost(
  input: {
    boardId: string;
    postId: string;
    action: 'remove' | 'restore' | 'collapse';
    reason: string;
  },
  modKey?: string,
): Promise<{ post: PublicPost; entry: ModLogEntry }> {
  return postJson(
    apiUrl('/api/public/mod'),
    input,
    modKey ? { 'X-Mod-Key': modKey } : undefined,
  );
}
