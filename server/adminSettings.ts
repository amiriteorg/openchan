import fs from 'node:fs';
import path from 'node:path';

/**
 * What the admin panel changes at runtime, kept in one small JSON file next to
 * the index (data/admin.json): sources switched off, extra instances and
 * channels, extra crawl terms, paused crawl lanes, and takedowns.
 *
 * Takedowns are public by design (GET /api/public/takedowns): openchan removes
 * material for legal reasons in the open, the way the boards log their
 * moderation. The public view says what kind of thing went, from where, when
 * and why — never who asked.
 */

export type InstanceKind = 'mastodon' | 'pixelfed' | 'lemmy' | 'arena';
export const TAKEDOWN_REASONS = ['copyright', 'illegal', 'privacy', 'consent', 'spam', 'other'] as const;
export type TakedownReason = (typeof TAKEDOWN_REASONS)[number];

export interface Takedown {
  id: string;
  at: number;
  /** one picture (by index id or image URL), or everything from a host */
  scope: 'item' | 'url' | 'host';
  target: string;
  /** the host it came from (what the public log shows for single pictures) */
  host: string;
  reason: TakedownReason;
  /** public note, e.g. "DMCA notice", "court order", "posted without consent" */
  note?: string;
  /** index rows removed so far */
  removed: number;
  undoneAt?: number;
}

/** A website the crawler revisits on its own (Admin → Crawl). */
export interface CrawlSite {
  url: string;
  every: 'day' | 'week';
  pages: number;
  lastRun?: number;
}

export interface AdminSettings {
  disabledSources: string[];
  instances: Record<InstanceKind, string[]>;
  vocab: string[];
  /** the 18+ crawl's own terms */
  adultVocab: string[];
  sites: CrawlSite[];
  /** rule overrides (server/rules.ts): id → value */
  rules?: Record<string, boolean | number | string[]>;
  pausedLanes: string[];
  takedowns: Takedown[];
}

const EMPTY: AdminSettings = {
  disabledSources: [],
  instances: { mastodon: [], pixelfed: [], lemmy: [], arena: [] },
  vocab: [],
  adultVocab: [],
  sites: [],
  pausedLanes: [],
  takedowns: [],
};

const file = () => path.join(process.env.OPENCHAN_DATA_DIR || path.join(process.cwd(), 'data'), 'admin.json');

let settings: AdminSettings = load();
let loadedMtime = mtimeOf();
function mtimeOf(): number {
  try {
    return fs.statSync(file()).mtimeMs;
  } catch {
    return 0;
  }
}

/**
 * For the index writer thread, which has its own copy of the settings: read admin.json
 * again when the API process saved a change (a takedown, a rule). True when it did.
 */
export function reloadSettingsIfChanged(): boolean {
  const m = mtimeOf();
  if (m === loadedMtime) return false;
  loadedMtime = m;
  settings = load();
  rebuild();
  return true;
}
function load(): AdminSettings {
  try {
    const raw = JSON.parse(fs.readFileSync(file(), 'utf8')) as Partial<AdminSettings>;
    return {
      ...structuredClone(EMPTY),
      ...raw,
      instances: { ...structuredClone(EMPTY.instances), ...(raw.instances ?? {}) },
    };
  } catch (err) {
    // missing is normal (first run); unreadable is not: keep the file aside before the next
    // save writes empty settings over takedowns, rules and sites
    if ((err as { code?: string }).code !== 'ENOENT') {
      const aside = `${file()}.broken-${Date.now()}`;
      try {
        fs.copyFileSync(file(), aside);
      } catch {
        /* nothing to keep */
      }
      console.error(`[admin] admin.json could not be read; a copy is at ${aside}`, err);
    }
    return structuredClone(EMPTY);
  }
}

function save() {
  const f = file();
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const tmp = `${f}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(settings, null, 1), { mode: 0o600 });
  fs.renameSync(tmp, f);
  rebuild();
}

export const adminSettings = () => settings;
export function updateSettings(fn: (s: AdminSettings) => void) {
  fn(settings);
  save();
}
/** tests */
export function resetSettingsForTest(s: Partial<AdminSettings> = {}) {
  settings = { ...structuredClone(EMPTY), ...s };
  rebuild();
}

export const sourceDisabled = (id: string) => settings.disabledSources.includes(id);
export const lanePaused = (id: string) => settings.pausedLanes.includes(id);
export const extraInstances = (kind: InstanceKind) => settings.instances[kind] ?? [];

/* ---------- takedown filter: fast lookups for search and the image proxy ---------- */

let blockedIds = new Set<string>();
let blockedUrls = new Set<string>();
let blockedHosts = new Set<string>();
function rebuild() {
  blockedIds = new Set();
  blockedUrls = new Set();
  blockedHosts = new Set();
  for (const t of settings.takedowns) {
    if (t.undoneAt) continue;
    if (t.scope === 'item') blockedIds.add(t.target);
    else if (t.scope === 'url') blockedUrls.add(normUrl(t.target));
    else blockedHosts.add(t.target);
  }
}
rebuild();

export function hostOfUrl(u: string | undefined): string {
  if (!u) return '';
  try {
    return new URL(u, 'https://openchan.app').hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}
const normUrl = (u: string) => u.trim().replace(/^http:/, 'https:').replace(/[?#].*$/, '');

/** Is this host (or a parent domain of it) taken down? */
export function hostBlocked(host: string): boolean {
  if (!blockedHosts.size || !host) return false;
  for (let h = host; h.includes('.'); h = h.slice(h.indexOf('.') + 1)) if (blockedHosts.has(h)) return true;
  return false;
}

/** One image URL: by its exact address or its host. */
export function urlBlocked(u: string | undefined): boolean {
  if (!u) return false;
  return blockedUrls.has(normUrl(u)) || hostBlocked(hostOfUrl(u));
}

/** A search result: by id, any of its URLs, or its page's host. */
export function itemBlocked(it: { id: string; thumbUrl?: string; fullUrl?: string; originalUrl?: string; pageUrl?: string }): boolean {
  if (!blockedIds.size && !blockedUrls.size && !blockedHosts.size) return false;
  return (
    blockedIds.has(it.id) ||
    urlBlocked(it.thumbUrl) ||
    urlBlocked(it.fullUrl) ||
    urlBlocked(it.originalUrl) ||
    hostBlocked(hostOfUrl(it.pageUrl))
  );
}

/* ---------- API keys pasted in the admin panel ---------- */

/*
 * Kept apart from admin.json, in data/source-keys.json (owner-only), and loaded
 * into the environment at startup. A key already set in the server's own
 * environment (sources.env) wins. Keys never leave the server again: the panel
 * only ever learns whether one is set.
 */
const keysFile = () => path.join(process.env.OPENCHAN_DATA_DIR || path.join(process.cwd(), 'data'), 'source-keys.json');
let savedKeys: Record<string, string> = {};
const fromEnvFile = new Set<string>();
(function loadKeys() {
  try {
    savedKeys = JSON.parse(fs.readFileSync(keysFile(), 'utf8')) as Record<string, string>;
  } catch {
    savedKeys = {};
  }
  for (const [name, value] of Object.entries(savedKeys)) {
    if (process.env[name]) fromEnvFile.add(name);
    else process.env[name] = value;
  }
})();

export const KEY_NAME = /^[A-Z][A-Z0-9_]{2,40}$/;
export function setSourceKey(name: string, value: string): void {
  if (!KEY_NAME.test(name)) throw new Error('bad key name');
  const v = value.trim();
  if (v) savedKeys[name] = v;
  else delete savedKeys[name];
  const f = keysFile();
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(`${f}.tmp`, JSON.stringify(savedKeys), { mode: 0o600 });
  fs.renameSync(`${f}.tmp`, f);
  if (v) process.env[name] = v;
  else if (!fromEnvFile.has(name)) delete process.env[name];
}
