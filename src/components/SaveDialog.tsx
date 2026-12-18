import { useState } from 'react';
import { Check, Plus, X } from 'lucide-react';
import type { BoardKind, SavedImage, WebImage } from '../types';
import { boardSummary, BOARD_KIND_META } from '../lib/boards';
import { imageSrc } from '../lib/image';
import { boardHash, navigate } from '../lib/router';
import { useWorkspace } from '../lib/store';
import { useUI } from '../lib/ui-context';
import { cx, truncateText } from '../lib/utils';
import { KindIcon, ModalShell } from './primitives';

const KINDS: BoardKind[] = ['moodboard', 'storyboard', 'imageboard'];

export function SaveDialog({
  image,
  onClose,
}: {
  image: WebImage | SavedImage | null;
  onClose: () => void;
}) {
  if (!image) return null;
  return <SaveDialogInner image={image} onClose={onClose} />;
}

function SaveDialogInner({
  image,
  onClose,
}: {
  image: WebImage | SavedImage;
  onClose: () => void;
}) {
  const workspace = useWorkspace();
  const ui = useUI();
  const [name, setName] = useState('');
  const [kind, setKind] = useState<BoardKind>('moodboard');
  const boards = workspace.boards;
  const preview = imageSrc(image, 'thumb');

  const addToExisting = (boardId: string, boardName: string) => {
    const ok = workspace.addImageToBoard(boardId, image);
    if (!ok) {
      ui.toast(`Already on ${boardName}`);
      onClose();
      return;
    }
    onClose();
    ui.toast(`Added to ${boardName}`, {
      tone: 'success',
      actionLabel: 'Open',
      onAction: () => navigate(boardHash(boardId)),
    });
  };

  const createAndAdd = (e: React.FormEvent) => {
    e.preventDefault();
    const id = workspace.createBoard(kind, name.trim() || undefined);
    workspace.addImageToBoard(id, image);
    onClose();
    navigate(boardHash(id));
  };

  return (
    <ModalShell onClose={onClose} className="max-w-[520px]" label="Add to board" z="z-[110]">
      <div className="overflow-hidden rounded-2xl border border-ink/10 bg-[#fdfcf9] shadow-[0_30px_90px_-20px_rgba(20,19,17,0.22)]">
        <div className="flex items-center gap-3.5 border-b border-ink/[0.07] p-4">
          <div className="h-14 w-14 shrink-0 overflow-hidden rounded-xl border border-ink/10 bg-ink/[0.04]">
            {preview && (
              <img
                src={preview}
                alt=""
                className="h-full w-full object-cover"
                draggable={false}
              />
            )}
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-[#d9532a]">
              Add to board
            </p>
            <h3 className="mt-0.5 truncate font-serif text-xl leading-tight text-[#141311]">
              {truncateText(image.title, 64)}
            </h3>
          </div>
          <button
            onClick={onClose}
            className="flex h-8 w-8 items-center justify-center rounded-full text-ink/50 transition hover:bg-ink/10 hover:text-ink"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="max-h-[42vh] overflow-y-auto p-2">
          {boards.length === 0 ? (
            <div className="px-4 py-6 text-center">
              <p className="font-serif text-xl text-ink/80">No boards yet</p>
              <p className="mt-1 text-sm text-ink/45">
                Create your first board below — the image drops straight onto it.
              </p>
            </div>
          ) : (
            boards.map((b) => {
              const already =
                b.kind === 'imageboard' &&
                b.imageIds.includes(image.id) &&
                !!workspace.images[image.id];
              return (
                <button
                  key={b.id}
                  onClick={() => addToExisting(b.id, b.name)}
                  className="group flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition hover:bg-ink/[0.06]"
                >
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-ink/10 bg-ink/[0.04] text-ink/65">
                    <KindIcon kind={b.kind} className="h-4 w-4" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium text-ink/90">
                      {b.name}
                    </span>
                    <span className="block text-xs text-ink/40">
                      {BOARD_KIND_META[b.kind].label} · {boardSummary(b)}
                    </span>
                  </span>
                  <span
                    className={cx(
                      'flex h-7 w-7 items-center justify-center rounded-full border transition',
                      already
                        ? 'border-emerald-400/30 bg-emerald-400/10 text-emerald-700'
                        : 'border-ink/10 text-ink/45 group-hover:border-[#ff5a2c]/60 group-hover:bg-[#ff5a2c] group-hover:text-[#1a0b05]',
                    )}
                  >
                    {already ? <Check className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
                  </span>
                </button>
              );
            })
          )}
        </div>

        <form onSubmit={createAndAdd} className="border-t border-ink/[0.07] bg-ink/[0.02] p-4">
          <p className="mb-2.5 text-[11px] font-semibold uppercase tracking-[0.16em] text-ink/40">
            Or create a new board
          </p>
          <div className="grid grid-cols-3 gap-1.5 rounded-xl border border-ink/10 bg-ink/[0.05] p-1">
            {KINDS.map((k) => (
              <button
                key={k}
                type="button"
                onClick={() => setKind(k)}
                className={cx(
                  'flex items-center justify-center gap-1.5 rounded-lg px-2 py-2 text-xs font-medium transition',
                  kind === k
                    ? 'bg-[#141311] text-[#f6f4ef] shadow-sm'
                    : 'text-ink/55 hover:bg-ink/[0.06] hover:text-ink/85',
                )}
              >
                <KindIcon kind={k} className="h-3.5 w-3.5" />
                {BOARD_KIND_META[k].label}
              </button>
            ))}
          </div>
          <div className="mt-3 flex gap-2">
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={`${BOARD_KIND_META[kind].label} name (optional)`}
              className="h-10 min-w-0 flex-1 rounded-xl border border-ink/10 bg-ink/[0.04] px-3.5 text-sm text-ink placeholder:text-ink/30 outline-none transition focus:border-[#ff5a2c]/60 focus:bg-ink/[0.06]"
            />
            <button
              type="submit"
              className="flex h-10 shrink-0 items-center gap-1.5 rounded-xl bg-[#ff5a2c] px-4 text-sm font-semibold text-[#180b05] transition hover:bg-[#ff6f45] active:scale-[0.98]"
            >
              Create & add
            </button>
          </div>
        </form>
      </div>
    </ModalShell>
  );
}
