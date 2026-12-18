import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Plus, Search } from 'lucide-react';
import { auth, boards as loadBoards, ChallengeNeeded, type Board } from './api';
import { href, userStore, useStore } from './state';

/** "Post to /art/ ▾" — a single, searchable place to choose (or create) where a post goes. */
export function BoardPicker({ value, onChange }: { value: string | null; onChange: (uri: string) => void }) {
  const [list, setList] = useState<Board[]>([]);
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState('');
  const [creating, setCreating] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => void loadBoards().then(setList), []);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    addEventListener('mousedown', close);
    return () => removeEventListener('mousedown', close);
  }, [open]);
  const current = list.find((b) => b._id === value);
  const shown = useMemo(() => {
    const f = filter.trim().toLowerCase();
    return f ? list.filter((b) => `${b._id} ${b.settings.name} ${b.settings.description ?? ''}`.toLowerCase().includes(f)) : list;
  }, [list, filter]);

  return (
    <div className="picker" ref={ref}>
      <button type="button" className="picker-btn" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className="dim">Post to</span>
        <strong>{current ? `/${current._id}/` : 'Choose a board'}</strong>
        {current && <span className="dim ellipsis">{current.settings.name}</span>}
        <ChevronDown size={15} />
      </button>
      {open && (
        <div className="picker-pop">
          {creating ? (
            <CreateBoard
              onCancel={() => setCreating(false)}
              onCreated={async (uri) => {
                const fresh = await loadBoards();
                setList(fresh);
                onChange(uri);
                setCreating(false);
                setOpen(false);
              }}
            />
          ) : (
            <>
              <label className="picker-search">
                <Search size={15} />
                <input autoFocus placeholder="Find a board" value={filter} onChange={(e) => setFilter(e.target.value)} />
              </label>
              <div className="picker-list">
                {shown.map((b) => (
                  <button
                    type="button"
                    key={b._id}
                    className={`picker-item${b._id === value ? ' on' : ''}`}
                    onClick={() => {
                      onChange(b._id);
                      setOpen(false);
                    }}
                  >
                    <span className="picker-uri">/{b._id}/</span>
                    <span className="picker-text">
                      <strong>{b.settings.name}</strong>
                      {b.settings.description && <span className="dim">{b.settings.description}</span>}
                    </span>
                    {b._id === value && <Check size={15} />}
                  </button>
                ))}
                {!shown.length && <p className="dim pad">No board matches “{filter}”.</p>}
              </div>
              <button type="button" className="picker-item create" onClick={() => setCreating(true)}>
                <Plus size={16} /> Create a board
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

/** Minimal board creation: address, name, one-line description. */
export function CreateBoard({ onCreated, onCancel }: { onCreated: (uri: string) => void; onCancel?: () => void }) {
  const user = useStore(userStore);
  const [uri, setUri] = useState('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!user) {
    return (
      <div className="create-board">
        <strong>Create a board</strong>
        <p className="dim">Boards are created by accounts (anonymous, no email). Posting stays anonymous.</p>
        <div className="row">
          <a className="btn primary" href={href.account()}>
            Sign in
          </a>
          {onCancel && (
            <button type="button" className="btn" onClick={onCancel}>
              Back
            </button>
          )}
        </div>
      </div>
    );
  }
  return (
    <form
      className="create-board"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError(null);
        try {
          onCreated(await auth.createBoard({ uri, name, description }));
        } catch (err) {
          if (err instanceof ChallengeNeeded) location.href = href.account();
          else setError(err instanceof Error ? err.message : 'Could not create the board.');
        } finally {
          setBusy(false);
        }
      }}
    >
      <strong>Create a board</strong>
      <label className="uri-field">
        <span>/</span>
        <input
          autoFocus
          value={uri}
          onChange={(e) => setUri(e.target.value.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 16))}
          placeholder="address"
          required
        />
        <span>/</span>
      </label>
      <input className="field" value={name} onChange={(e) => setName(e.target.value.slice(0, 50))} placeholder="Name, e.g. Streetwear" required />
      <input className="field" value={description} onChange={(e) => setDescription(e.target.value.slice(0, 100))} placeholder="What's it for? (optional)" />
      {error && <p className="err">{error}</p>}
      <div className="row">
        <button className="btn primary" disabled={busy || !uri || !name.trim()}>
          {busy ? 'Creating…' : 'Create'}
        </button>
        {onCancel && (
          <button type="button" className="btn" onClick={onCancel}>
            Back
          </button>
        )}
      </div>
    </form>
  );
}
