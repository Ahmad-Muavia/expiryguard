// SQL Server storage tests: `npm run test:sqlserver`
// Needs a SQL Server that accepts your Windows login (SQLSERVER_HOST, default localhost).
// Uses its own database with a random name and deletes it at the end.
import http from 'node:http';
import sql from 'msnodesqlv8';
import { createSqlServerStore } from '../server/sqlServer.js';
import { createHandler } from '../server/sqlServerPlugin.js';

const host = process.env.SQLSERVER_HOST || 'localhost';
const database = `ExpiryGuard_Test_${process.pid}_${Date.now()}`;
const raw = async (db, text) =>
  (await sql.promises.query(`Driver={ODBC Driver 18 for SQL Server};Server=${host};Database=${db};Trusted_Connection=yes;TrustServerCertificate=yes;`, text)).first;

let failures = 0;
function check(name, cond, detail) {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}`, detail ?? '');
  }
}
const day = (n) => {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const handler = createHandler(createSqlServerStore({ host, database }));
const server = http.createServer((req, res) => handler(req, res, () => res.writeHead(418).end()));
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const { port } = server.address();
function call(method, path, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers } }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (text += c));
      res.on('end', () => resolve({ status: res.statusCode, data: text ? JSON.parse(text) : null }));
    });
    req.on('error', reject);
    req.end(body ? JSON.stringify(body) : undefined);
  });
}
const P = '/api/sqlserver/products';

try {
  // Two first requests at once: the database is created once
  const [a, b] = await Promise.all([call('GET', P), call('GET', P)]);
  check('database and table are created on first use', a.status === 200 && b.status === 200 && a.data.length === 0, [a, b]);

  const name = "O'Reilly دودھ'); DROP TABLE dbo.Products;--";
  const longText = 'EXP 05 JAN 27 تاریخ\n'.repeat(1000);
  let r = await call('POST', P, { name, quantity: 3, mfgDate: '2026-10', expiryDate: '2028-02', bestBeforeDate: '', ocrText: longText });
  const saved = r.data;
  check('add keeps name, quantity, month-only dates and long text', r.status === 200 && saved.name === name && saved.quantity === 3 && saved.mfgDate === '2026-10' && saved.expiryDate === '2028-02' && saved.bestBeforeDate === '' && saved.ocrText === longText, r);
  check('scan time is now', Math.abs(Date.now() - new Date(saved.scanDate)) < 5000, saved.scanDate);
  let [row] = await raw(database, 'SELECT CONVERT(char(10), MfgDate, 23) m, CONVERT(char(10), ExpiryDate, 23) e FROM dbo.Products');
  check('month-only dates: first day for MFG, last day for expiry', row.m === '2026-10-01' && row.e === '2028-02-29', row);

  r = await call('PUT', `${P}/${saved.id}`, { name: 'Milk', quantity: 5, mfgDate: '', expiryDate: '2028-03-04', bestBeforeDate: '' });
  check('update', r.data.name === 'Milk' && r.data.quantity === 5 && r.data.expiryDate === '2028-03-04' && r.data.mfgDate === '' && r.data.updatedAt && r.data.ocrText === longText, r);
  check('update of a missing product: 404', (await call('PUT', `${P}/99999`, { name: 'x' })).status === 404);
  check('delete', (await call('DELETE', `${P}/${saved.id}`)).status === 200 && (await call('GET', P)).data.length === 0);

  const cases = [[-1, 'Expired'], [0, 'Expires Today'], [1, 'Urgent'], [7, 'Urgent'], [8, 'Expiring Soon'], [30, 'Expiring Soon'], [31, 'Safe']];
  await Promise.all(cases.map(([n]) => call('POST', P, { name: `day ${n}`, expiryDate: day(n) })));
  await call('POST', P, { name: 'none' });
  await call('POST', P, { name: 'bb', bestBeforeDate: day(3) });
  const rows = await raw(database, 'SELECT ProductName, Quantity, DaysRemaining, Status FROM dbo.Products');
  const by = (n) => rows.find((x) => x.ProductName === n);
  for (const [n, status] of cases) check(`${n} days -> ${status}`, by(`day ${n}`)?.DaysRemaining === n && by(`day ${n}`)?.Status === status, by(`day ${n}`));
  check('no date -> Unknown, quantity defaults to 1', by('none').Status === 'Unknown' && by('none').DaysRemaining === null && by('none').Quantity === 1, by('none'));
  check('best before is used when there is no expiry', by('bb').Status === 'Urgent' && by('bb').DaysRemaining === 3, by('bb'));

  const old = { name: 'From browser', expiryDate: '2027-01-05', scanDate: '2026-11-01T10:20:30.000Z', localId: 'abc' };
  const first = await call('POST', P, old);
  check('import keeps the scan time and is not repeated', first.data.scanDate === old.scanDate && (await call('POST', P, old)).data === null, first);

  check('bad quantity refused', (await call('POST', P, { name: 'x', quantity: 1.5 })).status === 400);
  check('impossible date refused', (await call('POST', P, { name: 'x', expiryDate: '2027-02-31' })).status === 400);
  check('missing name refused', (await call('POST', P, {})).status === 400);
  // inventory fields and stock actions
  r = await call('POST', P, { name: 'Milk', quantity: 10, unitCost: 220.5, batchNo: 'B1', barcode: '8961002803001', category: 'Dairy', expiryDate: day(3) });
  const m = r.data;
  r = await call('POST', P, { name: 'Sauce', quantity: 20, barcode: '8961234567897', cartonBarcode: '18961234567894', unitsPerCarton: 20 });
  const c = r.data;
  check('carton barcode and units per carton kept', c.cartonBarcode === '18961234567894' && c.unitsPerCarton === 20 && c.unitCost === null, r);
  check('bad units per carton refused', (await call('POST', P, { name: 'x', unitsPerCarton: 0 })).status === 400);
  const got = await call('POST', `${P}/${c.id}/actions`, { type: 'received', quantity: 40 });
  const qty = async () => (await call('GET', P)).data.find((x) => x.id === c.id).quantity;
  check('a delivery returns its action id', /^\d+$/.test(got.data.id) && (await qty()) === 60, got);
  const undone = await Promise.all([0, 1].map(() => call('DELETE', `/api/sqlserver/actions/${got.data.id}`)));
  check('undone once, also when asked twice at once', undone.filter((x) => x.status === 200).length === 1 && (await qty()) === 20, undone);
  const more = await call('POST', `${P}/${c.id}/actions`, { type: 'received', quantity: 10 });
  await call('POST', `${P}/${c.id}/actions`, { type: 'sold', quantity: 25 });
  check('no undo when the units have left', (await call('DELETE', `/api/sqlserver/actions/${more.data.id}`)).status === 400 && (await qty()) === 5);
  await call('DELETE', `${P}/${c.id}`);
  check('batch, barcode, category and cost kept', m.unitCost === 220.5 && m.batchNo === 'B1' && m.barcode === '8961002803001' && m.category === 'Dairy', r);
  [row] = await raw(database, `SELECT CAST(StockCost AS FLOAT) c FROM dbo.Products WHERE ProductId = ${m.id}`);
  check('StockCost is quantity x cost', row.c === 2205, row);
  const act = (body, id = m.id) => call('POST', `${P}/${id}/actions`, body);
  const quantity = async () => (await call('GET', P)).data.find((x) => x.id === m.id).quantity;
  await act({ type: 'sold', quantity: 4, note: 'till 1' });
  await act({ type: 'done', note: 'Plan' });
  check('a sale lowers the quantity, a finished task does not', (await quantity()) === 6);
  check('cannot sell more than there is', (await act({ type: 'sold', quantity: 7 })).status === 400 && (await quantity()) === 6);
  const race = await Promise.all(Array.from({ length: 8 }, () => act({ type: 'sold', quantity: 1 })));
  check('eight sales at once of six units: six succeed', race.filter((x) => x.status === 200).length === 6 && (await quantity()) === 0, race.map((x) => x.status));
  const acts = (await call('GET', '/api/sqlserver/actions')).data;
  check('history lists only recorded actions, newest first', acts.length === 8 && acts.at(-1).note === 'till 1' && acts.at(-1).quantity === 4 && Date.now() - new Date(acts[0].createdAt) < 5000, acts.length);
  check('unknown action, bad quantity and missing product refused', (await act({ type: 'x', quantity: 1 })).status === 400 && (await act({ type: 'sold', quantity: 0 })).status === 400 && (await act({ type: 'sold', quantity: 1 }, 99999)).status === 404);
  check('negative cost refused', (await call('POST', P, { name: 'x', unitCost: -1 })).status === 400);
  check('deleting a product deletes its history', (await call('DELETE', `${P}/${m.id}`)).status === 200 && (await call('GET', '/api/sqlserver/actions')).data.length === 0);

  check('other websites refused', (await call('GET', P, null, { Origin: 'https://evil.example' })).status === 403);
  check('other host names refused', (await call('GET', P, null, { Host: 'evil.example' })).status === 403);
  check('form posts refused', (await call('POST', P, { name: 'x' }, { 'Content-Type': 'text/plain' })).status === 415);
  check('other addresses are left to Vite', (await call('GET', '/api/sqlserverx')).status === 418);
} finally {
  server.close();
  await raw('master', `IF DB_ID('${database}') IS NOT NULL BEGIN ALTER DATABASE [${database}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [${database}]; END`);
}
console.log(failures ? `\n${failures} FAILED` : '\nAll SQL Server tests passed');
process.exit(failures ? 1 : 0);
