import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Lightbox } from '../components/Lightbox';
import { SaveDialog } from '../components/SaveDialog';
import { Toasts, type ToastItem } from '../components/Toasts';
import type { SavedImage, WebImage } from '../types';
import { UIContext, type LightboxState, type ToastOptions, type UIApi } from './ui-context';
import { uid } from './utils';

export function UIProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [saveTarget, setSaveTarget] = useState<WebImage | SavedImage | null>(null);
  const [lightbox, setLightbox] = useState<LightboxState | null>(null);

  const dismiss = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const toast = useCallback((message: string, opts?: ToastOptions) => {
    const id = uid('t');
    setToasts((prev) => [...prev.slice(-3), { id, message, ...opts }]);
  }, []);

  const openSave = useCallback((image: WebImage | SavedImage) => {
    setSaveTarget(image);
  }, []);

  const openLightbox = useCallback((images: (WebImage | SavedImage)[], index: number) => {
    if (!images.length) return;
    setLightbox({ list: images, index });
  }, []);

  const closeLightbox = useCallback(() => setLightbox(null), []);

  // Navigating away closes any open overlay (e.g. jumping from the lightbox to a board).
  useEffect(() => {
    const onHash = () => {
      setLightbox(null);
      setSaveTarget(null);
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const api = useMemo<UIApi>(
    () => ({ toast, openSave, openLightbox, closeLightbox }),
    [toast, openSave, openLightbox, closeLightbox],
  );

  return (
    <UIContext.Provider value={api}>
      {children}
      <SaveDialog image={saveTarget} onClose={() => setSaveTarget(null)} />
      <Lightbox
        state={lightbox}
        onClose={closeLightbox}
        onIndex={(i) => setLightbox((l) => (l ? { ...l, index: i } : l))}
      />
      <Toasts toasts={toasts} dismiss={dismiss} />
    </UIContext.Provider>
  );
}
