/**
 * Standalone OpenChan API: the same /api/* handler the Vite plugin mounts
 * (server/api.ts → apiMiddleware), on a plain node:http server, without Vite.
 *
 *   npm run api
 *   node --experimental-strip-types server/main.ts      (Node ≥ 22.15 / 23.6)
 *
 * Env: OPENCHAN_API_HOST (127.0.0.1), OPENCHAN_API_PORT (4174), OPENCHAN_DATA_DIR
 * (index db; default ./data). The image cache and public.json still live under
 * ./data of the working directory, so start it from the checkout.
 *
 * The process renames itself `openchan-api` (ps/pgrep -x/pkill -x see that name).
 */
import http from 'node:http';
import { registerHooks } from 'node:module';

// The server sources import each other without file extensions (bundler style).
// Node's type stripping needs real paths, so retry extensionless relative
// specifiers with `.ts`. Must run before the first server import below.
registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (err) {
      const relative = specifier.startsWith('./') || specifier.startsWith('../');
      const code = (err as { code?: string }).code;
      if (relative && code === 'ERR_MODULE_NOT_FOUND' && !/\.[cm]?[jt]sx?$/.test(specifier)) {
        return nextResolve(`${specifier}.ts`, context);
      }
      throw err;
    }
  },
});

// a stray rejection gets logged instead of taking the whole server (images, search, crawls)
// down — whether or not the quality worker runs (CI and tests switch it off)
process.on('unhandledRejection', (err) => console.error('[unhandled rejection]', err));

process.title = 'openchan-api';

const { apiMiddleware } = await import('./api');
const { adultIndex, indexStore } = await import('./indexStore');
const { publicStore } = await import('./publicStore');
const { savePools } = await import('./foryouApi');

const HOST = process.env.OPENCHAN_API_HOST || '127.0.0.1';
const PORT = Number(process.env.OPENCHAN_API_PORT) || 4174;

// Same as the Vite plugin's configResolved hook: open/warm the index at startup.
try {
  void indexStore.size;
} catch (err) {
  console.error('[api] index warm-up failed', err);
}

function notFound(res: http.ServerResponse) {
  res.statusCode = 404;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify({ error: 'Not found' }));
}

// Every request goes through apiMiddleware, as under Vite: handleApi starts the
// quality worker, the topic prewarm and the bulk-crawl resume on first use.
const server = http.createServer((req, res) => apiMiddleware(req, res, () => notFound(res)));
server.requestTimeout = 120_000;
server.headersTimeout = 30_000;
server.keepAliveTimeout = 65_000;

server.on('error', (err: NodeJS.ErrnoException) => {
  console.error(`[api] cannot listen on ${HOST}:${PORT}: ${err.code || err.message}`);
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  console.log(`[api] openchan-api listening on http://${HOST}:${PORT} (pid ${process.pid})`);
  // Vite preview saw traffic immediately (asset requests); here the first request
  // may be minutes away, so kick the background workers now.
  http
    .get({ host: HOST, port: PORT, path: '/api/health', timeout: 10_000 }, (r) => r.resume())
    .on('error', () => {});
});

// indexStore installs its own SIGINT/SIGTERM handlers that exit at once; replace
// them with a drain: stop accepting, finish in-flight requests (≤ 10 s), flush, exit.
let stopping = false;
function shutdown(sig: string) {
  if (stopping) return;
  stopping = true;
  console.log(`[api] ${sig}: draining`);
  const done = (code: number) => {
    try {
      publicStore.flush();
    } catch {
      // ignore
    }
    try {
      indexStore.flush();
      indexStore.close();
    } catch {
      // ignore
    }
    try {
      // the 18+ crawl's walk positions
      adultIndex.close();
    } catch {
      // ignore
    }
    process.exit(code);
  };
  // the home feed's pool, so the next start has it at once
  const pools = Promise.race([savePools().catch(() => {}), new Promise((r) => setTimeout(r, 16_000))]);
  server.close(() => void pools.then(() => done(0)));
  server.closeIdleConnections();
  setTimeout(() => {
    server.closeAllConnections();
    void pools.then(() => done(0));
  }, 10_000).unref();
}
for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.removeAllListeners(sig);
  process.on(sig, () => shutdown(sig));
}
