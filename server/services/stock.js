// Stock: receiving, moving, selling, returning, counting. move() is the only place that changes a
// quantity, and it always writes the ledger row in the same transaction.
import { byFefo, discounted, isSellable, ZONE_LABELS } from '../../shared/platform.js';
import { validateDateValue } from '../../src/utils/validators.js';
import { AppError } from '../db.js';
import { addDays, audit, dateOf, dateText, idOf, invalid, lockStore, money, notify, oneOf, optionalId, settingsOf, stamp, text, timeText, wholeNumber } from './common.js';
import { ensureLocation, ensureSupplier, saveNewProduct } from './catalog.js';

const BATCH_COLUMNS = `BatchId, BatchCode, ProductId, ProductName, Brand, Sku, Barcode, CategoryId, Category, SupplierId, Supplier, LotNumber,
  ${dateText('MfgDate')} AS Mfg, MfgMonthOnly, ${dateText('ExpiryDate')} AS Expiry, ExpiryMonthOnly, DateKind, DateVerified, ${dateText('ReceivedDate')} AS Received,
  InitialQuantity, UnitCost, UnitPrice, WarehouseLocationId, WarehouseLocation, ShelfLocationId, ShelfLocation,
  Warehouse, Shelf, Quarantined, Remaining, DaysLeft, Discount, ExpiryStatus, StockStatus, Sold`;

export const batchFrom = (r) => ({
  id: r.BatchId, code: r.BatchCode, productId: r.ProductId, productName: r.ProductName, brand: r.Brand, sku: r.Sku, barcode: r.Barcode || '',
  categoryId: r.CategoryId, category: r.Category, supplierId: r.SupplierId, supplier: r.Supplier || '', lotNumber: r.LotNumber || '',
  mfgDate: r.Mfg, mfgMonthOnly: r.MfgMonthOnly, expiryDate: r.Expiry, expiryMonthOnly: r.ExpiryMonthOnly, dateKind: r.DateKind, dateVerified: r.DateVerified,
  receivedDate: r.Received, initial: r.InitialQuantity, unitCost: r.UnitCost, unitPrice: r.UnitPrice,
  warehouseLocationId: r.WarehouseLocationId, warehouseLocation: r.WarehouseLocation || '', shelfLocationId: r.ShelfLocationId, shelfLocation: r.ShelfLocation || '',
  warehouse: r.Warehouse, shelf: r.Shelf, quarantined: r.Quarantined, remaining: r.Remaining, sold: r.Sold,
  daysLeft: r.DaysLeft, discount: r.Discount, expiryStatus: r.ExpiryStatus, stockStatus: r.StockStatus,
});

/** where: extra condition on the columns of store.BatchesOn, with its params. */
export async function readBatches(q, storeId, day, where = '1 = 1', params = []) {
  return (await q(`SELECT ${BATCH_COLUMNS} FROM store.BatchesOn(?, ?) WHERE ${where}`, [storeId, day, ...params])).map(batchFrom);
}

export async function batchById(q, ctx, id) {
  const [batch] = await readBatches(q, ctx.storeId, dateOf(ctx.now), 'BatchId = ?', [idOf(id, 'Batch')]);
  if (!batch) throw new AppError(404, 'Batch not found.');
  return batch;
}

/** The one way a quantity changes. from / to: WAREHOUSE, SHELF, QUARANTINE or null (outside the store). */
export async function move(q, ctx, { batchId, type, from = null, to = null, quantity, receiptId = null, saleId = null, taskId = null, issueId = null, notes = '' }) {
  if (from) {
    const left = await q('UPDATE store.InventoryBalances SET Quantity = Quantity - ? OUTPUT inserted.Quantity WHERE BatchId = ? AND Zone = ? AND Quantity >= ?', [quantity, batchId, from, quantity]);
    if (!left.length) {
      const [b] = await q('SELECT Quantity FROM store.InventoryBalances WHERE BatchId = ? AND Zone = ?', [batchId, from]);
      throw new AppError(409, `Only ${b?.Quantity ?? 0} units are left in this place (${ZONE_LABELS[from].toLowerCase()}). Nothing was changed.`);
    }
  }
  if (to) {
    const rows = await q('UPDATE store.InventoryBalances SET Quantity = Quantity + ? OUTPUT inserted.Quantity WHERE BatchId = ? AND Zone = ?', [quantity, batchId, to]);
    if (!rows.length) await q('INSERT INTO store.InventoryBalances (BatchId, Zone, Quantity) VALUES (?, ?, ?)', [batchId, to, quantity]);
  }
  await q(`INSERT INTO store.StockMovements (StoreId, BatchId, Type, FromZone, ToZone, Quantity, UserId, CreatedAt, ReceiptId, SaleId, TaskId, IssueId, Notes)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  [ctx.storeId, batchId, type, from, to, quantity, ctx.userId, stamp(ctx.now), receiptId, saleId, taskId, issueId, notes]);
}

// ---------------------------------------------------------------------------
// Receiving
// ---------------------------------------------------------------------------
/** 'YYYY-MM' -> first or last day of that month. */
function sqlDate(value, monthEnd) {
  if (!value) return { date: null, monthOnly: 0 };
  if (value.length === 10) return { date: value, monthOnly: 0 };
  const [y, m] = value.split('-').map(Number);
  return { date: `${value}-${monthEnd ? String(new Date(y, m, 0).getDate()).padStart(2, '0') : '01'}`, monthOnly: 1 };
}

/** The dates of a delivery or a correction, checked. */
function datesOf(input, now) {
  const mfgDate = text(input.mfgDate, 10, 'Manufacturing date');
  const expiryDate = text(input.expiryDate, 10, 'Expiry date');
  const errors = { mfgDate: validateDateValue(mfgDate, 'Manufacturing date'), expiryDate: validateDateValue(expiryDate, 'Expiry date') };
  if (!expiryDate && !input.noExpiry && !input.checkLater) errors.expiryDate = 'Enter the expiry date, or mark that it is checked later or that the product has none.';
  invalid(errors);
  const mfg = sqlDate(mfgDate, false);
  const exp = sqlDate(expiryDate, true);
  if (mfg.date && mfg.date > dateOf(now)) invalid({ mfgDate: 'The manufacturing date cannot be in the future.' });
  if (mfg.date && exp.date && exp.date < mfg.date) invalid({ expiryDate: 'The expiry date cannot be before the manufacturing date.' });
  return { mfg, exp, kind: input.dateKind === 'BB' ? 'BB' : 'EXP', verified: input.checkLater ? 0 : 1 };
}

const same = (a, b) => (a ?? null) === (b ?? null);

/** A delivery: the product (new or known), its batch (new or known), the receipt and the stock, all or nothing. */
export async function receive(db, ctx, input) {
  const quantity = wholeNumber(input.quantity, 'Total units');
  const cartons = input.cartons ? wholeNumber(input.cartons, 'Cartons', 0, 100000) : null;
  const unitsPerCarton = input.unitsPerCarton ? wholeNumber(input.unitsPerCarton, 'Units per carton', 1, 10000) : null;
  if (cartons > 1 && !unitsPerCarton) invalid({ unitsPerCarton: 'Enter how many units are in one carton.' });
  if (cartons && unitsPerCarton && quantity > cartons * unitsPerCarton) invalid({ quantity: `${cartons} × ${unitsPerCarton} is ${cartons * unitsPerCarton} units, so there cannot be more.` });
  const { mfg, exp, kind, verified } = datesOf(input, ctx.now);
  const today = dateOf(ctx.now);
  const receivedDate = input.receivedDate || today;
  invalid({ receivedDate: validateDateValue(receivedDate, 'Received date') || (receivedDate.length !== 10 ? 'Received date: enter the full date.' : receivedDate > today ? 'The received date cannot be in the future.' : null) });
  const expired = exp.date && exp.date < today;
  if (expired && !input.acceptExpired) invalid({ expiryDate: 'This date has already passed. Refuse the delivery, or confirm that it goes straight to quarantine.' });
  const migrated = input.source === 'MIGRATION';
  const unitCost = money(input.unitCost, 'Purchase cost per unit', { required: !migrated });
  const unitPrice = money(input.unitPrice, 'Selling price per unit', { required: !migrated });
  const lot = text(input.lotNumber, 40, 'Batch number') || null;

  return db.transaction(async (q) => {
    await lockStore(q, ctx.storeId);
    let productId = optionalId(input.productId, 'Product');
    let isNew = false;
    if (productId) {
      const [p] = await q('SELECT IsActive, UnitsPerCarton, SellingPrice FROM store.Products WHERE ProductId = ? AND StoreId = ?', [productId, ctx.storeId]);
      if (!p) throw new AppError(404, 'Product not found.');
      if (!p.IsActive) throw new AppError(409, 'This product is inactive. Make it active first.');
      await q('UPDATE store.Products SET UnitsPerCarton = COALESCE(UnitsPerCarton, ?), SellingPrice = COALESCE(SellingPrice, ?) WHERE ProductId = ?', [unitsPerCarton, unitPrice, productId]);
    } else {
      productId = await saveNewProduct(q, ctx, { ...input.product, unitsPerCarton, sellingPrice: unitPrice });
      isNew = true;
    }
    const supplierId = input.supplierName ? await ensureSupplier(q, ctx, input.supplierName) : optionalId(input.supplierId, 'Supplier');
    if (supplierId && !(await q('SELECT 1 AS x FROM store.Suppliers WHERE SupplierId = ? AND StoreId = ?', [supplierId, ctx.storeId])).length) throw new AppError(404, 'Supplier not found.');
    const locationId = input.warehouseLocation ? await ensureLocation(q, ctx, 'WAREHOUSE', input.warehouseLocation) : null;

    // The same expiry date alone is not enough: another purchase price or supplier needs its own batch.
    const known = await q(`SELECT BatchId, LotNumber, ${dateText('ExpiryDate')} AS Expiry, ${dateText('MfgDate')} AS Mfg, SupplierId, UnitCost, UnitPrice, DateVerified, LegacyId FROM store.Batches WHERE ProductId = ?`, [productId]);
    const match = migrated ? null : known.find((b) => b.DateVerified && verified && !b.LegacyId && same(b.Expiry, exp.date) && same(b.LotNumber, lot) && same(b.SupplierId, supplierId)
      && same(b.UnitCost, unitCost) && same(b.UnitPrice, unitPrice) && (!mfg.date || !b.Mfg || b.Mfg === mfg.date));
    let batchId = match?.BatchId;
    if (match) {
      await q('UPDATE store.Batches SET InitialQuantity = InitialQuantity + ?, MfgDate = COALESCE(MfgDate, ?) WHERE BatchId = ?', [quantity, mfg.date, batchId]);
    } else {
      const [row] = await q(`INSERT INTO store.Batches (StoreId, ProductId, SupplierId, LotNumber, MfgDate, MfgMonthOnly, ExpiryDate, ExpiryMonthOnly, DateKind, DateVerified,
          ReceivedDate, InitialQuantity, UnitCost, UnitPrice, WarehouseLocationId, OcrText, LegacyId, CreatedBy, CreatedAt)
        OUTPUT inserted.BatchId VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [ctx.storeId, productId, supplierId, lot, mfg.date, mfg.monthOnly, exp.date, exp.monthOnly, kind, verified, receivedDate, quantity, unitCost, unitPrice,
        locationId, text(input.ocrText, 20000, 'Text read from the picture') || null, input.legacyId || null, ctx.userId, stamp(ctx.now)]);
      batchId = row.BatchId;
    }
    const [receipt] = await q(`INSERT INTO store.Receipts (StoreId, BatchId, SupplierId, Quantity, Cartons, UnitsPerCarton, UnitCost, ReceivedDate, Source, UserId, CreatedAt)
      OUTPUT inserted.ReceiptId VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [ctx.storeId, batchId, supplierId, quantity, cartons, unitsPerCarton, unitCost, receivedDate, migrated ? 'MIGRATION' : input.source === 'SCAN' ? 'SCAN' : 'MANUAL', ctx.userId, stamp(ctx.now)]);
    await move(q, ctx, { batchId, type: 'RECEIPT', to: expired ? 'QUARANTINE' : 'WAREHOUSE', quantity, receiptId: receipt.ReceiptId, notes: migrated ? 'Migrated from the previous version' : '' });

    const batch = await batchById(q, ctx, batchId);
    await audit(q, ctx, 'stock.receive', 'batch', batchId, `${batch.code} ${batch.productName}: ${quantity} units received${isNew ? ' (new product)' : ''}${match ? ' into the existing batch' : ''}`);
    if (!migrated) {
      await notify(q, ctx, { role: 'OPERATOR' }, { kind: 'RECEIPT', title: 'Stock registered', body: `${batch.code} ${batch.productName}: ${quantity} units.`, link: `batches/${batchId}`, key: `receipt:${receipt.ReceiptId}` });
      if (!verified) await notify(q, ctx, { role: 'OPERATOR' }, { kind: 'VERIFY', title: 'Expiry date to be checked', body: `${batch.code} ${batch.productName} stays in the warehouse until its date is checked.`, link: `batches/${batchId}`, key: `verify:${batchId}` });
    }
    return { batchId, code: batch.code, productId, productName: batch.productName, newProduct: isNew, merged: !!match, quantity, remaining: batch.remaining };
  });
}

/** Correct what was entered at the delivery. The quantity only while nothing has left the warehouse. */
export async function correctBatch(db, ctx, id, input) {
  const { mfg, exp, kind, verified } = datesOf(input, ctx.now);
  const unitCost = money(input.unitCost, 'Purchase cost per unit', { required: true });
  const unitPrice = money(input.unitPrice, 'Selling price per unit', { required: true });
  const lot = text(input.lotNumber, 40, 'Batch number') || null;
  return db.transaction(async (q) => {
    await lockStore(q, ctx.storeId);
    const old = await batchById(q, ctx, id);
    const supplierId = input.supplierName ? await ensureSupplier(q, ctx, input.supplierName) : optionalId(input.supplierId, 'Supplier');
    const locationId = input.warehouseLocation ? await ensureLocation(q, ctx, 'WAREHOUSE', input.warehouseLocation) : null;
    if (old.unitCost !== null && old.unitCost !== unitCost && (await q('SELECT TOP 1 1 AS x FROM store.FinancialRecords WHERE BatchId = ? UNION ALL SELECT TOP 1 1 FROM store.SaleItems WHERE BatchId = ? UNION ALL SELECT TOP 1 1 FROM store.SupplierReturns WHERE BatchId = ?', [old.id, old.id, old.id])).length) {
      invalid({ unitCost: 'The cost cannot be changed any more: units were already sold, returned or written off at this cost.' });
    }
    const quantity = input.quantity === undefined || input.quantity === '' ? old.initial : wholeNumber(input.quantity, 'Total units');
    if (quantity !== old.initial) {
      if (old.warehouse !== old.initial) invalid({ quantity: 'Units have already left the warehouse. Report a stock difference instead, so that management can approve it.' });
      const diff = quantity - old.initial;
      await move(q, ctx, { batchId: old.id, type: 'ADJUSTMENT', [diff > 0 ? 'to' : 'from']: 'WAREHOUSE', quantity: Math.abs(diff), notes: 'Quantity entered wrongly at the delivery' });
    }
    await q(`UPDATE store.Batches SET SupplierId = ?, LotNumber = ?, MfgDate = ?, MfgMonthOnly = ?, ExpiryDate = ?, ExpiryMonthOnly = ?, DateKind = ?, DateVerified = ?,
      UnitCost = ?, UnitPrice = ?, InitialQuantity = ?, WarehouseLocationId = ? WHERE BatchId = ?`,
    [supplierId, lot, mfg.date, mfg.monthOnly, exp.date, exp.monthOnly, kind, verified, unitCost, unitPrice, quantity, locationId, old.id]);
    const now = await batchById(q, ctx, old.id);
    const LABELS = { supplier: 'supplier', lotNumber: 'lot', mfgDate: 'manufacturing date', expiryDate: 'expiry date', dateVerified: 'date checked', unitCost: 'cost', unitPrice: 'price', initial: 'quantity', warehouseLocation: 'warehouse place' };
    const changes = Object.entries(LABELS).filter(([k]) => old[k] !== now[k]).map(([k, label]) => `${label} ${old[k] ?? '-'} → ${now[k] ?? '-'}`);
    if (changes.length) await audit(q, ctx, 'batch.correct', 'batch', old.id, `${old.code} ${old.productName}: ${changes.join(', ')}`);
    if (old.expiryDate !== now.expiryDate) await q('DELETE FROM store.ExpiryAlerts WHERE BatchId = ?', [old.id]);
    return now;
  });
}

// ---------------------------------------------------------------------------
// Moving
// ---------------------------------------------------------------------------
export async function toShelf(q, ctx, batch, { quantity, location, taskId }) {
  const settings = await settingsOf(q, ctx.storeId);
  if (!batch.dateVerified) throw new AppError(409, 'The expiry date of this batch has not been checked yet.');
  if (!isSellable(batch, settings)) throw new AppError(409, 'This batch may not be sold any more, so it cannot go on the shelf.');
  const units = wholeNumber(quantity, 'Units');
  await move(q, ctx, { batchId: batch.id, type: 'TO_SHELF', from: 'WAREHOUSE', to: 'SHELF', quantity: units, taskId });
  if (location) await setShelf(q, ctx, batch, location);
  return units;
}

async function setShelf(q, ctx, batch, location) {
  await q('UPDATE store.Batches SET ShelfLocationId = ? WHERE BatchId = ?', [await ensureLocation(q, ctx, 'SHELF', location), batch.id]);
}

/** direction: TO_SHELF, TO_WAREHOUSE or QUARANTINE (damaged or unsafe units, from the shelf or the warehouse) */
export async function transfer(db, ctx, id, input) {
  const type = oneOf(input.type, ['TO_SHELF', 'TO_WAREHOUSE', 'QUARANTINE'], 'Movement');
  return db.transaction(async (q) => {
    await lockStore(q, ctx.storeId);
    const batch = await batchById(q, ctx, id);
    const note = text(input.note, 300, 'Note', { required: type === 'QUARANTINE' });
    let units;
    if (type === 'TO_SHELF') units = await toShelf(q, ctx, batch, input);
    else {
      units = wholeNumber(input.quantity, 'Units');
      const from = type === 'TO_WAREHOUSE' ? 'SHELF' : oneOf(input.from, ['SHELF', 'WAREHOUSE'], 'From');
      await move(q, ctx, { batchId: batch.id, type, from, to: type === 'TO_WAREHOUSE' ? 'WAREHOUSE' : 'QUARANTINE', quantity: units, notes: note });
      if (type === 'QUARANTINE') await notify(q, ctx, { role: 'MANAGEMENT' }, { kind: 'QUARANTINE', title: 'Units moved to quarantine', body: `${batch.code} ${batch.productName}: ${units} units. ${note}`, link: `batches/${batch.id}`, key: `quarantine:${batch.id}:${stamp(ctx.now)}` });
    }
    await audit(q, ctx, 'stock.move', 'batch', batch.id, `${batch.code} ${batch.productName}: ${units} units, ${type.toLowerCase().replace(/_/g, ' ')}`);
    return batchById(q, ctx, batch.id);
  });
}

export async function changeShelf(db, ctx, id, input) {
  return db.transaction(async (q) => {
    const batch = await batchById(q, ctx, id);
    await setShelf(q, ctx, batch, text(input.location, 40, 'Shelf', { required: true }));
    await audit(q, ctx, 'stock.shelf', 'batch', batch.id, `${batch.code} ${batch.productName}: shelf ${batch.shelfLocation || '-'} → ${input.location}`);
    return batchById(q, ctx, batch.id);
  });
}

// ---------------------------------------------------------------------------
// Sales
// ---------------------------------------------------------------------------
/**
 * One customer's purchase. items: [{ productId, batchId (when read from the pack), quantity, unitPrice }]
 * Without a batch the units come from the shelf first-expired-first-out, marked as an assumption.
 * source MANUAL: a price below the approved one is refused. IMPORT / POS: the price is a fact already.
 */
export async function sell(db, ctx, { items, source = 'MANUAL', externalRef = null, soldAt = null }) {
  if (!Array.isArray(items) || !items.length || items.length > 200) throw new AppError(400, 'Add at least one product.');
  return db.transaction(async (q) => {
    await lockStore(q, ctx.storeId);
    const settings = await settingsOf(q, ctx.storeId);
    const at = soldAt ? new Date(soldAt) : ctx.now;
    if (Number.isNaN(at.getTime()) || at > addDays(ctx.now, 1)) throw new AppError(400, 'The date of the sale is not valid.');
    if (externalRef && (await q('SELECT 1 AS x FROM store.Sales WHERE StoreId = ? AND ExternalRef = ?', [ctx.storeId, externalRef])).length) throw new AppError(409, `Receipt ${externalRef} was already recorded.`);
    const day = dateOf(at);
    const lines = [];
    const planned = new Map(); // units of a batch taken by earlier lines of this sale
    for (const item of items) {
      const wanted = wholeNumber(item.quantity, 'Units');
      const productId = idOf(item.productId, 'Product');
      const batchId = optionalId(item.batchId, 'Batch');
      const all = await readBatches(q, ctx.storeId, day, 'ProductId = ?', [productId]);
      if (!all.length) throw new AppError(409, 'This product has no stock.');
      const { productName: name } = all[0];
      const chosen = batchId ? all.filter((b) => b.id === batchId) : all;
      if (batchId && !chosen.length) throw new AppError(404, 'Batch not found.');
      const free = (b) => b.shelf - (planned.get(b.id) || 0);
      const usable = chosen.filter((b) => isSellable(b, settings) && free(b) > 0 && b.receivedDate <= day).sort(byFefo);
      const available = usable.reduce((s, b) => s + free(b), 0);
      if (available < wanted) {
        const blocked = chosen.filter((b) => b.shelf > 0 && !isSellable(b, settings));
        const stored = chosen.reduce((s, b) => s + b.warehouse, 0);
        throw new AppError(409, `${name}: only ${available} units can be sold from the shelf.${blocked.length ? ` ${blocked.map((b) => b.code).join(', ')} ${blocked.some((b) => b.expiryStatus === 'EXPIRED') ? 'has expired' : 'may not be sold'}.` : ''}${stored ? ` ${stored} more are in the warehouse.` : ''}`);
      }
      const given = money(item.unitPrice, 'Selling price');
      let left = wanted;
      for (const b of usable) {
        if (!left) break;
        const list = b.unitPrice ?? given;
        if (list === null) throw new AppError(400, `${name} has no selling price. Ask the operator to enter it.`);
        const approved = discounted(list, b.discount);
        if (source === 'MANUAL' && given !== null && given < approved) throw new AppError(403, `${name}: Rs. ${given} is below the approved price of Rs. ${approved}. A discount needs the approval of management.`);
        const quantity = Math.min(left, free(b));
        lines.push({ productId, batchId: b.id, code: b.code, name, quantity, list, price: given ?? approved, cost: b.unitCost, assumed: !batchId });
        planned.set(b.id, (planned.get(b.id) || 0) + quantity);
        left -= quantity;
      }
    }
    const total = Math.round(lines.reduce((s, l) => s + l.quantity * l.price, 0) * 100) / 100;
    const [sale] = await q('INSERT INTO store.Sales (StoreId, SoldAt, Source, ExternalRef, Total, UserId) OUTPUT inserted.SaleId VALUES (?, ?, ?, ?, ?, ?)', [ctx.storeId, stamp(at), source, externalRef, total, ctx.userId]);
    for (const l of lines) {
      await q('INSERT INTO store.SaleItems (SaleId, ProductId, BatchId, Quantity, ListPrice, UnitPrice, UnitCost, BatchAssumed) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [sale.SaleId, l.productId, l.batchId, l.quantity, l.list, l.price, l.cost, l.assumed ? 1 : 0]);
      await move(q, { ...ctx, now: at }, { batchId: l.batchId, type: 'SALE', from: 'SHELF', quantity: l.quantity, saleId: sale.SaleId, notes: l.assumed ? 'Batch assumed: first expired, first out' : '' });
    }
    if (source === 'MANUAL') await audit(q, ctx, 'sale.record', 'sale', sale.SaleId, `Sale ${sale.SaleId}: ${lines.map((l) => `${l.quantity} × ${l.name} (${l.code})`).join(', ')}, Rs. ${total}`);
    return { saleId: sale.SaleId, total, lines };
  });
}

/** Rows of a till export: [{ code (barcode or SKU), quantity, unitPrice, soldAt, reference }]. Rows with the same reference are one sale. */
export async function importSales(db, ctx, input) {
  const rows = input.rows;
  if (!Array.isArray(rows) || !rows.length || rows.length > 5000) throw new AppError(400, 'The file has no rows, or more than 5,000.');
  const products = new Map();
  for (const p of await db.query('SELECT ProductId, Sku, Barcode, CartonBarcode FROM store.Products WHERE StoreId = ?', [ctx.storeId])) {
    for (const code of [p.Sku, p.Barcode, p.CartonBarcode]) if (code) products.set(code.toUpperCase(), p.ProductId);
  }
  const groups = new Map();
  rows.forEach((r, i) => {
    const key = text(r.reference, 60, 'Receipt number') || null;
    const id = key || `row ${i + 2}`;
    groups.set(id, [...(groups.get(id) || []), { ...r, key, line: i + 2 }]);
  });
  const result = { sales: 0, units: 0, errors: [] };
  for (const list of groups.values()) {
    try {
      const items = list.map((r) => {
        const productId = products.get(String(r.code || '').trim().toUpperCase());
        if (!productId) throw new AppError(400, `no product has the code "${r.code}"`);
        return { productId, quantity: r.quantity, unitPrice: r.unitPrice };
      });
      const sale = await sell(db, ctx, { items, source: 'IMPORT', externalRef: list[0].key, soldAt: list[0].soldAt || null });
      result.sales++;
      result.units += sale.lines.reduce((s, l) => s + l.quantity, 0);
    } catch (err) {
      if (!(err instanceof AppError)) throw err;
      result.errors.push(`Row ${list[0].line}: ${err.message}`);
    }
  }
  await db.query('INSERT INTO store.AuditLog (StoreId, UserId, Action, Entity, Detail, CreatedAt) VALUES (?, ?, ?, ?, ?, ?)',
    [ctx.storeId, ctx.userId, 'sale.import', 'sale', `${result.sales} sales imported (${result.units} units), ${result.errors.length} refused`, stamp(ctx.now)]);
  return result;
}

/** A customer brings units back. Good ones return to the shelf, damaged or expired ones go to quarantine. */
export async function customerReturn(db, ctx, saleItemId, input) {
  const quantity = wholeNumber(input.quantity, 'Units');
  const condition = oneOf(input.condition, ['GOOD', 'DAMAGED'], 'Condition');
  return db.transaction(async (q) => {
    await lockStore(q, ctx.storeId);
    const [item] = await q('SELECT i.*, s.StoreId FROM store.SaleItems i JOIN store.Sales s ON s.SaleId = i.SaleId WHERE i.SaleItemId = ? AND s.StoreId = ?', [idOf(saleItemId, 'Sale'), ctx.storeId]);
    if (!item) throw new AppError(404, 'Sale not found.');
    if (item.ReturnedQuantity + quantity > item.Quantity) throw new AppError(400, `Only ${item.Quantity - item.ReturnedQuantity} units of this sale can still be returned.`);
    const batch = await batchById(q, ctx, item.BatchId);
    const to = condition === 'GOOD' && isSellable(batch, await settingsOf(q, ctx.storeId)) ? 'SHELF' : 'QUARANTINE';
    await q('UPDATE store.SaleItems SET ReturnedQuantity = ReturnedQuantity + ? WHERE SaleItemId = ?', [quantity, item.SaleItemId]);
    await move(q, ctx, { batchId: batch.id, type: 'CUSTOMER_RETURN', to, quantity, saleId: item.SaleId, notes: text(input.note, 300, 'Note') });
    await audit(q, ctx, 'sale.return', 'sale', item.SaleId, `Sale ${item.SaleId}: ${quantity} × ${batch.productName} (${batch.code}) came back, to ${ZONE_LABELS[to].toLowerCase()}`);
    return { to, refund: Math.round(quantity * item.UnitPrice * 100) / 100 };
  });
}

/** The newest sales; with a period, those of the period. */
export async function listSales(db, ctx, { from, to } = {}) {
  const period = !validateDateValue(from) && from && !validateDateValue(to) && to;
  const rows = await db.query(`SELECT TOP (${period ? 20000 : 200}) i.SaleItemId, s.SaleId, ${timeText('s.SoldAt')} AS SoldAt, s.Source, s.ExternalRef, u.FullName, p.Name, b.BatchCode, i.BatchId, i.Quantity, i.ReturnedQuantity, i.ListPrice, i.UnitPrice, i.BatchAssumed
    FROM store.SaleItems i JOIN store.Sales s ON s.SaleId = i.SaleId JOIN store.Users u ON u.UserId = s.UserId JOIN store.Products p ON p.ProductId = i.ProductId JOIN store.Batches b ON b.BatchId = i.BatchId
    WHERE s.StoreId = ? ${period ? 'AND s.SoldAt >= ? AND s.SoldAt < DATEADD(DAY, 1, CAST(? AS DATETIME2))' : ''} ORDER BY s.SoldAt DESC, i.SaleItemId DESC`, [ctx.storeId, ...(period ? [from, to] : [])]);
  return rows.map((r) => ({ id: r.SaleItemId, saleId: r.SaleId, soldAt: r.SoldAt, source: r.Source, reference: r.ExternalRef || '', employee: r.FullName, product: r.Name, batchId: r.BatchId, batch: r.BatchCode, quantity: r.Quantity, returned: r.ReturnedQuantity, listPrice: r.ListPrice, unitPrice: r.UnitPrice, assumed: r.BatchAssumed }));
}

// ---------------------------------------------------------------------------
// Stock checks and problems
// ---------------------------------------------------------------------------
export async function reportIssue(db, ctx, input) {
  const kind = oneOf(input.kind, ['DIFFERENCE', 'OTHER'], 'Kind');
  const note = text(input.note, 500, 'Note', { required: kind === 'OTHER' });
  return db.transaction(async (q) => {
    await lockStore(q, ctx.storeId);
    const batch = input.batchId ? await batchById(q, ctx, input.batchId) : null;
    let zone = null;
    let expected = null;
    let counted = null;
    if (kind === 'DIFFERENCE') {
      if (!batch) throw new AppError(400, 'Choose the batch that was counted.');
      zone = oneOf(input.zone, ['WAREHOUSE', 'SHELF'], 'Place');
      counted = wholeNumber(input.counted, 'Counted units', 0);
      expected = zone === 'SHELF' ? batch.shelf : batch.warehouse;
      if (counted === expected) {
        await audit(q, ctx, 'stock.check', 'batch', batch.id, `${batch.code} ${batch.productName}: ${counted} counted (${ZONE_LABELS[zone].toLowerCase()}), as recorded`);
        return { matches: true };
      }
    }
    const [row] = await q(`INSERT INTO store.Issues (StoreId, BatchId, Kind, Zone, Expected, Counted, Note, Status, ReportedBy, CreatedAt) OUTPUT inserted.IssueId VALUES (?, ?, ?, ?, ?, ?, ?, 'OPEN', ?, ?)`,
      [ctx.storeId, batch?.id ?? null, kind, zone, expected, counted, note, ctx.userId, stamp(ctx.now)]);
    const what = kind === 'DIFFERENCE' ? `${batch.code} ${batch.productName}: ${counted} counted, ${expected} expected.` : `${batch ? `${batch.code} ${batch.productName}: ` : ''}${note}`;
    await notify(q, ctx, { role: 'MANAGEMENT' }, { kind: 'ISSUE', title: kind === 'DIFFERENCE' ? 'Stock difference reported' : 'Problem reported', body: what, link: 'issues', key: `issue:${row.IssueId}` });
    await audit(q, ctx, 'issue.report', 'issue', row.IssueId, what);
    return { id: row.IssueId, matches: false };
  });
}

export async function listIssues(db, ctx) {
  const rows = await db.query(`SELECT TOP 300 i.*, ${timeText('i.CreatedAt')} AS Created, ${timeText('i.ResolvedAt')} AS Resolved, u.FullName, r.FullName AS ResolvedName, b.BatchCode, p.Name AS ProductName, b.UnitCost
    FROM store.Issues i JOIN store.Users u ON u.UserId = i.ReportedBy LEFT JOIN store.Users r ON r.UserId = i.ResolvedBy LEFT JOIN store.Batches b ON b.BatchId = i.BatchId LEFT JOIN store.Products p ON p.ProductId = b.ProductId
    WHERE i.StoreId = ? ORDER BY CASE i.Status WHEN 'OPEN' THEN 0 ELSE 1 END, i.CreatedAt DESC`, [ctx.storeId]);
  return rows.map((r) => ({ id: r.IssueId, kind: r.Kind, batchId: r.BatchId, batch: r.BatchCode || '', product: r.ProductName || '', zone: r.Zone, expected: r.Expected, counted: r.Counted, note: r.Note, status: r.Status, reportedBy: r.FullName, createdAt: r.Created, resolvedBy: r.ResolvedName || '', resolvedAt: r.Resolved, unitCost: r.UnitCost }));
}

/** Management accepts a counted number (stock and money follow), or closes the report without a change. */
export async function resolveIssue(db, ctx, id, { adjust }) {
  return db.transaction(async (q) => {
    await lockStore(q, ctx.storeId);
    const [issue] = await q('SELECT * FROM store.Issues WHERE IssueId = ? AND StoreId = ?', [idOf(id, 'Report'), ctx.storeId]);
    if (!issue) throw new AppError(404, 'Report not found.');
    if (issue.Status !== 'OPEN') throw new AppError(409, 'This report was already settled.');
    const apply = !!adjust && issue.Kind === 'DIFFERENCE';
    if (apply) {
      // The difference, not the counted number: units may have been sold since the count.
      const diff = issue.Counted - issue.Expected;
      const batch = await batchById(q, ctx, issue.BatchId);
      await move(q, ctx, { batchId: batch.id, type: 'ADJUSTMENT', [diff > 0 ? 'to' : 'from']: issue.Zone, quantity: Math.abs(diff), issueId: issue.IssueId, notes: 'Stock check, approved by management' });
      await q(`INSERT INTO store.FinancialRecords (StoreId, Kind, BatchId, Quantity, Amount, UserId, CreatedAt) VALUES (?, 'STOCK_DIFFERENCE', ?, ?, ?, ?, ?)`,
        [ctx.storeId, batch.id, -diff, batch.unitCost === null ? null : -diff * batch.unitCost, ctx.userId, stamp(ctx.now)]);
    }
    await q('UPDATE store.Issues SET Status = ?, ResolvedBy = ?, ResolvedAt = ? WHERE IssueId = ?', [apply ? 'ADJUSTED' : 'CLOSED', ctx.userId, stamp(ctx.now), issue.IssueId]);
    await audit(q, ctx, 'issue.resolve', 'issue', issue.IssueId, apply ? `Stock corrected by ${issue.Counted - issue.Expected} units` : 'Report closed without a change');
    return { status: apply ? 'ADJUSTED' : 'CLOSED' };
  });
}
