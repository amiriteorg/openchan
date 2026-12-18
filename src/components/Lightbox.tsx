import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowUpRight,
  Bookmark,
  BookmarkCheck,
  Check,
  ChevronLeft,
  ChevronRight,
  FolderPlus,
  Link2,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import {
  FAMILIES,
  allTagsOf,
  tagsForSaved,
  useAnalysis,
} from '../lib/colors';
import { imageSrc, imageSrcSet, qualityFor } from '../lib/image';
import { sourceLabel, sourceTint } from '../lib/sources';
import { useWorkspace } from '../lib/store';
import { useUI, type LightboxState } from '../lib/ui-context';
import { cx, isTypingTarget } from '../lib/utils';
import { Spinner, Wordmark } from './primitives';

export function Lightbox({
  state,
  onClose,
  onIndex,
}: {
  state: LightboxState | null;
  onClose: () => void;
  onIndex: (index: number) => void;
}) {
  const open = !!state && state.list.length > 0;
  if (!open) return null;
  return <LightboxInner state={state!} onClose={onClose} onIndex={onIndex} />;
}

function LightboxInner({
  state,
  onClose,
  onIndex,
}: {
  state: LightboxState;
  onClose: () => void;
  onIndex: (index: number) => void;
}) {
  const workspace = useWorkspace();
  const ui = useUI();
  const total = state.list.length;
  const index = ((state.index % total) + total) % total;
  const raw = state.list[index];
  const savedImage = workspace.images[raw.id];
  const image = savedImage ?? raw;
  const analysis = useAnalysis(raw.id);
  const [tagInput, setTagInput] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [currentSrc, setCurrentSrc] = useState(() => imageSrc(image, 'full'));
  const [copied, setCopied] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setLoaded(false);
    setCurrentSrc(imageSrc(image, 'full'));
    setTagInput('');
    panelRef.current?.scrollTo({ top: 0 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [raw.id]);

  const go = useCallback(
    (dir: number) => {
      if (total < 2) return;
      onIndex(((index + dir) % total + total) % total);
    },
    [index, onIndex, total],
  );

  // Warm the full-size images on either side so swiping feels instant.
  useEffect(() => {
    if (total < 2) return;
    const nexts = [state.list[(index + 1) % total], state.list[(index - 1 + total) % total]];
    const timers = nexts.map((item) =>
      window.setTimeout(() => {
        if (!item || item.source === 'upload') return;
        const src = imageSrc(item, 'full');
        if (!src || src.startsWith('data:')) return;
        const img = new Image();
        img.decoding = 'async';
        img.src = src;
      }, 120),
    );
    return () => timers.forEach((id) => window.clearTimeout(id));
  }, [index, state.list, total]);

  const touchRef = useRef<{ x: number; y: number; at: number } | null>(null);
  const onStageTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length !== 1) {
      touchRef.current = null;
      return;
    }
    const touch = e.touches[0];
    touchRef.current = { x: touch.clientX, y: touch.clientY, at: Date.now() };
  };
  const onStageTouchEnd = (e: React.TouchEvent) => {
    const start = touchRef.current;
    touchRef.current = null;
    if (!start || !e.changedTouches.length) return;
    const touch = e.changedTouches[0];
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;
    const dt = Date.now() - start.at;
    if (dt > 700) return;
    if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.2) {
      go(dx < 0 ? 1 : -1);
      if (typeof navigator !== 'undefined' && 'vibrate' in navigator) navigator.vibrate?.(6);
    } else if (dy > 110 && Math.abs(dy) > Math.abs(dx) * 1.4) {
      onClose();
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target)) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        go(1);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        go(-1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [go, onClose]);

  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);

  const palette = useMemo(() => {
    if (image.palette && image.palette.length) return image.palette;
    return analysis?.palette ?? [];
  }, [analysis, image.palette]);
  const family = FAMILIES.find((f) => f.id === analysis?.family);

  const tagGroups = useMemo(() => {
    if (savedImage) return tagsForSaved(savedImage);
    return {
      custom: [] as string[],
      auto: analysis?.tags ?? [],
      source: raw.tags ?? [],
    };
  }, [analysis, raw.tags, savedImage]);

  const totalTags = savedImage ? allTagsOf(savedImage).length : tagGroups.auto.length + tagGroups.source.length;

  const handleAddTag = (e: React.FormEvent) => {
    e.preventDefault();
    const value = tagInput.trim();
    if (!value) return;
    let targetId = savedImage?.id;
    if (!targetId) {
      const created = workspace.ensureSaved(raw);
      targetId = created.id;
      ui.toast('Saved to vault');
    }
    workspace.addCustomTag(targetId, value);
    setTagInput('');
  };

  const handleSaveToggle = () => {
    if (savedImage) {
      const wasUpload = !!savedImage.uploaded;
      workspace.deleteSavedImage(savedImage.id);
      ui.toast('Removed from vault');
      if (wasUpload) onClose();
    } else {
      workspace.ensureSaved(raw);
      ui.toast('Saved to vault');
    }
  };

  const copyLink = async () => {
    const url = image.originalUrl || image.fullUrl || image.thumbUrl || image.pageUrl;
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      ui.toast('Image URL copied');
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      ui.toast('Could not copy to clipboard', { tone: 'error' });
    }
  };

  const onImgError = () => {
    const fallback = imageSrc(image, 'thumb');
    if (currentSrc !== fallback) setCurrentSrc(fallback);
    else setLoaded(true);
  };

  const tint = sourceTint(image.source);
  const srcLabel = sourceLabel(image.source);
  const dims = image.width && image.height ? `${image.width} × ${image.height}` : null;
  const quality = qualityFor(image);
  const isUpload = image.source === 'upload';

  return createPortal(
    <div
      className="fixed inset-0 z-[90] flex flex-col bg-[#f6f4ef]/95 backdrop-blur-xl animate-fade"
      role="dialog"
      aria-modal="true"
      aria-label="Image detail"
    >
      <div
        className="flex min-h-14 shrink-0 items-center justify-between border-b border-ink/[0.07] px-4 pb-0 pt-[env(safe-area-inset-top)] sm:px-6"
      >
        <div className="flex items-center gap-4">
          <Wordmark compact />
          <span className="hidden text-xs font-medium uppercase tracking-[0.18em] text-ink/40 sm:inline">
            Image detail
          </span>
          <span className="rounded-full border border-ink/10 bg-ink/[0.04] px-2.5 py-0.5 font-mono text-[11px] text-ink/55">
            {index + 1} / {total}
          </span>
        </div>
        <div className="flex items-center gap-3">
          <span className="hidden items-center gap-1.5 text-xs text-ink/35 md:flex">
            <span className="rounded border border-ink/10 px-1.5 py-0.5 font-mono text-[10px]">←</span>
            <span className="rounded border border-ink/10 px-1.5 py-0.5 font-mono text-[10px]">→</span>
            browse
          </span>
          <button
            onClick={onClose}
            className="flex h-9 w-9 items-center justify-center rounded-full border border-ink/10 bg-ink/[0.04] text-ink/70 transition hover:bg-ink/10 hover:text-ink"
            aria-label="Close image detail"
          >
            <X className="h-4.5 w-4.5" />
          </button>
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        {/* Stage */}
        <div
          className="relative flex min-h-[38vh] flex-1 touch-pan-y select-none items-center justify-center overflow-hidden p-4 sm:p-8 lg:min-h-0 lg:p-10"
          onTouchStart={onStageTouchStart}
          onTouchEnd={onStageTouchEnd}
        >
          <div
            className="pointer-events-none absolute inset-0 opacity-[0.55]"
            style={{
              backgroundImage:
                'radial-gradient(circle at 50% 45%, rgba(20,19,17,0.06), transparent 58%)',
            }}
          />
          {!loaded && (
            <div className="absolute inset-0 flex items-center justify-center">
              <Spinner className="h-6 w-6 text-ink/40" />
            </div>
          )}
          <img
            key={`${raw.id}-${currentSrc.slice(0, 60)}`}
            srcSet={imageSrcSet(image, 'full')}
            sizes="(max-width: 1024px) 100vw, 70vw"
            src={currentSrc}
            alt={image.title}
            crossOrigin="anonymous"
            decoding="async"
            fetchPriority="high"
            onLoad={() => setLoaded(true)}
            onError={onImgError}
            draggable={false}
            className={cx(
              'relative z-[1] max-h-full max-w-full rounded-xl object-contain shadow-[0_30px_80px_-20px_rgba(20,19,17,0.22)] transition-opacity duration-300',
              loaded ? 'opacity-100' : 'opacity-0',
              image.width && image.height && image.width < image.height ? 'max-h-[82vh]' : '',
            )}
          />
          {total > 1 && (
            <>
              <button
                onClick={() => go(-1)}
                className="absolute left-3 top-1/2 z-10 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full border border-ink/10 bg-[#fdfcf9] text-ink/75 shadow-[0_10px_30px_-14px_rgba(20,19,17,0.4)] transition hover:border-ink/25 hover:bg-white hover:text-ink sm:left-5"
                aria-label="Previous image"
              >
                <ChevronLeft className="h-5 w-5" />
              </button>
              <button
                onClick={() => go(1)}
                className="absolute right-3 top-1/2 z-10 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full border border-ink/10 bg-[#fdfcf9] text-ink/75 shadow-[0_10px_30px_-14px_rgba(20,19,17,0.4)] transition hover:border-ink/25 hover:bg-white hover:text-ink sm:right-5"
                aria-label="Next image"
              >
                <ChevronRight className="h-5 w-5" />
              </button>
            </>
          )}
        </div>

        {/* Detail panel */}
        <aside
          ref={panelRef}
          className="flex max-h-[52vh] w-full shrink-0 flex-col overflow-y-auto border-t border-ink/[0.07] bg-[#fdfcf9] lg:max-h-none lg:w-[400px] lg:border-l lg:border-t-0"
        >
          <div className="flex flex-1 flex-col gap-5 p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:p-6 sm:pb-[max(1.5rem,env(safe-area-inset-bottom))]">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold uppercase tracking-[0.12em]"
                style={{
                  color: tint,
                  borderColor: `${tint}44`,
                  backgroundColor: `${tint}14`,
                }}
              >
                <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: tint }} />
                {srcLabel}
              </span>
              {image.via && image.via !== image.sourceName && (
                <span className="text-[11px] text-ink/40">via {image.via}</span>
              )}
              {image.mature && (
                <span
                  className="inline-flex items-center rounded-full border border-amber-500/40 bg-amber-400/15 px-2.5 py-1 text-[11px] font-semibold uppercase tracking-[0.1em] text-amber-800"
                  title="Rated 18+ by the source"
                >
                  18+ mature
                </span>
              )}
              {image.date && <span className="text-[11px] text-ink/40">· {image.date}</span>}
            </div>

            <div>
              <h2 className="font-serif text-[28px] leading-[1.08] tracking-[-0.01em] text-[#141311]">
                {image.title}
              </h2>
              {image.creator && (
                <p className="mt-2 text-sm text-ink/55">{image.creator}</p>
              )}
            </div>

            {/* Palette */}
            {(palette.length > 0 || analysis) && (
              <div>
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-[11px] font-semibold uppercase tracking-[0.16em] text-ink/40">
                    Palette
                  </span>
                  {family && (
                    <span className="text-[11px] text-ink/35">
                      {family.label} · {Math.round((analysis?.lightness ?? 0) * 100)}% light
                    </span>
                  )}
                </div>
                <div className="flex h-9 overflow-hidden rounded-lg border border-ink/10">
                  {(palette.length ? palette : ['#2a2a30']).map((hex, i) => (
                    <button
                      key={`${hex}-${i}`}
                      title={hex.toUpperCase()}
                      onClick={() => {
                        navigator.clipboard?.writeText(hex).then(
                          () => ui.toast(`${hex.toUpperCase()} copied`),
                          () => undefined,
                        );
                      }}
                      className="group relative flex-1 transition"
                      style={{ backgroundColor: hex }}
                      aria-label={`Copy ${hex}`}
                    >
                      <span className="absolute inset-x-0 bottom-1 hidden justify-center font-mono text-[9px] font-medium group-hover:flex">
                        <span
                          className="rounded px-1 py-0.5"
                          style={{
                            background: 'rgba(0,0,0,0.55)',
                            color: '#fff',
                          }}
                        >
                          {hex.replace('#', '').toUpperCase()}
                        </span>
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {analysis && analysis.tags.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {analysis.tags.map((t) => (
                  <span
                    key={t}
                    className="rounded-full bg-[#ff5a2c]/12 px-2.5 py-1 text-[11px] font-medium text-[#d9532a] ring-1 ring-inset ring-[#ff5a2c]/25"
                  >
                    {t}
                  </span>
                ))}
              </div>
            )}

            {/* Tags */}
            <div>
              <div className="mb-2 flex items-center justify-between">
                <span className="text-[11px] font-semibold uppercase tracking-[0.16em] text-ink/40">
                  Tags {totalTags > 0 && <span className="text-ink/25">· {totalTags}</span>}
                </span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {tagGroups.custom.map((t) => (
                  <span
                    key={`c-${t}`}
                    className="inline-flex items-center gap-1 rounded-full border border-[#ff5a2c]/40 bg-[#ff5a2c]/10 py-1 pl-2.5 pr-1 text-xs text-[#b8451f]"
                  >
                    #{t}
                    {savedImage && (
                      <button
                        onClick={() => workspace.removeCustomTag(savedImage.id, t)}
                        className="rounded-full p-0.5 transition hover:bg-ink/10"
                        aria-label={`Remove tag ${t}`}
                      >
                        <X className="h-3 w-3" />
                      </button>
                    )}
                  </span>
                ))}
                {tagGroups.auto.map((t) => (
                  <span
                    key={`a-${t}`}
                    className="rounded-full border border-ink/12 bg-ink/[0.05] px-2.5 py-1 text-xs text-ink/70"
                  >
                    {t}
                  </span>
                ))}
                {tagGroups.source.slice(0, 10).map((t) => (
                  <span
                    key={`s-${t}`}
                    className="rounded-full border border-ink/[0.07] px-2.5 py-1 text-xs text-ink/45"
                  >
                    {t}
                  </span>
                ))}
                {!savedImage && tagGroups.auto.length === 0 && tagGroups.source.length === 0 && (
                  <span className="text-xs text-ink/35">No tags yet — add the first one.</span>
                )}
              </div>
              <form onSubmit={handleAddTag} className="mt-3 flex items-center gap-2">
                <input
                  value={tagInput}
                  onChange={(e) => setTagInput(e.target.value)}
                  placeholder="Add a tag…"
                  maxLength={28}
                  className="h-9 flex-1 rounded-lg border border-ink/10 bg-ink/[0.04] px-3 text-sm text-ink placeholder:text-ink/30 outline-none transition focus:border-[#ff5a2c]/60 focus:bg-ink/[0.06]"
                />
                <button
                  type="submit"
                  disabled={!tagInput.trim()}
                  className="flex h-9 w-9 items-center justify-center rounded-lg border border-ink/10 bg-ink/[0.04] text-ink/70 transition hover:bg-ink/10 disabled:opacity-35"
                  aria-label="Add tag"
                >
                  <Plus className="h-4 w-4" />
                </button>
              </form>
            </div>

            {image.description && (
              <div>
                <span className="mb-1.5 block text-[11px] font-semibold uppercase tracking-[0.16em] text-ink/40">
                  About
                </span>
                <p className="text-sm leading-relaxed text-ink/60">{image.description}</p>
              </div>
            )}

            <dl className="grid grid-cols-[96px_1fr] gap-x-3 gap-y-2 border-t border-ink/[0.07] pt-4 text-[13px]">
              <dt className="text-ink/35">Licence</dt>
              <dd className="text-ink/70">
                {image.licenseUrl ? (
                  <a
                    href={image.licenseUrl}
                    target="_blank"
                    rel="noreferrer noopener"
                    className="underline decoration-ink/20 underline-offset-2 transition hover:text-ink"
                  >
                    {image.license}
                  </a>
                ) : (
                  image.license
                )}
              </dd>
              {dims && (
                <>
                  <dt className="text-ink/35">Dimensions</dt>
                  <dd className="flex flex-wrap items-center gap-1.5 text-ink/70">
                    {dims} px
                    {quality && (
                      <span
                        className={cx(
                          'rounded-full border px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-[0.08em]',
                          quality.tier === 'low'
                            ? 'border-red-500/30 bg-red-500/10 text-red-700'
                            : quality.tier === 'web' || quality.tier === 'hd'
                              ? 'border-ink/15 bg-ink/[0.04] text-ink/55'
                              : 'border-emerald-500/30 bg-emerald-400/15 text-emerald-700',
                        )}
                        title="Resolution class estimated from the source dimensions"
                      >
                        {quality.label} · {quality.megapixels}
                      </span>
                    )}
                  </dd>
                </>
              )}
              {image.sourceQuery && (
                <>
                  <dt className="text-ink/35">Found via</dt>
                  <dd className="text-ink/70">“{image.sourceQuery}”</dd>
                </>
              )}
              <dt className="text-ink/35">Credit</dt>
              <dd className="text-ink/55">
                {isUpload ? 'You' : image.creator || image.sourceName}
              </dd>
            </dl>

            {/* Actions */}
            <div className="mt-auto flex flex-col gap-2 border-t border-ink/[0.07] pt-5">
              <button
                onClick={() => ui.openSave(image)}
                className="flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-[#ff5a2c] px-4 text-sm font-semibold text-[#160a05] transition hover:bg-[#ff6f45] active:scale-[0.99]"
              >
                <FolderPlus className="h-4 w-4" />
                Add to board
              </button>
              <div className="grid grid-cols-2 gap-2">
                <button
                  onClick={handleSaveToggle}
                  className={cx(
                    'flex h-10 items-center justify-center gap-2 rounded-xl border px-3 text-sm font-medium transition',
                    savedImage
                      ? 'border-emerald-500/30 bg-emerald-400/15 text-emerald-700 hover:border-red-500/35 hover:bg-red-500/10 hover:text-red-700'
                      : 'border-ink/10 bg-ink/[0.04] text-ink/80 hover:bg-ink/[0.08]',
                  )}
                >
                  {savedImage ? (
                    <>
                      <BookmarkCheck className="h-4 w-4" />
                      In vault
                    </>
                  ) : (
                    <>
                      <Bookmark className="h-4 w-4" />
                      Save to vault
                    </>
                  )}
                </button>
                {isUpload ? (
                  <button
                    onClick={copyLink}
                    className="flex h-10 items-center justify-center gap-2 rounded-xl border border-ink/10 bg-ink/[0.04] px-3 text-sm font-medium text-ink/80 transition hover:bg-ink/[0.08]"
                  >
                    <Link2 className="h-4 w-4" />
                    Copy URL
                  </button>
                ) : (
                  <a
                    href={image.pageUrl}
                    target="_blank"
                    rel="noreferrer noopener"
                    className="flex h-10 items-center justify-center gap-2 rounded-xl border border-ink/10 bg-ink/[0.04] px-3 text-sm font-medium text-ink/80 transition hover:bg-ink/[0.08]"
                  >
                    Open source
                    <ArrowUpRight className="h-3.5 w-3.5" />
                  </a>
                )}
              </div>
              {!isUpload && (
                <div className="flex items-center justify-between px-1 pt-1 text-xs text-ink/35">
                  <button
                    onClick={copyLink}
                    className="inline-flex items-center gap-1.5 transition hover:text-ink/70"
                  >
                    {copied ? <Check className="h-3.5 w-3.5" /> : <Link2 className="h-3.5 w-3.5" />}
                    {copied ? 'Copied' : 'Copy image URL'}
                  </button>
                  {savedImage && (
                    <button
                      onClick={handleSaveToggle}
                      className="inline-flex items-center gap-1.5 transition hover:text-red-700"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      Remove from vault
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        </aside>
      </div>
    </div>,
    document.body,
  );
}
