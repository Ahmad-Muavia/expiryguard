import { useMemo, useState } from 'react';
import { ACTION_EFFECT, ACTION_LABELS, quantityOf } from '../utils/stock.js';
import { recordAction } from '../services/storageService.js';
import { expiryOf, groupOf, sellable, splitSale } from '../services/catalogue.js';
import { recordSale } from '../services/stockService.js';
import { formatDate } from '../utils/dateUtils.js';

const TYPES = [
  { key: 'sold', label: 'Sold', save: 'Record sale' },
  { key: 'removed', label: 'Removed', save: 'Record removal' },
  { key: 'returned', label: 'Returned', save: 'Record return' },
  { key: 'received', label: 'Received', save: 'Record delivery' },
];

/** Record units sold, removed, returned or received. A sale can take the oldest batches of the product first. */
export default function StockForm({ product, products = [], initialType = 'sold', autoFocus = false, onCancel, onSaved }) {
  const have = quantityOf(product);
  const startUnits = (type) => (type === 'removed' ? String(have) : '1');
  const [type, setType] = useState(initialType);
  const [quantity, setQuantity] = useState(startUnits(initialType));
  const [typed, setTyped] = useState(false); // keep a number the user entered when the type changes
  const [oldestFirst, setOldestFirst] = useState(true);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  // The customer's pack does not say which batch it is from, so a sale takes the first to expire by default.
  const batches = useMemo(() => sellable(groupOf(products, product)?.items || []), [products, product]);
  const canSplit = type === 'sold' && batches.some((p) => p.id !== product.id);
  const split = canSplit && oldestFirst;
  const available = split ? batches.reduce((s, p) => s + quantityOf(p), 0) : have;

  const units = Number(quantity || 0);
  const left = available + ACTION_EFFECT[type] * units;
  const parts = split && Number.isInteger(units) && units > 0 ? splitSale(batches, units) : null;
  const change = (value) => { setQuantity(value); setTyped(true); setError(''); };

  const save = async (e) => {
    e.preventDefault();
    if (left < 0) {
      setError(`There are only ${available} units in stock.`);
      return;
    }
    setBusy(true);
    setError('');
    try {
      if (parts) {
        await onSaved(await recordSale(parts, note.trim()));
        return;
      }
      await recordAction(product.id, { type, quantity: quantity === '' ? NaN : units, note: note.trim() });
      await onSaved(`${ACTION_LABELS[type]}: ${quantity} × ${product.name}. ${left} left.`);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="stock-form" onSubmit={save} noValidate>
      <div className="segmented segmented-wide" role="group" aria-label="What happened">
        {TYPES.map((t) => (
          <button
            key={t.key} type="button" title={ACTION_LABELS[t.key]} aria-pressed={type === t.key} className={type === t.key ? 'active' : ''}
            onClick={() => { setType(t.key); setError(''); if (!typed) setQuantity(startUnits(t.key)); }}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div className="stock-units">
        <label htmlFor="st-qty">Units</label>
        <span className="stepper">
          <button type="button" aria-label="One less" disabled={units <= 1} onClick={() => change(String(units - 1))}>−</button>
          <input id="st-qty" type="number" min="1" step="1" value={quantity} onChange={(e) => change(e.target.value)} autoFocus={autoFocus} />
          <button type="button" aria-label="One more" onClick={() => change(String(units + 1))}>+</button>
        </span>
        {type !== 'received' && <button type="button" className="btn btn-link btn-sm" onClick={() => change(String(available))}>All {available}</button>}
        <span className={`stock-left ${left < 0 ? 'error-text' : 'muted'}`}>{left < 0 ? `Only ${available} in stock` : `${left} left after this`}</span>
      </div>
      {canSplit && (
        <div className="sale-from">
          <label className="checkbox"><input type="checkbox" checked={oldestFirst} onChange={(e) => { setOldestFirst(e.target.checked); setError(''); }} /> Take the first to expire</label>
          <span className="muted small">
            {split
              ? parts ? `Takes ${parts.map((x) => `${x.units} from ${expiryOf(x.batch) ? formatDate(expiryOf(x.batch)) : 'the undated batch'}`).join(', ')}` : `${batches.length} ${batches.length === 1 ? 'batch' : 'batches'} can be sold`
              : 'Takes from this batch only'}
          </span>
        </div>
      )}
      <input type="text" maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note (optional)" aria-label="Note (optional)" />
      {error && <div className="notice notice-error flush" role="alert">{error}</div>}
      <div className="actions flush">
        {onCancel && <button type="button" className="btn btn-secondary" onClick={onCancel}>Cancel</button>}
        <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? 'Saving…' : TYPES.find((t) => t.key === type).save}</button>
      </div>
    </form>
  );
}
