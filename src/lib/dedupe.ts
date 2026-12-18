/**
 * Canonical identity for images, shared by the server (search merge, index)
 * and the web app (feed). The same picture reaches us as many URLs:
 *
 *  - size/format variants      Wikimedia /thumb/…/800px-X.jpg, IIIF /full/640,/…,
 *                              Mastodon /small/ vs /original/, Bluesky thumb vs fullsize,
 *                              Flickr _b/_z suffixes, WordPress -800x600, ?width=…
 *  - wrappers                  /api/img?url=…, Lemmy image_proxy?url=…, Misskey media proxy
 *  - federated copies          a Mastodon post re-hosted by other instances / Misskey
 *  - tracking params           utm_*, fbclid, …
 *
 * imageKey() folds all of those to one string; two items that share any key
 * are the same image.
 */

const TRACKING = /^(utm_[a-z]+|fbclid|gclid|igshid|mc_cid|mc_eid|ref_src|ref|si|s|feature)$/i;
const SIZING = /^(w|h|width|height|size|sz|format|fm|fmt|quality|q|fit|crop|auto|dpr|resize|thumbnail|static|scale|max_width|max_height|name)$/i;

/** Remove tracking parameters only (safe to apply to URLs we actually fetch). */
export function stripTracking(raw: string): string {
  try {
    const u = new URL(raw);
    let changed = false;
    for (const k of [...u.searchParams.keys()]) {
      if (/^(utm_[a-z]+|fbclid|gclid|igshid|mc_cid|mc_eid)$/i.test(k)) {
        u.searchParams.delete(k);
        changed = true;
      }
    }
    return changed ? u.toString().replace(/\?$/, '') : raw;
  } catch {
    return raw;
  }
}

function unwrap(raw: string): string {
  let s = raw.trim();
  for (let i = 0; i < 4; i++) {
    // our own proxy, Lemmy's image proxy
    const m = s.match(/(?:\/api\/img|\/api\/v3\/image_proxy)\?(?:.*&)?url=([^&]+)/);
    if (m) {
      s = decodeURIComponent(m[1]);
      continue;
    }
    // Misskey media proxy: /image/<encoded host+path> or /static/<…>
    const mk = s.match(/^https?:\/\/proxy\.misskeyusercontent\.[a-z]+\/(?:image|static|avatar)\/([^?]+)/i);
    if (mk) {
      const inner = decodeURIComponent(mk[1]);
      s = /^https?:/i.test(inner) ? inner : `https://${inner}`;
      continue;
    }
    break;
  }
  return s;
}

export function imageKey(raw: string | undefined | null): string | null {
  if (!raw) return null;
  const s = unwrap(raw);

  // jschan files are content-addressed: /file/<sha256>.ext, /file/thumb/<sha256>.ext
  const chan = s.match(/\/file\/(?:thumb\/)?([a-f0-9]{64})/i);
  if (chan) return `chan:${chan[1].toLowerCase()}`;

  let u: URL;
  try {
    u = new URL(s, 'https://openchan.app');
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  let path = decodeURIComponent(u.pathname).replace(/\/+$/, '');

  // Bluesky CDN: /img/<preset>/plain/<did>/<cid>@jpeg
  const bsky = path.match(/\/img\/[^/]+\/plain\/[^/]+\/([a-z0-9]+)/i);
  if (host.endsWith('bsky.app') && bsky) return `bsky:${bsky[1]}`;

  // Wikimedia thumbs → original file
  if (host === 'upload.wikimedia.org') {
    const t = path.match(/^(\/wikipedia\/[^/]+)\/thumb(\/[0-9a-f]\/[0-9a-f]{2}\/[^/]+)\//i);
    if (t) path = t[1] + t[2];
    return `wm:${path.split('/').pop()?.toLowerCase()}`;
  }

  // IIIF image API: <base>/<region>/<size>/<rotation>/<quality>.<fmt>
  const iiif = path.match(/^(.*?)\/(?:full|square|\d+,\d+,\d+,\d+|pct:[^/]+)\/[^/]+\/!?\d+\/(?:default|color|gray|bitonal|native)\.\w+$/i);
  if (iiif) return `iiif:${host}${iiif[1]}`;

  // Mastodon-style media: …/media_attachments/files/<id path>/{original,small}/<hash>.ext
  const masto = path.match(/media_attachments\/files\/([\d/]+)\/(?:original|small)\/([^/.]+)/i);
  if (masto) return `masto:${host}:${masto[2]}`;

  // Wallhaven: thumbs and full share the wallpaper id
  if (host.endsWith('wallhaven.cc')) {
    const id = path.match(/(?:wallhaven-)?([a-z0-9]{6})\.\w+$/i);
    if (id) return `wallhaven:${id[1].toLowerCase()}`;
  }

  // Flickr: <id>_<secret>[_size].jpg
  if (host.endsWith('staticflickr.com')) {
    const id = path.match(/\/(\d+)_([a-f0-9]+)(?:_[a-z0-9]+)?\.\w+$/i);
    if (id) return `flickr:${id[1]}`;
  }

  // Poly Haven previews: asset_img/<kind>/<id>.png
  if (host === 'cdn.polyhaven.com') {
    const id = path.match(/asset_img\/[^/]+\/([^/.]+)\./);
    if (id) return `polyhaven:${id[1]}`;
  }

  // Generic: drop size suffixes and sizing/tracking params
  path = path.replace(/-\d{2,5}x\d{2,5}(?=\.\w+$)/, '').replace(/[_@](?:\d{2,5}w|\d+x|small|medium|large|thumb)(?=\.\w+$)/i, '');
  const kept = [...u.searchParams.entries()]
    .filter(([k]) => !TRACKING.test(k) && !SIZING.test(k))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v}`)
    .join('&');
  return `${host}${path}${kept ? `?${kept}` : ''}`;
}

/** Every identity an item has: its image URLs (original first). */
export function keysOf(item: { originalUrl?: string; fullUrl?: string; thumbUrl?: string }): string[] {
  const keys = new Set<string>();
  for (const u of [item.originalUrl, item.fullUrl, item.thumbUrl]) {
    const k = imageKey(u);
    if (k) keys.add(k);
  }
  return [...keys];
}
