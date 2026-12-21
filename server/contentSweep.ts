import { adultIndex, indexStore } from './indexStore';
import { CONTENT_RULES_VERSION } from '../src/lib/contentTags';
import { CONTENT_RULES, onRuleChange } from './rules';

/*
 * Keeps stored pictures in step with the content rules: after a deploy that
 * changes the word lists (CONTENT_RULES_VERSION) and a few seconds after an
 * admin edits a content rule, both indexes are judged again in the background.
 */

let running: Promise<void> | null = null;
let again = '';

export function startSweep(reason: string, opts: { resume?: boolean } = {}): boolean {
  if (running) {
    again = reason;
    return false;
  }
  running = (async () => {
    let why = reason;
    let resume = !!opts.resume;
    for (;;) {
      const t0 = Date.now();
      // the 18+ index first: it's where a new minors word matters, and it's the smaller one
      // (an index already done for this rules version is skipped when resuming after a restart)
      const done = (v?: { version?: number }) => resume && v?.version === CONTENT_RULES_VERSION;
      const skip = { checked: 0, removed: 0, mature: 0, unmarked: 0, warned: 0, unwarned: 0 };
      const adult = done(adultIndex.lastSweep()) ? skip : await adultIndex.sweep({ unmark: false, resume });
      const main = done(indexStore.lastSweep()) ? skip : await indexStore.sweep({ resume });
      resume = false;
      console.log(
        `[content] re-checked ${main.checked + adult.checked} pictures (${why}) in ${Math.round((Date.now() - t0) / 1000)}s: ` +
          `${main.removed + adult.removed} removed, ${main.mature + adult.mature} newly 18+, ${main.unmarked} 18+ taken back, ${main.warned + adult.warned} warned, ${main.unwarned + adult.unwarned} warnings taken back`,
      );
      if (!again) break;
      why = again;
      again = '';
    }
  })()
    .catch((err) => console.error('[content] re-check failed', err))
    .finally(() => {
      running = null;
    });
  return true;
}

export function sweepStatus() {
  return {
    version: CONTENT_RULES_VERSION,
    running: !!running,
    main: indexStore.sweepState ?? indexStore.lastSweep() ?? null,
    adult: adultIndex.sweepState ?? adultIndex.lastSweep() ?? null,
  };
}

/** At boot: once per rules version. */
export function sweepIfRulesChanged() {
  const done = (v?: { version?: number }) => v?.version === CONTENT_RULES_VERSION;
  if (!done(indexStore.lastSweep()) || !done(adultIndex.lastSweep())) startSweep(`rules version ${CONTENT_RULES_VERSION}`, { resume: true });
}

let timer: ReturnType<typeof setTimeout> | undefined;
onRuleChange((id) => {
  if (!CONTENT_RULES.has(id)) return;
  clearTimeout(timer);
  timer = setTimeout(() => startSweep(`rule “${id}” changed`), 10_000);
  timer.unref?.();
});
