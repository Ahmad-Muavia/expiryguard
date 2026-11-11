import { useEffect, useState } from 'react';
import { getPrecision } from '../utils/dateUtils.js';

/**
 * Date input that supports full dates (YYYY-MM-DD) and month-only dates (YYYY-MM).
 * Switching from "Full date" to "Month only" keeps the month; switching back
 * clears the value so a day is never invented.
 */
export default function DateField({ id, label, value, onChange, error, hint, optional = false }) {
  const [precision, setPrecision] = useState(getPrecision(value) || 'day');

  useEffect(() => {
    const p = getPrecision(value);
    if (p && p !== precision) setPrecision(p);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  const switchTo = (p) => {
    if (p === precision) return;
    setPrecision(p);
    if (!value) return;
    if (p === 'month') onChange(value.slice(0, 7));
    else onChange(''); // don't invent a day
  };

  return (
    <div className={`field ${error ? 'field-error' : ''}`}>
      <div className="field-label-row">
        <label htmlFor={id}>
          {label} {optional && <span className="muted">(optional)</span>}
        </label>
        <div className="segmented" role="group" aria-label={`${label} precision`}>
          <button type="button" className={precision === 'day' ? 'active' : ''} onClick={() => switchTo('day')}>
            Full date
          </button>
          <button type="button" className={precision === 'month' ? 'active' : ''} onClick={() => switchTo('month')}>
            Month only
          </button>
        </div>
      </div>
      <div className="date-input-row">
        <input
          id={id}
          type={precision === 'day' ? 'date' : 'month'}
          placeholder={precision === 'day' ? 'YYYY-MM-DD' : 'YYYY-MM'}
          value={value || ''}
          min="1990-01-01"
          max="2100-12-31"
          onChange={(e) => onChange(e.target.value)}
        />
        {value && (
          <button type="button" className="btn btn-link" onClick={() => onChange('')}>
            Clear
          </button>
        )}
      </div>
      {hint && <div className="hint">{hint}</div>}
      {error && <div className="error-text">{error}</div>}
    </div>
  );
}
