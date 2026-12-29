// What to reorder, what sells slowly and what will probably expire unsold, per product and category.
// Simple estimates from recorded sales; no prediction of seasons or offers.
import { daysBetween, getExpiryInfo } from '../utils/dateUtils.js';
import { quantityOf } from '../utils/stock.js';
import { expiryOf, groupProducts, sellable } from './catalogue.js';

export const SALES_DAYS = 30;
export const SLOW_DAYS = 90;
const SOON_DAYS = 3;
const MIN_DAYS = 7; // a product added yesterday has no reliable daily rate

export const STATE_LABELS = {
  order: 'Order now', soon: 'Order soon', waste: 'Will expire unsold', slow: 'Selling slowly', ok: 'Enough', nosales: 'No sales recorded', none: 'No stock or sales',
};
const URGENCY = Object.keys(STATE_LABELS);

/** Units likely to be left when their batch expires, if sales go on at this rate, oldest batch first. */
function likelyLeft(batches, perDay, today) {
  let sold = 0;
  let left = 0;
  for (const p of batches) {
    const days = getExpiryInfo(expiryOf(p), today).daysRemaining;
    if (days === null) continue; // sorted last, and cannot be judged; below: a batch can still be sold on its last day
    const sells = Math.min(quantityOf(p), Math.max(0, perDay * (days + 1) - sold));
    sold += sells;
    left += quantityOf(p) - sells;
  }
  return Math.round(left);
}

export function analyzeSales(products, actions, { leadDays = 3 } = {}, today = new Date()) {
  const sales = new Map(); // batch id -> { recent, first }
  for (const a of actions) {
    if (a.type !== 'sold') continue;
    const age = daysBetween(new Date(a.createdAt), today);
    const s = sales.get(a.productId) || { recent: 0, oldest: 0 };
    if (age < SALES_DAYS) s.recent += a.quantity;
    s.oldest = Math.max(s.oldest, age);
    sales.set(a.productId, s);
  }

  const rows = groupProducts(products).map((g) => {
    const batches = sellable(g.items, today);
    const stock = batches.reduce((s, p) => s + quantityOf(p), 0);
    const mine = g.items.map((p) => sales.get(p.id)).filter(Boolean);
    const sold = mine.reduce((s, x) => s + x.recent, 0);
    const known = Math.max(...mine.map((x) => x.oldest), ...g.items.map((p) => (p.scanDate ? daysBetween(new Date(p.scanDate), today) : 0)), 0) + 1;
    const perDay = sold / Math.min(SALES_DAYS, Math.max(MIN_DAYS, known));
    const lasts = perDay ? stock / perDay : null;
    const left = perDay ? likelyLeft(batches, perDay, today) : 0;
    let state = 'ok';
    if (!perDay) state = stock ? 'nosales' : 'none';
    else if (lasts <= leadDays) state = 'order';
    else if (lasts <= leadDays + SOON_DAYS) state = 'soon';
    else if (left > 0) state = 'waste';
    else if (lasts > SLOW_DAYS) state = 'slow';
    return {
      id: (batches[0] || g.items[0]).id, name: g.name, category: g.category || 'No category', sold, stock, perDay, lasts, left, state,
      leftCost: g.unitCost === '' ? null : left * Number(g.unitCost),
      orderWithin: state === 'soon' ? Math.max(1, Math.floor(lasts - leadDays)) : null,
    };
  }).sort((a, b) => URGENCY.indexOf(a.state) - URGENCY.indexOf(b.state) || (b.leftCost || 0) - (a.leftCost || 0) || (a.lasts ?? Infinity) - (b.lasts ?? Infinity) || a.name.localeCompare(b.name));

  const byCategory = new Map();
  for (const r of rows) byCategory.set(r.category, [...(byCategory.get(r.category) || []), r]);
  const categories = [...byCategory].map(([name, list]) => {
    const sum = (f) => list.reduce((s, r) => s + (f(r) || 0), 0);
    const perDay = sum((r) => r.perDay);
    const count = (...states) => list.filter((r) => states.includes(r.state)).length;
    return {
      name, products: list.length, sold: sum((r) => r.sold), stock: sum((r) => r.stock), perDay,
      lasts: perDay ? sum((r) => r.stock) / perDay : null, toOrder: count('order', 'soon'), waste: count('waste'), slow: count('slow'),
      left: sum((r) => (r.state === 'waste' ? r.left : 0)), leftCost: sum((r) => (r.state === 'waste' ? r.leftCost : 0)),
    };
  }).sort((a, b) => b.sold - a.sold || b.stock - a.stock || a.name.localeCompare(b.name));
  return { rows, categories, hasSales: rows.some((r) => r.sold > 0) };
}
