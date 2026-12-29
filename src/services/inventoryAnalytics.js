// Dashboard numbers, recommendations and CSV export. Plain rules on saved data, no prediction.
import { withExpiryInfo } from './reminderService.js';
import { STATUS, STATUS_LABELS } from '../utils/dateUtils.js';
import { inStock, quantityOf } from '../utils/stock.js';

export const RISK_DAYS = 30;

/** Every batch in stock falls in exactly one of these, so they add up to the total. */
export const BUCKETS = [
  { key: 'expired', label: 'Expired', min: -Infinity, max: -1 },
  { key: 'week', label: 'Due within 7 days', min: 0, max: 7 },
  { key: 'month', label: 'Due in 8 to 30 days', min: 8, max: RISK_DAYS },
  { key: 'later', label: 'More than 30 days', min: RISK_DAYS + 1, max: Infinity },
  { key: 'nodate', label: 'No expiry date', noDate: true },
];

/** Quantity x unit cost, or null when the cost is not known (never counted as zero). */
export function stockCost(p) {
  return p.unitCost === null || p.unitCost === undefined || p.unitCost === '' ? null : quantityOf(p) * Number(p.unitCost);
}

export const formatMoney = (n) => `Rs. ${Math.round(n).toLocaleString('en-US')}`;
export const categoryOf = (p) => p.category || 'No category';

export function recommend(info) {
  const d = info.daysRemaining;
  if (d === null) return 'Check the expiry date';
  if (d < 0) return 'Remove from shelf';
  if (d === 0) return 'Sell or remove today';
  if (d <= 7) return 'Move to front, mark down';
  if (d <= 15) return 'Plan a promotion';
  if (d <= RISK_DAYS) return 'Monitor';
  return 'No action needed';
}

/** range: { min, max } in days from today, or { noDate: true }. No range means everything. */
const inRange = (range) => (p) => {
  const d = p.info.daysRemaining;
  if (!range) return true;
  return range.noDate ? d === null : d !== null && d >= range.min && d <= range.max;
};
const total = (list, f) => list.reduce((s, p) => s + (f(p) || 0), 0);
/** First expired, first out: soonest date first, products without a date last. */
const byExpiry = (a, b) => (a.info.daysRemaining ?? Infinity) - (b.info.daysRemaining ?? Infinity) || a.name.localeCompare(b.name);

const sums = (list) => ({ batches: list.length, units: total(list, quantityOf), cost: total(list, stockCost) });
const NEEDS_ATTENTION = { min: -Infinity, max: RISK_DAYS };

/**
 * Everything the dashboard shows for the chosen filters. The parts are linked: the time split ignores
 * the chosen time range and the category list ignores the chosen category, so both stay usable as filters.
 */
export function analyze(products, { category = null, range = null, search = '', noCost = false } = {}, today = new Date()) {
  const q = search.trim().toLowerCase();
  const stock = withExpiryInfo(products.filter(inStock), today);
  const found = stock.filter(
    (p) => (!noCost || stockCost(p) === null) && (!q || [p.name, p.batchNo, p.barcode, p.category].some((x) => (x || '').toLowerCase().includes(q)))
  );
  const scope = found.filter((p) => !category || categoryOf(p) === category);
  const marked = inRange(range || NEEDS_ATTENTION);

  const byCategory = new Map();
  for (const p of found) byCategory.set(categoryOf(p), [...(byCategory.get(categoryOf(p)) || []), p]);

  return {
    hasCost: stock.some((p) => stockCost(p) !== null),
    stock: sums(stock),
    missingCost: stock.filter((p) => stockCost(p) === null).length,
    buckets: BUCKETS.map((b) => ({ ...b, ...sums(scope.filter(inRange(b))) })),
    categories: [...byCategory]
      .map(([name, list]) => ({ name, all: sums(list), marked: sums(list.filter(marked)) }))
      .sort((a, b) => b.all.cost - a.all.cost || b.all.units - a.all.units || a.name.localeCompare(b.name)),
    scope,
    rows: scope.filter(inRange(range)).sort(byExpiry),
  };
}

/** Stock by expiry date from today on: `count` steps of `step` days. rows need `info`. */
export function timeline(rows, { step = 1, count = RISK_DAYS + 1 } = {}) {
  return Array.from({ length: count }, (_, i) => {
    const min = i * step;
    const max = min + step - 1;
    const products = rows.filter(inRange({ min, max })).sort(byExpiry);
    return { min, max, products, ...sums(products) };
  });
}

const SORT_VALUE = {
  name: (p) => p.name.toLowerCase(),
  batch: (p) => p.batchNo || null,
  category: (p) => p.category || null,
  expiry: (p) => p.info.daysRemaining,
  quantity: quantityOf,
  cost: stockCost,
};

/** Sorted copy. Missing values stay last in both directions. */
export function sortRows(rows, key, descending = false) {
  const value = SORT_VALUE[key];
  return [...rows].sort((a, b) => {
    const x = value(a);
    const y = value(b);
    if (x === null || y === null) return (x === null) - (y === null) || byExpiry(a, b);
    const order = typeof x === 'string' ? x.localeCompare(y, undefined, { numeric: true }) : x - y;
    return (descending ? -order : order) || byExpiry(a, b);
  });
}

function csvCell(v) {
  let s = v === null || v === undefined ? '' : String(v);
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`; // a product name must not run as an Excel formula
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** rows: products with `info`. Starts with a BOM so Excel shows Urdu names correctly. */
export function toCsv(rows) {
  const head = ['Product', 'Batch', 'Barcode', 'Category', 'Quantity', 'Unit cost', 'Stock cost', 'Manufactured', 'Expiry', 'Days remaining', 'Status', 'Suggested action'];
  const lines = rows.map((p) => [
    p.name, p.batchNo, p.barcode, p.category, quantityOf(p), p.unitCost, stockCost(p), p.mfgDate,
    p.expiryDate || p.bestBeforeDate, p.info.daysRemaining, STATUS_LABELS[p.info.status], recommend(p.info),
  ]);
  return `\uFEFF${[head, ...lines].map((l) => l.map(csvCell).join(',')).join('\r\n')}\r\n`;
}

/** Top of the axis: 1, 2 or 5 times a power of ten, in at most 4 steps. */
export function axisTicks(max) {
  const raw = Math.max(max, 1) / 3;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = Math.max(1, [1, 2, 5, 10].find((m) => m * power >= raw) * power);
  return Array.from({ length: Math.ceil(Math.max(max, 1) / step) + 1 }, (_, i) => i * step);
}
