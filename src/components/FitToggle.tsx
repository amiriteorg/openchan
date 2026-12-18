import { Crop, Maximize2 } from 'lucide-react';
import { useWorkspace } from '../lib/store';
import { cx } from '../lib/utils';

/** Segmented control for grid card image fit: crop to fill, or show the whole image. */
export function FitToggle({ className }: { className?: string }) {
  const workspace = useWorkspace();
  const fit = workspace.state.settings.cardFit ?? 'cover';
  const setFit = (next: 'cover' | 'contain') => {
    if (next !== fit) workspace.updateSettings({ cardFit: next });
  };
  const base =
    'inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition';
  return (
    <div
      className={cx(
        'inline-flex items-center rounded-lg border border-ink/10 bg-ink/[0.03] p-0.5',
        className,
      )}
      role="group"
      aria-label="Card image fit"
    >
      <span className="hidden px-1.5 font-mono text-[10px] font-medium uppercase tracking-[0.14em] text-ink/30 lg:inline">
        Fit
      </span>
      <button
        type="button"
        onClick={() => setFit('cover')}
        aria-pressed={fit === 'cover'}
        title="Crop images to fill the card"
        className={cx(
          base,
          fit === 'cover'
            ? 'bg-ink/[0.11] text-ink'
            : 'text-ink/45 hover:bg-ink/[0.05] hover:text-ink/80',
        )}
      >
        <Crop className="h-3.5 w-3.5" />
        Crop
      </button>
      <button
        type="button"
        onClick={() => setFit('contain')}
        aria-pressed={fit === 'contain'}
        title="Show the whole image inside the card"
        className={cx(
          base,
          fit === 'contain'
            ? 'bg-ink/[0.11] text-ink'
            : 'text-ink/45 hover:bg-ink/[0.05] hover:text-ink/80',
        )}
      >
        <Maximize2 className="h-3.5 w-3.5" />
        Whole
      </button>
    </div>
  );
}
