import { useState } from 'react';
import { ZONE_LABELS } from '../../../shared/platform.js';
import { ConfirmDialog } from '../../components/common.jsx';
import { useAction, useApi } from '../api.js';
import { DataTable, ErrorNote, Loaded, number, PageHead, rupees, time } from '../ui.jsx';

export default function Issues() {
  const api = useApi('issues');
  const { run, busy, error } = useAction();
  const [asking, setAsking] = useState(null); // { issue, adjust }
  return (
    <>
      <PageHead title="Stock checks" note="Differences and problems reported by employees. The stock changes only when you accept a count." />
      <ErrorNote error={error} />
      <Loaded api={api}>
        {(list) => (
          <DataTable
            rows={list} empty="Nothing was reported."
            columns={[
              { key: 'createdAt', label: 'Reported', render: (i) => <>{time(i.createdAt)}<span className="muted small on-own-line">{i.reportedBy}</span></> },
              { key: 'product', label: 'Product', value: (i) => `${i.product} ${i.batch}`, render: (i) => (i.batchId ? <><a className="link-cell" href={`#/batches/${i.batchId}`}>{i.product}</a> <span className="muted">{i.batch}</span></> : '—') },
              { key: 'counted', label: 'Counted', render: (i) => (i.kind === 'DIFFERENCE' ? <><strong>{number(i.counted)}</strong> of {number(i.expected)} <span className="muted small on-own-line">{ZONE_LABELS[i.zone]}</span></> : '—') },
              { key: 'value', label: 'Difference at cost', right: true, value: (i) => (i.kind === 'DIFFERENCE' && i.unitCost !== null ? (i.counted - i.expected) * i.unitCost : null), render: (i) => (i.kind === 'DIFFERENCE' && i.unitCost !== null ? rupees((i.counted - i.expected) * i.unitCost) : '—') },
              { key: 'note', label: 'Note', render: (i) => i.note || '—' },
              { key: 'status', label: 'Status', render: (i) => (i.status === 'OPEN' ? (
                <span className="row-actions">{i.kind === 'DIFFERENCE' && <button type="button" className="btn btn-primary btn-sm" onClick={() => setAsking({ issue: i, adjust: true })}>Accept the count</button>}<button type="button" className="btn btn-secondary btn-sm" onClick={() => setAsking({ issue: i, adjust: false })}>Close</button></span>
              ) : <><span className="tag">{i.status === 'ADJUSTED' ? 'Stock corrected' : 'Closed'}</span><span className="muted small on-own-line">{i.resolvedBy}</span></>) },
            ]}
          />
        )}
      </Loaded>
      {asking && <ConfirmDialog title={asking.adjust ? 'Accept the count?' : 'Close this report?'} busy={busy} confirmLabel={asking.adjust ? 'Correct the stock' : 'Close it'} onCancel={() => setAsking(null)}
        message={asking.adjust ? `The stock of ${asking.issue.batch} ${asking.issue.product} changes by ${asking.issue.counted - asking.issue.expected} units. This is written to the ledger and to the financial records.` : 'The stock stays as it is.'}
        onConfirm={async () => { await run('POST', `issues/${asking.issue.id}/resolve`, { adjust: asking.adjust }); setAsking(null); }} />}
    </>
  );
}
