import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ProductForm from './ProductForm.jsx';
import DetectedDates, { detectedValues, useDetectedDates } from './DetectedDates.jsx';
import { formatDate } from '../utils/dateUtils.js';
import BarcodePicker from './BarcodePicker.jsx';
import { detailsOf, expiryOf, groupProducts, guessCategory, matchProduct, planReceipt } from '../services/catalogue.js';
import { effectiveExpiryDate, startOfDay } from '../utils/dateUtils.js';
import { quantityOf } from '../utils/stock.js';

/** Form values of a saved product. A carton code means whole cartons, the pack's own code single packs. */
function filledFrom(p) {
  const cartons = p.singlePack ? 0 : 1;
  return {
    name: p.name, category: p.category || guessCategory(p.name), unitCost: p.unitCost ?? '', barcode: p.barcode, cartonBarcode: p.cartonBarcode,
    unitsPerCarton: p.unitsPerCarton || '', cartons, quantity: cartons && p.unitsPerCarton ? Number(p.unitsPerCarton) : 1,
  };
}

/**
 * Review screen after OCR: shows detected dates, lets the user resolve ambiguity,
 * assign dates to fields, edit everything, and finally save.
 * barcode / found: the barcode seen while scanning and the product it belongs to (or null)
 * pending: the dates are certain, but the product name and the barcode are still being read; what is
 * found later fills only fields that the user has not touched
 * products: all saved batches, to recognise the product; lastSaved: { id, at, units } of the previous scan
 */
export default function DateConfirmation({ parsed, ocr, onSave, onCancel, saving, pending = false, barcode = '', found = null, onLookup, products = [], lastSaved = null }) {
  const [values, setValues] = useState(() => {
    return {
      name: found?.name || (pending ? '' : parsed.productNameGuess) || '',
      quantity: 1,
      cartons: 1,
      barcode,
      cartonBarcode: '',
      unitsPerCarton: '',
      batchNo: '',
      category: found?.category || guessCategory(found?.name || (pending ? '' : parsed.productNameGuess)),
      unitCost: found?.unitCost ?? '',
      ...(found?.unitsPerCarton !== undefined ? filledFrom(found) : {}),
      ...detectedValues(parsed),
    };
  });

  const touched = useRef(new Set()); // form fields the user has set
  const dates = useDetectedDates(parsed, values, setValues, touched);

  // The barcode says exactly which product it is, so its name replaces one read from the picture.
  const lookup = useCallback(async (code) => {
    const p = await onLookup(code);
    if (p?.unitsPerCarton !== undefined) setValues((v) => ({ ...v, ...filledFrom(p) }));
    else if (p?.name) setValues((v) => ({ ...v, name: p.name, category: p.category || guessCategory(p.name) || v.category }));
    if (p?.name) {
      touched.current.add('name');
      setNameFrom('barcode');
    }
    return !!p?.name;
  }, [onLookup]);

  // A name read from the picture can be wrong, so a match by name alone is confirmed by a person.
  const [nameFrom, setNameFrom] = useState(found ? 'barcode' : 'picture'); // picture | barcode | user
  const [categoryTouched, setCategoryTouched] = useState(false);
  const groups = useMemo(() => groupProducts(products), [products]);
  const code = values.barcode || '';
  const byName = useMemo(() => matchProduct(products, { name: values.name, barcode: '' }), [products, values.name]);
  const plan = useMemo(() => planReceipt(products, values), [products, values]);
  const linkable = groups.filter((g) => !code || !g.barcode || !g.cartonBarcode).sort((a, b) => a.name.localeCompare(b.name));
  const known = !!plan.group && nameFrom !== 'picture';
  const ask = nameFrom === 'picture' && byName && (plan.group === null || plan.group.name === byName.name) && (!code || !byName.barcode || !byName.cartonBarcode) ? byName : null;
  // Fixed when the screen opens or a product is chosen, so the form does not jump while typing.
  const [compact, setCompact] = useState(() => found?.unitsPerCarton !== undefined);

  const linkTo = (group) => {
    touched.current.add('name');
    setValues((v) => ({ ...v, ...filledFrom(detailsOf(group, v.barcode)) }));
    setNameFrom('user');
    setCompact(true);
  };

  const wasPending = useRef(pending);
  useEffect(() => {
    if (pending || !wasPending.current) return;
    wasPending.current = false;
    const free = (key) => !touched.current.has(key);
    const product = touched.current.has('barcode') || touched.current.has('name') ? null : found;
    const later = {
      ...(barcode && free('barcode') ? { barcode } : {}),
      ...(free('name') ? { name: product?.name || parsed.productNameGuess || '' } : {}),
      ...(product?.unitsPerCarton !== undefined ? filledFrom(product) : {}),
    };
    if (later.name && !later.category) later.category = product?.category || guessCategory(later.name);
    if (product?.unitCost !== undefined) later.unitCost = product.unitCost;
    for (const key of touched.current) delete later[key];
    const counts = ['cartons', 'unitsPerCarton', 'quantity']; // they belong together
    if (counts.some((key) => !free(key))) for (const key of counts) delete later[key];
    Object.assign(later, dates.addLater(parsed));
    setValues((v) => ({ ...v, ...later }));
    if (product) setNameFrom('barcode');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pending]);

  const handleFieldChange = (key, val) => {
    touched.current.add(key);
    setValues((v) => ({ ...v, [key]: val, ...(key === 'name' && !categoryTouched && !v.category ? { category: guessCategory(val) } : {}) }));
    if (key === 'name') setNameFrom('user');
    if (key === 'category') setCategoryTouched(true);
    dates.detach(key);
  };

  const blockingError = ask ? `Answer the question first: is this ${ask.name}?` : dates.problem;

  const read = !!ocr?.lines?.length || !!ocr?.text || parsed.candidates.length > 0; // nothing to report when typed in
  const added = Number(values.quantity) || 0;
  const units = (n) => `${n.toLocaleString('en-US')} ${n === 1 ? 'unit' : 'units'}`;
  const expiry = expiryOf(values);
  const isPast = expiry && effectiveExpiryDate(expiry) < startOfDay();
  const others = plan.group?.items.filter((p) => quantityOf(p) > 0 && p !== plan.batch) || [];
  const again = lastSaved && plan.batch?.id === lastSaved.id && Date.now() - lastSaved.at < 120000;
  const notice = !values.name.trim() || ask ? null : (
    <div className={`notice ${isPast || again ? 'notice-warn' : 'notice-info'} flush`} role="status">
      {isPast && <div><strong>This date has already passed.</strong> Check the date before you accept the delivery.</div>}
      {again && <div><strong>You added {units(lastSaved.units)} to this batch a moment ago.</strong> Save only if this is another carton.</div>}
      {plan.kind === 'new-product' && <div>New product. {units(added)} will be saved.</div>}
      {plan.kind === 'merge' && <div>Same product and same expiry date: {units(quantityOf(plan.batch))} + {added.toLocaleString('en-US')} = <strong>{units(quantityOf(plan.batch) + added)}</strong> in this batch.</div>}
      {(plan.kind === 'new-batch' || plan.kind === 'fill') && (
        <div>
          New batch of {units(added)} of <strong>{plan.group.name}</strong>{expiry ? `, expires ${formatDate(expiry)}` : ''}.
          {others.length > 0 && ` Also in stock: ${others.slice(0, 3).map((p) => `${quantityOf(p)} ${expiryOf(p) ? `expiring ${formatDate(expiryOf(p))}` : 'without a date'}`).join(', ')}${others.length > 3 ? ` and ${others.length - 3} more batches` : ''}.`}
        </div>
      )}
    </div>
  );

  return (
    <div className="confirmation">
      <section className="card">
        <h3>{compact ? values.name : 'Confirm product details'}</h3>
        <p className="muted small">
          {compact ? 'Known product. Check the number of cartons and the expiry date, then save.' : 'Check every field against the product. Correct anything that is wrong, then save.'}
        </p>
        {ask && (
          <div className="notice notice-warn ask">
            <span>Is this <strong>{ask.name}</strong>, which you already have?</span>
            <button type="button" className="btn btn-primary btn-sm" onClick={() => linkTo(ask)}>Yes</button>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => { setValues((v) => ({ ...v, name: '', category: '' })); setNameFrom('user'); document.getElementById('pf-name')?.focus(); }}>No, another product</button>
          </div>
        )}
        <ProductForm
          values={values}
          top={(errors) => (
            <BarcodePicker
              value={values.barcode}
              onChange={(v) => handleFieldChange('barcode', v)}
              onLookup={lookup}
              error={errors.barcode}
              initialMessage={barcode && !pending ? (found ? `Recognised by its barcode (${found.source}).` : 'New barcode. Type the name once; it is remembered for next time.') : ''}
            >
              {!pending && !known && !ask && linkable.length > 0 && (code ? !matchProduct(products, { barcode: code, name: '' }) : !values.name) && (
                <select
                  aria-label="This barcode or pack belongs to a product you already have" value=""
                  onChange={(e) => { const g = linkable[Number(e.target.value)]; if (g) linkTo(g); }}
                >
                  <option value="">New product, or choose one you already have…</option>
                  {linkable.map((g, i) => <option key={g.items[0].id} value={i}>{g.name}</option>)}
                </select>
              )}
            </BarcodePicker>
          )}
          onChange={handleFieldChange}
          receiving
          compact={compact}
          notice={notice}
          onSubmit={(v) => onSave({ ...v, ocrText: ocr?.text || '' })}
          submitLabel={saving ? 'Saving…' : `Save ${units(added)}`}
          busy={saving}
          onCancel={onCancel}
          blockingError={blockingError}
          nameSuggestions={pending ? [] : parsed.productNameSuggestions || []}
          hints={{
            category: !categoryTouched && !found && !plan.group && values.category && values.category === guessCategory(values.name) ? 'Suggested from the name. Check it once; it is remembered.' : '',
            name: found
              ? ''
              : pending
              ? 'Still reading the product name. Check the dates in the meantime.'
              : parsed.productNameGuess
              ? (parsed.productNameSuggestions || []).length > 1
                ? 'Filled in from the largest text on the pack. Click another suggestion or edit it if wrong.'
                : 'Filled in from the largest text on the pack. Edit it if wrong.'
              : 'The product name could not be read. Please type it.',
          }}
        />
      </section>
      {read && <DetectedDates dates={dates} warnings={parsed.warnings} />}
    </div>
  );
}
