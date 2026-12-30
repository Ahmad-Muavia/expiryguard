// Smoke test for the Postgres port. Spins up @electric-sql/pglite (in-process Postgres), runs the
// migration, and exercises the T-SQL → Postgres translator against the real query shapes used in
// server/services/. No network, no system install. Run: node scripts/test-db-pg.mjs
import { createPgDb, translate, bindParams } from '../server/db-pg.js';

let pass = 0, fail = 0;
function test(name, fn) {
  return Promise.resolve(fn()).then(() => { pass++; console.log('  ok  ', name); },
    (err) => { fail++; console.error('  FAIL', name, '\n   ', err.message); });
}
function eq(actual, expected, label) {
  if (actual !== expected) throw new Error(`${label}\n    got:      ${actual}\n    expected: ${expected}`);
}
function ok(cond, label) { if (!cond) throw new Error(label); }

console.log('--- translator unit tests ---');

await test('? → $N placeholders', () => {
  const { sql } = bindParams('SELECT * FROM t WHERE a = ? AND b = ?', [1, 2]);
  eq(sql, 'SELECT * FROM t WHERE a = $1 AND b = $2', 'bindParams');
});
await test('SYSDATETIME/GETDATE → CURRENT_TIMESTAMP', () => {
  eq(translate('SELECT SYSDATETIME()'), 'SELECT CURRENT_TIMESTAMP', 'sysdatetime');
  eq(translate('WHERE a < GETDATE()'), 'WHERE a < CURRENT_TIMESTAMP', 'getdate');
});
await test('ISNULL → COALESCE', () => {
  ok(translate('ISNULL(x, 0)').includes('COALESCE(x, 0)'), 'isnull');
});
await test('TOP N → LIMIT N', () => {
  ok(translate('SELECT TOP 10 x FROM t').endsWith(' LIMIT 10'), 'top');
  ok(translate('SELECT TOP 1 1 AS x FROM store.Users').endsWith(' LIMIT 1'), 'top 1 users');
});
await test('DATEADD/DATEDIFF', () => {
  ok(translate('DATEADD(DAY, 1, x)').includes("INTERVAL '1 day'"), 'dateadd day');
  ok(translate('DATEADD(MINUTE, 15, SYSDATETIME())').includes("INTERVAL '1 minute'"), 'dateadd minute');
  ok(translate('DATEDIFF(DAY, a, b)').includes('::date - ') || translate('DATEDIFF(DAY, a, b)').includes('::date -'), 'datediff day');
});
await test('CROSS APPLY → CROSS JOIN LATERAL', () => {
  const t = translate('FROM a CROSS APPLY (SELECT 1 AS x) q');
  ok(t.includes('CROSS JOIN LATERAL'), 'cross apply: ' + t);
  ok(t.includes(' q'), 'alias preserved: ' + t);
});
await test('OUTER APPLY → LEFT JOIN LATERAL ... ON TRUE', () => {
  const t = translate('FROM a OUTER APPLY (SELECT 1 AS x) q');
  ok(t.includes('LEFT JOIN LATERAL'), 'outer apply: ' + t);
  ok(t.includes('ON TRUE'), 'on true: ' + t);
});
await test('OUTPUT inserted.X VALUES → RETURNING X', () => {
  const t = translate('INSERT INTO store.Stores (Name, IsDemo) OUTPUT inserted.StoreId VALUES (?, ?)');
  ok(/VALUES \(\?, \?\) RETURNING "?StoreId"?/.test(t), 'returning: ' + t);
});
await test('UPDATE ... OUTPUT inserted.X WHERE → RETURNING X', () => {
  const t = translate('UPDATE store.InventoryBalances SET Quantity = Quantity - ? OUTPUT inserted.Quantity WHERE BatchId = ? AND Zone = ?');
  ok(/WHERE .* RETURNING "?Quantity"?/.test(t), 'returning: ' + t);
});
await test('Identifiers: PascalCase → "quoted"', () => {
  eq(quotedSample('SELECT StoreId FROM store.Stores WHERE IsActive = 1'),
     'SELECT "StoreId" FROM store."Stores" WHERE "IsActive" = 1', 'identifiers');
});
await test('Identifiers: bracketed [X] → "X"', () => {
  ok(translate('SELECT [Percent] FROM store.Discounts').includes('"Percent"'), 'brackets');
});
await test('CONVERT ISO date', () => {
  ok(translate('CONVERT(char(10), x, 23)').includes("TO_CHAR(x, 'YYYY-MM-DD')"), 'iso date');
});
await test('STRING_AGG WITHIN GROUP → ORDER BY', () => {
  const t = translate("STRING_AGG(CAST(x.Name AS NVARCHAR(MAX)), N', ') WITHIN GROUP (ORDER BY x.Name)");
  ok(t.includes('ORDER BY'), 'within group: ' + t);
  ok(!t.includes('WITHIN'), 'within gone: ' + t);
});

function quotedSample(s) { return translate(s); }

console.log('\n--- migration + live query tests (pglite) ---');
const db = createPgDb({ driver: 'pglite', connectionString: 'memory://' });

await test('migration runs clean', async () => {
  await db.prepare();
  const schemas = await db.raw("SELECT nspname FROM pg_namespace WHERE nspname = 'store'");
  ok(schemas.length === 1, 'store schema exists');
});
await test('create a store, user, product, batch end-to-end', async () => {
  const [store] = await db.query('INSERT INTO store.Stores (Name, IsDemo) OUTPUT inserted.StoreId VALUES (?, ?)', ['Demo', 0]);
  ok(store.StoreId > 0, 'store inserted');
  await db.query('INSERT INTO store.Categories (StoreId, Name) VALUES (?, ?)', [store.StoreId, 'Dairy']);
  const [cat] = await db.query('SELECT TOP 1 CategoryId FROM store.Categories WHERE StoreId = ?', [store.StoreId]);
  ok(cat.CategoryId > 0, 'category found: ' + JSON.stringify(cat));
  const [user] = await db.query(
    'INSERT INTO store.Users (StoreId, Username, FullName, Phone, RoleCode, PasswordHash, MustChangePassword) OUTPUT inserted.UserId VALUES (?, ?, ?, ?, ?, ?, ?)',
    [store.StoreId, 'admin', 'Admin', '', 'MANAGEMENT', 'x', 0]);
  ok(user.UserId > 0, 'user inserted');
  const [product] = await db.query(
    `INSERT INTO store.Products (StoreId, CategoryId, Name, Sku, CreatedBy, CreatedAt) OUTPUT inserted.ProductId VALUES (?, ?, ?, ?, ?, SYSDATETIME())`,
    [store.StoreId, cat.CategoryId, 'Milk 1L', 'MLK-001', user.UserId]);
  ok(product.ProductId > 0, 'product inserted');
  const [batch] = await db.query(
    `INSERT INTO store.Batches (StoreId, ProductId, SupplierId, LotNumber, MfgDate, ExpiryDate, DateVerified, ReceivedDate, InitialQuantity, UnitCost, UnitPrice, WarehouseLocationId, ShelfLocationId, OcrText, LegacyId, DateKind, MfgMonthOnly, ExpiryMonthOnly, CreatedBy, CreatedAt)
     OUTPUT inserted.BatchId VALUES (?, ?, NULL, NULL, '2026-01-01', '2027-01-01', 1, '2026-12-01', 50, 1.50, 2.00, NULL, NULL, NULL, NULL, 'EXP', 0, 0, ?, SYSDATETIME())`,
    [store.StoreId, product.ProductId, user.UserId]);
  ok(batch.BatchId > 0, 'batch inserted');
  // BatchCode is generated.
  const [b] = await db.query('SELECT BatchCode FROM store.Batches WHERE BatchId = ?', [batch.BatchId]);
  ok(b.BatchCode?.startsWith('B'), 'batchcode generated: ' + b.BatchCode);
});
await test('BatchesOn TVF returns a row for today', async () => {
  const rows = await db.query('SELECT BatchId, ProductName, DaysLeft, ExpiryStatus, StockStatus FROM store.BatchesOn(?, ?) WHERE BatchId > 0', [1, '2026-12-30']);
  ok(rows.length >= 1, 'batchesOn rows: ' + rows.length);
  ok(typeof rows[0].DaysLeft === 'number', 'daysleft is number: ' + JSON.stringify(rows[0]));
});
await test('CROSS APPLY in services reads batches', async () => {
  // Mirror of readBatches: SELECT ... FROM store.BatchesOn(?, ?) WHERE Expiry filter
  const rows = await db.query('SELECT BatchId, ProductName FROM store.BatchesOn(?, ?) WHERE DaysLeft > ?', [1, '2026-12-30', -1000]);
  ok(rows.length >= 1, 'readBatches shape: ' + rows.length);
});
await test('append-only trigger refuses UPDATE on StockMovements', async () => {
  await db.query(`INSERT INTO store.InventoryBalances (BatchId, Zone, Quantity) VALUES (?, ?, ?)`, [1, 'WAREHOUSE', 50]);
  await db.query(`INSERT INTO store.StockMovements (StoreId, BatchId, Type, FromZone, ToZone, Quantity, UserId, CreatedAt) VALUES (?, ?, ?, NULL, ?, ?, ?, SYSDATETIME())`,
    [1, 1, 'RECEIPT', 'WAREHOUSE', 50, 1]);
  let threw = false;
  try { await db.query('UPDATE store.StockMovements SET Quantity = 1 WHERE MovementId = 1'); }
  catch (e) { threw = true; }
  ok(threw, 'update blocked');
});
await test('auth: login-fail increments with DATEADD(MINUTE, …)', async () => {
  const sql = `UPDATE store.Users SET FailedLogins = FailedLogins + 1,
    LockedUntil = CASE WHEN FailedLogins + 1 >= 5 THEN DATEADD(MINUTE, 15, SYSDATETIME()) ELSE LockedUntil END WHERE UserId = ?`;
  const t = translate(sql);
  ok(t.includes("INTERVAL '1 minute'"), 'dateadd minute: ' + t);
  ok(t.includes('"FailedLogins"'), 'col quoted: ' + t);
  await db.query(sql, [1]);
});
await test('engine: multi-statement DELETE with SYSDATETIME', async () => {
  await db.query('DELETE FROM store.Sessions WHERE ExpiresAt < SYSDATETIME(); DELETE FROM store.Requests WHERE CreatedAt < DATEADD(DAY, -7, SYSDATETIME());');
});
await test('report: SELECT TOP 300 + timeText + DATEADD in WHERE', async () => {
  const sql = `SELECT TOP 10 MovementId AS id, CONVERT(char(19), CreatedAt, 126) AS at FROM store.StockMovements WHERE StoreId = ? AND CreatedAt < DATEADD(DAY, 1, CAST(? AS DATETIME2))`;
  const rows = await db.query(sql, [1, '2026-12-31']);
  ok(Array.isArray(rows), 'rows returned: ' + rows.length);
  ok(!rows[0] || typeof rows[0].at === 'string', 'at is iso: ' + JSON.stringify(rows[0]));
});
await test('supplier list: OUTER APPLY + STRING_AGG + CONVERT', async () => {
  // Shape from services/catalog.js listSuppliers (abbreviated — ensures the translator holds up).
  await db.query('INSERT INTO store.Suppliers (StoreId, Name) VALUES (?, ?)', [1, 'Acme']);
  const sql = `SELECT s.*, r.Deliveries, p.Products
    FROM store.Suppliers s
    OUTER APPLY (SELECT COUNT(*) AS Deliveries FROM store.Receipts WHERE SupplierId = s.SupplierId) r
    OUTER APPLY (SELECT STRING_AGG(CAST(x.Name AS NVARCHAR(MAX)), N', ') WITHIN GROUP (ORDER BY x.Name) AS Products FROM (SELECT DISTINCT p.Name FROM store.Batches b JOIN store.Products p ON p.ProductId = b.ProductId WHERE b.SupplierId = s.SupplierId) x) p
    WHERE s.StoreId = ? ORDER BY s.Name`;
  const rows = await db.query(sql, [1]);
  ok(rows.length >= 1, 'suppliers: ' + rows.length);
});
await test('sp_getapplock → pg_advisory_xact_lock', async () => {
  // Must run inside a transaction, like lockStore() does.
  await db.transaction(async (q) => {
    const [row] = await q(
      `DECLARE @r INT; EXEC @r = sp_getapplock @Resource = ?, @LockMode = 'Exclusive', @LockOwner = 'Transaction', @LockTimeout = 15000; SELECT @r AS Result`,
      ['store:0']);
    ok(row && row.Result === 0, 'lockStore returns Result=0: ' + JSON.stringify(row));
  });
});
await test('OPENJSON(CAST(? AS NVARCHAR(MAX))) → jsonb_array_elements_text', async () => {
  const rows = await db.query(
    'SELECT value FROM OPENJSON(CAST(? AS NVARCHAR(MAX)))',
    [JSON.stringify(['a', 'b', 'c'])]);
  ok(rows.length === 3 && rows[0].value === 'a', 'rows: ' + JSON.stringify(rows));
});
await test('full setup flow (lockStore + inserts + audit) end-to-end', async () => {
  await db.transaction(async (q) => {
    await q(`DECLARE @r INT; EXEC @r = sp_getapplock @Resource = ?, @LockMode = 'Exclusive', @LockOwner = 'Transaction', @LockTimeout = 15000; SELECT @r AS Result`, ['store:0']);
    const [s] = await q('INSERT INTO store.Stores (Name, IsDemo) OUTPUT inserted.StoreId VALUES (?, ?)', ['FlowStore', 0]);
    await q('INSERT INTO store.Categories (StoreId, Name) VALUES (?, ?)', [s.StoreId, 'X']);
    const [u] = await q('INSERT INTO store.Users (StoreId, Username, FullName, Phone, RoleCode, PasswordHash, MustChangePassword) OUTPUT inserted.UserId VALUES (?, ?, ?, ?, ?, ?, ?)',
      [s.StoreId, 'owner', 'Owner', '', 'MANAGEMENT', 'scrypt$x$y', 0]);
    await q('INSERT INTO store.AuditLog (StoreId, UserId, Action, Entity, EntityId, Detail, CreatedAt) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [s.StoreId, u.UserId, 'store.setup', 'store', s.StoreId, 'set up', '2026-12-30T08:00:00']);
    ok(u.UserId > 0, 'full setup OK: user ' + u.UserId);
  });
});
await test('transaction commits + rollback', async () => {
  const before = (await db.query('SELECT COUNT(*) AS n FROM store.Categories')).map((r) => Number(r.n))[0];
  await db.transaction(async (q) => { await q('INSERT INTO store.Categories (StoreId, Name) VALUES (?, ?)', [1, 'Produce']); });
  const after = (await db.query('SELECT COUNT(*) AS n FROM store.Categories')).map((r) => Number(r.n))[0];
  ok(after === before + 1, `commit: ${before} → ${after}`);
  try {
    await db.transaction(async (q) => { await q('INSERT INTO store.Categories (StoreId, Name) VALUES (?, ?)', [1, 'Produce']); }); // dup
  } catch { /* expected */ }
  const after2 = (await db.query('SELECT COUNT(*) AS n FROM store.Categories')).map((r) => Number(r.n))[0];
  ok(after2 === after, `rollback kept count at ${after}`);
});

// The services on Postgres, as on the live site
import { batchDetails, listBatches, operatorSummary } from '../server/services/reports.js';
import { listSales, receive, sell, transfer } from '../server/services/stock.js';
import { listTasks } from '../server/services/tasks.js';
import { runEngine } from '../server/services/engine.js';
import { oldTableRecords } from '../server/services/migrate.js';
await test('delivery: dates, cartons and cost come back under the names the app reads', async () => {
  const ctx = { storeId: 1, userId: 1, role: 'OPERATOR', now: new Date() };
  const { batchId } = await receive(db, ctx, { product: { name: 'Yogurt', category: 'Dairy' }, quantity: 48, cartons: 4, unitsPerCarton: 12, unitCost: 10, unitPrice: 12, mfgDate: '2026-12-01', expiryDate: '2027-03-01' });
  const batch = (await listBatches(db, ctx)).find((b) => b.id === batchId);
  eq(batch.mfgDate, '2026-12-01', 'manufacturing date in the list');
  eq((await batchDetails(db, ctx, batchId)).batch.mfgDate, '2026-12-01', 'manufacturing date of the batch');
  const row = (await operatorSummary(db, ctx)).receipts.find((r) => r.batchId === batchId);
  ok(row && row.expiryDate === '2027-03-01' && row.unitsPerCarton === 12 && Number(row.unitCost) === 10, 'delivery row: ' + JSON.stringify(row));
});
await test('the expiry check creates tasks, and sales can be recorded and listed', async () => {
  const ctx = { storeId: 1, userId: 1, role: 'SHELF', now: new Date() };
  await runEngine(db, 1);
  const batch = (await listBatches(db, ctx)).find((b) => b.productName === 'Yogurt');
  ok((await listTasks(db, ctx)).some((t) => t.batchId === batch.id && t.action === 'PLACE'), 'placement task');
  await transfer(db, ctx, batch.id, { type: 'TO_SHELF', quantity: 20 });
  await sell(db, ctx, { items: [{ productId: batch.productId, quantity: 3 }] });
  const [sale] = await listSales(db, ctx);
  ok(sale.quantity === 3 && sale.unitPrice === 12, 'sale: ' + JSON.stringify(sale));
});
await test('numbers are numbers, yes/no is true or false', async () => {
  const [r] = await db.query('SELECT COUNT(*) AS Total, SUM(UnitCost) AS Cost, MIN(IsDemo) AS Demo FROM store.Batches b JOIN store.Stores s ON s.StoreId = b.StoreId WHERE s.IsDemo = ?', [false]);
  ok(typeof r.Total === 'number' && typeof r.Cost === 'number' && r.Demo === false, JSON.stringify(r));
});
await test('without records of the earlier version there is nothing to copy', async () => {
  eq((await oldTableRecords(db)).length, 0, 'old records');
});

await db.close();

console.log(`\n${pass} passed, ${fail} failed.`);
process.exit(fail ? 1 : 0);
