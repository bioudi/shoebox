import { useEffect, useRef, useState } from "react";
import { api, type User } from "./api";

const MIN_PASSWORD = 10;

/** First-run account creation, or sign-in once an account exists. */
export function SignIn({ setup, onDone }: { setup: boolean; onDone: (user: User) => void }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => first.current?.focus(), [setup]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    if (setup && password.length < MIN_PASSWORD) return setError(`Use a password of at least ${MIN_PASSWORD} characters.`);
    if (setup && password !== confirm) return setError("The two passwords don't match.");
    setBusy(true);
    try {
      const { user } = setup ? await api.setup(username, password) : await api.login(username, password);
      onDone(user);
    } catch (err: any) {
      setError(err.message);
      setBusy(false);
    }
  };

  return (
    <main className="signin">
      <div className="signin-col">
        <p className="signin-brand">
          <svg viewBox="0 0 32 32" width="40" height="40" aria-hidden="true">
            <rect x="3" y="11" width="26" height="17" rx="2" fill="currentColor" />
            <rect x="5" y="5" width="22" height="7" rx="1.5" fill="var(--marker)" />
          </svg>
          Shoebox
        </p>
        <h1>{setup ? "Set up your library" : "Sign in"}</h1>
        {setup && <p className="signin-lede">Create the account you'll sign in with. Photos you upload stay on this server.</p>}

        <form onSubmit={submit} noValidate>
          <label>
            Username
            <input
              ref={first}
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              required
            />
          </label>
          <label>
            Password
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete={setup ? "new-password" : "current-password"}
              required
            />
            {setup && <small>At least {MIN_PASSWORD} characters.</small>}
          </label>
          {setup && (
            <label>
              Confirm password
              <input type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" required />
            </label>
          )}
          {error && <p className="form-error" role="alert">{error}</p>}
          <button className="primary" disabled={busy || !username || !password}>
            {busy ? (setup ? "Creating account" : "Signing in") : setup ? "Create account" : "Sign in"}
          </button>
        </form>

        {!setup && (
          <p className="signin-help">
            Forgot your password? Whoever runs the server can reset it with{" "}
            <code>bun src/cli.ts reset-password</code>.
          </p>
        )}
      </div>
    </main>
  );
}

export function PasswordDialog({ onClose, onToast }: { onClose: () => void; onToast: (m: string) => void }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const first = useRef<HTMLInputElement>(null);

  useEffect(() => {
    first.current?.focus();
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    if (next.length < MIN_PASSWORD) return setError(`Use a password of at least ${MIN_PASSWORD} characters.`);
    if (next !== confirm) return setError("The two new passwords don't match.");
    setBusy(true);
    try {
      await api.changePassword(current, next);
      onToast("Password changed. Other devices were signed out.");
      onClose();
    } catch (err: any) {
      setError(err.message);
      setBusy(false);
    }
  };

  return (
    <div className="scrim" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog" role="dialog" aria-modal="true" aria-labelledby="pw-title">
        <h2 id="pw-title">Change password</h2>
        <form className="stacked" onSubmit={submit} noValidate>
          <label>
            Current password
            <input ref={first} type="password" value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" />
          </label>
          <label>
            New password
            <input type="password" value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" />
            <small>At least {MIN_PASSWORD} characters. Signs out your other devices.</small>
          </label>
          <label>
            Confirm new password
            <input type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" />
          </label>
          {error && <p className="form-error" role="alert">{error}</p>}
          <div className="dialog-actions">
            <button type="button" className="ghost" onClick={onClose}>Cancel</button>
            <button className="primary" disabled={busy || !current || !next}>{busy ? "Changing password" : "Change password"}</button>
          </div>
        </form>
      </div>
    </div>
  );
}
