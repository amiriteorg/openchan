import { Worker } from 'node:worker_threads';
import { hit } from './rules';

/**
 * Writes to the index on a thread of its own: crawl results (tagging, judging,
 * categorising every picture) and quality-check results. On the API's thread these
 * were most of its work, and every request waited behind them. The thread holds its
 * own connection to the same database; SQLite lets one writer in at a time and both
 * sides keep their transactions short.
 */
type Job = { resolve: (v: unknown) => void; reject: (e: Error) => void; progress?: (p: unknown) => void };

export class WriterClient {
  private w: Worker | null = null;
  private jobs = new Map<number, Job>();
  private seq = 0;
  private file: string;
  private onCount: (n: number) => void;

  constructor(file: string, onCount: (n: number) => void) {
    this.file = file;
    this.onCount = onCount;
  }

  start() {
    if (this.w) return this.w;
    const w = new Worker(new URL('./indexWriterWorker.ts', import.meta.url), { workerData: { file: this.file } });
    w.unref();
    w.on('message', (m: { id: number; ok: boolean; r?: unknown; error?: string; count?: number; hits?: [string, number][]; progress?: unknown }) => {
      for (const [id, n] of m.hits ?? []) hit(id, n);
      if (typeof m.count === 'number') this.onCount(m.count);
      const job = this.jobs.get(m.id);
      if (!job) return;
      if (m.progress !== undefined) {
        job.progress?.(m.progress);
        return;
      }
      this.jobs.delete(m.id);
      if (m.ok) job.resolve(m.r);
      else job.reject(new Error(m.error || 'writer failed'));
    });
    const down = (err?: unknown) => {
      if (this.w !== w) return;
      this.w = null;
      if (err) console.error('[index] writer thread stopped', err);
      for (const job of this.jobs.values()) job.reject(new Error('writer stopped'));
      this.jobs.clear();
    };
    w.on('error', down);
    w.on('exit', () => down());
    this.w = w;
    return w;
  }

  run<T>(op: 'add' | 'quality' | 'sweep' | 'prio', payload: unknown, progress?: (p: unknown) => void): Promise<T> {
    const w = this.start();
    const id = ++this.seq;
    return new Promise<T>((resolve, reject) => {
      this.jobs.set(id, { resolve: resolve as (v: unknown) => void, reject, progress });
      w.postMessage({ id, op, payload });
    });
  }

  close() {
    const w = this.w;
    this.w = null;
    void w?.terminate();
  }
}
