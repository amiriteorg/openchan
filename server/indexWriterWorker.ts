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
const { CONTENT_RULES_VERSION } = await import('../src/lib/contentTags');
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

// keep the write-ahead log from growing without end (see IndexStore.truncateWalIfBig)
setInterval(() => {
  chain = chain.then(() => {
    const r = store.truncateWalIfBig();
    if (r && r.after >= r.before) console.error(`[index writer] log not reset (${Math.round(r.before / 1048576)} MB, ${r.ms} ms)`);
    else if (r && r.ms > 1000) console.error(`[index writer] log reset from ${Math.round(r.before / 1048576)} MB in ${r.ms} ms`);
  });
}, 30_000).unref();

/**
 * The content sweep: a batch of 200 at a time, each queued behind the jobs already
 * waiting, so crawl results and quality checks keep flowing while millions of rows
 * are read. Progress goes back to the API process now and then.
 */
async function sweep(id: number, opts: { unmark?: boolean; resume?: boolean }) {
  type St = Parameters<InstanceType<typeof IndexStore>['sweepBatch']>[1];
  const st: St = { running: true, startedAt: Date.now(), checked: 0, total: store.size, removed: 0, mature: 0, unmarked: 0, warned: 0, unwarned: 0 };
  let after = 0;
  let told = 0;
  // a sweep for a new rules version picks up where a restart interrupted it (an hour's reading)
  type Resume = { version: number; after: number; st: St };
  const version = CONTENT_RULES_VERSION;
  const saved = opts.resume ? store.getMeta<Resume>('contentSweep:resume') : undefined;
  if (saved?.version === version && saved.after > 0) {
    after = saved.after;
    Object.assign(st, saved.st, { running: true, total: store.size });
  }
  try {
    for (;;) {
      // a turn of up to ~400 ms, then the crawl results queued meanwhile get theirs
      const next = await (chain = chain
        .then(() => {
          const t0 = performance.now();
          let at: number | null = after;
          while (at !== null && performance.now() - t0 < 400) {
            const n: number | null = store.sweepBatch(at, st, opts);
            if (n === null) return at === after ? null : at;
            at = n;
          }
          return at;
        })
        .catch((err) => {
          console.error('[index writer] sweep batch failed:', err instanceof Error ? err.message : err);
          return after + 200;
        }));
      if (next === null) break;
      after = next as number;
      if (Date.now() - told > 2000) {
        told = Date.now();
        parentPort!.postMessage({ id, ok: true, progress: { ...st } });
        store.setMeta('contentSweep:resume', { version, after, st } satisfies Resume);
      }
      // and a rest: reading the whole table pushes searches' pages out of memory
      await new Promise((r) => setTimeout(r, 300));
    }
    store.setMeta('contentSweep:resume', null);
  } finally {
    store.finishSweep(st);
  }
  parentPort!.postMessage({ id, ok: true, r: st, count: store.size, hits: drainHits() });
}

parentPort!.on('message', (m: { id: number; op: 'add' | 'quality' | 'sweep' | 'prio'; payload: unknown }) => {
  if (m.op === 'sweep') {
    sweep(m.id, (m.payload ?? {}) as { unmark?: boolean; resume?: boolean }).catch((err) =>
      parentPort!.postMessage({ id: m.id, ok: false, error: err instanceof Error ? err.message : String(err), hits: drainHits() }),
    );
    return;
  }
  chain = chain.then(async () => {
    try {
      if (m.op === 'prio') {
        store.prioritize(m.payload as string[]);
        parentPort!.postMessage({ id: m.id, ok: true });
        return;
      }
      const r = m.op === 'add' ? await addMany(m.payload as Parameters<typeof addMany>[0]) : await applyQuality(m.payload as [string, Quality][]);
      parentPort!.postMessage({ id: m.id, ok: true, r, count: store.size, hits: drainHits() });
    } catch (err) {
      parentPort!.postMessage({ id: m.id, ok: false, error: err instanceof Error ? err.message : String(err), hits: drainHits() });
    }
  });
});
