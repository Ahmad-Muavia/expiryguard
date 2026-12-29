// Product records of the browser-only version (no server, e.g. the website on Vercel): localStorage.
// The platform keeps its records in SQL Server instead (src/platform, server).
//
// All functions are async. Products always have the same shape in the app:
//   { id, name, quantity, barcode, batchNo, category, unitCost (number or null),
//     cartonBarcode, unitsPerCarton (number or null), mfgDate, expiryDate, bestBeforeDate, ocrText, scanDate, updatedAt,
//     expiryStatus }   dates: 'YYYY-MM-DD', 'YYYY-MM' or ''
import { getExpiryInfo } from '../utils/dateUtils.js';
import { ACTION_EFFECT, quantityOf, validateAction } from '../utils/stock.js';

const KEY = 'expiryguard.products.v1';

/** The date used for status: expiry date, or best before date if no expiry date. */
export function statusDateOf(product) {
  return product.expiryDate || product.bestBeforeDate || '';
}

export function computeStatus(product) {
  return getExpiryInfo(statusDateOf(product)).status;
}

const withStatus = (p) => ({ ...p, expiryStatus: computeStatus(p) });

// ---------------------------------------------------------------------------
// Browser storage
// ---------------------------------------------------------------------------
function loadLocal() {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    const data = JSON.parse(raw);
    return Array.isArray(data) ? data : [];
  } catch (err) {
    console.error('Could not read saved products', err);
    return [];
  }
}

function persistLocal(products) {
  try {
    localStorage.setItem(KEY, JSON.stringify(products));
  } catch (err) {
    // Quota exceeded or storage disabled
    throw new Error('Could not save to browser storage. It may be full or disabled. ' + (err.message || ''));
  }
}

function newId() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
  return `p_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

const numberOrNull = (v) => ([undefined, null, ''].includes(v) ? null : Number(v));

function clean(input) {
  return {
    name: (input.name || '').trim(),
    quantity: quantityOf(input),
    barcode: (input.barcode || '').trim(),
    batchNo: (input.batchNo || '').trim(),
    category: input.category || '',
    unitCost: numberOrNull(input.unitCost),
    cartonBarcode: (input.cartonBarcode || '').trim(),
    unitsPerCarton: numberOrNull(input.unitsPerCarton),
    mfgDate: input.mfgDate || '',
    expiryDate: input.expiryDate || '',
    bestBeforeDate: input.bestBeforeDate || '',
  };
}

// ---------------------------------------------------------------------------
// Products
// ---------------------------------------------------------------------------
export async function loadProducts() {
  return loadLocal();
}

/** Create a product { name, mfgDate, expiryDate, bestBeforeDate, ocrText, ... }. Returns the saved record. */
export async function addProduct(input) {
  const base = { ...clean(input), ocrText: input.ocrText || '' };
  const record = withStatus({ id: newId(), ...base, scanDate: input.scanDate || new Date().toISOString(), updatedAt: null });
  persistLocal([record, ...loadLocal()]);
  return record;
}

export async function updateProduct(id, changes) {
  const products = loadLocal();
  const idx = products.findIndex((p) => p.id === id);
  if (idx === -1) throw new Error('Product not found.');
  products[idx] = withStatus({ ...products[idx], ...clean({ ...products[idx], ...changes }), updatedAt: new Date().toISOString() });
  persistLocal(products);
  return products[idx];
}

export async function deleteProduct(id) {
  persistLocal(loadLocal().filter((p) => p.id !== id));
  localStorage.setItem(ACTIONS_KEY, JSON.stringify(localActions().filter((a) => a.productId !== id)));
}

// ---------------------------------------------------------------------------
// Stock actions: sold, removed, returned, received, and finished tasks
// ---------------------------------------------------------------------------
const ACTIONS_KEY = 'expiryguard.actions.v1';

function localActions() {
  try {
    return JSON.parse(localStorage.getItem(ACTIONS_KEY) || '[]');
  } catch {
    return [];
  }
}

/** The website used to add sample products (batch DEMO-...) on the first visit; take them out again. */
export function removeOldSamples() {
  try {
    const flags = ['demoStock', 'demoSales', 'demoSpecialCases'].map((k) => `expiryguard.${k}.v1`);
    if (!flags.some((k) => localStorage.getItem(k))) return;
    const isSample = (p) => /^DEMO-\d{3}$/.test(p.batchNo || '');
    const products = loadLocal();
    const samples = new Set(products.filter(isSample).map((p) => p.id));
    persistLocal(products.filter((p) => !isSample(p)));
    localStorage.setItem(ACTIONS_KEY, JSON.stringify(localActions().filter((a) => !samples.has(a.productId))));
    flags.forEach((k) => localStorage.removeItem(k));
  } catch (err) {
    console.warn('Old sample products were not removed', err);
  }
}

/** Newest first: { id, productId, type, quantity, note, createdAt } */
export async function loadActions() {
  return localActions();
}

/** Change a product's quantity and record why (see ACTION_EFFECT). Returns the id of the action. */
export async function recordAction(productId, { type, quantity = 0, note = '' }) {
  const problem = validateAction({ type, quantity });
  if (problem) throw new Error(problem);
  const units = ACTION_EFFECT[type] ? Number(quantity) : 0;
  const products = loadLocal();
  const p = products.find((x) => x.id === productId);
  if (!p) throw new Error('Product not found.');
  const left = quantityOf(p) + ACTION_EFFECT[type] * units;
  if (left < 0) throw new Error('There are not that many units in stock.');
  if (units) {
    Object.assign(p, { quantity: left, updatedAt: new Date().toISOString() });
    persistLocal(products);
  }
  const action = { id: newId(), productId, type, quantity: units, note, createdAt: new Date().toISOString() };
  localStorage.setItem(ACTIONS_KEY, JSON.stringify([action, ...localActions()].slice(0, 5000)));
  return action.id;
}

/** Take back an action recorded by mistake: the quantity goes back and the action is deleted. */
export async function undoAction(id) {
  const actions = localActions();
  const action = actions.find((a) => a.id === id);
  const products = loadLocal();
  const p = products.find((x) => x.id === action?.productId);
  if (!p) throw new Error('This was already undone.');
  const quantity = quantityOf(p) - ACTION_EFFECT[action.type] * action.quantity;
  if (quantity < 0) throw new Error('Some of these units have already left the stock, so this cannot be undone.');
  Object.assign(p, { quantity, updatedAt: new Date().toISOString() });
  persistLocal(products);
  localStorage.setItem(ACTIONS_KEY, JSON.stringify(actions.filter((a) => a.id !== id)));
}
