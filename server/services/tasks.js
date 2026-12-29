// Tasks and approvals: who may do what next, and what finishing a task does to stock and money.
import { ACTION_LABELS, isSellable, OPEN_TASKS } from '../../shared/platform.js';
import { AppError } from '../db.js';
import { addDays, audit, idOf, lockStore, money, notify, oneOf, optionalId, settingsOf, stamp, text, timeText, wholeNumber } from './common.js';
import { batchById, move, toShelf } from './stock.js';

const NEEDS_APPROVAL = ['DISCOUNT', 'RETURN', 'DISPOSE'];
const DUE_DAYS = { HIGH: 1, MEDIUM: 2, LOW: 4 };
export const OPEN_SQL = `(${OPEN_TASKS.map((s) => `'${s}'`).join(', ')})`;

/** createdBy null: the system. approvedBy: a manager who starts the task has thereby approved it. */
export async function createTask(q, ctx, batch, { action, reason, quantity, priority, discountPercent = null, assignedTo = null, createdBy = null, approved = false }, settings) {
  const needs = NEEDS_APPROVAL.includes(action) && !(action === 'DISPOSE' && !settings.writeOffApproval);
  const approval = !needs ? 'NOT_REQUIRED' : approved ? 'APPROVED' : 'PENDING';
  const status = approval === 'PENDING' ? 'AWAITING_APPROVAL' : approval === 'APPROVED' ? 'APPROVED' : 'PENDING';
  const [task] = await q(`INSERT INTO store.Tasks (StoreId, BatchId, Action, Reason, Quantity, DiscountPercent, Priority, ApprovalStatus, Status, Stage, AssignedTo, CreatedBy, CreatedAt, DueAt)
    OUTPUT inserted.TaskId VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  [ctx.storeId, batch.id, action, reason.slice(0, 500), quantity, discountPercent, priority, approval, status, batch.expiryStatus, assignedTo, createdBy, stamp(ctx.now), stamp(addDays(ctx.now, DUE_DAYS[priority]))]);
  const body = `${batch.code} ${batch.productName}: ${quantity} units.`;
  if (approval === 'PENDING') await notify(q, ctx, { role: 'MANAGEMENT' }, { kind: 'APPROVAL', title: `Approval needed: ${ACTION_LABELS[action].toLowerCase()}`, body, link: `tasks/${task.TaskId}`, key: `approval:${task.TaskId}` });
  else await notify(q, ctx, assignedTo ? { userId: assignedTo } : { role: 'SHELF' }, { kind: action === 'PLACE' ? 'PLACEMENT' : 'TASK', title: action === 'PLACE' ? 'Stock waiting for the shelf' : `New task: ${ACTION_LABELS[action].toLowerCase()}`, body, link: `tasks/${task.TaskId}`, key: `task:${task.TaskId}` });
  return task.TaskId;
}

const TASK_SELECT = `SELECT t.TaskId, t.BatchId, b.BatchCode, b.ProductId, p.Name AS ProductName, c.Name AS Category, t.Action, t.Reason, t.Quantity, t.DoneQuantity, t.DiscountPercent, t.Priority,
  t.ApprovalStatus, CASE WHEN t.Status IN ('PENDING', 'APPROVED', 'IN_PROGRESS', 'AWAITING_APPROVAL') AND t.DueAt < ? THEN 1 ELSE 0 END AS IsOverdue, t.Status, t.AssignedTo, a.FullName AS Assignee,
  cb.FullName AS Creator, ${timeText('t.CreatedAt')} AS Created, ${timeText('t.DueAt')} AS Due, ${timeText('t.CompletedAt')} AS Completed, d.FullName AS CompletedName, t.Notes,
  ap.Decision, ap.Note AS DecisionNote, ap.FullName AS Decider, ${timeText('ap.DecidedAt')} AS Decided
  FROM store.Tasks t JOIN store.Batches b ON b.BatchId = t.BatchId JOIN store.Products p ON p.ProductId = b.ProductId JOIN store.Categories c ON c.CategoryId = p.CategoryId
  LEFT JOIN store.Users a ON a.UserId = t.AssignedTo LEFT JOIN store.Users cb ON cb.UserId = t.CreatedBy LEFT JOIN store.Users d ON d.UserId = t.CompletedBy
  OUTER APPLY (SELECT TOP 1 x.Decision, x.Note, x.DecidedAt, u.FullName FROM store.Approvals x JOIN store.Users u ON u.UserId = x.DecidedBy WHERE x.TaskId = t.TaskId ORDER BY x.ApprovalId DESC) ap`;
const taskFrom = (r) => ({
  id: r.TaskId, batchId: r.BatchId, batch: r.BatchCode, productId: r.ProductId, product: r.ProductName, category: r.Category, action: r.Action, reason: r.Reason, quantity: r.Quantity, done: r.DoneQuantity,
  discountPercent: r.DiscountPercent, priority: r.Priority, approval: r.ApprovalStatus, status: r.Status, overdue: !!r.IsOverdue, assignedTo: r.AssignedTo, assignee: r.Assignee || '',
  createdBy: r.Creator || 'ExpiryGuard', createdAt: r.Created, dueAt: r.Due, completedAt: r.Completed, completedBy: r.CompletedName || '', notes: r.Notes,
  decision: r.Decision, decisionNote: r.DecisionNote || '', decidedBy: r.Decider || '', decidedAt: r.Decided,
});

/** All open tasks and the newest finished ones. */
export async function listTasks(db, ctx, { batchId } = {}) {
  const rows = await db.query(`${TASK_SELECT} WHERE t.StoreId = ? AND ${batchId ? 't.BatchId = ?' : `(t.Status IN ${OPEN_SQL} OR t.TaskId IN (SELECT TOP 500 TaskId FROM store.Tasks WHERE StoreId = ? AND Status NOT IN ${OPEN_SQL} ORDER BY TaskId DESC))`}
    ORDER BY t.CreatedAt DESC, t.TaskId DESC`, [stamp(ctx.now), ctx.storeId, batchId || ctx.storeId]);
  return rows.map(taskFrom);
}

async function taskById(q, ctx, id) {
  const [row] = await q(`${TASK_SELECT} WHERE t.StoreId = ? AND t.TaskId = ?`, [stamp(ctx.now), ctx.storeId, idOf(id, 'Task')]);
  if (!row) throw new AppError(404, 'Task not found.');
  return taskFrom(row);
}

/** Run fn on an open task under the store's lock, and return the task afterwards. */
const onTask = (db, ctx, id, fn) => db.transaction(async (q) => {
  await lockStore(q, ctx.storeId);
  const task = await taskById(q, ctx, id);
  if (!OPEN_TASKS.includes(task.status)) throw new AppError(409, `This task is already ${task.status.toLowerCase()}.`);
  await fn(q, task);
  return taskById(q, ctx, id);
});
const label = (t) => `${ACTION_LABELS[t.action]}, ${t.batch} ${t.product}`;

function mine(ctx, task) {
  if (task.assignedTo && task.assignedTo !== ctx.userId) throw new AppError(403, `This task is assigned to ${task.assignee}.`);
  if (task.status === 'AWAITING_APPROVAL') throw new AppError(409, 'Management has not approved this yet.');
}

/** Shelf staff take the task on. */
export const startTask = (db, ctx, id) => onTask(db, ctx, id, async (q, task) => {
  mine(ctx, task);
  await q("UPDATE store.Tasks SET Status = 'IN_PROGRESS', AssignedTo = ? WHERE TaskId = ?", [ctx.userId, task.id]);
  await audit(q, ctx, 'task.start', 'task', task.id, label(task));
});

export async function assignTask(db, ctx, id, input) {
  return onTask(db, ctx, id, async (q, task) => {
    const userId = optionalId(input.userId, 'Employee');
    const [user] = userId ? await q("SELECT FullName FROM store.Users WHERE UserId = ? AND StoreId = ? AND RoleCode = 'SHELF' AND IsActive = 1", [userId, ctx.storeId]) : [];
    if (userId && !user) throw new AppError(404, 'Only active shelf staff can be given a task.');
    await q('UPDATE store.Tasks SET AssignedTo = ? WHERE TaskId = ?', [userId, task.id]);
    if (userId) await notify(q, ctx, { userId }, { kind: 'TASK', title: 'Task assigned to you', body: `${label(task)}: ${task.quantity} units.`, link: `tasks/${task.id}`, key: `assign:${task.id}:${userId}` });
    await audit(q, ctx, 'task.assign', 'task', task.id, `${label(task)}: ${user?.FullName || 'any shelf staff'}`);
  });
}

function checkReturn(batch, supplier) {
  if (!supplier?.AcceptsReturns) throw new AppError(409, 'This supplier does not take stock back.');
  if (batch.expiryStatus === 'EXPIRED' ? !supplier.AcceptsExpired : batch.daysLeft !== null && batch.daysLeft < supplier.ReturnNoticeDays && !supplier.AcceptsExpired) {
    throw new AppError(409, `The return deadline has passed: ${supplier.Name} wants stock back at least ${supplier.ReturnNoticeDays} days before it expires.`);
  }
}
const supplierOf = async (q, batch) => (await q('SELECT * FROM store.Suppliers WHERE SupplierId = ?', [batch.supplierId || 0]))[0];

/** Management approves (with another percentage or quantity if they like) or rejects. */
export async function decideTask(db, ctx, id, input) {
  return onTask(db, ctx, id, async (q, task) => {
    if (task.status !== 'AWAITING_APPROVAL') throw new AppError(409, 'This task does not need a decision.');
    const approve = oneOf(input.decision, ['APPROVED', 'REJECTED'], 'Decision') === 'APPROVED';
    const note = text(input.note, 300, 'Note', { required: !approve });
    const batch = await batchById(q, ctx, task.batchId);
    let { quantity, discountPercent } = task;
    if (approve) {
      if (task.action === 'RETURN') checkReturn(batch, await supplierOf(q, batch));
      if (task.action === 'DISCOUNT' && !isSellable(batch, await settingsOf(q, ctx.storeId))) throw new AppError(409, 'This batch may not be sold any more, so it cannot be discounted.');
      if (input.quantity !== undefined && task.action !== 'DISCOUNT') quantity = wholeNumber(input.quantity, 'Units', 1, batch.remaining);
      if (input.discountPercent !== undefined && task.action === 'DISCOUNT') discountPercent = wholeNumber(input.discountPercent, 'Discount', 1, 90);
    }
    await q('INSERT INTO store.Approvals (TaskId, Decision, DecidedBy, DecidedAt, Note) VALUES (?, ?, ?, ?, ?)', [task.id, approve ? 'APPROVED' : 'REJECTED', ctx.userId, stamp(ctx.now), note]);
    await q('UPDATE store.Tasks SET ApprovalStatus = ?, Status = ?, Quantity = ?, DiscountPercent = ?, DueAt = ? WHERE TaskId = ?',
      [approve ? 'APPROVED' : 'REJECTED', approve ? 'APPROVED' : 'REJECTED', quantity, discountPercent, approve ? stamp(addDays(ctx.now, DUE_DAYS[task.priority])) : task.dueAt, task.id]);
    const body = `${label(task)}: ${approve ? (task.action === 'DISCOUNT' ? `${discountPercent}% off` : `${quantity} units`) : note}`;
    await notify(q, ctx, task.assignedTo ? { userId: task.assignedTo } : { role: 'SHELF' }, { kind: approve ? 'TASK' : 'REJECTED', title: approve ? 'Approved, ready to do' : 'Rejected by management', body, link: `tasks/${task.id}`, key: `decision:${task.id}` });
    await audit(q, ctx, approve ? 'task.approve' : 'task.reject', 'task', task.id, body);
  });
}

export async function cancelTask(db, ctx, id, input) {
  return onTask(db, ctx, id, async (q, task) => {
    const note = text(input.note, 300, 'Reason', { required: true });
    await q("UPDATE store.Tasks SET Status = 'CANCELLED', Notes = ?, CompletedAt = ?, CompletedBy = ? WHERE TaskId = ?", [note, stamp(ctx.now), ctx.userId, task.id]);
    await audit(q, ctx, 'task.cancel', 'task', task.id, `${label(task)}: ${note}`);
  });
}

/** Management starts an action itself, e.g. a discount the rules did not suggest. It counts as approved. */
export async function requestTask(db, ctx, input) {
  const action = oneOf(input.action, ['PLACE', 'ROTATE', ...NEEDS_APPROVAL, 'QUARANTINE'], 'Action');
  return db.transaction(async (q) => {
    await lockStore(q, ctx.storeId);
    const batch = await batchById(q, ctx, input.batchId);
    const settings = await settingsOf(q, ctx.storeId);
    if ((await q(`SELECT 1 AS x FROM store.Tasks WHERE BatchId = ? AND Action = ? AND Status IN ${OPEN_SQL}`, [batch.id, action])).length) throw new AppError(409, 'There is already an open task for this batch and action.');
    const units = { PLACE: batch.warehouse, ROTATE: batch.warehouse, DISCOUNT: batch.warehouse + batch.shelf, QUARANTINE: batch.warehouse + batch.shelf, DISPOSE: batch.quarantined, RETURN: batch.remaining }[action];
    if (!units) throw new AppError(409, action === 'DISPOSE' ? 'Nothing of this batch is in quarantine.' : 'There are no units for this action.');
    if (['PLACE', 'ROTATE', 'DISCOUNT'].includes(action) && !isSellable(batch, settings)) throw new AppError(409, 'This batch may not be sold.');
    if (action === 'RETURN') checkReturn(batch, await supplierOf(q, batch));
    const quantity = input.quantity && action !== 'DISCOUNT' ? wholeNumber(input.quantity, 'Units', 1, units) : units;
    const discountPercent = action === 'DISCOUNT' ? wholeNumber(input.discountPercent, 'Discount', 1, 90) : null;
    const taskId = await createTask(q, ctx, batch, {
      action, quantity, discountPercent, priority: oneOf(input.priority || 'MEDIUM', ['HIGH', 'MEDIUM', 'LOW'], 'Priority'), reason: text(input.reason, 500, 'Reason', { required: true }),
      assignedTo: optionalId(input.assignedTo, 'Employee'), createdBy: ctx.userId, approved: true,
    }, settings);
    if (NEEDS_APPROVAL.includes(action)) await q("INSERT INTO store.Approvals (TaskId, Decision, DecidedBy, DecidedAt, Note) VALUES (?, 'APPROVED', ?, ?, N'Started by management')", [taskId, ctx.userId, stamp(ctx.now)]);
    await audit(q, ctx, 'task.create', 'task', taskId, `${ACTION_LABELS[action]}, ${batch.code} ${batch.productName}: ${quantity} units`);
    return taskById(q, ctx, taskId);
  });
}

/** Take units from several places, in this order. */
async function takeFrom(q, ctx, batch, zones, quantity, entry) {
  const have = { WAREHOUSE: batch.warehouse, SHELF: batch.shelf, QUARANTINE: batch.quarantined };
  const available = zones.reduce((s, z) => s + have[z], 0);
  if (quantity > available) throw new AppError(409, `Only ${available} units are available for this task.`);
  let left = quantity;
  for (const zone of zones) {
    const n = Math.min(left, have[zone]);
    if (n) await move(q, ctx, { ...entry, batchId: batch.id, from: zone, quantity: n });
    left -= n;
  }
}

/**
 * Do the work of a task. input: { quantity, location (shelf), note, finish }
 * finish: close it although not all units were moved, e.g. because the shelf is full
 */
export async function completeTask(db, ctx, id, input) {
  return onTask(db, ctx, id, async (q, task) => {
    mine(ctx, task);
    const batch = await batchById(q, ctx, task.batchId);
    const note = text(input.note, 300, 'Note');
    const taskId = task.id;
    const open = task.quantity - task.done;
    let done = input.quantity === undefined || input.quantity === '' ? open : wholeNumber(input.quantity, 'Units');
    let detail = `${done} units`;

    if (task.action === 'PLACE' || task.action === 'ROTATE') {
      await toShelf(q, ctx, batch, { quantity: done, location: text(input.location, 40, 'Shelf') || batch.shelfLocation || null, taskId });
    } else if (task.action === 'QUARANTINE') {
      done = batch.warehouse + batch.shelf; // everything that is still there
      await takeFrom(q, ctx, batch, ['SHELF', 'WAREHOUSE'], done, { type: 'QUARANTINE', to: 'QUARANTINE', taskId });
      detail = `${done} units`;
    } else if (task.action === 'DISCOUNT') {
      if (!isSellable(batch, await settingsOf(q, ctx.storeId))) throw new AppError(409, 'This batch may not be sold any more.');
      await q('UPDATE store.Discounts SET EndsAt = ? WHERE BatchId = ? AND EndsAt IS NULL', [stamp(ctx.now), batch.id]);
      await q('INSERT INTO store.Discounts (BatchId, TaskId, [Percent], StartsAt) VALUES (?, ?, ?, ?)', [batch.id, taskId, task.discountPercent, stamp(ctx.now)]);
      done = task.quantity;
      detail = `${task.discountPercent}% off`;
    } else if (task.action === 'RETURN') {
      const supplier = await supplierOf(q, batch);
      checkReturn(batch, supplier);
      await takeFrom(q, ctx, batch, batch.expiryStatus === 'EXPIRED' ? ['QUARANTINE'] : ['WAREHOUSE', 'SHELF', 'QUARANTINE'], done, { type: 'SUPPLIER_RETURN', taskId });
      const cost = Math.round(done * (batch.unitCost || 0) * 100) / 100;
      const [row] = await q(`INSERT INTO store.SupplierReturns (StoreId, TaskId, BatchId, SupplierId, Quantity, Cost, ExpectedCredit, Status, SentAt) OUTPUT inserted.ReturnId VALUES (?, ?, ?, ?, ?, ?, ?, 'SENT', ?)`,
        [ctx.storeId, taskId, batch.id, supplier.SupplierId, done, cost, Math.round(cost * supplier.CreditPercent) / 100, stamp(ctx.now)]);
      await notify(q, ctx, { role: 'MANAGEMENT' }, { kind: 'RETURN', title: 'Stock sent back to supplier', body: `${batch.code} ${batch.productName}: ${done} units to ${supplier.Name}. Record the credit when it arrives.`, link: 'returns', key: `return:${row.ReturnId}` });
    } else if (task.action === 'DISPOSE') {
      await takeFrom(q, ctx, batch, ['QUARANTINE'], done, { type: 'DISPOSAL', taskId, notes: note });
      await q("INSERT INTO store.FinancialRecords (StoreId, Kind, BatchId, TaskId, Quantity, Amount, UserId, CreatedAt) VALUES (?, 'WRITE_OFF', ?, ?, ?, ?, ?, ?)",
        [ctx.storeId, batch.id, taskId, done, batch.unitCost === null ? null : Math.round(done * batch.unitCost * 100) / 100, ctx.userId, stamp(ctx.now)]);
    }

    const total = task.done + done;
    const partial = total < task.quantity && !input.finish && ['PLACE', 'ROTATE'].includes(task.action);
    await q('UPDATE store.Tasks SET Status = ?, DoneQuantity = ?, AssignedTo = ?, CompletedBy = ?, CompletedAt = ?, Notes = ? WHERE TaskId = ?',
      [partial ? 'IN_PROGRESS' : 'COMPLETED', total, ctx.userId, partial ? null : ctx.userId, partial ? null : stamp(ctx.now), note || task.notes, taskId]);
    await audit(q, ctx, partial ? 'task.progress' : 'task.complete', 'task', taskId, `${label(task)}: ${detail}`);
    if (!partial && !['PLACE', 'ROTATE'].includes(task.action)) await notify(q, ctx, { role: 'MANAGEMENT' }, { kind: 'DONE', title: 'Task completed', body: `${label(task)}: ${detail}.`, link: `tasks/${taskId}`, key: `done:${taskId}` });
  });
}

// ---------------------------------------------------------------------------
// Supplier returns: the money
// ---------------------------------------------------------------------------
export async function listReturns(db, ctx) {
  const rows = await db.query(`SELECT r.*, ${timeText('r.SentAt')} AS Sent, ${timeText('r.SettledAt')} AS Settled, s.Name AS Supplier, b.BatchCode, p.Name AS ProductName, u.FullName
    FROM store.SupplierReturns r JOIN store.Suppliers s ON s.SupplierId = r.SupplierId JOIN store.Batches b ON b.BatchId = r.BatchId JOIN store.Products p ON p.ProductId = b.ProductId LEFT JOIN store.Users u ON u.UserId = r.SettledBy
    WHERE r.StoreId = ? ORDER BY r.SentAt DESC`, [ctx.storeId]);
  return rows.map((r) => ({ id: r.ReturnId, taskId: r.TaskId, batchId: r.BatchId, batch: r.BatchCode, product: r.ProductName, supplier: r.Supplier, quantity: r.Quantity, cost: r.Cost, expected: r.ExpectedCredit, credit: r.CreditAmount, status: r.Status, sentAt: r.Sent, settledAt: r.Settled, settledBy: r.FullName || '', reference: r.Reference }));
}

/** The supplier has paid (or refused, credit 0): only now cost and recovery reach the reports. */
export async function settleReturn(db, ctx, id, input) {
  return db.transaction(async (q) => {
    await lockStore(q, ctx.storeId);
    const [r] = await q('SELECT * FROM store.SupplierReturns WHERE ReturnId = ? AND StoreId = ?', [idOf(id, 'Return'), ctx.storeId]);
    if (!r) throw new AppError(404, 'Return not found.');
    if (r.Status !== 'SENT') throw new AppError(409, 'This return was already settled.');
    const credit = input.refused ? 0 : money(input.credit, 'Credit', { required: true });
    if (credit > r.Cost) throw new AppError(400, `The credit cannot be more than the cost of the returned units, Rs. ${r.Cost}.`);
    if (!input.refused && !credit) throw new AppError(400, 'Enter the credit, or mark the return as refused.');
    const at = stamp(ctx.now);
    const reference = text(input.reference, 60, 'Credit note number', { required: !input.refused });
    await q('UPDATE store.SupplierReturns SET Status = ?, CreditAmount = ?, SettledAt = ?, SettledBy = ?, Reference = ? WHERE ReturnId = ?', [input.refused ? 'REFUSED' : 'CREDITED', credit, at, ctx.userId, reference, r.ReturnId]);
    const record = `INSERT INTO store.FinancialRecords (StoreId, Kind, BatchId, ReturnId, TaskId, Quantity, Amount, UserId, CreatedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`;
    await q(record, [ctx.storeId, 'RETURN_COST', r.BatchId, r.ReturnId, r.TaskId, r.Quantity, r.Cost, ctx.userId, at]);
    if (credit) await q(record, [ctx.storeId, 'SUPPLIER_CREDIT', r.BatchId, r.ReturnId, r.TaskId, r.Quantity, credit, ctx.userId, at]);
    await audit(q, ctx, 'return.settle', 'return', r.ReturnId, input.refused ? 'Supplier refused the credit' : `Credit of Rs. ${credit} recorded (${reference})`);
    return { status: input.refused ? 'REFUSED' : 'CREDITED', credit, unrecovered: Math.round((r.Cost - credit) * 100) / 100 };
  });
}
