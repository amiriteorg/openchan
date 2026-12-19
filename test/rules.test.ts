import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { resetSettingsForTest } from '../server/adminSettings';
import { ruleNum, ruleOn, ruleWords, rulesReport, setRule } from '../server/rules';
import { forbiddenAdult, minorRisk, setExtraMinorTerms } from '../src/lib/minors';

describe('rules', () => {
  afterEach(() => resetSettingsForTest());
  it('defaults until changed, then the change; reset brings the default back', () => {
    resetSettingsForTest();
    expect(ruleOn('spam')).toBe(true);
    expect(ruleNum('min-size')).toBe(600);
    resetSettingsForTest({ rules: { spam: false, 'min-size': 400 } });
    expect(ruleOn('spam')).toBe(false);
    expect(ruleNum('min-size')).toBe(400);
  });
  it('numbers stay inside their range', () => {
    resetSettingsForTest({ rules: { 'min-quality': 500 } });
    expect(ruleNum('min-quality')).toBe(90);
  });
  it('the minors line cannot be switched off', () => {
    resetSettingsForTest({ rules: { minors: false } });
    expect(ruleOn('minors')).toBe(true);
    expect(rulesReport().find((r) => r.id === 'minors')!.locked).toBe(true);
  });
  it('word lists are lowercased and trimmed', () => {
    resetSettingsForTest({ rules: { 'spam-words': ['buy now', 'promo'] } });
    expect(ruleWords('spam-words')).toEqual(['buy now', 'promo']);
    expect(() => setRule('report-limit', 3)).toThrow();
  });
});

describe('nothing sexual near minors', () => {
  afterEach(() => setExtraMinorTerms([]));
  it('catches the usual terms and spellings', () => {
    for (const t of ['loli', 'shota art', 'school uniform', 'teen', 'Little girl', 'ロリ']) expect(minorRisk(t)).toBe(true);
  });
  it('leaves ordinary adult words alone', () => {
    for (const t of ['nude figure study', 'boudoir', 'kidney', 'skidmore', 'cubism']) expect(minorRisk(t)).toBe(false);
  });
  it('applies to adult items only', () => {
    expect(forbiddenAdult({ mature: true, title: 'teen pinup' })).toBe(true);
    expect(forbiddenAdult({ mature: false, title: 'children playing in the street' })).toBe(false);
  });
  it('extra words from the admin only make it stricter', () => {
    expect(minorRisk('student')).toBe(false);
    setExtraMinorTerms(['student']);
    expect(minorRisk('student')).toBe(true);
    expect(minorRisk('loli')).toBe(true);
  });
});

describe('storage limits', () => {
  // the crawler singletons write their state: keep it out of the real data folder
  process.env.OPENCHAN_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-rules-'));
  afterEach(() => resetSettingsForTest());
  it('the index keeps to its cap: the oldest go, a few at a time', async () => {
    const { IndexStore } = await import('../server/indexStore');
    resetSettingsForTest({ rules: { 'index-cap': 100_000 } });
    const s = new IndexStore(':memory:');
    // a tiny cap can't be set through the rule (min 100k), so pretend the index is full
    const pic = (i: number) => ({ id: `c:${i}`, source: 'wikimedia', sourceName: 'W', title: `p${i}`, thumbUrl: `https://x.example/${i}.jpg`, pageUrl: `https://x.example/p/${i}`, tags: ['a'] }) as never;
    for (let i = 0; i < 5; i++) s.add(pic(i), 'q');
    expect(s.size).toBe(5);
    Object.defineProperty(s, 'size', { get: () => 100_010, configurable: true });
    s.add(pic(99), 'q');
    Object.defineProperty(s, 'size', { get: () => (s as unknown as { st: (q: string) => { get: () => { n: number } } }).st('SELECT count(*) AS n FROM items').get().n, configurable: true });
    // 100_010 - 100_000 + 20 = 30 > 5, so the 5 older ones went; the new one stays
    expect(s.size).toBe(1);
    expect(s.lookup('c:99')).toBeTruthy();
  });
  it('a crawl goal never goes past the cap', async () => {
    const { bulkCrawler } = await import('../server/bulk');
    resetSettingsForTest({ rules: { 'index-cap': 200_000 } });
    expect(bulkCrawler.setTarget(5_000_000)).toBe(200_000);
    expect(bulkCrawler.getState().cap).toBe(200_000);
  });
});
