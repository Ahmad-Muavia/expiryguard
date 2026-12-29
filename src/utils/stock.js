// Stock facts shared by the browser and the local server.

/** Stock actions and how each changes the quantity. 'done' / 'reopened' are tasks in older histories. */
export const ACTION_EFFECT = { sold: -1, removed: -1, returned: -1, received: 1, done: 0, reopened: 0 };

export const ACTION_LABELS = {
  sold: 'Sold',
  removed: 'Removed (expired or damaged)',
  returned: 'Returned to supplier',
  received: 'Received more',
  done: 'Task done',
  reopened: 'Task reopened',
};

export const CATEGORIES = ['Dairy', 'Bakery', 'Beverages', 'Snacks', 'Grocery', 'Frozen', 'Medicine', 'Personal care', 'Household', 'Other'];

/** Products saved before quantities existed count as one unit. */
export const quantityOf = (p) => Number(p.quantity ?? 1);
export const inStock = (p) => quantityOf(p) > 0;

/** Returns an error message, or null if the action can be recorded. */
export function validateAction({ type, quantity }) {
  if (!Object.hasOwn(ACTION_EFFECT, type)) return 'Unknown stock action.';
  if (ACTION_EFFECT[type] === 0) return null;
  const q = Number(quantity);
  return Number.isInteger(q) && q >= 1 && q <= 1000000 ? null : 'Enter a whole number of units, 1 or more.';
}
