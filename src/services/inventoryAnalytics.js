// Dashboard numbers, recommendations and CSV export. Plain rules on saved data, no prediction.
import { withExpiryInfo } from './reminderService.js';
import { STATUS, STATUS_LABELS, daysBetween } from '../utils/dateUtils.js';
import { inStock, quantityOf } from '../utils/stock.js';

export const RISK_DAYS = 30;
const TASK_DAYS = 15;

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

/**
 * Today's tasks: expired stock, stock expiring within 15 days, and products without a date.
 * A task marked done opens again when the product reaches its next stage (e.g. promotion -> mark down).
 */
export function buildTasks(products, actions, today = new Date()) {
  const latest = new Map(); // product|stage -> newest done/reopened
  for (const a of actions) {
    if (a.type !== 'done' && a.type !== 'reopened') continue;
    const key = `${a.productId}|${a.note}`;
    if (!latest.has(key) || latest.get(key).createdAt < a.createdAt) latest.set(key, a);
  }
  return withExpiryInfo(products.filter(inStock), today)
    .filter((p) => p.info.daysRemaining === null || p.info.daysRemaining <= TASK_DAYS)
    .sort(byExpiry)
    .map((product) => {
      const action = recommend(product.info);
      return { product, action, done: latest.get(`${product.id}|${action}`)?.type === 'done' };
    });
}

/** Cost of stock recorded as removed in the last 30 days. */
export function recordedWaste(products, actions, today = new Date()) {
  const byId = new Map(products.map((p) => [p.id, p]));
  return actions
    .filter((a) => a.type === 'removed' && daysBetween(new Date(a.createdAt), today) <= 30)
    .reduce((s, a) => s + a.quantity * Number(byId.get(a.productId)?.unitCost || 0), 0);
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

/** The newest saved product with this barcode fills in the next one: the store's own catalogue. */
export function findInCatalogue(products, barcode) {
  const same = products.filter((p) => p.barcode && p.barcode === barcode);
  if (!same.length) return null;
  const p = same.reduce((a, b) => ((b.scanDate || '') > (a.scanDate || '') ? b : a));
  return { barcode, name: p.name, category: p.category || '', unitCost: p.unitCost ?? '', source: 'Your saved products' };
}
