import { createContext, useContext } from 'react';
import type { SavedImage, WebImage } from '../types';

export interface ToastOptions {
  tone?: 'default' | 'success' | 'error';
  actionLabel?: string;
  onAction?: () => void;
}

export interface LightboxState {
  list: (WebImage | SavedImage)[];
  index: number;
}

export interface UIApi {
  toast: (message: string, opts?: ToastOptions) => void;
  openSave: (image: WebImage | SavedImage) => void;
  openLightbox: (images: (WebImage | SavedImage)[], index: number) => void;
  closeLightbox: () => void;
}

export const UIContext = createContext<UIApi | null>(null);

export function useUI(): UIApi {
  const ctx = useContext(UIContext);
  if (!ctx) throw new Error('useUI must be used inside UIProvider');
  return ctx;
}
