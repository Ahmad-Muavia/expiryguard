// Supabase -> SQL Server sync tests: `npm run test:sync`
// Real supabase-js client and real SQL Server (temporary database); Supabase itself is a small
// stand-in web server, so no account or internet is needed.
import http from 'node:http';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sql from 'msnodesqlv8';
import { createSqlServerStore } from '../server/sqlServer.js';
import { createCloudClient, syncProducts } from '../server/cloudSync.js';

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

// --- stand-in Supabase ---
const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const row = (n, more) => ({ id: uuid(n), user_id: uuid(0), name: `Product ${n}`, mfg_date: null, expiry_date: '2027-06', best_before_date: null, ocr_text: '', scan_date: '2026-12-01T08:00:00.123Z', updated_at: null, local_id: null, ...more });
let cloud = [];
let refreshes = 0;
let expiresIn = -10; // the first token is already expired, so it must be refreshed
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const token = (exp) => `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: uuid(0), exp })}.sig`;
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  const send = (status, body) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
  if (url.pathname === '/auth/v1/token') {
    if (url.searchParams.get('grant_type') === 'refresh_token') {
      refreshes++;
      expiresIn = 3600;
    }
    const exp = Math.floor(Date.now() / 1000) + expiresIn;
    return send(200, { access_token: token(exp), refresh_token: `r${refreshes}`, token_type: 'bearer', expires_in: expiresIn, expires_at: exp, user: { id: uuid(0), email: 'a@b.c' } });
  }
  if (url.pathname === '/rest/v1/products') {
    if (!/^Bearer eyJ/.test(req.headers.authorization || '')) return send(401, { message: 'no user' });
    const from = Number(url.searchParams.get('offset') || 0);
    return send(200, cloud.slice(from, from + Number(url.searchParams.get('limit') || 1000)));
  }
  return send(404, { message: 'not found' });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));

const dir = mkdtempSync(join(tmpdir(), 'expiryguard-sync-'));
const sessionFile = join(dir, 'sub', 'session.json');
const options = { url: `http://127.0.0.1:${server.address().port}`, key: 'test', sessionFile };
const store = createSqlServerStore({ host, database });
const sync = () => syncProducts(createCloudClient(options), store); // a new client each time, like a new run
const message = (promise) => promise.then(() => '', (e) => e.message);

try {
  check('without sign-in it says what to do', /sync:login/.test(await message(sync())));
  await createCloudClient(options).auth.signInWithPassword({ email: 'a@b.c', password: 'secret-pw' });
  check('sign-in is kept, the password is not', existsSync(sessionFile) && !readFileSync(sessionFile, 'utf8').includes('secret-pw'));

  const local = await store.add({ name: 'Local only', quantity: 2, expiryDate: '2027-01-01' });
  const imported = await store.add({ name: 'Was in browser', quantity: 6, scanDate: '2026-11-01T08:00:00Z', localId: 'browser-1' });
  cloud = [
    row(1, { name: "Dalda گھی 'x'", mfg_date: '2026-05-04', expiry_date: '2027-02', ocr_text: 'EXP 02/27' }),
    row(2, { updated_at: '2026-12-02T09:00:00.900Z' }),
    row(3, { expiry_date: '2027-02-31' }),
    row(4, { name: 'Was in browser', local_id: 'browser-1', scan_date: '2026-11-01T08:00:00Z' }),
  ];
  let r = await sync();
  check('expired sign-in is refreshed', refreshes === 1, refreshes);
  check('new products added, impossible date reported and skipped', r.total === 4 && r.added === 2 && r.updated === 0 && r.problems.length === 1 && /Product 3/.test(r.problems[0]), r);
  let all = await store.list();
  const find = (name) => all.find((p) => p.name === name);
  const p1 = find("Dalda گھی 'x'");
  check('all fields copied', p1?.mfgDate === '2026-05-04' && p1.expiryDate === '2027-02' && p1.ocrText === 'EXP 02/27' && p1.quantity === 1 && p1.scanDate === '2026-12-01T08:00:00.000Z', p1);
  check('a product already copied from the browser is not doubled', all.length === 4 && find('Was in browser').id === imported.id, all.length);

  r = await sync();
  check('second run changes nothing', r.added === 0 && r.updated === 0 && (await store.list()).length === 4, r);

  await store.update(p1.id, { ...p1, quantity: 7 });
  cloud[0] = { ...cloud[0], name: 'Edited online', updated_at: new Date(Date.now() + 60000).toISOString() };
  r = await sync();
  all = await store.list();
  check('newer online edit is copied and keeps the quantity', r.updated === 1 && find('Edited online')?.quantity === 7, r);

  cloud[0] = { ...cloud[0], quantity: 3, unit_cost: 99.5, batch_no: 'B9', category: 'Dairy', updated_at: new Date(Date.now() + 120000).toISOString() };
  await sync();
  all = await store.list();
  const inv = find('Edited online');
  check('online quantity, cost, batch and category are copied', inv.quantity === 3 && inv.unitCost === 99.5 && inv.batchNo === 'B9' && inv.category === 'Dairy', inv);

  const p2 = find('Product 2');
  await store.update(p2.id, { ...p2, name: 'Edited here' });
  r = await sync();
  all = await store.list();
  check('newer edit on this computer is kept', r.updated === 0 && !!find('Edited here'), r);

  await store.remove(p2.id);
  cloud = cloud.filter((c) => c.id !== uuid(1));
  r = await sync();
  all = await store.list();
  check('deleted here: does not come back', r.added === 0 && !find('Edited here'), r);
  check('deleted online: stays in SQL Server', !!find('Edited online') && !!all.find((p) => p.id === local.id));

  cloud = Array.from({ length: 1100 }, (_, i) => row(1000 + i));
  const both = await Promise.allSettled([sync(), sync()]);
  await sync();
  const [{ n, d }] = await raw(database, `SELECT COUNT(*) n, COUNT(DISTINCT ProductName) d FROM dbo.Products WHERE ProductName LIKE 'Product 1%' OR ProductName LIKE 'Product 2%'`);
  check('1,100 products over several pages, two syncs at once, no doubles', n === 1100 && d === 1100 && both.every((x) => x.status === 'fulfilled'), { n, d, both });

  server.closeAllConnections();
  await new Promise((r2) => server.close(r2));
  check('Supabase unreachable: clear message', /cannot be reached/.test(await message(sync())));
} finally {
  server.close();
  rmSync(dir, { recursive: true, force: true });
  await raw('master', `IF DB_ID('${database}') IS NOT NULL BEGIN ALTER DATABASE [${database}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [${database}]; END`);
}
console.log(failures ? `\n${failures} FAILED` : '\nAll sync tests passed');
process.exit(failures ? 1 : 0);
