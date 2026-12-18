import { useEffect, useRef, useState } from 'react';
import { Bookmark, BookmarkCheck, Plus } from 'lucide-react';
import type { WebImage } from '../types';
import { analyzeElement, insightFor, useAnalysis } from '../lib/colors';
import { imageSrc, imageSrcSet } from '../lib/image';
import { sourceShort, sourceTint } from '../lib/sources';
import { useWorkspace } from '../lib/store';
import { useUI } from '../lib/ui-context';
import { cx } from '../lib/utils';

export function clampAspect(aspect: number): number {
  if (!Number.isFinite(aspect) || aspect <= 0) return 1.33;
  return Math.min(2.6, Math.max(0.42, aspect));
}

export function ImageTile({
  image,
  index,
  onOpen,
}: {
  image: WebImage;
  index: number;
  onOpen: (index: number) => void;
}) {
  const ui = useUI();
  const workspace = useWorkspace();
  const saved = !!workspace.images[image.id];
  const fit = workspace.state.settings.cardFit ?? 'cover';
  const analysis = useAnalysis(image.id);
  const insight = insightFor(image);
  const imgRef = useRef<HTMLImageElement>(null);
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const aspect = clampAspect(insight.aspect);
  const src = imageSrc(image, 'thumb');
  const srcSet = imageSrcSet(image, 'thumb');

  useEffect(() => {
    const el = imgRef.current;
    if (el && el.complete && el.naturalWidth > 0) {
      setLoaded(true);
      analyzeElement(image.id, el);
    }
  }, [image.id, src]);

  const toggleSave = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (saved) {
      workspace.deleteSavedImage(image.id);
      ui.toast('Removed from vault');
    } else {
      workspace.ensureSaved(image);
      ui.toast('Saved to vault', { tone: 'success' });
    }
  };

  const openSave = (e: React.MouseEvent) => {
    e.stopPropagation();
    ui.openSave(image);
  };

  const palette = analysis?.palette ?? image.palette ?? [];
  const tint = sourceTint(image.source);
  const isMature = image.mature === true;

  return (
    <div
      className={cx(
        'tile group animate-tile relative overflow-hidden rounded-[16px] border border-ink/[0.05] bg-[#ffffff] shadow-[0_1px_3px_rgba(20,19,17,0.05)] transition-[box-shadow,border-color,transform] duration-200 hover:border-ink/15 hover:shadow-[0_18px_45px_-20px_rgba(20,19,17,0.28)]',
      )}
      style={{ animationDelay: `${Math.min(index, 10) * 16}ms` }}
    >
      <button
        type="button"
        onClick={() => onOpen(index)}
        className="relative block w-full cursor-zoom-in overflow-hidden text-left"
        style={{ aspectRatio: `1 / ${aspect}` }}
        aria-label={`Open ${image.title}`}
      >
        <div className="tile-media absolute inset-0 bg-[#efebe3]">
          {!loaded && !failed && <div className="shimmer absolute inset-0" />}
          {failed ? (
            <div className="flex h-full w-full flex-col items-center justify-center gap-1.5 bg-[#efebe3] px-3 text-center">
              <span className="font-serif text-lg text-ink/40">Image unavailable</span>
              <span className="line-clamp-2 text-[11px] text-ink/30">{image.title}</span>
            </div>
          ) : (
            <img
              ref={imgRef}
              srcSet={srcSet}
              sizes="(max-width: 640px) calc(50vw - 14px), (max-width: 900px) 33vw, (max-width: 1280px) 25vw, 20vw"
              src={src}
              alt={image.title}
              loading={index < 8 ? 'eager' : 'lazy'}
              fetchPriority={index < 4 ? 'high' : 'auto'}
              decoding="async"
              crossOrigin="anonymous"
              draggable={false}
              onLoad={(e) => {
                setLoaded(true);
                analyzeElement(image.id, e.currentTarget);
              }}
              onError={() => setFailed(true)}
              className={cx(
                'h-full w-full transition-opacity duration-300',
                fit === 'contain' ? 'object-contain' : 'object-cover',
                loaded ? 'opacity-100' : 'opacity-0',
              )}
            />
          )}
        </div>

        {/* hover scrim */}
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/85 via-black/20 to-black/5 opacity-0 transition duration-300 group-hover:opacity-100" />

        {/* bottom meta */}
        <div className="pointer-events-none absolute inset-x-0 bottom-0 translate-y-1.5 p-3 opacity-0 transition duration-300 group-hover:translate-y-0 group-hover:opacity-100">
          <div className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.12em] text-white/75">
            <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: tint }} />
            {sourceShort(image.source)}
            {image.width && image.height ? (
              <span className="text-white/50">
                · {image.width}×{image.height}
              </span>
            ) : null}
            {image.indexed ? <span className="text-white/50">· from index</span> : null}
          </div>
          <p className="mt-1 line-clamp-2 text-[13px] font-medium leading-snug text-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.45)]">
            {image.title}
          </p>
          {(palette.length > 0 || (analysis?.tags.length ?? 0) > 0) && (
            <div className="mt-2 flex items-center gap-2">
              {palette.length > 0 && (
                <span className="flex overflow-hidden rounded-full ring-1 ring-white/35">
                  {palette.slice(0, 5).map((hex, i) => (
                    <span
                      key={`${hex}-${i}`}
                      className="h-3 w-3"
                      style={{ backgroundColor: hex }}
                    />
                  ))}
                </span>
              )}
              {analysis?.tags.slice(0, 2).map((t) => (
                <span
                  key={t}
                  className="rounded-full bg-white/15 px-1.5 py-0.5 text-[10px] font-medium text-white/90 backdrop-blur-sm"
                >
                  {t}
                </span>
              ))}
            </div>
          )}
        </div>
      </button>

      {/* top actions — always visible on touch screens, revealed on hover on desktop */}
      <div className="absolute right-2 top-2 z-10 flex items-center gap-1.5 opacity-100 transition duration-200 sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100">
        <button
          type="button"
          onClick={toggleSave}
          title={saved ? 'Remove from vault' : 'Save to vault'}
          aria-label={saved ? 'Remove from vault' : 'Save to vault'}
          className={cx(
            'flex h-8 w-8 items-center justify-center rounded-full border shadow-lg backdrop-blur-md transition active:scale-90',
            saved
              ? 'border-[#ff5a2c]/50 bg-[#ff5a2c] text-white hover:bg-[#ff6f45]'
              : 'border-ink/15 bg-black/45 text-white/85 hover:border-ink/35 hover:bg-black/70 hover:text-white',
          )}
        >
          {saved ? <BookmarkCheck className="h-4 w-4" /> : <Bookmark className="h-4 w-4" />}
        </button>
        <button
          type="button"
          onClick={openSave}
          title="Add to board"
          aria-label="Add to board"
          className="flex h-8 w-8 items-center justify-center rounded-full border border-ink/15 bg-black/45 text-white/85 shadow-lg backdrop-blur-md transition hover:border-[#ff5a2c]/60 hover:bg-[#ff5a2c] hover:text-[#190b05] active:scale-90"
        >
          <Plus className="h-4 w-4" />
        </button>
      </div>

      {/* mature marker + persistent saved marker */}
      {isMature && (
        <span
          className="absolute left-2.5 top-2.5 z-[2] flex h-6 items-center rounded-md bg-amber-400 px-1.5 font-mono text-[10px] font-bold text-[#1c1403] shadow-lg"
          title="Rated 18+ by the source"
        >
          18+
        </span>
      )}
      {saved && (
        <span
          className={cx(
            'absolute left-2.5 z-[1] flex h-6 w-6 items-center justify-center rounded-full bg-[#ff5a2c] text-white shadow-lg transition group-hover:opacity-0',
            isMature ? 'top-10' : 'top-2.5',
          )}
        >
          <BookmarkCheck className="h-3.5 w-3.5" />
        </span>
      )}
    </div>
  );
}
