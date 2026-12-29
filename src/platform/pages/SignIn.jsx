import { useState } from 'react';
import { request } from '../api.js';
import { ErrorNote, Field } from '../ui.jsx';

function AuthCard({ title, note, children }) {
  return (
    <div className="auth">
      <div className="auth-brand"><span className="brand-logo">EG</span> ExpiryGuard</div>
      <section className="card auth-card"><h1>{title}</h1>{note && <p className="muted">{note}</p>}{children}</section>
    </div>
  );
}

function useForm(initial, send) {
  const [values, setValues] = useState(initial);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const input = (key, props) => ({ id: `auth-${key}`, value: values[key], onChange: (e) => setValues((v) => ({ ...v, [key]: e.target.value })), ...props });
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await send(values);
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  };
  // A message about one field stands below that field.
  const formError = error && !Object.keys(error.fields || {}).length ? error : null;
  return { values, setValues, input, submit, error, formError, busy };
}

function Setup({ onSignedIn }) {
  const f = useForm({ storeName: '', fullName: '', username: '', password: '' }, async (v) => onSignedIn((await request('POST', 'setup', v)).user));
  return (
    <form className="product-form" onSubmit={f.submit}>
      <Field label="Store name" id="auth-storeName"><input type="text" maxLength={100} required autoFocus {...f.input('storeName')} /></Field>
      <Field label="Your name" id="auth-fullName"><input type="text" maxLength={80} required {...f.input('fullName')} /></Field>
      <Field label="User name" id="auth-username" error={f.error?.fields.username} hint="You sign in with it."><input type="text" maxLength={40} required autoComplete="username" autoCapitalize="none" {...f.input('username')} /></Field>
      <Field label="Password" id="auth-password" error={f.error?.fields.password} hint="At least 8 characters."><input type="password" required autoComplete="new-password" {...f.input('password')} /></Field>
      <ErrorNote error={f.formError} />
      <button className="btn btn-primary" disabled={f.busy}>{f.busy ? 'Setting up…' : 'Create the store'}</button>
    </form>
  );
}

const DEMO = [['operator', 'Inventory Operator'], ['shelf', 'Shelf Staff'], ['manager', 'Management']];

function Login({ demo, onSignedIn }) {
  const f = useForm({ username: '', password: '' }, async (v) => onSignedIn((await request('POST', 'login', { ...v, demo })).user));
  return (
    <form className="product-form" onSubmit={f.submit}>
      {demo && (
        <div className="demo-users">
          <p className="muted small flush">A supermarket with invented data. The password of every demo account is <strong>expiry-demo-1</strong>.</p>
          {DEMO.map(([username, role]) => <button key={username} type="button" className={`chip ${f.values.username === username ? 'chip-active' : ''}`} onClick={() => f.setValues({ username, password: 'expiry-demo-1' })}>{role}</button>)}
        </div>
      )}
      <Field label="User name" id="auth-username"><input type="text" required autoFocus autoComplete="username" autoCapitalize="none" {...f.input('username')} /></Field>
      <Field label="Password" id="auth-password"><input type="password" required autoComplete="current-password" {...f.input('password')} /></Field>
      <ErrorNote error={f.formError} />
      <button className="btn btn-primary" disabled={f.busy}>{f.busy ? 'Signing in…' : 'Sign in'}</button>
    </form>
  );
}

export default function SignIn({ session, onSignedIn }) {
  const [demo, setDemo] = useState(false);
  if (session.problem) return <AuthCard title="Not available" note={session.problem}><button className="btn btn-primary" onClick={() => window.location.reload()}>Try again</button></AuthCard>;
  const setup = session.needsSetup && !demo;
  return (
    <AuthCard title={demo ? 'Demo store' : setup ? 'Set up your store' : 'Sign in'} note={setup ? 'This creates the store and your management account. You add the other employees afterwards.' : session.ended ? 'You were signed out. Please sign in again.' : null}>
      {setup ? <Setup onSignedIn={onSignedIn} /> : <Login key={String(demo)} demo={demo} onSignedIn={onSignedIn} />}
      {session.hasDemo && <button type="button" className="btn btn-link auth-switch" onClick={() => setDemo(!demo)}>{demo ? 'Back to my store' : 'Try the demo store'}</button>}
    </AuthCard>
  );
}

export function PasswordForm({ onDone, submitLabel = 'Change password' }) {
  const [again, setAgain] = useState('');
  const f = useForm({ current: '', password: '' }, async (v) => {
    if (v.password !== again) throw Object.assign(new Error('The two new passwords are different.'), { fields: {} });
    await request('POST', 'password', v);
    await onDone();
  });
  return (
    <form className="product-form" onSubmit={f.submit}>
      <Field label="Current password" id="auth-current" error={f.error?.fields.current}><input type="password" required autoComplete="current-password" {...f.input('current')} /></Field>
      <Field label="New password" id="auth-password" error={f.error?.fields.password} hint="At least 8 characters."><input type="password" required autoComplete="new-password" {...f.input('password')} /></Field>
      <Field label="New password again" id="auth-again"><input id="auth-again" type="password" required autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} /></Field>
      <ErrorNote error={f.formError} />
      <div><button className="btn btn-primary" disabled={f.busy}>{submitLabel}</button></div>
    </form>
  );
}

export const FirstPassword = ({ user, onDone }) => (
  <AuthCard title={`Welcome, ${user.fullName}`} note="Management gave you a first password. Choose your own before you start."><PasswordForm onDone={onDone} submitLabel="Save and continue" /></AuthCard>
);
