/**
 * A read-only index connection on its own thread (see indexReader.ts). Module hooks
 * are per thread: register the extensionless-import resolver again before loading
 * the index code.
 */
import { registerHooks } from 'node:module';
import { parentPort, workerData } from 'node:worker_threads';

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (err) {
      const relative = specifier.startsWith('./') || specifier.startsWith('../');
      if (relative && (err as { code?: string }).code === 'ERR_MODULE_NOT_FOUND' && !/\.[cm]?[jt]sx?$/.test(specifier)) {
        return nextResolve(`${specifier}.ts`, context);
      }
      throw err;
    }
  },
});

const { IndexStore } = await import('./indexStore');
const store = new IndexStore(workerData.file as string, { readOnly: true });

parentPort!.on('message', (m: { id: number; method: 'search' | 'similar' | 'nextToProbe'; args: unknown[] }) => {
  try {
    const r =
      m.method === 'search'
        ? store.search(m.args[0] as Parameters<typeof store.search>[0])
        : m.method === 'nextToProbe'
          ? store.nextToProbe(m.args[0] as number)
          : store.similar(m.args[0] as string, m.args[1] as Parameters<typeof store.similar>[1]);
    parentPort!.postMessage({ id: m.id, ok: true, r });
  } catch (err) {
    parentPort!.postMessage({ id: m.id, ok: false, error: err instanceof Error ? err.message : String(err) });
  }
});
