// Date helpers and expiry status calculation.
// Stored dates are strings: "YYYY-MM-DD" (day precision) or "YYYY-MM" (month precision).



export const STATUS = {
  SAFE: 'safe',
  URGENT: 'urgent',
  SOON: 'soon',
  TODAY: 'today',
  EXPIRED: 'expired',
  UNKNOWN: 'unknown',
};

export const STATUS_LABELS = {
  safe: 'Safe',
  urgent: 'Urgent',
  soon: 'Expiring Soon',
  today: 'Expires Today',
  expired: 'Expired',
  unknown: 'Unknown',
};

export function getPrecision(value) {
  if (!value) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return 'day';
  if (/^\d{4}-\d{2}$/.test(value)) return 'month';
  return null;
}

/** Local midnight Date for today (or a given Date). */
export function startOfDay(d = new Date()) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

/**
 * The last day a product is usable.
 * Month-only expiry dates ("06/2027") are treated as valid until the end of that month,
 * which is the usual convention. The stored value keeps month precision.
 */
export function effectiveExpiryDate(value) {
  const p = getPrecision(value);
  if (!p) return null;
  const [y, m, d] = value.split('-').map(Number);
  if (p === 'day') return new Date(y, m - 1, d);
  return new Date(y, m, 0); // day 0 of next month = last day of this month
}

export function daysBetween(from, to) {
  const MS = 24 * 60 * 60 * 1000;
  return Math.round((startOfDay(to) - startOfDay(from)) / MS);
}

/** { status, daysRemaining, effectiveDate } calculated against today. */
export function getExpiryInfo(expiryValue, today = new Date()) {
  const eff = effectiveExpiryDate(expiryValue);
  if (!eff) return { status: STATUS.UNKNOWN, daysRemaining: null, effectiveDate: null };
  const days = daysBetween(today, eff);
  let status;
  if (days < 0) status = STATUS.EXPIRED;
  else if (days === 0) status = STATUS.TODAY;
  else if (days <= 7) status = STATUS.URGENT;
  else if (days <= 30) status = STATUS.SOON;
  else status = STATUS.SAFE;
  return { status, daysRemaining: days, effectiveDate: eff };
}

/** DD/MM/YYYY (month-only dates: MM/YYYY). */
export function formatDate(value) {
  const p = getPrecision(value);
  if (!p) return '—';
  const [y, m, d] = value.split('-');
  if (p === 'month') return `${m}/${y}`;
  return `${d}/${m}/${y}`;
}

export function formatDaysRemaining(days) {
  if (days === null || days === undefined) return '—';
  if (days === 0) return 'Today';
  if (days === 1) return '1 day';
  if (days > 1) return `${days} days`;
  if (days === -1) return 'Expired 1 day ago';
  return `Expired ${-days} days ago`;
}

export function formatDateTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

/** Comparable "start" date for MFG/EXP ordering checks. */
export function startDateOf(value) {
  const p = getPrecision(value);
  if (!p) return null;
  const [y, m, d] = value.split('-').map(Number);
  return new Date(y, m - 1, p === 'day' ? d : 1);
}
