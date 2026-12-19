import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Pause, Play, Plus, RotateCcw, X } from 'lucide-react';
import { href, userStore, useStore } from './state';
import { Empty, Spinner } from './ui';
import { Moderation } from './moderation';

/* The admin panel: everything that runs openchan, on one quiet page. */

export type AdminTab = 'overview' | 'sources' | 'crawl' | 'moderation' | 'takedowns';
const TABS: [AdminTab, string][] = [
  ['overview', 'Overview'],
  ['sources', 'Sources'],
  ['crawl', 'Crawl'],
  ['moderation', 'Moderation'],
  ['takedowns', 'Takedowns'],
];

export async function adminCall<T = Record<string, unknown>>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method: body === undefined ? 'GET' : 'POST',
    credentials: 'same-origin',
    headers: body === undefined ? { Accept: 'application/json' } : { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error || `Failed (${res.status})`);
  return data;
}

interface Lane {
  id: string;
  label: string;
  qi: number;
  page: number;
  requests: number;
  found: number;
  added: number;
  errors: number;
  backoffUntil: number;
  done: boolean;
  paused?: boolean;
  query: string | null;
  inflightSince?: number;
}
interface SourceRow {
  id: string;
  label: string;
  blurb: string;
  homepage: string;
  enabled?: boolean;
  disabled: boolean;
  requiresKey?: string;
  keyConfigured?: boolean;
  health: { last: { at: number; ms: number; count: number; error?: string }; ok: number; failed: number } | null;
}
export interface TakedownRow {
  id: string;
  at: number;
  scope: 'item' | 'url' | 'host';
  target: string;
  host: string;
  reason: string;
  note?: string;
  removed: number;
  undoneAt?: number;
}
interface Overview {
  index: { size: number; quality: { probed: number; pending: number; failed: number; dupes: number; ai: number; tiers: Record<string, number> } };
  crawl: { running: boolean; target: number; size: number; perHour: number | null; etaHours: number | null; vocabulary: number; lanes: Lane[] };
  cache: { diskBytes?: number; diskBudget: number; diskFiles: number; memoryHits?: number; diskHits?: number; misses?: number; warmQueue: number };
  sources: SourceRow[];
  settings: { instances: Record<'mastodon' | 'pixelfed' | 'lemmy' | 'arena', string[]>; vocab: string[]; pausedLanes: string[] };
  takedowns: TakedownRow[];
}

const n = (x: number | null | undefined) => (x == null ? '—' : x.toLocaleString());
const gb = (b?: number) => (b == null ? '—' : `${(b / 1024 ** 3).toFixed(1)} GB`);
const ago = (t?: number) => {
  if (!t) return '—';
  const s = (Date.now() - t) / 1000;
  return s < 60 ? `${Math.round(s)}s ago` : s < 3600 ? `${Math.round(s / 60)}m ago` : `${Math.round(s / 3600)}h ago`;
};

function useOverview() {
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(
    () =>
      adminCall<Overview>('/api/admin/overview').then(
        (d) => (setData(d), setError(null)),
        (e: Error) => setError(e.message),
      ),
    [],
  );
  useEffect(() => {
    void load();
    const iv = setInterval(() => document.visibilityState === 'visible' && void load(), 5000);
    return () => clearInterval(iv);
  }, [load]);
  return { data, error, reload: load };
}

export function Admin({ tab = 'overview' }: { tab?: AdminTab }) {
  const user = useStore(userStore);
  const { data, error, reload } = useOverview();
  if (user === undefined) return <Spinner />;
  if (!user?.admin) return <Empty title="This page is for openchan’s admins." />;
  return (
    <div className="admin">
      <div className="head">
        <div>
          <h1 className="title">Admin</h1>
          <p className="sub">
            {data ? `${n(data.index.size)} pictures · ${data.crawl.running ? `crawling ${n(data.crawl.perHour)}/h` : 'crawl stopped'}` : 'Loading…'}
          </p>
        </div>
      </div>
      <nav className="admin-tabs" aria-label="Admin sections">
        {TABS.map(([id, label]) => (
          <a key={id} className={`chip${tab === id ? ' on' : ''}`} href={href.admin(id)} aria-current={tab === id ? 'page' : undefined}>
            {label}
          </a>
        ))}
      </nav>
      {error && <p className="err">{error}</p>}
      {tab === 'moderation' ? (
        <Moderation />
      ) : !data ? (
        <Spinner />
      ) : tab === 'overview' ? (
        <OverviewTab d={data} reload={reload} />
      ) : tab === 'sources' ? (
        <SourcesTab d={data} reload={reload} />
      ) : tab === 'crawl' ? (
        <CrawlTab d={data} reload={reload} />
      ) : (
        <TakedownsTab d={data} reload={reload} />
      )}
    </div>
  );
}

function Stat({ label, value, hint }: { label: string; value: ReactNode; hint?: ReactNode }) {
  return (
    <div className="stat">
      <span className="stat-label">{label}</span>
      <strong className="stat-value">{value}</strong>
      {hint && <span className="stat-hint">{hint}</span>}
    </div>
  );
}

/** A button that runs an admin action, shows it's busy, and surfaces the error. */
function Act({ children, run, className = 'btn', title }: { children: ReactNode; run: () => Promise<unknown>; className?: string; title?: string }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  return (
    <>
      <button
        className={className}
        title={err ?? title}
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setErr(null);
          try {
            await run();
          } catch (e) {
            setErr((e as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        {children}
      </button>
      {err && <span className="err small">{err}</span>}
    </>
  );
}

function OverviewTab({ d, reload }: { d: Overview; reload: () => Promise<unknown> }) {
  const q = d.index.quality;
  const probedPct = d.index.size ? Math.round((q.probed / d.index.size) * 100) : 0;
  const hits = (d.cache.memoryHits ?? 0) + (d.cache.diskHits ?? 0);
  const hitRate = hits + (d.cache.misses ?? 0) ? Math.round((hits / (hits + (d.cache.misses ?? 0))) * 100) : null;
  const failing = d.sources.filter((s) => s.health?.last.error && s.health.last.error !== 'still loading');
  const stuck = d.crawl.lanes.filter((l) => l.inflightSince && Date.now() - l.inflightSince > 60_000);
  return (
    <>
      <div className="stats">
        <Stat label="Pictures" value={n(d.index.size)} hint={`target ${n(d.crawl.target)}`} />
        <Stat label="Crawl" value={d.crawl.running ? `${n(d.crawl.perHour)}/h` : 'stopped'} hint={d.crawl.etaHours ? `~${d.crawl.etaHours} h to target` : undefined} />
        <Stat label="Quality checked" value={`${probedPct}%`} hint={`${n(q.pending)} waiting · ${n(q.failed)} unreachable`} />
        <Stat label="Hidden" value={n(q.dupes + q.ai)} hint={`${n(q.dupes)} duplicates · ${n(q.ai)} AI`} />
        <Stat label="Image cache" value={gb(d.cache.diskBytes)} hint={`of ${gb(d.cache.diskBudget)}${hitRate != null ? ` · ${hitRate}% hits` : ''}`} />
        <Stat label="Takedowns" value={n(d.takedowns.filter((t) => !t.undoneAt).length)} hint={<a href={href.log()}>public log</a>} />
      </div>
      {(failing.length > 0 || stuck.length > 0) && (
        <div className="notice">
          {failing.length > 0 && (
            <p>
              <strong>Failing sources:</strong> {failing.map((s) => `${s.label} (${s.health!.last.error})`).join(', ')}
            </p>
          )}
          {stuck.length > 0 && (
            <p>
              <strong>Slow lanes:</strong> {stuck.map((l) => l.label).join(', ')} (the 90 s watchdog will move them on)
            </p>
          )}
        </div>
      )}
      <div className="row wrap">
        {d.crawl.running ? (
          <Act run={() => adminCall('/api/admin/crawl', { action: 'stop' }).then(reload)}>
            <Pause size={15} /> Stop crawling
          </Act>
        ) : (
          <Act className="btn primary" run={() => adminCall('/api/admin/crawl', { action: 'start', target: d.crawl.target }).then(reload)}>
            <Play size={15} /> Start crawling
          </Act>
        )}
        <a className="btn" href={href.admin('crawl')}>
          Lanes and terms
        </a>
        <a className="btn" href={href.admin('sources')}>
          Sources
        </a>
      </div>
    </>
  );
}

/** Where to get each source's free key (opens in a new tab). */
const KEY_PAGES: Record<string, string> = {
  pexels: 'https://www.pexels.com/api/new/',
  unsplash: 'https://unsplash.com/oauth/applications/new',
  pixabay: 'https://pixabay.com/api/docs/',
  giphy: 'https://developers.giphy.com/dashboard/',
  tmdb: 'https://www.themoviedb.org/settings/api',
};

function KeyForm({ s, reload }: { s: SourceRow; reload: () => Promise<unknown> }) {
  const [key, setKey] = useState('');
  const [err, setErr] = useState<string | null>(null);
  return (
    <form
      className="row key-form"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!key.trim()) return;
        try {
          await adminCall('/api/admin/source-key', { id: s.id, key });
          setKey('');
          setErr(null);
          await reload();
        } catch (x) {
          setErr((x as Error).message);
        }
      }}
    >
      <input className="field small grow" type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} placeholder={`Paste ${s.requiresKey}`} aria-label={`${s.label} API key`} />
      <button className="btn small primary" disabled={!key.trim()}>
        Save
      </button>
      {KEY_PAGES[s.id] && (
        <a className="small u" href={KEY_PAGES[s.id]} target="_blank" rel="noreferrer">
          Get a free key
        </a>
      )}
      {err && <span className="err small">{err}</span>}
    </form>
  );
}

function SourcesTab({ d, reload }: { d: Overview; reload: () => Promise<unknown> }) {
  const [testQ, setTestQ] = useState('poster');
  const [tests, setTests] = useState<Record<string, { ms: number; count: number; error: string | null; sample: { thumbUrl: string; title: string }[] }>>({});
  return (
    <>
      <p className="sub">Switch a source off and it leaves search and the crawl at once. Test runs one live search against it.</p>
      <div className="row">
        <input className="field" value={testQ} onChange={(e) => setTestQ(e.target.value)} placeholder="Test search" aria-label="Test search" />
      </div>
      <ul className="admin-list">
        {d.sources.map((s) => {
          const t = tests[s.id];
          const h = s.health?.last;
          const needsKey = s.requiresKey && !s.keyConfigured;
          return (
            <li key={s.id} className={s.disabled || needsKey ? 'off' : ''}>
              <div className="li-main">
                <strong>{s.label}</strong>
                <span className="dim small">
                  {needsKey
                    ? 'Off until it has an API key'
                    : h
                      ? `${h.error === 'still loading' ? `answered late (${(h.ms / 1000).toFixed(1)} s)` : h.error ? `failed: ${h.error}` : `${h.count} results in ${(h.ms / 1000).toFixed(1)} s`} · ${ago(h.at)}`
                      : 'no searches yet'}
                </span>
                {needsKey && <KeyForm s={s} reload={reload} />}
                {t && (
                  <div className="li-test">
                    <span className="small">{t.error ? `Error: ${t.error}` : `${t.count} results in ${(t.ms / 1000).toFixed(1)} s`}</span>
                    <div className="thumbs">
                      {t.sample.map((x, i) => (
                        <img key={i} src={x.thumbUrl.startsWith('/') ? x.thumbUrl : `/api/img?url=${encodeURIComponent(x.thumbUrl)}&any=1&w=360`} alt={x.title} loading="lazy" />
                      ))}
                    </div>
                  </div>
                )}
              </div>
              <div className="li-actions">
                {!s.disabled && !needsKey && (
                  <Act run={async () => setTests({ ...tests, [s.id]: await adminCall('/api/admin/source-test', { id: s.id, q: testQ }) })}>Test</Act>
                )}
                {s.requiresKey && s.keyConfigured && (
                  <button className="btn small ghost" title="Remove the saved key" onClick={() => confirm(`Remove the ${s.label} key?`) && void adminCall('/api/admin/source-key', { id: s.id, key: '' }).then(reload)}>
                    Key ✓
                  </button>
                )}
                {!needsKey && <button
                  className={`switch${!s.disabled ? ' on' : ''}`}
                  role="switch"
                  aria-checked={!s.disabled}
                  aria-label={`${s.label} on`}
                  onClick={() => void adminCall('/api/admin/source', { id: s.id, enabled: s.disabled }).then(reload)}
                />}
              </div>
            </li>
          );
        })}
      </ul>
      <h2 className="h2">Instances and channels</h2>
      <p className="sub">Fediverse servers and Are.na channels to read alongside the built-in ones.</p>
      {(['mastodon', 'pixelfed', 'lemmy', 'arena'] as const).map((kind) => (
        <ListEditor
          key={kind}
          label={kind === 'arena' ? 'Are.na channels' : `${kind[0].toUpperCase()}${kind.slice(1)} instances`}
          placeholder={kind === 'arena' ? 'channel-slug or are.na link' : 'instance.example'}
          items={d.settings.instances[kind]}
          add={(value) => adminCall('/api/admin/instances', { kind, value }).then(reload)}
          remove={(value) => adminCall('/api/admin/instances', { kind, value, remove: true }).then(reload)}
        />
      ))}
    </>
  );
}

function ListEditor({ label, placeholder, items, add, remove }: { label: string; placeholder: string; items: string[]; add: (v: string) => Promise<unknown>; remove: (v: string) => Promise<unknown> }) {
  const [v, setV] = useState('');
  const [err, setErr] = useState<string | null>(null);
  return (
    <div className="list-editor">
      <span className="small strong">{label}</span>
      <div className="chips wrap">
        {items.map((x) => (
          <span key={x} className="chip">
            {x}
            <button className="icon ghost tiny" aria-label={`Remove ${x}`} onClick={() => void remove(x)}>
              <X size={12} />
            </button>
          </span>
        ))}
        <form
          className="row"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!v.trim()) return;
            try {
              await add(v.trim());
              setV('');
              setErr(null);
            } catch (x) {
              setErr((x as Error).message);
            }
          }}
        >
          <input className="field small" value={v} onChange={(e) => setV(e.target.value)} placeholder={placeholder} aria-label={`Add to ${label}`} />
          <button className="icon" aria-label="Add">
            <Plus size={15} />
          </button>
        </form>
      </div>
      {err && <span className="err small">{err}</span>}
    </div>
  );
}

function CrawlTab({ d, reload }: { d: Overview; reload: () => Promise<unknown> }) {
  const [terms, setTerms] = useState('');
  const [target, setTarget] = useState(String(d.crawl.target));
  return (
    <>
      <div className="row wrap">
        <label className="small">
          Index target{' '}
          <input className="field small num" value={target} onChange={(e) => setTarget(e.target.value.replace(/\D/g, ''))} inputMode="numeric" />
        </label>
        {d.crawl.running ? (
          <>
            <Act run={() => adminCall('/api/admin/crawl', { action: 'stop' }).then(reload)}>
              <Pause size={15} /> Stop
            </Act>
            <Act
              run={async () => {
                await adminCall('/api/admin/crawl', { action: 'stop' });
                await new Promise((r) => setTimeout(r, 1500));
                await adminCall('/api/admin/crawl', { action: 'start', target: Number(target) });
                await reload();
              }}
            >
              <RotateCcw size={15} /> Restart with this target
            </Act>
          </>
        ) : (
          <Act className="btn primary" run={() => adminCall('/api/admin/crawl', { action: 'start', target: Number(target) }).then(reload)}>
            <Play size={15} /> Start
          </Act>
        )}
      </div>
      <table className="admin-table">
        <thead>
          <tr>
            <th>Lane</th>
            <th>Now reading</th>
            <th className="num">Term</th>
            <th className="num">Added</th>
            <th className="num">Errors</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {d.crawl.lanes.map((l) => (
            <tr key={l.id} className={l.paused || l.done ? 'off' : ''}>
              <td>{l.label}</td>
              <td className="dim">{l.paused ? 'paused' : l.done ? 'finished' : l.backoffUntil > Date.now() ? `waiting (${l.query ?? ''})` : (l.query ?? '—')}</td>
              <td className="num">
                {l.qi}/{d.crawl.vocabulary}
              </td>
              <td className="num">{n(l.added)}</td>
              <td className="num">{n(l.errors)}</td>
              <td>
                {!l.id.startsWith('social') && l.id !== 'arena' && (
                  <button
                    className="icon ghost"
                    aria-label={l.paused ? `Resume ${l.label}` : `Pause ${l.label}`}
                    onClick={() => void adminCall('/api/admin/lane', { id: l.id, paused: !l.paused }).then(reload)}
                  >
                    {l.paused ? <Play size={14} /> : <Pause size={14} />}
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <h2 className="h2">Your crawl terms</h2>
      <p className="sub">Added after the built-in {n(d.crawl.vocabulary - d.settings.vocab.length)} terms; lanes that finished pick them up right away.</p>
      <form
        className="row"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!terms.trim()) return;
          await adminCall('/api/admin/vocab', { add: terms });
          setTerms('');
          await reload();
        }}
      >
        <input className="field grow" value={terms} onChange={(e) => setTerms(e.target.value)} placeholder="e.g. risograph zine, soviet bus stop, protest banner" aria-label="New crawl terms, comma separated" />
        <button className="btn primary">Add</button>
      </form>
      <div className="chips wrap">
        {d.settings.vocab.map((t) => (
          <span key={t} className="chip">
            {t}
            <button className="icon ghost tiny" aria-label={`Remove ${t}`} onClick={() => void adminCall('/api/admin/vocab', { remove: t }).then(reload)}>
              <X size={12} />
            </button>
          </span>
        ))}
      </div>
      <WebCrawl />
    </>
  );
}

interface WebState {
  running: boolean;
  pagesVisited: number;
  maxPages: number;
  imagesFound: number;
  added: number;
  errors: number;
  current?: string;
  log: { at: number; text: string; level: string }[];
}

function WebCrawl() {
  const [seeds, setSeeds] = useState('');
  const [pages, setPages] = useState('300');
  const [st, setSt] = useState<WebState | null>(null);
  const load = useCallback(() => adminCall<{ webCrawl: WebState }>('/api/web/status').then((d) => setSt(d.webCrawl), () => {}), []);
  useEffect(() => {
    void load();
    const iv = setInterval(() => document.visibilityState === 'visible' && void load(), 4000);
    return () => clearInterval(iv);
  }, [load]);
  return (
    <>
      <h2 className="h2">Crawl a website</h2>
      <p className="sub">Reads a site’s pages and indexes the pictures on it (same site only, robots.txt respected).</p>
      <form
        className="row wrap"
        onSubmit={async (e) => {
          e.preventDefault();
          await adminCall('/api/web/start', { seeds, maxPages: Number(pages) || 300, sameSite: true });
          await load();
        }}
      >
        <input className="field grow" value={seeds} onChange={(e) => setSeeds(e.target.value)} placeholder="https://example.org/gallery (several: one per line or comma)" aria-label="Website addresses" />
        <label className="small">
          up to <input className="field small num" value={pages} onChange={(e) => setPages(e.target.value.replace(/\D/g, ''))} inputMode="numeric" /> pages
        </label>
        {st?.running ? (
          <Act run={() => adminCall('/api/web/stop', {}).then(load)}>Stop</Act>
        ) : (
          <button className="btn primary" disabled={!seeds.trim()}>
            Crawl
          </button>
        )}
      </form>
      {st && (st.running || st.pagesVisited > 0) && (
        <p className="small dim">
          {st.running ? 'Running' : 'Finished'}: {n(st.pagesVisited)}/{n(st.maxPages)} pages · {n(st.imagesFound)} pictures found · {n(st.added)} added
          {st.errors ? ` · ${st.errors} errors` : ''}
          {st.running && st.current ? ` · ${st.current}` : ''}
        </p>
      )}
    </>
  );
}

const REASONS: [string, string][] = [
  ['copyright', 'Copyright'],
  ['illegal', 'Illegal content'],
  ['privacy', 'Privacy'],
  ['consent', 'Posted without consent'],
  ['spam', 'Spam'],
  ['other', 'Other'],
];
export const reasonLabel = (r: string) => REASONS.find(([k]) => k === r)?.[1] ?? r;

/** The takedown form, shared by the Takedowns tab and the viewer. */
export function TakedownForm({ preset, onDone }: { preset?: { target: string; url?: string; pageUrl?: string; label?: string }; onDone?: () => void }) {
  const [scope, setScope] = useState<'item' | 'host'>('item');
  const [target, setTarget] = useState(preset?.target ?? '');
  const [reason, setReason] = useState('copyright');
  const [note, setNote] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const hostOfPreset = (() => {
    try {
      return preset?.pageUrl ? new URL(preset.pageUrl).hostname.replace(/^www\./, '') : '';
    } catch {
      return '';
    }
  })();
  return (
    <form
      className="takedown-form"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setErr(null);
        try {
          await adminCall('/api/admin/takedown', {
            scope,
            target: scope === 'host' ? (preset ? hostOfPreset : target) : target,
            url: scope === 'item' ? preset?.url : undefined,
            pageUrl: preset?.pageUrl,
            reason,
            note,
          });
          setTarget(preset?.target ?? '');
          setNote('');
          onDone?.();
        } catch (x) {
          setErr((x as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      <div className="seg-mini" role="radiogroup" aria-label="What to take down">
        <button type="button" role="radio" aria-checked={scope === 'item'} className={scope === 'item' ? 'on' : ''} onClick={() => setScope('item')}>
          {preset ? 'This picture' : 'One picture'}
        </button>
        <button type="button" role="radio" aria-checked={scope === 'host'} className={scope === 'host' ? 'on' : ''} onClick={() => setScope('host')}>
          {preset ? `Everything from ${hostOfPreset || 'this site'}` : 'A whole site'}
        </button>
      </div>
      {!preset && (
        <input
          className="field"
          value={target}
          onChange={(e) => setTarget(e.target.value)}
          placeholder={scope === 'host' ? 'example.com' : 'Picture id, image address or openchan image link'}
          aria-label="What to take down"
          required
        />
      )}
      <select className="field" value={reason} onChange={(e) => setReason(e.target.value)} aria-label="Reason">
        {REASONS.map(([k, label]) => (
          <option key={k} value={k}>
            {label}
          </option>
        ))}
      </select>
      <input className="field" value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} placeholder="Public note, e.g. “DMCA notice from the rights holder”" aria-label="Public note" />
      <p className="fine">The public log shows the reason, the note, the site and the date. Never who asked.</p>
      {err && <p className="err">{err}</p>}
      <button className="btn danger" disabled={busy}>
        {busy ? 'Taking down…' : 'Take down'}
      </button>
    </form>
  );
}

function TakedownsTab({ d, reload }: { d: Overview; reload: () => Promise<unknown> }) {
  return (
    <>
      <p className="sub">
        Takedowns leave search, the index and the image cache at once, and appear in the <a href={href.log()}>public log</a>.
      </p>
      <TakedownForm onDone={() => void reload()} />
      <h2 className="h2">History</h2>
      {d.takedowns.length === 0 ? (
        <p className="dim">None yet.</p>
      ) : (
        <table className="admin-table">
          <thead>
            <tr>
              <th>When</th>
              <th>What</th>
              <th>Reason</th>
              <th className="num">Removed</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {d.takedowns.map((t) => (
              <tr key={t.id} className={t.undoneAt ? 'off' : ''}>
                <td>{new Date(t.at).toLocaleDateString()}</td>
                <td>
                  <span className="clip" title={t.target}>
                    {t.scope === 'host' ? `Site: ${t.target}` : `${t.host || '?'} · ${t.target}`}
                  </span>
                  {t.note && <span className="dim small"> · {t.note}</span>}
                </td>
                <td>{reasonLabel(t.reason)}</td>
                <td className="num">{n(t.removed)}</td>
                <td>{!t.undoneAt ? <Act className="btn small" run={() => adminCall('/api/admin/takedown/undo', { id: t.id }).then(reload)}>Undo</Act> : <span className="dim small">undone</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}
