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

type Method = 'search' | 'similar' | 'nextToProbe' | 'sample' | 'byHash' | 'docFreq' | 'countQuality' | 'countAll' | 'countKeys' | 'topTags';
parentPort!.on('message', (m: { id: number; method: Method; args: unknown[] }) => {
  try {
    const call = store[m.method] as (...a: unknown[]) => unknown;
    parentPort!.postMessage({ id: m.id, ok: true, r: call.apply(store, m.args) });
  } catch (err) {
    parentPort!.postMessage({ id: m.id, ok: false, error: err instanceof Error ? err.message : String(err) });
  }
});
