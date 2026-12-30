// The HTTP API under /api. Every route names the permission it needs; costs are removed from answers
// for roles that may not see them. Used by `npm run dev` (Vite) and `npm start` (server/index.js).
import { can, ROLES } from '../shared/platform.js';
import { AppError } from './db.js';
import * as auth from './services/auth.js';
import * as catalog from './services/catalog.js';
import * as stock from './services/stock.js';
import * as tasks from './services/tasks.js';
import * as reports from './services/reports.js';
import { settingsOf } from './services/common.js';
import { runEngine } from './services/engine.js';
import { migrateRecords, oldTableRecords } from './services/migrate.js';

const MAX_BODY = 8 * 1024 * 1024;
const COOKIE = 'eg_session';
const LOCAL = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const RECHECK = { recheck: true }; // the recommendations depend on what this route changes

// [method, path, permission (null: any signed-in employee), handler({ db, ctx, id, body, query, token }), options]
const ROUTES = [
  ['GET', 'pulse', null, ({ db, ctx }) => reports.pulse(db, ctx)],
  ['GET', 'lists', null, ({ db, ctx }) => catalog.formLists(db, ctx)],
  ['GET', 'settings', null, ({ db, ctx }) => settingsOf(db.query, ctx.storeId)],
  ['PUT', 'settings', 'settings.manage', ({ db, ctx, body }) => auth.saveSettings(db, ctx, body), RECHECK],
  ['PUT', 'profile', null, ({ db, ctx, body }) => auth.updateProfile(db, ctx, body)],
  ['POST', 'password', null, ({ db, ctx, body, token }) => auth.changePassword(db, ctx, body, token)],
  ['GET', 'users', 'users.manage', ({ db, ctx }) => auth.listUsers(db, ctx)],
  ['POST', 'users', 'users.manage', ({ db, ctx, body }) => auth.saveUser(db, ctx, null, body)],
  ['PUT', 'users/:id', 'users.manage', ({ db, ctx, id, body }) => auth.saveUser(db, ctx, id, body)],
  ['DELETE', 'users/:id', 'users.manage', ({ db, ctx, id }) => auth.deleteUser(db, ctx, id)],

  ['GET', 'products', null, ({ db, ctx }) => catalog.listProducts(db, ctx)],
  ['POST', 'products', 'product.edit', ({ db, ctx, body }) => catalog.saveProduct(db, ctx, null, body)],
  ['POST', 'products/import', 'product.edit', ({ db, ctx, body }) => catalog.importProducts(db, ctx, body)],
  ['PUT', 'products/:id', 'product.edit', ({ db, ctx, id, body }) => catalog.saveProduct(db, ctx, id, body)],
  ['POST', 'products/:id/image', 'product.edit', ({ db, ctx, id, body }) => catalog.saveImage(db, ctx, id, body)],
  ['GET', 'lookup', null, ({ db, ctx, query }) => catalog.lookupCode(db, ctx, query.get('code'))],
  ['GET', 'suppliers', null, ({ db, ctx }) => catalog.listSuppliers(db, ctx)],
  ['POST', 'suppliers', 'supplier.add', ({ db, ctx, body }) => catalog.saveSupplier(db, ctx, null, body, can(ctx.role, 'supplier.edit'))],
  ['PUT', 'suppliers/:id', 'supplier.edit', ({ db, ctx, id, body }) => catalog.saveSupplier(db, ctx, id, body, true), RECHECK],

  ['GET', 'batches', null, ({ db, ctx }) => reports.listBatches(db, ctx)],
  ['GET', 'batches/:id', null, ({ db, ctx, id }) => reports.batchDetails(db, ctx, id)],
  ['POST', 'receipts', 'stock.receive', ({ db, ctx, body }) => stock.receive(db, ctx, { ...body, source: body.source === 'SCAN' ? 'SCAN' : 'MANUAL', legacyId: null }), RECHECK],
  ['PUT', 'batches/:id', 'batch.correct', ({ db, ctx, id, body }) => stock.correctBatch(db, ctx, id, body), RECHECK],
  ['POST', 'batches/:id/move', 'stock.move', ({ db, ctx, id, body }) => stock.transfer(db, ctx, id, body), RECHECK],
  ['POST', 'batches/:id/shelf', 'stock.move', ({ db, ctx, id, body }) => stock.changeShelf(db, ctx, id, body)],

  ['GET', 'sales', 'sale.view', ({ db, ctx, query }) => stock.listSales(db, ctx, Object.fromEntries(query))],
  ['POST', 'sales', 'sale.record', ({ db, ctx, body }) => stock.sell(db, ctx, { items: body.items }), RECHECK],
  ['POST', 'sales/import', 'sale.import', ({ db, ctx, body }) => stock.importSales(db, ctx, body), RECHECK],
  ['POST', 'sales/:id/return', 'sale.record', ({ db, ctx, id, body }) => stock.customerReturn(db, ctx, id, body), RECHECK],

  ['GET', 'issues', 'issue.resolve', ({ db, ctx }) => stock.listIssues(db, ctx)],
  ['POST', 'issues', 'issue.report', ({ db, ctx, body }) => stock.reportIssue(db, ctx, body)],
  ['POST', 'issues/:id/resolve', 'issue.resolve', ({ db, ctx, id, body }) => stock.resolveIssue(db, ctx, id, body), RECHECK],

  ['GET', 'tasks', 'task.view', ({ db, ctx }) => tasks.listTasks(db, ctx)],
  ['POST', 'tasks', 'task.manage', ({ db, ctx, body }) => tasks.requestTask(db, ctx, body)],
  ['POST', 'tasks/:id/start', 'task.work', ({ db, ctx, id }) => tasks.startTask(db, ctx, id)],
  ['POST', 'tasks/:id/complete', 'task.work', ({ db, ctx, id, body }) => tasks.completeTask(db, ctx, id, body), RECHECK],
  ['POST', 'tasks/:id/decide', 'task.manage', ({ db, ctx, id, body }) => tasks.decideTask(db, ctx, id, body)],
  ['POST', 'tasks/:id/assign', 'task.manage', ({ db, ctx, id, body }) => tasks.assignTask(db, ctx, id, body)],
  ['POST', 'tasks/:id/cancel', 'task.manage', ({ db, ctx, id, body }) => tasks.cancelTask(db, ctx, id, body)],
  ['GET', 'returns', 'return.view', ({ db, ctx }) => tasks.listReturns(db, ctx)],
  ['POST', 'returns/:id/settle', 'return.settle', ({ db, ctx, id, body }) => tasks.settleReturn(db, ctx, id, body)],

  ['GET', 'operator', 'stock.receive', ({ db, ctx }) => reports.operatorSummary(db, ctx)],
  ['GET', 'analytics', 'reports.view', ({ db, ctx, query }) => reports.analytics(db, ctx, Object.fromEntries(query))],
  ['GET', 'daily-sales', 'reports.view', ({ db, ctx }) => reports.dailySales(db, ctx)],
  ['GET', 'movements', 'activity.view', ({ db, ctx, query }) => reports.listMovements(db, ctx, Object.fromEntries(query))],
  ['GET', 'activity', 'activity.view', ({ db, ctx, query }) => reports.activity(db, ctx, Object.fromEntries(query))],
  ['GET', 'notifications', null, ({ db, ctx }) => reports.listNotifications(db, ctx)],
  ['POST', 'notifications/read', null, ({ db, ctx, body }) => reports.readNotifications(db, ctx, body)],

  ['GET', 'old-records', 'records.migrate', async ({ db }) => ({ records: await oldTableRecords(db) })],
  ['POST', 'old-records', 'records.migrate', async ({ db, ctx, body }) => migrateRecords(db, ctx, body.fromTable ? await oldTableRecords(db) : body.records), RECHECK],
].map(([method, path, permission, handler, options = {}]) => ({ method, parts: path.split('/'), permission, handler, ...options }));

function findRoute(method, path) {
  const parts = path.split('/');
  const fits = (r) => r.parts.length === parts.length && r.parts.every((p, i) => p === ':id' || p === parts[i]);
  const matches = ROUTES.filter((r) => r.method === method && fits(r)).sort((a, b) => a.parts.filter((p) => p === ':id').length - b.parts.filter((p) => p === ':id').length);
  return matches[0] && { route: matches[0], id: parts[matches[0].parts.indexOf(':id')] };
}

async function readJson(req) {
  if (!/^application\/json\b/.test(req.headers['content-type'] || '')) throw new AppError(415, 'Expected JSON.');
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new AppError(413, 'This is too much data.');
    chunks.push(chunk);
  }
  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
  } catch {
    throw new AppError(400, 'Invalid JSON.');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new AppError(400, 'Invalid JSON.');
  return body;
}

const withoutCosts = (value) => JSON.parse(JSON.stringify(value, (key, v) => (['unitCost', 'cost', 'credited', 'creditPercent'].includes(key) ? undefined : v)));

/** The first transaction also stores the id of the request, so the same request cannot take effect twice. */
function onceDb(db, ctx, requestId) {
  let noted = false;
  return {
    ...db,
    transaction: (fn) => db.transaction(async (q) => {
      if (!noted) {
        await q("INSERT INTO store.Requests (RequestId, UserId, Response) VALUES (?, ?, N'')", [requestId, ctx.userId]);
        const result = await fn(q);
        noted = true;
        return result;
      }
      return fn(q);
    }),
  };
}

/**
 * databases: { live, demo } (demo may be missing). lan: other devices in the store's network may connect.
 */
export function createApi({ databases, lan = false }) {
  const inFlight = new Map();

  function checkCaller(req) {
    const { host = '', origin } = req.headers;
    if (!lan && (!LOCAL.has(req.socket.remoteAddress) || !/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host))) throw new AppError(403, 'ExpiryGuard is open to this computer only. See "Other devices" in the README.');
    // Another website may not send requests with the employee's session.
    if (origin && ![`http://${host}`, `https://${host}`].includes(origin)) throw new AppError(403, 'This request came from another website.');
    if (req.headers['sec-fetch-site'] && !['same-origin', 'none'].includes(req.headers['sec-fetch-site'])) throw new AppError(403, 'This request came from another website.');
  }

  function sessionOf(req) {
    const cookie = (req.headers.cookie || '').split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1) || '';
    const [store, token] = cookie.split('.');
    return { store: databases[store] ? store : null, token };
  }
  const setCookie = (req, res, value, maxAge) => res.setHeader('Set-Cookie', `${COOKIE}=${value}; Path=/api; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : ''}`);
  const publicUser = (user, store) => ({ ...user, roleName: ROLES[user.role], demo: store === 'demo' });

  async function open(req, res, path) {
    const { store, token } = sessionOf(req);
    if (req.method === 'GET' && path === 'session') {
      const user = store ? await auth.userOfToken(databases[store], token) : null;
      return { platform: true, user: user && publicUser(user, store), needsSetup: await auth.needsSetup(databases.live), hasDemo: !!databases.demo && !(await auth.needsSetup(databases.demo).catch(() => true)) };
    }
    if (req.method === 'POST' && (path === 'login' || path === 'setup')) {
      const body = await readJson(req);
      const where = path === 'login' && body.demo ? 'demo' : 'live';
      if (!databases[where]) throw new AppError(404, 'The demo store does not exist yet. Run: npm run demo:reset');
      // Local laptop setup must run on the laptop itself. On a cloud host (lan is forced on there)
      // the first visitor sets up the store — same self-gating as before: once any user exists,
      // auth.setup refuses, so the window is just the minutes between deploy and first-run.
      if (path === 'setup' && !lan && !LOCAL.has(req.socket.remoteAddress)) throw new AppError(403, 'Set up the store on the computer it runs on.');
      const session = await (path === 'setup' ? auth.setup : auth.login)(databases[where], body);
      setCookie(req, res, `${where}.${session.token}`, session.maxAge);
      return { user: publicUser(session.user, where) };
    }
    // No session yet: management has to activate the account first.
    if (req.method === 'POST' && path === 'signup') return auth.signup(databases.live, await readJson(req));
    if (req.method === 'POST' && path === 'logout') {
      if (store) await auth.logout(databases[store], token);
      setCookie(req, res, '', 0);
      return { ok: true };
    }
    return undefined;
  }

  async function answer(req, res, path, query) {
    checkCaller(req);
    const early = await open(req, res, path);
    if (early !== undefined) return early;

    const { store, token } = sessionOf(req);
    const db = databases[store];
    const user = db && (await auth.userOfToken(db, token));
    if (!user) throw new AppError(401, 'Please sign in.');
    const ctx = { storeId: user.storeId, userId: user.id, role: user.role, now: new Date() };

    const image = /^products\/(\d+)\/image$/.exec(path);
    if (req.method === 'GET' && image) return { image: await catalog.readImage(db, ctx, image[1]) };

    const found = findRoute(req.method, path);
    if (!found) throw new AppError(404, 'Not found.');
    const { route, id } = found;
    if (user.mustChangePassword && !['password', 'pulse', 'settings', 'lists'].includes(route.parts[0])) throw new AppError(403, 'Choose your own password first.');
    if (route.permission && !can(user.role, route.permission)) throw new AppError(403, `Your role (${ROLES[user.role]}) may not do this.`);

    const visible = (data) => (can(user.role, 'cost.view') ? data : withoutCosts(data));
    if (req.method === 'GET') return visible(await route.handler({ db, ctx, id, query }));

    const body = await readJson(req);
    const requestId = req.headers['x-request-id'];
    const run = async (useDb) => {
      const result = visible(await route.handler({ db: useDb, ctx, id, body, query, token }));
      // The change itself is saved; if the check fails, the next one (hourly) catches up.
      if (route.recheck) await runEngine(db, ctx.storeId).catch((err) => console.error('[expiry check]', err));
      return result;
    };
    if (!/^[\w-]{8,64}$/.test(requestId || '')) return run(db);

    const key = `${store}:${user.id}:${requestId}`;
    if (inFlight.has(key)) return inFlight.get(key);
    const work = (async () => {
      const [before] = await db.query('SELECT Response FROM store.Requests WHERE UserId = ? AND RequestId = ?', [user.id, requestId]);
      if (before) {
        if (!before.Response) throw new AppError(409, 'This was already saved. Reload the page.');
        return JSON.parse(before.Response);
      }
      const result = await run(onceDb(db, ctx, requestId));
      await db.query('UPDATE store.Requests SET Response = ? WHERE UserId = ? AND RequestId = ?', [JSON.stringify(result ?? null), user.id, requestId]);
      return result;
    })().finally(() => inFlight.delete(key));
    inFlight.set(key, work);
    return work;
  }

  return async function handle(req, res, next) {
    const url = new URL(req.url || '/', 'http://x');
    if (!url.pathname.startsWith('/api/')) return next();
    const send = (status, body) => {
      res.statusCode = status;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.end(JSON.stringify(body));
    };
    try {
      const result = await answer(req, res, url.pathname.slice(5), url.searchParams);
      if (result?.image?.data) {
        res.setHeader('Content-Type', result.image.type);
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'private, max-age=86400');
        return res.end(result.image.data);
      }
      return send(200, result ?? null);
    } catch (err) {
      if (!(err instanceof AppError)) console.error('[api]', err);
      return send(err instanceof AppError ? err.status : 500, err instanceof AppError ? { error: err.message, fields: err.fields } : { error: 'Something went wrong on the server. Nothing was saved.' });
    }
  };
}
