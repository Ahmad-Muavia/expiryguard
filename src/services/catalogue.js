// Which saved batches are the same product, and what a delivery does to them. Pure rules, no storage.
//
// Every saved record is one batch. Batches belong to the same product when they share a barcode
// (of the pack or of the carton), or, if one of them has no barcode, when the names are equal.
import { getExpiryInfo } from '../utils/dateUtils.js';
import { quantityOf } from '../utils/stock.js';

/** Details that belong to the product, so all of its batches carry the same value. */
export const SHARED_FIELDS = ['name', 'category', 'barcode', 'cartonBarcode', 'unitsPerCarton'];

const blank = (v) => v === undefined || v === null || v === '';
/** The same number may be read as UPC-A (12 digits) or EAN-13 (with a leading 0). */
const normCode = (code) => { const c = String(code || '').trim().toUpperCase(); return /^\d+$/.test(c) ? c.replace(/^0+/, '') : c; };
const normName = (name) => String(name || '').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();
const codesOf = (p) => [p.barcode, p.cartonBarcode].map(normCode).filter(Boolean);
export const expiryOf = (p) => p.expiryDate || p.bestBeforeDate || '';

/** A 14-digit carton code contains the pack's own number: one digit in front, a new check digit behind. */
export function isCartonCodeOf(code, barcode) {
  const pack = String(barcode || '').padStart(13, '0');
  return /^[1-8]\d{13}$/.test(code || '') && /^\d{13}$/.test(pack) && code.slice(1, 13) === pack.slice(0, 12);
}

function matches(group, { barcode, cartonBarcode, name }) {
  const codes = codesOf({ barcode, cartonBarcode });
  if (codes.some((c) => group.codes.has(c))) return true;
  if (codes.length && group.codes.size) return false; // two different barcodes are two products
  return !!normName(name) && normName(name) === normName(group.name);
}

/** [{ name, category, barcode, cartonBarcode, unitsPerCarton, unitCost, items, units }], one per product. */
export function groupProducts(products) {
  const groups = [];
  const byCode = new Map();
  const newestFirst = [...products].sort((a, b) => (b.scanDate || '').localeCompare(a.scanDate || ''));
  const byName = new Map(); // name -> groups with it
  for (const p of [...newestFirst.filter((x) => codesOf(x).length), ...newestFirst.filter((x) => !codesOf(x).length)]) {
    const codes = codesOf(p);
    let group = codes.map((c) => byCode.get(c)).find(Boolean);
    if (!group && !codes.length) group = byName.get(normName(p.name))?.[0];
    if (!group) {
      group = { name: p.name, items: [], codes: new Set() };
      groups.push(group);
    }
    const names = byName.get(normName(p.name)) || [];
    if (!names.includes(group)) byName.set(normName(p.name), [...names, group]);
    codes.forEach((c) => { group.codes.add(c); byCode.set(c, group); });
    group.items.push(p);
  }
  for (const g of groups) {
    g.items.sort((a, b) => (b.scanDate || '').localeCompare(a.scanDate || ''));
    for (const f of ['category', 'barcode', 'cartonBarcode', 'unitsPerCarton', 'unitCost']) g[f] = g.items.find((p) => !blank(p[f]))?.[f] ?? '';
    g.units = g.items.reduce((s, p) => s + quantityOf(p), 0);
  }
  return groups;
}

export const groupOf = (products, product) => groupProducts(products).find((g) => g.items.some((p) => p.id === product.id)) || null;
export const matchProduct = (products, values) => {
  const groups = groupProducts(products);
  const codes = codesOf(values);
  return groups.find((g) => codes.some((c) => g.codes.has(c))) || groups.find((g) => matches(g, values)) || null;
};

/** The saved details of a product, ready to fill in a form. */
export function detailsOf(group, code = '') {
  const isCarton = !!code && normCode(code) !== normCode(group.barcode);
  return {
    name: group.name,
    category: group.category,
    unitCost: group.unitCost,
    unitsPerCarton: group.unitsPerCarton,
    barcode: group.barcode || code,
    cartonBarcode: group.cartonBarcode || (isCarton && group.barcode ? code : ''),
    // The pack's own code means single packs once the carton is known to have another code.
    singlePack: !!code && !isCarton && !!group.cartonBarcode,
    source: 'Your saved products',
  };
}

/** The store's own catalogue: the product with this barcode, also when it is the carton's code. */
export function findInCatalogue(products, code) {
  if (!normCode(code)) return null;
  const groups = groupProducts(products);
  const group = groups.find((g) => g.codes.has(normCode(code))) || groups.find((g) => !g.cartonBarcode && isCartonCodeOf(code, g.barcode));
  return group ? detailsOf(group, code) : null;
}

/**
 * What saving a delivery will do:
 *   new-product  nothing like it is saved yet
 *   new-batch    known product, new expiry date (the older batches keep theirs)
 *   merge        known product and expiry date: the units are added to `batch`
 *   fill         known product that never had stock (from the product list): `batch` becomes this delivery
 */
export function planReceipt(products, values) {
  const group = matchProduct(products, values);
  if (!group) return { kind: 'new-product', group: null, batch: null };
  const batchNo = (p) => String(p.batchNo || '').trim().toLowerCase();
  const empty = group.items.find((p) => quantityOf(p) === 0 && !expiryOf(p));
  const same = group.items.filter((p) =>
    p !== empty && (p.expiryDate || '') === (values.expiryDate || '') && (p.bestBeforeDate || '') === (values.bestBeforeDate || '')
    && (batchNo(p) === batchNo(values) || !batchNo(p) || !batchNo(values)));
  const batch = same.find((p) => batchNo(p) === batchNo(values)) || same[0];
  if (batch) return { kind: 'merge', group, batch };
  return empty ? { kind: 'fill', group, batch: empty } : { kind: 'new-batch', group, batch: null };
}

/** Batches a sale can take from, first expired first. Expired stock is never offered. */
export function sellable(items, today = new Date()) {
  return items
    .map((p) => ({ p, days: getExpiryInfo(expiryOf(p), today).daysRemaining }))
    .filter(({ p, days }) => quantityOf(p) > 0 && (days === null || days >= 0))
    .sort((a, b) => (a.days ?? Infinity) - (b.days ?? Infinity) || 0)
    .map(({ p }) => p);
}

/** Split a sale over batches: [{ batch, units }], or null when there is not enough stock. */
export function splitSale(batches, units) {
  const parts = [];
  let left = units;
  for (const batch of batches) {
    if (left <= 0) break;
    const take = Math.min(left, quantityOf(batch));
    parts.push({ batch, units: take });
    left -= take;
  }
  return left > 0 ? null : parts;
}

// First match wins, so "milk chocolate" is a snack and "chocolate syrup" is not a medicine.
const CATEGORY_WORDS = [
  ['Personal care', 'shampoo|soap|toothpaste|tooth ?brush|lotion|deodorant|conditioner|face ?wash|body ?wash|moisturi[sz]er|sanitary|diapers?'],
  ['Household', 'detergent|bleach|cleaner|dish ?wash|tissues?|insect|air freshener|surf'],
  ['Frozen', 'frozen|nuggets?|ice ?cream|fro[sz]en foods?'],
  ['Snacks', 'chocolates?|chips|crisps|biscuits?|cookies|candy|candies|toffees?|peanuts?|nuts|nimko|popcorn|wafers?|snacks?'],
  ['Medicine', 'tablets?|tabs|capsules?|syrup|suspension|injection|ointment|paracetamol|panadol|ibuprofen|antibiotic|\\d+ ?mg|medicines?'],
  ['Beverages', 'juices?|cola|water|soda|drinks?|nectar|squash|tea|coffee|beverages?'],
  ['Bakery', 'bread|buns?|cakes?|rusks?|pastry|pastries|croissants?|bakery'],
  ['Grocery', 'rice|flour|atta|oil|ghee|sugar|salt|spices?|masala|ketchup|sauces?|vinegar|pasta|noodles|lentils|daal|baking'],
  ['Dairy', 'milks?|yogh?urts?|cheeses?|butter|cream|lassi|dairy|dairies'],
].map(([category, words]) => [category, new RegExp(`(^|[^a-z0-9])(${words})(?![a-z])`, 'i')]);

/** A category suggested from the words of a name, or ''. A person confirms it. */
export const guessCategory = (text) => CATEGORY_WORDS.find(([, re]) => re.test(text || ''))?.[0] || '';
