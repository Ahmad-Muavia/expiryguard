// Deliveries, sales over several batches, and the product list: the rules in catalogue.js, saved.
import { SHARED_FIELDS, expiryOf, groupOf, matchProduct, planReceipt } from './catalogue.js';
import { addProduct, deleteProduct, loadProducts, recordAction, undoAction, updateProduct } from './storageService.js';
import { validateProduct } from '../utils/validators.js';
import { formatDate } from '../utils/dateUtils.js';
import { CATEGORIES, quantityOf } from '../utils/stock.js';

const blank = (v) => v === undefined || v === null || v === '';
export const batchLabel = (p) => (expiryOf(p) ? `the batch expiring ${formatDate(expiryOf(p))}` : 'the batch without a date');
const units = (n) => `${n.toLocaleString('en-US')} ${n === 1 ? 'unit' : 'units'}`;

/** Give all other batches of the product the same product details. Returns how many changed. */
async function share(items, details) {
  let changed = 0;
  for (const p of items) {
    if (!Object.entries(details).some(([k, v]) => String(p[k] ?? '') !== String(v ?? ''))) continue;
    await updateProduct(p.id, { ...p, ...details });
    changed++;
  }
  return changed;
}

/**
 * Save a delivery: add to the batch with the same expiry date, or start a new batch.
 * Returns { record, message, undo }; pass `undo` to undoReceipt.
 */
export async function receiveStock(values) {
  const quantity = Number(values.quantity);
  if (!(quantity >= 1)) throw new Error('Enter at least 1 unit.');
  const { kind, group, batch } = planReceipt(await loadProducts(), values); // fresh: another tab may have changed it
  if (!group) {
    const record = await addProduct(values);
    return { record, message: `${record.name}: new product, ${units(quantity)} added.`, undo: { created: record.id } };
  }

  const details = {};
  for (const f of SHARED_FIELDS) if (f !== 'name' && !blank(values[f])) details[f] = values[f];
  await share(group.items, details); // before the units are added, so an error here can safely be tried again
  const saved = Object.fromEntries(SHARED_FIELDS.map((f) => [f, group[f]]));
  const full = { ...values, ...saved, ...details, unitCost: blank(values.unitCost) ? group.unitCost : values.unitCost };

  if (kind === 'merge') {
    const missing = {};
    for (const f of ['mfgDate', 'batchNo', 'unitCost']) if (blank(batch[f]) && !blank(full[f])) missing[f] = full[f];
    if (Object.keys(missing).length) await updateProduct(batch.id, { ...batch, ...details, ...missing });
    const actionId = await recordAction(batch.id, { type: 'received', quantity });
    return {
      record: batch, undo: { action: actionId },
      message: `${group.name}: ${units(quantity)} added to ${batchLabel(batch)}. It now has ${units(quantityOf(batch) + quantity)}.`,
    };
  }
  const total = `${units(group.units + quantity)} in total`;
  const record = kind === 'fill' ? await updateProduct(batch.id, { ...batch, ...full }) : await addProduct({ ...full, ocrText: values.ocrText });
  return {
    record, undo: kind === 'fill' ? { restore: { ...batch, ...details } } : { created: record.id },
    message: `${group.name}: new batch of ${units(quantity)}${expiryOf(full) ? `, expires ${formatDate(expiryOf(full))}` : ''}. ${total}.`,
  };
}

export async function undoReceipt({ created, action, restore }) {
  if (created) await deleteProduct(created);
  else if (action) await undoAction(action);
  else if (restore) await updateProduct(restore.id, restore);
}

/** Record a sale split over batches (see splitSale). */
export async function recordSale(parts, note = '') {
  const done = [];
  for (const { batch, units: n } of parts) {
    try {
      await recordAction(batch.id, { type: 'sold', quantity: n, note });
      done.push(`${n} from ${batchLabel(batch)}`);
    } catch (err) {
      if (!done.length) throw err;
      throw new Error(`Only part of the sale was recorded (${done.join(', ')}). ${err.message}`);
    }
  }
  return `Sold: ${done.join(', ')}.`;
}

/** Edit one batch; product details are changed on its other batches too. Returns how many of those changed. */
export async function editProduct(id, values) {
  const products = await loadProducts();
  const others = groupOf(products, { id })?.items.filter((p) => p.id !== id) || [];
  await updateProduct(id, values);
  return share(others, Object.fromEntries(SHARED_FIELDS.map((f) => [f, values[f] ?? ''])));
}

// ---------------------------------------------------------------------------
// Product list (CSV, e.g. saved from Excel)
// ---------------------------------------------------------------------------
const COLUMNS = {
  name: /^(product ?)?name$|^product$/, barcode: /^(pack ?)?barcode$/, cartonBarcode: /^carton ?(barcode|code)$/,
  category: /^category$/, unitsPerCarton: /^units ?(per|in) ?carton$|^carton ?size$/, unitCost: /^(unit ?)?(cost|price)$/,
};
export const PRODUCT_LIST_TEMPLATE = '\uFEFFName,Barcode,Carton barcode,Category,Units per carton,Unit cost\r\nSoya Sauce 300ml,8961234567890,,Grocery,20,320\r\n';

export function parseCsv(text) {
  const src = text.replace(/^\uFEFF/, '');
  const first = src.split(/\r?\n/, 1)[0];
  const sep = [',', ';', '\t'].sort((a, b) => first.split(b).length - first.split(a).length)[0];
  const rows = [[]];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (src[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
    } else if (c === '"' && !cell) quoted = true;
    else if (c === sep || c === '\n') {
      rows.at(-1).push(cell.trim());
      cell = '';
      if (c === '\n') rows.push([]);
    } else cell += c;
  }
  rows.at(-1).push(cell.trim());
  return rows.filter((r) => r.some(Boolean));
}

/** The rows of a product list: [{ name, barcode, cartonBarcode, category, unitsPerCarton, unitCost, price }], '' where missing. */
export function parseProductList(text) {
  const [head = [], ...rows] = parseCsv(text);
  const index = {};
  for (const [field, re] of Object.entries({ ...COLUMNS, brand: /^brand$/, price: /^(selling ?|unit ?)?price$/ })) index[field] = head.findIndex((h) => re.test(h.toLowerCase().replace(/[_\s]+/g, ' ')));
  if (index.name < 0) throw new Error('The first row must contain a "Name" column. Download the example to see the layout.');
  return rows.map((row) => {
    const v = Object.fromEntries(Object.entries(index).map(([f, at]) => [f, at < 0 ? '' : row[at] || '']));
    v.category = CATEGORIES.find((c) => c.toLowerCase() === v.category.toLowerCase()) || v.category;
    for (const f of ['unitCost', 'price']) v[f] = v[f].replace(/^rs\.?\s*/i, '').replace(/,/g, '');
    return v;
  });
}

/** Add products without stock, so later scans only need the date and cartons. */
export async function importProductList(text) {
  const rows = parseProductList(text);
  const products = await loadProducts();
  const result = { added: 0, known: 0, errors: [] };
  for (const [i, v] of rows.entries()) {
    if (/e\+/i.test(v.barcode + v.cartonBarcode)) {
      result.errors.push(`Row ${i + 2}: Excel shortened the barcode. Format that column as Text and save again.`);
      continue;
    }
    const problem = Object.values(validateProduct(v).errors)[0];
    if (problem) {
      result.errors.push(`Row ${i + 2}: ${problem}`);
    } else if (matchProduct(products, v)) {
      result.known++;
    } else {
      products.push(await addProduct({ ...v, quantity: 0 }));
      result.added++;
    }
  }
  return result;
}
