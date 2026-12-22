import { describe, expect, it } from 'vitest';
import { makeTurns } from '../server/turns';

const later = (ms = 1) => new Promise((r) => setTimeout(r, ms));

describe('turns for picture work', () => {
  it('a visitor goes before prefetches, and both before background work', async () => {
    const { turn } = makeTurns(1, 1);
    const order: string[] = [];
    const job = (n: string) => async () => {
      order.push(n);
      await later();
    };
    await Promise.all([turn(2, job('first')), turn(2, job('back')), turn(1, job('warm')), turn(0, job('screen'))]);
    expect(order).toEqual(['first', 'screen', 'warm', 'back']);
  });
  it('background work never takes every slot, and nothing runs past the limit', async () => {
    const { turn, load } = makeTurns(4, 2);
    let back = 0;
    let peak = 0;
    const jobs = Array.from({ length: 10 }, () => turn(2, async () => {
      peak = Math.max(peak, ++back);
      await later(2);
      back--;
    }));
    let served = false;
    await turn(0, async () => void (served = true));
    expect(served).toBe(true);
    expect(load().waiting[2]).toBeGreaterThan(0);
    await Promise.all(jobs);
    expect(peak).toBe(2);
    expect(load()).toEqual({ running: 0, background: 0, waiting: [0, 0, 0] });
  });
  it('a failure frees its slot', async () => {
    const { turn } = makeTurns(1, 1);
    await expect(turn(0, () => Promise.reject(new Error('no')))).rejects.toThrow('no');
    await expect(turn(0, () => { throw new Error('sync'); })).rejects.toThrow('sync');
    await expect(turn(0, async () => 7)).resolves.toBe(7);
  });
});
