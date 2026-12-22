import { Worker } from 'node:worker_threads';

/**
 * Index searches on threads of their own. node:sqlite is synchronous: a search for a
 * common word ("blue", "house") ranks hundreds of thousands of matches, 1–5 s during
 * which the API answered nothing else — every visitor's images and pages waited.
 * Each reader thread holds its own read-only connection to the same database file.
 */
export type ReaderMethod = 'search' | 'similar' | 'nextToProbe' | 'sample' | 'byHash' | 'docFreq';
type Job = { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout; worker: Slot };
type Slot = { w: Worker; busy: number; dead: boolean };

export class ReaderPool {
  private slots: Slot[] = [];
  /** background reads (the quality probe's next batch) get a thread of their own: a slow one
   * held a search thread for up to 20 s, and every search sent to that thread waited behind it */
  private bg: Slot | null = null;
  private jobs = new Map<number, Job>();
  private seq = 0;

  private file: string;
  private size: number;

  constructor(file: string, size: number) {
    this.file = file;
    this.size = size;
  }

  private spawn(): Slot {
    const w = new Worker(new URL('./indexReaderWorker.ts', import.meta.url), { workerData: { file: this.file } });
    w.unref();
    const slot: Slot = { w, busy: 0, dead: false };
    w.on('message', (m: { id: number; ok: boolean; r?: unknown; error?: string }) => {
      const job = this.jobs.get(m.id);
      if (!job) return;
      this.jobs.delete(m.id);
      clearTimeout(job.timer);
      slot.busy--;
      if (m.ok) job.resolve(m.r);
      else job.reject(new Error(m.error || 'reader failed'));
    });
    const down = (err?: unknown) => {
      if (slot.dead) return;
      slot.dead = true;
      if (err) console.error('[index] reader thread stopped', err);
      for (const [id, job] of this.jobs)
        if (job.worker === slot) {
          this.jobs.delete(id);
          clearTimeout(job.timer);
          job.reject(new Error('reader stopped'));
        }
    };
    w.on('error', down);
    w.on('exit', () => down());
    return slot;
  }

  /** Start the threads now, so the first search doesn't wait for one to boot. */
  warm() {
    this.slots = this.slots.filter((s) => !s.dead);
    while (this.slots.length < this.size) this.slots.push(this.spawn());
  }

  run<T>(method: ReaderMethod, args: unknown[], timeoutMs = 20_000): Promise<T> {
    this.warm();
    let slot: Slot;
    if (method === 'nextToProbe' || method === 'sample') {
      if (!this.bg || this.bg.dead) this.bg = this.spawn();
      slot = this.bg;
    } else slot = this.slots.reduce((a, b) => (b.busy < a.busy ? b : a));
    const id = ++this.seq;
    slot.busy++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        // a runaway query: that thread is replaced, the caller falls back
        this.jobs.delete(id);
        slot.dead = true;
        void slot.w.terminate();
        reject(new Error('reader timed out'));
      }, timeoutMs);
      this.jobs.set(id, { resolve: resolve as (v: unknown) => void, reject, timer, worker: slot });
      slot.w.postMessage({ id, method, args });
    });
  }

  close() {
    for (const s of this.slots) void s.w.terminate();
    if (this.bg) void this.bg.w.terminate();
    this.slots = [];
    this.bg = null;
  }
}
