import { useState } from 'react';
import { signIn, signUp } from '../services/authService.js';

/** Sign in / create an account for the cloud database. */
export default function AuthPanel({ onSkip }) {
  const [mode, setMode] = useState('signin'); // signin | signup
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');

  const submit = async (e) => {
    e.preventDefault();
    setError('');
    setInfo('');
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) return setError('Enter a valid email address.');
    if (password.length < 6) return setError('The password must have at least 6 characters.');
    setBusy(true);
    try {
      if (mode === 'signin') {
        await signIn(email, password); // the app reacts to the sign-in by itself
      } else {
        const { needsConfirmation } = await signUp(email, password);
        if (needsConfirmation) {
          setInfo('Account created. Open the confirmation link sent to your email, then sign in here.');
          setMode('signin');
        }
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card auth-card">
      <h1>{mode === 'signin' ? 'Sign in' : 'Create an account'}</h1>
      <p className="muted">
        Your products, scan photos and scan history are saved in your ExpiryGuard account, so they are kept when the browser is
        cleared and you can open them on other devices.
      </p>
      <form onSubmit={submit} className="auth-form" noValidate>
        <div className="field">
          <label htmlFor="auth-email">Email</label>
          <input id="auth-email" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="auth-password">Password</label>
          <input
            id="auth-password"
            type="password"
            autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </div>
        {error && <div className="notice notice-error">{error}</div>}
        {info && <div className="notice notice-ok">{info}</div>}
        <div className="actions">
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? 'Please wait…' : mode === 'signin' ? 'Sign in' : 'Create account'}
          </button>
          <button type="button" className="btn btn-link" onClick={() => { setMode(mode === 'signin' ? 'signup' : 'signin'); setError(''); }}>
            {mode === 'signin' ? 'No account yet? Create one' : 'Already have an account? Sign in'}
          </button>
        </div>
      </form>
      <p className="hint">
        <button type="button" className="btn btn-link btn-sm" onClick={onSkip}>Use without an account</button> – products are
        then saved in this browser only, without photos or scan history.
      </p>
    </section>
  );
}
