import { afterEach, describe, expect, it } from 'vitest';
import { classifyGraphic, judge, setGraphicRules, tagContent, type Taggable } from '../src/lib/contentTags';
import { explainMature } from '../src/lib/webCrawl';
import { fromLabels } from '../src/lib/warnings';
import { resetSettingsForTest } from '../server/adminSettings';

const g = (text: string) => classifyGraphic(text)?.label ?? null;
const adult = (title: string, more: { description?: string; tags?: string[] } = {}) => judge({ title, ...more }).mature;

/* Cases below are real titles from the production index (Dec 2026 audit). */

describe('graphic pictures from their words', () => {
  afterEach(() => setGraphicRules({ on: true, extraWords: [] }));
  it('warns on documented death, injury, violence and disease', () => {
    expect(g('Anglo-Egyptian War, 1882: execution of an arsonist by a British firing squad')).toBe('Graphic: death');
    expect(g('Philippines: the smoked dead bodies of eight Igorot people')).toBe('Graphic: death');
    expect(g('Men carrying a stretcher with a dead man in one of the Spanish military camps')).toBe('Graphic: death');
    expect(g('Gloucester smallpox epidemic, 1896: Kate Mills, a smallpox patient. Photograph')).toBe('Medical');
    expect(g('Abscess, 60cc pus drained')).toBe('Medical');
    expect(g('A Russian missile attack on #Kyiv killed seven people and injured 20 more')).toBe('Graphic: violence');
    expect(g('Soldier with an open wound to the leg')).toBe('Graphic: injury');
    expect(g('#gore #horror practical effects')).toBe('Graphic: injury');
    expect(g('Roadkill on the A9')).toBe('Animal death');
    expect(g('Recovering from self-harm, a year on')).toBe('Self-harm');
  });
  it('ignores look-alikes', () => {
    for (const t of [
      'Calligraphy with Willow and Swallows | hanging scroll',
      'Astronaut applying a blood pressure cuff',
      'Prime Minister Yitzhak Rabin shaking hands with US Vice President Al Gore',
      'GORE-TEX® Experience Tour: All-out trail running in the Dolomites!',
      'View from Gore Lane, Kensington',
      'Bag (Needlework) | silver-gilt strips wound around a silk fibre core in rococo stitches',
      'Rīga. Komercskola un muzejs | Otrā pusē teksts',
      'A Miscellaneous Collection of Original Designs, executed during an extensive Practice',
      'Grateful Dead poster, Fillmore 1967',
      'Dead Sea at sunrise',
      'War memorial, Whitehall',
      'Massacre of the innocents | panel germany',
      'This is a small graphic video. Super Cool!',
      'MEDIEVAL SEAL MATRIX with incisions',
    ])
      expect(g(t), t).toBeNull();
  });
  it('needs twice the evidence for paintings, prints and diagrams', () => {
    expect(g('Dissection showing the muscles of the arm, back view. Watercolour')).toBeNull();
    expect(g('Pathology, fractures (Patella) | black chalk')).toBeNull();
    expect(g('Smallpox patient, photograph')).toBe('Medical');
  });
  it('can be switched off, and takes extra words', () => {
    setGraphicRules({ on: true, extraWords: ['bodycam'] });
    expect(g('Bodycam footage still')).toBe('Graphic: injury');
    setGraphicRules({ on: false, extraWords: [] });
    expect(g('Philippines: the smoked dead bodies of eight Igorot people')).toBeNull();
  });
  it('Bluesky labels beyond porn and gore', () => {
    expect(fromLabels(['corpse']).warning).toBe('Graphic');
    expect(fromLabels(['self-harm']).warning).toBe('Self-harm');
    expect(fromLabels(['!warn']).warning).toBe('Content warning');
  });
});

describe('18+ from words, more precisely', () => {
  afterEach(() => resetSettingsForTest());
  it('catches nudity the old lists missed', () => {
    expect(adult('Warm day calls for clothes to be removed. #nudism #naturism')).toBe(true);
    expect(adult('Jupiter und Alkmene; Männlicher Akt auf einem Pferd')).toBe(true);
    expect(adult('Venus Berlin 2014', { tags: ['berlin', 'eroticfair', 'erotikmesse'] })).toBe(true);
    expect(adult('Rachael on Polaroid SX-70 #believeinfilm #nudephotography')).toBe(true);
    expect(adult('what did you expect #FurryArtNSFW')).toBe(true);
  });
  it('no longer hides what isn’t sexual', () => {
    for (const [t, d] of [
      ['Architecture', 'Etching · Harris Brisbane Dick Fund, 1953'],
      ['Drönare', 'Drönare "Spyder 6" med sex motorer. Lyftkapacitet 9 kg, detaljer av plast och metall.'],
      ['Never Mind the Bollocks Here’s the Sex Pistols', ''],
      ['Blue tits on the feeder this morning', ''],
      ['My #foodporn for tonight', ''],
      ['[KDE Plasma] Barbie Done Rice', 'unixporn'],
      ['Nude lipstick swatches', ''],
      ['Anal fin of a perch', ''],
      ['The Wellcome building: erection of steel frame', ''],
      ['General View from the Penthouse at 56 Seventh Avenue', ''],
      ['this shitty tortilla looks like the surface of the fucking moon', ''],
      ['Mystisch der tief verschneite Bergwald mit dick weiß verschneiten Fichten', ''],
      ['Sex Education', ''],
      ['Dragonfly, genitalia top', ''],
    ])
      expect(adult(t, { description: d }), t).toBe(false);
  });
  it('explains what it matched', () => {
    expect(explainMature('#nudism #naturism')).toContain('naturism');
    expect(explainMature('Harris Brisbane Dick Fund')).toEqual([]);
  });
});

describe('one verdict', () => {
  it('drops adult items near minors, also by the search that found them', () => {
    expect(judge({ title: 'nude', tags: ['loli'] }).forbidden).toBe(true);
    expect(judge({ title: '#nudegirl #cunny' }).forbidden).toBe(true);
    expect(judge({ title: 'nude beach', queries: ['teen nude'] }).forbidden).toBe(true);
    expect(judge({ title: 'children playing in the park' }).forbidden).toBe(false);
  });
  it('is sticky: a source’s rating and warning stay', () => {
    const t = tagContent({ title: 'a quiet street', mature: true, warning: 'Politics' });
    expect(t.item.mature).toBe(true);
    expect(t.item.warning).toBe('Politics');
    expect(t.changed).toBe(false);
  });
  it('marks and labels in one go', () => {
    const t = tagContent<Taggable>({ title: 'Dead soldiers in the trench, 1916', tags: ['war'] });
    expect(t.changed).toBe(true);
    expect(t.item.warning).toBe('Graphic: death');
    expect(t.item.mature).toBeUndefined();
  });
});

describe('the index keeps up', () => {
  const pic = (i: number, extra: Record<string, unknown> = {}) =>
    ({ id: `t:${i}`, source: 'met', sourceName: 'The Met', title: `p${i}`, thumbUrl: `https://x.example/${i}.jpg`, pageUrl: `https://x.example/p/${i}`, tags: ['print'], ...extra }) as never;
  it('judges on the way in, with the search that found it', async () => {
    const { IndexStore } = await import('../server/indexStore');
    const s = new IndexStore(':memory:');
    expect(s.add(pic(1, { source: 'bluesky', title: 'nude beach', mature: true }), 'teen beach')).toBe(false);
    expect(s.add(pic(2, { title: 'Dead soldiers in the trench' }), 'war')).toBe(true);
    expect(s.lookup('t:2')?.warning).toBe('Graphic: death');
  });
  it('re-checks stored pictures: removes, marks, and takes back its own mistakes', async () => {
    const { IndexStore } = await import('../server/indexStore');
    const s = new IndexStore(':memory:');
    // stored under older rules (written straight in, as the old code would have)
    const raw = s as unknown as { insert: (it: unknown) => number };
    raw.insert({ ...(pic(1) as object), source: 'web', title: 'cute teen nude', mature: true, queries: [] });
    raw.insert({ ...(pic(2) as object), title: 'Architecture | Etching · Harris Brisbane Dick Fund', mature: true, tags: ['print', 'nsfw', 'adult'], queries: [] });
    raw.insert({ ...(pic(3) as object), source: 'bluesky', title: 'a quiet street', mature: true, queries: [] });
    raw.insert({ ...(pic(4) as object), title: 'Smallpox patient, photograph, 1896', queries: [] });
    raw.insert({ ...(pic(5) as object), title: 'Warm day #nudism #naturism', source: 'mastodon', queries: [] });
    const r = await s.sweep();
    expect(r).toMatchObject({ checked: 5, removed: 1, unmarked: 1, mature: 1, warned: 1 });
    expect(s.lookup('t:1')).toBeUndefined();
    expect(s.lookup('t:2')?.mature).toBeFalsy();
    expect(s.lookup('t:2')?.tags).not.toContain('nsfw');
    expect(s.lookup('t:3')?.mature).toBe(true); // the source rated it: stays
    expect(s.lookup('t:4')?.warning).toBe('Medical');
    expect(s.lookup('t:5')?.mature).toBe(true);
    expect(s.search({ mature: false }).items.map((i) => i.id).sort()).toEqual(['t:2', 't:4']);
    expect(s.lastSweep()?.version).toBeGreaterThan(0);
  });
  it('takes back warnings it read from words once the words no longer support them, never a poster’s', async () => {
    const { IndexStore } = await import('../server/indexStore');
    const s = new IndexStore(':memory:');
    const raw = s as unknown as { insert: (it: unknown) => number };
    // NASA geology, warned by an older word list (stored before warnings were marked as ours)
    raw.insert({ ...(pic(1) as object), source: 'nasa', title: 'Exhumed Ridge Pattern', warning: 'Graphic: death', queries: [] });
    // a poster's own content warning
    raw.insert({ ...(pic(2) as object), source: 'mastodon', title: 'a quiet street', warning: 'Politics', queries: [] });
    // ours, still right
    raw.insert({ ...(pic(3) as object), source: 'wellcome', title: 'Smallpox patient, photograph, 1896', warning: 'Medical', warnedByWords: true, queries: [] });
    const r = await s.sweep();
    expect(r.unwarned).toBe(1);
    expect(s.lookup('t:1')?.warning).toBeUndefined();
    expect(s.lookup('t:2')?.warning).toBe('Politics');
    expect(s.lookup('t:3')?.warning).toBe('Medical');
  });
  it('a poster’s warning replaces one read from words', async () => {
    const { IndexStore } = await import('../server/indexStore');
    const s = new IndexStore(':memory:');
    s.add(pic(1, { source: 'mastodon', title: 'Dead soldiers in the trench' }), 'war');
    expect(s.lookup('t:1')).toMatchObject({ warning: 'Graphic: death', warnedByWords: true });
    s.add(pic(1, { source: 'mastodon', title: 'Dead soldiers in the trench', warning: 'Graphic: WW1 dead' }), 'ww1');
    expect(s.lookup('t:1')?.warning).toBe('Graphic: WW1 dead');
    expect(s.lookup('t:1')?.warnedByWords).toBeFalsy();
  });
});
