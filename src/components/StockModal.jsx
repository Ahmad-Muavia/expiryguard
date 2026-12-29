import { useState } from 'react';
import { Modal } from './common.jsx';
import { ACTION_EFFECT, ACTION_LABELS, quantityOf } from '../utils/stock.js';
import { recordAction } from '../services/storageService.js';

const TYPES = Object.keys(ACTION_EFFECT).filter((t) => ACTION_EFFECT[t] !== 0);

/** Record units sold, removed, returned or received for one batch. */
export default function StockModal({ product, initialType = 'sold', onClose, onSaved }) {
  const [type, setType] = useState(initialType);
  const [quantity, setQuantity] = useState(initialType === 'removed' ? String(quantityOf(product)) : '1');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const have = quantityOf(product);
  const left = have + ACTION_EFFECT[type] * Number(quantity || 0);

  const save = async (e) => {
    e.preventDefault();
    if (left < 0) {
      setError(`There are only ${have} units in this batch.`);
      return;
    }
    setBusy(true);
    setError('');
    try {
      await recordAction(product.id, { type, quantity: quantity === '' ? NaN : Number(quantity), note: note.trim() });
      await onSaved(`${ACTION_LABELS[type]}: ${quantity} × ${product.name}. ${left} left.`);
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };

  return (
    <Modal title={product.name} onClose={onClose}>
      <form className="product-form" onSubmit={save} noValidate>
        <p className="muted flush">{product.batchNo ? `Batch ${product.batchNo}, ` : ''}{have} in stock</p>
        <div className="field">
          <label htmlFor="st-type">What happened?</label>
          <select id="st-type" value={type} onChange={(e) => setType(e.target.value)}>
            {TYPES.map((t) => <option key={t} value={t}>{ACTION_LABELS[t]}</option>)}
          </select>
        </div>
        <div className="field">
          <label htmlFor="st-qty">Units</label>
          <input id="st-qty" type="number" min="1" step="1" value={quantity} onChange={(e) => setQuantity(e.target.value)} autoFocus />
        </div>
        <div className="field">
          <label htmlFor="st-note">Note (optional)</label>
          <input id="st-note" type="text" maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        {error && <div className="notice notice-error flush">{error}</div>}
        <div className="actions">
          <button type="button" className="btn btn-secondary" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
        </div>
      </form>
    </Modal>
  );
}
