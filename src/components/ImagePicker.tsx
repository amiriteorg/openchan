import { useMemo, useRef, useState } from 'react';
import { Check, ImagePlus, Upload, X } from 'lucide-react';
import type { SavedImage } from '../types';
import { allTagsOf } from '../lib/colors';
import { imageSrc } from '../lib/image';
import { useWorkspace } from '../lib/store';
import { useUI } from '../lib/ui-context';
import { cx } from '../lib/utils';
import { ModalShell, Spinner } from './primitives';

export function ImagePicker({
  onClose,
  onPick,
  title = 'Add images',
  multiple = true,
  actionLabel,
}: {
  onClose: () => void;
  onPick: (images: SavedImage[]) => void;
  title?: string;
  multiple?: boolean;
  actionLabel?: string;
}) {
  const workspace = useWorkspace();
  const ui = useUI();
  const [tab, setTab] = useState<'vault' | 'upload'>('vault');
  const [selected, setSelected] = useState<string[]>([]);
  const [uploading, setUploading] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const images = useMemo(
    () => Object.values(workspace.images).sort((a, b) => b.savedAt - a.savedAt),
    [workspace.images],
  );

  const toggle = (id: string) => {
    if (!multiple) {
      setSelected([id]);
      return;
    }
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const confirm = () => {
    const picked = selected
      .map((id) => workspace.images[id])
      .filter((x): x is SavedImage => !!x);
    if (!picked.length) return;
    onPick(picked);
    onClose();
  };

  const doUpload = async (files: FileList | File[] | null) => {
    if (!files) return;
    const list = Array.from(files);
    if (!list.length) return;
    setUploading(true);
    const created: SavedImage[] = [];
    for (const file of list) {
      try {
        const saved = await workspace.addUpload(file);
        created.push(saved);
      } catch (err) {
        ui.toast(err instanceof Error ? err.message : 'Upload failed', { tone: 'error' });
      }
    }
    setUploading(false);
    if (fileRef.current) fileRef.current.value = '';
    if (created.length) {
      onPick(created);
      onClose();
    }
  };

  return (
    <ModalShell onClose={onClose} className="max-w-[760px]" label={title} z="z-[100]">
      <div className="flex max-h-[84vh] flex-col overflow-hidden rounded-2xl border border-ink/10 bg-[#fdfcf9] shadow-[0_30px_90px_-20px_rgba(20,19,17,0.22)]">
        <div className="flex items-center justify-between gap-4 border-b border-ink/[0.07] p-4 sm:px-5">
          <div>
            <h2 className="font-serif text-[26px] leading-none text-[#141311]">{title}</h2>
            <p className="mt-1.5 text-xs text-ink/40">
              Pick from your vault, or upload something new.
            </p>
          </div>
          <div className="flex items-center gap-1 rounded-xl border border-ink/10 bg-ink/[0.05] p-1">
            <button
              type="button"
              onClick={() => setTab('vault')}
              className={cx(
                'rounded-lg px-3 py-1.5 text-xs font-medium transition',
                tab === 'vault' ? 'bg-[#141311] text-[#f6f4ef]' : 'text-ink/55 hover:text-ink',
              )}
            >
              Vault {images.length > 0 && <span className="opacity-50">· {images.length}</span>}
            </button>
            <button
              type="button"
              onClick={() => setTab('upload')}
              className={cx(
                'rounded-lg px-3 py-1.5 text-xs font-medium transition',
                tab === 'upload' ? 'bg-[#141311] text-[#f6f4ef]' : 'text-ink/55 hover:text-ink',
              )}
            >
              Upload
            </button>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="ml-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-ink/45 transition hover:bg-ink/10 hover:text-ink"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {tab === 'vault' ? (
          images.length === 0 ? (
            <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
              <span className="flex h-12 w-12 items-center justify-center rounded-2xl border border-ink/10 bg-ink/[0.04] text-[#d9532a]">
                <ImagePlus className="h-5 w-5" />
              </span>
              <p className="mt-4 font-serif text-2xl text-ink/85">Your vault is empty</p>
              <p className="mt-1.5 max-w-[320px] text-sm text-ink/45">
                Upload an image from your device, or browse the open web and save some references
                first.
              </p>
              <button
                type="button"
                onClick={() => setTab('upload')}
                className="mt-5 inline-flex h-10 items-center gap-2 rounded-xl bg-[#ff5a2c] px-4 text-sm font-semibold text-[#180b05] transition hover:bg-[#ff6f45]"
              >
                <Upload className="h-4 w-4" />
                Upload images
              </button>
            </div>
          ) : (
            <>
              <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-5">
                <div className="grid grid-cols-3 gap-2.5 sm:grid-cols-4 md:grid-cols-5">
                  {images.map((img) => {
                    const active = selected.includes(img.id);
                    const order = selected.indexOf(img.id);
                    return (
                      <button
                        key={img.id}
                        type="button"
                        onClick={() => toggle(img.id)}
                        className={cx(
                          'group relative aspect-square overflow-hidden rounded-xl border bg-[#efebe3] transition duration-200',
                          active
                            ? 'border-[#ff5a2c] ring-2 ring-[#ff5a2c]/60 ring-offset-2 ring-offset-[#fdfcf9]'
                            : 'border-ink/[0.07] hover:border-ink/25',
                        )}
                        title={`${img.title}${img.creator ? ` — ${img.creator}` : ''}`}
                      >
                        <img
                          src={imageSrc(img, 'thumb')}
                          alt={img.title}
                          loading="lazy"
                          draggable={false}
                          className="h-full w-full object-cover transition duration-500 group-hover:scale-[1.04]"
                        />
                        <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-transparent to-transparent opacity-0 transition group-hover:opacity-100" />
                        <p className="absolute inset-x-1.5 bottom-1.5 line-clamp-1 text-left text-[10px] font-medium text-ink/90 opacity-0 transition group-hover:opacity-100">
                          {img.title}
                        </p>
                        {active && (
                          <span className="absolute right-1.5 top-1.5 flex h-6 w-6 items-center justify-center rounded-full bg-[#ff5a2c] text-[11px] font-bold text-[#190b05] shadow-md">
                            {multiple && selected.length > 1 ? order + 1 : <Check className="h-3.5 w-3.5" />}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
                {images.length > 0 && (
                  <p className="mt-3 text-center text-[11px] text-ink/25">
                    {allTagsOf(images[0]).length > 0
                      ? 'Tip: filter by tag in your Vault, then return here to add a whole set.'
                      : 'Select one or several images.'}
                  </p>
                )}
              </div>
              <div className="flex items-center justify-between gap-3 border-t border-ink/[0.07] bg-ink/[0.02] px-4 py-3.5 sm:px-5">
                <span className="text-xs text-ink/40">
                  {selected.length === 0
                    ? multiple
                      ? 'Click images to select them'
                      : 'Click an image to select it'
                    : `${selected.length} selected`}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={onClose}
                    className="h-10 rounded-xl px-4 text-sm font-medium text-ink/55 transition hover:bg-ink/[0.05] hover:text-ink"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={confirm}
                    disabled={selected.length === 0}
                    className="inline-flex h-10 items-center gap-2 rounded-xl bg-[#ff5a2c] px-5 text-sm font-semibold text-[#180b05] transition hover:bg-[#ff6f45] disabled:cursor-not-allowed disabled:opacity-35"
                  >
                    {actionLabel ?? (multiple ? `Add ${selected.length || ''}`.trim() : 'Add image')}
                  </button>
                </div>
              </div>
            </>
          )
        ) : (
          <div className="p-5 sm:p-6">
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              multiple
              className="hidden"
              onChange={(e) => doUpload(e.target.files)}
            />
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragOver(true);
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragOver(false);
                void doUpload(e.dataTransfer.files);
              }}
              className={cx(
                'flex flex-col items-center justify-center rounded-2xl border border-dashed px-6 py-14 text-center transition',
                dragOver
                  ? 'border-[#ff5a2c] bg-[#ff5a2c]/[0.06]'
                  : 'border-ink/15 bg-ink/[0.02]',
              )}
            >
              <span className="flex h-12 w-12 items-center justify-center rounded-2xl border border-ink/10 bg-ink/[0.04] text-[#d9532a]">
                {uploading ? <Spinner className="h-5 w-5" /> : <Upload className="h-5 w-5" />}
              </span>
              <p className="mt-4 font-serif text-2xl text-ink/85">
                {uploading ? 'Processing your images…' : 'Drop images here'}
              </p>
              <p className="mt-1.5 max-w-[340px] text-sm leading-relaxed text-ink/45">
                PNG, JPG, WebP, GIF or SVG up to 30 MB each. Large files are resized automatically
                and stored privately in your browser.
              </p>
              <button
                type="button"
                disabled={uploading}
                onClick={() => fileRef.current?.click()}
                className="mt-5 inline-flex h-10 items-center gap-2 rounded-xl bg-[#ff5a2c] px-5 text-sm font-semibold text-[#180b05] transition hover:bg-[#ff6f45] disabled:opacity-60"
              >
                <Upload className="h-4 w-4" />
                Choose files
              </button>
            </div>
            <p className="mt-4 text-center text-xs text-ink/30">
              Uploads are added to your Vault with palette tags, just like saved web images.
            </p>
          </div>
        )}
      </div>
    </ModalShell>
  );
}
