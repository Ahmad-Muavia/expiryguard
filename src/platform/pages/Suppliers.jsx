import { useState } from 'react';
import { useAction, useApi } from '../api.js';
import { DataTable, day, FormDialog, Loaded, number, PageHead, rupees, useSession } from '../ui.jsx';

const NEW = { name: '', contactName: '', phone: '', email: '', acceptsReturns: false, acceptsExpired: false, returnNoticeDays: 0, creditPercent: '', policyNote: '', isActive: true };

export default function Suppliers() {
  const { may } = useSession();
  const api = useApi('suppliers');
  const { run, busy, error, setError } = useAction();
  const [editing, setEditing] = useState(null);
  const policy = may('supplier.edit');
  return (
    <>
      <PageHead title="Suppliers" note={policy ? 'The return policy decides whether ExpiryGuard suggests a return.' : 'Management sets what a supplier takes back.'}>
        <button className="btn btn-primary" onClick={() => setEditing(NEW)}>New supplier</button>
      </PageHead>
      <Loaded api={api}>
        {(list) => (
          <DataTable
            rows={list} onRow={policy ? setEditing : undefined} initialSort={{ key: 'name', down: false }} empty="No suppliers yet."
            columns={[
              { key: 'name', label: 'Supplier', render: (s) => <>{policy ? <button type="button" className="link-cell" onClick={() => setEditing(s)}>{s.name}</button> : <strong>{s.name}</strong>}{!s.isActive && <span className="muted"> (inactive)</span>}<span className="muted small on-own-line">{[s.contactName, s.phone, s.email].filter(Boolean).join(' · ') || 'No contact details'}</span></> },
              { key: 'policy', label: 'Takes stock back', value: (s) => (s.acceptsReturns ? 1 : 0), render: (s) => (s.acceptsReturns ? <>{s.returnNoticeDays ? `Up to ${s.returnNoticeDays} days before expiry` : 'Until the expiry day'}, credits {number(s.creditPercent)}%<span className="muted small on-own-line">{[s.acceptsExpired && 'also expired stock', s.policyNote].filter(Boolean).join('. ')}</span></> : 'No') },
              { key: 'deliveries', label: 'Deliveries', right: true, render: (s) => number(s.deliveries) },
              { key: 'units', label: 'Units', right: true, render: (s) => number(s.units) },
              { key: 'lastDelivery', label: 'Last delivery', render: (s) => day(s.lastDelivery) },
              { key: 'returned', label: 'Returned', right: true, render: (s) => number(s.returned) },
              ...(policy ? [{ key: 'credited', label: 'Credited', right: true, render: (s) => rupees(s.credited) }] : []),
              { key: 'products', label: 'Products', render: (s) => (s.products ? <span className="small clip" title={s.products}>{s.products}</span> : '—') },
            ]}
          />
        )}
      </Loaded>
      {editing && (
        <FormDialog
          title={editing.id ? editing.name : 'New supplier'} initial={editing} busy={busy} error={error} onClose={() => { setEditing(null); setError(null); }}
          onSubmit={(v) => run(editing.id ? 'PUT' : 'POST', editing.id ? `suppliers/${editing.id}` : 'suppliers', v)}
          fields={[
            { key: 'name', label: 'Name', maxLength: 100 }, { key: 'contactName', label: 'Contact person', optional: true }, { key: 'phone', label: 'Phone', optional: true }, { key: 'email', label: 'Email', type: 'email', optional: true },
            ...(policy ? [
              { key: 'acceptsReturns', label: 'Takes stock back', type: 'checkbox' },
              { key: 'returnNoticeDays', label: 'At least how many days before expiry?', type: 'number', min: 0, max: 365, when: (v) => v.acceptsReturns },
              { key: 'creditPercent', label: 'Credit, in percent of the cost', type: 'number', min: 0, max: 100, when: (v) => v.acceptsReturns },
              { key: 'acceptsExpired', label: 'Also takes expired stock', type: 'checkbox', when: (v) => v.acceptsReturns },
              { key: 'policyNote', label: 'Note on the policy', type: 'textarea', optional: true, when: (v) => v.acceptsReturns },
              ...(editing.id ? [{ key: 'isActive', label: 'Active', type: 'checkbox' }] : []),
            ] : []),
          ]}
        />
      )}
    </>
  );
}
