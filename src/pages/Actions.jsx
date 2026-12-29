import { useCallback, useEffect, useMemo, useState } from 'react';
import { StatusBadge } from '../components/common.jsx';
import StockModal from '../components/StockModal.jsx';
import { buildTasks, formatMoney, recordedWaste, stockCost } from '../services/inventoryAnalytics.js';
import { loadActions, recordAction } from '../services/storageService.js';
import { formatDateTime, formatDaysRemaining } from '../utils/dateUtils.js';
import { ACTION_EFFECT, ACTION_LABELS, quantityOf } from '../utils/stock.js';

/** What staff should do today, most urgent first, and what was already done. */
export default function Actions({ products, onChanged, navigate }) {
  const [actions, setActions] = useState([]);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [moving, setMoving] = useState(null); // { product, type }
  const [busyId, setBusyId] = useState(null);

  const reload = useCallback(async () => {
    try {
      setActions(await loadActions());
      setError('');
    } catch (err) {
      setError(err.message);
    }
  }, []);
  useEffect(() => { reload(); }, [reload]);

  const tasks = useMemo(() => buildTasks(products, actions), [products, actions]);
  const open = tasks.filter((t) => !t.done);
  const names = useMemo(() => new Map(products.map((p) => [p.id, p.name])), [products]);
  const kpis = [
    { label: 'Tasks done', value: `${tasks.length - open.length} of ${tasks.length}`, note: 'Expired or due within 15 days' },
    { label: 'Still open', value: formatMoney(open.reduce((s, t) => s + (stockCost(t.product) || 0), 0)), note: 'Stock cost waiting for action' },
    { label: 'Recorded waste', value: formatMoney(recordedWaste(products, actions)), note: 'Stock removed in the last 30 days' },
  ];

  const toggle = async (t) => {
    setBusyId(t.product.id);
    try {
      await recordAction(t.product.id, { type: t.done ? 'reopened' : 'done', note: t.action });
      await reload();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="actions-page">
      <div className="page-head">
        <div>
          <h1>Today's actions</h1>
          <p className="subtitle">What staff should do now, most urgent first</p>
        </div>
      </div>
      {error && <div className="notice notice-error">{error} <button className="btn btn-link btn-sm" onClick={reload}>Try again</button></div>}
      {message && <div className="notice notice-ok" role="status">{message}</div>}

      <section className="stats stats-3" aria-label="Key numbers">
        {kpis.map((k) => (
          <div key={k.label} className="stat">
            <div className="stat-label">{k.label}</div>
            <div className="stat-value">{k.value}</div>
            <div className="stat-label">{k.note}</div>
          </div>
        ))}
      </section>

      {tasks.length === 0 && (
        <div className="card empty">
          <p>Nothing needs action today.</p>
          <button className="btn btn-primary" onClick={() => navigate('scan')}>Scan a product</button>
        </div>
      )}
      <div className="tasks">
        {tasks.map((t) => {
          const p = t.product;
          const expired = p.info.daysRemaining !== null && p.info.daysRemaining < 0;
          const cost = stockCost(p);
          return (
            <div key={p.id} className={`task ${t.done ? 'task-done' : ''}`}>
              <div className="task-main">
                <div className="strong">{t.action}: {p.name}</div>
                <div className="muted small">
                  {[p.batchNo && `Batch ${p.batchNo}`, `${quantityOf(p)} ${quantityOf(p) === 1 ? 'unit' : 'units'}`, p.info.daysRemaining === null ? 'no expiry date' : formatDaysRemaining(p.info.daysRemaining), cost !== null && formatMoney(cost)].filter(Boolean).join(' · ')}
                </div>
              </div>
              <StatusBadge status={p.info.status} />
              <div className="task-buttons">
                {p.info.daysRemaining === null ? (
                  <button className="btn btn-secondary btn-sm" onClick={() => navigate('products', p.id)}>Open product</button>
                ) : (
                  <button className="btn btn-secondary btn-sm" onClick={() => setMoving({ product: p, type: expired ? 'removed' : 'sold' })}>
                    {expired ? 'Record removal' : 'Record sale'}
                  </button>
                )}
                <button className="btn btn-sm btn-secondary" disabled={busyId === p.id} onClick={() => toggle(t)}>
                  {t.done ? 'Undo' : 'Mark done'}
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {actions.length > 0 && (
        <section className="card activity">
          <h3>Recent activity</h3>
          <ul>
            {actions.slice(0, 10).map((x) => (
              <li key={x.id}>
                <span>
                  {ACTION_LABELS[x.type]}{ACTION_EFFECT[x.type] ? `: ${x.quantity} × ` : ': '}<strong>{names.get(x.productId) || 'Deleted product'}</strong>
                  {x.note && <span className="muted"> ({x.note})</span>}
                </span>
                <span className="muted small">{formatDateTime(x.createdAt)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {moving && (
        <StockModal
          product={moving.product}
          products={products}
          initialType={moving.type}
          onClose={() => setMoving(null)}
          onSaved={async (msg) => {
            setMoving(null);
            setMessage(msg);
            await Promise.all([onChanged(), reload()]);
          }}
        />
      )}
    </div>
  );
}
