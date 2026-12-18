import { useState, type FormEvent, type ReactNode } from 'react';
import { KeyRound, LogOut, Trash2 } from 'lucide-react';
import { auth, ChallengeNeeded, passkeyLogin, passkeyRegister, passkeysSupported, type Me } from './api';
import { href, savedStore, signedIn, userStore, useStore } from './state';
import { Spinner } from './ui';

/** Runs an auth action; if Anubis wants a fresh check, reload this page to get one. */
function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      if (e instanceof ChallengeNeeded) {
        location.reload();
        return;
      }
      const msg = e instanceof Error ? e.message : 'Something went wrong.';
      setError(/NotAllowedError|AbortError|cancel/i.test(String((e as Error)?.name) + msg) ? 'Cancelled.' : msg);
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run, setError };
}

export function Account() {
  const user = useStore(userStore);
  if (user === undefined) return <Spinner />;
  return <div className="account">{user ? <Settings user={user} /> : <SignIn />}</div>;
}

function SignIn() {
  const [mode, setMode] = useState<'in' | 'up'>('in');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [usePw, setUsePw] = useState(!passkeysSupported());
  const { busy, error, run } = useAction();
  const done = (u: Me) => signedIn(u).then(() => (location.href = href.feed()));

  const submitPassword = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => done(mode === 'up' ? await auth.register(username, password) : await auth.login(username, password)));
  };
  const withPasskey = () =>
    run(async () => done(mode === 'up' ? await passkeyRegister(username, deviceName()) : await passkeyLogin(username)));

  return (
    <>
      <h1 className="title">{mode === 'in' ? 'Sign in' : 'Create an account'}</h1>
      <p className="sub">Optional and anonymous: no email, no phone, nothing tied to your posts. An account just keeps your saved images in sync.</p>
      <div className="seg">
        <button className={mode === 'in' ? 'on' : ''} onClick={() => setMode('in')}>
          Sign in
        </button>
        <button className={mode === 'up' ? 'on' : ''} onClick={() => setMode('up')}>
          Create account
        </button>
      </div>
      <form className="stack" onSubmit={submitPassword}>
        <label className="lbl">
          Username
          <input
            className="field"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            autoComplete={mode === 'in' ? 'username webauthn' : 'username'}
            autoCapitalize="none"
            spellCheck={false}
            placeholder="3–24 letters, numbers or _"
            required
          />
        </label>
        {passkeysSupported() && !usePw && (
          <>
            <button type="button" className="btn primary wide" disabled={busy || username.trim().length < 3} onClick={withPasskey}>
              <KeyRound size={16} /> {mode === 'up' ? 'Create with a passkey' : 'Sign in with a passkey'}
            </button>
            <button type="button" className="linkish" onClick={() => setUsePw(true)}>
              Use a password instead
            </button>
          </>
        )}
        {usePw && (
          <>
            <label className="lbl">
              Password
              <input
                className="field"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete={mode === 'up' ? 'new-password' : 'current-password'}
                minLength={mode === 'up' ? 10 : undefined}
                placeholder={mode === 'up' ? 'At least 10 characters' : ''}
                required
              />
            </label>
            <button className="btn primary wide" disabled={busy}>
              {mode === 'up' ? 'Create account' : 'Sign in'}
            </button>
            {passkeysSupported() && (
              <button type="button" className="linkish" onClick={() => setUsePw(false)}>
                Use a passkey instead
              </button>
            )}
          </>
        )}
        {error && <p className="err">{error}</p>}
      </form>
      <p className="fine">
        {mode === 'up'
          ? "There's no email, so a lost password can't be reset. A passkey is the safest choice; you can add both."
          : 'Protected by a quick, automatic proof-of-work check.'}
      </p>
    </>
  );
}

function Settings({ user }: { user: Me }) {
  const saved = useStore(savedStore);
  const { busy, error, run } = useAction();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [pwMsg, setPwMsg] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState('');

  return (
    <>
      <h1 className="title">@{user.username}</h1>
      <p className="sub">
        Joined {new Date(user.created * 1000).toLocaleDateString()} · {saved.length} saved image{saved.length === 1 ? '' : 's'} synced
      </p>

      <Section title="Passkeys" hint="Sign in with your fingerprint, face or device PIN. Nothing to remember or leak.">
        {user.passkeys.length === 0 && <p className="dim">No passkeys yet.</p>}
        {user.passkeys.map((k) => (
          <div key={k.id} className="item">
            <div>
              <strong>{k.name}</strong>
              <span className="dim">
                {' '}
                · added {new Date(k.created * 1000).toLocaleDateString()}
                {k.lastUsed ? ` · used ${new Date(k.lastUsed * 1000).toLocaleDateString()}` : ''}
              </span>
            </div>
            <button className="icon" aria-label="Remove passkey" disabled={busy} onClick={() => run(async () => userStore.set(await auth.removePasskey(k.id)))}>
              <Trash2 size={16} />
            </button>
          </div>
        ))}
        {passkeysSupported() && (
          <button className="btn" disabled={busy} onClick={() => run(async () => userStore.set(await passkeyRegister('', deviceName())))}>
            <KeyRound size={16} /> Add a passkey
          </button>
        )}
      </Section>

      <Section title={user.hasPassword ? 'Change password' : 'Add a password'} hint="Optional backup to your passkeys.">
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            setPwMsg(null);
            void run(async () => {
              userStore.set(await auth.setPassword(current, next));
              setCurrent('');
              setNext('');
              setPwMsg('Saved. Other sessions were signed out.');
            });
          }}
        >
          <input type="text" autoComplete="username" value={user.username} hidden readOnly />
          {user.hasPassword && (
            <input className="field" type="password" placeholder="Current password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} required />
          )}
          <input className="field" type="password" placeholder="New password (10+ characters)" autoComplete="new-password" minLength={10} value={next} onChange={(e) => setNext(e.target.value)} required />
          <button className="btn" disabled={busy}>
            Save password
          </button>
          {pwMsg && <p className="ok">{pwMsg}</p>}
        </form>
      </Section>

      {error && <p className="err">{error}</p>}

      <Section title="Session">
        <button
          className="btn"
          onClick={() =>
            run(async () => {
              await auth.logout();
              userStore.set(null);
              location.href = href.feed();
            })
          }
        >
          <LogOut size={16} /> Sign out
        </button>
      </Section>

      <Section title="Delete account" hint="Removes your account, passkeys and synced list for good. Saved images stay on this device.">
        <div className="composer-row">
          <input className="field name" placeholder={`Type ${user.username} to confirm`} value={confirmDelete} onChange={(e) => setConfirmDelete(e.target.value)} />
          <button
            className="btn danger"
            disabled={busy || confirmDelete.trim().toLowerCase() !== user.username}
            onClick={() =>
              run(async () => {
                await auth.deleteAccount(confirmDelete);
                userStore.set(null);
                location.href = href.feed();
              })
            }
          >
            Delete
          </button>
        </div>
      </Section>
    </>
  );
}

function Section({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="section">
      <h2>{title}</h2>
      {hint && <p className="dim">{hint}</p>}
      <div className="stack">{children}</div>
    </section>
  );
}

function deviceName() {
  const ua = navigator.userAgent;
  if (/iPhone|iPad/.test(ua)) return 'iPhone / iPad';
  if (/Android/.test(ua)) return 'Android';
  if (/Mac/.test(ua)) return 'Mac';
  if (/Windows/.test(ua)) return 'Windows';
  if (/Linux/.test(ua)) return 'Linux';
  return 'Passkey';
}
