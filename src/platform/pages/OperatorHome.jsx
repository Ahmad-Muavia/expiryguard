import { useApi } from '../api.js';
import { DataTable, day, ExpiryBadge, Loaded, number, PageHead, rupees, Tile, time, units } from '../ui.jsx';

export default function OperatorHome({ navigate }) {
  const summary = useApi('operator');
  const batches = useApi('batches');
  const toCheck = (batches.data || []).filter((b) => !b.dateVerified && b.remaining > 0);
  const risky = (batches.data || []).filter((b) => b.remaining > 0 && ['EXPIRED', 'TODAY', 'CRITICAL'].includes(b.expiryStatus)).sort((a, b) => a.daysLeft - b.daysLeft);
  return (
    <>
      <PageHead title="Receiving"><a className="btn btn-primary btn-lg" href="#/receive">Scan a delivery</a></PageHead>
      <Loaded api={summary}>
        {({ today, receipts }) => (
          <>
            <div className="tiles">
              <Tile label="Products received today" value={number(today.products)} />
              <Tile label="Units received today" value={number(today.units)} />
              <Tile label="New batches today" value={number(today.batches)} />
              <Tile label="Dates to be checked" value={number(today.toVerify)} tone={today.toVerify ? 'CRITICAL' : 'SAFE'} to="inventory?status=UNKNOWN" />
            </div>
            {toCheck.length > 0 && (
              <section className="block">
                <h2>Pending: enter the expiry date</h2>
                <ul className="plain-list">
                  {toCheck.map((b) => <li key={b.id}><span><strong>{b.code} {b.productName}</strong><span className="muted"> {units(b.remaining)} wait in the warehouse</span></span><a className="btn btn-secondary btn-sm" href={`#/batches/${b.id}`}>Enter the date</a></li>)}
                </ul>
              </section>
            )}
            <h2 className="table-title">Deliveries</h2>
            <DataTable
              rows={receipts} onRow={(r) => navigate('batches', r.batchId)} empty="No deliveries yet. Scan the first one."
              columns={[
                { key: 'at', label: 'Registered', render: (r) => time(r.at) },
                { key: 'product', label: 'Product', render: (r) => <a className="link-cell" href={`#/batches/${r.batchId}`}>{r.product}</a> },
                { key: 'batch', label: 'Batch' },
                { key: 'quantity', label: 'Units', right: true, render: (r) => <>{number(r.quantity)}{r.cartons > 0 && r.unitsPerCarton && <span className="muted small on-own-line">{r.cartons} × {r.unitsPerCarton}</span>}</> },
                { key: 'expiryDate', label: 'Expires', render: (r) => day(r.expiryDate) },
                { key: 'supplier', label: 'Supplier' },
                { key: 'unitCost', label: 'Unit cost', right: true, render: (r) => rupees(r.unitCost) },
                { key: 'employee', label: 'By' },
              ]}
            />
          </>
        )}
      </Loaded>
      {risky.length > 0 && (
        <section className="block">
          <h2>Expiring within the critical days</h2>
          <ul className="plain-list">{risky.slice(0, 8).map((b) => <li key={b.id}><a className="link-cell" href={`#/batches/${b.id}`}>{b.productName} <span className="muted">{b.code}</span></a><span className="right-part"><ExpiryBadge status={b.expiryStatus} /> {day(b.expiryDate, b.expiryMonthOnly)}</span></li>)}</ul>
        </section>
      )}
    </>
  );
}
