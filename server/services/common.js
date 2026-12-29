import { AppError } from '../db.js';

const pad = (n) => String(n).padStart(2, '0');
export const dateOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
/** Local clock time, so SSMS shows the time on the wall. */
export const stamp = (d) => `${dateOf(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
export const addDays = (d, days) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + days, d.getHours(), d.getMinutes(), d.getSeconds());
/** SQL text for a time column as 'YYYY-MM-DDTHH:MM:SS'. */
export const timeText = (column) => `CONVERT(char(19), ${column}, 126)`;
export const dateText = (column) => `CONVERT(char(10), ${column}, 23)`;

export function invalid(fields) {
  const messages = Object.values(fields).filter(Boolean);
  if (messages.length) throw new AppError(400, messages[0], fields);
}

export function idOf(value, what = 'Record') {
  if (!/^\d{1,9}$/.test(String(value ?? ''))) throw new AppError(404, `${what} not found.`);
  return Number(value);
}
export const optionalId = (value, what) => (value === undefined || value === null || value === '' ? null : idOf(value, what));

export function text(value, max, label, { required = false } = {}) {
  if (value !== undefined && value !== null && !['string', 'number'].includes(typeof value)) throw new AppError(400, `${label}: this is not text.`);
  const s = String(value ?? '').trim();
  if (required && !s) throw new AppError(400, `${label} is required.`);
  if (s.length > max) throw new AppError(400, `${label} is too long (at most ${max} characters).`);
  return s;
}

export function wholeNumber(value, label, min = 1, max = 1000000) {
  const n = typeof value === 'string' && value.trim() === '' ? NaN : Number(value);
  if (!Number.isInteger(n) || n < min || n > max) throw new AppError(400, `${label} must be a whole number from ${min.toLocaleString('en-US')} to ${max.toLocaleString('en-US')}.`);
  return n;
}

export function money(value, label, { required = false, max = 10000000 } = {}) {
  if (value === undefined || value === null || String(value).trim() === '') {
    if (required) throw new AppError(400, `${label} is required.`);
    return null;
  }
  const n = Number(value);
  if (!(n >= 0 && n <= max)) throw new AppError(400, `${label} must be a number from 0 to ${max.toLocaleString('en-US')}.`);
  return Math.round(n * 100) / 100;
}

export function oneOf(value, list, label) {
  if (!list.includes(value)) throw new AppError(400, `${label}: this value is not allowed.`);
  return value;
}

/** All changes of one store's stock and tasks wait for each other, so none is worked out from old numbers. */
export async function lockStore(q, storeId) {
  const [row] = await q(`DECLARE @r INT; EXEC @r = sp_getapplock @Resource = ?, @LockMode = 'Exclusive', @LockOwner = 'Transaction', @LockTimeout = 15000; SELECT @r AS Result`, [`store:${storeId}`]);
  if (row.Result < 0) throw new AppError(503, 'The store is busy. Nothing was saved. Try again.');
}

export async function audit(q, ctx, action, entity, entityId, detail) {
  await q('INSERT INTO store.AuditLog (StoreId, UserId, Action, Entity, EntityId, Detail, CreatedAt) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [ctx.storeId, ctx.userId, action, entity, entityId, detail.slice(0, 500), stamp(ctx.now)]);
}

/** to: { role } or { userId }. The same key is announced only once. */
export async function notify(q, ctx, to, { kind, title, body, link, key }) {
  await q(`INSERT INTO store.Notifications (StoreId, RoleCode, UserId, Kind, Title, Body, Link, EventKey, CreatedAt)
    SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM store.Notifications WHERE StoreId = ? AND EventKey = ?)`,
  [ctx.storeId, to.role || null, to.userId || null, kind, title.slice(0, 120), body.slice(0, 300), link, key, stamp(ctx.now), ctx.storeId, key]);
}

export async function settingsOf(q, storeId) {
  const [s] = await q('SELECT * FROM store.Stores WHERE StoreId = ?', [storeId]);
  return {
    name: s.Name, address: s.Address, isDemo: s.IsDemo, criticalDays: s.CriticalDays, soonDays: s.SoonDays, salesWindowDays: s.SalesWindowDays,
    sellOnExpiryDay: s.SellOnExpiryDay, soonDiscount: s.SoonDiscount, criticalDiscount: s.CriticalDiscount, writeOffApproval: s.WriteOffApproval,
  };
}
