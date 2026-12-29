import { useState } from 'react';
import { useAction, useApi } from '../api.js';
import { DataTable, FormDialog, Loaded, number, PageHead, rupees, Tile, time } from '../ui.jsx';

const LABEL = { SENT: 'Waiting for credit', CREDITED: 'Credited', REFUSED: 'Refused' };

export default function Returns() {
  const api = useApi('returns');
  const { run, busy, error, setError } = useAction();
  const [settling, setSettling] = useState(null);
  return (
    <>
      <PageHead title="Supplier returns" note="A recovery counts in the reports only when the credit is recorded here." />
      <Loaded api={api}>
        {(list) => {
          const settled = list.filter((r) => r.status !== 'SENT');
          const sum = (rows, k) => rows.reduce((s, r) => s + (r[k] || 0), 0);
          return (
            <>
              <div className="tiles">
                <Tile label="Credit expected" value={rupees(sum(list.filter((r) => r.status === 'SENT'), 'expected'))} note={`${list.length - settled.length} returns`} />
                <Tile label="Credited" value={rupees(sum(settled, 'credit'))} note={`for ${rupees(sum(settled, 'cost'))} at cost`} />
                <Tile label="Not recovered" value={rupees(sum(settled, 'cost') - sum(settled, 'credit'))} />
              </div>
              <DataTable
                rows={list} empty="Nothing was sent back yet. Approve a return under Approvals and tasks."
                columns={[
                  { key: 'sentAt', label: 'Sent', render: (r) => time(r.sentAt) }, { key: 'supplier', label: 'Supplier' }, { key: 'product', label: 'Product', value: (r) => `${r.product} ${r.batch}`, render: (r) => <><a className="link-cell" href={`#/batches/${r.batchId}`}>{r.product}</a> <span className="muted">{r.batch}</span></> },
                  { key: 'quantity', label: 'Units', right: true, render: (r) => number(r.quantity) }, { key: 'cost', label: 'Cost', right: true, render: (r) => rupees(r.cost) }, { key: 'expected', label: 'Expected', right: true, render: (r) => rupees(r.expected) },
                  { key: 'credit', label: 'Credited', right: true, render: (r) => rupees(r.credit) }, { key: 'status', label: 'Status', value: (r) => LABEL[r.status], render: (r) => <><span className={`tag ${r.status === 'CREDITED' ? 'tag-ok' : 'tag-warn'}`}>{LABEL[r.status]}</span>{r.reference && <span className="muted small on-own-line">{r.reference}</span>}</> },
                  { key: 'act', label: '', value: () => '', render: (r) => r.status === 'SENT' && <button type="button" className="btn btn-secondary btn-sm" onClick={() => { setError(null); setSettling(r); }}>Record the credit</button> },
                ]}
              />
            </>
          );
        }}
      </Loaded>
      {settling && <FormDialog title={`Credit from ${settling.supplier}`} note={`${number(settling.quantity)} × ${settling.product}, ${rupees(settling.cost)} at cost. Expected: ${rupees(settling.expected)}.`} initial={{ credit: settling.expected, reference: '', refused: false }} busy={busy} error={error} onClose={() => setSettling(null)}
        fields={[{ key: 'credit', label: 'Credit received, Rs.', type: 'number', min: 0, step: 'any', when: (v) => !v.refused }, { key: 'reference', label: 'Credit note number', maxLength: 60, when: (v) => !v.refused }, { key: 'refused', label: 'The supplier refused to pay', type: 'checkbox' }]}
        onSubmit={(v) => run('POST', `returns/${settling.id}/settle`, v)} />}
    </>
  );
}
