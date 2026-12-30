import { useState } from 'react';
import { ROLES } from '../../../shared/platform.js';
import { useAction, useApi } from '../api.js';
import { DataTable, FormDialog, Loaded, PageHead, time, useSession } from '../ui.jsx';

export default function Staff() {
  const { user } = useSession();
  const api = useApi('users');
  const { run, busy, error, setError } = useAction();
  const [editing, setEditing] = useState(null);
  return (
    <>
      <PageHead title="Employees" note="Each employee has an own account, so that every change has a name."><button className="btn btn-primary" onClick={() => setEditing({ role: 'SHELF' })}>New employee</button></PageHead>
      <Loaded api={api}>
        {(list) => (
          <DataTable
            rows={list} onRow={setEditing} searchable={list.length > 10}
            columns={[
              { key: 'fullName', label: 'Name', render: (u) => <><button type="button" className="link-cell" onClick={() => setEditing(u)}>{u.fullName}</button>{u.id === user.id && <span className="muted"> (you)</span>}</> }, { key: 'username', label: 'User name' }, { key: 'role', label: 'Role', value: (u) => ROLES[u.role] },
              { key: 'phone', label: 'Phone', render: (u) => u.phone || '—' }, { key: 'lastLoginAt', label: 'Last sign-in', render: (u) => time(u.lastLoginAt) },
              { key: 'isActive', label: 'Account', value: (u) => (u.isActive ? 1 : 0), render: (u) => <span className={`tag ${u.isActive ? 'tag-ok' : u.pending ? 'tag-warn' : ''}`}>{u.pending ? 'Waiting for approval' : !u.isActive ? 'Deactivated' : u.mustChangePassword ? 'Has not chosen a password yet' : 'Active'}</span> },
            ]}
          />
        )}
      </Loaded>
      {editing && (
        <FormDialog
          title={editing.id ? editing.fullName : 'New employee'} note={editing.pending ? 'This person signed up and is waiting for approval. Check the name and the role, then tick "Active: may sign in" and save.' : undefined} initial={{ ...editing, password: '' }} busy={busy} error={error} onClose={() => { setEditing(null); setError(null); }} onSubmit={(v) => run(editing.id ? 'PUT' : 'POST', editing.id ? `users/${editing.id}` : 'users', v)}
          fields={[
            { key: 'fullName', label: 'Name', maxLength: 80 }, ...(editing.id ? [] : [{ key: 'username', label: 'User name', maxLength: 40, hint: 'Used to sign in. It cannot be changed later.' }]), { key: 'phone', label: 'Phone', optional: true },
            ...(editing.id === user.id ? [] : [
              { key: 'role', label: 'Role', type: 'select', options: Object.entries(ROLES) },
              { key: 'password', label: editing.id ? 'New first password' : 'First password', type: 'password', autoComplete: 'new-password', optional: !!editing.id, hint: 'At least 8 characters. The employee has to choose an own one at the next sign-in.' },
              ...(editing.id ? [{ key: 'isActive', label: 'Active: may sign in', type: 'checkbox' }] : []),
            ]),
          ]}
        />
      )}
    </>
  );
}
