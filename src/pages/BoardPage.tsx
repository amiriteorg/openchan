import { ArrowLeft, LayoutGrid } from 'lucide-react';
import { navigate } from '../lib/router';
import { useWorkspace } from '../lib/store';
import { ImageboardEditor } from './ImageboardEditor';
import { MoodboardEditor } from './MoodboardEditor';
import { StoryboardEditor } from './StoryboardEditor';

export function BoardPage({ boardId }: { boardId: string }) {
  const workspace = useWorkspace();
  const board = workspace.state.boards.find((b) => b.id === boardId);

  if (!board) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-4 bg-[#f6f4ef] px-6 text-center">
        <span className="flex h-14 w-14 items-center justify-center rounded-2xl border border-ink/10 bg-ink/[0.04] text-ink/40">
          <LayoutGrid className="h-6 w-6" />
        </span>
        <h1 className="font-serif text-4xl text-[#141311]">This board has left the building</h1>
        <p className="max-w-sm text-sm leading-relaxed text-ink/45">
          It may have been deleted, or the link is old. Your other boards are waiting in the
          studio.
        </p>
        <button
          type="button"
          onClick={() => navigate('#/boards')}
          className="mt-2 inline-flex h-11 items-center gap-2 rounded-xl bg-[#ff5a2c] px-5 text-sm font-semibold text-[#180b05] transition hover:bg-[#ff6f45]"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to boards
        </button>
      </div>
    );
  }

  // key ensures undo/redo/viewport state resets cleanly when switching boards
  if (board.kind === 'storyboard') return <StoryboardEditor key={board.id} board={board} />;
  if (board.kind === 'imageboard') return <ImageboardEditor key={board.id} board={board} />;
  return <MoodboardEditor key={board.id} board={board} />;
}
