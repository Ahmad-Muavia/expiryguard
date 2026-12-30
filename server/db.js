// Database access. Three paths, picked from the options passed in:
//   1. `connectionString` or `kind === 'pg'`  → db-pg.js (PostgreSQL via `pg`, also pglite in tests).
//      This is the cloud path on Supabase + Render.
//   2. `user` + `password` (no `kind: 'pg'`)  → db-cloud.js (SQL Server via `mssql`). Earlier
//      Azure SQL path; kept for anyone with a subscription that can host SQL Server.
//   3. plain `host` + `database`              → local Windows Authentication through ODBC (msnodesqlv8),
//      the SSMS-friendly setup a developer uses on this laptop.
// Services call createDb(options).query(sql, params) with `?` placeholders either way. The pg path
// translates T-SQL to Postgres on the fly so no service code needs changes.
import { readdir, readFile } from 'node:fs/promises';
import { AppError } from './db-errors.js';
import { createCloudDb } from './db-cloud.js';
import { createPgDb } from './db-pg.js';

export { AppError };

const MIGRATIONS = new URL('../database/migrations/', import.meta.url);
const MAX_CONNECTIONS = 4;
const LOCK_TIMEOUT = 20000; // ms; a statement never waits longer than this for another one

// The driver runs every statement on one of Node's four worker threads, also while the statement waits
// for a lock inside SQL Server. If four waited for the same open transaction, that transaction would get
// no thread to finish, and the whole server would freeze. So at most two threads are for single
// statements; the others are for transactions, of which each database runs one at a time.
const MAX_SINGLE = 2;
let single = 0;
const singleQueue = [];
async function withThread(work) {
  if (single >= MAX_SINGLE) await new Promise((resolve) => singleQueue.push(resolve));
  else single++;
  try {
    return await work();
  } finally {
    const next = singleQueue.shift();
    if (next) next(); // takes over this place
    else single--;
  }
}

const cleanMessage = (err) => String(err.message).replace(/\[[^\]]*\]/g, '').trim();

export function createDb(options) {
  // Postgres (Supabase, Neon, pglite in tests): a connectionString or an explicit `kind: 'pg'`.
  if (options.connectionString || options.kind === 'pg' || options.driver === 'pglite') return createPgDb(options);
  // SQL Server with username + password (Azure SQL etc.).
  if (options.user) return createCloudDb(options);
  const { host, database, driver = 'ODBC Driver 18 for SQL Server' } = options;
  if (!/^[\w.\\,:()-]+$/.test(host)) throw new Error(`SQLSERVER_HOST is not a valid server name: ${host}`);
  if (!/^[\w-]{1,100}$/.test(database)) throw new Error('A database name may only contain letters, digits, _ and -');
  if (!/^[\w .-]+$/.test(driver)) throw new Error('SQLSERVER_DRIVER is not a valid driver name');
  const connectionString = (db) => `Driver={${driver}};Server=${host};Database={${db}};Trusted_Connection=yes;TrustServerCertificate=yes;`;

  async function open(db) {
    let sql;
    try {
      sql = (await import('msnodesqlv8')).default;
    } catch {
      throw new AppError(503, 'The SQL Server driver is not installed. Run npm install again.');
    }
    try {
      const conn = await sql.promises.open(connectionString(db));
      await conn.promises.query(`SET LOCK_TIMEOUT ${LOCK_TIMEOUT}`);
      return conn;
    } catch (err) {
      console.error('[SQL Server]', err.message);
      throw new AppError(503, 'The database cannot be reached. Check that SQL Server is running, then try again.');
    }
  }

  const idle = [];
  const waiting = [];
  let total = 0;

  async function acquire() {
    if (idle.length) return idle.pop();
    if (total >= MAX_CONNECTIONS) return new Promise((resolve, reject) => waiting.push({ resolve, reject }));
    total++;
    try {
      return await open(database);
    } catch (err) {
      total--;
      waiting.shift()?.reject(err);
      throw err;
    }
  }
  function release(conn, broken) {
    if (broken) {
      total--;
      conn.promises.close().catch(() => {});
      const next = waiting.shift();
      if (next) acquire().then(next.resolve, next.reject);
      return;
    }
    const next = waiting.shift();
    if (next) next.resolve(conn);
    else idle.push(conn);
  }

  const queryOn = (conn) => async (sql, params = []) => (await conn.promises.query(sql, params)).first || [];
  // 08xxx: the connection is gone, e.g. SQL Server was restarted
  const isLost = (err) => /^08/.test(err.sqlstate || '') || /connection|communication link/i.test(err.message || '');

  /** Run fn(q) on one connection. q(sql, params) returns the rows. */
  async function withConnection(fn) {
    const conn = await acquire();
    let broken = false;
    try {
      return await fn(queryOn(conn), conn);
    } catch (err) {
      if (err instanceof AppError) throw err;
      broken = isLost(err);
      if (err.code === 547 || err.code === 2627 || err.code === 2601) {
        console.error('[SQL Server]', err.message);
        throw new AppError(409, 'The data changed in the meantime, or a value is not allowed. Nothing was saved. Reload and try again.');
      }
      if (err.code === 1222) throw new AppError(503, 'The database is busy. Nothing was saved. Try again.');
      if (broken) throw new AppError(503, 'The connection to the database was lost. Nothing was saved. Try again.');
      throw new Error(cleanMessage(err), { cause: err });
    } finally {
      release(conn, broken);
    }
  }

  // Transactions of this process run one after the other (see withThread). The lock in the database still
  // covers a second process.
  let queue = Promise.resolve();
  function inTurn(work) {
    const result = queue.then(work);
    queue = result.catch(() => {});
    return result;
  }

  let ready = null;
  function prepare() {
    ready ??= migrate().catch((err) => {
      ready = null;
      throw err;
    });
    return ready;
  }

  async function migrate() {
    const master = await open('master');
    try {
      await master.promises.query(`IF DB_ID(N'${database}') IS NULL CREATE DATABASE [${database}]`);
    } finally {
      await master.promises.close();
    }
    await withConnection(async (q, conn) => {
      await q("IF SCHEMA_ID(N'store') IS NULL EXEC(N'CREATE SCHEMA store')");
      await q(`IF OBJECT_ID(N'store.SchemaVersions') IS NULL
        CREATE TABLE store.SchemaVersions (Name VARCHAR(100) NOT NULL PRIMARY KEY, AppliedAt DATETIME2(0) NOT NULL DEFAULT SYSDATETIME())`);
      const files = (await readdir(MIGRATIONS)).filter((f) => f.endsWith('.sql')).sort();
      for (const file of files) {
        if ((await q('SELECT 1 AS x FROM store.SchemaVersions WHERE Name = ?', [file])).length) continue;
        const text = await readFile(new URL(file, MIGRATIONS), 'utf8');
        await conn.promises.beginTransaction();
        try {
          for (const part of text.split(/^GO\s*$/m)) if (part.trim()) await q(part);
          await q('INSERT INTO store.SchemaVersions (Name) VALUES (?)', [file]);
          await conn.promises.commit();
        } catch (err) {
          await conn.promises.rollback().catch(() => {});
          throw err;
        }
      }
    });
  }

  return {
    database,
    prepare,
    /** Without creating the schema first; for scripts only. */
    raw: (sql) => withConnection((q) => q(sql)),
    async query(sql, params) {
      await prepare();
      return withThread(() => withConnection((q) => q(sql, params)));
    },
    /** All or nothing: an error in fn rolls everything back. */
    async transaction(fn) {
      await prepare();
      return inTurn(() => withConnection(async (q, conn) => {
        await conn.promises.beginTransaction();
        try {
          const result = await fn(q);
          await conn.promises.commit();
          return result;
        } catch (err) {
          await conn.promises.rollback().catch(() => {});
          throw err;
        }
      }));
    },
    async close() {
      await Promise.all(idle.splice(0).map((c) => c.promises.close()));
    },
  };
}
