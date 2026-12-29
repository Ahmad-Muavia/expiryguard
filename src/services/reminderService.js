// Reminder tiers (30 / 15 / 7 / 1 days) calculated from saved products.
import { getExpiryInfo, STATUS } from '../utils/dateUtils.js';
import { statusDateOf } from './storageService.js';
import { inStock } from '../utils/stock.js';

export const REMINDER_TIERS = [
  { days: 30, label: '30-day reminder', range: '16–30 days left', min: 16, max: 30 },
  { days: 15, label: '15-day reminder', range: '8–15 days left', min: 8, max: 15 },
  { days: 7, label: '7-day reminder', range: '2–7 days left', min: 2, max: 7 },
  { days: 1, label: '1-day reminder', range: 'Expires tomorrow or today', min: 0, max: 1 },
];

/** Attach live expiry info to every product. */
export function withExpiryInfo(products, today = new Date()) {
  return products.map((p) => ({ ...p, info: getExpiryInfo(statusDateOf(p), today) }));
}

/** Which reminder tier a product currently falls into (or null). */
export function tierFor(daysRemaining) {
  if (daysRemaining === null || daysRemaining < 0) return null;
  return REMINDER_TIERS.find((t) => daysRemaining >= t.min && daysRemaining <= t.max) || null;
}

/** Group products into reminder tiers + expired list. */
export function groupReminders(products) {
  const enriched = withExpiryInfo(products.filter(inStock));
  const groups = REMINDER_TIERS.map((t) => ({ ...t, products: [] }));
  const expired = [];
  for (const p of enriched) {
    if (p.info.status === STATUS.EXPIRED) {
      expired.push(p);
      continue;
    }
    const tier = tierFor(p.info.daysRemaining);
    if (tier) groups.find((g) => g.days === tier.days).products.push(p);
  }
  groups.forEach((g) => g.products.sort((a, b) => a.info.daysRemaining - b.info.daysRemaining));
  expired.sort((a, b) => b.info.daysRemaining - a.info.daysRemaining);
  return { groups, expired };
}

/** Products that need attention now (expired, today, or within 30 days). */
export function getAlerts(products) {
  return withExpiryInfo(products.filter(inStock))
    .filter((p) => [STATUS.EXPIRED, STATUS.TODAY, STATUS.URGENT, STATUS.SOON].includes(p.info.status))
    .sort((a, b) => a.info.daysRemaining - b.info.daysRemaining);
}
