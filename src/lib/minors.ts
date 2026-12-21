/**
 * The one hard line in openchan's adult material: nothing sexual that involves,
 * or is labelled as involving, minors. Applied to every item marked adult, in
 * live results and in both indexes (README, "What it shows").
 *
 * Deliberately broad: a false positive costs one adult picture; a miss is not
 * acceptable. Terms are matched on word boundaries against titles, tags and
 * descriptions (and boorus' full tag lists, underscores read as spaces: Danbooru,
 * e621's "young" and "cub", Derpibooru's "foal", see sources.ts and moreSources.ts).
 */
const MINOR_TERMS =
  /(^|[^\p{L}\p{N}])(loli|lolis|lolicon|shota|shotacon|toddlercon|toddler|child|children|childs|kid|kids|kiddie|minor|minors|underage|under-age|preteen|pre-teen|tween|teen|teens|teenage|teenager|jailbait|schoolgirl|schoolgirls|school girl|schoolboy|school boy|school uniform|elementary school|middle school|junior high|infant|baby|babies|cub|cubs|foal|foals|young|aged down|age regression|serafuku|randoseru|kindergarten|preschool|elementary|buruma|school swimsuit|sukumizu|daughter|daughters|stepdaughter|stepdaughters|young girl|young boy|little girl|little boy|cunny|ddlg|pedo|pedophile|pedophilia|paedo|paedophile|pedobear|cp|csam|prepubescent|barely legal|young teen|high school|highschool|high schooler|joshi kousei|joshikousei|enfant|enfants|fillette|fillettes|jeune fille|jeunes filles|adolescente|adolescentes|adolescent|adolescents|niña|niñas|niño|niños|menor|menores|kinder|mädchen|jugendliche|minderjährig|minderjährige|schülerin|schülerinnen|ロリ|ショタ|児童|女子高生|女子中学生|中学生|小学生)(?=$|[^\p{L}\p{N}])/iu;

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
