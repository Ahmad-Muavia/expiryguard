// SQL Server storage (Node side). Uses the Windows login of whoever runs `npm run dev`, through the
// ODBC driver, so no password is stored and SQL Server does not need TCP/IP enabled.
import { readFile } from 'node:fs/promises';
import { validateProduct } from '../src/utils/validators.js';
import { ACTION_EFFECT, validateAction } from '../src/utils/stock.js';

const pad = (n) => String(n).padStart(2, '0');

/** 'YYYY-MM' -> first or last day of that month; 'YYYY-MM-DD' unchanged; '' -> null. */
export function toSqlDate(value, monthEnd) {
  if (!value) return { date: null, monthOnly: 0 };
  if (value.length === 10) return { date: value, monthOnly: 0 };
  const [y, m] = value.split('-').map(Number);
  const day = monthEnd ? new Date(y, m, 0).getDate() : 1;
  return { date: `${value}-${pad(day)}`, monthOnly: 1 };
}

const fromSqlDate = (date, monthOnly) => (date ? (monthOnly ? date.slice(0, 7) : date) : '');

/** ISO time -> local 'YYYY-MM-DDTHH:MM:SS', so SSMS shows normal clock time. */
function toLocalTime(iso) {
  const d = new Date(iso || Date.now());
  if (Number.isNaN(d.getTime())) return toLocalTime();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

const SELECT = `SELECT ProductId, ProductName, Quantity,
  CONVERT(char(10), MfgDate, 23) AS Mfg, CONVERT(char(10), ExpiryDate, 23) AS Expiry,
  CONVERT(char(10), BestBeforeDate, 23) AS BestBefore, MfgMonthOnly, ExpiryMonthOnly, BestBeforeMonthOnly,
  CONVERT(char(19), ScannedAt, 126) AS Scanned, CONVERT(char(19), UpdatedAt, 126) AS Updated, OcrText,
  Barcode, BatchNo, Category, CAST(UnitCost AS FLOAT) AS UnitCost, CartonBarcode, UnitsPerCarton
  FROM dbo.Products`;

function fromRow(r) {
  return {
    id: String(r.ProductId),
    name: r.ProductName,
    quantity: r.Quantity,
    mfgDate: fromSqlDate(r.Mfg, r.MfgMonthOnly),
    expiryDate: fromSqlDate(r.Expiry, r.ExpiryMonthOnly),
    bestBeforeDate: fromSqlDate(r.BestBefore, r.BestBeforeMonthOnly),
    barcode: r.Barcode || '',
    batchNo: r.BatchNo || '',
    category: r.Category || '',
    unitCost: r.UnitCost,
    cartonBarcode: r.CartonBarcode || '',
    unitsPerCarton: r.UnitsPerCarton,
    ocrText: r.OcrText || '',
    scanDate: new Date(r.Scanned).toISOString(),
    updatedAt: r.Updated ? new Date(r.Updated).toISOString() : null,
  };
}

/** An error whose message can be shown to the user, with an HTTP status. */
export class StoreError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function values(p) {
  const product = { ...p, quantity: Number(p?.quantity ?? 1) };
  if (typeof product.name !== 'string') throw new StoreError(400, 'Product name is required.');
  const first = Object.values(validateProduct(product).errors)[0];
  if (first) throw new StoreError(400, first);
  const mfg = toSqlDate(product.mfgDate, false);
  const exp = toSqlDate(product.expiryDate, true);
  const bb = toSqlDate(product.bestBeforeDate, true);
  return [product.name.trim(), product.quantity, mfg.date, exp.date, bb.date, mfg.monthOnly, exp.monthOnly, bb.monthOnly,
    text(product.barcode), text(product.batchNo), text(product.category),
    numberOrNull(product.unitCost), text(product.cartonBarcode), numberOrNull(product.unitsPerCarton)];
}

const numberOrNull = (v) => ([undefined, null, ''].includes(v) ? null : Number(v));
const text = (v) => String(v ?? '').trim() || null;

function productId(id) {
  if (!/^\d{1,9}$/.test(id)) throw new StoreError(404, 'Product not found.');
  return Number(id);
}

export function createSqlServerStore({ host, database = 'ExpiryGuard', driver = 'ODBC Driver 18 for SQL Server' }) {
  if (!/^[\w.\\,:()-]+$/.test(host)) throw new Error(`SQLSERVER_HOST is not a valid server name: ${host}`);
  if (!/^[\w-]{1,100}$/.test(database)) throw new Error('SQLSERVER_DATABASE may only contain letters, digits, _ and -');
  if (!/^[\w .-]+$/.test(driver)) throw new Error('SQLSERVER_DRIVER is not a valid driver name');

  const connection = (db) =>
    `Driver={${driver}};Server=${host};Database={${db}};Trusted_Connection=yes;TrustServerCertificate=yes;`;

  async function run(db, sql, params = []) {
    let driverModule;
    try {
      driverModule = (await import('msnodesqlv8')).default;
    } catch {
      throw new StoreError(503, 'The SQL Server driver is not installed. Run npm install again.');
    }
    try {
      return (await driverModule.promises.query(connection(db), sql, params)).first || [];
    } catch (err) {
      console.error('[SQL Server]', err.message);
      throw new StoreError(503, `SQL Server (${host}): ${err.message.replace(/\[[^\]]*\]/g, '').trim()}`);
    }
  }

  // Create the database and table once; try again on the next request if it failed.
  let ready = null;
  function prepare() {
    ready ??= (async () => {
      await run('master', `IF DB_ID(N'${database}') IS NULL CREATE DATABASE [${database}]`);
      await run(database, await readFile(new URL('../database/sqlserver-schema.sql', import.meta.url), 'utf8'));
    })().catch((err) => {
      ready = null;
      throw err;
    });
    return ready;
  }

  async function query(sql, params) {
    await prepare();
    return run(database, sql, params);
  }

  async function get(id) {
    const rows = await query(`${SELECT} WHERE ProductId = ?`, [id]);
    if (!rows.length) throw new StoreError(404, 'Product not found.');
    return fromRow(rows[0]);
  }

  return {
    database,
    async list() {
      return (await query(`${SELECT} ORDER BY ScannedAt DESC, ProductId DESC`)).map(fromRow);
    },
    /** With p.localId (copied from the browser), a product that was already copied is skipped: returns null. */
    async add(p) {
      const localId = p?.localId ? String(p.localId).slice(0, 64) : null;
      const rows = await query(
        `INSERT INTO dbo.Products (ProductName, Quantity, MfgDate, ExpiryDate, BestBeforeDate,
           MfgMonthOnly, ExpiryMonthOnly, BestBeforeMonthOnly, Barcode, BatchNo, Category, UnitCost, CartonBarcode, UnitsPerCarton,
           OcrText, ScannedAt, LocalId)
         OUTPUT inserted.ProductId
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
         WHERE NOT EXISTS (SELECT 1 FROM dbo.Products WHERE LocalId = ?)`,
        [...values(p), String(p.ocrText || ''), toLocalTime(p.scanDate), localId, localId]
      );
      return rows.length ? get(rows[0].ProductId) : null;
    },
    async update(id, p) {
      const key = productId(id);
      await query(
        `UPDATE dbo.Products SET ProductName = ?, Quantity = ?, MfgDate = ?, ExpiryDate = ?, BestBeforeDate = ?,
           MfgMonthOnly = ?, ExpiryMonthOnly = ?, BestBeforeMonthOnly = ?,
           Barcode = ?, BatchNo = ?, Category = ?, UnitCost = ?, CartonBarcode = ?, UnitsPerCarton = ?, UpdatedAt = ? WHERE ProductId = ?`,
        [...values(p), toLocalTime(), key]
      );
      return get(key);
    },
    async remove(id) {
      await query('DELETE FROM dbo.Products WHERE ProductId = ?', [productId(id)]);
    },
    /** The newest 10,000 stock actions. */
    async actions() {
      const rows = await query(`SELECT TOP 10000 ActionId, ProductId, ActionType, Quantity, Note,
        CONVERT(char(23), CreatedAt, 126) AS Created FROM dbo.StockActions ORDER BY CreatedAt DESC, ActionId DESC`);
      return rows.map((r) => ({
        id: String(r.ActionId), productId: String(r.ProductId), type: r.ActionType, quantity: r.Quantity, note: r.Note,
        createdAt: new Date(r.Created).toISOString(),
      }));
    },
    /** Change the quantity and record why, together. Never goes below zero. */
    async recordAction(id, a) {
      const key = productId(id);
      const problem = validateAction(a || {});
      if (problem) throw new StoreError(400, problem);
      const effect = ACTION_EFFECT[a.type];
      const quantity = effect ? Number(a.quantity) : 0;
      await get(key);
      const rows = await query(
        `SET NOCOUNT ON; SET XACT_ABORT ON;
         DECLARE @id INT = ?, @change INT = ?, @ok INT, @action INT;
         BEGIN TRAN;
         UPDATE dbo.Products SET Quantity = Quantity + @change, UpdatedAt = CASE WHEN @change = 0 THEN UpdatedAt ELSE SYSDATETIME() END
           WHERE ProductId = @id AND Quantity + @change >= 0;
         SET @ok = @@ROWCOUNT;
         IF @ok = 1 INSERT INTO dbo.StockActions (ProductId, ActionType, Quantity, Note) VALUES (@id, ?, ?, ?);
         IF @ok = 1 SET @action = SCOPE_IDENTITY();
         COMMIT;
         SELECT @ok AS Ok, @action AS ActionId;`,
        [key, effect * quantity, a.type, quantity, String(a.note || '').slice(0, 200)]
      );
      if (!rows[0]?.Ok) throw new StoreError(400, 'There are not that many units in stock.');
      return { id: String(rows[0].ActionId) };
    },
    /** Take back an action: the quantity goes back and the action is deleted, together. */
    async undoAction(id) {
      const [a] = await query('SELECT ActionType, Quantity FROM dbo.StockActions WHERE ActionId = ?', [productId(id)]);
      if (!a) throw new StoreError(404, 'This was already undone.');
      const rows = await query(
        `SET NOCOUNT ON; SET XACT_ABORT ON;
         DECLARE @action INT = ?, @change INT = ?, @product INT, @ok INT = 0;
         BEGIN TRAN;
         SELECT @product = ProductId FROM dbo.StockActions WITH (UPDLOCK) WHERE ActionId = @action;
         UPDATE dbo.Products SET Quantity = Quantity - @change, UpdatedAt = SYSDATETIME()
           WHERE ProductId = @product AND Quantity - @change >= 0;
         SET @ok = @@ROWCOUNT;
         IF @ok = 1 DELETE FROM dbo.StockActions WHERE ActionId = @action;
         COMMIT;
         SELECT @ok AS Ok;`,
        [Number(id), ACTION_EFFECT[a.ActionType] * a.Quantity]
      );
      if (!rows[0]?.Ok) throw new StoreError(400, 'Some of these units have already left the stock, so this cannot be undone.');
    },
  };
}
