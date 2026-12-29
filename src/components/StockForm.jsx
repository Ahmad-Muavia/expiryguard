import { useState } from 'react';
import { ACTION_EFFECT, ACTION_LABELS, quantityOf } from '../utils/stock.js';
import { recordAction } from '../services/storageService.js';

const TYPES = [
  { key: 'sold', label: 'Sold', save: 'Record sale' },
  { key: 'removed', label: 'Removed', save: 'Record removal' },
  { key: 'returned', label: 'Returned', save: 'Record return' },
  { key: 'received', label: 'Received', save: 'Record delivery' },
];

/** Record units sold, removed, returned or received for one batch. */
export default function StockForm({ product, initialType = 'sold', autoFocus = false, onCancel, onSaved }) {
  const have = quantityOf(product);
  const startUnits = (type) => (type === 'removed' ? String(have) : '1');
  const [type, setType] = useState(initialType);
  const [quantity, setQuantity] = useState(startUnits(initialType));
  const [typed, setTyped] = useState(false); // keep a number the user entered when the type changes
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const units = Number(quantity || 0);
  const left = have + ACTION_EFFECT[type] * units;
  const change = (value) => { setQuantity(value); setTyped(true); setError(''); };

  const save = async (e) => {
    e.preventDefault();
    if (left < 0) {
      setError(`There are only ${have} units in this batch.`);
      return;
    }
    setBusy(true);
    setError('');
    try {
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
        {type !== 'received' && <button type="button" className="btn btn-link btn-sm" onClick={() => change(String(have))}>All {have}</button>}
        <span className={`stock-left ${left < 0 ? 'error-text' : 'muted'}`}>{left < 0 ? `Only ${have} in stock` : `${left} left after this`}</span>
      </div>
      <input type="text" maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note (optional)" aria-label="Note (optional)" />
      {error && <div className="notice notice-error flush" role="alert">{error}</div>}
      <div className="actions flush">
        {onCancel && <button type="button" className="btn btn-secondary" onClick={onCancel}>Cancel</button>}
        <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? 'Saving…' : TYPES.find((t) => t.key === type).save}</button>
      </div>
    </form>
  );
}
