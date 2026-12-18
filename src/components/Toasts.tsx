import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { Check, Info, X } from 'lucide-react';
import type { ToastOptions } from '../lib/ui-context';

export interface ToastItem extends ToastOptions {
  id: string;
  message: string;
}

function ToastRow({ toast, dismiss }: { toast: ToastItem; dismiss: (id: string) => void }) {
  useEffect(() => {
    const ttl = toast.actionLabel ? 6500 : 3800;
    const t = window.setTimeout(() => dismiss(toast.id), ttl);
    return () => window.clearTimeout(t);
  }, [dismiss, toast]);

  const tone = toast.tone ?? 'default';
  return (
    <div className="pointer-events-auto flex animate-toast items-center gap-3 rounded-2xl border border-white/10 bg-[#141311]/95 py-2.5 pl-3 pr-2.5 text-sm text-[#f6f4ef] shadow-[0_18px_50px_-12px_rgba(20,19,17,0.22)] backdrop-blur-xl">
      <span
        className={
          tone === 'error'
            ? 'flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-red-400/15 text-red-700'
            : tone === 'success'
              ? 'flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-emerald-400/15 text-emerald-300'
              : 'flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#ff5a2c]/20 text-[#ff9a7d]'
        }
      >
        {tone === 'error' ? <Info className="h-3.5 w-3.5" /> : <Check className="h-3.5 w-3.5" />}
      </span>
      <span className="min-w-0 flex-1">{toast.message}</span>
      {toast.actionLabel && (
        <button
          onClick={() => {
            toast.onAction?.();
            dismiss(toast.id);
          }}
          className="shrink-0 rounded-lg px-2 py-1 text-xs font-semibold uppercase tracking-[0.1em] text-[#ff9a7d] transition hover:bg-white/10"
        >
          {toast.actionLabel}
        </button>
      )}
      <button
        onClick={() => dismiss(toast.id)}
        className="shrink-0 rounded-lg p-1.5 text-white/45 transition hover:bg-white/10 hover:text-white"
        aria-label="Dismiss notification"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

export function Toasts({
  toasts,
  dismiss,
}: {
  toasts: ToastItem[];
  dismiss: (id: string) => void;
}) {
  return createPortal(
    <div className="pointer-events-none fixed bottom-[calc(5.5rem+env(safe-area-inset-bottom))] left-1/2 z-[140] md:bottom-5 flex w-[calc(100%-1.5rem)] max-w-sm -translate-x-1/2 flex-col gap-2 sm:left-auto sm:right-5 sm:translate-x-0">
      {toasts.map((t) => (
        <ToastRow key={t.id} toast={t} dismiss={dismiss} />
      ))}
    </div>,
    document.body,
  );
}
