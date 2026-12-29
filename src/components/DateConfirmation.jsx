import { useCallback, useMemo, useState } from 'react';
import ProductForm from './ProductForm.jsx';
import { LABEL_TYPES } from '../services/dateParser.js';
import { formatDate } from '../utils/dateUtils.js';
import BarcodePicker from './BarcodePicker.jsx';

// form field <-> parser label type
const FIELD_FOR_TYPE = { mfg: 'mfgDate', exp: 'expiryDate', bb: 'bestBeforeDate' };
const FIELD_NAMES = { mfgDate: 'Manufacturing', expiryDate: 'Expiry', bestBeforeDate: 'Best before' };

const valueOf = (c) => (c && c.selected !== null ? c.interpretations[c.selected].value : '');

/**
 * Review screen after OCR: shows detected dates, lets the user resolve ambiguity,
 * assign dates to fields, edit everything, and finally save.
 * barcode / found: the barcode seen while scanning and the product it belongs to (or null)
 */
export default function DateConfirmation({ parsed, ocr, onSave, onCancel, saving, barcode = '', found = null, onLookup }) {
  const [candidates, setCandidates] = useState(() => parsed.candidates.map((c) => ({ ...c })));

  // Which candidate currently feeds each form field
  const [assigned, setAssigned] = useState(() => {
    const a = { mfgDate: null, expiryDate: null, bestBeforeDate: null };
    for (const [type, field] of Object.entries(FIELD_FOR_TYPE)) a[field] = parsed.fields[type];
    return a;
  });

  const [values, setValues] = useState(() => {
    const byId = (id) => parsed.candidates.find((c) => c.id === id);
    return {
      name: found?.name || parsed.productNameGuess || '',
      quantity: 1,
      barcode,
      batchNo: '',
      category: found?.category || '',
      unitCost: found?.unitCost ?? '',
      mfgDate: valueOf(byId(parsed.fields.mfg)),
      expiryDate: valueOf(byId(parsed.fields.exp)),
      bestBeforeDate: valueOf(byId(parsed.fields.bb)),
    };
  });

  // The barcode says exactly which product it is, so its name replaces one read from the picture.
  const lookup = useCallback(async (code) => {
    const p = await onLookup(code);
    if (p?.name) setValues((v) => ({ ...v, name: p.name, category: p.category || v.category, unitCost: v.unitCost === '' ? p.unitCost ?? '' : v.unitCost }));
    return !!p?.name;
  }, [onLookup]);

  const cById = (id) => candidates.find((c) => c.id === id);

  const handleFieldChange = (key, val) => {
    setValues((v) => ({ ...v, [key]: val }));
    if (key in assigned) setAssigned((a) => ({ ...a, [key]: null })); // manual edit detaches from OCR
  };

  const chooseInterpretation = (cid, idx) => {
    const updated = candidates.map((c) => (c.id === cid ? { ...c, selected: idx, resolvedBy: 'Chosen by you.' } : c));
    setCandidates(updated);
    const val = updated.find((c) => c.id === cid).interpretations[idx].value;
    const changes = {};
    for (const [field, id] of Object.entries(assigned)) if (id === cid) changes[field] = val;
    setValues((v) => ({ ...v, ...changes }));
  };

  const assignTo = (cid, field) => {
    setAssigned((a) => {
      const next = { ...a };
      // a candidate feeds at most one field
      for (const f of Object.keys(next)) if (next[f] === cid) next[f] = null;
      next[field] = cid;
      return next;
    });
    setValues((v) => {
      const next = { ...v, [field]: valueOf(cById(cid)) };
      for (const f of Object.keys(assigned)) if (f !== field && assigned[f] === cid) next[f] = '';
      return next;
    });
  };

  const unresolvedAssigned = Object.entries(assigned).filter(([field, id]) => {
    const c = id && cById(id);
    return c && c.selected === null && !values[field];
  });
  const blockingError = unresolvedAssigned.length
    ? `Choose the correct reading for the ambiguous ${unresolvedAssigned.map(([f]) => FIELD_NAMES[f].toLowerCase()).join(' and ')} date (see "Detected dates"), or enter it manually.`
    : '';

  const statusRows = useMemo(
    () =>
      Object.keys(FIELD_NAMES).map((field) => {
        const c = assigned[field] && cById(assigned[field]);
        const optional = field !== 'expiryDate';
        let level;
        let text;
        if (c && c.selected === null) {
          level = 'warn';
          text = `Ambiguous: "${c.raw}" could be ${c.interpretations.map((i) => i.display).join(' or ')}. Choose one below.`;
        } else if (c) {
          const conf = c.confidence !== null ? ` · OCR confidence ${c.confidence}%` : '';
          level = c.lowConfidence || c.labelAssumed || c.yearAssumed ? 'warn' : 'ok';
          text = `Detected ${formatDate(values[field])} from "${c.labelText ? c.labelText + ' ' : ''}${c.raw}"${conf}`;
          if (c.lowConfidence) text += ' (low confidence, please verify)';
          if (c.labelAssumed) text += ' · no label printed, assumed from the order of the dates';
          if (c.yearAssumed) text += ' · no year printed, year assumed';
          if (c.resolvedBy && c.ambiguous) text += `. Format: ${c.resolvedBy}`;
        } else if (values[field]) {
          level = 'info';
          text = `Entered manually: ${formatDate(values[field])}`;
        } else {
          level = optional ? 'muted' : 'error';
          text = optional ? 'Not detected (optional).' : 'Not detected. Enter it manually if the product has one.';
        }
        return { field, level, text };
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [assigned, candidates, values]
  );

  const icon = { ok: '✓', warn: '⚠', error: '✗', info: '✎', muted: '–' };

  return (
    <div className="confirmation">
      <section className="card">
        <h3>Confirm product details</h3>
        <p className="muted small">Check every field against the product. Correct anything that is wrong, then save.</p>
        <ProductForm
          values={values}
          top={(errors) => (
            <BarcodePicker
              value={values.barcode}
              onChange={(v) => handleFieldChange('barcode', v)}
              onLookup={lookup}
              error={errors.barcode}
              initialMessage={barcode ? (found ? `Recognised by its barcode (${found.source}).` : 'New barcode. Type the name once; it is remembered for next time.') : ''}
            />
          )}
          onChange={handleFieldChange}
          onSubmit={(v) => onSave({ ...v, ocrText: ocr?.text || '' })}
          submitLabel={saving ? 'Saving…' : '✔ Confirm and Save Product'}
          busy={saving}
          onCancel={onCancel}
          blockingError={blockingError}
          nameSuggestions={parsed.productNameSuggestions || []}
          hints={{
            name: found
              ? ''
              : parsed.productNameGuess
              ? (parsed.productNameSuggestions || []).length > 1
                ? 'Filled in from the largest text on the pack. Click another suggestion or edit it if wrong.'
                : 'Filled in from the largest text on the pack. Edit it if wrong.'
              : 'The product name could not be read. Please type it.',
          }}
        />
      </section>
      <section className="card">
        <h3>Date recognition status</h3>
        <ul className="status-list">
          {statusRows.map((r) => (
            <li key={r.field} className={`status-${r.level}`}>
              <span className="status-icon">{icon[r.level]}</span>
              <strong>{FIELD_NAMES[r.field]}:</strong>&nbsp;{r.text}
            </li>
          ))}
        </ul>
        {parsed.warnings.length > 0 && (
          <ul className="notice notice-warn">
            {parsed.warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        )}
      </section>

      <section className="card">
        <h3>Detected dates ({candidates.length})</h3>
        {candidates.length === 0 && <p className="muted">No dates were found in the text. Enter the dates manually below.</p>}
        <div className="candidates">
          {candidates.map((c) => {
            const usedFor = Object.entries(assigned).find(([, id]) => id === c.id)?.[0];
            return (
              <div key={c.id} className={`candidate ${c.selected === null ? 'candidate-ambiguous' : ''}`}>
                <div className="candidate-head">
                  <code>{c.raw}</code>
                  <span className={`tag${c.labelAssumed || c.yearAssumed ? ' tag-warn' : ''}`}>
                    {c.label
                      ? `${LABEL_TYPES[c.label]} (${c.labelText ? `“${c.labelText}”, ` : ''}${c.labelSource})`
                      : 'No label'}
                    {c.yearAssumed ? ' · year assumed' : ''}
                  </span>
                  {c.confidence !== null && (
                    <span className={`tag ${c.lowConfidence ? 'tag-warn' : ''}`}>conf. {c.confidence}%</span>
                  )}
                  {usedFor && <span className="tag tag-ok">Used as {FIELD_NAMES[usedFor]}</span>}
                </div>
                <div className="muted small">Line: “{c.lineText}”</div>

                {c.interpretations.length > 1 ? (
                  <fieldset className="interpretations">
                    <legend>
                      {c.dayFirstDefault
                        ? 'Read day-first (DD/MM/YYYY). Change it if this pack prints month-first:'
                        : 'This date is ambiguous. Which is correct?'}
                    </legend>
                    {c.interpretations.map((i, idx) => (
                      <label key={i.value} className="radio">
                        <input type="radio" name={`interp-${c.id}`} checked={c.selected === idx} onChange={() => chooseInterpretation(c.id, idx)} />
                        <strong>{i.display}</strong> <span className="muted">({i.format})</span>
                      </label>
                    ))}
                    {c.resolvedBy && <div className="hint">{c.resolvedBy}</div>}
                  </fieldset>
                ) : (
                  <div className="small">
                    Reads as <strong>{c.interpretations[0].display}</strong> <span className="muted">({c.interpretations[0].format})</span>
                  </div>
                )}
                {c.notes.map((n) => (
                  <div key={n} className="hint">
                    {n}
                  </div>
                ))}

                <div className="assign-row">
                  Use as:
                  {Object.entries(FIELD_NAMES).map(([field, name]) => (
                    <button key={field} type="button" className={`btn btn-sm ${usedFor === field ? 'btn-primary' : 'btn-secondary'}`} onClick={() => assignTo(c.id, field)}>
                      {name}
                    </button>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      </section>

    </div>
  );
}
