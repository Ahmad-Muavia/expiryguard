import { useMemo, useState } from 'react';
import { LABEL_TYPES } from '../services/dateParser.js';
import { formatDate } from '../utils/dateUtils.js';

// form field <-> parser label type
export const FIELD_FOR_TYPE = { mfg: 'mfgDate', exp: 'expiryDate', bb: 'bestBeforeDate' };
const FIELD_NAMES = { mfgDate: 'Manufacturing', expiryDate: 'Expiry', bestBeforeDate: 'Best before' };

export const valueOf = (c) => (c && c.selected !== null ? c.interpretations[c.selected].value : '');

/** The three dates the parser would fill in, as form values. */
export function detectedValues(parsed) {
  const byId = (id) => parsed.candidates.find((c) => c.id === id);
  return Object.fromEntries(Object.entries(FIELD_FOR_TYPE).map(([type, field]) => [field, valueOf(byId(parsed.fields[type]))]));
}

/**
 * Which of the dates read from a picture feeds which form field, and the choices the user makes.
 * values / setValues: the form; touched: ref with a Set of the fields the user has set
 */
export function useDetectedDates(parsed, values, setValues, touched) {
  const [candidates, setCandidates] = useState(() => parsed.candidates.map((c) => ({ ...c })));

  // Which candidate currently feeds each form field
  const [assigned, setAssigned] = useState(() => {
    const a = { mfgDate: null, expiryDate: null, bestBeforeDate: null };
    for (const [type, field] of Object.entries(FIELD_FOR_TYPE)) a[field] = parsed.fields[type];
    return a;
  });

  const cById = (id) => candidates.find((c) => c.id === id);
  const detach = (field) => field in assigned && setAssigned((a) => ({ ...a, [field]: null })); // typed by hand

  const chooseInterpretation = (cid, idx) => {
    const updated = candidates.map((c) => (c.id === cid ? { ...c, selected: idx, resolvedBy: 'Chosen by you.' } : c));
    setCandidates(updated);
    const val = updated.find((c) => c.id === cid).interpretations[idx].value;
    const changes = {};
    for (const [field, id] of Object.entries(assigned)) if (id === cid) changes[field] = val;
    setValues((v) => ({ ...v, ...changes }));
  };

  const assignTo = (cid, field) => {
    for (const f of Object.keys(assigned)) if (f === field || assigned[f] === cid) touched.current.add(f);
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
  const problem = unresolvedAssigned.length
    ? `Choose the correct reading for the ambiguous ${unresolvedAssigned.map(([f]) => FIELD_NAMES[f].toLowerCase()).join(' and ')} date (see "Detected dates"), or enter it manually.`
    : '';

  /** Dates that only a later, complete reading has. Returns the form values to add. */
  const addLater = (full) => {
    const fill = Object.entries(FIELD_FOR_TYPE).filter(([type, field]) => !touched.current.has(field) && !assigned[field] && !values[field] && full.fields[type]);
    setCandidates((list) => [...list, ...full.candidates.filter((c) => !list.some((k) => k.id === c.id)).map((c) => ({ ...c }))]);
    setAssigned((a) => ({ ...a, ...Object.fromEntries(fill.map(([type, field]) => [field, full.fields[type]])) }));
    return Object.fromEntries(fill.map(([type, field]) => [field, valueOf(full.candidates.find((c) => c.id === full.fields[type]))]));
  };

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

  return { candidates, assigned, problem, statusRows, detach, addLater, chooseInterpretation, assignTo };
}

const ICON = { ok: '✓', warn: '⚠', error: '✗', info: '✎', muted: '–' };

/** What was read, how sure it is, and buttons to use a date for another field. */
export default function DetectedDates({ dates, warnings }) {
  const { candidates, assigned, statusRows, chooseInterpretation, assignTo } = dates;
  return (
    <>
      <section className="card">
        <h3>Date recognition status</h3>
        <ul className="status-list">
          {statusRows.map((r) => (
            <li key={r.field} className={`status-${r.level}`}>
              <span className="status-icon">{ICON[r.level]}</span>
              <strong>{FIELD_NAMES[r.field]}:</strong>&nbsp;{r.text}
            </li>
          ))}
        </ul>
        {warnings.length > 0 && (
          <ul className="notice notice-warn">
            {warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        )}
      </section>

      <section className="card">
        <h3>Detected dates ({candidates.length})</h3>
        {candidates.length === 0 && <p className="muted">No dates were found in the text. Enter the dates manually.</p>}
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
    </>
  );
}
