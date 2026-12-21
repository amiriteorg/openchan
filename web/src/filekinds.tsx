import { lazy, Suspense, useState } from 'react';
import { Box, FileCode2, FileText, FileType, Music } from 'lucide-react';
import type { ChanFile } from './api';
import { fileKind, type FileKind } from './filetypes';

export { asUpload, fileKind, UPLOAD_ACCEPT } from './filetypes';

/* A board file that isn't a picture, as it shows in a post. */

export const KindIcon = ({ kind, size = 18 }: { kind: FileKind; size?: number }) =>
  kind === 'audio' ? <Music size={size} /> : kind === 'code' || kind === 'table' ? <FileCode2 size={size} /> : kind === 'model' ? <Box size={size} /> : kind === 'font' ? <FileType size={size} /> : <FileText size={size} />;

const FileView = lazy(() => import('./fileview').then((m) => ({ default: m.FileView })));

/** A post's file that isn't a picture: sound plays in place, the rest opens in its own viewer. */
export function FileCard({ f }: { f: ChanFile }) {
  const kind = fileKind(f);
  const [open, setOpen] = useState(false);
  const name = f.originalFilename || f.filename;
  if (kind === 'audio')
    return (
      <div className="file-card audio">
        <span className="file-name">
          <Music size={16} /> <span className="ellipsis">{name}</span>
        </span>
        <audio src={`/file/${f.filename}`} controls preload="metadata" />
      </div>
    );
  return (
    <>
      <button className="file-card" onClick={() => setOpen(true)}>
        <KindIcon kind={kind} />
        <span className="ellipsis file-name">{name}</span>
        <span className="dim">{f.sizeString}</span>
      </button>
      {open && (
        <Suspense fallback={null}>
          <FileView f={f} kind={kind} onClose={() => setOpen(false)} />
        </Suspense>
      )}
    </>
  );
}
