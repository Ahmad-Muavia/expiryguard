// Dashboard numbers, recommendations and CSV export. Plain rules on saved data, no prediction.
import { withExpiryInfo } from './reminderService.js';
import { STATUS, STATUS_LABELS, daysBetween } from '../utils/dateUtils.js';
import { inStock, quantityOf } from '../utils/stock.js';

export const RISK_DAYS = 30;
const TASK_DAYS = 15;

export const WINDOWS = [
  { key: 'expired', label: 'Expired', min: -Infinity, max: -1 },
  { key: 'today', label: 'Today', min: 0, max: 0 },
  { key: 'week', label: '1–7 days', min: 1, max: 7 },
  { key: 'fortnight', label: '8–15 days', min: 8, max: 15 },
  { key: 'month', label: '16–30 days', min: 16, max: RISK_DAYS },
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

const inWindow = (w) => (p) => p.info.daysRemaining !== null && p.info.daysRemaining >= w.min && p.info.daysRemaining <= w.max;
const total = (list, f) => list.reduce((s, p) => s + (f(p) || 0), 0);
/** First expired, first out: soonest date first, products without a date last. */
const byExpiry = (a, b) => (a.info.daysRemaining ?? Infinity) - (b.info.daysRemaining ?? Infinity) || a.name.localeCompare(b.name);

/** Everything the dashboard shows, for all stock or one category / expiry window. */
export function analyze(products, { category = null, windowKey = null } = {}, today = new Date()) {
  const stock = withExpiryInfo(products.filter(inStock), today);
  const measure = stock.some((p) => stockCost(p) !== null) ? 'cost' : 'units';
  const value = measure === 'cost' ? stockCost : quantityOf;
  const atRisk = (p) => p.info.daysRemaining !== null && p.info.daysRemaining >= 0 && p.info.daysRemaining <= RISK_DAYS;

  const scope = stock.filter((p) => !category || categoryOf(p) === category);
  const risk = scope.filter(atRisk);
  const expired = scope.filter((p) => p.info.status === STATUS.EXPIRED);
  const group = (list) => ({ batches: list.length, units: total(list, quantityOf), cost: total(list, stockCost) });

  const byCategory = new Map();
  for (const p of stock.filter(atRisk)) byCategory.set(categoryOf(p), (byCategory.get(categoryOf(p)) || 0) + (value(p) || 0));

  const selected = WINDOWS.find((w) => w.key === windowKey);
  return {
    measure,
    all: group(scope),
    risk: group(risk),
    expired: group(expired),
    noDate: scope.filter((p) => p.info.daysRemaining === null).length,
    noCost: scope.filter((p) => stockCost(p) === null).length,
    windows: WINDOWS.map((w) => ({ ...w, value: total(scope.filter(inWindow(w)), value) })),
    categories: [...byCategory].map(([name, v]) => ({ name, value: v })).sort((a, b) => b.value - a.value),
    rows: scope.filter(selected ? inWindow(selected) : (p) => atRisk(p) || p.info.status === STATUS.EXPIRED).sort(byExpiry),
  };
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
