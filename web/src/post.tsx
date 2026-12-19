import { useEffect, useState } from 'react';
import { pinsToFiles } from './collections';
import { BoardPicker } from './boardpicker';
import { Composer, Modal } from './pages';
import { href, postStore, useStore } from './state';
import { Spinner } from './ui';

/** One sheet for every way of posting: top bar, an image, or a collection. */
export function PostSheet() {
  const draft = useStore(postStore);
  const [board, setBoard] = useState<string | null>(() => localStorage.getItem('oc.lastBoard'));
  const [files, setFiles] = useState<File[] | null>(null);

  useEffect(() => {
    if (!draft) return;
    if (draft.board) setBoard(draft.board);
    setFiles(null);
    if (draft.files?.length) setFiles(draft.files.slice(0, 4));
    else pinsToFiles(draft.pins).then(setFiles);
  }, [draft]);

  if (!draft) return null;
  const close = () => postStore.set(null);
  const choose = (uri: string) => {
    setBoard(uri);
    localStorage.setItem('oc.lastBoard', uri);
  };
  return (
    <Modal title="New thread" onClose={close}>
      <BoardPicker value={board} onChange={choose} />
      {!files ? (
        <Spinner />
      ) : board ? (
        <Composer
          board={board}
          newThread
          initialFiles={files}
          initialSubject={draft.subject}
          initialMessage={draft.message}
          onPosted={(id) => {
            close();
            location.href = href.thread(board, id);
          }}
        />
      ) : (
        <p className="dim pad">Choose where this goes.</p>
      )}
      {draft.pins.length > 4 && <p className="fine">Up to 4 images per post; the first 4 are attached.</p>}
    </Modal>
  );
}
