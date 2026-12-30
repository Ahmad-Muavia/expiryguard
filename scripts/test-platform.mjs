// The whole backend over HTTP, on real SQL Server, in databases of its own that are deleted afterwards.
//   npm run test:platform                 all parts, one after the other
//   node scripts/test-platform.mjs flow   one part: flow | stock | access | records
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createApi } from '../server/api.js';
import { createDb } from '../server/db.js';
import { runEngine } from '../server/services/engine.js';
import { addDays, dateOf } from '../server/services/common.js';

const envFile = fileURLToPath(new URL('../.env.local', import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile);
const host = process.env.SQLSERVER_HOST;
if (!host) {
  console.log('SQLSERVER_HOST is not set: platform tests skipped.');
  process.exit(0);
}
const driver = process.env.SQLSERVER_DRIVER || undefined;

let failures = 0;
let count = 0;
function check(name, cond, detail) {
  count++;
  if (cond) return console.log(`  ok   ${name}`);
  failures++;
  return console.log(`  FAIL ${name}`, detail === undefined ? '' : JSON.stringify(detail).slice(0, 600));
}
const inDays = (n) => dateOf(addDays(new Date(), n));
const PASSWORD = 'long-enough-1';

/** A store with one employee per role, a server, and one signed-in client each. */
async function withStore(part, fn) {
  const name = `ExpiryGuardTest_${part}_${process.pid}`;
  const db = createDb({ host, driver, database: name });
  const server = createServer((req, res) => createdApi(req, res, () => { res.statusCode = 404; res.end(); }));
  const createdApi = createApi({ databases: { live: db } });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const client = () => {
    let cookie = '';
    const call = async (method, path, body, { headers = {}, requestId = randomUUID(), raw = false } = {}) => {
      const res = await fetch(`${base}/api/${path}`, { method, headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}), ...(method === 'GET' ? {} : { 'x-request-id': requestId }), ...headers }, body: body ? JSON.stringify(body) : undefined });
      const set = res.headers.get('set-cookie');
      if (set) { call.setCookie = set; cookie = set.split(';')[0]; }
      if (raw) return res;
      return { status: res.status, data: await res.json().catch(() => null) };
    };
    return call;
  };
  try {
    const manager = client();
    const first = await manager('POST', 'setup', { storeName: 'Test Mart', fullName: 'Mona', username: 'mona', password: PASSWORD });
    if (first.status !== 200) throw new Error(`setup failed: ${JSON.stringify(first)}`);
    const people = { manager };
    for (const [key, role] of [['operator', 'OPERATOR'], ['shelf', 'SHELF']]) {
      await manager('POST', 'users', { username: key, fullName: `${key} one`, role, password: PASSWORD });
      people[key] = client();
      await people[key]('POST', 'login', { username: key, password: PASSWORD });
      await people[key]('POST', 'password', { current: PASSWORD, password: `${PASSWORD}-new` });
    }
    const ledgerOk = async () => !(await db.query(`WITH m AS (SELECT BatchId, ToZone AS Zone, Quantity AS n FROM store.StockMovements WHERE ToZone IS NOT NULL UNION ALL SELECT BatchId, FromZone, -Quantity FROM store.StockMovements WHERE FromZone IS NOT NULL)
      SELECT 1 AS x FROM (SELECT BatchId, Zone, SUM(n) AS n FROM m GROUP BY BatchId, Zone) l FULL JOIN store.InventoryBalances i ON i.BatchId = l.BatchId AND i.Zone = l.Zone WHERE ISNULL(l.n, 0) <> ISNULL(i.Quantity, 0)`)).length;
    await fn({ db, client, ...people, ledgerOk });
    check('every quantity equals the sum of its movements', await ledgerOk());
  } finally {
    server.close();
    await db.close();
    const master = createDb({ host, driver, database: 'master' });
    await master.raw(`IF DB_ID(N'${name}') IS NOT NULL BEGIN ALTER DATABASE [${name}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [${name}]; END`);
    await master.close();
  }
}
const delivery = (o = {}) => ({ product: { name: 'TUC Original', brand: 'LU', category: 'Snacks', barcode: '2900000000018' }, supplierName: 'Snack Supplier', quantity: 100, cartons: 5, unitsPerCarton: 20, unitCost: 80, unitPrice: 120, expiryDate: inDays(25), ...o });
const batchOf = async (who, id) => (await who('GET', `batches/${id}`)).data.batch;
const taskOf = async (who, action, id) => (await who('GET', 'tasks')).data.find((t) => t.action === action && (!id || t.batchId === id) && !['COMPLETED', 'CANCELLED', 'REJECTED'].includes(t.status));

const PARTS = {
  // The scenario of the requirements, step by step
  async flow({ db, manager, operator, shelf }) {
    console.log('From delivery to management report');
    let r = await operator('GET', 'lookup?code=2900000000018');
    check('unknown barcode: no product, nothing is guessed', r.data.product === null, r);
    r = await operator('POST', 'receipts', delivery());
    check('operator registers 100 units, batch gets the code B001', r.status === 200 && r.data.code === 'B001' && r.data.newProduct, r);
    const id = r.data.batchId;
    let b = await batchOf(operator, id);
    check('100 in the warehouse, 0 on the shelf', b.warehouse === 100 && b.shelf === 0 && b.stockStatus === 'IN_WAREHOUSE', b);
    check('the barcode now finds the product', (await operator('GET', 'lookup?code=2900000000018')).data.product?.name === 'TUC Original');

    let task = await taskOf(shelf, 'PLACE', id);
    check('shelf staff have a placement task and a notification', task?.quantity === 100 && (await shelf('GET', 'notifications')).data.some((n) => n.kind === 'PLACEMENT'), task);
    check('selling before it is on the shelf is refused', (await shelf('POST', 'sales', { items: [{ productId: b.productId, quantity: 1 }] })).status === 409);
    await shelf('POST', `tasks/${task.id}/start`, {});
    r = await shelf('POST', `tasks/${task.id}/complete`, { quantity: 60, location: 'Aisle 2', finish: true });
    b = await batchOf(shelf, id);
    check('60 moved: 40 warehouse, 60 shelf, task completed', b.warehouse === 40 && b.shelf === 60 && b.shelfLocation === 'Aisle 2' && r.data.status === 'COMPLETED', { b, r });

    r = await shelf('POST', 'sales', { items: [{ productId: b.productId, quantity: 20 }] });
    b = await batchOf(shelf, id);
    check('20 sold: 40 shelf, 40 warehouse, Rs. 2,400', b.shelf === 40 && b.warehouse === 40 && r.data.total === 2400 && b.stockStatus === 'PARTIALLY_SOLD', { b, r });
    check('the batch is marked as assumed (FEFO)', r.data.lines[0].assumed === true);
    check('the days left and the status are right', b.daysLeft === 25 && b.expiryStatus === 'SOON', b);
    check('a recommendation with its reason, marked as uncertain', b.advice?.action === 'DISCOUNT' && b.advice.confidence === 'LOW' && /Low confidence/.test(b.advice.reason), b.advice);

    task = await taskOf(manager, 'DISCOUNT', id);
    check('management is asked to approve', task?.status === 'AWAITING_APPROVAL' && (await manager('GET', 'notifications')).data.some((n) => n.kind === 'APPROVAL'), task);
    let a = (await manager('GET', 'analytics')).data;
    check('exposure is 80 units at cost, Rs. 6,400', a.kpis.exposure === 6400 && a.kpis.nearUnits === 80, a.kpis);
    check('estimated loss = unsold units at cost', a.kpis.estimatedLoss === (await batchOf(manager, id)).advice.unsold * 80, a.kpis);
    check('shelf staff cannot do it before the approval', (await shelf('POST', `tasks/${task.id}/complete`, {})).status === 409);
    check('shelf staff cannot approve it', (await shelf('POST', `tasks/${task.id}/decide`, { decision: 'APPROVED' })).status === 403);
    r = await manager('POST', `tasks/${task.id}/decide`, { decision: 'APPROVED', discountPercent: 25 });
    check('approved with 25%', r.data.status === 'APPROVED' && r.data.discountPercent === 25, r);
    check('shelf staff are told', (await shelf('GET', 'notifications')).data.some((n) => n.title === 'Approved, ready to do'));
    check('the price is unchanged until the label is on', (await batchOf(shelf, id)).discount === null);
    r = await shelf('POST', `tasks/${task.id}/complete`, {});
    check('done: the batch is 25% off', r.data.status === 'COMPLETED' && (await batchOf(shelf, id)).discount === 25, r);
    r = await shelf('POST', 'sales', { items: [{ productId: b.productId, quantity: 10 }] });
    check('10 sold at Rs. 90', r.data.total === 900, r);

    console.log('Supplier return');
    const supplier = (await manager('GET', 'suppliers')).data[0];
    await manager('PUT', `suppliers/${supplier.id}`, { ...supplier, acceptsReturns: true, returnNoticeDays: 10, creditPercent: 65 });
    r = await manager('POST', 'tasks', { action: 'RETURN', batchId: id, quantity: 40, reason: 'Slow this month' });
    check('management starts a return of 40; it counts as approved', r.data.status === 'APPROVED', r);
    r = await shelf('POST', `tasks/${r.data.id}/complete`, {});
    b = await batchOf(manager, id);
    check('40 left the stock (warehouse first): 0 and 30 remain', b.warehouse === 0 && b.shelf === 30 && b.remaining === 30, b);
    a = (await manager('GET', 'analytics')).data.kpis;
    check('no recovery before the credit is confirmed; Rs. 2,080 expected', a.recovered === 0 && a.awaitingCredit === 2080 && a.realizedLoss === 0, a);
    const back = (await manager('GET', 'returns')).data[0];
    check('a credit above the cost is refused', (await manager('POST', `returns/${back.id}/settle`, { credit: 99999, reference: 'x' })).status === 400);
    r = await manager('POST', `returns/${back.id}/settle`, { credit: 2600, reference: 'CN-1' });
    check('Rs. 3,200 cost, Rs. 2,600 credit: Rs. 600 not recovered', r.data.unrecovered === 600, r);
    check('it cannot be credited twice', (await manager('POST', `returns/${back.id}/settle`, { credit: 2600, reference: 'CN-1' })).status === 409);
    a = (await manager('GET', 'analytics')).data.kpis;
    check('report: recovery 2,600, loss 600, discount impact 300, revenue 3,300, 30 sold', a.recovered === 2600 && a.realizedLoss === 600 && a.discountImpact === 300 && a.revenue === 3300 && a.soldToday === 30, a);

    console.log('The batch expires');
    await runEngine(db, 1, addDays(new Date(), 26));
    const later = await db.query("SELECT TaskId, Action, Status FROM store.Tasks WHERE BatchId = ? AND Action = 'QUARANTINE'", [id]);
    check('the scheduled check asks for quarantine, without approval', later.length === 1 && later[0].Status === 'PENDING', later);
    await db.query('UPDATE store.Batches SET ExpiryDate = ? WHERE BatchId = ?', [inDays(-1), id]);
    r = await shelf('POST', 'sales', { items: [{ productId: b.productId, quantity: 1 }] });
    check('expired stock cannot be sold', r.status === 409 && /expired/.test(r.data.error), r);
    r = await shelf('POST', `tasks/${later[0].TaskId}/complete`, {});
    b = await batchOf(shelf, id);
    check('30 units are in quarantine', b.quarantined === 30 && b.shelf === 0 && b.stockStatus === 'QUARANTINED', { r, b });
    task = await taskOf(manager, 'DISPOSE', id);
    check('disposal needs approval', task?.status === 'AWAITING_APPROVAL', task);
    r = await manager('POST', `tasks/${task.id}/decide`, { decision: 'REJECTED' });
    check('a rejection needs a reason', r.status === 400, r);
    await manager('POST', `tasks/${task.id}/decide`, { decision: 'APPROVED' });
    await shelf('POST', `tasks/${task.id}/complete`, {});
    a = (await manager('GET', 'analytics')).data.kpis;
    b = await batchOf(manager, id);
    check('written off at cost: Rs. 2,400; total loss 3,000', a.writtenOff === 2400 && a.realizedLoss === 3000 && b.remaining === 0 && b.stockStatus === 'DISPOSED', { a, b });
    check('the activity log names everybody', new Set((await manager('GET', 'activity')).data.map((x) => x.employee)).size >= 3);
  },

  async stock({ db, manager, operator, shelf }) {
    console.log('Batches');
    let r = await operator('POST', 'receipts', delivery());
    const { batchId: first, productId } = r.data;
    r = await operator('POST', 'receipts', delivery({ productId, quantity: 20, cartons: 1 }));
    check('same product, date, lot, supplier and price: added to the batch, own receipt', r.data.merged && r.data.remaining === 120 && (await operator('GET', `batches/${first}`)).data.receipts.length === 2, r);
    r = await operator('POST', 'receipts', delivery({ productId, unitCost: 85 }));
    check('another purchase price: a batch of its own', !r.data.merged, r);
    const costly = r.data.batchId;
    r = await operator('POST', 'receipts', delivery({ productId, expiryDate: inDays(90) }));
    check('another expiry date: a batch of its own', !r.data.merged, r);
    const later = r.data.batchId;
    r = await operator('POST', 'receipts', delivery());
    check('the same barcode as a new product is refused', r.status === 400 && r.data.fields?.barcode, r);
    r = await operator('POST', 'receipts', delivery({ product: { name: 'tuc  ORIGINAL', brand: 'lu', category: 'Snacks' } }));
    check('the same name as a new product is refused', r.status === 400 && r.data.fields?.name, r);
    r = await operator('POST', 'receipts', delivery({ product: { name: 'Loose Rusk', category: 'Bakery' }, expiryDate: inDays(12) }));
    check('a product without a barcode gets a SKU', r.status === 200 && (await operator('GET', 'products')).data.find((p) => p.id === r.data.productId).sku.startsWith('EG-'), r);

    console.log('Dates');
    const refused = async (o) => (await operator('POST', 'receipts', delivery({ productId, ...o })));
    check('31 February', (await refused({ expiryDate: '2027-02-31' })).data.fields?.expiryDate);
    check('expiry before manufacture', (await refused({ mfgDate: inDays(-3), expiryDate: inDays(-5), acceptExpired: true })).data.fields?.expiryDate);
    check('manufactured in the future', (await refused({ mfgDate: inDays(3) })).data.fields?.mfgDate);
    check('no date and no explanation', (await refused({ expiryDate: '' })).data.fields?.expiryDate);
    check('already expired', (await refused({ expiryDate: inDays(-1) })).data.fields?.expiryDate);
    check('no cost', (await refused({ unitCost: '' })).status === 400);
    check('more units than the cartons hold', (await refused({ quantity: 101 })).data.fields?.quantity);
    r = await refused({ expiryDate: inDays(-1), acceptExpired: true });
    check('already expired but accepted: straight to quarantine', (await batchOf(operator, r.data.batchId)).quarantined === 100, r);
    r = await refused({ expiryDate: '2028-02' });
    let b = await batchOf(operator, r.data.batchId);
    check('month only: valid to the end of the month', b.expiryDate === '2028-02-29' && b.expiryMonthOnly, b);
    r = await operator('POST', 'receipts', delivery({ product: { name: 'Mystery Jam', category: 'Grocery' }, expiryDate: '', checkLater: true, quantity: 10, cartons: null }));
    const jam = r.data;
    b = await batchOf(operator, jam.batchId);
    check('date to be checked: status unknown, no shelf task', b.expiryStatus === 'UNKNOWN' && b.advice.action === 'VERIFY' && !(await taskOf(shelf, 'PLACE', jam.batchId)), b);
    check('it cannot go on the shelf', (await shelf('POST', `batches/${jam.batchId}/move`, { type: 'TO_SHELF', quantity: 1 })).status === 409);
    r = await operator('PUT', `batches/${jam.batchId}`, { expiryDate: inDays(200), unitCost: 80, unitPrice: 120, supplierName: 'Snack Supplier', quantity: 12 });
    check('operator enters the date and corrects the quantity: 12, task appears', r.data.expiryStatus === 'SAFE' && r.data.remaining === 12 && !!(await taskOf(shelf, 'PLACE', jam.batchId)), r);

    console.log('Shelf, FEFO and sales');
    const move = (id, body) => shelf('POST', `batches/${id}/move`, body);
    check('more than the warehouse holds', (await move(first, { type: 'TO_SHELF', quantity: 121 })).status === 409);
    check('0, fractions and text', (await Promise.all([0, 1.5, -4, 'x'].map((quantity) => move(first, { type: 'TO_SHELF', quantity })))).every((x) => x.status === 400));
    await move(later, { type: 'TO_SHELF', quantity: 50, location: 'A1' });
    check('later batch on the shelf first: rotation is asked for', !!(await taskOf(shelf, 'PLACE', first)) || !!(await taskOf(shelf, 'ROTATE', first)));
    await move(first, { type: 'TO_SHELF', quantity: 30, location: 'A1' });
    b = (await move(first, { type: 'TO_WAREHOUSE', quantity: 5 })).data;
    check('back to the warehouse', b.shelf === 25 && b.warehouse === 95, b);
    r = await shelf('POST', 'sales', { items: [{ productId, quantity: 40 }] });
    check('40 sold: 25 from the earlier batch, 15 from the later one', r.data.lines?.map((l) => `${l.batchId}:${l.quantity}`).join() === `${first}:25,${later}:15`, r);
    r = await shelf('POST', 'sales', { items: [{ productId, batchId: later, quantity: 5 }] });
    check('a batch read from the pack is not an assumption', r.data.lines[0].batchId === later && r.data.lines[0].assumed === false, r);
    check('a price below the approved one is refused', (await shelf('POST', 'sales', { items: [{ productId, quantity: 1, unitPrice: 100 }] })).status === 403);
    check('more than the shelf holds, spread over two lines', (await shelf('POST', 'sales', { items: [{ productId, quantity: 20 }, { productId, quantity: 20 }] })).status === 409);
    check('a refused sale changes nothing', (await batchOf(shelf, later)).shelf === 30);
    const [sold] = (await shelf('GET', 'sales')).data.filter((s) => s.batchId === later);
    r = await shelf('POST', `sales/${sold.id}/return`, { quantity: 2, condition: 'GOOD' });
    check('customer return, good: back on the shelf', r.data.to === 'SHELF' && r.data.refund === 240 && (await batchOf(shelf, later)).shelf === 32, r);
    r = await shelf('POST', `sales/${sold.id}/return`, { quantity: 1, condition: 'DAMAGED' });
    check('customer return, damaged: quarantine', r.data.to === 'QUARANTINE', r);
    check('not more than was sold', (await shelf('POST', `sales/${sold.id}/return`, { quantity: 9, condition: 'GOOD' })).status === 400);
    await move(costly, { type: 'QUARANTINE', from: 'WAREHOUSE', quantity: 10, note: 'Leaking' });
    b = await batchOf(manager, costly);
    check('damaged units: out of the sellable stock, disposal suggested', b.quarantined === 10 && !!(await taskOf(manager, 'DISPOSE', costly)), b);

    console.log('Same request twice, and many at once');
    const requestId = randomUUID();
    const twice = await Promise.all([1, 2, 3].map(() => shelf('POST', 'sales', { items: [{ productId, batchId: later, quantity: 2 }] }, { requestId })));
    const again = await shelf('POST', 'sales', { items: [{ productId, batchId: later, quantity: 2 }] }, { requestId });
    check('one sale only, always the same answer', new Set([...twice, again].map((x) => x.data.saleId)).size === 1 && (await batchOf(shelf, later)).shelf === 30, twice);
    const rush = await Promise.all(Array.from({ length: 12 }, () => shelf('POST', 'sales', { items: [{ productId, batchId: later, quantity: 4 }] })));
    b = await batchOf(shelf, later);
    check('12 sales of 4 from 30 units: exactly 7 succeed, 2 units stay', rush.filter((x) => x.status === 200).length === 7 && b.shelf === 2, { ok: rush.map((x) => x.status), b });
    const [t1, t2] = await Promise.all([move(later, { type: 'TO_SHELF', quantity: 40 }), move(later, { type: 'TO_SHELF', quantity: 40 })]);
    check('two transfers of 40 from 50 units: one succeeds', [t1.status, t2.status].sort().join() === '200,409', [t1, t2]);
    await runEngine(db, 1);
    await Promise.all([1, 2, 3].map(() => runEngine(db, 1)));
    const doubles = await db.query("SELECT BatchId, Action FROM store.Tasks WHERE Status IN ('PENDING','AWAITING_APPROVAL','APPROVED','IN_PROGRESS') GROUP BY BatchId, Action HAVING COUNT(*) > 1");
    check('repeated checks make no second task and no second notification', !doubles.length && !(await db.query('SELECT EventKey FROM store.Notifications GROUP BY EventKey HAVING COUNT(*) > 1')).length, doubles);

    console.log('A failure in the middle');
    const before = await batchOf(shelf, later);
    await db.query("EXEC('CREATE TRIGGER store.TR_Test ON store.StockMovements AFTER INSERT AS THROW 50099, ''broken on purpose'', 1;')");
    const quiet = console.error;
    console.error = () => {};
    r = await shelf('POST', 'sales', { items: [{ productId, batchId: later, quantity: 1 }] });
    console.error = quiet;
    await db.query('DROP TRIGGER store.TR_Test');
    check('nothing is saved, and the message hides the internals', r.status === 500 && !/purpose/.test(r.data.error) && (await batchOf(shelf, later)).shelf === before.shelf, r);
    check('ledger rows cannot be changed or deleted', await db.query('UPDATE store.StockMovements SET Quantity = 1').then(() => false, () => true) && await db.query('DELETE FROM store.StockMovements').then(() => false, () => true));

    console.log('Stock check');
    r = await shelf('POST', 'issues', { kind: 'DIFFERENCE', batchId: later, zone: 'SHELF', counted: before.shelf });
    check('the count matches: nothing to report', r.data.matches === true, r);
    r = await shelf('POST', 'issues', { kind: 'DIFFERENCE', batchId: later, zone: 'SHELF', counted: before.shelf - 3, note: 'Missing' });
    check('a difference changes nothing by itself', (await batchOf(shelf, later)).shelf === before.shelf);
    await manager('POST', `issues/${r.data.id}/resolve`, { adjust: true });
    check('management accepts it: 3 fewer, Rs. 240 difference, no expiry loss', (await batchOf(shelf, later)).shelf === before.shelf - 3 && (await manager('GET', 'analytics')).data.kpis.stockDifference === 240 && (await manager('GET', 'analytics')).data.kpis.realizedLoss === 0);
    check('not twice', (await manager('POST', `issues/${r.data.id}/resolve`, { adjust: true })).status === 409);

    console.log('Rejection');
    const task = await taskOf(manager, 'DISCOUNT');
    if (task) {
      const b = (await manager('GET', 'batches')).data.find((x) => x.id === task.batchId);
      await shelf('POST', `batches/${b.id}/move`, { type: 'QUARANTINE', from: b.shelf ? 'SHELF' : 'WAREHOUSE', quantity: 1, note: 'Torn' });
      const fresh = await taskOf(manager, 'DISCOUNT', task.batchId);
      check('an undecided suggestion follows the stock', !fresh || (fresh.id === task.id && fresh.quantity === b.warehouse + b.shelf - 1 && fresh.reason !== task.reason), { before: task, fresh });
      await manager('POST', `tasks/${task.id}/decide`, { decision: 'REJECTED', note: 'Not now' });
      await runEngine(db, 1);
      check('a rejected discount is not asked for again at the same stage', !(await taskOf(manager, 'DISCOUNT', task.batchId)));
    } else check('there is a discount to reject', false, (await manager('GET', 'tasks')).data.map((t) => [t.action, t.status]));
    const { data: slow } = await operator('POST', 'receipts', delivery({ product: { name: 'Slow syrup', category: 'Grocery', barcode: '2900000000995' }, expiryDate: inDays(20) }));
    const offer = await taskOf(manager, 'DISCOUNT', slow.batchId);
    await manager('POST', `tasks/${offer?.id}/decide`, { decision: 'APPROVED', discountPercent: 5 });
    await shelf('POST', `tasks/${offer?.id}/complete`, {});
    await runEngine(db, 1);
    check('a percentage chosen by management is not questioned at the same stage', (await batchOf(manager, slow.batchId)).discount === 5 && !(await taskOf(manager, 'DISCOUNT', slow.batchId)), offer);
  },

  async access({ db, client, manager, operator, shelf }) {
    console.log('Without signing in');
    const guest = client();
    check('no data', (await Promise.all(['batches', 'products', 'analytics', 'users', 'tasks', 'pulse'].map((p) => guest('GET', p)))).every((r) => r.status === 401));
    check('no second setup', (await guest('POST', 'setup', { storeName: 'X', fullName: 'Y', username: 'yyyy', password: PASSWORD })).status === 409);
    const session = (await guest('GET', 'session')).data;
    check('session says: not signed in', session.user === null && session.needsSetup === false, session);

    console.log('Passwords and sessions');
    const stored = (await db.query("SELECT PasswordHash FROM store.Users WHERE Username = 'mona'"))[0].PasswordHash;
    check('only a salted scrypt hash is stored', /^scrypt\$.{20,}\$.{40,}$/.test(stored) && !stored.includes(PASSWORD));
    const cookie = manager.setCookie;
    check('the cookie is HttpOnly and SameSite=Strict', /HttpOnly/.test(cookie) && /SameSite=Strict/.test(cookie), cookie);
    const token = cookie.split(';')[0].split('.')[1];
    check('the token itself is not in the database', !(await db.query('SELECT 1 AS x FROM store.Sessions WHERE TokenHash = ?', [token])).length);
    check('a session token for another database is worthless', (await guest('GET', 'batches', null, { headers: { cookie: `eg_session=demo.${token}` } })).status === 401);
    await manager('POST', 'users', { username: 'newbie', fullName: 'New Person', role: 'SHELF', password: PASSWORD });
    const newbie = client();
    const wrongName = await newbie('POST', 'login', { username: 'nobody', password: 'x' });
    const wrongPass = await newbie('POST', 'login', { username: 'newbie', password: 'x' });
    check('wrong name and wrong password look the same', wrongName.status === 401 && wrongPass.data.error === wrongName.data.error);
    await newbie('POST', 'login', { username: 'newbie', password: PASSWORD });
    check('a first password must be changed before anything else', (await newbie('GET', 'batches')).status === 403);
    check('short passwords are refused', (await newbie('POST', 'password', { current: PASSWORD, password: 'short' })).status === 400);
    await newbie('POST', 'password', { current: PASSWORD, password: 'another-one-2' });
    check('then the work can start', (await newbie('GET', 'batches')).status === 200);
    const newId = (await manager('GET', 'users')).data.find((u) => u.username === 'newbie').id;
    await manager('PUT', `users/${newId}`, { fullName: 'New Person', role: 'SHELF', isActive: false });
    check('a deactivated employee is signed out at once', (await newbie('GET', 'batches')).status === 401 && (await newbie('POST', 'login', { username: 'newbie', password: 'another-one-2' })).status === 401);
    await manager('PUT', `users/${newId}`, { fullName: 'New Person', role: 'SHELF', isActive: true });
    for (let i = 0; i < 5; i++) await newbie('POST', 'login', { username: 'newbie', password: 'wrong' });
    check('five wrong passwords lock the account for a while', (await newbie('POST', 'login', { username: 'newbie', password: 'another-one-2' })).status === 429);
    check('managers cannot lock themselves out', (await manager('PUT', 'users/1', { fullName: 'Mona', role: 'SHELF' })).status === 409);

    console.log('Signing up');
    const applicant = client();
    const form = { fullName: 'Sana Applicant', username: 'sana', role: 'SHELF', password: PASSWORD };
    check('nobody can sign up as management', (await applicant('POST', 'signup', { ...form, role: 'MANAGEMENT' })).status === 400);
    check('a taken user name is refused', (await applicant('POST', 'signup', { ...form, username: 'mona' })).data.fields?.username);
    check('a short password is refused', (await applicant('POST', 'signup', { ...form, password: 'short' })).status === 400);
    const asked = await applicant('POST', 'signup', { ...form, isActive: true, storeId: 99 });
    check('signing up gives no session', asked.status === 200 && asked.data.pending && !applicant.setCookie && (await applicant('GET', 'batches')).status === 401, asked);
    const early = await applicant('POST', 'login', { username: 'sana', password: PASSWORD });
    check('no sign-in before the approval, and the reason is given', early.status === 403 && /approval/.test(early.data.error), early);
    check('with a wrong password the waiting account is not given away', (await applicant('POST', 'login', { username: 'sana', password: 'wrong' })).status === 401);
    const waiting = (await manager('GET', 'users')).data.find((u) => u.username === 'sana');
    check('management sees the request and is notified', waiting.pending && !waiting.isActive && (await manager('GET', 'notifications')).data.some((n) => n.kind === 'ACCOUNT' && n.link === 'staff'), waiting);
    check('other employees cannot approve it', (await operator('PUT', `users/${waiting.id}`, { ...waiting, isActive: true })).status === 403);
    await manager('PUT', `users/${waiting.id}`, { ...waiting, isActive: true });
    check('after the approval the sign-in works', (await applicant('POST', 'login', { username: 'sana', password: PASSWORD })).status === 200 && (await applicant('GET', 'batches')).status === 200);
    await manager('PUT', `users/${waiting.id}`, { ...waiting, isActive: false });
    check('deactivated later: no longer shown as waiting', (await manager('GET', 'users')).data.find((u) => u.username === 'sana').pending === false);

    console.log('Deleting an employee');
    check('only management may delete or add employees', (await Promise.all([operator, shelf].flatMap((who) => [who('DELETE', `users/${waiting.id}`, {}), who('POST', 'users', { ...form, username: 'other' })]))).every((x) => x.status === 403));
    check('a guest may not delete', (await guest('DELETE', `users/${waiting.id}`, {})).status === 401);
    check('management cannot delete itself', (await manager('DELETE', 'users/1', {})).status === 409);
    await manager('PUT', `users/${waiting.id}`, { ...waiting, isActive: true });
    await applicant('POST', 'login', { username: 'sana', password: PASSWORD });
    const working = (await applicant('GET', 'batches')).status;
    const gone = await manager('DELETE', `users/${waiting.id}`, {});
    check('deleted: signed out at once, no sign-in, not in the list', working === 200 && gone.status === 200 && (await applicant('GET', 'batches')).status === 401 && (await applicant('POST', 'login', { username: 'sana', password: PASSWORD })).status === 401 && !(await manager('GET', 'users')).data.some((u) => u.id === waiting.id), gone);
    check('the history keeps the name', (await manager('GET', 'activity')).data.some((a) => JSON.stringify(a).includes('Sana Applicant')));
    check('a deleted employee cannot be edited or deleted again', (await manager('PUT', `users/${waiting.id}`, { ...waiting, isActive: true })).status === 404 && (await manager('DELETE', `users/${waiting.id}`, {})).status === 404);
    check('the user name is free again', (await manager('POST', 'users', { ...form })).status === 200);

    console.log('Roles');
    const { batchId, productId } = (await operator('POST', 'receipts', delivery())).data;
    const deny = async (who, list) => (await Promise.all(list.map(([m, p, b]) => who(m, p, m === 'GET' ? undefined : b || {})))).map((r) => r.status);
    let s = await deny(operator, [['POST', `batches/${batchId}/move`], ['POST', 'sales'], ['GET', 'analytics'], ['GET', 'users'], ['PUT', 'settings'], ['POST', 'tasks/1/decide'], ['GET', 'activity'], ['PUT', 'suppliers/1']]);
    check('operator: no moving, selling, reports, users, settings or approvals', s.every((x) => x === 403), s);
    s = await deny(shelf, [['POST', 'receipts'], ['PUT', `batches/${batchId}`], ['PUT', `products/${productId}`], ['POST', 'tasks/1/decide'], ['POST', 'tasks'], ['GET', 'analytics'], ['GET', 'returns'], ['POST', 'returns/1/settle'], ['POST', 'issues/1/resolve'], ['POST', 'sales/import'], ['POST', 'suppliers']]);
    check('shelf staff: no receiving, costs, own approvals, returns or reports', s.every((x) => x === 403), s);
    s = await deny(manager, [['POST', 'receipts'], ['POST', `batches/${batchId}/move`], ['POST', 'sales'], ['POST', 'tasks/1/complete']]);
    check('management: no receiving, moving, selling or doing tasks', s.every((x) => x === 403), s);
    const seen = JSON.stringify([(await shelf('GET', 'batches')).data, (await shelf('GET', `batches/${batchId}`)).data, (await shelf('GET', 'suppliers')).data]);
    check('purchase costs never reach shelf staff', !/unitCost|"cost"|creditPercent/.test(seen));
    await operator('POST', 'suppliers', { name: 'Op Supplier', acceptsReturns: true, creditPercent: 100 });
    check('an operator can add a supplier, but not its return policy', (await manager('GET', 'suppliers')).data.find((x) => x.name === 'Op Supplier').acceptsReturns === false);

    console.log('Hostile requests');
    check('another website', (await manager('POST', 'suppliers', { name: 'Evil' }, { headers: { origin: 'http://evil.example' } })).status === 403);
    check('not JSON', (await manager('POST', 'suppliers', null, { headers: { 'content-type': 'text/plain' } })).status === 415);
    const nasty = "x'); DROP TABLE store.Sales; --";
    check('SQL in a text field is only text', (await operator('POST', 'suppliers', { name: nasty })).status === 200 && (await manager('GET', 'suppliers')).data.some((x) => x.name === nasty) && (await db.query("SELECT OBJECT_ID(N'store.Sales') AS id"))[0].id);
    check('SQL in ids and filters', (await manager('GET', "batches/1%20OR%201=1")).status === 404 && (await manager('GET', "movements?type=x'%20OR%201=1--")).data.length === 0);
    check('objects where text is expected', (await operator('POST', 'suppliers', { name: { a: 1 } })).status === 400);
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(50)]).toString('base64');
    check('a picture is stored and served', (await operator('POST', `products/${productId}/image`, { dataUrl: `data:image/png;base64,${png}` })).status === 200 && (await shelf('GET', `products/${productId}/image`, null, { raw: true })).headers.get('content-type') === 'image/png');
    check('HTML dressed up as a picture is refused', (await operator('POST', `products/${productId}/image`, { dataUrl: `data:image/png;base64,${Buffer.from('<script>alert(1)</script>').toString('base64')}` })).status === 400);

    console.log('Many readers while a change is being written');
    const outcome = await Promise.race([
      Promise.all([
        db.transaction(async (q) => {
          await q("UPDATE store.Users SET Phone = '1' WHERE StoreId = 1");
          await new Promise((r) => setTimeout(r, 400)); // the readers below now wait for this row
          await q("UPDATE store.Users SET Phone = '2' WHERE StoreId = 1");
        }),
        ...Array.from({ length: 12 }, () => new Promise((r) => setTimeout(r, 100)).then(() => manager('GET', 'users'))),
      ]).then((all) => all.slice(1).every((r) => r.status === 200)),
      new Promise((r) => setTimeout(() => r('frozen'), 8000)),
    ]);
    check('nobody freezes: 12 readers and the change all finish', outcome === true, outcome);
    if (outcome === 'frozen') { console.log('The server is frozen; the rest cannot be tested.'); process.exit(1); }

    console.log('Another store in the same database');
    await db.query("INSERT INTO store.Stores (Name) VALUES (N'Second Store')");
    const [other] = await db.query("SELECT StoreId FROM store.Stores WHERE Name = N'Second Store'");
    await db.query("INSERT INTO store.Users (StoreId, Username, FullName, RoleCode, PasswordHash) SELECT ?, N'rival', N'Rival', 'MANAGEMENT', PasswordHash FROM store.Users WHERE Username = N'mona'", [other.StoreId]);
    const rival = client();
    await rival('POST', 'login', { username: 'rival', password: PASSWORD });
    check('sees none of our stock, products or people', (await rival('GET', 'batches')).data.length === 0 && (await rival('GET', 'products')).data.length === 0 && (await rival('GET', 'users')).data.length === 1);
    check('cannot open or change our records', (await rival('GET', `batches/${batchId}`)).status === 404 && (await rival('DELETE', `users/${newId}`, {})).status === 404 && (await rival('PUT', `products/${productId}`, { name: 'Mine' })).status === 404 && (await rival('GET', `products/${productId}/image`)).status === 404 && (await rival('PUT', 'users/1', { fullName: 'x', role: 'SHELF' })).status === 404);

    console.log('Settings');
    const settings = (await manager('GET', 'settings')).data;
    check('thresholds must make sense', (await manager('PUT', 'settings', { ...settings, criticalDays: 30, soonDays: 10 })).status === 400);
    await manager('PUT', 'settings', { ...settings, criticalDays: 25, soonDays: 60 });
    check('a new threshold applies at once', (await batchOf(manager, batchId)).expiryStatus === 'CRITICAL');
    check('signing out ends the session', (await manager('POST', 'logout', {})).status === 200 && (await guest('GET', 'batches', null, { headers: { cookie: cookie.split(';')[0] } })).status === 401);
  },

  async records({ db, manager, operator, shelf }) {
    console.log('Records of the previous version');
    const old = [
      { id: 'p1', name: 'Olpers Milk', quantity: 12, barcode: '2900000000025', category: 'Dairy', unitCost: 290, expiryDate: inDays(40), mfgDate: inDays(-20), scanDate: `${inDays(-3)}T10:00:00Z`, batchNo: 'A1' },
      { id: 'p2', name: 'Olpers Milk', quantity: 5, barcode: '2900000000025', category: 'Dairy', expiryDate: inDays(10) },
      { id: 'p3', name: 'Sauce', quantity: 3, bestBeforeDate: '2028-06' },
      { id: 'p4', name: 'No date jar', quantity: 2 },
      { id: 'p5', name: 'Old cake', quantity: 4, expiryDate: inDays(-9) },
      { id: 'p6', name: 'Catalogue only', quantity: 0 },
      { id: 'p7', name: 'Broken', quantity: 1, expiryDate: '2027-02-30' },
      { id: 'p8', name: '', quantity: 1 },
    ];
    let r = (await manager('POST', 'old-records', { records: old })).data;
    check('5 copied, 26 units, 1 without stock, 2 explained, totals verified', r.copied === 5 && r.units === 26 && r.withoutStock === 1 && r.problems.length === 2 && r.verified, r);
    const batches = (await manager('GET', 'batches')).data;
    const milk = batches.filter((b) => b.productName === 'Olpers Milk');
    check('the same barcode: one product, two batches', milk.length === 2 && milk[0].productId === milk[1].productId, milk);
    check('best before kept; no date: to be checked; expired: quarantine', batches.find((b) => b.productName === 'Sauce').dateKind === 'BB' && batches.find((b) => b.productName === 'No date jar').expiryStatus === 'UNKNOWN' && batches.find((b) => b.productName === 'Old cake').quarantined === 4);
    r = (await manager('POST', 'old-records', { records: old })).data;
    check('a second run copies nothing', r.copied === 0 && r.skipped === 5, r);
    await db.query(`CREATE TABLE dbo.Products (ProductId INT IDENTITY(100,1), ProductName NVARCHAR(120), Quantity INT, MfgDate DATE, ExpiryDate DATE, BestBeforeDate DATE, MfgMonthOnly BIT DEFAULT 0, ExpiryMonthOnly BIT DEFAULT 0, BestBeforeMonthOnly BIT DEFAULT 0,
      ScannedAt DATETIME2(0) DEFAULT SYSDATETIME(), OcrText NVARCHAR(MAX), Barcode NVARCHAR(32), BatchNo NVARCHAR(40), Category NVARCHAR(40), UnitCost DECIMAL(12,2), CartonBarcode NVARCHAR(32), UnitsPerCarton INT);
      INSERT INTO dbo.Products (ProductName, Quantity, ExpiryDate, ExpiryMonthOnly) VALUES (N'From the old table', 7, '2028-03-31', 1)`);
    r = (await manager('POST', 'old-records', { fromTable: true })).data;
    check('the old table is copied and stays as it was', r.copied === 1 && r.verified && (await db.query('SELECT Quantity FROM dbo.Products'))[0].Quantity === 7, r);
    check('its cost is unknown, not zero', (await manager('GET', 'analytics')).data.kpis.withoutCost > 0);

    console.log('Sales from a till');
    const { batchId, productId } = (await operator('POST', 'receipts', delivery())).data;
    await shelf('POST', `batches/${batchId}/move`, { type: 'TO_SHELF', quantity: 50 });
    const rows = [
      { code: '2900000000018', quantity: 3, unitPrice: 120, soldAt: inDays(0), reference: 'T-1' },
      { code: '2900000000018', quantity: 2, unitPrice: 110, soldAt: inDays(0), reference: 'T-1' },
      { code: '2900000000018', quantity: 4, soldAt: inDays(0), reference: 'T-2' },
      { code: 'unknown', quantity: 1, reference: 'T-3' },
      { code: '2900000000018', quantity: 500, reference: 'T-4' },
    ];
    r = (await manager('POST', 'sales/import', { rows })).data;
    check('two receipts recorded, two refused with a reason', r.sales === 2 && r.units === 9 && r.errors.length === 2, r);
    r = (await manager('POST', 'sales/import', { rows })).data;
    check('the same file again records nothing', r.sales === 0 && (await batchOf(manager, batchId)).shelf === 41, r);

    console.log('Reports');
    const all = (await manager('GET', 'analytics')).data;
    const one = (await manager('GET', `analytics?productId=${productId}`)).data;
    check('filter by product', one.kpis.units === 91 && all.kpis.units > 91 && one.kpis.soldToday === 9, one.kpis);
    check('filter by place', (await manager('GET', 'analytics?zone=SHELF')).data.kpis.units === 41);
    check('filter by expiry status', (await manager('GET', 'analytics?expiryStatus=EXPIRED')).data.kpis.units === 4);
    check('the days add up to the total', one.salesOverTime.reduce((s, d) => s + d.units, 0) === 9 && one.salesOverTime.length === 30, one.salesOverTime.length);
    check('categories add up to the total', all.categories.reduce((s, c) => s + c.units, 0) === all.kpis.units);
    check('a wrong range is refused', (await manager('GET', 'analytics?from=2027-05-01&to=2026-01-01')).status === 400);
    check('product list: 1 added, 1 known, 1 wrong', (await operator('POST', 'products/import', { rows: [{ name: 'Fresh', category: 'Dairy', barcode: '2900000000032' }, { name: 'Copy', barcode: '2900000000018' }, { name: '' }] })).data.errors.length === 2);
  },
};

const wanted = process.argv.slice(2);
for (const [name, run] of Object.entries(PARTS)) if (!wanted.length || wanted.includes(name)) await withStore(name, run);
console.log(failures ? `\n${failures} of ${count} FAILED` : `\nAll ${count} platform tests passed`);
process.exit(failures ? 1 : 0);
