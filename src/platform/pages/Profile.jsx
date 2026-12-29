import { useState } from 'react';
import { useAction } from '../api.js';
import { ErrorNote, Field, PageHead, useSession } from '../ui.jsx';
import { PasswordForm } from './SignIn.jsx';

export default function Profile() {
  const { user, reloadSession } = useSession();
  const { run, busy, error } = useAction();
  const [v, setV] = useState({ fullName: user.fullName, phone: user.phone });
  const [done, setDone] = useState('');
  return (
    <>
      <PageHead title="My profile" note={`${user.username} · ${user.roleName}`} />
      {done && <div className="notice notice-ok" role="status">{done}</div>}
      <div className="two-col">
        <form className="block product-form" onSubmit={async (e) => { e.preventDefault(); if (await run('PUT', 'profile', v)) { setDone('Your details were saved.'); reloadSession(); } }}>
          <h2>Details</h2>
          <Field label="Name" id="me-name"><input id="me-name" type="text" maxLength={80} value={v.fullName} onChange={(e) => setV({ ...v, fullName: e.target.value })} /></Field>
          <Field label="Phone" id="me-phone" optional><input id="me-phone" type="text" maxLength={40} value={v.phone} onChange={(e) => setV({ ...v, phone: e.target.value })} /></Field>
          <ErrorNote error={error} />
          <div><button className="btn btn-primary" disabled={busy}>Save</button></div>
        </form>
        <section className="block"><h2>Password</h2><PasswordForm key={done} onDone={() => setDone('Your password was changed. You were signed out on all other devices.')} /></section>
      </div>
    </>
  );
}
