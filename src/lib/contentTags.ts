import { classifyMature } from './webCrawl';
import { minorRisk } from './minors';

/*
 * One pass that decides how a picture is shown, used everywhere a picture
 * enters or leaves openchan (live sources, both indexes, the serving filter,
 * the backfill sweep), so nothing depends on which door it came through:
 *
 * - 18+ (sexual): hidden unless the switch is on (webCrawl.ts classifier);
 * - forbidden: sexual and near minors, never shown or kept (minors.ts);
 * - a warning: graphic material (death, injury, violence, medical, self-harm,
 *   animal death), shown to everyone blurred under the label, one tap away.
 *
 * Verdicts are sticky: a source's own rating or label is never undone here,
 * only added to. Everything is word and phrase matching on the picture's own
 * text (title, description, tags), with weights, so one ambiguous word never
 * decides alone: “hanging scroll”, “blood pressure”, “executed in oil” and a
 * “double-breasted coat” stay what they are.
 */

export interface Taggable {
  mature?: boolean;
  warning?: string;
  title?: string;
  description?: string;
  tags?: string[];
  /** set when the warning came from our own reading of the words */
  warnedByWords?: boolean;
  /** the searches that found it (index items) */
  queries?: string[];
  thumbUrl?: string;
  fullUrl?: string;
  originalUrl?: string;
  pageUrl?: string;
  sourceName?: string;
}

/* ------------------------------------------------------------------ */
/* Graphic material                                                    */
/* ------------------------------------------------------------------ */

export type GraphicKind = 'death' | 'violence' | 'injury' | 'medical' | 'self-harm' | 'animal';

export const GRAPHIC_LABEL: Record<GraphicKind, string> = {
  death: 'Graphic: death',
  violence: 'Graphic: violence',
  injury: 'Graphic: injury',
  medical: 'Medical',
  'self-harm': 'Self-harm',
  animal: 'Animal death',
};

/** Phrases that look graphic but aren't: removed before scoring. */
const BENIGN =
  /\b(blood ?(pressure|vessels?|cells?|circulation|tests?|samples?|donors?|donations?|drives?|banks?|types?|groups?|sugar|glucose|orange|oranges|moon|lines?|brothers|red)|bloodhounds?|bloodlines?|hanging (scrolls?|lamps?|lights?|plants?|baskets?|gardens?|bridges?|textiles?|covers?|panels?|signs?|chairs?|shelf|shelves|valley|rock)|wall[- ]hangings?|(executed|execution) (in|by|with|of the (design|work|painting|drawing))|dead ?(lines?|lifts?|pan|wood|ends?|bolts?|stock|sea|weight|heat|letters?|leaves|flowers?|trees?|branches|wood|man'?s (switch|fingers)|nettles?)|deathcore|death (metal|valley|star|cap)|day of the dead|d[ií]a de (los )?muertos|grateful dead|walking dead|dead or alive|killer (whales?|apps?|bees?|heels)|shooting (stars?|range|script|schedule|locations?|days?|brake)|photo ?shoots?|bath ?bombs?|bomb(er)? jackets?|surgical (masks?|gloves?|steel|instruments?|tools?|scissors|tape)|plastic surgery|(cold|star|tug of|trade|price|console|culture|flame|bidding|format|word) wars?|war ?(paint|horse|hammer|games?|bonds?|posters?|memorial|museum|cemetery|room)|breast ?(cancer awareness|feeding|stroke|plate|pocket)|victims? of (fashion|love|circumstance)|massacre (of the innocents)|killing it|slaughtered it|crime (novels?|fiction|thriller|scene tape|drama)|wound (around|round|with|onto|on|in|into|together|tightly)|dead horse (ranch|point|bay)|gore[- ]?tex|al gore|gore (house|lane|road|street|vidal|park|bay|point)|scars? (tissue)|fire ?(wound)|wound (up|down)|dissected (leaf|leaves|map)|carcass (?:frame|frames))\b/gi;

/** Paintings, prints, diagrams and objects: depicted, not documented. */
const ARTWORK =
  /\b(paintings?|oil on (canvas|panel|board|wood)|tempera|frescos?|engravings?|etchings?|lithographs?|woodcuts?|mezzotints?|aquatints?|watercolou?rs?|drawings?|sketch(es)?|illustrations?|illustrated|diagrams?|charts?|plates? \d+|plate|manuscripts?|miniatures?|icons?|altarpieces?|tapestr(y|ies)|sculptures?|statues?|statuettes?|figurines?|reliefs?|carvings?|busts?|medals?|coins?|ceramics?|porcelain|vases?|chalk|graphite|pen and ink|ink on paper|gouache|pastels?|infographics?|textbooks?|anatomical models?|wax models?|models? of|posters?|book covers?|comics?|manga|anime|cartoons?|illustration art)\b/i;

/** [kind, weight, pattern]: weight 4 alone is enough, 2 needs company. */
const GRAPHIC_TERMS: [GraphicKind, number, RegExp][] = [
  // explicit markers
  ['injury', 6, /(#gore\b|\bgore (warning|content|tw|cw|art|photos?|videos?|footage|pics?)\b|\b(extreme|graphic|body|blood and) gore\b|\bgory\b|\bgruesome\b|\bnsfl\b|\bgraphic (content|footage|images?) (warning|ahead)\b|\b(warning|tw|cw)[:\s-]+graphic\b|\bgraphic warning\b|\bviewer discretion\b|\bdisturbing (images?|content|footage)\b)/i],
  // death
  ['death', 4, /\b(corpses?|cadavers?|dead bod(y|ies)|bod(y|ies) of (the )?(dead|deceased|victims?|soldiers?|civilians?|prisoners?)|body bags?|mass graves?|war dead|killed in action|mortuary|autops(y|ies)|post[- ]?mortem (photos?|photographs?|portraits?)|lynch(ed|ings?)|hanged (men|man|woman|women|bodies|prisoners?)|public (executions?|hangings?)|firing squad|executed (prisoners?|civilians?|rebels?|partisans?|men|women|soldiers?|hostages?)|beheaded|beheadings?|decapitat(ed|ion|ions|ing)|dead (soldiers?|civilians?|men|man|women|woman|children|child|people|prisoners?|victims?|bab(y|ies)|infants?|refugees?|migrants?|protesters?)|charred (bod(y|ies)|remains)|burned bod(y|ies)|human remains|skeletal remains|exhumed (bod(y|ies)|remains|corpses?|graves?))\b/i],
  ['death', 2, /\b(lying dead|morgue|deceased|the dead|died|dying|fatalit(y|ies)|death toll|death camps?|concentration camps?|holocaust|famine victims?|starved to death|drowned|electric chair|gallows|guillotine|executions?)\b/i],
  // violence
  ['violence', 4, /\b(murder victims?|shooting victims?|bombing victims?|torture victims?|tortured (to death|bod(y|ies))|bloodbath|blood[- ]?(soaked|stained|spattered|splattered)|pools? of blood|stabbing victims?|war crimes? (photos?|evidence)|atrocity photos?)\b/i],
  ['violence', 2, /\b(murder(ed|s)?|killings?|killed|slain|tortur(e|ed|ing)|genocide|atrocit(y|ies)|massacres?|stabb(ed|ing)|shot dead|gunned down|beaten|bloodied|bloody|executed|war crimes?|casualt(y|ies)|ethnic cleansing|pogroms?|terror(ist)? attacks?|suicide bomb\w*|car bomb\w*|air ?strikes?|bombardment|shelling|riot police|police brutality)\b/i],
  ['violence', 1, /\b(violen(ce|t)|victims?|blood|weapons? drawn|crime scenes?|wounded|war zone|combat)\b/i],
  // injury
  ['injury', 4, /\b(mutilat\w+|dismember\w+|disembowel\w+|severed (heads?|hands?|limbs?|legs?|arms?|fingers?|feet|bod(y|ies))|open (wounds?|fractures?)|compound fractures?|gunshot wounds?|bullet wounds?|stab wounds?|shrapnel wounds?|burn (victims?|wounds?|injur(y|ies))|third[- ]degree burns?|crash victims?|maimed|degloving|impaled)\b/i],
  ['injury', 2, /\b(wounds?|injur(y|ies|ed)|bleeding|lacerations?|gash(es)?|fractures?|amputat\w+|burns? (on|to|covering)|disfigur\w+|bruis(es|ed|ing)|scars? from)\b/i],
  // medical
  ['medical', 4, /\b(during (the )?surgery|open[- ](heart|brain|abdominal) surgery|surgical (procedure|operation|incision|wound)|operation in progress|skin incisions?|dissection photo\w*|gangrene|gangrenous|necro(sis|tic|tising|tizing)|elephantiasis|flesh[- ]eating|oozing pus|purulent|suppurating|pustules?|abscess(es)?|tumou?rs? (removed|exposed)|skin grafts?|severe burns?|leprosy (patients?|lesions?)|smallpox (patients?|lesions?|pustules?)|syphilitic|gross pathology|pathological specimens?|preserved (fetus|foetus|human|organs?|brains?|heads?)|fetal specimens?|deformed (fetus|foetus|infant|bab(y|ies)))\b/i],
  ['medical', 2, /\b(incisions?|ulcerated|surgery|surgical|operating (table|theatre|theater|room)|dissect(ion|ed)|lesions?|tumou?rs?|ulcers?|cysts?|carcinomas?|melanomas?|sarcomas?|cancerous|infected|infections?|rash(es)?|skin (diseases?|conditions?|disorders?)|leprosy|smallpox|syphilis|plague victims?|deformit(y|ies)|malformations?|congenital|patholog(y|ical)|fetus|foetus|stillborn|wound care|sutures?|biopsy|x[- ]?rays? of (an? )?(injur|wound|fractur)\w*)\b/i],
  // self-harm
  ['self-harm', 4, /\b(self[- ]?harm(ing)?|self[- ]?injur(y|ies)|slit wrists?|cutting scars|suicide (attempt|victim|scene)s?|killed (him|her|them)sel(f|ves)|hanged (him|her|them)sel(f|ves))\b/i],
  ['self-harm', 2, /\b(suicid(e|al)|overdosed?)\b/i],
  // animals
  ['animal', 4, /\b(roadkill|animal (carcass(es)?|cruelty|abuse|corpses?)|(deer|dog|cat|horse|whale|cow|bird|elephant|rhino|seal|dolphin|shark|bear|lion|tiger) (carcass(es)?|corpses?)|bullfight(ing|s)? (deaths?|gore)|skinned (alive|animals?)|dead (animals?|dogs?|cats?|horses?|whales?|cows?|elephants?|dolphins?|seals?|deer))\b/i],
  ['animal', 2, /\b(slaughterhouses?|abattoirs?|carcass(es)?|slaughter(ed|ing)?|butcher(ed|ing)|poach(ed|ing|ers?)|culled|bullfights?|bullfighting|hunting trophy|trophy hunt\w*|whaling|seal hunt\w*|bushmeat)\b/i],
];

let graphicOn = true;
let graphicExtra: RegExp | null = null;
/** Settings from the admin panel's Rules (server only; defaults apply elsewhere). */
export function setGraphicRules(r: { on: boolean; extraWords: string[] }) {
  graphicOn = r.on;
  const w = r.extraWords.map((x) => x.trim()).filter(Boolean).map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  graphicExtra = w.length ? new RegExp(`(^|[^\\p{L}\\p{N}])(${w.join('|')})(?=$|[^\\p{L}\\p{N}])`, 'iu') : null;
}

export interface GraphicVerdict {
  kind: GraphicKind;
  score: number;
  label: string;
  /** the words that decided it, for the admin panel and tests */
  why: string[];
}

/** Graphic material described in a picture's own words, or null. */
export function classifyGraphic(text: string): GraphicVerdict | null {
  if (!graphicOn || !text) return null;
  const t = text.replace(BENIGN, ' ');
  const by = new Map<GraphicKind, number>();
  const why: string[] = [];
  for (const [kind, w, re] of GRAPHIC_TERMS) {
    const m = re.exec(t);
    if (!m) continue;
    by.set(kind, (by.get(kind) ?? 0) + w);
    why.push(m[0].toLowerCase());
  }
  if (graphicExtra) {
    const m = graphicExtra.exec(t);
    if (m) {
      by.set('injury', (by.get('injury') ?? 0) + 4);
      why.push(m[2].toLowerCase());
    }
  }
  if (!by.size) return null;
  // a painting of a battle or an anatomical engraving is not a photo of one:
  // depicted material needs twice the evidence (explicit markers excepted)
  const depicted = ARTWORK.test(t) && !/\b(gore|gory|nsfl|graphic (content|images?|photos?)|viewer discretion)\b/i.test(t);
  let total = 0;
  let top: GraphicKind = 'violence';
  let topScore = 0;
  for (const [k, v] of by) {
    total += v;
    if (v > topScore) (top = k), (topScore = v);
  }
  // categories reinforce each other (a wounded soldier in a war zone), but count once
  const score = depicted ? total / 2 : total;
  if (score < 4) return null;
  return { kind: top, score, label: GRAPHIC_LABEL[top], why };
}

/* ------------------------------------------------------------------ */
/* One verdict for a picture                                           */
/* ------------------------------------------------------------------ */

export interface ContentVerdict {
  mature: boolean;
  warning?: string;
  /** sexual and near minors: drop it */
  forbidden: boolean;
  /** the warning is ours, from the words */
  byWords?: boolean;
}

const MAX_TEXT = 1500;

function ownText(it: Taggable): string {
  return [it.title, it.description, (it.tags ?? []).join(' ')].filter(Boolean).join(' | ').slice(0, MAX_TEXT);
}

/**
 * The verdict for one picture. Sticky: an item already marked 18+ or warned
 * stays so (a source's rating beats our words).
 */
export function judge(it: Taggable): ContentVerdict {
  let mature = it.mature === true;
  if (!mature) {
    const url = it.fullUrl || it.originalUrl || it.thumbUrl || '';
    let host = '';
    try {
      host = new URL(url).hostname;
    } catch {
      // relative or missing
    }
    const v = classifyMature({
      url,
      pageUrl: it.pageUrl,
      host,
      title: [it.title, it.sourceName].filter(Boolean).join(' '),
      description: it.description,
      tags: it.tags,
    });
    mature = v.mature;
  }
  const text = ownText(it);
  const forbidden = mature && minorRisk(`${text} ${(it.queries ?? []).join(' ')}`.slice(0, MAX_TEXT + 400));
  // a warning we gave from words is ours to revise; a poster's or labeller's stays
  let warning = it.warnedByWords ? undefined : it.warning;
  let byWords = false;
  if (!warning) {
    warning = classifyGraphic(text)?.label;
    byWords = !!warning;
  }
  return { mature, warning, forbidden, byWords };
}

/** The item with its verdict applied (same object when nothing changes). */
export function tagContent<T extends Taggable>(it: T): { item: T; forbidden: boolean; changed: boolean } {
  const v = judge(it);
  const becameMature = v.mature && it.mature !== true;
  const warningChanged = (v.warning ?? undefined) !== (it.warning ?? undefined);
  if (!becameMature && !warningChanged) return { item: it, forbidden: v.forbidden, changed: false };
  const next: T = { ...it };
  if (becameMature) {
    next.mature = true;
    const tags = next.tags ?? [];
    next.tags = tags.includes('nsfw') ? tags : [...tags, 'nsfw', 'adult'];
  }
  if (warningChanged) {
    next.warning = v.warning;
    next.warnedByWords = v.byWords || undefined;
  }
  return { item: next, forbidden: v.forbidden, changed: true };
}

/**
 * Bump when the word lists or weights change: the index re-judges every stored
 * picture once per version (server/indexStore.ts sweep, started at boot).
 */
export const CONTENT_RULES_VERSION = 4;

/**
 * Sources that never rate their own pictures (museums, archives, stock): an
 * 18+ mark on their items can only have come from our words, so a re-judge may
 * take it back. Everything else keeps the source's rating.
 */
export const UNRATED_SOURCES = new Set<string>([
  'arena', 'wellcome', 'openi', 'polyhaven', 'europeana', 'cleveland', 'met', 'nasa', 'openlibrary',
  'tvmaze', 'deezer', 'podcasts', 'artic', 'vam', 'archive', 'itunes', 'pexels', 'unsplash', 'nga', 'rumsey', 'scryfall',
]);

/** Labels only our own reading gives (“Self-harm” is also a Bluesky label, so it isn't here). */
export const OWN_WARNING_LABELS = new Set<string>(Object.values(GRAPHIC_LABEL).filter((l) => l !== 'Self-harm'));
