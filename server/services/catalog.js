// Products, categories, suppliers, places, pictures and the lookup of a scanned code.
import { isCartonCodeOf } from '../../src/services/catalogue.js';
import { AppError } from '../db.js';
import { audit, idOf, invalid, lockStore, money, stamp, text, wholeNumber } from './common.js';

const CODE = /^[0-9A-Za-z .-]{1,32}$/;
const normName = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();
/** UPC-A (12 digits) and EAN-13 (with a leading 0) are the same number. */
const codeVariants = (code) => {
  const c = String(code || '').trim().toUpperCase();
  if (!/^\d+$/.test(c)) return [c, c, c];
  const bare = c.replace(/^0+/, '') || '0';
  return [c, bare.padStart(12, '0'), bare.padStart(13, '0')];
};

async function ensure(q, table, idColumn, where, params, insert, values) {
  const [row] = await q(`SELECT ${idColumn} AS Id FROM ${table} WHERE ${where}`, params);
  if (row) return row.Id;
  const [made] = await q(`INSERT INTO ${table} (${insert}) OUTPUT inserted.${idColumn} AS Id VALUES (${values.map(() => '?').join(', ')})`, values);
  return made.Id;
}
export async function ensureCategory(q, ctx, name) {
  const n = text(name, 40, 'Category', { required: true });
  return ensure(q, 'store.Categories', 'CategoryId', 'StoreId = ? AND Name = ?', [ctx.storeId, n], 'StoreId, Name', [ctx.storeId, n]);
}
export async function ensureSupplier(q, ctx, name) {
  const n = text(name, 100, 'Supplier', { required: true });
  return ensure(q, 'store.Suppliers', 'SupplierId', 'StoreId = ? AND Name = ?', [ctx.storeId, n], 'StoreId, Name', [ctx.storeId, n]);
}
export async function ensureLocation(q, ctx, zone, name) {
  const n = text(name, 40, 'Place', { required: true });
  return ensure(q, 'store.StockLocations', 'LocationId', 'StoreId = ? AND Zone = ? AND Name = ?', [ctx.storeId, zone, n], 'StoreId, Zone, Name', [ctx.storeId, zone, n]);
}

const PRODUCT_SELECT = `SELECT p.*, c.Name AS Category, i.Version AS ImageVersion FROM store.Products p JOIN store.Categories c ON c.CategoryId = p.CategoryId
  LEFT JOIN store.ProductImages i ON i.ProductId = p.ProductId`;
const productFrom = (r) => ({
  id: r.ProductId, name: r.Name, brand: r.Brand, sku: r.Sku, barcode: r.Barcode || '', cartonBarcode: r.CartonBarcode || '', unitsPerCarton: r.UnitsPerCarton,
  categoryId: r.CategoryId, category: r.Category, subcategory: r.Subcategory, unit: r.Unit, sellingPrice: r.SellingPrice, description: r.Description, isActive: r.IsActive,
  image: r.ImageVersion ? `products/${r.ProductId}/image?v=${r.ImageVersion}` : '',
});

export const listProducts = async (db, ctx) => (await db.query(`${PRODUCT_SELECT} WHERE p.StoreId = ? ORDER BY p.Name`, [ctx.storeId])).map(productFrom);

function productValues(input) {
  const barcode = text(input.barcode, 32, 'Barcode');
  const cartonBarcode = text(input.cartonBarcode, 32, 'Carton barcode');
  invalid({
    barcode: barcode && !CODE.test(barcode) ? 'Barcode: use up to 32 digits or letters.' : null,
    cartonBarcode: cartonBarcode && !CODE.test(cartonBarcode) ? 'Carton barcode: use up to 32 digits or letters.' : cartonBarcode && cartonBarcode === barcode ? 'The carton has the same barcode as the pack: leave this field empty.' : null,
  });
  return {
    name: text(input.name, 120, 'Product name', { required: true }), brand: text(input.brand, 60, 'Brand'), sku: text(input.sku, 32, 'SKU'),
    barcode: barcode || null, cartonBarcode: cartonBarcode || null, subcategory: text(input.subcategory, 40, 'Subcategory'), unit: text(input.unit, 20, 'Unit') || 'piece',
    unitsPerCarton: input.unitsPerCarton ? wholeNumber(input.unitsPerCarton, 'Units per carton', 1, 10000) : null,
    sellingPrice: money(input.sellingPrice, 'Selling price'), description: text(input.description, 500, 'Description'),
  };
}

/** Another product with the same barcode is an error; the same name and brand must be confirmed. */
async function refuseDuplicate(q, ctx, v, { id = 0, confirmed }) {
  const all = await q('SELECT ProductId, Name, Brand, Sku, Barcode, CartonBarcode FROM store.Products WHERE StoreId = ? AND ProductId <> ?', [ctx.storeId, id]);
  for (const [field, code] of [['barcode', v.barcode], ['cartonBarcode', v.cartonBarcode]]) {
    if (!code) continue;
    const forms = codeVariants(code);
    const other = all.find((p) => [p.Barcode, p.CartonBarcode].some((c) => c && forms.includes(c.toUpperCase())));
    if (other) invalid({ [field]: `This barcode belongs to ${other.Name}. Choose that product instead.` });
  }
  if (v.sku && all.some((p) => p.Sku.toUpperCase() === v.sku.toUpperCase())) invalid({ sku: 'Another product already has this SKU.' });
  const twin = all.find((p) => normName(p.Name) === normName(v.name) && normName(p.Brand) === normName(v.brand) && !(p.Barcode && v.barcode));
  if (twin && !confirmed) invalid({ name: `${twin.Name} (${twin.Sku}) already exists. Choose it from the list, or give this product a different name.` });
}

export async function saveNewProduct(q, ctx, input = {}) {
  const v = productValues(input);
  await refuseDuplicate(q, ctx, v, { confirmed: input.confirmDuplicate });
  const categoryId = await ensureCategory(q, ctx, input.category);
  const [row] = await q(`INSERT INTO store.Products (StoreId, CategoryId, Subcategory, Name, Brand, Sku, Barcode, CartonBarcode, UnitsPerCarton, Unit, SellingPrice, Description, CreatedBy, CreatedAt)
    OUTPUT inserted.ProductId VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  [ctx.storeId, categoryId, v.subcategory, v.name, v.brand, v.sku || `~${ctx.now.getTime()}${Math.floor(Math.random() * 1e6)}`, v.barcode, v.cartonBarcode, v.unitsPerCarton, v.unit, v.sellingPrice, v.description, ctx.userId, stamp(ctx.now)]);
  if (!v.sku) await q('UPDATE store.Products SET Sku = ? WHERE ProductId = ?', [`EG-${String(row.ProductId).padStart(5, '0')}`, row.ProductId]);
  await audit(q, ctx, 'product.create', 'product', row.ProductId, `${v.name}${v.brand ? `, ${v.brand}` : ''}`);
  return row.ProductId;
}

export async function saveProduct(db, ctx, id, input) {
  return db.transaction(async (q) => {
    await lockStore(q, ctx.storeId);
    if (!id) return { id: await saveNewProduct(q, ctx, input) };
    const productId = idOf(id, 'Product');
    const [old] = (await q(`${PRODUCT_SELECT} WHERE p.ProductId = ? AND p.StoreId = ?`, [productId, ctx.storeId])).map(productFrom);
    if (!old) throw new AppError(404, 'Product not found.');
    const v = productValues({ ...old, ...input });
    await refuseDuplicate(q, ctx, v, { id: productId, confirmed: true });
    const categoryId = await ensureCategory(q, ctx, input.category ?? old.category);
    const isActive = input.isActive ?? old.isActive;
    if (!isActive && old.isActive && (await q('SELECT 1 AS x FROM store.InventoryBalances i JOIN store.Batches b ON b.BatchId = i.BatchId WHERE b.ProductId = ? AND i.Quantity > 0', [productId])).length) {
      throw new AppError(409, 'This product still has stock, so it cannot be made inactive.');
    }
    await q(`UPDATE store.Products SET CategoryId = ?, Subcategory = ?, Name = ?, Brand = ?, Sku = ?, Barcode = ?, CartonBarcode = ?, UnitsPerCarton = ?, Unit = ?, SellingPrice = ?, Description = ?, IsActive = ? WHERE ProductId = ?`,
      [categoryId, v.subcategory, v.name, v.brand, v.sku || old.sku, v.barcode, v.cartonBarcode, v.unitsPerCarton, v.unit, v.sellingPrice, v.description, isActive ? 1 : 0, productId]);
    const [now] = (await q(`${PRODUCT_SELECT} WHERE p.ProductId = ?`, [productId])).map(productFrom);
    const changes = Object.keys(old).filter((k) => old[k] !== now[k] && k !== 'categoryId').map((k) => `${k} ${old[k] || '-'} → ${now[k] || '-'}`);
    if (changes.length) await audit(q, ctx, 'product.edit', 'product', productId, `${now.name}: ${changes.join(', ')}`);
    return now;
  });
}

/** Add products without stock, from a list. rows: [{ name, brand, barcode, cartonBarcode, category, unitsPerCarton, sellingPrice }] */
export async function importProducts(db, ctx, { rows }) {
  if (!Array.isArray(rows) || !rows.length || rows.length > 5000) throw new AppError(400, 'The list has no rows, or more than 5,000.');
  const result = { added: 0, errors: [] };
  for (const [i, row] of rows.entries()) {
    try {
      await saveProduct(db, ctx, null, { ...row, category: row.category || 'Other' });
      result.added++;
    } catch (err) {
      if (!(err instanceof AppError)) throw err;
      result.errors.push(`Row ${i + 2}: ${err.message}`);
    }
  }
  return result;
}

/** What a scanned code means in this store: the product, and whether the code is the carton's. */
export async function lookupCode(db, ctx, code) {
  const forms = codeVariants(text(code, 32, 'Barcode', { required: true }));
  const list = await listProducts(db, ctx);
  const has = (p, c) => c && forms.includes(c.toUpperCase());
  const product = list.find((p) => has(p, p.barcode) || has(p, p.cartonBarcode) || p.sku.toUpperCase() === forms[0]) || list.find((p) => !p.cartonBarcode && isCartonCodeOf(String(code), p.barcode));
  return product ? { product, isCarton: !has(product, product.barcode) && product.sku.toUpperCase() !== forms[0] } : { product: null };
}

// ---------------------------------------------------------------------------
// Pictures: kept in the database, checked by their first bytes
// ---------------------------------------------------------------------------
const MAX_IMAGE = 400 * 1024;
export async function saveImage(db, ctx, id, { dataUrl }) {
  const productId = idOf(id, 'Product');
  const m = /^data:image\/(?:jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
  const data = m && Buffer.from(m[1], 'base64');
  const type = data && (data.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])) ? 'image/jpeg'
    : data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) ? 'image/png'
      : data.subarray(0, 4).toString('latin1') === 'RIFF' && data.subarray(8, 12).toString('latin1') === 'WEBP' ? 'image/webp' : null);
  if (!type) throw new AppError(400, 'Use a JPEG, PNG or WebP picture.');
  if (data.length > MAX_IMAGE) throw new AppError(413, 'The picture is too large (at most 400 KB).');
  return db.transaction(async (q) => {
    if (!(await q('SELECT 1 AS x FROM store.Products WHERE ProductId = ? AND StoreId = ?', [productId, ctx.storeId])).length) throw new AppError(404, 'Product not found.');
    const updated = await q('UPDATE store.ProductImages SET MimeType = ?, Data = ?, Version = Version + 1 OUTPUT inserted.Version WHERE ProductId = ?', [type, data, productId]);
    if (!updated.length) await q('INSERT INTO store.ProductImages (ProductId, MimeType, Data) VALUES (?, ?, ?)', [productId, type, data]);
    await audit(q, ctx, 'product.image', 'product', productId, 'Picture saved');
    return { image: `products/${productId}/image?v=${updated[0]?.Version ?? 1}` };
  });
}
export async function readImage(db, ctx, id) {
  const [row] = await db.query('SELECT i.MimeType, i.Data FROM store.ProductImages i JOIN store.Products p ON p.ProductId = i.ProductId WHERE i.ProductId = ? AND p.StoreId = ?', [idOf(id, 'Product'), ctx.storeId]);
  if (!row) throw new AppError(404, 'No picture.');
  return { type: row.MimeType, data: row.Data };
}

// ---------------------------------------------------------------------------
// Suppliers and lists for forms
// ---------------------------------------------------------------------------
export async function listSuppliers(db, ctx) {
  const rows = await db.query(`SELECT s.*, r.Deliveries, r.Units, CONVERT(char(10), r.LastDelivery, 23) AS LastDelivery, t.Returned, t.Credited, p.Products
    FROM store.Suppliers s
    OUTER APPLY (SELECT COUNT(*) AS Deliveries, SUM(Quantity) AS Units, MAX(ReceivedDate) AS LastDelivery FROM store.Receipts WHERE SupplierId = s.SupplierId) r
    OUTER APPLY (SELECT SUM(Quantity) AS Returned, SUM(CreditAmount) AS Credited FROM store.SupplierReturns WHERE SupplierId = s.SupplierId) t
    OUTER APPLY (SELECT STRING_AGG(CAST(x.Name AS NVARCHAR(MAX)), N', ') WITHIN GROUP (ORDER BY x.Name) AS Products FROM (SELECT DISTINCT p.Name FROM store.Batches b JOIN store.Products p ON p.ProductId = b.ProductId WHERE b.SupplierId = s.SupplierId) x) p
    WHERE s.StoreId = ? ORDER BY s.Name`, [ctx.storeId]);
  return rows.map((r) => ({
    id: r.SupplierId, name: r.Name, contactName: r.ContactName, phone: r.Phone, email: r.Email, acceptsReturns: r.AcceptsReturns, acceptsExpired: r.AcceptsExpired,
    returnNoticeDays: r.ReturnNoticeDays, creditPercent: r.CreditPercent, policyNote: r.PolicyNote, isActive: r.IsActive,
    deliveries: r.Deliveries, units: r.Units || 0, lastDelivery: r.LastDelivery, returned: r.Returned || 0, credited: r.Credited || 0, products: r.Products || '',
  }));
}

/** withPolicy: only management may set what the supplier takes back. */
export async function saveSupplier(db, ctx, id, input, withPolicy) {
  const email = text(input.email, 120, 'Email');
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) invalid({ email: 'This is not an email address.' });
  const v = { name: text(input.name, 100, 'Supplier name', { required: true }), contact: text(input.contactName, 80, 'Contact person'), phone: text(input.phone, 40, 'Phone'), email };
  return db.transaction(async (q) => {
    await lockStore(q, ctx.storeId);
    const supplierId = id ? idOf(id, 'Supplier') : null;
    if ((await q('SELECT 1 AS x FROM store.Suppliers WHERE StoreId = ? AND Name = ? AND SupplierId <> ?', [ctx.storeId, v.name, supplierId || 0])).length) invalid({ name: 'A supplier with this name already exists.' });
    let key = supplierId;
    if (key) {
      const rows = await q('UPDATE store.Suppliers SET Name = ?, ContactName = ?, Phone = ?, Email = ? OUTPUT inserted.SupplierId WHERE SupplierId = ? AND StoreId = ?', [v.name, v.contact, v.phone, v.email, key, ctx.storeId]);
      if (!rows.length) throw new AppError(404, 'Supplier not found.');
    } else {
      [{ SupplierId: key }] = await q('INSERT INTO store.Suppliers (StoreId, Name, ContactName, Phone, Email) OUTPUT inserted.SupplierId VALUES (?, ?, ?, ?, ?)', [ctx.storeId, v.name, v.contact, v.phone, v.email]);
    }
    if (withPolicy) {
      const accepts = !!input.acceptsReturns;
      const credit = accepts ? money(input.creditPercent, 'Credit in percent', { required: true, max: 100 }) : 0;
      await q('UPDATE store.Suppliers SET AcceptsReturns = ?, AcceptsExpired = ?, ReturnNoticeDays = ?, CreditPercent = ?, PolicyNote = ?, IsActive = ? WHERE SupplierId = ?',
        [accepts ? 1 : 0, accepts && input.acceptsExpired ? 1 : 0, accepts ? wholeNumber(input.returnNoticeDays || 0, 'Days before expiry', 0, 365) : 0, credit, text(input.policyNote, 300, 'Policy note'), input.isActive === false ? 0 : 1, key]);
    }
    await audit(q, ctx, id ? 'supplier.edit' : 'supplier.create', 'supplier', key, `${v.name}${withPolicy ? `: ${input.acceptsReturns ? `takes stock back ${input.returnNoticeDays || 0} days before expiry, credits ${input.creditPercent}%${input.acceptsExpired ? ', also expired stock' : ''}` : 'takes nothing back'}` : ''}`);
    return { id: key };
  });
}

export async function formLists(db, ctx) {
  const [categories, locations, staff] = [
    await db.query('SELECT CategoryId AS id, Name AS name FROM store.Categories WHERE StoreId = ? ORDER BY Name', [ctx.storeId]),
    await db.query('SELECT LocationId AS id, Zone AS zone, Name AS name FROM store.StockLocations WHERE StoreId = ? ORDER BY Zone, Name', [ctx.storeId]),
    await db.query("SELECT UserId AS id, FullName AS name FROM store.Users WHERE StoreId = ? AND RoleCode = 'SHELF' AND IsActive = 1 ORDER BY FullName", [ctx.storeId]),
  ];
  return { categories, locations, staff };
}
