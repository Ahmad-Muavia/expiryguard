// Everything that is only read: dashboards, analytics, activity, notifications. All figures come from
// the recorded stock, sales and money; nothing is stored twice.
import { ACTION_LABELS, NEAR_EXPIRY, OPEN_TASKS } from '../../shared/platform.js';
import { AppError } from '../db.js';
import { addDays, dateOf, dateText, idOf, stamp, timeText } from './common.js';
import { batchById, readBatches } from './stock.js';
import { listTasks } from './tasks.js';

const round = (n) => Math.round(n * 100) / 100;
const sum = (list, f) => list.reduce((s, x) => s + (f(x) || 0), 0);

export async function listBatches(db, ctx) {
  const day = dateOf(ctx.now);
  const batches = await readBatches(db.query, ctx.storeId, day);
  const advice = new Map((await db.query('SELECT BatchId, Action, Reason, Confidence, DailySales, ExpectedSales, UnsoldUnits FROM store.Recommendations WHERE StoreId = ? AND IsCurrent = 1', [ctx.storeId]))
    .map((r) => [r.BatchId, { action: r.Action, reason: r.Reason, confidence: r.Confidence, perDay: r.DailySales, expected: r.ExpectedSales, unsold: r.UnsoldUnits }]));
  return batches.map((b) => ({ ...b, advice: advice.get(b.id) || null }));
}

export async function batchDetails(db, ctx, id) {
  const batch = await batchById(db.query, ctx, id);
  const [advice] = await db.query('SELECT Action AS action, Reason AS reason, Confidence AS confidence, DailySales AS perDay, ExpectedSales AS expected, UnsoldUnits AS unsold FROM store.Recommendations WHERE BatchId = ? AND IsCurrent = 1', [batch.id]);
  const movements = await db.query(`SELECT m.MovementId AS id, m.Type AS type, m.FromZone AS fromZone, m.ToZone AS toZone, m.Quantity AS quantity, u.FullName AS employee, ${timeText('m.CreatedAt')} AS at, m.Notes AS notes, m.TaskId AS taskId, m.SaleId AS saleId
    FROM store.StockMovements m JOIN store.Users u ON u.UserId = m.UserId WHERE m.BatchId = ? ORDER BY m.MovementId DESC`, [batch.id]);
  const receipts = await db.query(`SELECT r.ReceiptId AS id, ${dateText('r.ReceivedDate')} AS receivedDate, r.Quantity AS quantity, r.Cartons AS cartons, r.UnitsPerCarton AS unitsPerCarton, r.UnitCost AS unitCost, r.Source AS source, s.Name AS supplier, u.FullName AS employee
    FROM store.Receipts r JOIN store.Users u ON u.UserId = r.UserId LEFT JOIN store.Suppliers s ON s.SupplierId = r.SupplierId WHERE r.BatchId = ? ORDER BY r.ReceiptId DESC`, [batch.id]);
  const [{ OcrText }] = await db.query('SELECT OcrText FROM store.Batches WHERE BatchId = ?', [batch.id]);
  return { batch: { ...batch, advice: advice || null }, movements, receipts, tasks: await listTasks(db, ctx, { batchId: batch.id }), ocrText: OcrText || '' };
}

export async function operatorSummary(db, ctx) {
  const today = dateOf(ctx.now);
  const [t] = await db.query(`SELECT COUNT(*) AS deliveries, COUNT(DISTINCT b.ProductId) AS products, COALESCE(SUM(r.Quantity), 0) AS units,
      (SELECT COUNT(*) FROM store.Batches WHERE StoreId = ? AND CAST(CreatedAt AS DATE) = ?) AS batches,
      (SELECT COUNT(*) FROM store.Batches WHERE StoreId = ? AND DateVerified = 0) AS toVerify
    FROM store.Receipts r JOIN store.Batches b ON b.BatchId = r.BatchId WHERE r.StoreId = ? AND CAST(r.CreatedAt AS DATE) = ?`, [ctx.storeId, today, ctx.storeId, ctx.storeId, today]);
  const receipts = await db.query(`SELECT TOP 300 r.ReceiptId AS id, r.BatchId AS batchId, b.BatchCode AS batch, p.Name AS product, r.Quantity AS quantity, r.Cartons AS cartons, r.UnitsPerCarton AS unitsPerCarton, r.UnitCost AS unitCost,
      s.Name AS supplier, ${dateText('b.ExpiryDate')} AS expiryDate, ${timeText('r.CreatedAt')} AS at, r.Source AS source, u.FullName AS employee
    FROM store.Receipts r JOIN store.Batches b ON b.BatchId = r.BatchId JOIN store.Products p ON p.ProductId = b.ProductId JOIN store.Users u ON u.UserId = r.UserId LEFT JOIN store.Suppliers s ON s.SupplierId = r.SupplierId
    WHERE r.StoreId = ? ORDER BY r.ReceiptId DESC`, [ctx.storeId]);
  return { today: t, receipts };
}

/** Units sold per batch and day, for the reorder plan. */
export const dailySales = (db, ctx, days = 90) => db.query(`SELECT i.BatchId AS batchId, CONVERT(char(10), s.SoldAt, 23) AS day, SUM(i.Quantity - i.ReturnedQuantity) AS units
  FROM store.SaleItems i JOIN store.Sales s ON s.SaleId = i.SaleId WHERE s.StoreId = ? AND s.SoldAt >= ? GROUP BY i.BatchId, CONVERT(char(10), s.SoldAt, 23) HAVING SUM(i.Quantity - i.ReturnedQuantity) > 0`, [ctx.storeId, dateOf(addDays(ctx.now, -days))]);

const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || '') && !Number.isNaN(Date.parse(s));

/** The management dashboard. f: { from, to, categoryId, productId, batchId, supplierId, expiryStatus, zone, taskStatus } */
export async function analytics(db, ctx, f) {
  const today = dateOf(ctx.now);
  const to = isDate(f.to) && f.to <= today ? f.to : today;
  const from = isDate(f.from) ? f.from : dateOf(addDays(ctx.now, -29));
  if (from > to) throw new AppError(400, 'The start date is after the end date.');
  const all = await listBatches(db, ctx);
  const zones = { WAREHOUSE: 'warehouse', SHELF: 'shelf', QUARANTINE: 'quarantined' };
  const batches = all.filter((b) => (!f.categoryId || b.categoryId === Number(f.categoryId)) && (!f.productId || b.productId === Number(f.productId)) && (!f.batchId || b.id === Number(f.batchId))
    && (!f.supplierId || b.supplierId === Number(f.supplierId)) && (!f.expiryStatus || b.expiryStatus === f.expiryStatus) && (!zones[f.zone] || b[zones[f.zone]] > 0));
  const byId = new Map(batches.map((b) => [b.id, b]));
  const ours = (rows) => rows.filter((r) => byId.has(r.BatchId));
  const sellable = (b) => (f.zone === 'SHELF' ? b.shelf : f.zone === 'WAREHOUSE' ? b.warehouse : f.zone === 'QUARANTINE' ? 0 : b.warehouse + b.shelf);
  const units = (b) => (zones[f.zone] ? b[zones[f.zone]] : b.remaining);
  const cost = (n, b) => n * (b.unitCost || 0);

  const monthStart = `${today.slice(0, 7)}-01`;
  const oldest = from < monthStart ? from : monthStart;
  const until = `${dateOf(addDays(ctx.now, 1))}`;
  const sales = ours(await db.query(`SELECT CONVERT(char(10), s.SoldAt, 23) AS Day, i.BatchId, SUM(i.Quantity - i.ReturnedQuantity) AS Units, SUM((i.Quantity - i.ReturnedQuantity) * i.UnitPrice) AS Revenue,
      SUM(CASE WHEN i.ListPrice > i.UnitPrice THEN (i.Quantity - i.ReturnedQuantity) * (i.ListPrice - i.UnitPrice) ELSE 0 END) AS Discount, SUM((i.Quantity - i.ReturnedQuantity) * i.UnitCost) AS Cost
    FROM store.SaleItems i JOIN store.Sales s ON s.SaleId = i.SaleId WHERE s.StoreId = ? AND s.SoldAt >= ? AND s.SoldAt < ? GROUP BY CONVERT(char(10), s.SoldAt, 23), i.BatchId`, [ctx.storeId, oldest, until]));
  const inRange = (day) => day >= from && day <= to;
  const ranged = sales.filter((r) => inRange(r.Day));
  const money = ours(await db.query(`SELECT Kind, BatchId, Quantity, Amount, CONVERT(char(10), CreatedAt, 23) AS Day FROM store.FinancialRecords WHERE StoreId = ? AND CreatedAt >= ? AND CreatedAt < ?`, [ctx.storeId, from, until])).filter((r) => inRange(r.Day));
  const of = (kind) => sum(money.filter((r) => r.Kind === kind), (r) => r.Amount);
  const returns = ours(await db.query(`SELECT BatchId, Quantity, Cost, ExpectedCredit, CreditAmount, Status, CONVERT(char(10), SentAt, 23) AS Day FROM store.SupplierReturns WHERE StoreId = ?`, [ctx.storeId]));
  const allTasks = ours((await db.query(`SELECT t.TaskId, t.BatchId, t.Action, t.Status, t.DueAt, u.FullName, CONVERT(char(10), t.CreatedAt, 23) AS Created, CONVERT(char(10), t.CompletedAt, 23) AS Completed,
      CASE WHEN t.CompletedAt <= t.DueAt THEN 1 ELSE 0 END AS OnTime, CASE WHEN t.DueAt < ? THEN 1 ELSE 0 END AS IsLate
    FROM store.Tasks t LEFT JOIN store.Users u ON u.UserId = COALESCE(t.CompletedBy, t.AssignedTo) WHERE t.StoreId = ?`, [stamp(ctx.now), ctx.storeId])))
    .filter((t) => !f.taskStatus || t.Status === f.taskStatus || (f.taskStatus === 'OVERDUE' && t.IsLate && OPEN_TASKS.includes(t.Status)));
  const open = allTasks.filter((t) => OPEN_TASKS.includes(t.Status));
  const finished = allTasks.filter((t) => t.Status === 'COMPLETED' && t.Completed && inRange(t.Completed));

  const near = batches.filter((b) => NEAR_EXPIRY.includes(b.expiryStatus));
  const expired = batches.filter((b) => b.expiryStatus === 'EXPIRED');
  const unsold = (b) => (b.advice ? Math.min(b.advice.unsold, sellable(b)) : 0);
  const estimated = (b) => (NEAR_EXPIRY.includes(b.expiryStatus) ? cost(unsold(b), b) : 0);
  const realized = of('WRITE_OFF') + of('RETURN_COST') - of('SUPPLIER_CREDIT');
  const within = (days) => { const list = batches.filter((b) => b.daysLeft !== null && b.dateVerified && b.daysLeft >= 0 && b.daysLeft <= days && sellable(b) > 0); return { days, batches: list.length, units: sum(list, sellable), cost: round(sum(list, (b) => cost(sellable(b), b))) }; };

  // One entry per day or, for long periods, per month; days without a sale count as 0.
  const byMonth = Date.parse(to) - Date.parse(from) > 92 * 86400000;
  const keyOf = (day) => (byMonth ? day.slice(0, 7) : day);
  const steps = [];
  for (let d = new Date(`${from}T00:00:00`); dateOf(d) <= to; d = addDays(d, 1)) if (steps.at(-1) !== keyOf(dateOf(d))) steps.push(keyOf(dateOf(d)));
  const over = (rows, fields) => {
    const map = new Map(steps.map((s) => [s, Object.fromEntries(Object.keys(fields).map((k) => [k, 0]))]));
    for (const r of rows) for (const [k, get] of Object.entries(fields)) map.get(keyOf(r.Day))[k] += get(r) || 0;
    return steps.map((s) => ({ date: s, ...Object.fromEntries(Object.entries(map.get(s)).map(([k, v]) => [k, round(v)])) }));
  };
  const group = (list, key, make) => {
    const map = new Map();
    for (const x of list) map.set(key(x), [...(map.get(key(x)) || []), x]);
    return [...map].map(([k, rows]) => make(k, rows));
  };
  const soldBy = new Map();
  for (const r of ranged) soldBy.set(byId.get(r.BatchId).productId, (soldBy.get(byId.get(r.BatchId).productId) || 0) + r.Units);
  const days = steps.length && !byMonth ? steps.length : Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1;

  return {
    from, to, byMonth,
    kpis: {
      units: sum(batches, units), value: round(sum(batches, (b) => cost(units(b), b))), withoutCost: batches.filter((b) => b.unitCost === null && units(b) > 0).length,
      warehouse: sum(batches, (b) => b.warehouse), shelf: sum(batches, (b) => b.shelf), quarantined: sum(batches, (b) => b.quarantined),
      soldToday: sum(sales.filter((r) => r.Day === today), (r) => r.Units), soldMonth: sum(sales.filter((r) => r.Day >= monthStart), (r) => r.Units),
      soldRange: sum(ranged, (r) => r.Units), revenue: round(sum(ranged, (r) => r.Revenue)), profit: round(sum(ranged, (r) => r.Revenue - (r.Cost || 0))),
      nearUnits: sum(near, sellable), criticalUnits: sum(near.filter((b) => b.expiryStatus !== 'SOON'), sellable), expiredUnits: sum(expired, units),
      exposure: round(sum(near, (b) => cost(sellable(b), b))), estimatedLoss: round(sum(near, estimated)), uncertainLoss: round(sum(near.filter((b) => b.advice?.confidence === 'LOW'), estimated)),
      expiredValue: round(sum(expired, (b) => cost(units(b), b))), writtenOff: round(of('WRITE_OFF')), returnCost: round(of('RETURN_COST')), recovered: round(of('SUPPLIER_CREDIT')), realizedLoss: round(realized),
      awaitingCredit: round(sum(returns.filter((r) => r.Status === 'SENT'), (r) => r.ExpectedCredit)), stockDifference: round(of('STOCK_DIFFERENCE')), discountImpact: round(sum(ranged, (r) => r.Discount)),
      approvals: open.filter((t) => t.Status === 'AWAITING_APPROVAL').length, openTasks: open.length, overdueTasks: open.filter((t) => t.IsLate).length, completedTasks: finished.length,
    },
    salesOverTime: over(ranged, { units: (r) => r.Units, revenue: (r) => r.Revenue }),
    lossOverTime: over(money, { writtenOff: (r) => (r.Kind === 'WRITE_OFF' ? r.Amount : 0), unrecovered: (r) => (r.Kind === 'RETURN_COST' ? r.Amount : r.Kind === 'SUPPLIER_CREDIT' ? -r.Amount : 0) }),
    categories: group(batches, (b) => b.categoryId, (id, list) => ({
      id, name: list[0].category, units: sum(list, units), warehouse: sum(list, (b) => b.warehouse), shelf: sum(list, (b) => b.shelf), quarantined: sum(list, (b) => b.quarantined),
      value: round(sum(list, (b) => cost(units(b), b))), estimatedLoss: round(sum(list, estimated)), sold: sum(ranged.filter((r) => byId.get(r.BatchId).categoryId === id), (r) => r.Units),
    })).sort((a, b) => b.units - a.units),
    statuses: group(batches.filter((b) => units(b) > 0), (b) => b.expiryStatus, (status, list) => ({ status, batches: list.length, units: sum(list, units), value: round(sum(list, (b) => cost(units(b), b))) })),
    expiring: [within(7), within(15), within(30)],
    products: group(batches, (b) => b.productId, (id, list) => ({ id, name: list[0].productName, category: list[0].category, sold: soldBy.get(id) || 0, perDay: round((soldBy.get(id) || 0) / days), stock: sum(list, sellable) }))
      .filter((p) => p.sold > 0 || p.stock > 0).sort((a, b) => b.sold - a.sold || a.stock - b.stock),
    returns: ['SENT', 'CREDITED', 'REFUSED'].map((status) => { const list = returns.filter((r) => r.Status === status && inRange(r.Day)); return { status, count: list.length, units: sum(list, (r) => r.Quantity), cost: round(sum(list, (r) => r.Cost)), credit: round(sum(list, (r) => (status === 'SENT' ? r.ExpectedCredit : r.CreditAmount))) }; }),
    staff: group(finished.filter((t) => t.FullName), (t) => t.FullName, (name, list) => ({ name, completed: list.length, onTime: sum(list, (t) => t.OnTime) })).sort((a, b) => b.completed - a.completed),
    actions: group([...open, ...finished], (t) => t.Action, (action, list) => ({ action, label: ACTION_LABELS[action], open: list.filter((t) => t.Status !== 'COMPLETED').length, completed: list.filter((t) => t.Status === 'COMPLETED').length })).sort((a, b) => b.open + b.completed - a.open - a.completed),
  };
}

export async function activity(db, ctx, { userId, before } = {}) {
  return db.query(`SELECT TOP 200 a.AuditId AS id, ${timeText('a.CreatedAt')} AS at, COALESCE(u.FullName, N'ExpiryGuard') AS employee, u.RoleCode AS role, a.Action AS action, a.Entity AS entity, a.EntityId AS entityId, a.Detail AS detail
    FROM store.AuditLog a LEFT JOIN store.Users u ON u.UserId = a.UserId WHERE a.StoreId = ? AND (? = 0 OR a.UserId = ?) AND (? = 0 OR a.AuditId < ?) ORDER BY a.AuditId DESC`,
  [ctx.storeId, Number(userId) || 0, Number(userId) || 0, Number(before) || 0, Number(before) || 0]);
}

export async function listMovements(db, ctx, { type, from, to } = {}) {
  return db.query(`SELECT TOP 20000 m.MovementId AS id, ${timeText('m.CreatedAt')} AS at, m.Type AS type, m.FromZone AS fromZone, m.ToZone AS toZone, m.Quantity AS quantity, b.BatchCode AS batch, m.BatchId AS batchId, p.Name AS product, u.FullName AS employee,
      m.TaskId AS taskId, m.SaleId AS saleId, m.Notes AS notes
    FROM store.StockMovements m JOIN store.Batches b ON b.BatchId = m.BatchId JOIN store.Products p ON p.ProductId = b.ProductId JOIN store.Users u ON u.UserId = m.UserId
    WHERE m.StoreId = ? AND (? = '' OR m.Type = ?) AND m.CreatedAt >= ? AND m.CreatedAt < DATEADD(DAY, 1, CAST(? AS DATETIME2)) ORDER BY m.MovementId DESC`,
  [ctx.storeId, type || '', type || '', isDate(from) ? from : '2000-01-01', isDate(to) ? to : dateOf(ctx.now)]);
}

// ---------------------------------------------------------------------------
// Notifications
// ---------------------------------------------------------------------------
const MINE = 'n.StoreId = ? AND (n.UserId = ? OR (n.UserId IS NULL AND n.RoleCode = ?))';
const mineParams = (ctx) => [ctx.storeId, ctx.userId, ctx.role];

export async function listNotifications(db, ctx) {
  const rows = await db.query(`SELECT TOP 150 n.NotificationId, n.Kind, n.Title, n.Body, n.Link, ${timeText('n.CreatedAt')} AS Created, CASE WHEN r.UserId IS NULL THEN 0 ELSE 1 END AS IsRead
    FROM store.Notifications n LEFT JOIN store.NotificationReads r ON r.NotificationId = n.NotificationId AND r.UserId = ? WHERE ${MINE} ORDER BY n.CreatedAt DESC, n.NotificationId DESC`, [ctx.userId, ...mineParams(ctx)]);
  return rows.map((r) => ({ id: r.NotificationId, kind: r.Kind, title: r.Title, body: r.Body, link: r.Link, at: r.Created, read: !!r.IsRead }));
}
export async function readNotifications(db, ctx, { id, unread }) {
  const one = id ? idOf(id, 'Notification') : 0;
  if (unread) await db.query('DELETE FROM store.NotificationReads WHERE UserId = ? AND NotificationId = ?', [ctx.userId, one]);
  else await db.query(`INSERT INTO store.NotificationReads (NotificationId, UserId, ReadAt) SELECT n.NotificationId, ?, ? FROM store.Notifications n WHERE ${MINE} AND (? = 0 OR n.NotificationId = ?)
    AND NOT EXISTS (SELECT 1 FROM store.NotificationReads r WHERE r.NotificationId = n.NotificationId AND r.UserId = ?)`, [ctx.userId, stamp(ctx.now), ...mineParams(ctx), one, one, ctx.userId]);
  return { ok: true };
}
/** A cheap answer the browser asks for every few seconds: `version` changes when anything changed. */
export async function pulse(db, ctx) {
  const [r] = await db.query(`SELECT (SELECT MAX(AuditId) FROM store.AuditLog WHERE StoreId = ?) AS a, (SELECT MAX(NotificationId) FROM store.Notifications WHERE StoreId = ?) AS n, (SELECT MAX(UpdatedAt) FROM store.Recommendations WHERE StoreId = ?) AS r,
    (SELECT COUNT(*) FROM store.Notifications n WHERE ${MINE} AND NOT EXISTS (SELECT 1 FROM store.NotificationReads x WHERE x.NotificationId = n.NotificationId AND x.UserId = ?)) AS unread`,
  [ctx.storeId, ctx.storeId, ctx.storeId, ...mineParams(ctx), ctx.userId]);
  return { version: `${r.a}.${r.n}.${r.r ? new Date(r.r).getTime() : 0}`, unread: r.unread };
}
