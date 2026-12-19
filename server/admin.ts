import crypto from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { IndexedImage, WebSourceId } from '../src/types';
import {
  adminSettings,
  hostOfUrl,
  setSourceKey,
  TAKEDOWN_REASONS,
  updateSettings,
  type InstanceKind,
  type Takedown,
  type TakedownReason,
} from './adminSettings';
import { bulkCrawler } from './bulk';
import { indexStore } from './indexStore';
import { getProxyCacheStats } from './proxy';
import { getSourceInfos, runSources } from './sources';

/*
 * The admin panel's API (/api/admin/*, admin-only: the gate checks before any
 * of this runs) and the public takedown log (/api/public/takedowns).
 */

type Send = (res: ServerResponse, status: number, body: unknown) => void;
type ReadBody = (req: IncomingMessage) => Promise<Record<string, unknown>>;

/* ---------- how each source is doing, from real searches ---------- */

interface SourceHealth {
  at: number;
  ms: number;
  count: number;
  error?: string;
}
const health = new Map<string, { last: SourceHealth; ok: number; failed: number }>();
export function noteSourceOutcomes(outcomes: { id: string; ms: number; count: number; error?: string }[]) {
  const now = Date.now();
  for (const o of outcomes) {
    const h = health.get(o.id) ?? { last: { at: now, ms: 0, count: 0 }, ok: 0, failed: 0 };
    h.last = { at: now, ms: o.ms, count: o.count, error: o.error };
    if (o.error && o.error !== 'still loading') h.failed++;
    else h.ok++;
    health.set(o.id, h);
  }
}

/* ---------- takedowns ---------- */

const HOST_RE = /^(?=.{3,253}$)([a-z0-9-]{1,63}\.)+[a-z]{2,63}$/;

function newTakedown(scope: Takedown['scope'], target: string, reason: TakedownReason, note: string | undefined, host: string): Takedown {
  return { id: crypto.randomBytes(6).toString('hex'), at: Date.now(), scope, target, host, reason, note: note?.slice(0, 200) || undefined, removed: 0 };
}

/** Remove what a takedown covers from the index (hosts in the background). */
function applyTakedown(t: Takedown) {
  const setRemoved = (n: number) =>
    updateSettings((s) => {
      const x = s.takedowns.find((y) => y.id === t.id);
      if (x) x.removed = n;
    });
  if (t.scope === 'item') setRemoved(indexStore.removeById(t.target) ? 1 : 0);
  else if (t.scope === 'url') setRemoved(indexStore.removeByUrl(t.target));
  else {
    const h = t.target;
    const under = (u?: string) => {
      const x = hostOfUrl(u);
      return x === h || x.endsWith(`.${h}`);
    };
    let lastSaved = 0;
    void indexStore
      .sweepRemove(
        (it: IndexedImage) => under(it.thumbUrl) || under(it.fullUrl) || under(it.originalUrl) || under(it.pageUrl),
        (n) => {
          if (n - lastSaved >= 500) {
            lastSaved = n;
            setRemoved(n);
          }
        },
      )
      .then(setRemoved)
      .catch(() => {});
  }
}

/** What the world sees: kind, origin, reason, date. Never who asked, never the full address. */
export function publicTakedowns() {
  return adminSettings()
    .takedowns.slice()
    .sort((a, b) => b.at - a.at)
    .map((t) => ({
      at: t.at,
      what: t.scope === 'host' ? 'everything from a site' : 'one picture',
      from: t.host,
      reason: t.reason,
      note: t.note,
      removed: t.removed,
      undone: t.undoneAt ?? null,
    }));
}

/* ---------- routes ---------- */

export async function handleAdminApi(
  req: IncomingMessage,
  res: ServerResponse,
  path: string,
  helpers: { sendJson: Send; readJsonBody: ReadBody; extra?: () => Record<string, unknown> },
): Promise<boolean> {
  const { sendJson } = helpers;
  const method = req.method ?? 'GET';

  if (path === '/api/public/takedowns') {
    res.setHeader('Cache-Control', 'public, max-age=60');
    sendJson(res, 200, { takedowns: publicTakedowns() });
    return true;
  }
  if (!path.startsWith('/api/admin/')) return false;

  const post = async () => {
    if (method !== 'POST') {
      sendJson(res, 405, { error: 'Use POST' });
      return null;
    }
    return helpers.readJsonBody(req);
  };
  const s = adminSettings();

  if (path === '/api/admin/overview') {
    const bulk = bulkCrawler.getState();
    sendJson(res, 200, {
      index: { size: indexStore.size, quality: indexStore.qualityStats() },
      crawl: { ...bulk, lanes: bulk.lanes.map((l) => ({ ...l, paused: s.pausedLanes.includes(l.id) })) },
      cache: getProxyCacheStats(),
      sources: getSourceInfos().map((src) => ({
        ...src,
        disabled: s.disabledSources.includes(src.id),
        health: health.get(src.id) ?? null,
      })),
      settings: { instances: s.instances, vocab: s.vocab, pausedLanes: s.pausedLanes },
      takedowns: s.takedowns.slice().sort((a, b) => b.at - a.at).slice(0, 200),
      ...(helpers.extra?.() ?? {}),
    });
    return true;
  }

  if (path === '/api/admin/source') {
    const b = await post();
    if (!b) return true;
    const id = String(b.id ?? '');
    if (!getSourceInfos().some((x) => x.id === id)) return sendJson(res, 404, { error: 'No such source' }), true;
    updateSettings((x) => {
      x.disabledSources = x.disabledSources.filter((y) => y !== id);
      if (b.enabled === false) x.disabledSources.push(id);
    });
    sendJson(res, 200, { ok: true, disabledSources: adminSettings().disabledSources });
    return true;
  }

  if (path === '/api/admin/source-key') {
    const b = await post();
    if (!b) return true;
    const src = getSourceInfos().find((x) => x.id === b.id);
    if (!src?.requiresKey) return sendJson(res, 404, { error: 'That source takes no key' }), true;
    const key = typeof b.key === 'string' ? b.key.trim() : '';
    if (key.length > 300 || /\s/.test(key)) return sendJson(res, 400, { error: 'That doesn’t look like an API key' }), true;
    setSourceKey(src.requiresKey, key);
    bulkCrawler.ensureLanes();
    sendJson(res, 200, { ok: true, configured: !!key });
    return true;
  }

  if (path === '/api/admin/source-test') {
    const b = await post();
    if (!b) return true;
    const id = String(b.id ?? '') as WebSourceId;
    const q = String(b.q ?? 'poster').slice(0, 80);
    const [o] = await runSources(q, 1, { sourceIds: [id], deadline: 15_000 });
    if (!o) return sendJson(res, 404, { error: 'That source is off or unknown' }), true;
    noteSourceOutcomes([{ id: o.id, ms: o.ms, count: o.items.length, error: o.error }]);
    sendJson(res, 200, {
      id: o.id,
      ms: o.ms,
      count: o.items.length,
      error: o.error ?? null,
      sample: o.items.slice(0, 8).map((it) => ({ title: it.title, thumbUrl: it.thumbUrl, pageUrl: it.pageUrl, source: it.source })),
    });
    return true;
  }

  if (path === '/api/admin/instances') {
    const b = await post();
    if (!b) return true;
    const kind = String(b.kind ?? '') as InstanceKind;
    if (!['mastodon', 'pixelfed', 'lemmy', 'arena'].includes(kind)) return sendJson(res, 400, { error: 'Unknown kind' }), true;
    const raw = String(b.value ?? '').trim().toLowerCase();
    // instances are host names; Are.na channels are slugs (a pasted URL works for both)
    const value =
      kind === 'arena'
        ? raw.replace(/^https?:\/\/(www\.)?are\.na\/[^/]+\//, '').replace(/[/?#].*$/, '')
        : raw.replace(/^https?:\/\//, '').replace(/[/?#].*$/, '');
    const valid = kind === 'arena' ? /^[a-z0-9][a-z0-9-]{1,120}$/.test(value) : HOST_RE.test(value);
    if (!valid) return sendJson(res, 400, { error: kind === 'arena' ? 'That doesn’t look like an Are.na channel' : 'That doesn’t look like a host name' }), true;
    const remove = b.remove === true;
    updateSettings((x) => {
      const list = x.instances[kind].filter((y) => y !== value);
      x.instances[kind] = remove ? list : [...list, value].slice(-50);
    });
    if (!remove && kind === 'arena') bulkCrawler.addArenaChannels([value]);
    sendJson(res, 200, { ok: true, instances: adminSettings().instances });
    return true;
  }

  if (path === '/api/admin/vocab') {
    const b = await post();
    if (!b) return true;
    const terms = (Array.isArray(b.add) ? b.add : String(b.add ?? '').split(/[\n,]+/))
      .map((t) => String(t).trim().replace(/\s+/g, ' ').slice(0, 60))
      .filter((t) => t.length > 1);
    const remove = typeof b.remove === 'string' ? b.remove : null;
    updateSettings((x) => {
      if (remove) x.vocab = x.vocab.filter((t) => t !== remove);
      const seen = new Set(x.vocab.map((t) => t.toLowerCase()));
      for (const t of terms) if (!seen.has(t.toLowerCase())) (seen.add(t.toLowerCase()), x.vocab.push(t));
      x.vocab = x.vocab.slice(-2000);
    });
    bulkCrawler.extendVocab();
    sendJson(res, 200, { ok: true, vocab: adminSettings().vocab });
    return true;
  }

  if (path === '/api/admin/lane') {
    const b = await post();
    if (!b) return true;
    const id = String(b.id ?? '');
    updateSettings((x) => {
      x.pausedLanes = x.pausedLanes.filter((y) => y !== id);
      if (b.paused === true) x.pausedLanes.push(id);
    });
    sendJson(res, 200, { ok: true, pausedLanes: adminSettings().pausedLanes });
    return true;
  }

  if (path === '/api/admin/crawl') {
    const b = await post();
    if (!b) return true;
    if (b.action === 'stop') bulkCrawler.stop();
    else {
      const r = bulkCrawler.start({ target: Number(b.target) || undefined });
      if (!r.ok && b.action !== 'start') return sendJson(res, 409, { error: r.message }), true;
    }
    sendJson(res, 200, bulkCrawler.getState());
    return true;
  }

  if (path === '/api/admin/item') {
    const q = new URL(req.url ?? '', 'http://x').searchParams.get('q')?.trim() ?? '';
    sendJson(res, 200, { item: q ? (indexStore.lookup(q) ?? null) : null });
    return true;
  }

  if (path === '/api/admin/takedown') {
    const b = await post();
    if (!b) return true;
    const reason = (TAKEDOWN_REASONS as readonly string[]).includes(String(b.reason)) ? (b.reason as TakedownReason) : null;
    if (!reason) return sendJson(res, 400, { error: `Reason must be one of: ${TAKEDOWN_REASONS.join(', ')}` }), true;
    const note = typeof b.note === 'string' ? b.note.trim() : undefined;
    let t: Takedown;
    if (b.scope === 'host') {
      const host = String(b.target ?? '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/[/?#].*$/, '').replace(/^www\./, '');
      if (!HOST_RE.test(host)) return sendJson(res, 400, { error: 'That doesn’t look like a host name' }), true;
      if (/(^|\.)openchan\.app$/.test(host)) return sendJson(res, 400, { error: 'Use board moderation for openchan’s own posts' }), true;
      t = newTakedown('host', host, reason, note, host);
    } else {
      const target = String(b.target ?? '').trim();
      // a proxied URL from the app: take the address it wraps
      const unwrap = (u: string) => (u.startsWith('/api/img') ? new URL(u, 'https://openchan.app').searchParams.get('url') ?? '' : u);
      const url = unwrap(typeof b.url === 'string' ? b.url.trim() : /^https?:|^\/api\/img/.test(target) ? target : '');
      const page = typeof b.pageUrl === 'string' ? b.pageUrl : '';
      const item = indexStore.lookup(target) ?? (url ? indexStore.lookup(url) : undefined);
      if (item) {
        t = newTakedown('item', item.id, reason, note, hostOfUrl(item.pageUrl) || hostOfUrl(item.fullUrl));
        // and its image address, so a copy arriving under another id stays out too
        const u = item.originalUrl || item.fullUrl;
        if (u && /^https?:/.test(u)) updateSettings((x) => x.takedowns.push({ ...newTakedown('url', u, reason, undefined, t.host), removed: 0 }));
      } else if (/^https?:\/\//.test(url)) {
        // a live result that never reached the index: blocked by its address
        t = newTakedown('url', url, reason, note, hostOfUrl(page) || hostOfUrl(url));
      } else return sendJson(res, 400, { error: 'Give a picture (its id or image address) or a host' }), true;
    }
    updateSettings((x) => x.takedowns.push(t));
    applyTakedown(t);
    sendJson(res, 200, { ok: true, takedown: t });
    return true;
  }

  if (path === '/api/admin/takedown/undo') {
    const b = await post();
    if (!b) return true;
    updateSettings((x) => {
      const t = x.takedowns.find((y) => y.id === b.id);
      if (t) t.undoneAt = Date.now();
    });
    sendJson(res, 200, { ok: true });
    return true;
  }

  sendJson(res, 404, { error: 'Unknown admin route' });
  return true;
}
