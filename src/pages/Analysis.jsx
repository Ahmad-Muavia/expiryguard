import { useCallback, useEffect, useMemo, useState } from 'react';
import { formatMoney } from '../services/inventoryAnalytics.js';
import { loadActions } from '../services/storageService.js';
import { analyzeSales, SALES_DAYS, SLOW_DAYS, STATE_LABELS } from '../services/categoryAnalysis.js';

const LEAD_KEY = 'expiryguard.leadDays.v1';
const MAX_DECISIONS = 6;
const number = (n) => Math.round(n).toLocaleString('en-US');
const rate = (n) => (n >= 10 ? number(n) : n.toFixed(1));
const lasts = (d) => (d === null ? '—' : d === 0 ? 'None left' : d < 1 ? 'Under 1 day' : `${number(d)} ${Math.round(d) === 1 ? 'day' : 'days'}`);

function loadLead() {
  try {
    const n = Number(localStorage.getItem(LEAD_KEY));
    return n >= 1 && n <= 60 ? n : 3;
  } catch {
    return 3;
  }
}

function advice(r) {
  if (r.state === 'order') return r.stock ? 'May run out before a delivery arrives' : 'Nothing left to sell';
  if (r.state === 'soon') return `Order within ${r.orderWithin} ${r.orderWithin === 1 ? 'day' : 'days'}`;
  if (r.state === 'waste') return `About ${number(r.left)} of ${number(r.stock)} left over: discount or return`;
  if (r.state === 'slow') return 'Order less next time';
  return '';
}

/** Per category: what is running low, selling slowly, or likely to expire unsold. */
export default function Analysis({ products, navigate }) {
  const [actions, setActions] = useState(null);
  const [error, setError] = useState('');
  const [category, setCategory] = useState(null);
  const [lead, setLead] = useState(loadLead);

  const reload = useCallback(async () => {
    try {
      setActions(await loadActions());
      setError('');
    } catch (err) {
      setError(err.message);
    }
  }, []);
  useEffect(() => { reload(); }, [reload]);

  const a = useMemo(() => actions && analyzeSales(products, actions, { leadDays: lead }), [products, actions, lead]);

  const changeLead = (value) => {
    const n = Math.min(60, Math.max(1, Math.round(Number(value)) || 1));
    setLead(n);
    try { localStorage.setItem(LEAD_KEY, String(n)); } catch { /* only a convenience */ }
  };

  if (error) return <div className="notice notice-error">{error} <button className="btn btn-link btn-sm" onClick={reload}>Try again</button></div>;
  if (!a) return <p className="muted">Loading…</p>;

  const rows = a.rows.filter((r) => !category || r.category === category);
  const decisions = rows.filter((r) => ['order', 'soon', 'waste', 'slow'].includes(r.state));
  const maxSold = Math.max(...a.categories.map((c) => c.sold), 1);
  const issues = (c) => [
    c.toOrder > 0 && ['order', `${c.toOrder} to order`],
    c.waste > 0 && ['waste', `${c.waste} may expire unsold`],
    c.slow > 0 && ['slow', `${c.slow} slow`],
  ].filter(Boolean);

  return (
    <div className="analysis-page">
      <div className="page-head">
        <div>
          <h1>Category analysis</h1>
          <p className="muted flush">What to reorder, what sells slowly, and what may expire unsold. Based on sales recorded in the last {SALES_DAYS} days.</p>
        </div>
        <label className="lead">Supplier delivers in <input type="number" min="1" max="60" value={lead} onChange={(e) => changeLead(e.target.value)} /> days</label>
      </div>
      {!a.hasSales && (
        <div className="notice notice-info">No sales are recorded yet, so sales speed cannot be worked out. Record sales from the dashboard or the Action Center and this page fills in.</div>
      )}

      <section className="block block-list">
        <div className="list-tools"><h2>Categories</h2><span className="muted small">Select one to see its products</span></div>
        <table className="table stock-table plan-table">
          <thead><tr><th>Category</th><th>Units sold</th><th className="right">Sold per day</th><th className="right">Can be sold</th><th className="right">Stock lasts</th><th>Needs attention</th></tr></thead>
          <tbody>
            {a.categories.map((c) => (
              <tr key={c.name} className={category === c.name ? 'is-open' : ''} onClick={() => setCategory(category === c.name ? null : c.name)}>
                <td className="col-name"><button type="button" className="link-cell" aria-pressed={category === c.name}>{c.name}</button> <span className="muted small">{c.products} {c.products === 1 ? 'product' : 'products'}</span></td>
                <td className="sold-cell"><span className="sold-bar"><i style={{ width: `${(c.sold / maxSold) * 100}%` }} /></span><span>{number(c.sold)}</span></td>
                <td className="right" data-label="Sold per day">{c.perDay ? rate(c.perDay) : '—'}</td>
                <td className="right" data-label="Can be sold">{number(c.stock)}</td>
                <td className="right" data-label="Stock lasts">{lasts(c.lasts)}</td>
                <td className="issues">{issues(c).length ? issues(c).map(([key, text]) => <span key={key} className={`badge plan-${key}`}><i className="dot" />{text}</span>) : <span className="muted">{c.sold ? 'Nothing' : 'No sales recorded'}</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      {decisions.length > 0 && (
        <section className="block">
          <h2>What to do{category ? ` in ${category}` : ''}</h2>
          <ol className="decisions">
            {decisions.slice(0, MAX_DECISIONS).map((r) => (
              <li key={r.id}>
                <span className={`badge plan-${r.state}`}><i className="dot" />{STATE_LABELS[r.state]}</span>
                <button type="button" className="link-cell" onClick={() => navigate('products', r.id)}>{r.name}</button>
                <span className="muted">{advice(r)}</span>
                {r.state === 'waste' && r.leftCost !== null && <span className="strong decision-cost">{formatMoney(r.leftCost)} at risk</span>}
              </li>
            ))}
          </ol>
          {decisions.length > MAX_DECISIONS && <p className="muted small flush">And {decisions.length - MAX_DECISIONS} more in the list below.</p>}
        </section>
      )}

      <section className="block block-list">
        <div className="list-tools">
          <h2>{category || 'All products'}</h2>
          {category && <button type="button" className="filter-chip" aria-label={`Remove filter ${category}`} onClick={() => setCategory(null)}>{category}<span aria-hidden="true">×</span></button>}
          <span className="list-count muted small">{rows.length} {rows.length === 1 ? 'product' : 'products'}</span>
        </div>
        <table className="table stock-table plan-table">
          <thead><tr><th>Product</th><th>Status</th><th className="right">Sold</th><th className="right">Per day</th><th className="right">Can be sold</th><th className="right">Stock lasts</th><th className="right">Likely to expire unsold</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} onClick={() => navigate('products', r.id)}>
                <td className="col-name"><button type="button" className="link-cell">{r.name}</button></td>
                <td><span className={`badge plan-${r.state}`}><i className="dot" />{STATE_LABELS[r.state]}</span></td>
                <td className="right" data-label="Sold">{number(r.sold)}</td>
                <td className="right" data-label="Per day">{r.perDay ? rate(r.perDay) : '—'}</td>
                <td className="right" data-label="Can be sold">{number(r.stock)}</td>
                <td className="right" data-label="Stock lasts">{lasts(r.lasts)}</td>
                <td className="right" data-label="Likely to expire unsold">{r.left > 0 ? `${number(r.left)} ${r.left === 1 ? 'unit' : 'units'}${r.leftCost !== null ? `, ${formatMoney(r.leftCost)}` : ''}` : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <p className="muted small">
        These are estimates: stock lasts = units that can be sold ÷ units sold per day. Expired units are left out. Selling slowly means stock for more than {SLOW_DAYS} days.
        Holidays and offers change sales, so check before ordering.
      </p>
    </div>
  );
}
