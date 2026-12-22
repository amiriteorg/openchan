import type { SourceOutcome } from './sources';

/*
 * What each source said to one page of one search, kept for a few minutes.
 *
 * A page goes out once most sources have answered. The slow ones (WikiArt, the Internet
 * Archive and Desuarchive miss nearly every cut-off) used to be asked again from zero when
 * the page was put together again, and were late again. Now a second ask picks up the answer
 * that has come in since, or keeps waiting on the same request; and what came too late for
 * page 1 joins page 2.
 */

const KEEP_MS = 3 * 60_000;
/** a source that failed is left alone this long, then asked again */
const KEEP_FAILED_MS = 20_000;
const MAX_PAGES = 40;

export class Answers {
  readonly at = Date.now();
  private asked = new Map<string, Promise<SourceOutcome>>();
  private came = new Map<string, { at: number; outcome: SourceOutcome }>();
  /** sources the page went out without */
  private missed = new Set<string>();

  /** The request already made to this source, unless it failed a while ago. */
  get(id: string): Promise<SourceOutcome> | undefined {
    const got = this.came.get(id);
    if (got?.outcome.error && Date.now() - got.at > KEEP_FAILED_MS) return undefined;
    return this.asked.get(id);
  }

  set(id: string, job: Promise<SourceOutcome>) {
    this.asked.set(id, job);
    this.came.delete(id);
    void job.then((outcome) => this.asked.get(id) === job && this.came.set(id, { at: Date.now(), outcome }), () => this.asked.delete(id));
  }

  sentWithout(ids: string[]) {
    this.missed = new Set(ids);
  }

  /** What came in after the page went out: for the next page. */
  late(): SourceOutcome[] {
    return [...this.missed].map((id) => this.came.get(id)?.outcome).filter((o): o is SourceOutcome => !!o?.items.length);
  }
}

const pages = new Map<string, Answers>();

/** The answers so far to this page (`key`), or a fresh book for it. */
export function answersFor(key: string): Answers {
  const have = answersIfAny(key);
  if (have) return have;
  const fresh = new Answers();
  pages.set(key, fresh);
  while (pages.size > MAX_PAGES) pages.delete(pages.keys().next().value as string);
  return fresh;
}

export function answersIfAny(key: string): Answers | undefined {
  const have = pages.get(key);
  if (have && Date.now() - have.at > KEEP_MS) {
    pages.delete(key);
    return undefined;
  }
  return have;
}
