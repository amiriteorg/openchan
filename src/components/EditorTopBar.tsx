import type { ReactNode } from 'react';
import { ArrowLeft, Check, Redo2, Undo2 } from 'lucide-react';
import type { Board } from '../types';
import { BOARD_KIND_META } from '../lib/boards';
import { navigate } from '../lib/router';
import { useWorkspace } from '../lib/store';
import { cx } from '../lib/utils';
import { KindIcon } from './primitives';

export function EditorTopBar({
  board,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  children,
}: {
  board: Board;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  children?: ReactNode;
}) {
  const workspace = useWorkspace();
  const meta = BOARD_KIND_META[board.kind];

  return (
    <header className="relative z-40 flex h-14 shrink-0 items-center gap-2 border-b border-ink/[0.07] bg-[#f8f6f1] px-2.5 sm:gap-2.5 sm:px-4">
      <button
        type="button"
        onClick={() => navigate('#/boards')}
        title="Back to boards"
        aria-label="Back to boards"
        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-ink/10 bg-ink/[0.03] text-ink/60 transition hover:border-ink/25 hover:text-ink"
      >
        <ArrowLeft className="h-4 w-4" />
      </button>
      <span className="hidden shrink-0 items-center gap-1.5 rounded-lg border border-ink/10 bg-ink/[0.03] px-2.5 py-1.5 text-[11px] font-medium text-ink/50 sm:inline-flex">
        <KindIcon kind={board.kind} className="h-3.5 w-3.5 text-[#d9532a]" />
        {meta.label}
      </span>
      <input
        value={board.name}
        onChange={(e) =>
          workspace.updateBoard(
            board.id,
            (b) => ({ ...b, name: e.target.value, updatedAt: Date.now() }),
            { history: false },
          )
        }
        onBlur={(e) => {
          if (!e.target.value.trim()) {
            workspace.updateBoard(
              board.id,
              (b) => ({ ...b, name: `Untitled ${meta.label.toLowerCase()}`, updatedAt: Date.now() }),
              { history: false },
            );
          }
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        }}
        maxLength={70}
        spellCheck={false}
        className="min-w-0 max-w-[46vw] flex-1 rounded-lg border border-transparent bg-transparent px-2 py-1.5 font-serif text-[21px] leading-none text-[#141311] outline-none transition hover:border-ink/10 focus:border-[#ff5a2c]/60 focus:bg-ink/[0.04] sm:max-w-[360px]"
        aria-label="Board name"
      />
      <span className="hidden shrink-0 items-center gap-1.5 text-[11px] text-ink/30 xl:inline-flex">
        <Check className="h-3 w-3 text-emerald-400" />
        Saved locally
      </span>
      <div className="ml-auto flex shrink-0 items-center gap-1.5 sm:gap-2">
        <div className="flex items-center rounded-lg border border-ink/10 bg-ink/[0.02] p-0.5">
          <button
            type="button"
            onClick={onUndo}
            disabled={!canUndo}
            title="Undo (⌘Z)"
            aria-label="Undo"
            className={cx(
              'flex h-8 w-8 items-center justify-center rounded-md transition',
              canUndo ? 'text-ink/65 hover:bg-ink/10 hover:text-ink' : 'text-ink/20',
            )}
          >
            <Undo2 className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={onRedo}
            disabled={!canRedo}
            title="Redo (⇧⌘Z)"
            aria-label="Redo"
            className={cx(
              'flex h-8 w-8 items-center justify-center rounded-md transition',
              canRedo ? 'text-ink/65 hover:bg-ink/10 hover:text-ink' : 'text-ink/20',
            )}
          >
            <Redo2 className="h-4 w-4" />
          </button>
        </div>
        {children}
      </div>
    </header>
  );
}
