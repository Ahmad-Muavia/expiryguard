// Accounts, passwords (scrypt) and sessions.
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { ROLES, SIGNUP_ROLES } from '../../shared/platform.js';
import { CATEGORIES } from '../../src/utils/stock.js';
import { AppError } from '../db.js';
import { audit, idOf, invalid, lockStore, money, notify, oneOf, stamp, text, timeText, wholeNumber } from './common.js';

const derive = promisify(scrypt);
const COST = { N: 16384, r: 8, p: 1 };
const SESSION_HOURS = 12;
const MAX_PENDING = 50; // the sign-up page is public: more open requests than this are refused
const MAX_FAILS = 5;
const LOCK_MINUTES = 5;

export async function hashPassword(password) {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString('base64')}$${(await derive(password, salt, 32, COST)).toString('base64')}`;
}
async function passwordMatches(password, stored) {
  const [, salt, hash] = stored.split('$');
  return timingSafeEqual(await derive(password, Buffer.from(salt, 'base64'), 32, COST), Buffer.from(hash, 'base64'));
}
const DUMMY = hashPassword(randomBytes(12).toString('hex')); // so that unknown names take as long as wrong passwords
const hashToken = (token) => createHash('sha256').update(token).digest('hex');

function checkPassword(password, username = '') {
  const p = typeof password === 'string' ? password : '';
  invalid({ password: p.length < 8 ? 'Use at least 8 characters for the password.' : p.length > 200 ? 'The password is too long.' : username && p.toLowerCase().includes(username.toLowerCase()) ? 'The password may not contain the user name.' : null });
  return p;
}
function checkUsername(value) {
  const name = text(value, 40, 'User name', { required: true });
  if (!/^[A-Za-z0-9._-]{3,40}$/.test(name)) invalid({ username: 'User name: 3 to 40 letters, digits, dots or dashes.' });
  return name;
}

// Signed up, but management has not let them in yet. (Accounts made by management start with
// MustChangePassword, and everybody who was ever let in and used the account has a last sign-in.)
const isPending = (r) => !r.IsActive && !r.MustChangePassword && !r.LastLoginAt;
// Boolean(): PostgreSQL returns these columns as 0 and 1.
const userFrom = (r) => ({ id: r.UserId, storeId: r.StoreId, username: r.Username, fullName: r.FullName, phone: r.Phone, role: r.RoleCode, isActive: Boolean(r.IsActive), mustChangePassword: Boolean(r.MustChangePassword), lastLoginAt: r.LastLogin || null, pending: isPending(r) });
const USER_SELECT = `SELECT u.*, ${timeText('u.LastLoginAt')} AS LastLogin FROM store.Users u`;

export const needsSetup = async (db) => !(await db.query('SELECT TOP 1 1 AS x FROM store.Users')).length;

export async function createStore(q, { name, isDemo = false }) {
  const [store] = await q('INSERT INTO store.Stores (Name, IsDemo) OUTPUT inserted.StoreId VALUES (?, ?)', [name, isDemo ? 1 : 0]);
  for (const c of CATEGORIES) await q('INSERT INTO store.Categories (StoreId, Name) VALUES (?, ?)', [store.StoreId, c]);
  return store.StoreId;
}
export async function insertUser(q, storeId, { username, fullName, phone = '', role, password, mustChange = false }) {
  const [user] = await q('INSERT INTO store.Users (StoreId, Username, FullName, Phone, RoleCode, PasswordHash, MustChangePassword) OUTPUT inserted.UserId VALUES (?, ?, ?, ?, ?, ?, ?)',
    [storeId, username, fullName, phone, role, await hashPassword(password), mustChange ? 1 : 0]);
  return user.UserId;
}

/** First start: the store and its first manager. */
export async function setup(db, input) {
  const storeName = text(input.storeName, 100, 'Store name', { required: true });
  const username = checkUsername(input.username);
  const fullName = text(input.fullName, 80, 'Your name', { required: true });
  const password = checkPassword(input.password, username);
  await db.transaction(async (q) => {
    await lockStore(q, 0);
    if ((await q('SELECT TOP 1 1 AS x FROM store.Users')).length) throw new AppError(409, 'The store is already set up. Sign in.');
    const storeId = await createStore(q, { name: storeName });
    const userId = await insertUser(q, storeId, { username, fullName, role: 'MANAGEMENT', password });
    await audit(q, { storeId, userId, now: new Date() }, 'store.setup', 'store', storeId, `${storeName} set up by ${fullName}`);
  });
  return login(db, { username, password });
}

/** Somebody asks for an account on the sign-up page. It cannot be used until management activates it. */
export async function signup(db, input) {
  const username = checkUsername(input.username);
  const fullName = text(input.fullName, 80, 'Your name', { required: true });
  const phone = text(input.phone, 40, 'Phone');
  const role = oneOf(input.role, SIGNUP_ROLES, 'Role');
  const passwordHash = await hashPassword(checkPassword(input.password, username));
  await db.transaction(async (q) => {
    const [store] = await q('SELECT TOP 1 StoreId FROM store.Stores ORDER BY StoreId');
    if (!store) throw new AppError(409, 'The store is not set up yet. Reload the page.');
    await lockStore(q, store.StoreId);
    if ((await q('SELECT 1 AS x FROM store.Users WHERE Username = ?', [username])).length) invalid({ username: 'This user name is taken.' });
    const [open] = await q('SELECT COUNT(*) AS n FROM store.Users WHERE StoreId = ? AND IsActive = 0 AND MustChangePassword = 0 AND LastLoginAt IS NULL AND DeletedAt IS NULL', [store.StoreId]);
    if (Number(open.n) >= MAX_PENDING) throw new AppError(429, 'Too many accounts are waiting for approval. Please speak to management.');
    const [user] = await q('INSERT INTO store.Users (StoreId, Username, FullName, Phone, RoleCode, PasswordHash, IsActive) OUTPUT inserted.UserId VALUES (?, ?, ?, ?, ?, ?, 0)',
      [store.StoreId, username, fullName, phone, role, passwordHash]);
    const ctx = { storeId: store.StoreId, userId: user.UserId, now: new Date() };
    await audit(q, ctx, 'user.signup', 'user', user.UserId, `${fullName} (${username}) asked for an account, ${ROLES[role]}`);
    await notify(q, ctx, { role: 'MANAGEMENT' }, { kind: 'ACCOUNT', title: 'New account to approve', body: `${fullName} (${username}) signed up as ${ROLES[role]}.`, link: 'staff', key: `signup:${user.UserId}` });
  });
  return { pending: true };
}

export async function login(db, input) {
  const username = typeof input.username === 'string' ? input.username.trim().slice(0, 40) : '';
  const password = typeof input.password === 'string' ? input.password.slice(0, 200) : '';
  const wrong = new AppError(401, 'The user name or password is wrong.');
  const [row] = await db.query(`${USER_SELECT.replace('u.*', 'u.*, CASE WHEN u.LockedUntil > SYSDATETIME() THEN 1 ELSE 0 END AS IsLocked')} WHERE u.Username = ?`, [username]);
  const ok = await passwordMatches(password, row?.PasswordHash || (await DUMMY));
  if (!row) throw wrong;
  if (row.IsLocked) throw new AppError(429, `Too many wrong passwords. Try again in ${LOCK_MINUTES} minutes.`);
  if (!ok || !row.IsActive) {
    if (!ok) {
      await db.query(`UPDATE store.Users SET FailedLogins = CASE WHEN FailedLogins + 1 >= ${MAX_FAILS} THEN 0 ELSE FailedLogins + 1 END,
        LockedUntil = CASE WHEN FailedLogins + 1 >= ${MAX_FAILS} THEN DATEADD(MINUTE, ${LOCK_MINUTES}, SYSDATETIME()) ELSE LockedUntil END WHERE UserId = ?`, [row.UserId]);
    }
    if (ok && isPending(row)) throw new AppError(403, 'Your account is waiting for approval by management. Try again later.');
    throw wrong;
  }
  const token = randomBytes(32).toString('base64url');
  await db.transaction(async (q) => {
    await q('UPDATE store.Users SET FailedLogins = 0, LockedUntil = NULL, LastLoginAt = SYSDATETIME() WHERE UserId = ?', [row.UserId]);
    await q(`INSERT INTO store.Sessions (TokenHash, UserId, ExpiresAt) VALUES (?, ?, DATEADD(HOUR, ${SESSION_HOURS}, SYSDATETIME()))`, [hashToken(token), row.UserId]);
    await audit(q, { storeId: row.StoreId, userId: row.UserId, now: new Date() }, 'login', 'user', row.UserId, 'Signed in');
  });
  return { token, maxAge: SESSION_HOURS * 3600, user: userFrom(row) };
}

/** The signed-in user of a session token, or null. */
export async function userOfToken(db, token) {
  if (!/^[\w-]{43}$/.test(token || '')) return null;
  const [row] = await db.query(`${USER_SELECT} JOIN store.Sessions s ON s.UserId = u.UserId WHERE s.TokenHash = ? AND s.ExpiresAt > SYSDATETIME() AND u.IsActive = 1`, [hashToken(token)]);
  return row ? userFrom(row) : null;
}
export const logout = (db, token) => db.query('DELETE FROM store.Sessions WHERE TokenHash = ?', [hashToken(token || '')]);

export async function changePassword(db, ctx, input, token) {
  const [row] = await db.query('SELECT Username, PasswordHash FROM store.Users WHERE UserId = ?', [ctx.userId]);
  if (!(await passwordMatches(String(input.current || ''), row.PasswordHash))) invalid({ current: 'The current password is wrong.' });
  const password = checkPassword(input.password, row.Username);
  if (password === input.current) invalid({ password: 'Choose a new password.' });
  const hash = await hashPassword(password);
  await db.transaction(async (q) => {
    await q('UPDATE store.Users SET PasswordHash = ?, MustChangePassword = 0 WHERE UserId = ?', [hash, ctx.userId]);
    await q('DELETE FROM store.Sessions WHERE UserId = ? AND TokenHash <> ?', [ctx.userId, hashToken(token)]); // sign out everywhere else
    await audit(q, ctx, 'user.password', 'user', ctx.userId, 'Password changed');
  });
  return { ok: true };
}
export async function updateProfile(db, ctx, input) {
  await db.query('UPDATE store.Users SET FullName = ?, Phone = ? WHERE UserId = ?', [text(input.fullName, 80, 'Name', { required: true }), text(input.phone, 40, 'Phone'), ctx.userId]);
  return { ok: true };
}

export const listUsers = async (db, ctx) => (await db.query(`${USER_SELECT} WHERE u.StoreId = ? AND u.DeletedAt IS NULL ORDER BY u.IsActive DESC, u.FullName`, [ctx.storeId])).map(userFrom);

export async function saveUser(db, ctx, id, input) {
  const role = oneOf(input.role, Object.keys(ROLES), 'Role');
  const fullName = text(input.fullName, 80, 'Name', { required: true });
  const phone = text(input.phone, 40, 'Phone');
  return db.transaction(async (q) => {
    await lockStore(q, ctx.storeId);
    if (!id) {
      const username = checkUsername(input.username);
      const password = checkPassword(input.password, username);
      if ((await q('SELECT 1 AS x FROM store.Users WHERE Username = ?', [username])).length) invalid({ username: 'This user name is taken.' });
      const userId = await insertUser(q, ctx.storeId, { username, fullName, phone, role, password, mustChange: true });
      await audit(q, ctx, 'user.create', 'user', userId, `${fullName} (${username}), ${ROLES[role]}`);
      return { id: userId };
    }
    const userId = idOf(id, 'Employee');
    const [old] = await q('SELECT * FROM store.Users WHERE UserId = ? AND StoreId = ? AND DeletedAt IS NULL', [userId, ctx.storeId]);
    if (!old) throw new AppError(404, 'Employee not found.');
    const isActive = input.isActive !== false;
    if (userId === ctx.userId && (!isActive || role !== old.RoleCode)) throw new AppError(409, 'You cannot deactivate yourself or change your own role.');
    await q('UPDATE store.Users SET FullName = ?, Phone = ?, RoleCode = ?, IsActive = ? WHERE UserId = ?', [fullName, phone, role, isActive ? 1 : 0, userId]);
    const changes = [old.RoleCode !== role && `role ${ROLES[old.RoleCode]} → ${ROLES[role]}`, Boolean(old.IsActive) !== isActive && (isActive ? 'activated' : 'deactivated')];
    if (input.password) {
      await q('UPDATE store.Users SET PasswordHash = ?, MustChangePassword = 1, FailedLogins = 0, LockedUntil = NULL WHERE UserId = ?', [await hashPassword(checkPassword(input.password, old.Username)), userId]);
      changes.push('new password set');
    }
    if (!isActive || input.password || role !== old.RoleCode) await q('DELETE FROM store.Sessions WHERE UserId = ? AND UserId <> ?', [userId, ctx.userId]);
    await audit(q, ctx, 'user.edit', 'user', userId, `${fullName}: ${changes.filter(Boolean).join(', ') || 'details changed'}`);
    return { id: userId };
  });
}

/** The account is gone for good and its user name is free again. Past records keep the person's name. */
export async function deleteUser(db, ctx, id) {
  const userId = idOf(id, 'Employee');
  if (userId === ctx.userId) throw new AppError(409, 'You cannot delete your own account.');
  const unusable = await hashPassword(randomBytes(32).toString('hex'));
  return db.transaction(async (q) => {
    await lockStore(q, ctx.storeId);
    // Two managers deleting each other at the same moment would leave a store without management.
    if (!(await q('SELECT 1 AS x FROM store.Users WHERE UserId = ? AND IsActive = 1', [ctx.userId])).length) throw new AppError(401, 'Please sign in.');
    const [old] = await q('SELECT * FROM store.Users WHERE UserId = ? AND StoreId = ? AND DeletedAt IS NULL', [userId, ctx.storeId]);
    if (!old) throw new AppError(404, 'Employee not found.');
    await q('DELETE FROM store.Sessions WHERE UserId = ?', [userId]);
    await q("UPDATE store.Tasks SET AssignedTo = NULL WHERE AssignedTo = ? AND Status IN ('PENDING', 'AWAITING_APPROVAL', 'APPROVED', 'IN_PROGRESS')", [userId]);
    // Nobody can choose a user name with a colon, so this one never collides.
    await q("UPDATE store.Users SET IsActive = 0, DeletedAt = ?, Username = ?, Phone = '', PasswordHash = ? WHERE UserId = ?", [stamp(ctx.now), `deleted:${userId}`, unusable, userId]);
    await audit(q, ctx, 'user.delete', 'user', userId, `${old.FullName} (${old.Username}) deleted`);
    return { ok: true };
  });
}

export async function saveSettings(db, ctx, input) {
  const critical = wholeNumber(input.criticalDays, 'Critical', 1, 60);
  const soon = wholeNumber(input.soonDays, 'Expiring soon', 2, 365);
  if (soon <= critical) invalid({ soonDays: '"Expiring soon" must start earlier than "critical".' });
  const percent = (v, label) => { const n = money(v, label, { required: true, max: 90 }); if (n < 1) throw new AppError(400, `${label} must be from 1 to 90.`); return n; };
  const values = [text(input.name, 100, 'Store name', { required: true }), text(input.address, 200, 'Address'), critical, soon, wholeNumber(input.salesWindowDays, 'Sales period', 7, 365),
    input.sellOnExpiryDay ? 1 : 0, percent(input.soonDiscount, 'Discount for expiring soon'), percent(input.criticalDiscount, 'Discount for critical'), input.writeOffApproval ? 1 : 0];
  await db.transaction(async (q) => {
    await q('UPDATE store.Stores SET Name = ?, Address = ?, CriticalDays = ?, SoonDays = ?, SalesWindowDays = ?, SellOnExpiryDay = ?, SoonDiscount = ?, CriticalDiscount = ?, WriteOffApproval = ? WHERE StoreId = ?', [...values, ctx.storeId]);
    await audit(q, ctx, 'settings.save', 'store', ctx.storeId, `Critical ${critical} days, soon ${soon} days, sale on the expiry day ${input.sellOnExpiryDay ? 'allowed' : 'not allowed'}`);
  });
  return { ok: true };
}
