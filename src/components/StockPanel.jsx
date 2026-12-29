import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import StockForm from './StockForm.jsx';
import { formatMoney, recommend, stockCost } from '../services/inventoryAnalytics.js';
import { loadActions } from '../services/storageService.js';
import { daysBetween, effectiveExpiryDate, formatDate, formatDateTime, startDateOf } from '../utils/dateUtils.js';
import { ACTION_EFFECT, ACTION_LABELS, quantityOf } from '../utils/stock.js';
import { expiryOf, groupOf } from '../services/catalogue.js';

/** How much of the shelf life is used, 0 to 1, or null when a date is missing. */
function lifeUsed(mfg, expiry) {
  const from = startDateOf(mfg);
  const to = effectiveExpiryDate(expiry);
  if (!from || !to || to <= from) return null;
  return Math.min(1, Math.max(0, daysBetween(from, new Date()) / daysBetween(from, to)));
}

function headline(days) {
  if (days === null) return 'No expiry date';
  if (days === 0) return 'Expires today';
  const n = Math.abs(days).toLocaleString('en-US');
  const unit = Math.abs(days) === 1 ? 'day' : 'days';
  return days < 0 ? `Expired ${n} ${unit} ago` : `${n} ${unit} left`;
}

/** Side panel for one batch: shelf life, stock movements and history, next to the list. */
export default function StockPanel({ product, products, onOpen, position, onStep, onClose, onChanged, onOpenRecord }) {
  const [history, setHistory] = useState([]);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const ref = useRef(null);
  const { id, info } = product;

  const loadHistory = useCallback(async () => {
    try {
      setHistory(await loadActions());
      setError('');
    } catch (err) {
      setError(err.message);
    }
  }, []);
  useEffect(() => { loadHistory(); }, [loadHistory]);
  useEffect(() => {
    setMessage('');
    ref.current?.focus({ preventScroll: true });
  }, [id]);
  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const have = quantityOf(product);
  const group = useMemo(() => groupOf(products, { id }), [products, id]);
  const batches = (group?.items || []).filter((p) => quantityOf(p) > 0 || p.id === id)
    .sort((x, y) => (expiryOf(x) || '9').localeCompare(expiryOf(y) || '9'));
  const cost = stockCost(product);
  const expiry = product.expiryDate || product.bestBeforeDate;
  const used = lifeUsed(product.mfgDate, expiry);
  const mine = history.filter((x) => x.productId === id);
  const expired = info.daysRemaining !== null && info.daysRemaining < 0;

  return (
    <aside className="panel" ref={ref} tabIndex={-1} aria-label={`Details of ${product.name}`}>
      <div className="panel-bar">
        {position ? (
          <span className="pager">
            <button type="button" aria-label="Previous batch" disabled={position.index === 0} onClick={() => onStep(-1)}>‹</button>
            <button type="button" aria-label="Next batch" disabled={position.index === position.count - 1} onClick={() => onStep(1)}>›</button>
            <span className="muted small">{position.index + 1} of {position.count}</span>
          </span>
        ) : <span />}
        <button type="button" className="icon-btn" aria-label="Close details" onClick={onClose}>×</button>
      </div>

      <div className="panel-body">
        <h2>{product.name}</h2>
        <p className="muted flush">{[product.batchNo && `Batch ${product.batchNo}`, product.category].filter(Boolean).join(', ') || 'No batch number'}</p>

        <div className="life">
          <div className={`life-head state-${info.status}`}><i className="dot" />{headline(info.daysRemaining)}</div>
          {used !== null && (
            <div className={`life-track state-${info.status}`} role="img" aria-label={`${Math.round(used * 100)}% of shelf life used`}>
              <span style={{ width: `${used * 100}%` }} />
            </div>
          )}
          <div className="life-dates">
            <span>Made {formatDate(product.mfgDate)}</span>
            <span>{product.expiryDate ? 'Expires' : 'Best before'} {formatDate(expiry)}</span>
          </div>
        </div>

        <dl className="facts">
          <div><dt>In stock</dt><dd>{have.toLocaleString('en-US')}</dd></div>
          <div><dt>Unit cost</dt><dd>{cost === null ? '—' : `Rs. ${Number(product.unitCost).toLocaleString('en-US')}`}</dd></div>
          <div><dt>Stock cost</dt><dd>{cost === null ? '—' : formatMoney(cost)}</dd></div>
        </dl>
        <p className="next-step"><span className="muted">Suggested</span> {have ? recommend(info) : 'Nothing left in stock'}</p>

        {batches.length > 1 && (
          <>
            <h3>Batches of this product: {group.units.toLocaleString('en-US')} units</h3>
            <ul className="history batches">
              {batches.map((p) => (
                <li key={p.id} className={p.id === id ? 'strong' : ''}>
                  {p.id === id ? <span>{formatDate(expiryOf(p))} (this one)</span> : <button type="button" className="btn-plain" onClick={() => onOpen(p.id)}>{formatDate(expiryOf(p))}</button>}
                  <span>{quantityOf(p)}</span>
                </li>
              ))}
            </ul>
          </>
        )}

        <h3>Record a stock movement</h3>
        {message && <div className="notice notice-ok" role="status">{message}</div>}
        <StockForm
          key={`${id}|${have}`} product={product} products={products} initialType={have === 0 ? 'received' : expired ? 'removed' : 'sold'}
          onSaved={async (msg) => { setMessage(msg); await Promise.all([onChanged(), loadHistory()]); }}
        />

        <h3>History</h3>
        {error && <p className="error-text">{error}</p>}
        <ul className="history">
          {mine.map((x) => (
            <li key={x.id}>
              <span>
                {ACTION_LABELS[x.type]}{x.note && <span className="muted">, {x.note}</span>}
                <span className="muted small on-own-line">{formatDateTime(x.createdAt)}</span>
              </span>
              {ACTION_EFFECT[x.type] !== 0 && <span className="strong">{ACTION_EFFECT[x.type] > 0 ? '+' : '−'}{x.quantity}</span>}
            </li>
          ))}
          <li>
            <span>Added to stock<span className="muted small on-own-line">{formatDateTime(product.scanDate)}</span></span>
          </li>
        </ul>
        <button type="button" className="btn btn-secondary" onClick={onOpenRecord}>Open full record</button>
      </div>
    </aside>
  );
}
