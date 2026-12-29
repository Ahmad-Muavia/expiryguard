import { ACTION_LABELS, EXPIRY_LABELS, NEAR_EXPIRY, ZONE_LABELS } from '../../../shared/platform.js';
import { useApi } from '../api.js';
import { DataTable, day, daysLeft, ExpiryBadge, Loaded, number, PageHead, rupees, StockTag, useSession } from '../ui.jsx';

const ZONES = { WAREHOUSE: 'warehouse', SHELF: 'shelf', QUARANTINE: 'quarantined' };

/** All batches. The filters live in the address, so that charts and tiles can link to them. */
export default function Inventory({ query, navigate }) {
  const { may, user } = useSession();
  const api = useApi('batches');
  const change = (key, value) => {
    const next = new URLSearchParams({ ...query, [key]: value });
    for (const [k, v] of [...next]) if (!v) next.delete(k);
    navigate(`inventory${next.size ? `?${next}` : ''}`);
  };
  const { status = '', category = '', zone = '', supplier = '', within = '', product = '', show = '' } = query;
  const matches = (b) => (!status || b.expiryStatus === status || (status === 'NEAR' && NEAR_EXPIRY.includes(b.expiryStatus)) || (status === 'URGENT' && ['CRITICAL', 'TODAY'].includes(b.expiryStatus)))
    && (!category || String(b.categoryId) === category) && (!zone || b[ZONES[zone]] > 0) && (!supplier || String(b.supplierId) === supplier) && (!product || String(b.productId) === product)
    && (!within || (b.dateVerified && b.daysLeft !== null && b.daysLeft >= 0 && b.daysLeft <= Number(within) && b.warehouse + b.shelf > 0)) && (show === 'all' || b.remaining > 0);
  const options = (list, id, name) => [...new Map(list.filter((b) => b[id]).map((b) => [String(b[id]), b[name]]))].sort((a, b) => a[1].localeCompare(b[1]));

  return (
    <>
      <PageHead title={user.role === 'SHELF' ? 'Stock' : 'Inventory'} note="One row per batch. The batch that expires first is on top, and goes to the shelf first." />
      <Loaded api={api}>
        {(all) => (
          <DataTable
            key={JSON.stringify(query)} rows={all.filter(matches)} initialSort={{ key: 'days', down: false }} onRow={(b) => navigate('batches', b.id)}
            empty={all.length ? 'No batch fits these filters.' : 'No stock is registered yet.'}
            tools={(
              <>
                <select aria-label="Expiry status" value={status} onChange={(e) => change('status', e.target.value)}><option value="">All expiry statuses</option><option value="NEAR">Near expiry (all)</option><option value="URGENT">Critical or today</option>{Object.entries(EXPIRY_LABELS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
                <select aria-label="Category" value={category} onChange={(e) => change('category', e.target.value)}><option value="">All categories</option>{options(all, 'categoryId', 'category').map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
                <select aria-label="Place" value={zone} onChange={(e) => change('zone', e.target.value)}><option value="">All places</option>{Object.entries(ZONE_LABELS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
                <select aria-label="Supplier" value={supplier} onChange={(e) => change('supplier', e.target.value)}><option value="">All suppliers</option>{options(all, 'supplierId', 'supplier').map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
                {within && <button type="button" className="filter-chip" onClick={() => change('within', '')}>Within {within} days <span aria-hidden="true">×</span></button>}
                {product && <button type="button" className="filter-chip" onClick={() => change('product', '')}>{all.find((b) => String(b.productId) === product)?.productName || 'Product'} <span aria-hidden="true">×</span></button>}
                <label className="checkbox"><input type="checkbox" checked={show === 'all'} onChange={(e) => change('show', e.target.checked ? 'all' : '')} /> Also empty batches</label>
              </>
            )}
            columns={[
              { key: 'product', label: 'Product', value: (b) => `${b.productName} ${b.brand} ${b.barcode} ${b.sku}`, render: (b) => <><a className="link-cell" href={`#/batches/${b.id}`}>{b.productName}</a><span className="muted small on-own-line">{[b.brand, b.category].filter(Boolean).join(' · ')}</span></> },
              { key: 'code', label: 'Batch', value: (b) => `${b.code} ${b.lotNumber}`, render: (b) => <>{b.code}{b.lotNumber && <span className="muted small on-own-line">{b.lotNumber}</span>}</> },
              { key: 'days', label: 'Expires', value: (b) => (b.dateVerified ? b.daysLeft : null), render: (b) => <><ExpiryBadge status={b.expiryStatus} /><span className="muted small on-own-line">{b.expiryDate ? <><span className="nowrap">{day(b.expiryDate, b.expiryMonthOnly)}</span> <span className="nowrap">({daysLeft(b)})</span></> : 'no date'}</span></> },
              { key: 'warehouse', label: 'Warehouse', right: true, render: (b) => number(b.warehouse) },
              { key: 'shelf', label: 'Shelf', right: true, render: (b) => number(b.shelf) },
              { key: 'quarantined', label: 'Quarantine', right: true, render: (b) => (b.quarantined ? number(b.quarantined) : <span className="muted">0</span>) },
              { key: 'remaining', label: 'Total', right: true, render: (b) => <strong>{number(b.remaining)}</strong> },
              ...(may('cost.view') ? [{ key: 'value', label: 'At cost', right: true, value: (b) => (b.unitCost === null ? null : b.remaining * b.unitCost), render: (b) => (b.unitCost === null ? '—' : rupees(b.remaining * b.unitCost)) }] : []),
              { key: 'stock', label: 'Status', value: (b) => b.stockStatus, render: (b) => <StockTag status={b.stockStatus} /> },
              { key: 'advice', label: 'Recommended', value: (b) => (b.advice ? ACTION_LABELS[b.advice.action] : ''), render: (b) => (b.advice && b.advice.action !== 'NONE' ? <span title={b.advice.reason}>{ACTION_LABELS[b.advice.action]}{b.discount ? <> <span className="tag tag-warn">now {b.discount}% off</span></> : ''}</span> : <span className="muted">Nothing</span>) },
            ]}
          />
        )}
      </Loaded>
    </>
  );
}
