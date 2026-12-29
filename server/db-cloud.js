// Cloud SQL Server access via the `mssql` package (cross-platform, username + password). Picked by
// server/db.js when SQLSERVER_USER is set. Same public shape as the local driver: q(sql, params[])
// with `?` placeholders and rows returned as an array. Transactions queue one at a time per database.
import { readdir, readFile } from 'node:fs/promises';
import { AppError } from './db-errors.js';

const MIGRATIONS = new URL('../database/migrations/', import.meta.url);
const LOCK_TIMEOUT = 20000;

const cleanMessage = (err) => String(err.message || err).replace(/\[[^\]]*\]/g, '').trim();

// Rewrite the shared `?` placeholder style to the `@pN` style mssql wants, and bind positional
// values to request inputs. Quoted strings inside the SQL are skipped so a literal `?` is safe.
function bindParams(request, sqlText, params = []) {
  let idx = 0;
  const transformed = sqlText.replace(/'(?:[^']|'')*'|"(?:[^"]|"")*"|\?/g, (match) => {
    if (match !== '?') return match;
    const name = `p${idx}`;
    request.input(name, params[idx]);
    idx++;
    return `@${name}`;
  });
  return transformed;
}

export function createCloudDb({ host, port = 1433, database, user, password, encrypt = true, trustServerCertificate = false }) {
  if (!/^[\w.-]+$/.test(host)) throw new Error(`SQLSERVER_HOST is not a valid host: ${host}`);
  if (!/^[\w-]{1,100}$/.test(database)) throw new Error('A database name may only contain letters, digits, _ and -');
  if (!user || !password) throw new Error('Cloud SQL Server needs SQLSERVER_USER and SQLSERVER_PASSWORD.');

  const config = {
    server: host, port, database, user, password,
    options: { encrypt, trustServerCertificate, enableArithAbort: true },
    pool: { max: 4, min: 0, idleTimeoutMillis: 30000 },
    connectionTimeout: 30000,
    requestTimeout: 30000,
  };

  let sqlLib = null;
  async function loadDriver() {
    if (sqlLib) return sqlLib;
    try {
      sqlLib = (await import('mssql')).default;
      return sqlLib;
    } catch {
      throw new AppError(503, 'The cloud SQL Server driver (mssql) is not installed. Run `npm install` on the host.');
    }
  }

  let poolPromise = null;
  async function pool() {
    if (poolPromise) return poolPromise;
    const sql = await loadDriver();
    poolPromise = (async () => {
      try {
        const p = new sql.ConnectionPool(config);
        p.on('error', (err) => console.error('[Azure SQL pool]', err.message));
        await p.connect();
        await p.request().query(`SET LOCK_TIMEOUT ${LOCK_TIMEOUT}`);
        return p;
      } catch (err) {
        poolPromise = null;
        console.error('[Azure SQL] connect:', err.message);
        throw new AppError(503, 'The database cannot be reached. Check SQLSERVER_HOST and credentials, then try again.');
      }
    })();
    return poolPromise;
  }

  function toAppError(err) {
    if (err instanceof AppError) return err;
    const code = err.number || err.code;
    if (code === 547 || code === 2627 || code === 2601) {
      console.error('[Azure SQL]', err.message);
      return new AppError(409, 'The data changed in the meantime, or a value is not allowed. Nothing was saved. Reload and try again.');
    }
    if (code === 1222) return new AppError(503, 'The database is busy. Nothing was saved. Try again.');
    if (/ECONNRESET|ETIMEOUT|connection|closed/i.test(err.message || '')) {
      return new AppError(503, 'The connection to the database was lost. Nothing was saved. Try again.');
    }
    return new Error(cleanMessage(err), { cause: err });
  }

  // One request runs one query. For transactions, mssql wants a sql.Transaction and sql.Request tied
  // to it; the wrapper below exposes the same `q(sql, params)` shape in both cases.
  function makeQuery(makeRequest) {
    return async (sqlText, params = []) => {
      try {
        const request = makeRequest();
        const text = bindParams(request, sqlText, params);
        const result = await request.query(text);
        return result.recordset || [];
      } catch (err) {
        throw toAppError(err);
      }
    };
  }

  let queue = Promise.resolve();
  function inTurn(work) {
    const result = queue.then(work);
    queue = result.catch(() => {});
    return result;
  }

  let ready = null;
  function prepare() {
    ready ??= migrate().catch((err) => { ready = null; throw err; });
    return ready;
  }

  async function migrate() {
    // Azure SQL cannot CREATE DATABASE from a user connection: the database must already exist.
    // The schema itself is created here.
    const p = await pool();
    const q = makeQuery(() => p.request());
    await q("IF SCHEMA_ID(N'store') IS NULL EXEC(N'CREATE SCHEMA store')");
    await q(`IF OBJECT_ID(N'store.SchemaVersions') IS NULL
      CREATE TABLE store.SchemaVersions (Name VARCHAR(100) NOT NULL PRIMARY KEY, AppliedAt DATETIME2(0) NOT NULL DEFAULT SYSDATETIME())`);
    const files = (await readdir(MIGRATIONS)).filter((f) => f.endsWith('.sql')).sort();
    const sql = await loadDriver();
    for (const file of files) {
      if ((await q('SELECT 1 AS x FROM store.SchemaVersions WHERE Name = ?', [file])).length) continue;
      const text = await readFile(new URL(file, MIGRATIONS), 'utf8');
      const tx = new sql.Transaction(p);
      await tx.begin();
      try {
        for (const part of text.split(/^GO\s*$/m)) {
          const trimmed = part.trim();
          if (!trimmed) continue;
          await new sql.Request(tx).query(trimmed);
        }
        await new sql.Request(tx).input('p0', file).query('INSERT INTO store.SchemaVersions (Name) VALUES (@p0)');
        await tx.commit();
      } catch (err) {
        await tx.rollback().catch(() => {});
        throw err;
      }
    }
  }

  return {
    database,
    prepare,
    raw: async (sqlText) => {
      const p = await pool();
      return makeQuery(() => p.request())(sqlText);
    },
    async query(sqlText, params) {
      await prepare();
      const p = await pool();
      return makeQuery(() => p.request())(sqlText, params);
    },
    async transaction(fn) {
      await prepare();
      return inTurn(async () => {
        const p = await pool();
        const sql = await loadDriver();
        const tx = new sql.Transaction(p);
        await tx.begin();
        try {
          const q = makeQuery(() => new sql.Request(tx));
          const result = await fn(q);
          await tx.commit();
          return result;
        } catch (err) {
          await tx.rollback().catch(() => {});
          throw toAppError(err);
        }
      });
    },
    async close() {
      const p = poolPromise ? await poolPromise.catch(() => null) : null;
      if (p) await p.close().catch(() => {});
      poolPromise = null;
    },
  };
}
