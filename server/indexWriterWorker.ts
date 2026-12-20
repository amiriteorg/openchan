/**
 * The index's writer thread (see indexWriter.ts). Jobs run one after another, each
 * in short transactions, so the API process can always get its own writes in.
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
const { reloadSettingsIfChanged } = await import('./adminSettings');
const { refreshRules, drainHits } = await import('./rules');
type Quality = Parameters<InstanceType<typeof IndexStore>['applyQuality']>[1];
type Item = Parameters<InstanceType<typeof IndexStore>['add']>[0];

const store = new IndexStore(workerData.file as string, { writer: true });
// takedowns and rule changes saved by the API process apply here too
setInterval(() => reloadSettingsIfChanged() && refreshRules(), 2000).unref();

const breathe = () => new Promise((r) => setImmediate(r));

async function addMany(p: { items: Item[]; query: string; page: number }): Promise<number> {
  let added = 0;
  for (let i = 0; i < p.items.length; i += 16) {
    if (i) await breathe();
    const t0 = performance.now();
    try {
      store.transaction(() => {
        for (const it of p.items.slice(i, i + 16)) if (store.add(it, p.query, p.page)) added++;
      });
      const ms = performance.now() - t0;
      if (ms > 400) console.error(`[index writer] slow add slice: ${Math.round(ms)} ms (${p.query})`);
    } catch (err) {
      console.error('[index writer] add failed:', err instanceof Error ? err.message : err);
    }
  }
  return added;
}

async function applyQuality(batch: [string, Quality][]): Promise<number> {
  for (let i = 0; i < batch.length; i += 8) {
    if (i) await breathe();
    const t0 = performance.now();
    try {
      store.transaction(() => {
        for (const [id, q] of batch.slice(i, i + 8)) {
          try {
            store.applyQuality(id, q);
          } catch (err) {
            console.error('[index writer] quality not recorded', id, err instanceof Error ? err.message : err);
          }
        }
      });
      const ms = performance.now() - t0;
      if (ms > 400) console.error(`[index writer] slow quality slice: ${Math.round(ms)} ms`);
    } catch (err) {
      console.error('[index writer] quality batch failed:', err instanceof Error ? err.message : err);
    }
  }
  return batch.length;
}

let chain: Promise<unknown> = Promise.resolve();
parentPort!.on('message', (m: { id: number; op: 'add' | 'quality'; payload: unknown }) => {
  chain = chain.then(async () => {
    try {
      const r = m.op === 'add' ? await addMany(m.payload as Parameters<typeof addMany>[0]) : await applyQuality(m.payload as [string, Quality][]);
      parentPort!.postMessage({ id: m.id, ok: true, r, count: store.size, hits: drainHits() });
    } catch (err) {
      parentPort!.postMessage({ id: m.id, ok: false, error: err instanceof Error ? err.message : String(err), hits: drainHits() });
    }
  });
});
