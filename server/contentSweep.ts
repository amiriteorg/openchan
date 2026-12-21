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

export function startSweep(reason: string): boolean {
  if (running) {
    again = reason;
    return false;
  }
  running = (async () => {
    let why = reason;
    for (;;) {
      const t0 = Date.now();
      // the 18+ index first: it's where a new minors word matters, and it's the smaller one
      const adult = await adultIndex.sweep({ unmark: false });
      const main = await indexStore.sweep();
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
  if (!done(indexStore.lastSweep()) || !done(adultIndex.lastSweep())) startSweep(`rules version ${CONTENT_RULES_VERSION}`);
}

let timer: ReturnType<typeof setTimeout> | undefined;
onRuleChange((id) => {
  if (!CONTENT_RULES.has(id)) return;
  clearTimeout(timer);
  timer = setTimeout(() => startSweep(`rule “${id}” changed`), 10_000);
  timer.unref?.();
});
