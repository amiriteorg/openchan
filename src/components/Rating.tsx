import { useState } from 'react';
import { ShieldAlert, ShieldCheck, X } from 'lucide-react';
import { useWorkspace } from '../lib/store';
import { useUI } from '../lib/ui-context';
import { cx } from '../lib/utils';
import { ModalShell } from './primitives';

function AgeGateModal({ onClose, onConfirm }: { onClose: () => void; onConfirm: () => void }) {
  return (
    <ModalShell onClose={onClose} className="max-w-[420px]" label="Unlock 18+ mode" z="z-[120]">
      <div className="overflow-hidden rounded-2xl border border-amber-400/25 bg-[#fdfcf9] shadow-[0_30px_90px_-20px_rgba(20,19,17,0.25)]">
        <div className="flex items-start justify-between gap-4 p-5 pb-3">
          <div className="flex items-center gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-amber-500/35 bg-amber-400/15 text-amber-700">
              <ShieldAlert className="h-5 w-5" />
            </span>
            <div>
              <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-amber-700">
                Adults only
              </p>
              <h2 className="font-serif text-[26px] leading-none text-[#141311]">Unlock 18+</h2>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-ink/45 transition hover:bg-ink/10 hover:text-ink"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="space-y-2.5 px-5 pb-5 text-sm leading-relaxed text-ink/60">
          <p>
            OpenChan is SFW by default. 18+ mode adds mature-rated results from sources that
            support ratings, and shows adult images you crawl or index.
          </p>
          <p className="text-xs text-ink/40">
            Images you crawl from adult sites are auto-tagged 18+ and stay hidden until this is
            on. Switch back to SFW any time.
          </p>
        </div>
        <div className="flex items-center justify-end gap-2 border-t border-ink/[0.07] bg-ink/[0.02] p-4">
          <button
            type="button"
            onClick={onClose}
            className="h-10 rounded-xl px-4 text-sm font-medium text-ink/55 transition hover:bg-ink/[0.05] hover:text-ink"
          >
            Stay SFW
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className="inline-flex h-10 items-center gap-2 rounded-xl bg-amber-400 px-5 text-sm font-semibold text-[#1c1403] transition hover:bg-amber-300 active:scale-[0.98]"
          >
            <ShieldAlert className="h-4 w-4" />
            I’m 18+ — unlock
          </button>
        </div>
      </div>
    </ModalShell>
  );
}

export function RatingToggle({ variant = 'sidebar' }: { variant?: 'sidebar' | 'chip' }) {
  const workspace = useWorkspace();
  const ui = useUI();
  const enabled = !!workspace.state.settings.matureEnabled;
  const [gate, setGate] = useState(false);

  const toggle = () => {
    if (enabled) {
      workspace.updateSettings({ matureEnabled: false });
      ui.toast('SFW mode restored');
    } else {
      setGate(true);
    }
  };

  const confirm = () => {
    workspace.updateSettings({ matureEnabled: true });
    setGate(false);
    ui.toast('18+ mode on', { tone: 'success' });
  };

  if (variant === 'chip') {
    return (
      <>
        <button
          type="button"
          onClick={toggle}
          title={
            enabled ? '18+ mode on — click for SFW' : 'SFW only — click to unlock 18+'
          }
          aria-pressed={enabled}
          className={cx(
            'inline-flex h-9 shrink-0 items-center gap-1.5 rounded-xl border px-3 text-xs font-medium transition',
            enabled
              ? 'border-amber-500/45 bg-amber-400/15 text-amber-800 hover:bg-amber-400/25'
              : 'border-ink/10 bg-ink/[0.03] text-ink/55 hover:border-ink/25 hover:text-ink',
          )}
        >
          {enabled ? (
            <ShieldAlert className="h-3.5 w-3.5" />
          ) : (
            <ShieldCheck className="h-3.5 w-3.5 text-emerald-700" />
          )}
          {enabled ? '18+ on' : 'SFW'}
        </button>
        {gate && <AgeGateModal onClose={() => setGate(false)} onConfirm={confirm} />}
      </>
    );
  }

  return (
    <>
      <button
        type="button"
        onClick={toggle}
        title={
          enabled ? '18+ mode on — click for SFW' : 'SFW only — click to unlock 18+'
        }
        aria-pressed={enabled}
        className={cx(
          'flex w-full items-center gap-2.5 rounded-xl border px-3 py-2.5 text-left transition',
          enabled
            ? 'border-amber-500/35 bg-amber-400/[0.12] hover:bg-amber-400/[0.18]'
            : 'border-ink/[0.07] bg-ink/[0.025] hover:border-ink/15 hover:bg-ink/[0.05]',
        )}
      >
        {enabled ? (
          <ShieldAlert className="h-4 w-4 shrink-0 text-amber-700" />
        ) : (
          <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-700" />
        )}
        <span className={cx('flex-1 text-xs font-medium', enabled ? 'text-amber-800' : 'text-ink/70')}>
          {enabled ? '18+ mode on' : '18+ mode'}
        </span>
        <span
          className={cx(
            'rounded-full px-2 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-[0.1em]',
            enabled ? 'bg-amber-500/25 text-amber-900' : 'bg-ink/[0.06] text-ink/40',
          )}
        >
          {enabled ? 'On' : 'SFW'}
        </span>
      </button>
      {gate && <AgeGateModal onClose={() => setGate(false)} onConfirm={confirm} />}
    </>
  );
}
