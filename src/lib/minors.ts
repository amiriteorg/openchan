/**
 * The one hard line in openchan's adult material: nothing sexual that involves,
 * or is labelled as involving, minors. Applied to every item marked adult, in
 * live results and in both indexes (README, "What it shows").
 *
 * Deliberately broad: a false positive costs one adult picture; a miss is not
 * acceptable. Terms are matched on word boundaries against titles, tags and
 * descriptions (and Danbooru's full tag lists, see sources.ts).
 */
const MINOR_TERMS =
  /(^|[^\p{L}\p{N}])(loli|lolis|lolicon|shota|shotacon|toddlercon|toddler|child|children|childs|kid|kids|kiddie|minor|minors|underage|under-age|preteen|pre-teen|tween|teen|teens|teenage|teenager|jailbait|schoolgirl|schoolgirls|school girl|schoolboy|school boy|school uniform|elementary school|middle school|junior high|infant|baby|babies|cub|young girl|young boy|little girl|little boy|ロリ|ショタ|児童)(?=$|[^\p{L}\p{N}])/iu;

/** Extra words from the admin panel's Rules (stricter only: the built-in list always applies). */
let extra: RegExp | null = null;
export function setExtraMinorTerms(words: string[]) {
  const w = words.map((x) => x.trim()).filter(Boolean).map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  extra = w.length ? new RegExp(`(^|[^\\p{L}\\p{N}])(${w.join('|')})(?=$|[^\\p{L}\\p{N}])`, 'iu') : null;
}

export function minorRisk(text: string): boolean {
  return MINOR_TERMS.test(text) || !!extra?.test(text);
}

/** An adult item that must never be shown or indexed. */
export function forbiddenAdult(it: { mature?: boolean; title?: string; description?: string; tags?: string[] }): boolean {
  if (!it.mature) return false;
  return minorRisk(`${it.title ?? ''} ${it.description ?? ''} ${(it.tags ?? []).join(' ')}`);
}
