import { afterEach, describe, expect, it } from 'vitest';
import { hostBlocked, itemBlocked, resetSettingsForTest, urlBlocked, type Takedown } from '../server/adminSettings';

const td = (scope: Takedown['scope'], target: string, extra: Partial<Takedown> = {}): Takedown => ({
  id: Math.random().toString(36).slice(2), at: Date.now(), scope, target, host: 'x', reason: 'copyright', removed: 0, ...extra,
});
const item = (over: Record<string, string> = {}) => ({
  id: 'wikimedia:1', thumbUrl: 'https://upload.wikimedia.org/t.jpg', fullUrl: 'https://upload.wikimedia.org/f.jpg', pageUrl: 'https://commons.wikimedia.org/p', ...over,
});

describe('takedowns', () => {
  afterEach(() => resetSettingsForTest());
  it('nothing is blocked without takedowns', () => {
    expect(itemBlocked(item())).toBe(false);
  });
  it('one picture, by id', () => {
    resetSettingsForTest({ takedowns: [td('item', 'wikimedia:1')] });
    expect(itemBlocked(item())).toBe(true);
    expect(itemBlocked(item({ id: 'wikimedia:2' }))).toBe(false);
  });
  it('one picture, by its address (query strings ignored, http or https)', () => {
    resetSettingsForTest({ takedowns: [td('url', 'http://upload.wikimedia.org/f.jpg?x=1')] });
    expect(urlBlocked('https://upload.wikimedia.org/f.jpg')).toBe(true);
    expect(itemBlocked(item({ id: 'other' }))).toBe(true);
    expect(urlBlocked('https://upload.wikimedia.org/g.jpg')).toBe(false);
  });
  it('a whole site, subdomains included, but not lookalikes', () => {
    resetSettingsForTest({ takedowns: [td('host', 'example.com')] });
    expect(hostBlocked('example.com')).toBe(true);
    expect(hostBlocked('img.cdn.example.com')).toBe(true);
    expect(hostBlocked('notexample.com')).toBe(false);
    expect(itemBlocked(item({ pageUrl: 'https://www.example.com/post/1' }))).toBe(true);
  });
  it('an undone takedown no longer applies', () => {
    resetSettingsForTest({ takedowns: [td('item', 'wikimedia:1', { undoneAt: Date.now() })] });
    expect(itemBlocked(item())).toBe(false);
  });
});

describe('API keys pasted in the admin panel', () => {
  it('are stored owner-only, set for this process, and removable', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-keys-'));
    const before = process.env.OPENCHAN_DATA_DIR;
    process.env.OPENCHAN_DATA_DIR = dir;
    const { setSourceKey } = await import('../server/adminSettings');
    setSourceKey('TESTSRC_API_KEY', ' abc123 ');
    expect(process.env.TESTSRC_API_KEY).toBe('abc123');
    const file = path.join(dir, 'source-keys.json');
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ TESTSRC_API_KEY: 'abc123' });
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    setSourceKey('TESTSRC_API_KEY', '');
    expect(process.env.TESTSRC_API_KEY).toBeUndefined();
    expect(() => setSourceKey('lower-case', 'x')).toThrow();
    process.env.OPENCHAN_DATA_DIR = before;
  });
});
