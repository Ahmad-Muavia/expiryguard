import { getPrecision, startDateOf, effectiveExpiryDate } from './dateUtils.js';

const MIN_YEAR = 1990;
const MAX_YEAR = 2100;

/** Validate a single date string. Returns an error message or null. Empty is allowed. */
export function validateDateValue(value, label) {
  if (!value) return null;
  const p = getPrecision(value);
  if (!p) return `${label}: use the format YYYY-MM-DD, or YYYY-MM for month-only dates.`;
  const [y, m, d] = value.split('-').map(Number);
  if (y < MIN_YEAR || y > MAX_YEAR) return `${label}: year must be between ${MIN_YEAR} and ${MAX_YEAR}.`;
  if (m < 1 || m > 12) return `${label}: month must be between 01 and 12.`;
  if (p === 'day') {
    const dt = new Date(y, m - 1, d);
    if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) {
      return `${label}: ${value} is not a real calendar date.`;
    }
  }
  return null;
}

/**
 * Validate the whole product form.
 * Returns { errors: {field: msg}, warnings: [msg] }.
 */
export function validateProduct(p) {
  const errors = {};
  const warnings = [];

  if (!p.name || !p.name.trim()) errors.name = 'Product name is required.';
  else if (p.name.trim().length > 120) errors.name = 'Product name is too long (max 120 characters).';

  if (p.quantity !== undefined) {
    const q = p.quantity === '' ? NaN : Number(p.quantity);
    if (!Number.isInteger(q) || q < 0 || q > 1000000) errors.quantity = 'Quantity must be a whole number from 0 to 1,000,000.';
  }
  if (p.unitCost !== undefined && p.unitCost !== null && p.unitCost !== '') {
    const c = Number(p.unitCost);
    if (!(c >= 0 && c <= 10000000)) errors.unitCost = 'Unit cost must be a number from 0 to 10,000,000.';
  }
  if (p.barcode && !/^[0-9A-Za-z .-]{1,32}$/.test(p.barcode)) errors.barcode = 'Barcode: use up to 32 digits or letters.';
  if (p.cartonBarcode && !/^[0-9A-Za-z .-]{1,32}$/.test(p.cartonBarcode)) errors.cartonBarcode = 'Carton barcode: use up to 32 digits or letters.';
  if (p.unitsPerCarton !== undefined && p.unitsPerCarton !== null && p.unitsPerCarton !== '') {
    const n = Number(p.unitsPerCarton);
    if (!Number.isInteger(n) || n < 1 || n > 10000) errors.unitsPerCarton = 'Units per carton must be a whole number from 1 to 10,000.';
  }
  if (p.batchNo && String(p.batchNo).length > 40) errors.batchNo = 'Batch number is too long (max 40 characters).';
  if (p.category && String(p.category).length > 40) errors.category = 'Category is too long (max 40 characters).';

  const mfgErr = validateDateValue(p.mfgDate, 'Manufacturing date');
  const expErr = validateDateValue(p.expiryDate, 'Expiry date');
  const bbErr = validateDateValue(p.bestBeforeDate, 'Best before date');
  if (mfgErr) errors.mfgDate = mfgErr;
  if (expErr) errors.expiryDate = expErr;
  if (bbErr) errors.bestBeforeDate = bbErr;

  if (!mfgErr && p.mfgDate) {
    const mfgStart = startDateOf(p.mfgDate);
    if (mfgStart > new Date()) warnings.push('The manufacturing date is in the future. Please double-check it.');
    if (!expErr && p.expiryDate && effectiveExpiryDate(p.expiryDate) < mfgStart) {
      errors.expiryDate = 'The expiry date cannot be before the manufacturing date.';
    }
    if (!bbErr && p.bestBeforeDate && effectiveExpiryDate(p.bestBeforeDate) < mfgStart) {
      errors.bestBeforeDate = 'The best before date cannot be before the manufacturing date.';
    }
  }

  if (!p.expiryDate) {
    warnings.push(
      p.bestBeforeDate
        ? 'No expiry date was entered. The status will use the best before date.'
        : 'No expiry date was entered. The product will be saved with status "Unknown".'
    );
  }

  return { errors, warnings };
}
