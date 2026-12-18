import { useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight,
  Bookmark,
  ChevronDown,
  Plus,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { SavedImage, WorkspaceState } from '../types';
import { FitToggle } from '../components/FitToggle';
import { Masonry } from '../components/Masonry';
import { Spinner } from '../components/primitives';
import {
  FAMILIES,
  allTagsOf,
  colorOrder,
  insightFor,
  useAnalysis,
  useAnalysisVersion,
} from '../lib/colors';
import { imageSrc } from '../lib/image';
import { discoverHash, navigate } from '../lib/router';
import { sourceTint } from '../lib/sources';
import { useWorkspace } from '../lib/store';
import { useUI } from '../lib/ui-context';
import { cx, relTime } from '../lib/utils';

type VaultSort = 'newest' | 'oldest' | 'title' | 'color';

const SORTS: { id: VaultSort; label: string }[] = [
  { id: 'newest', label: 'Newest first' },
  { id: 'oldest', label: 'Oldest first' },
  { id: 'title', label: 'Title A–Z' },
  { id: 'color', label: 'Colour sweep' },
];

export function countImageUsage(boards: WorkspaceState['boards'], id: string): number {
  let n = 0;
  for (const b of boards) {
    if (b.kind === 'imageboard') n += b.imageIds.filter((x) => x === id).length;
    else if (b.kind === 'storyboard') n += b.shots.filter((s) => s.imageId === id).length;
    else n += b.items.filter((i) => i.kind === 'image' && i.imageId === id).length;
  }
  return n;
}

function SavedTile({
  image,
  index,
  activeTag,
  onOpen,
  onTag,
  onRemove,
}: {
  image: SavedImage;
  index: number;
  activeTag: string | null;
  onOpen: (index: number) => void;
  onTag: (tag: string) => void;
  onRemove: () => void;
}) {
  const ui = useUI();
  const workspace = useWorkspace();
  const fit = workspace.state.settings.cardFit ?? 'cover';
  const analysis = useAnalysis(image.id);
  const [confirming, setConfirming] = useState(false);
  const insight = insightFor(image);
  const aspect = Math.min(2.1, Math.max(0.55, insight.aspect));
  const palette = analysis?.palette ?? image.palette ?? [];
  const tags = allTagsOf(image).slice(0, 6);
  const tint = sourceTint(image.source);

  return (
    <div
      className="tile group animate-tile overflow-hidden rounded-[16px] border border-ink/[0.07] bg-[#fdfcf9] transition duration-300 hover:border-ink/20 hover:shadow-[0_22px_55px_-24px_rgba(20,19,17,0.22)]"
      style={{ animationDelay: `${Math.min(index, 14) * 26}ms` }}
    >
      <div className="relative overflow-hidden bg-[#efebe3]" style={{ aspectRatio: `1 / ${aspect}` }}>
        <button
          type="button"
          onClick={() => onOpen(index)}
          className="tile-media absolute inset-0 block w-full cursor-zoom-in"
          aria-label={`Open ${image.title}`}
        >
          <img
            src={imageSrc(image, 'thumb')}
            alt={image.title}
            loading="lazy"
            draggable={false}
            crossOrigin="anonymous"
            decoding="async"
            className={cx('h-full w-full', fit === 'contain' ? 'object-contain' : 'object-cover')}
          />
        </button>
        <div className="pointer-events-none absolute inset-x-0 top-0 h-20 bg-gradient-to-b from-black/55 to-transparent opacity-0 transition group-hover:opacity-100" />
        <div className="absolute right-2.5 top-2.5 z-10 flex items-center gap-1.5 opacity-0 transition group-hover:opacity-100 group-focus-within:opacity-100">
          <button
            type="button"
            onClick={() => ui.openSave(image)}
            title="Add to board"
            aria-label="Add to board"
            className="flex h-8 w-8 items-center justify-center rounded-full border border-ink/15 bg-black/50 text-white/85 backdrop-blur-md transition hover:border-[#ff5a2c]/60 hover:bg-[#ff5a2c] hover:text-[#190b05]"
          >
            <Plus className="h-4 w-4" />
          </button>
          {confirming ? (
            <button
              type="button"
              onClick={onRemove}
              onMouseLeave={() => setConfirming(false)}
              className="flex h-8 items-center rounded-full border border-red-500/40 bg-red-500 px-3 text-xs font-semibold text-white backdrop-blur-md hover:bg-red-600"
            >
              Remove?
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setConfirming(true)}
              title="Remove from vault"
              aria-label="Remove from vault"
              className="flex h-8 w-8 items-center justify-center rounded-full border border-ink/15 bg-black/50 text-white/85 backdrop-blur-md transition hover:border-red-400/50 hover:bg-red-500/85 hover:text-white"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
        {palette.length > 0 && (
          <div className="pointer-events-none absolute bottom-2.5 right-2.5 flex overflow-hidden rounded-full opacity-0 shadow-md ring-1 ring-ink/20 transition group-hover:opacity-100">
            {palette.slice(0, 5).map((hex, i) => (
              <span key={`${hex}-${i}`} className="h-3.5 w-3.5" style={{ backgroundColor: hex }} />
            ))}
          </div>
        )}
      </div>
      <div className="p-3.5">
        <div className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.12em] text-ink/35">
          <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: tint }} />
          {image.sourceName}
          <span className="ml-auto normal-case tracking-normal text-ink/25">
            {relTime(image.savedAt)}
          </span>
        </div>
        <button
          type="button"
          onClick={() => onOpen(index)}
          className="mt-1.5 block w-full text-left"
        >
          <p className="line-clamp-1 text-[14px] font-medium text-ink/90">{image.title}</p>
          {image.creator && (
            <p className="mt-0.5 line-clamp-1 text-xs text-ink/40">{image.creator}</p>
          )}
        </button>
        {tags.length > 0 && (
          <div className="mt-2.5 flex flex-wrap gap-1">
            {tags.map((t) => {
              const custom = image.customTags.includes(t);
              const active = activeTag === t.toLowerCase();
              return (
                <button
                  key={t}
                  type="button"
                  onClick={() => onTag(t)}
                  className={cx(
                    'rounded-full border px-2 py-0.5 text-[10px] font-medium transition',
                    active
                      ? 'border-[#ff5a2c] bg-[#ff5a2c] text-white'
                      : custom
                        ? 'border-[#ff5a2c]/35 bg-[#ff5a2c]/10 text-[#b8451f] hover:border-[#ff5a2c]/60'
                        : 'border-ink/[0.08] text-ink/50 hover:border-ink/25 hover:text-ink/85',
                  )}
                >
                  {t}
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

export function LibraryPage() {
  const workspace = useWorkspace();
  const ui = useUI();
  const [search, setSearch] = useState('');
  const [activeTag, setActiveTag] = useState<string | null>(null);
  const [sort, setSort] = useState<VaultSort>('newest');
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const analysisVersion = useAnalysisVersion();

  const allImages = useMemo(
    () => Object.values(workspace.images).sort((a, b) => b.savedAt - a.savedAt),
    [workspace.images],
  );

  const tagCounts = useMemo(() => {
    const counts = new Map<string, { label: string; count: number; custom: boolean }>();
    for (const img of allImages) {
      for (const t of allTagsOf(img)) {
        const key = t.toLowerCase();
        const entry = counts.get(key);
        if (entry) {
          entry.count++;
          if (img.customTags.includes(t)) entry.custom = true;
        } else {
          counts.set(key, { label: t, count: 1, custom: img.customTags.includes(t) });
        }
      }
    }
    return [...counts.entries()]
      .map(([key, v]) => ({ key, ...v }))
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
      .slice(0, 18);
  }, [allImages]);

  const filtered = useMemo(() => {
    void analysisVersion;
    const q = search.trim().toLowerCase();
    let list = allImages.filter((img) => {
      if (activeTag) {
        if (!allTagsOf(img).some((t) => t.toLowerCase() === activeTag)) return false;
      }
      if (q) {
        const hay = [img.title, img.creator ?? '', img.sourceName, ...allTagsOf(img)]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    if (sort === 'oldest') list = [...list].sort((a, b) => a.savedAt - b.savedAt);
    else if (sort === 'title') list = [...list].sort((a, b) => a.title.localeCompare(b.title));
    else if (sort === 'color') {
      const order = FAMILIES.map((f) => f.id);
      list = [...list].sort((a, b) => {
        const ia = insightFor(a);
        const ib = insightFor(b);
        const da = colorOrder(ia.family);
        const db = colorOrder(ib.family);
        if (da !== db) return da - db;
        return ia.hue - ib.hue;
      });
    }
    return list;
  }, [activeTag, allImages, analysisVersion, search, sort]);

  const handleUpload = async (files: FileList | null) => {
    if (!files || !files.length) return;
    setUploading(true);
    let ok = 0;
    for (const file of Array.from(files)) {
      try {
        await workspace.addUpload(file);
        ok++;
      } catch (err) {
        ui.toast(err instanceof Error ? err.message : 'Upload failed', { tone: 'error' });
      }
    }
    setUploading(false);
    if (ok > 0) ui.toast(`${ok} ${ok === 1 ? 'image' : 'images'} added to your vault`, { tone: 'success' });
    if (fileRef.current) fileRef.current.value = '';
  };

  const removeImage = (img: SavedImage) => {
    const used = countImageUsage(workspace.state.boards, img.id);
    workspace.deleteSavedImage(img.id);
    ui.toast(used > 0 ? 'Removed from vault and its boards' : 'Removed from vault');
    if (activeTag && !workspace.images[img.id]) {
      // keep filter; harmless
    }
  };

  const openAt = (img: SavedImage) => {
    const idx = filtered.findIndex((x) => x.id === img.id);
    ui.openLightbox(filtered, idx < 0 ? 0 : idx);
  };

  return (
    <div className="mx-auto max-w-[1600px] px-5 pb-24 pt-9 sm:px-8">
      <div className="flex flex-wrap items-end justify-between gap-5">
        <div>
          <p className="font-mono text-[11px] font-medium uppercase tracking-[0.2em] text-[#d9532a]">
            The vault
          </p>
          <h1 className="mt-2 font-serif text-[48px] leading-[0.95] tracking-[-0.02em] text-[#141311] sm:text-[58px]">
            Saved, <em className="italic">sorted.</em>
          </h1>
          <p className="mt-3 max-w-[500px] text-sm leading-relaxed text-ink/45">
            Every image you bookmark or place on a board lands here — with its palette, automatic
            mood tags, your own tags, and full credit to its maker.
          </p>
        </div>
        <div className="flex items-center gap-2.5">
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            multiple
            className="hidden"
            onChange={(e) => handleUpload(e.target.files)}
          />
          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            disabled={uploading}
            className="inline-flex h-11 items-center gap-2 rounded-xl border border-ink/10 bg-ink/[0.04] px-4 text-sm font-medium text-ink/80 transition hover:border-ink/25 hover:bg-ink/[0.07] hover:text-ink disabled:opacity-60"
          >
            {uploading ? <Spinner className="h-4 w-4" /> : <Upload className="h-4 w-4" />}
            Upload
          </button>
          <button
            type="button"
            onClick={() => navigate(discoverHash())}
            className="inline-flex h-11 items-center gap-2 rounded-xl bg-[#ff5a2c] px-5 text-sm font-semibold text-[#180b05] transition hover:bg-[#ff6f45] active:scale-[0.98]"
          >
            Find images
            <ArrowUpRight className="h-4 w-4" />
          </button>
        </div>
      </div>

      {allImages.length === 0 ? (
        <div className="mt-10 flex flex-col items-center justify-center rounded-[28px] border border-dashed border-ink/12 bg-[radial-gradient(circle_at_50%_0%,rgba(255,90,44,0.09),transparent_55%)] px-6 py-20 text-center">
          <span className="flex h-14 w-14 items-center justify-center rounded-2xl border border-ink/10 bg-ink/[0.04] text-[#d9532a]">
            <Bookmark className="h-6 w-6" />
          </span>
          <h2 className="mt-5 font-serif text-[34px] leading-tight text-[#141311]">
            Your vault is empty — for about ten seconds
          </h2>
          <p className="mt-2 max-w-[420px] text-sm leading-relaxed text-ink/45">
            Search the open web and hit the bookmark on anything worth keeping, upload your own
            references, or drop images straight onto a board.
          </p>
          <div className="mt-6 flex flex-wrap justify-center gap-2.5">
            <button
              type="button"
              onClick={() => navigate(discoverHash())}
              className="inline-flex h-11 items-center gap-2 rounded-xl bg-[#ff5a2c] px-5 text-sm font-semibold text-[#180b05] transition hover:bg-[#ff6f45]"
            >
              Browse the open web
            </button>
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              className="inline-flex h-11 items-center gap-2 rounded-xl border border-ink/12 bg-ink/[0.04] px-4 text-sm font-medium text-ink/80 transition hover:bg-ink/[0.08]"
            >
              <Upload className="h-4 w-4" />
              Upload images
            </button>
          </div>
        </div>
      ) : (
        <>
          {/* toolbar */}
          <div className="mt-8 space-y-3 rounded-2xl border border-ink/[0.07] bg-ink/[0.02] p-3.5 sm:p-4">
            <div className="flex flex-wrap items-center gap-3">
              <div className="relative min-w-[200px] flex-1 sm:max-w-xs">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink/30" />
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search your vault…"
                  className="h-10 w-full rounded-xl border border-ink/10 bg-ink/[0.04] pl-9 pr-8 text-sm text-ink placeholder:text-ink/30 outline-none transition focus:border-[#ff5a2c]/60 focus:bg-ink/[0.06]"
                />
                {search && (
                  <button
                    type="button"
                    onClick={() => setSearch('')}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-full p-1 text-ink/35 hover:text-ink"
                    aria-label="Clear search"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
              <span className="text-xs text-ink/35">
                {filtered.length} of {allImages.length} {allImages.length === 1 ? 'image' : 'images'}
              </span>
              <FitToggle className="ml-auto" />
              <div className="relative">
                <select
                  value={sort}
                  onChange={(e) => setSort(e.target.value as VaultSort)}
                  className="h-10 cursor-pointer appearance-none rounded-xl border border-ink/10 bg-[#ffffff] pl-3 pr-8 text-[13px] font-medium text-ink/80 outline-none transition hover:border-ink/20 focus:border-[#ff5a2c]/60"
                  aria-label="Sort vault"
                >
                  {SORTS.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.label}
                    </option>
                  ))}
                </select>
                <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink/40" />
              </div>
            </div>
            {tagCounts.length > 0 && (
              <div className="flex items-start gap-2.5">
                <span className="mt-1.5 hidden shrink-0 font-mono text-[10px] font-medium uppercase tracking-[0.16em] text-ink/30 sm:block">
                  Tags
                </span>
                <div className="no-scrollbar flex flex-1 flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setActiveTag(null)}
                    className={cx(
                      'rounded-full px-2.5 py-1 text-[11px] font-medium transition',
                      activeTag === null
                        ? 'bg-[#141311] text-[#f6f4ef]'
                        : 'border border-ink/10 text-ink/50 hover:border-ink/25 hover:text-ink',
                    )}
                  >
                    All
                  </button>
                  {tagCounts.map((t) => {
                    const active = activeTag === t.key;
                    return (
                      <button
                        key={t.key}
                        type="button"
                        onClick={() => setActiveTag(active ? null : t.key)}
                        className={cx(
                          'inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium transition',
                          active
                            ? 'bg-[#ff5a2c] text-white'
                            : t.custom
                              ? 'border border-[#ff5a2c]/30 bg-[#ff5a2c]/[0.07] text-[#b8451f] hover:border-[#ff5a2c]/60'
                              : 'border border-ink/10 text-ink/55 hover:border-ink/25 hover:text-ink',
                        )}
                      >
                        {t.label}
                        <span className={cx('font-mono text-[9px]', active ? 'text-ink/50' : 'text-ink/30')}>
                          {t.count}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {filtered.length === 0 ? (
            <div className="mt-8 flex flex-col items-center justify-center rounded-3xl border border-dashed border-ink/10 px-6 py-16 text-center">
              <p className="font-serif text-3xl text-ink/75">Nothing in the vault matches</p>
              <p className="mt-2 text-sm text-ink/40">Try a different tag or clear the search.</p>
              <button
                type="button"
                onClick={() => {
                  setActiveTag(null);
                  setSearch('');
                }}
                className="mt-5 inline-flex h-10 items-center gap-2 rounded-xl bg-[#141311] px-4 text-sm font-semibold text-[#f6f4ef] transition hover:bg-[#e9e5dc]"
              >
                Clear filters
              </button>
            </div>
          ) : (
            <div className="mt-6">
              <Masonry
                items={filtered}
                get={(image) => {
                  const insight = insightFor(image);
                  return { key: image.id, aspect: Math.min(1.7, Math.max(0.66, insight.aspect)) };
                }}
                render={(image, index) => (
                  <SavedTile
                    image={image}
                    index={index}
                    activeTag={activeTag}
                    onOpen={() => openAt(image)}
                    onTag={(tag) => setActiveTag(tag.toLowerCase())}
                    onRemove={() => removeImage(image)}
                  />
                )}
                minColWidth={250}
                gap={16}
                maxCols={5}
              />
            </div>
          )}
        </>
      )}
    </div>
  );
}
