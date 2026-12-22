import os from 'node:os';

/*
 * Whose picture gets the CPU next. Resizing, judging pictures for the index, disk reads
 * and name lookups all run on libuv's one thread pool; twenty-eight quality probes with
 * four resizes each used to fill it, and a tile that was already on disk waited seconds
 * behind them. So the pool has threads to spare (start.sh) and the heavy work, resizes,
 * takes turns here: at most one per core, what's on someone's screen first.
 */

/** 0: a visitor is waiting for it. 1: likely wanted next (prefetched). 2: background. */
export type Rank = 0 | 1 | 2;

export function makeTurns(slots: number, background: number) {
  const waiting: (() => void)[][] = [[], [], []];
  let running = 0;
  let runningBack = 0;
  const next = () => {
    while (running < slots) {
      const go = waiting[0].shift() ?? waiting[1].shift() ?? (runningBack < background ? waiting[2].shift() : undefined);
      if (!go) return;
      go();
    }
  };
  return {
    /** Run `work` when its turn comes. */
    turn<T>(rank: Rank, work: () => Promise<T>): Promise<T> {
      return new Promise<T>((resolve, reject) => {
        waiting[rank].push(() => {
          running++;
          if (rank === 2) runningBack++;
          // started inside a promise: a throw frees the slot like any other failure
          Promise.resolve()
            .then(work)
            .then(resolve, reject)
            .finally(() => {
              running--;
              if (rank === 2) runningBack--;
              next();
            });
        });
        next();
      });
    },
    load: () => ({ running, background: runningBack, waiting: waiting.map((w) => w.length) }),
  };
}

const cores = os.availableParallelism?.() ?? os.cpus().length;
export const { turn, load: turnLoad } = makeTurns(Math.max(2, cores), Math.max(1, Math.floor(cores * 0.6)));
