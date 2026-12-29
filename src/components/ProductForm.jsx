import { useState } from 'react';
import DateField from './DateField.jsx';
import { validateProduct } from '../utils/validators.js';
import { CATEGORIES } from '../utils/stock.js';

/**
 * Controlled product form used both for confirming a scan and for editing.
 * values: { name, quantity, barcode, batchNo, category, unitCost, mfgDate, expiryDate, bestBeforeDate }
 * top: optional content shown first; it gets the current errors
 * receiving: show the number of cartons, and `notice` (what saving will do) above the button
 * compact: a known product, so only the date and quantity are shown first
 * nameSuggestions: [{ text, reason }] shown as one-click choices under the name field
 */
export default function ProductForm({ values, onChange, onSubmit, submitLabel, onCancel, blockingError, hints = {}, busy, nameSuggestions = [], top, receiving = false, compact = false, notice = null }) {
  const [errors, setErrors] = useState({});
  const [submitted, setSubmitted] = useState(false);
  const [showMore, setShowMore] = useState(false);

  const set = (key) => (val) => {
    onChange(key, val);
    if (errors[key]) setErrors((e) => ({ ...e, [key]: undefined }));
  };

  // While an ambiguous OCR date is pending, the "no expiry date" warning would be misleading.
  const warnings = validateProduct(values).warnings.filter((w) => !(blockingError && /No expiry date/.test(w)));

  const handleSubmit = (e) => {
    e.preventDefault();
    setSubmitted(true);
    const result = validateProduct(values);
    if (receiving && Number(values.cartons) > 1 && !values.unitsPerCarton) result.errors.unitsPerCarton = 'Enter how many units are in one carton.';
    if (receiving && !(Number(values.quantity) >= 1)) result.errors.quantity ??= 'Enter at least 1 unit.';
    setErrors(result.errors);
    if (Object.keys(result.errors).length || blockingError) return;
    onSubmit(values);
  };

  // cartons x units per carton = quantity; the quantity itself stays editable for opened cartons
  const setCartons = (key) => (val) => {
    set(key)(val);
    const next = { ...values, [key]: val };
    const total = Number(next.cartons) * Number(next.unitsPerCarton);
    if (Number.isInteger(total) && total > 0) set('quantity')(String(total));
  };

  const quantityFields = (
    <div className="field-grid">
      {receiving && (
        <div className="field">
          <label htmlFor="pf-cartons">Cartons</label>
          <input id="pf-cartons" type="number" min="0" step="1" value={values.cartons} autoFocus={compact} onChange={(e) => setCartons('cartons')(e.target.value)} />
        </div>
      )}
      <div className={`field ${errors.unitsPerCarton ? 'field-error' : ''}`}>
        <label htmlFor="pf-upc">Units per carton{!receiving && <span className="muted"> (optional)</span>}</label>
        <input id="pf-upc" type="number" min="1" step="1" value={values.unitsPerCarton ?? ''} onChange={(e) => (receiving ? setCartons : set)('unitsPerCarton')(e.target.value)} />
        {errors.unitsPerCarton && <div className="error-text">{errors.unitsPerCarton}</div>}
      </div>
      <div className={`field ${errors.quantity ? 'field-error' : ''}`}>
        <label htmlFor="pf-qty">{receiving ? 'Total units' : 'Quantity'}</label>
        <input id="pf-qty" type="number" min="0" step="1" value={values.quantity} onChange={(e) => set('quantity')(e.target.value)} />
        {receiving && <div className="hint">Change it for an opened carton.</div>}
        {errors.quantity && <div className="error-text">{errors.quantity}</div>}
      </div>
    </div>
  );
  const expiryField = <DateField id="pf-exp" label="Expiry date" value={values.expiryDate} onChange={set('expiryDate')} error={errors.expiryDate} hint={hints.expiryDate} />;

  return (
    <form className="product-form" onSubmit={handleSubmit} noValidate>
      {!compact && top?.(errors)}
      {compact && quantityFields}
      {compact && expiryField}
      <details className="more" open={!compact || showMore || Object.keys(errors).some((k) => errors[k] && !['quantity', 'expiryDate', 'unitsPerCarton'].includes(k))} onToggle={(e) => compact && setShowMore(e.currentTarget.open)}>
      <summary hidden={!compact}>Name, category, cost and other details</summary>
      {compact && top?.(errors)}
      <div className={`field ${errors.name ? 'field-error' : ''}`}>
        <label htmlFor="pf-name">Product name</label>
        <input
          id="pf-name"
          type="text"
          value={values.name}
          maxLength={120}
          placeholder="e.g. Paracetamol 500mg"
          onChange={(e) => set('name')(e.target.value)}
        />
        {nameSuggestions.length > 0 && (
          <div className="suggestions" role="group" aria-label="Product name suggestions">
            {nameSuggestions.map((sg) => (
              <button
                type="button"
                key={sg.text}
                className={`chip ${values.name === sg.text ? 'chip-active' : ''}`}
                title={sg.reason}
                onClick={() => set('name')(sg.text)}
              >
                {sg.text}
              </button>
            ))}
          </div>
        )}
        {hints.name && <div className="hint">{hints.name}</div>}
        {errors.name && <div className="error-text">{errors.name}</div>}
      </div>

      {!compact && quantityFields}
      <div className="field-grid">
        <div className={`field ${errors.unitCost ? 'field-error' : ''}`}>
          <label htmlFor="pf-cost">Unit cost, Rs. <span className="muted">(optional)</span></label>
          <input id="pf-cost" type="number" min="0" step="any" value={values.unitCost} onChange={(e) => set('unitCost')(e.target.value)} />
          {errors.unitCost && <div className="error-text">{errors.unitCost}</div>}
        </div>
        <div className="field">
          <label htmlFor="pf-cat">Category <span className="muted">(optional)</span></label>
          <select id="pf-cat" value={values.category} onChange={(e) => set('category')(e.target.value)}>
            <option value="">Not set</option>
            {[...new Set([...CATEGORIES, values.category])].filter(Boolean).map((c) => <option key={c}>{c}</option>)}
          </select>
          {hints.category && <div className="hint">{hints.category}</div>}
        </div>
        <div className="field">
          <label htmlFor="pf-batch">Batch number <span className="muted">(optional)</span></label>
          <input id="pf-batch" type="text" maxLength={40} value={values.batchNo} onChange={(e) => set('batchNo')(e.target.value)} />
        </div>
        {(!receiving || values.cartonBarcode) && (
          <div className={`field ${errors.cartonBarcode ? 'field-error' : ''}`}>
            <label htmlFor="pf-carton">Carton barcode <span className="muted">(if different)</span></label>
            <input id="pf-carton" type="text" maxLength={32} value={values.cartonBarcode ?? ''} onChange={(e) => set('cartonBarcode')(e.target.value.trim())} />
            {errors.cartonBarcode && <div className="error-text">{errors.cartonBarcode}</div>}
          </div>
        )}
      </div>

      <DateField id="pf-mfg" label="Manufacturing date" optional value={values.mfgDate} onChange={set('mfgDate')} error={errors.mfgDate} hint={hints.mfgDate} />
      {!compact && expiryField}
      <DateField id="pf-bb" label="Best before date" optional value={values.bestBeforeDate} onChange={set('bestBeforeDate')} error={errors.bestBeforeDate} hint={hints.bestBeforeDate} />
      </details>

      {warnings.length > 0 && (
        <ul className="notice notice-warn">
          {warnings.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      )}
      {blockingError && <div className={`notice ${submitted ? 'notice-error' : 'notice-warn'}`}>{blockingError}</div>}
      {submitted && Object.keys(errors).some((k) => errors[k]) && (
        <div className="notice notice-error">Please fix the highlighted fields.</div>
      )}

      {notice}
      <div className="actions">
        {onCancel && (
          <button type="button" className="btn btn-secondary" onClick={onCancel}>
            Cancel
          </button>
        )}
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {submitLabel}
        </button>
      </div>
    </form>
  );
}
