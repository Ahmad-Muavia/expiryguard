import { useState } from 'react';
import { ROLES, SIGNUP_ROLES } from '../../../shared/platform.js';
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

const PASSWORDS_DIFFER = 'The two passwords are different.';

function SignUp({ onDone }) {
  const f = useForm({ fullName: '', username: '', phone: '', role: SIGNUP_ROLES[0], password: '', again: '' }, async ({ again, ...v }) => {
    if (v.password !== again) throw Object.assign(new Error(PASSWORDS_DIFFER), { fields: { again: PASSWORDS_DIFFER } });
    await request('POST', 'signup', v);
    onDone();
  });
  return (
    <form className="product-form" onSubmit={f.submit}>
      <Field label="Your name" id="auth-fullName"><input type="text" maxLength={80} required autoFocus autoComplete="name" {...f.input('fullName')} /></Field>
      <Field label="User name" id="auth-username" error={f.error?.fields.username} hint="You sign in with it. It cannot be changed later."><input type="text" maxLength={40} required autoComplete="username" autoCapitalize="none" {...f.input('username')} /></Field>
      <Field label="Phone" id="auth-phone" optional><input type="text" inputMode="tel" maxLength={40} autoComplete="tel" {...f.input('phone')} /></Field>
      <Field label="Your work" id="auth-role"><select {...f.input('role')}>{SIGNUP_ROLES.map((r) => <option key={r} value={r}>{ROLES[r]}</option>)}</select></Field>
      <Field label="Password" id="auth-password" error={f.error?.fields.password} hint="At least 8 characters."><input type="password" required autoComplete="new-password" {...f.input('password')} /></Field>
      <Field label="Password again" id="auth-again" error={f.error?.fields.again}><input type="password" required autoComplete="new-password" {...f.input('again')} /></Field>
      <ErrorNote error={f.formError} />
      <button className="btn btn-primary" disabled={f.busy}>{f.busy ? 'Creating…' : 'Create account'}</button>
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
      <button className="btn btn-primary" disabled={f.busy}>{f.busy ? 'Logging in…' : 'Log in'}</button>
    </form>
  );
}

/** The two pages for visitors: #/signup (the first page of the website) and #/login. */
export default function SignIn({ session, page, navigate, onSignedIn }) {
  const [demo, setDemo] = useState(false);
  const [requested, setRequested] = useState(false); // has just signed up
  if (session.problem) return <AuthCard title="Not available" note={session.problem}><button className="btn btn-primary" onClick={() => window.location.reload()}>Try again</button></AuthCard>;
  const go = (to) => { setDemo(false); setRequested(false); navigate(to); };
  const demoLink = session.hasDemo && !demo && <button type="button" className="btn btn-link" onClick={() => { setRequested(false); setDemo(true); navigate('login'); }}>Try the demo store</button>;

  if (page === 'signup') {
    const setup = session.needsSetup;
    return (
      <AuthCard title={setup ? 'Set up your store' : 'Create your account'} note={setup ? 'This creates the store and your management account. The other employees can sign up afterwards.' : 'Management approves new accounts before the first sign-in.'}>
        {setup ? <Setup onSignedIn={onSignedIn} /> : <SignUp onDone={() => { setDemo(false); setRequested(true); navigate('login'); }} />}
        <p className="auth-switch">Already have an account? <button type="button" className="btn btn-link" onClick={() => go('login')}>Log in</button></p>
        {demoLink}
      </AuthCard>
    );
  }
  return (
    <AuthCard title={demo ? 'Demo store' : 'Log in'} note={session.ended && !demo ? 'You were signed out. Please log in again.' : null}>
      {requested && <div className="notice notice-ok" role="status">Your account was created. You can log in as soon as management has approved it.</div>}
      <Login key={String(demo)} demo={demo} onSignedIn={onSignedIn} />
      <p className="auth-switch">First time here? <button type="button" className="btn btn-link" onClick={() => go('signup')}>Create an account</button></p>
      {demo ? <button type="button" className="btn btn-link" onClick={() => go('login')}>Back to my store</button> : demoLink}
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
