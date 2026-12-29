import { useMemo, useState } from 'react';
import { StatusBadge } from './common.jsx';
import { formatDaysRemaining } from '../utils/dateUtils.js';
import { quantityOf } from '../utils/stock.js';
import { analyze, formatMoney, recommend, stockCost, toCsv } from '../services/inventoryAnalytics.js';
import { isSample, sampleProducts } from '../services/sampleData.js';
import { addProduct, deleteProduct } from '../services/storageService.js';

const MAX_ROWS = 12;
const plural = (n, word) => `${n.toLocaleString('en-US')} ${word}${n === 1 ? '' : word === 'batch' ? 'es' : 's'}`;
const compact = (n) => (n >= 10000 ? `${(n / 1000).toFixed(1)}K` : Math.round(n).toLocaleString('en-US'));

function download(name, text) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Management dashboard: how much stock is about to expire, what it cost, and what to do. */
export default function Dashboard({ products, navigate, onChanged }) {
  const [category, setCategory] = useState(null);
  const [windowKey, setWindowKey] = useState(null);
  const [showAll, setShowAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const a = useMemo(() => analyze(products, { category, windowKey }), [products, category, windowKey]);
  const samples = useMemo(() => products.filter(isSample), [products]);
  const money = a.measure === 'cost';
  const show = (n) => (money ? formatMoney(n) : plural(n, 'unit'));

  // Sample stock is saved and removed like any other product, a few at a time.
  const inGroups = async (list, fn) => {
    setBusy(true);
    setError('');
    try {
      for (let i = 0; i < list.length; i += 6) await Promise.all(list.slice(i, i + 6).map(fn));
    } catch (err) {
      setError(err.message);
    } finally {
      await onChanged();
      setBusy(false);
    }
  };

  if (!products.length) {
    return (
      <div className="card empty">
        <h1>Welcome to ExpiryGuard</h1>
        <p>Scan your first product, or load sample stock to see how the dashboard works.</p>
        {error && <div className="notice notice-error">{error}</div>}
        <div className="actions center">
          <button className="btn btn-primary" onClick={() => navigate('scan')}>Scan a product</button>
          <button className="btn btn-secondary" disabled={busy} onClick={() => inGroups(sampleProducts(), (p) => addProduct(p))}>
            {busy ? 'Loading…' : 'Load sample stock'}
          </button>
        </div>
      </div>
    );
  }

  const kpis = [
    money
      ? { label: 'Cost at risk', value: formatMoney(a.risk.cost), note: 'Expires within 30 days' }
      : { label: 'Units at risk', value: a.risk.units.toLocaleString('en-US'), note: 'Expire within 30 days' },
    money
      ? { label: 'Expired stock cost', value: formatMoney(a.expired.cost), note: `${plural(a.expired.units, 'unit')} to remove` }
      : { label: 'Expired units', value: a.expired.units.toLocaleString('en-US'), note: 'To remove from the shelf' },
    { label: 'Batches at risk', value: a.risk.batches, note: plural(a.risk.units, 'unit') },
    { label: 'Units in stock', value: a.all.units.toLocaleString('en-US'), note: money ? `${formatMoney(a.all.cost)} total cost` : plural(a.all.batches, 'batch') },
  ];
  const maxWindow = Math.max(...a.windows.map((w) => w.value), 1);
  const maxCategory = Math.max(...a.categories.map((c) => c.value), 1);
  const rows = showAll ? a.rows : a.rows.slice(0, MAX_ROWS);
  const scope = [windowKey ? a.windows.find((w) => w.key === windowKey).label : 'Expired or expiring within 30 days', category].filter(Boolean).join(', ');

  return (
    <div className="dashboard">
      <div className="page-head">
        <div>
          <h1>Inventory risk</h1>
          <p className="subtitle">What is about to expire{money ? ', and how much money it holds' : ''}</p>
        </div>
        <button className="btn btn-primary" onClick={() => navigate('scan')}>Scan product</button>
      </div>

      {samples.length > 0 && (
        <div className="notice notice-info notice-row">
          <span>{plural(samples.length, 'batch')} of sample stock included.</span>
          <button className="btn btn-secondary btn-sm" disabled={busy} onClick={() => inGroups(samples, (p) => deleteProduct(p.id))}>
            {busy ? 'Working…' : 'Remove sample stock'}
          </button>
        </div>
      )}
      {error && <div className="notice notice-error">{error}</div>}

      <section className="stats" aria-label="Key numbers">
        {kpis.map((k) => (
          <div key={k.label} className="stat">
            <div className="stat-label">{k.label}</div>
            <div className="stat-value">{k.value}</div>
            <div className="stat-label">{k.note}</div>
          </div>
        ))}
      </section>
      {(a.noDate > 0 || (money && a.noCost > 0)) && (
        <p className="muted small">
          Not included: {[a.noDate > 0 && `${plural(a.noDate, 'batch')} without a date`, money && a.noCost > 0 && `the cost of ${plural(a.noCost, 'batch')} without a unit cost`].filter(Boolean).join(', ')}.
        </p>
      )}

      <div className="two-col">
        <section className="card">
          <h3>{money ? 'Stock cost by time to expiry (Rs.)' : 'Units by time to expiry'}</h3>
          <p className="muted small chart-hint">Select a bar to filter the list</p>
          <div className="col-chart">
            {a.windows.map((w) => (
              <button
                key={w.key} type="button" aria-pressed={windowKey === w.key} title={`${w.label}: ${show(w.value)}`}
                onClick={() => setWindowKey(windowKey === w.key ? null : w.key)}
              >
                <span className="col-plot">
                  <span className="col-value">{compact(w.value)}</span>
                  <span className={`col-bar ${w.key === 'expired' ? 'col-expired' : ''}`} style={{ height: w.value ? Math.max(3, (w.value / maxWindow) * 135) : 0 }} />
                </span>
                <span>{w.label}</span>
              </button>
            ))}
          </div>
        </section>

        <section className="card">
          <h3>{money ? 'Cost at risk by category (Rs.)' : 'Units at risk by category'}</h3>
          <p className="muted small chart-hint">Expiring within 30 days. Select one to filter everything.</p>
          {a.categories.length === 0 && <p className="muted">Nothing expires within 30 days.</p>}
          <div className="row-chart">
            {a.categories.map((c) => (
              <button
                key={c.name} type="button" aria-pressed={category === c.name} title={`${c.name}: ${show(c.value)}`}
                onClick={() => setCategory(category === c.name ? null : c.name)}
              >
                <span>{c.name}</span>
                <span><span className="row-bar" style={{ width: `${(c.value / maxCategory) * 100}%` }} /></span>
                <span className="right strong">{Math.round(c.value).toLocaleString('en-US')}</span>
              </button>
            ))}
          </div>
        </section>
      </div>

      <section className="card">
        <div className="page-head">
          <div>
            <h3 className="flush">Stock that needs attention</h3>
            <span className="muted small">{scope}: {plural(a.rows.length, 'batch')}</span>
          </div>
          <div className="actions flush">
            {(category || windowKey) && (
              <button className="btn btn-secondary btn-sm" onClick={() => { setCategory(null); setWindowKey(null); }}>Clear filter</button>
            )}
            <button className="btn btn-secondary btn-sm" disabled={!a.rows.length} onClick={() => download(`expiry-report-${new Date().toLocaleDateString('en-CA')}.csv`, toCsv(a.rows))}>
              Export CSV
            </button>
            <button className="btn btn-primary btn-sm" onClick={() => navigate('actions')}>Open action center</button>
          </div>
        </div>
        {rows.length === 0 ? (
          <p className="muted">No stock matches.</p>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Product</th><th>Batch</th><th className="right">Quantity</th><th className="right">Days left</th>
                  {money && <th className="right">Stock cost</th>}
                  <th>Status</th><th>Suggested action</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((p) => (
                  <tr key={p.id}>
                    <td data-label="Product"><button className="link-cell" onClick={() => navigate('products', p.id)}>{p.name}</button></td>
                    <td data-label="Batch">{p.batchNo || '—'}</td>
                    <td data-label="Quantity" className="right">{quantityOf(p)}</td>
                    <td data-label="Days left" className="right">{formatDaysRemaining(p.info.daysRemaining).replace('Expired ', '')}</td>
                    {money && <td data-label="Stock cost" className="right">{stockCost(p) === null ? '—' : formatMoney(stockCost(p))}</td>}
                    <td data-label="Status"><StatusBadge status={p.info.status} /></td>
                    <td data-label="Suggested action">{recommend(p.info)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {a.rows.length > MAX_ROWS && (
          <button className="btn btn-link" onClick={() => setShowAll((s) => !s)}>{showAll ? 'Show fewer' : `Show all ${a.rows.length}`}</button>
        )}
      </section>
    </div>
  );
}
