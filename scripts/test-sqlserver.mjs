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
