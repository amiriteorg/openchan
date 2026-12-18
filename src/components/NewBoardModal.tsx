import { useState, type FormEvent } from 'react';
import { Check, X } from 'lucide-react';
import type { BoardKind } from '../types';
import { BOARD_KIND_META } from '../lib/boards';
import { boardHash, navigate } from '../lib/router';
import { useWorkspace } from '../lib/store';
import { useUI } from '../lib/ui-context';
import { cx } from '../lib/utils';
import { KindIcon, ModalShell } from './primitives';

const KINDS: BoardKind[] = ['moodboard', 'storyboard', 'imageboard'];

export function NewBoardModal({
  onClose,
  initialKind = 'moodboard',
}: {
  onClose: () => void;
  initialKind?: BoardKind;
}) {
  const workspace = useWorkspace();
  const ui = useUI();
  const [kind, setKind] = useState<BoardKind>(initialKind);
  const [name, setName] = useState('');

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const id = workspace.createBoard(kind, name.trim() || undefined);
    onClose();
    ui.toast(`${BOARD_KIND_META[kind].label} created`, { tone: 'success' });
    navigate(boardHash(id));
  };

  return (
    <ModalShell onClose={onClose} className="max-w-[560px]" label="New board">
      <form
        onSubmit={submit}
        className="overflow-hidden rounded-2xl border border-ink/10 bg-[#fdfcf9] shadow-[0_30px_90px_-20px_rgba(20,19,17,0.22)]"
      >
        <div className="flex items-start justify-between gap-4 border-b border-ink/[0.07] p-5 pb-4">
          <div>
            <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.18em] text-[#d9532a]">
              Blank page
            </p>
            <h2 className="mt-1 font-serif text-[28px] leading-none text-[#141311]">
              What are we making?
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-8 w-8 items-center justify-center rounded-full text-ink/45 transition hover:bg-ink/10 hover:text-ink"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-2 p-4">
          {KINDS.map((k) => {
            const meta = BOARD_KIND_META[k];
            const active = kind === k;
            return (
              <button
                key={k}
                type="button"
                onClick={() => setKind(k)}
                className={cx(
                  'flex w-full items-center gap-3.5 rounded-xl border p-3 text-left transition',
                  active
                    ? 'border-[#ff5a2c]/60 bg-[#ff5a2c]/[0.07]'
                    : 'border-ink/[0.07] bg-ink/[0.02] hover:border-ink/15 hover:bg-ink/[0.04]',
                )}
              >
                <span
                  className={cx(
                    'flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border transition',
                    active
                      ? 'border-[#ff5a2c]/40 bg-[#ff5a2c] text-white'
                      : 'border-ink/10 bg-ink/[0.04] text-ink/60',
                  )}
                >
                  <KindIcon kind={k} className="h-5 w-5" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-semibold text-ink/90">{meta.label}</span>
                  <span className="mt-0.5 block text-xs leading-relaxed text-ink/45">
                    {meta.blurb}
                  </span>
                </span>
                <span
                  className={cx(
                    'flex h-5 w-5 shrink-0 items-center justify-center rounded-full border transition',
                    active
                      ? 'border-[#ff5a2c] bg-[#ff5a2c] text-white'
                      : 'border-ink/15',
                  )}
                >
                  {active && <Check className="h-3 w-3" />}
                </span>
              </button>
            );
          })}
        </div>

        <div className="border-t border-ink/[0.07] bg-ink/[0.02] p-4">
          <label className="mb-2 block text-[11px] font-semibold uppercase tracking-[0.16em] text-ink/40">
            Name it
          </label>
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={`${BOARD_KIND_META[kind].label} name (optional)`}
            maxLength={60}
            autoFocus
            className="h-11 w-full rounded-xl border border-ink/10 bg-ink/[0.04] px-3.5 text-sm text-ink placeholder:text-ink/30 outline-none transition focus:border-[#ff5a2c]/60 focus:bg-ink/[0.06]"
          />
          <div className="mt-3 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="h-10 rounded-xl px-4 text-sm font-medium text-ink/55 transition hover:bg-ink/[0.05] hover:text-ink"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="inline-flex h-10 items-center gap-2 rounded-xl bg-[#ff5a2c] px-5 text-sm font-semibold text-[#180b05] transition hover:bg-[#ff6f45] active:scale-[0.98]"
            >
              Create {BOARD_KIND_META[kind].label.toLowerCase()}
            </button>
          </div>
        </div>
      </form>
    </ModalShell>
  );
}
