import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import BarcodePicker from '../../components/BarcodePicker.jsx';
import DateField from '../../components/DateField.jsx';
import DetectedDates, { detectedValues, useDetectedDates } from '../../components/DetectedDates.jsx';
import { guessCategory } from '../../services/catalogue.js';
import { effectiveExpiryDate, startOfDay } from '../../utils/dateUtils.js';
import { useApi } from '../api.js';
import { day, Field, localDate, units } from '../ui.jsx';

const norm = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();
const lastDay = (value) => { const d = effectiveExpiryDate(value); return d ? localDate(d) : null; };

/** Form values of a product from the store's list, with cost, supplier and place of its newest delivery. */
function fromProduct(p, batches, isCarton) {
  const last = batches.filter((b) => b.productId === p.id).sort((a, b) => b.id - a.id)[0];
  const cartons = p.unitsPerCarton ? 1 : '';
  return {
    productId: p.id, name: p.name, brand: p.brand, category: p.category, barcode: p.barcode, cartonBarcode: p.cartonBarcode, unitsPerCarton: p.unitsPerCarton || '',
    cartons, quantity: isCarton === false && !p.unitsPerCarton ? 1 : p.unitsPerCarton || 1, unitPrice: p.sellingPrice ?? '', unitCost: last?.unitCost ?? '', supplierName: last?.supplier || '', warehouseLocation: last?.warehouseLocation || '',
  };
}

/**
 * Last step of receiving stock: check what was read, complete it, save it as a batch.
 * found: the product of the barcode ({ id, known } from the store's list, or a suggestion from the internet)
 */
export default function ReceiveForm({ parsed, ocr, pending, onSave, onCancel, saving, barcode = '', found = null, onLookup, products, lastSaved, image, errors = {} }) {
  const batchApi = useApi('batches');
  const batches = useMemo(() => batchApi.data || [], [batchApi.data]);
  const suppliers = useApi('suppliers').data || [];
  const lists = useApi('lists').data;
  const [nameFrom, setNameFrom] = useState(found ? 'barcode' : 'picture'); // picture | barcode | user
  const [values, setValues] = useState(() => {
    const name = found?.name || (pending ? '' : parsed.productNameGuess) || '';
    return {
      productId: null, name, brand: found?.brand || '', category: found?.category || guessCategory(name), barcode, cartonBarcode: '', cartons: 1, unitsPerCarton: '', quantity: 1, lotNumber: '',
      unitCost: '', unitPrice: '', supplierName: '', warehouseLocation: '', receivedDate: localDate(), noExpiry: false, checkLater: false, acceptExpired: false, usePhoto: false,
      ...(found?.known ? fromProduct(found, [], found.isCarton) : {}), ...detectedValues(parsed),
    };
  });
  const touched = useRef(new Set());
  const dates = useDetectedDates(parsed, values, setValues, touched);
  const set = (key, value) => {
    touched.current.add(key);
    dates.detach(key);
    setValues((v) => {
      const next = { ...v, [key]: value };
      if (key === 'name' && !touched.current.has('category')) next.category = guessCategory(value) || v.category;
      const total = Number(next.cartons) * Number(next.unitsPerCarton);
      if ((key === 'cartons' || key === 'unitsPerCarton') && Number.isInteger(total) && total > 0) next.quantity = total;
      return next;
    });
    if (key === 'name') setNameFrom('user');
  };

  const choose = useCallback((p, isCarton, from = 'user') => {
    setValues((v) => {
      const next = fromProduct(p, batches, isCarton);
      return { ...v, ...next, barcode: p.barcode || v.barcode };
    });
    setNameFrom(from);
  }, [batches]);

  // Cost, supplier and place of the last delivery follow once the batches are loaded.
  const filled = useRef(false);
  useEffect(() => {
    if (filled.current || !batches.length || !values.productId) return;
    filled.current = true;
    const p = products.find((x) => x.id === values.productId);
    const last = p && fromProduct(p, batches);
    if (last) setValues((v) => ({ ...v, unitCost: v.unitCost === '' ? last.unitCost : v.unitCost, supplierName: v.supplierName || last.supplierName, warehouseLocation: v.warehouseLocation || last.warehouseLocation }));
  }, [batches, values.productId, products]);

  // The dates are shown first; the name and the barcode arrive a moment later.
  const wasPending = useRef(pending);
  useEffect(() => {
    if (pending || !wasPending.current) return;
    wasPending.current = false;
    const free = (key) => !touched.current.has(key);
    const later = dates.addLater(parsed);
    if (found?.known && free('name') && free('barcode')) Object.assign(later, fromProduct(found, batches, found.isCarton));
    else {
      if (barcode && free('barcode')) later.barcode = barcode;
      if (free('name') && !values.productId) later.name = found?.name || parsed.productNameGuess || '';
      if (later.name && free('category')) later.category = found?.category || guessCategory(later.name);
      if (found?.brand && free('brand')) later.brand = found.brand;
    }
    for (const key of touched.current) delete later[key];
    setValues((v) => ({ ...v, ...later }));
    if (found) setNameFrom('barcode');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pending]);

  const lookup = useCallback(async (code) => {
    const p = await onLookup(code);
    if (p?.known) choose(p, p.isCarton, 'barcode');
    else if (p?.name) { setValues((v) => ({ ...v, name: p.name, brand: p.brand || v.brand, category: p.category || v.category })); setNameFrom('barcode'); }
    return !!p?.name;
  }, [onLookup, choose]);

  // A name read from a picture can be wrong, so a person confirms which product it is.
  const twin = !values.productId && norm(values.name) ? products.find((p) => p.isActive && norm(p.name) === norm(values.name)) : null;
  const expiry = values.expiryDate || values.bestBeforeDate;
  const expiryDay = lastDay(expiry);
  const isPast = expiry && effectiveExpiryDate(expiry) < startOfDay();
  const quantity = Number(values.quantity) || 0;
  const mine = values.productId ? batches.filter((b) => b.productId === values.productId && b.remaining > 0) : [];
  const joins = mine.find((b) => b.dateVerified && !values.checkLater && b.expiryDate === expiryDay && b.lotNumber === values.lotNumber.trim() && b.supplier === values.supplierName.trim() && b.unitCost === Number(values.unitCost) && b.unitPrice === Number(values.unitPrice));
  const again = lastSaved && joins?.id === lastSaved.id && Date.now() - lastSaved.at < 120000;
  const problem = twin ? `Answer the question first: is this ${twin.name}?` : values.checkLater ? '' : dates.problem;
  const missing = !expiry && !values.noExpiry && !values.checkLater;
  const read = !!ocr?.text || parsed.candidates.length > 0;
  const input = (key, props = {}) => ({ id: `rf-${key}`, value: values[key], onChange: (e) => set(key, e.target.value), ...props });
  const isKnown = !!values.productId;

  const submit = (e) => {
    e.preventDefault();
    if (problem || (isPast && !values.acceptExpired)) return;
    onSave({ ...values, expiryDate: values.noExpiry ? '' : values.expiryDate, bestBeforeDate: values.noExpiry ? '' : values.bestBeforeDate, ocrText: ocr?.text || '' });
  };

  return (
    <div className="confirmation">
      <form className="card product-form" onSubmit={submit} noValidate>
        <div className="form-title">
          <h2>{isKnown ? values.name : 'New product'}</h2>
          <span className="muted small">{isKnown ? [values.brand, values.category, values.barcode].filter(Boolean).join(' · ') : 'Check every field against the pack. It is registered once and recognised next time.'}</span>
          {isKnown && <button type="button" className="btn btn-link btn-sm" onClick={() => { setValues((v) => ({ ...v, productId: null, name: '', brand: '', barcode: '', cartonBarcode: '' })); setNameFrom('user'); }}>Not this product</button>}
        </div>

        {!isKnown && (
          <>
            {twin && (
              <div className="notice notice-warn ask">
                <span>Is this <strong>{twin.name}</strong>{twin.brand ? ` (${twin.brand})` : ''}, which you already have?</span>
                <button type="button" className="btn btn-primary btn-sm" onClick={() => choose(twin)}>Yes</button>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => { set('name', ''); document.getElementById('rf-name')?.focus(); }}>No, another product</button>
              </div>
            )}
            <BarcodePicker value={values.barcode} onChange={(v) => set('barcode', v)} onLookup={lookup} error={errors.barcode}
              initialMessage={barcode && !pending ? (found ? `Found by its barcode (${found.source}). Check the name.` : 'New barcode. Enter the product once; it is remembered.') : ''}>
              {products.length > 0 && (
                <select aria-label="Choose a product you already have" value="" onChange={(e) => { const p = products.find((x) => String(x.id) === e.target.value); if (p) choose(p); }}>
                  <option value="">New product, or choose one you already have…</option>
                  {products.filter((p) => p.isActive).map((p) => <option key={p.id} value={p.id}>{p.name}{p.brand ? ` · ${p.brand}` : ''}</option>)}
                </select>
              )}
            </BarcodePicker>
            <div className="field-grid">
              <Field label="Product name" id="rf-name" error={errors.name} hint={pending ? 'Still reading the name. Check the dates in the meantime.' : nameFrom === 'picture' && values.name ? 'Read from the largest text on the pack.' : ''}><input type="text" maxLength={120} {...input('name')} /></Field>
              <Field label="Brand" id="rf-brand" optional><input type="text" maxLength={60} {...input('brand')} /></Field>
              <Field label="Category" id="rf-category" error={errors.category}>
                <select {...input('category')}><option value="">Choose…</option>{[...new Set([...(lists?.categories || []).map((c) => c.name), values.category])].filter(Boolean).map((c) => <option key={c}>{c}</option>)}</select>
              </Field>
            </div>
            {!pending && (parsed.productNameSuggestions || []).length > 0 && (
              <div className="suggestions flush" role="group" aria-label="Product name suggestions">
                {parsed.productNameSuggestions.map((s) => <button key={s.text} type="button" className={`chip ${values.name === s.text ? 'chip-active' : ''}`} title={s.reason} onClick={() => set('name', s.text)}>{s.text}</button>)}
              </div>
            )}
            {image && <label className="checkbox"><input type="checkbox" checked={values.usePhoto} onChange={(e) => set('usePhoto', e.target.checked)} /> Use this photo as the product picture</label>}
          </>
        )}

        <h3 className="form-part">Dates and batch</h3>
        <div className="field-grid">
          {!values.noExpiry && <DateField id="rf-exp" label="Expiry date" value={values.expiryDate} onChange={(v) => set('expiryDate', v)} error={errors.expiryDate} />}
          {!values.noExpiry && (!values.expiryDate || values.bestBeforeDate) && <DateField id="rf-bb" label="Best before date" optional value={values.bestBeforeDate} onChange={(v) => set('bestBeforeDate', v)} hint={values.expiryDate ? 'Not used: the expiry date counts.' : 'If the pack prints this instead.'} />}
          <DateField id="rf-mfg" label="Manufacturing date" optional value={values.mfgDate} onChange={(v) => set('mfgDate', v)} error={errors.mfgDate} />
        </div>
        {(missing || values.noExpiry || values.checkLater) && (
          <div className="check-row">
            <label className="checkbox"><input type="checkbox" checked={values.checkLater} onChange={(e) => { set('checkLater', e.target.checked); set('noExpiry', false); }} /> The date cannot be read; check it later</label>
            <label className="checkbox"><input type="checkbox" checked={values.noExpiry} onChange={(e) => { set('noExpiry', e.target.checked); set('checkLater', false); }} /> This product has no expiry date</label>
          </div>
        )}
        {values.checkLater && <div className="notice notice-info flush">The batch stays in the warehouse until somebody has entered its date.</div>}
        {isPast && (
          <div className="notice notice-error flush">
            <strong>This date has already passed.</strong> Refuse the delivery, or accept it for quarantine.
            <label className="checkbox"><input type="checkbox" checked={values.acceptExpired} onChange={(e) => set('acceptExpired', e.target.checked)} /> Accept it; the units go straight to quarantine</label>
          </div>
        )}
        <div className="field-grid">
          <Field label="Batch / lot number" id="rf-lotNumber" optional hint="Printed by the manufacturer. The store's own batch code is added anyway."><input type="text" maxLength={40} {...input('lotNumber')} /></Field>
          <Field label="Received on" id="rf-receivedDate" error={errors.receivedDate}><input type="date" max={localDate()} {...input('receivedDate')} /></Field>
        </div>

        <h3 className="form-part">Quantity</h3>
        <div className="field-grid">
          <Field label="Cartons" id="rf-cartons" hint="Leave empty for single units."><input type="number" min="0" step="1" {...input('cartons')} /></Field>
          <Field label="Units per carton" id="rf-unitsPerCarton" error={errors.unitsPerCarton}><input type="number" min="1" step="1" {...input('unitsPerCarton')} /></Field>
          <Field label="Total units" id="rf-quantity" error={errors.quantity} hint={values.cartons && values.unitsPerCarton ? `${values.cartons} × ${values.unitsPerCarton} = ${values.cartons * values.unitsPerCarton}` : ''}><input type="number" min="1" step="1" {...input('quantity')} /></Field>
        </div>

        <h3 className="form-part">Purchase and storage</h3>
        <div className="field-grid">
          <Field label="Supplier" id="rf-supplierName" optional><input type="text" maxLength={100} list="rf-suppliers" {...input('supplierName')} /></Field>
          <Field label="Purchase cost per unit, Rs." id="rf-unitCost" error={errors.unitCost} hint={isKnown && mine.length ? 'From the last delivery. Check it.' : ''}><input type="number" min="0" step="any" {...input('unitCost')} /></Field>
          <Field label="Selling price per unit, Rs." id="rf-unitPrice" error={errors.unitPrice}><input type="number" min="0" step="any" {...input('unitPrice')} /></Field>
          <Field label="Place in the warehouse" id="rf-warehouseLocation" optional><input type="text" maxLength={40} list="rf-places" placeholder="e.g. Rack A3" {...input('warehouseLocation')} /></Field>
        </div>
        <datalist id="rf-suppliers">{suppliers.filter((s) => s.isActive).map((s) => <option key={s.id} value={s.name} />)}</datalist>
        <datalist id="rf-places">{(lists?.locations || []).filter((l) => l.zone === 'WAREHOUSE').map((l) => <option key={l.id} value={l.name} />)}</datalist>
        {Number(values.unitPrice) > 0 && Number(values.unitCost) > Number(values.unitPrice) && <div className="notice notice-warn flush">The cost is higher than the selling price. Check both.</div>}

        {isKnown && quantity > 0 && (
          <div className={`notice ${again ? 'notice-warn' : 'notice-info'} flush`} role="status">
            {again && <strong>You added {units(lastSaved.units)} to this batch a moment ago. Save only if this is another carton. </strong>}
            {joins ? <>Same batch as {joins.code}: {units(joins.remaining)} + {quantity} = <strong>{units(joins.remaining + quantity)}</strong>.</>
              : <>New batch of {units(quantity)}{mine.length ? `. Also in stock: ${mine.slice(0, 3).map((b) => `${b.remaining} (${b.code}, ${b.expiryDate ? day(b.expiryDate, b.expiryMonthOnly) : 'no date'})`).join(', ')}` : ''}.</>}
          </div>
        )}
        {problem && <div className="notice notice-warn flush">{problem}</div>}
        <div className="actions flush">
          <button type="button" className="btn btn-secondary" onClick={onCancel}>Cancel</button>
          <button className="btn btn-primary" disabled={saving || !!problem || (isPast && !values.acceptExpired)}>{saving ? 'Saving…' : `Register ${units(quantity)}`}</button>
        </div>
      </form>
      {read && <DetectedDates dates={dates} warnings={parsed.warnings} />}
    </div>
  );
}
