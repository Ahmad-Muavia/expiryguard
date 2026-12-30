// Facts and rules used by both the server and the browser. No storage, no network.

export const ROLES = { OPERATOR: 'Inventory Operator', SHELF: 'Shelf Staff', MANAGEMENT: 'Management' };
/** Roles somebody may ask for on the sign-up page. Only management can make another manager. */
export const SIGNUP_ROLES = ['OPERATOR', 'SHELF'];

/** What each role may do. The server checks this on every request; the browser only hides what is not allowed. */
const PERMISSIONS = {
  'stock.receive': ['OPERATOR'],
  'batch.correct': ['OPERATOR'],
  'product.edit': ['OPERATOR', 'MANAGEMENT'],
  'supplier.add': ['OPERATOR', 'MANAGEMENT'],
  'supplier.edit': ['MANAGEMENT'],
  'cost.view': ['OPERATOR', 'MANAGEMENT'],
  'stock.move': ['SHELF'],
  'sale.record': ['SHELF'],
  'sale.import': ['MANAGEMENT'],
  'sale.view': ['SHELF', 'MANAGEMENT'],
  'issue.report': ['OPERATOR', 'SHELF'],
  'issue.resolve': ['MANAGEMENT'],
  'task.view': ['SHELF', 'MANAGEMENT'],
  'task.work': ['SHELF'],
  'task.manage': ['MANAGEMENT'],
  'return.view': ['MANAGEMENT'],
  'return.settle': ['MANAGEMENT'],
  'reports.view': ['MANAGEMENT'],
  'activity.view': ['MANAGEMENT'],
  'users.manage': ['MANAGEMENT'],
  'settings.manage': ['MANAGEMENT'],
  'records.migrate': ['MANAGEMENT'],
};
export const can = (role, permission) => !!PERMISSIONS[permission]?.includes(role);

export const EXPIRY_LABELS = { SAFE: 'Safe', SOON: 'Expiring soon', CRITICAL: 'Critical', TODAY: 'Expires today', EXPIRED: 'Expired', UNKNOWN: 'Unknown' };
export const NEAR_EXPIRY = ['SOON', 'CRITICAL', 'TODAY'];
export const STOCK_LABELS = {
  IN_WAREHOUSE: 'In warehouse', ON_SHELF: 'On shelf', PARTIALLY_SOLD: 'Partially sold', SOLD_OUT: 'Sold out',
  QUARANTINED: 'Quarantined', RETURNED: 'Returned', DISPOSED: 'Disposed',
};
export const ZONE_LABELS = { WAREHOUSE: 'Warehouse', SHELF: 'Shelf', QUARANTINE: 'Quarantine' };
export const MOVEMENT_LABELS = {
  RECEIPT: 'Supplier receipt', TO_SHELF: 'Warehouse to shelf', TO_WAREHOUSE: 'Shelf to warehouse', SALE: 'Sale', CUSTOMER_RETURN: 'Customer return',
  SUPPLIER_RETURN: 'Supplier return', QUARANTINE: 'Quarantine', DISPOSAL: 'Disposal', ADJUSTMENT: 'Authorised adjustment',
};
export const ACTION_LABELS = {
  NONE: 'No action required', MONITOR: 'Monitor', PLACE: 'Place on shelf', ROTATE: 'Rotate stock', DISCOUNT: 'Discount', RETURN: 'Return to supplier',
  REDUCE: 'Order less next time', QUARANTINE: 'Move to quarantine', DISPOSE: 'Dispose and write off', VERIFY: 'Check the date',
};
export const TASK_LABELS = {
  PENDING: 'Pending', AWAITING_APPROVAL: 'Awaiting approval', APPROVED: 'Approved', REJECTED: 'Rejected', IN_PROGRESS: 'In progress',
  COMPLETED: 'Completed', OVERDUE: 'Overdue', CANCELLED: 'Cancelled',
};
export const OPEN_TASKS = ['PENDING', 'AWAITING_APPROVAL', 'APPROVED', 'IN_PROGRESS'];

/** First expired, first out. The same expiry date: received first; no date: last. */
export const byFefo = (a, b) =>
  (a.expiryDate || '9999').localeCompare(b.expiryDate || '9999') || a.receivedDate.localeCompare(b.receivedDate) || a.id - b.id;

/** May units of this batch be sold today? */
export const isSellable = (batch, settings) =>
  !['EXPIRED'].includes(batch.expiryStatus) && batch.dateVerified && (batch.expiryStatus !== 'TODAY' || settings.sellOnExpiryDay);

export const discounted = (price, percent) => Math.round(price * (100 - (percent || 0))) / 100;

const MIN_HISTORY = 7; // one good day of a new product is not its daily rate

/** Units sold per day, and how far to trust it. */
export function salesRate(sold, daysKnown, windowDays) {
  const days = Math.min(windowDays, Math.max(MIN_HISTORY, daysKnown));
  const confidence = daysKnown < 14 || sold < 5 ? 'LOW' : daysKnown < 28 || sold < 20 ? 'MEDIUM' : 'HIGH';
  return { perDay: Math.max(0, sold) / days, days, confidence };
}

/**
 * How many units of each batch will probably sell before it expires. Batches of one product share the
 * same customers: what an earlier batch is expected to sell is not counted again for the next one.
 * batches: sellable batches of one product. Returns Map id -> { expected, unsold }.
 */
export function forecast(batches, perDay, settings) {
  const result = new Map();
  let taken = 0;
  for (const b of [...batches].sort(byFefo)) {
    const units = b.warehouse + b.shelf;
    if (b.daysLeft === null) {
      result.set(b.id, { expected: 0, unsold: 0 }); // without a date there is nothing to expire
      continue;
    }
    const days = Math.max(0, b.daysLeft + (settings.sellOnExpiryDay ? 1 : 0));
    const expected = Math.min(units, Math.floor(Math.max(0, perDay * days - taken) + 1e-9));
    taken += expected;
    result.set(b.id, { expected, unsold: units - expected });
  }
  return result;
}

const plural = (n, word) => `${n.toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`;
const lasting = (b) => (b.daysLeft === 0 ? 'Expires today' : `Expires in ${plural(b.daysLeft, 'day')}`);

/**
 * The rules. For one product: what should happen with each of its batches, and why.
 * batches: [{ id, code, warehouse, shelf, quarantined, daysLeft, expiryStatus, dateVerified, expiryDate, receivedDate,
 *   discount, everOnShelf, supplier: { name, acceptsReturns, acceptsExpired, returnNoticeDays, creditPercent } | null }]
 * rate: from salesRate. Returns [{ id, action, reason, confidence, expected, unsold, tasks: [{ action, reason, quantity, priority, discountPercent }] }]
 */
export function recommend(batches, rate, settings) {
  const live = batches.filter((b) => isSellable(b, settings) && b.warehouse + b.shelf > 0);
  const outlook = forecast(live, rate.perDay, settings);
  const sorted = [...live].sort(byFefo);
  const shelfUnits = live.reduce((s, b) => s + b.shelf, 0);

  return batches.map((b) => {
    const units = b.warehouse + b.shelf;
    const { expected, unsold } = outlook.get(b.id) || { expected: 0, unsold: 0 };
    const tasks = [];
    const answer = (action, reason) => ({ id: b.id, action, reason, confidence: rate.confidence, expected, unsold, tasks });
    const takesBack = (expired) => b.supplier?.acceptsReturns && b.supplier.creditPercent > 0
      && (expired ? b.supplier.acceptsExpired : b.daysLeft >= b.supplier.returnNoticeDays);

    if (!b.dateVerified) return answer('VERIFY', 'The expiry date has not been checked by a person. The batch stays in the warehouse until it is.');

    const outOfSale = !isSellable(b, settings);
    if (outOfSale && units > 0) {
      const reason = b.expiryStatus === 'TODAY'
        ? `Expires today, and the store does not sell on the expiry day. ${plural(units, 'unit')} must leave the shelf and warehouse.`
        : `Expired ${plural(-b.daysLeft, 'day')} ago. ${plural(units, 'unit')} must leave the shelf and warehouse.`;
      tasks.push({ action: 'QUARANTINE', reason, quantity: units, priority: 'HIGH' });
      return answer('QUARANTINE', reason);
    }
    if (outOfSale && b.quarantined > 0) {
      if (takesBack(true)) {
        const reason = `${plural(b.quarantined, 'expired unit')} in quarantine. ${b.supplier.name} takes back expired stock and credits ${b.supplier.creditPercent}% of the cost.`;
        tasks.push({ action: 'RETURN', reason, quantity: b.quarantined, priority: 'MEDIUM' });
        return answer('RETURN', reason);
      }
      const reason = `${plural(b.quarantined, 'expired unit')} in quarantine${b.supplier ? `; ${b.supplier.name} does not take back expired stock` : ''}. Dispose of them and write off the cost.`;
      tasks.push({ action: 'DISPOSE', reason, quantity: b.quarantined, priority: 'MEDIUM' });
      return answer('DISPOSE', reason);
    }
    if (b.quarantined > 0) {
      const reason = `${plural(b.quarantined, 'damaged or unsafe unit')} in quarantine. Dispose of them and write off the cost.`;
      tasks.push({ action: 'DISPOSE', reason, quantity: b.quarantined, priority: 'LOW' });
      if (!units) return answer('DISPOSE', reason);
    }

    // Work on the shop floor: earlier batches go to the shelf first.
    const laterOnShelf = sorted.slice(sorted.indexOf(b) + 1).find((x) => x.shelf > 0 && x.expiryDate !== b.expiryDate);
    const earlierOnShelf = sorted.slice(0, sorted.indexOf(b)).find((x) => x.shelf > 0);
    let floor = null;
    if (b.warehouse > 0 && b.shelf === 0 && laterOnShelf) {
      floor = { action: 'ROTATE', quantity: b.warehouse, priority: b.expiryStatus === 'SAFE' ? 'MEDIUM' : 'HIGH', reason: `${b.code} expires before ${laterOnShelf.code}, which is already on the shelf. Put ${b.code} in front (first expired, first out).` };
    } else if (b.warehouse > 0 && b.shelf === 0 && (!b.everOnShelf || (shelfUnits === 0 && sorted.find((x) => x.warehouse > 0) === b))) {
      floor = {
        action: 'PLACE', quantity: b.warehouse, priority: shelfUnits === 0 ? 'HIGH' : 'LOW',
        reason: earlierOnShelf ? `New stock. ${earlierOnShelf.code} expires earlier, so place ${b.code} behind it.`
          : shelfUnits === 0 ? 'This product is not on the shelf, and the warehouse has stock.' : 'New stock is waiting in the warehouse.',
      };
    }

    const doubt = rate.confidence === 'LOW' ? ' Low confidence: there is little sales history.' : '';
    const sales = rate.perDay < 0.05 ? `Hardly any were sold so far, so all ${units.toLocaleString('en-US')} may be left.${doubt}`
      : `About ${plural(expected, 'unit')} of ${units.toLocaleString('en-US')} will sell in time at ${rate.perDay.toFixed(1)} a day, so ${unsold.toLocaleString('en-US')} may be left.${doubt}`;
    if (NEAR_EXPIRY.includes(b.expiryStatus) && unsold > 0) {
      if (takesBack(false) && b.supplier.creditPercent >= 50) {
        const left = b.daysLeft - b.supplier.returnNoticeDays;
        const reason = `${lasting(b)}. ${sales} ${b.supplier.name} credits ${b.supplier.creditPercent}% of the cost if it is sent back ${left ? `within ${plural(left, 'day')}` : 'today'}.`;
        tasks.push({ action: 'RETURN', reason, quantity: unsold, priority: left <= 3 ? 'HIGH' : 'MEDIUM' });
        if (floor?.action === 'ROTATE' || (floor && shelfUnits === 0)) tasks.push(floor);
        return answer('RETURN', reason);
      }
      if (floor) tasks.push(floor);
      // A lower price on the whole batch would cost more than the few units it saves.
      if (unsold < units * 0.1) return answer(floor?.action || 'MONITOR', floor?.reason || `${lasting(b)}. ${sales} Too few for a discount.`);
      const wanted = b.expiryStatus === 'SOON' ? settings.soonDiscount : settings.criticalDiscount;
      if ((b.discount || 0) < wanted) {
        const reason = `${lasting(b)}. ${sales} ${b.discount ? `Raise the discount from ${b.discount}% to ${wanted}%.` : `A ${wanted}% discount can sell more of them.`}`;
        tasks.push({ action: 'DISCOUNT', reason, quantity: units, priority: b.expiryStatus === 'SOON' ? 'MEDIUM' : 'HIGH', discountPercent: wanted });
        return answer('DISCOUNT', reason);
      }
      return answer('MONITOR', `${lasting(b)}, already ${b.discount}% off. ${sales}`);
    }
    if (floor) tasks.push(floor);
    if (floor) return answer(floor.action, floor.reason);
    if (NEAR_EXPIRY.includes(b.expiryStatus)) return answer('MONITOR', `${lasting(b)}. ${units === 1 ? 'The last unit' : `All ${units.toLocaleString('en-US')} units`} should sell in time at ${rate.perDay.toFixed(1)} a day.${doubt}`);
    if (b.daysLeft === null) return answer('NONE', 'This product has no expiry date.');
    if (unsold > units * 0.2 && rate.confidence !== 'LOW') return answer('REDUCE', `${sales} Order less of this product until the stock is down.`);
    return answer('NONE', unsold > 0 && rate.confidence === 'LOW' ? `${lasting(b)}. Not enough sales yet for an estimate.` : `${lasting(b)}. Sales are fast enough.`);
  });
}
