// The expiry check: runs at start, every hour and after every change of stock. It stores the current
// recommendation of each batch, creates and closes tasks, and announces new expiry stages once.
import { EXPIRY_LABELS, isSellable, NEAR_EXPIRY, recommend, salesRate } from '../../shared/platform.js';
import { addDays, dateOf, dateText, lockStore, notify, settingsOf, stamp } from './common.js';
import { readBatches } from './stock.js';
import { createTask, OPEN_SQL } from './tasks.js';

const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);

export async function runEngine(db, storeId, now = new Date()) {
  const ctx = { storeId, userId: null, now };
  return db.transaction(async (q) => {
    await lockStore(q, storeId);
    const settings = await settingsOf(q, storeId);
    const today = dateOf(now);
    const batches = await readBatches(q, storeId, today, 'Remaining > 0');
    const suppliers = new Map((await q('SELECT * FROM store.Suppliers WHERE StoreId = ?', [storeId])).map((s) => [s.SupplierId, {
      name: s.Name, acceptsReturns: s.AcceptsReturns && s.IsActive, acceptsExpired: s.AcceptsExpired, returnNoticeDays: s.ReturnNoticeDays, creditPercent: s.CreditPercent,
    }]));
    const sold = new Map((await q(`SELECT i.ProductId, SUM(i.Quantity - i.ReturnedQuantity) AS Units FROM store.SaleItems i JOIN store.Sales s ON s.SaleId = i.SaleId
      WHERE s.StoreId = ? AND s.SoldAt >= ? AND s.SoldAt <= ? GROUP BY i.ProductId`, [storeId, dateOf(addDays(now, 1 - settings.salesWindowDays)), stamp(now)])).map((r) => [r.ProductId, r.Units]));
    const since = new Map((await q(`SELECT ProductId, ${dateText('MIN(ReceivedDate)')} AS First FROM store.Batches WHERE StoreId = ? GROUP BY ProductId`, [storeId])).map((r) => [r.ProductId, r.First]));
    const shelved = new Set((await q("SELECT DISTINCT BatchId FROM store.StockMovements WHERE StoreId = ? AND Type = 'TO_SHELF'", [storeId])).map((r) => r.BatchId));
    const current = new Map((await q('SELECT * FROM store.Recommendations WHERE StoreId = ? AND IsCurrent = 1', [storeId])).map((r) => [r.BatchId, r]));
    const tasks = await q(`SELECT TaskId, BatchId, Action, Status, Stage, Quantity, DoneQuantity, DiscountPercent, Reason, Priority, ApprovalStatus, CreatedBy FROM store.Tasks WHERE StoreId = ? AND (Status IN ${OPEN_SQL} OR Status = 'REJECTED' OR (Status = 'COMPLETED' AND Action = 'DISCOUNT'))`, [storeId]);
    const isOpen = (t) => !['REJECTED', 'COMPLETED'].includes(t.Status);
    const isUntouched = (t) => t.CreatedBy === null && !t.DoneQuantity && ['AWAITING_APPROVAL', 'PENDING'].includes(t.Status);

    const byProduct = new Map();
    for (const b of batches) {
      Object.assign(b, { everOnShelf: shelved.has(b.id), supplier: suppliers.get(b.supplierId) || null });
      byProduct.set(b.productId, [...(byProduct.get(b.productId) || []), b]);
    }

    // Close tasks that no longer make sense, e.g. everything was sold in the meantime.
    const stock = new Map(batches.map((b) => [b.id, b]));
    for (const t of tasks.filter(isOpen)) {
      const b = stock.get(t.BatchId);
      const sellable = b && isSellable(b, settings) ? b.warehouse + b.shelf : 0;
      const pointless = !b ? 'No units are left.'
        : ['PLACE', 'ROTATE'].includes(t.Action) && (!sellable || !b.warehouse) ? 'Nothing is left in the warehouse for the shelf.'
          : t.Action === 'DISCOUNT' && !sellable ? 'The units can no longer be sold.'
            : t.Action === 'QUARANTINE' && !(b.warehouse + b.shelf) ? 'All units are already in quarantine.'
              : t.Action === 'DISPOSE' && !b.quarantined ? 'Nothing is left in quarantine.'
                : t.Action === 'RETURN' && !b.supplier?.acceptsExpired && b.daysLeft !== null && b.daysLeft < (b.supplier?.returnNoticeDays ?? 0) ? 'The return deadline of the supplier has passed.' : null;
      if (pointless) {
        const status = t.DoneQuantity > 0 ? 'COMPLETED' : 'CANCELLED';
        await q('UPDATE store.Tasks SET Status = ?, CompletedAt = ?, Notes = ? WHERE TaskId = ?', [status, stamp(now), `Closed automatically: ${pointless}`, t.TaskId]);
        t.Status = 'CLOSED';
      }
    }
    await q(`UPDATE d SET EndsAt = ? FROM store.Discounts d JOIN store.Batches b ON b.BatchId = d.BatchId WHERE b.StoreId = ? AND d.EndsAt IS NULL
      AND NOT EXISTS (SELECT 1 FROM store.InventoryBalances i WHERE i.BatchId = d.BatchId AND i.Zone <> 'QUARANTINE' AND i.Quantity > 0)`, [stamp(now), storeId]);

    let created = 0;
    for (const [productId, list] of byProduct) {
      const rate = salesRate(sold.get(productId) || 0, daysBetween(since.get(productId), today) + 1, settings.salesWindowDays);
      for (const r of recommend(list, rate, settings)) {
        const batch = stock.get(r.id);
        const old = current.get(r.id);
        current.delete(r.id);
        if (old?.Action === r.action) {
          if (old.Reason !== r.reason || old.UnsoldUnits !== r.unsold || old.ExpectedSales !== r.expected || old.Confidence !== r.confidence) {
            await q('UPDATE store.Recommendations SET Reason = ?, Confidence = ?, DailySales = ?, ExpectedSales = ?, UnsoldUnits = ?, UpdatedAt = ? WHERE RecommendationId = ?', [r.reason, r.confidence, rate.perDay, r.expected, r.unsold, stamp(now), old.RecommendationId]);
          }
        } else {
          if (old) await q('UPDATE store.Recommendations SET IsCurrent = 0, UpdatedAt = ? WHERE RecommendationId = ?', [stamp(now), old.RecommendationId]);
          await q('INSERT INTO store.Recommendations (StoreId, BatchId, Action, Reason, Confidence, DailySales, ExpectedSales, UnsoldUnits, IsCurrent, CreatedAt, UpdatedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)',
            [storeId, r.id, r.action, r.reason, r.confidence, rate.perDay, r.expected, r.unsold, stamp(now), stamp(now)]);
        }
        const mine = tasks.filter((t) => t.BatchId === r.id);
        const commercial = ['DISCOUNT', 'RETURN'];
        for (const x of mine) {
          if (x.Status !== 'AWAITING_APPROVAL' || !isUntouched(x) || !commercial.includes(x.Action) || r.tasks.some((t) => t.action === x.Action)) continue;
          await q("UPDATE store.Tasks SET Status = 'CANCELLED', CompletedAt = ?, Notes = ? WHERE TaskId = ?", [stamp(now), 'Closed automatically: no longer recommended.', x.TaskId]);
          x.Status = 'CLOSED';
        }
        for (const t of r.tasks) {
          // A suggestion nobody has decided or started yet follows the stock and the date.
          const same = mine.find((x) => x.Action === t.action && isUntouched(x));
          if (same) {
            const reason = t.reason.slice(0, 500);
            const percent = t.discountPercent ?? null;
            if (same.Reason !== reason || same.Quantity !== t.quantity || same.DiscountPercent !== percent || same.Priority !== t.priority) {
              await q('UPDATE store.Tasks SET Reason = ?, Quantity = ?, DiscountPercent = ?, Priority = ?, Stage = ? WHERE TaskId = ?', [reason, t.quantity, percent, t.priority, batch.expiryStatus, same.TaskId]);
            }
            continue;
          }
          if (mine.some((x) => isOpen(x) && x.Status !== 'CLOSED' && (x.Action === t.action || (commercial.includes(t.action) && commercial.includes(x.Action)) || (['PLACE', 'ROTATE'].includes(t.action) && ['PLACE', 'ROTATE'].includes(x.Action))))) continue;
          // A rejected suggestion, or a discount for which management chose another percentage, comes back only at a later expiry stage.
          if (mine.some((x) => ['REJECTED', 'COMPLETED'].includes(x.Status) && x.Action === t.action && x.Stage === batch.expiryStatus)) continue;
          await createTask(q, ctx, batch, t, settings);
          created++;
        }
      }
    }
    for (const old of current.values()) await q('UPDATE store.Recommendations SET IsCurrent = 0, UpdatedAt = ? WHERE RecommendationId = ?', [stamp(now), old.RecommendationId]);

    // Announce each expiry stage of a batch once.
    const announced = new Set((await q('SELECT BatchId, Stage FROM store.ExpiryAlerts WHERE StoreId = ?', [storeId])).map((r) => `${r.BatchId}:${r.Stage}`));
    for (const b of batches) {
      if (![...NEAR_EXPIRY, 'EXPIRED'].includes(b.expiryStatus) || announced.has(`${b.id}:${b.expiryStatus}`)) continue;
      await q('INSERT INTO store.ExpiryAlerts (StoreId, BatchId, Stage, Units, CreatedAt) VALUES (?, ?, ?, ?, ?)', [storeId, b.id, b.expiryStatus, b.remaining, stamp(now)]);
      const when = b.daysLeft > 0 ? `expires in ${b.daysLeft} day${b.daysLeft === 1 ? '' : 's'}` : b.daysLeft === 0 ? 'expires today' : `expired ${-b.daysLeft} day${b.daysLeft === -1 ? '' : 's'} ago`;
      for (const role of ['SHELF', 'MANAGEMENT']) {
        await notify(q, ctx, { role }, { kind: 'EXPIRY', title: `${EXPIRY_LABELS[b.expiryStatus]}: ${b.productName}`, body: `${b.code}, ${b.remaining} units, ${when}.`, link: `batches/${b.id}`, key: `expiry:${b.id}:${b.expiryStatus}:${b.expiryDate}:${role}` });
      }
    }
    for (const t of await q(`SELECT t.TaskId, t.Action, t.Status, b.BatchCode, p.Name FROM store.Tasks t JOIN store.Batches b ON b.BatchId = t.BatchId JOIN store.Products p ON p.ProductId = b.ProductId WHERE t.StoreId = ? AND t.Status IN ${OPEN_SQL} AND t.DueAt < ?`, [storeId, stamp(now)])) {
      for (const role of t.Status === 'AWAITING_APPROVAL' ? ['MANAGEMENT'] : ['SHELF', 'MANAGEMENT']) {
        await notify(q, ctx, { role }, { kind: 'OVERDUE', title: t.Status === 'AWAITING_APPROVAL' ? 'Approval overdue' : 'Task overdue', body: `${t.BatchCode} ${t.Name}`, link: `tasks/${t.TaskId}`, key: `overdue:${t.TaskId}:${role}` });
      }
    }
    return { batches: batches.length, created };
  });
}

export async function runAllStores(db, now = new Date()) {
  for (const { StoreId } of await db.query('SELECT StoreId FROM store.Stores')) await runEngine(db, StoreId, now);
  await db.query('DELETE FROM store.Sessions WHERE ExpiresAt < SYSDATETIME(); DELETE FROM store.Requests WHERE CreatedAt < DATEADD(DAY, -7, SYSDATETIME());');
}
