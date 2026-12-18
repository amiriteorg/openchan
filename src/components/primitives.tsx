import { useEffect, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Film, LayoutDashboard, LayoutGrid } from 'lucide-react';
import type { BoardKind } from '../types';
import { cx } from '../lib/utils';

export function ModalShell({
  onClose,
  children,
  className,
  label,
  z = 'z-[80]',
}: {
  onClose: () => void;
  children: ReactNode;
  className?: string;
  label?: string;
  z?: string;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey, true);
      document.body.style.overflow = prev;
    };
  }, [onClose]);

  return createPortal(
    <div
      className={cx('fixed inset-0 flex items-center justify-center p-3 sm:p-6', z)}
      role="dialog"
      aria-modal="true"
      aria-label={label}
    >
      <div
        className="absolute inset-0 bg-black/70 backdrop-blur-md animate-fade"
        onClick={onClose}
      />
      <div className={cx('relative z-10 w-full animate-pop', className)}>{children}</div>
    </div>,
    document.body,
  );
}

export function KindIcon({ kind, className }: { kind: BoardKind; className?: string }) {
  if (kind === 'storyboard') return <Film className={className} />;
  if (kind === 'imageboard') return <LayoutGrid className={className} />;
  return <LayoutDashboard className={className} />;
}

export function Spinner({ className }: { className?: string }) {
  return (
    <svg
      className={cx('animate-spin', className ?? 'h-4 w-4')}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.25" strokeWidth="3" />
      <path
        d="M21 12a9 9 0 0 0-9-9"
        stroke="currentColor"
        strokeWidth="3"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="inline-flex h-5 min-w-5 items-center justify-center rounded border border-ink/12 bg-ink/[0.05] px-1.5 font-mono text-[10px] font-medium text-ink/60">
      {children}
    </kbd>
  );
}

export function Wordmark({ compact = false }: { compact?: boolean }) {
  return (
    <span className="inline-flex items-center gap-2.5 select-none">
      <span className="grid h-7 w-7 shrink-0 grid-cols-2 gap-[2px] rounded-[8px] bg-[#141311] p-[4px]">
        <span className="rounded-[2px] bg-[#fdfcf9]" />
        <span className="rounded-[2px] bg-[#ff5a2c]" />
        <span className="rounded-[2px] bg-[#ff5a2c]" />
        <span className="rounded-[2px] bg-[#fdfcf9]" />
      </span>
      {!compact && (
        <span className="font-serif text-[26px] leading-none tracking-[-0.01em] text-[#141311]">
          openchan<span className="text-[#e84a1f]">.</span>
        </span>
      )}
    </span>
  );
}
