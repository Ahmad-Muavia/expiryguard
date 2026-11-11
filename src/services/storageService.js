// localStorage persistence for product records.
import { getExpiryInfo } from '../utils/dateUtils.js';

const KEY = 'expiryguard.products.v1';

/** The date used for status: expiry date, or best before date if no expiry date. */
export function statusDateOf(product) {
  return product.expiryDate || product.bestBeforeDate || '';
}

export function computeStatus(product) {
  return getExpiryInfo(statusDateOf(product)).status;
}

export function loadProducts() {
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

function persist(products) {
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

/** Create a product. Returns the saved record. */
export function addProduct(input) {
  const products = loadProducts();
  const record = {
    id: newId(),
    name: input.name.trim(),
    mfgDate: input.mfgDate || '',
    expiryDate: input.expiryDate || '',
    bestBeforeDate: input.bestBeforeDate || '',
    ocrText: input.ocrText || '',
    scanDate: new Date().toISOString(),
    updatedAt: null,
  };
  // Snapshot of status at save time (the UI always recalculates it live).
  record.expiryStatus = computeStatus(record);
  products.unshift(record);
  persist(products);
  return record;
}

export function updateProduct(id, changes) {
  const products = loadProducts();
  const idx = products.findIndex((p) => p.id === id);
  if (idx === -1) throw new Error('Product not found.');
  const updated = { ...products[idx], ...changes, name: (changes.name ?? products[idx].name).trim(), updatedAt: new Date().toISOString() };
  updated.expiryStatus = computeStatus(updated);
  products[idx] = updated;
  persist(products);
  return updated;
}

export function deleteProduct(id) {
  persist(loadProducts().filter((p) => p.id !== id));
}
