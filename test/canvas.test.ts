import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { CANVAS_LIMITS, CanvasStore, incomingWins, isAllowedSrc, safeLink, sanitizeElement } from '../server/canvasStore';
import { handleCanvasApi, resetCanvasRateLimits } from '../server/canvasApi';

const FILE = `/file/${'a'.repeat(64)}.jpg`;
const THUMB = `/file/thumb/${'b'.repeat(64)}.webp`;

let n = 0;
function rect(over: Record<string, unknown> = {}): Record<string, unknown> {
  n++;
  return {
    id: `el${n}`,
    type: 'rectangle',
    x: 10,
    y: 20,
    width: 100,
    height: 50,
    angle: 0,
    strokeColor: '#495057',
    backgroundColor: 'transparent',
    fillStyle: 'solid',
    strokeWidth: 1,
    strokeStyle: 'solid',
    roughness: 0,
    opacity: 100,
    groupIds: [],
    frameId: null,
    index: `a${n}`,
    roundness: null,
    seed: 1,
    version: 1,
    versionNonce: 1000,
    isDeleted: false,
    boundElements: null,
    updated: 1,
    link: null,
    locked: false,
    ...over,
  };
}

describe('canvas reconcile rule', () => {
  it('higher version wins, ties go to the lower nonce', () => {
    expect(incomingWins(undefined, { version: 1, nonce: 5 })).toBe(true);
    expect(incomingWins({ version: 2, nonce: 5 }, { version: 3, nonce: 9 })).toBe(true);
    expect(incomingWins({ version: 3, nonce: 5 }, { version: 2, nonce: 1 })).toBe(false);
    expect(incomingWins({ version: 3, nonce: 5 }, { version: 3, nonce: 4 })).toBe(true);
    expect(incomingWins({ version: 3, nonce: 5 }, { version: 3, nonce: 5 })).toBe(false);
    expect(incomingWins({ version: 3, nonce: 5 }, { version: 3, nonce: 6 })).toBe(false);
  });
});

describe('canvas sanitizing', () => {
  it('accepts known types and drops customData and unknown keys', () => {
    const s = sanitizeElement(rect({ customData: { x: 1 }, evil: '<script>' }));
    expect(s.ok).toBe(true);
    if (s.ok) {
      expect(s.el.customData).toBeUndefined();
      expect(s.el.evil).toBeUndefined();
    }
  });
  it('rejects iframe, embeddable and unknown types', () => {
    for (const type of ['iframe', 'embeddable', 'magicframe', 'selection', 'script']) {
      expect(sanitizeElement(rect({ type })).ok).toBe(false);
    }
  });
  it('keeps http(s) and same-origin links, strips the rest', () => {
    expect(safeLink('https://example.org/a')).toBe('https://example.org/a');
    expect(safeLink('/b/thread/1')).toBe('/b/thread/1');
    expect(safeLink('javascript:alert(1)')).toBeNull();
    expect(safeLink('data:text/html,hi')).toBeNull();
    expect(safeLink('//evil.example/x')).toBeNull();
    const s = sanitizeElement(rect({ link: 'javascript:alert(1)' }));
    expect(s.ok && s.el.link).toBe(null);
  });
  it('only takes openchan image paths as file srcs', () => {
    expect(isAllowedSrc('/api/img?url=https%3A%2F%2Fx.org%2Fa.jpg&w=800')).toBe(true);
    expect(isAllowedSrc(FILE)).toBe(true);
    expect(isAllowedSrc(THUMB)).toBe(true);
    expect(isAllowedSrc('data:image/png;base64,AAAA')).toBe(false);
    expect(isAllowedSrc('https://evil.example/a.png')).toBe(false);
    expect(isAllowedSrc('/file/../etc/passwd')).toBe(false);
    expect(isAllowedSrc(`/file/${'a'.repeat(63)}.jpg`)).toBe(false);
    expect(isAllowedSrc('//evil.example/api/img?')).toBe(false);
  });
  it('bounds text, points and size', () => {
    expect(sanitizeElement(rect({ type: 'text', text: 'x'.repeat(CANVAS_LIMITS.textChars + 1) })).ok).toBe(false);
    expect(sanitizeElement(rect({ type: 'text', text: 'hello', originalText: 'hello' })).ok).toBe(true);
    const pts = (k: number) => Array.from({ length: k }, (_, i) => [i, i]);
    expect(sanitizeElement(rect({ type: 'freedraw', points: pts(CANVAS_LIMITS.points) })).ok).toBe(true);
    expect(sanitizeElement(rect({ type: 'freedraw', points: pts(CANVAS_LIMITS.points + 1) })).ok).toBe(false);
    expect(sanitizeElement(rect({ type: 'line', points: [[0, 0], ['a', 1]] })).ok).toBe(false);
    expect(sanitizeElement(rect({ groupIds: Array.from({ length: 51 }, (_, i) => `g${i}`) })).ok).toBe(false);
    expect(sanitizeElement(rect({ version: 0 })).ok).toBe(false);
    expect(sanitizeElement(rect({ id: 'bad id!' })).ok).toBe(false);
    expect(sanitizeElement(rect({ x: Number.NaN })).ok).toBe(false);
  });
});

describe('CanvasStore', () => {
  let store: CanvasStore;
  beforeEach(() => {
    store = new CanvasStore(':memory:');
  });
  afterEach(() => store.close());

  it('creates personal canvases with an edit key it only stores hashed', () => {
    const { id, editKey } = store.create('personal', 'Mood');
    expect(id).toMatch(/^p-[A-Za-z0-9_-]{16}$/);
    expect(editKey).toMatch(/^[A-Za-z0-9_-]{32}$/);
    const row = store.ensureLoaded().prepare('SELECT key_hash FROM canvases WHERE id = ?').get(id) as { key_hash: string };
    expect(row.key_hash).not.toContain(editKey!);
    expect(store.checkKey(id, editKey)).toBe(true);
    expect(store.checkKey(id, 'nope')).toBe(false);
    expect(store.canEdit(id, undefined, false)).toBe(false);
    expect(store.canEdit(id, editKey, false)).toBe(true);
    expect(() => store.applyOps(id, { elements: [rect()] }, store.canEdit(id, undefined, false))).toThrow(/not allowed/);
  });

  it('reconciles per element and bumps the version once per batch', () => {
    const { id } = store.create('personal');
    const a = rect({ id: 'a', version: 2, versionNonce: 50 });
    const b = rect({ id: 'b', version: 1, versionNonce: 50 });
    let r = store.applyOps(id, { elements: [a, b] }, true);
    expect(r).toEqual({ version: 1, accepted: 2, rejected: [] });

    r = store.applyOps(id, {
      elements: [
        { ...a, version: 1, versionNonce: 1 }, // older: rejected
        { ...b, version: 1, versionNonce: 10 }, // same version, lower nonce: accepted
      ],
    }, true);
    expect(r.version).toBe(2);
    expect(r.accepted).toBe(1);
    expect(r.rejected).toEqual([{ id: 'a', reason: 'stale' }]);

    r = store.applyOps(id, { elements: [{ ...b, version: 1, versionNonce: 20 }] }, true);
    expect(r).toEqual({ version: 2, accepted: 0, rejected: [{ id: 'b', reason: 'stale' }] });

    const full = store.get(id)!;
    expect(full.version).toBe(2);
    expect(full.elements.map((e) => e.id).sort()).toEqual(['a', 'b']);
    expect(full.elements.find((e) => e.id === 'b')!.versionNonce).toBe(10);

    const since = store.get(id, 1)!;
    expect(since.partial).toBe(true);
    expect(since.elements.map((e) => e.id)).toEqual(['b']);
  });

  it('returns tombstones only to incremental reads', () => {
    const { id } = store.create('personal');
    const a = rect({ id: 'a' });
    store.applyOps(id, { elements: [a] }, true);
    store.applyOps(id, { elements: [{ ...a, version: 2, isDeleted: true }] }, true);
    expect(store.get(id)!.elements).toHaveLength(0);
    expect(store.get(id, 1)!.elements).toEqual([expect.objectContaining({ id: 'a', isDeleted: true })]);
    expect(store.meta(id)!.elementCount).toBe(0);
  });

  it('takes images by reference only', () => {
    const { id } = store.create('personal');
    const img = (fileId: string) => rect({ type: 'image', fileId, status: 'pending', scale: [1, 1] });
    let r = store.applyOps(id, { elements: [img('f1')], files: { f1: 'data:image/png;base64,AAAA' } }, true);
    expect(r.accepted).toBe(0);
    expect(r.rejected.map((x) => x.reason)).toEqual(['file src must be an openchan image path', 'image must refer to an openchan image (unknown fileId)']);

    r = store.applyOps(id, { elements: [img('f2')], files: [{ id: 'f2', src: FILE }] }, true);
    expect(r.accepted).toBe(1);
    const st = store.get(id)!;
    expect(st.files).toEqual({ f2: FILE });
    expect(st.elements[0].status).toBe('saved');
    // a file id can't be pointed at another picture later
    r = store.applyOps(id, { files: { f2: THUMB } }, true);
    expect(r.rejected[0].reason).toMatch(/already used/);
    expect(store.get(id)!.files.f2).toBe(FILE);
  });

  it('enforces per-request and per-canvas limits', () => {
    const { id } = store.create('personal');
    const many = Array.from({ length: CANVAS_LIMITS.elementsPerRequest + 1 }, () => rect());
    expect(() => store.applyOps(id, { elements: many }, true)).toThrow(/at most/);
    for (let i = 0; i < CANVAS_LIMITS.liveElements / 500; i++) {
      const r = store.applyOps(id, { elements: Array.from({ length: 500 }, () => rect()) }, true);
      expect(r.accepted).toBe(500);
    }
    const r = store.applyOps(id, { elements: [rect()] }, true);
    expect(r.accepted).toBe(0);
    expect(r.rejected[0].reason).toMatch(/full/);
    const files = Object.fromEntries(Array.from({ length: CANVAS_LIMITS.files + 1 }, (_, i) => [`f${i}`, `/api/img?url=${i}`]));
    const fr = store.applyOps(id, { files }, true);
    expect(fr.rejected.filter((x) => /at most/.test(x.reason))).toHaveLength(1);
  });

  it('auto-creates thread canvases from valid ids only', () => {
    expect(store.ensureThread('t-art-12345')?.kind).toBe('thread');
    expect(store.ensureThread('t-art-12345')?.title).toBe('/art/ 12345');
    expect(store.ensureThread('t-ART-1')).toBeNull();
    expect(store.ensureThread('t-art-1234567890123')).toBeNull();
    expect(store.ensureThread('p-whatever')).toBeNull();
    expect(store.canEdit('t-art-12345', undefined, false)).toBe(true);
    store.setLocked('t-art-12345', true);
    expect(store.canEdit('t-art-12345', undefined, false)).toBe(false);
    expect(store.canEdit('t-art-12345', undefined, true)).toBe(true);
  });

  it('snapshots periodically and reverts as new versions', () => {
    const id = store.ensureThread('t-b-1')!.id;
    const a = rect({ id: 'a' });
    store.applyOps(id, { elements: [a] }, true); // v1: first snapshot (time-based)
    expect(store.listSnapshots(id).map((s) => s.version)).toEqual([1]);
    for (let v = 2; v <= CANVAS_LIMITS.snapshotEvery + 1; v++) {
      store.applyOps(id, { elements: [rect({ id: `x${v}` })] }, true);
    }
    expect(store.listSnapshots(id).map((s) => s.version)).toEqual([CANVAS_LIMITS.snapshotEvery + 1, 1]);
    const before = store.meta(id)!.version;
    const v = store.revert(id, 1);
    expect(v).toBe(before + 1);
    const st = store.get(id)!;
    expect(st.elements.map((e) => e.id)).toEqual(['a']);
    expect(st.elements[0].version).toBe(2); // bumped past the stored version
    // clients polling since `before` see the deletions and the restored element
    const delta = store.get(id, before)!;
    expect(delta.elements.length).toBe(CANVAS_LIMITS.snapshotEvery + 1);
    expect(delta.elements.filter((e) => e.isDeleted)).toHaveLength(CANVAS_LIMITS.snapshotEvery);
    // an old client's stale copy loses against the revert
    expect(store.applyOps(id, { elements: [rect({ id: 'x2', version: 1 })] }, true).accepted).toBe(0);
    expect(store.listSnapshots(id).length).toBeLessThanOrEqual(CANVAS_LIMITS.snapshotsKept);
    expect(() => store.revert(id, 9999)).toThrow(/no such snapshot/);
  });

  it('clears and deletes', () => {
    const id = store.ensureThread('t-b-2')!.id;
    store.applyOps(id, { elements: [rect(), rect()] }, true);
    store.clear(id);
    expect(store.get(id)!.elements).toHaveLength(0);
    expect(store.listSnapshots(id).length).toBeGreaterThan(0);
    expect(store.remove(id)).toBe(true);
    expect(store.meta(id)).toBeNull();
  });
});

describe('canvas HTTP API', () => {
  let store: CanvasStore;
  let server: http.Server;
  let base: string;

  beforeAll(async () => {
    store = new CanvasStore(':memory:');
    server = http.createServer(async (req, res) => {
      const url = new URL(req.url || '/', 'http://localhost');
      const handled = await handleCanvasApi(req, res, url, {
        cell: String(req.headers['x-test-cell'] || 'c1'),
        isAdmin: req.headers['x-test-admin'] === '1',
        store,
      });
      if (!handled) {
        res.statusCode = 418;
        res.end();
      }
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await new Promise((r) => server.close(r));
    store.close();
  });
  beforeEach(() => resetCanvasRateLimits());

  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });

  it('ignores other paths', async () => {
    expect((await fetch(`${base}/api/other`)).status).toBe(418);
  });

  it('creates personal canvases and requires the key to edit', async () => {
    const res = await post('/api/canvas', { title: 'Hello' });
    expect(res.status).toBe(201);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const { id, editKey } = (await res.json()) as { id: string; editKey: string };

    const view = (await (await fetch(`${base}/api/canvas/${id}`)).json()) as { title: string; canEdit: boolean };
    expect(view.title).toBe('Hello');
    expect(view.canEdit).toBe(false);
    const edit = (await (await fetch(`${base}/api/canvas/${id}`, { headers: { 'X-Canvas-Key': editKey } })).json()) as { canEdit: boolean };
    expect(edit.canEdit).toBe(true);

    const denied = await post(`/api/canvas/${id}/ops`, { elements: [rect()] });
    expect(denied.status).toBe(403);
    expect(((await denied.json()) as { error: string }).error).toMatch(/view-only/);
    const wrong = await post(`/api/canvas/${id}/ops`, { elements: [rect()] }, { 'X-Canvas-Key': 'x'.repeat(32) });
    expect(wrong.status).toBe(403);

    const ok = await post(`/api/canvas/${id}/ops`, { elements: [rect({ id: 'r1' })] }, { 'X-Canvas-Key': editKey });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ version: 1, accepted: 1, rejected: [] });

    const delta = (await (await fetch(`${base}/api/canvas/${id}?since=0`)).json()) as { elements: { id: string }[]; version: number; partial: boolean };
    expect(delta.partial).toBe(true);
    expect(delta.elements.map((e) => e.id)).toEqual(['r1']);
    const none = (await (await fetch(`${base}/api/canvas/${id}?since=1`)).json()) as { elements: unknown[] };
    expect(none.elements).toEqual([]);
  });

  it('auto-creates thread canvases on GET and lets anyone edit', async () => {
    const res = await fetch(`${base}/api/canvas/t-design-4242`);
    expect(res.status).toBe(200);
    const st = (await res.json()) as { kind: string; canEdit: boolean; version: number };
    expect(st.kind).toBe('thread');
    expect(st.canEdit).toBe(true);
    expect((await fetch(`${base}/api/canvas/t-Design-4242`)).status).toBe(404);
    expect((await fetch(`${base}/api/canvas/t-design-12345678901234`)).status).toBe(404);
    expect((await fetch(`${base}/api/canvas/p-doesnotexist0000`)).status).toBe(404);
    const ops = await post('/api/canvas/t-design-4242/ops', { elements: [rect()] });
    expect(((await ops.json()) as { accepted: number }).accepted).toBe(1);
  });

  it('refuses cross-site and non-JSON writes', async () => {
    const form = await fetch(`${base}/api/canvas`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: '{}' });
    expect(form.status).toBe(403);
    const cross = await post('/api/canvas', {}, { 'Sec-Fetch-Site': 'cross-site' });
    expect(cross.status).toBe(403);
    const origin = await post('/api/canvas', {}, { Origin: 'https://evil.example' });
    expect(origin.status).toBe(403);
  });

  it('rejects oversized bodies and bad element payloads', async () => {
    await fetch(`${base}/api/canvas/t-big-1`);
    const huge = await post('/api/canvas/t-big-1/ops', { elements: [rect({ type: 'text', text: 'x'.repeat(2_100_000) })] });
    expect(huge.status).toBe(413);
    const bad = await post('/api/canvas/t-big-1/ops', {
      elements: [rect({ type: 'iframe' }), rect({ type: 'embeddable' }), rect({ type: 'image', fileId: 'f' })],
      files: { f: 'data:image/png;base64,AAAA' },
    });
    const out = (await bad.json()) as { accepted: number; rejected: unknown[] };
    expect(out.accepted).toBe(0);
    expect(out.rejected).toHaveLength(4);
  });

  it('rate-limits canvas creation per cell', async () => {
    for (let i = 0; i < 10; i++) expect((await post('/api/canvas', {}, { 'x-test-cell': 'busy' })).status).toBe(201);
    expect((await post('/api/canvas', {}, { 'x-test-cell': 'busy' })).status).toBe(429);
    expect((await post('/api/canvas', {}, { 'x-test-cell': 'other' })).status).toBe(201);
  });

  it('gates admin actions', async () => {
    await fetch(`${base}/api/canvas/t-mod-7`);
    await post('/api/canvas/t-mod-7/ops', { elements: [rect(), rect()] });
    expect((await post('/api/canvas/t-mod-7/admin', { action: 'lock' })).status).toBe(403);
    const admin = { 'x-test-admin': '1' };
    const locked = (await (await post('/api/canvas/t-mod-7/admin', { action: 'lock' }, admin)).json()) as { locked: boolean };
    expect(locked.locked).toBe(true);
    expect((await post('/api/canvas/t-mod-7/ops', { elements: [rect()] })).status).toBe(403);
    expect((await post('/api/canvas/t-mod-7/ops', { elements: [rect()] }, admin)).status).toBe(200);
    const snaps = (await (await post('/api/canvas/t-mod-7/admin', { action: 'snapshots' }, admin)).json()) as { snapshots: { version: number }[] };
    expect(snaps.snapshots.length).toBeGreaterThan(0);
    expect((await post('/api/canvas/t-mod-7/admin', { action: 'clear' }, admin)).status).toBe(200);
    expect(((await (await fetch(`${base}/api/canvas/t-mod-7`)).json()) as { elements: unknown[] }).elements).toHaveLength(0);
    const rv = await post('/api/canvas/t-mod-7/admin', { action: 'revert', version: snaps.snapshots[0].version }, admin);
    expect(rv.status).toBe(200);
    expect(((await (await fetch(`${base}/api/canvas/t-mod-7`)).json()) as { elements: unknown[] }).elements.length).toBeGreaterThan(0);
    expect((await post('/api/canvas/t-mod-7/admin', { action: 'nope' }, admin)).status).toBe(400);
    expect((await post('/api/canvas/t-mod-7/admin', { action: 'delete' }, admin)).status).toBe(200);
    expect(store.meta('t-mod-7')).toBeNull();
  });
});

describe('canvas order keys', () => {
  it('drops malformed fractional indexes (they crash Excalidraw clients)', () => {
    const ok = sanitizeElement(rect({ index: 'a0' }));
    expect(ok.ok && ok.el.index).toBe('a0');
    for (const index of ['b0', 'a10', '', '!!', 'a0 ']) {
      const s = sanitizeElement(rect({ index }));
      expect(s.ok && s.el.index).toBe(null);
    }
    const long = sanitizeElement(rect({ index: 'b00V' }));
    expect(long.ok && long.el.index).toBe('b00V');
  });
});

describe('who can see and edit a canvas', () => {
  let store: CanvasStore;
  beforeEach(() => {
    store = new CanvasStore(':memory:');
  });
  afterEach(() => store.close());

  it('private by default: the key draws, everyone else looks, and it is not listed', () => {
    const { id, editKey } = store.create('personal', 'Mine');
    store.applyOps(id, { elements: [rect()] }, true);
    expect(store.meta(id)!.visibility).toBe('link');
    expect(store.canEdit(id, undefined, false)).toBe(false);
    expect(store.canEdit(id, editKey, false)).toBe(true);
    expect(store.listPublic().map((c) => c.id)).not.toContain(id);
  });

  it('"anyone can edit" opens drawing to all and lists it with a cover', () => {
    const { id } = store.create('personal', 'Zine covers');
    store.applyOps(id, { elements: [rect()], files: { f1: FILE } }, true);
    store.setVisibility(id, 'edit');
    expect(store.canEdit(id, undefined, false)).toBe(true);
    const listed = store.listPublic().find((c) => c.id === id)!;
    expect(listed.visibility).toBe('edit');
    expect(listed.cover).toEqual([FILE]);
  });

  it('"anyone can view" is listed but drawing still needs the key; locked canvases drop out', () => {
    const { id } = store.create('personal', 'Lookbook');
    store.applyOps(id, { elements: [rect()] }, true);
    store.setVisibility(id, 'view');
    expect(store.canEdit(id, undefined, false)).toBe(false);
    expect(store.listPublic().map((c) => c.id)).toContain(id);
    store.setLocked(id, true);
    expect(store.listPublic().map((c) => c.id)).not.toContain(id);
  });

  it('empty canvases are not listed; thread canvases are once something is on them', () => {
    const { id } = store.create('personal', 'Empty');
    store.setVisibility(id, 'edit');
    expect(store.listPublic().map((c) => c.id)).not.toContain(id);
    const t = store.ensureThread('t-art-7')!;
    expect(store.listPublic().map((c) => c.id)).not.toContain(t.id);
    store.applyOps(t.id, { elements: [rect()] }, true);
    expect(store.listPublic().map((c) => c.id)).toContain(t.id);
    expect(() => store.setVisibility(t.id, 'link')).toThrow(/thread/);
  });
});
