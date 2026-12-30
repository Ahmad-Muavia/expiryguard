// Records of the older versions (this browser's storage, or dbo.Products in the same database).
// They are copied, never moved: the originals stay as the backup.
import { AppError } from '../db.js';
import { audit, dateText } from './common.js';
import { receive } from './stock.js';
import { saveNewProduct } from './catalog.js';

const monthOr = (date, monthOnly) => (date ? (monthOnly ? date.slice(0, 7) : date) : '');

/** Products of the version that kept one table, dbo.Products. */
export async function oldTableRecords(db) {
  const [t] = await db.query("SELECT COUNT(*) AS Found FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = 'dbo' AND TABLE_NAME = 'Products' AND COLUMN_NAME IN ('UnitsPerCarton', 'BestBeforeDate')");
  if (Number(t.Found) < 2) return [];
  const rows = await db.query(`SELECT ProductId, ProductName, Quantity, ${dateText('MfgDate')} AS Mfg, ${dateText('ExpiryDate')} AS Expiry, ${dateText('BestBeforeDate')} AS BestBefore, MfgMonthOnly, ExpiryMonthOnly, BestBeforeMonthOnly,
    ${dateText('ScannedAt')} AS Scanned, OcrText, Barcode, BatchNo, Category, UnitCost, CartonBarcode, UnitsPerCarton FROM dbo.Products ORDER BY ProductId`);
  return rows.map((r) => ({
    id: `sql-${r.ProductId}`, name: r.ProductName, quantity: r.Quantity, mfgDate: monthOr(r.Mfg, r.MfgMonthOnly), expiryDate: monthOr(r.Expiry, r.ExpiryMonthOnly), bestBeforeDate: monthOr(r.BestBefore, r.BestBeforeMonthOnly),
    scanDate: r.Scanned, ocrText: r.OcrText || '', barcode: r.Barcode || '', batchNo: r.BatchNo || '', category: r.Category || '', unitCost: r.UnitCost, cartonBarcode: r.CartonBarcode || '', unitsPerCarton: r.UnitsPerCarton,
  }));
}

const norm = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * records: the old product records. Each becomes one batch in the warehouse, of an existing or a new
 * product. Running it again skips what was already copied. Quantities are compared at the end.
 */
export async function migrateRecords(db, ctx, records) {
  if (!Array.isArray(records) || !records.length || records.length > 5000) throw new AppError(400, 'There are no records to copy, or more than 5,000.');
  const result = { copied: 0, units: 0, skipped: 0, withoutStock: 0, problems: [] };
  const done = new Set((await db.query('SELECT LegacyId FROM store.Batches WHERE StoreId = ? AND LegacyId IS NOT NULL', [ctx.storeId])).map((r) => r.LegacyId));
  const keys = [];
  for (const r of records) {
    const name = String(r?.name || '').trim();
    const legacyId = String(r?.id || '').slice(0, 80);
    if (!legacyId || !name) { result.problems.push(`${name || 'A record'}: it has no ${name ? 'id' : 'name'}.`); continue; }
    if (done.has(legacyId)) { result.skipped++; continue; }
    const products = await db.query('SELECT ProductId, Name, Barcode, CartonBarcode FROM store.Products WHERE StoreId = ?', [ctx.storeId]);
    const known = products.find((p) => r.barcode && [p.Barcode, p.CartonBarcode].includes(r.barcode)) || products.find((p) => norm(p.Name) === norm(name) && !(p.Barcode && r.barcode));
    const product = { name, category: r.category || 'Other', barcode: r.barcode, cartonBarcode: r.cartonBarcode, unitsPerCarton: r.unitsPerCarton, confirmDuplicate: true };
    const quantity = Number(r.quantity ?? 1);
    try {
      if (quantity === 0) {
        if (!known) await db.transaction((q) => saveNewProduct(q, ctx, product));
        result.withoutStock++;
        continue;
      }
      const expiryDate = r.expiryDate || r.bestBeforeDate || '';
      const scanned = String(r.scanDate || '').slice(0, 10);
      await receive(db, ctx, {
        source: 'MIGRATION', legacyId, productId: known?.ProductId, product, quantity, unitsPerCarton: r.unitsPerCarton || null, unitCost: r.unitCost, lotNumber: r.batchNo,
        mfgDate: r.mfgDate, expiryDate, dateKind: r.expiryDate ? 'EXP' : 'BB', checkLater: !expiryDate, acceptExpired: true, receivedDate: /^\d{4}-\d{2}-\d{2}$/.test(scanned) ? scanned : null, ocrText: r.ocrText,
      });
      keys.push(legacyId);
      result.copied++;
      result.units += quantity;
    } catch (err) {
      if (!(err instanceof AppError)) throw err;
      result.problems.push(`${name}: ${err.message}`);
    }
  }
  const [check] = await db.query(`SELECT COALESCE(SUM(m.Quantity), 0) AS Units FROM store.StockMovements m JOIN store.Batches b ON b.BatchId = m.BatchId
    WHERE m.Type = 'RECEIPT' AND b.StoreId = ? AND b.LegacyId IN (SELECT value FROM OPENJSON(CAST(? AS NVARCHAR(MAX))))`, [ctx.storeId, JSON.stringify(keys)]);
  result.verified = check.Units === result.units;
  await db.transaction((q) => audit(q, ctx, 'records.migrate', 'store', ctx.storeId, `${result.copied} old records copied (${result.units} units), ${result.skipped} already there, ${result.problems.length} problems`));
  return result;
}
