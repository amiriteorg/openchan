export const USER_AGENT =
  'OpenChan/1.0 (open visual research studio; local moodboard app)';

export async function fetchJson<T>(
  url: string,
  opts: { timeout?: number; headers?: Record<string, string> } = {},
): Promise<T> {
  const res = await fetch(url, {
    headers: {
      'User-Agent': USER_AGENT,
      Accept: 'application/json',
      ...opts.headers,
    },
    signal: AbortSignal.timeout(opts.timeout ?? 7500),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  return (await res.json()) as T;
}

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  rsquo: '’',
  lsquo: '‘',
  ldquo: '“',
  rdquo: '”',
  copy: '©',
};

export function stripHtml(input: unknown): string {
  if (typeof input !== 'string') return '';
  return input
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, code: string) => {
      if (code.startsWith('#x') || code.startsWith('#X')) {
        const n = parseInt(code.slice(2), 16);
        return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
      }
      if (code.startsWith('#')) {
        const n = parseInt(code.slice(1), 10);
        return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
      }
      return ENTITIES[code.toLowerCase()] ?? m;
    })
    .replace(/\s+/g, ' ')
    .trim();
}

export function truncate(input: string, max: number): string {
  const s = (input ?? '').trim();
  if (s.length <= max) return s;
  const cut = s.slice(0, max - 1);
  const lastSpace = cut.lastIndexOf(' ');
  return `${(lastSpace > max * 0.6 ? cut.slice(0, lastSpace) : cut).trim()}…`;
}

/** Normalize a tag: lowercase, single-spaced, stripped of punctuation. */
export function cleanTag(input: unknown): string {
  if (typeof input !== 'string') return '';
  return input
    .toLowerCase()
    .replace(/[_|]/g, ' ')
    .replace(/[^\p{L}\p{N} \-+&]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 28);
}

export function uniq<T>(arr: T[]): T[] {
  return [...new Set(arr)];
}

export function cleanTags(list: unknown[], max = 8): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of list) {
    const tag = cleanTag(raw);
    if (!tag || tag.length < 2 || seen.has(tag)) continue;
    seen.add(tag);
    out.push(tag);
    if (out.length >= max) break;
  }
  return out;
}

export function titleCase(input: string): string {
  return input
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .trim();
}

export function hostOf(url: string | undefined): string {
  if (!url) return '';
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

export function keywordsOf(query: string, max = 4): string[] {
  return cleanTags(query.toLowerCase().split(/[^\p{L}\p{N}]+/u), max);
}
