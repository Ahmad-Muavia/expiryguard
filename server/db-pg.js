// PostgreSQL access through the `pg` package (or `@electric-sql/pglite` in tests). The services use
// the T-SQL dialect (SQL Server) throughout. translate() rewrites each query to Postgres on the fly
// so the services need no changes. The migration file in database/migrations-pg/ is already Postgres.
import { readdir, readFile } from 'node:fs/promises';
import { AppError } from './db-errors.js';

const MIGRATIONS = new URL('../database/migrations-pg/', import.meta.url);

const cleanMessage = (err) => String(err.message || err).replace(/\[[^\]]*\]/g, '').trim();

// ---------------------------------------------------------------------------
// T-SQL → Postgres translator
// ---------------------------------------------------------------------------

// Uppercase keywords that look PascalCase to the regex but must stay as keywords.
const KEYWORDS = new Set([
  'As', 'And', 'Or', 'Not', 'Is', 'In', 'Null', 'True', 'False',
  'Select', 'From', 'Where', 'Join', 'Left', 'Right', 'Inner', 'Outer', 'Cross', 'On',
  'Group', 'Order', 'By', 'Having', 'Union', 'All', 'Distinct', 'Case', 'When', 'Then', 'Else', 'End',
  'Insert', 'Into', 'Values', 'Update', 'Set', 'Delete', 'Returning',
  'Begin', 'Commit', 'Rollback', 'Transaction',
  'Create', 'Table', 'Index', 'View', 'Trigger', 'Function',
  'If', 'Exists', 'Between', 'Like', 'Asc', 'Desc', 'With',
  'Day', 'Month', 'Year', 'Hour', 'Minute', 'Second', 'Interval',
  'Date', 'Time', 'Timestamp', 'Integer', 'Varchar', 'Text', 'Numeric', 'Decimal', 'Boolean',
  'Count', 'Sum', 'Avg', 'Max', 'Min',
  'Union', 'Intersect', 'Except', 'Limit', 'Offset', 'Fetch', 'First', 'Next', 'Rows', 'Only',
  'Lateral', 'Add', 'Mfg', // MfgDate etc are quoted via column names, bare "Mfg" is only an alias
]);

/** Walk the string once. Skip string literals and already-quoted identifiers. Convert T-SQL
 *  square-bracketed identifiers `[Name]` to `"Name"`, and wrap PascalCase bare identifiers in
 *  double quotes so Postgres keeps them case-sensitive. Function names that are PascalCase stay
 *  bare if listed above. Numbers and separators pass through untouched.                       */
function quoteIdentifiers(sql) {
  let out = '';
  const n = sql.length;
  let i = 0;
  while (i < n) {
    const c = sql[i];
    if (c === "'") {
      let j = i + 1;
      while (j < n) {
        if (sql[j] === "'") { if (sql[j + 1] === "'") { j += 2; continue; } break; }
        j++;
      }
      out += sql.slice(i, j + 1);
      i = j + 1;
    } else if (c === '"') {
      let j = sql.indexOf('"', i + 1);
      if (j < 0) j = n - 1;
      out += sql.slice(i, j + 1);
      i = j + 1;
    } else if (c === '[') {
      const j = sql.indexOf(']', i + 1);
      if (j < 0) { out += c; i++; continue; }
      out += '"' + sql.slice(i + 1, j) + '"';
      i = j + 1;
    } else if (/[A-Za-z_]/.test(c)) {
      let j = i;
      while (j < n && /\w/.test(sql[j])) j++;
      const id = sql.slice(i, j);
      // Keyword? Keep bare.
      if (KEYWORDS.has(id)) { out += id; i = j; continue; }
      // All-caps or all-lower → not an identifier we need to quote.
      if (id === id.toUpperCase() || id === id.toLowerCase()) { out += id; i = j; continue; }
      // Only PascalCase (starts uppercase, has at least one lowercase anywhere) gets quoted.
      if (/^[A-Z]/.test(id) && /[a-z]/.test(id)) { out += '"' + id + '"'; i = j; continue; }
      out += id; i = j;
    } else {
      out += c; i++;
    }
  }
  return out;
}

/** Find the end of a parenthesised block that starts at sql[openIdx] === '(', respecting
 *  strings. Returns the index just past the matching ')'.                                  */
function matchParen(sql, openIdx) {
  let depth = 1;
  let i = openIdx + 1;
  const n = sql.length;
  while (i < n && depth) {
    const c = sql[i];
    if (c === "'") {
      i++;
      while (i < n) { if (sql[i] === "'") { if (sql[i + 1] === "'") { i += 2; continue; } i++; break; } i++; }
      continue;
    }
    if (c === '(') depth++;
    else if (c === ')') depth--;
    i++;
  }
  return i;
}

function replaceApply(sql, keyword, replacement, appendOnTrue) {
  const re = new RegExp(`\\b${keyword}\\s*\\(`, 'gi');
  let out = '';
  let last = 0;
  let m;
  while ((m = re.exec(sql))) {
    const openIdx = re.lastIndex - 1;
    const closeIdx = matchParen(sql, openIdx);
    const aliasRe = /^\s+(?:AS\s+)?([a-zA-Z_]\w*)/i;
    const tail = sql.slice(closeIdx).match(aliasRe);
    out += sql.slice(last, m.index) + replacement + ' ' + sql.slice(openIdx, closeIdx);
    if (tail) {
      out += ' ' + tail[1] + (appendOnTrue ? ' ON TRUE' : '');
      last = closeIdx + tail[0].length;
    } else {
      last = closeIdx;
    }
    re.lastIndex = last;
  }
  out += sql.slice(last);
  return out;
}

/** The core translator. Takes T-SQL text and returns Postgres text. Parameters are rewritten
 *  separately by bindParams(). Order matters: later rules operate on earlier output.          */
export function translate(sql) {
  // N'...' → '...'
  sql = sql.replace(/\bN'/g, "'");
  // Boolean comparisons on bit columns stay as 0/1 (SMALLINT in Postgres).

  // TOP N at the start of a SELECT (in or out of subquery) → LIMIT N
  //   SELECT TOP 20  ... FROM ... [ORDER BY ...]
  // We can't move TOP to the end without a parser, but per-query we usually only have one TOP.
  // Replace `SELECT TOP n` with `SELECT` and append ` LIMIT n` at the end of the first top-level
  // SELECT. For nested uses (unlikely), inject LIMIT right before the closing of the subquery.
  sql = sql.replace(/\bSELECT\s+TOP\s+(\d+)\s+/gi, 'SELECT __TOP__$1__ ');
  // Then move __TOP__n__ to a LIMIT at the end of its SELECT/subquery.
  sql = moveTops(sql);

  // SYSDATETIME(), GETDATE(), SYSUTCDATETIME(), GETUTCDATE()
  sql = sql.replace(/\bSYSDATETIME\s*\(\s*\)/gi, 'CURRENT_TIMESTAMP');
  sql = sql.replace(/\bGETDATE\s*\(\s*\)/gi, 'CURRENT_TIMESTAMP');
  sql = sql.replace(/\bSYSUTCDATETIME\s*\(\s*\)/gi, "(CURRENT_TIMESTAMP AT TIME ZONE 'UTC')");
  sql = sql.replace(/\bGETUTCDATE\s*\(\s*\)/gi, "(CURRENT_TIMESTAMP AT TIME ZONE 'UTC')");

  // OPENJSON(CAST(? AS NVARCHAR(MAX))) → jsonb_array_elements_text(($N)::jsonb). Must run before
  // the generic CAST → ::text rule rewrites the inner cast and the composite pattern stops matching.
  sql = sql.replace(
    /\bOPENJSON\s*\(\s*CAST\s*\(\s*\?\s+AS\s+NVARCHAR\s*\(\s*MAX\s*\)\s*\)\s*\)/gi,
    `jsonb_array_elements_text((?)::jsonb) AS "value"`,
  );

  // ISNULL(a, b) → COALESCE(a, b)
  sql = sql.replace(/\bISNULL\s*\(/gi, 'COALESCE(');

  // DATEDIFF(DAY, a, b) → (b::date - a::date)
  sql = sql.replace(/\bDATEDIFF\s*\(\s*DAY\s*,\s*([^,()]+(?:\([^)]*\))?)\s*,\s*([^)]+)\)/gi,
    (_, a, b) => `((${b})::date - (${a})::date)`);
  sql = sql.replace(/\bDATEDIFF\s*\(\s*SECOND\s*,\s*([^,()]+(?:\([^)]*\))?)\s*,\s*([^)]+)\)/gi,
    (_, a, b) => `EXTRACT(EPOCH FROM ((${b}) - (${a})))::int`);

  // DATEADD(unit, n, x) → (x + n * INTERVAL '1 unit'). Non-greedy args.
  sql = sql.replace(/\bDATEADD\s*\(\s*(DAY|HOUR|MINUTE|SECOND|MONTH|YEAR)\s*,\s*(.+?)\s*,\s*([^)]+)\)/gi,
    (_, unit, n, x) => `((${x}) + (${n}) * INTERVAL '1 ${unit.toLowerCase()}')`);

  // CONVERT(char(10), x, 23) → TO_CHAR(x, 'YYYY-MM-DD')
  sql = sql.replace(/\bCONVERT\s*\(\s*char\s*\(\s*10\s*\)\s*,\s*([^,]+?)\s*,\s*23\s*\)/gi,
    (_, x) => `TO_CHAR(${x}, 'YYYY-MM-DD')`);
  // CONVERT(char(19), x, 126) → TO_CHAR(x, 'YYYY-MM-DD"T"HH24:MI:SS')
  sql = sql.replace(/\bCONVERT\s*\(\s*char\s*\(\s*19\s*\)\s*,\s*([^,]+?)\s*,\s*126\s*\)/gi,
    (_, x) => `TO_CHAR(${x}, 'YYYY-MM-DD"T"HH24:MI:SS')`);

  // CAST(x AS <TYPE>) — common forms. The outer regex uses a conservative inner-expr match.
  sql = sql.replace(/\bCAST\s*\(\s*(.+?)\s+AS\s+NVARCHAR\s*\(\s*MAX\s*\)\s*\)/gi, '($1)::text');
  sql = sql.replace(/\bCAST\s*\(\s*(.+?)\s+AS\s+NVARCHAR\s*\(\s*(\d+)\s*\)\s*\)/gi, '($1)::varchar($2)');
  sql = sql.replace(/\bCAST\s*\(\s*(.+?)\s+AS\s+VARCHAR\s*\(\s*(\d+)\s*\)\s*\)/gi, '($1)::varchar($2)');
  sql = sql.replace(/\bCAST\s*\(\s*(.+?)\s+AS\s+DATETIME2\s*\)/gi, '($1)::timestamp');
  sql = sql.replace(/\bCAST\s*\(\s*(.+?)\s+AS\s+DATE\s*\)/gi, '($1)::date');
  sql = sql.replace(/\bCAST\s*\(\s*(.+?)\s+AS\s+INT\s*\)/gi, '($1)::int');

  // STRING_AGG(expr, sep) WITHIN GROUP (ORDER BY col) → STRING_AGG(expr, sep ORDER BY col)
  sql = replaceStringAgg(sql);

  // sp_getapplock (SQL Server application lock) → pg_advisory_xact_lock. Matches the exact text
  // that common.lockStore() sends: one `?` becomes the resource key, and the returned column
  // "Result" is set to 0 (the "lock granted synchronously" value in sp_getapplock). The CTE's
  // SELECT evaluates pg_advisory_xact_lock as a side effect; Postgres releases it on commit.
  sql = sql.replace(
    /\bDECLARE\s+@r\s+INT;\s*EXEC\s+@r\s*=\s*sp_getapplock\s+@Resource\s*=\s*\?[^;]*;\s*SELECT\s+@r\s+AS\s+Result\b/gi,
    `WITH _lock AS (SELECT pg_advisory_xact_lock(hashtextextended((?)::text, 0))) SELECT 0 AS "Result" FROM _lock`,
  );

  // CROSS APPLY → CROSS JOIN LATERAL, OUTER APPLY → LEFT JOIN LATERAL ... ON TRUE
  sql = replaceApply(sql, 'CROSS\\s+APPLY', 'CROSS JOIN LATERAL', false);
  sql = replaceApply(sql, 'OUTER\\s+APPLY', 'LEFT JOIN LATERAL', true);

  // INSERT ... OUTPUT inserted.X [AS y] VALUES (...) → INSERT ... VALUES (...) RETURNING X [AS y]
  sql = sql.replace(/(\bINSERT\s+INTO\s+\S+\s*\([^)]+\))\s+OUTPUT\s+inserted\.(\w+)(?:\s+AS\s+(\w+))?\s+VALUES\s*(\([\s\S]*?\))/gi,
    (_, head, col, alias, values) => `${head} VALUES ${values} RETURNING ${col}${alias ? ' AS ' + alias : ''}`);

  // UPDATE ... SET ... OUTPUT inserted.X [AS y] WHERE ...  →  UPDATE ... SET ... WHERE ... RETURNING X
  sql = sql.replace(/(\bUPDATE\s+\S+\s+SET\s+[\s\S]+?)\s+OUTPUT\s+inserted\.(\w+)(?:\s+AS\s+(\w+))?\s+(WHERE\s+[\s\S]+)$/gim,
    (_, head, col, alias, where) => `${head} ${where} RETURNING ${col}${alias ? ' AS ' + alias : ''}`);

  // SQL-Server bit = 1 comparisons already work because the columns are SMALLINT.

  // Quote PascalCase identifiers.
  sql = quoteIdentifiers(sql);

  // store."BatchesOn" is a user-defined function. Already quoted correctly above.

  return sql;
}

function replaceStringAgg(sql) {
  const re = /\bSTRING_AGG\s*\(/gi;
  let out = '';
  let last = 0;
  let m;
  while ((m = re.exec(sql))) {
    const openIdx = re.lastIndex - 1;
    const closeIdx = matchParen(sql, openIdx);
    const inner = sql.slice(openIdx + 1, closeIdx - 1);
    const tail = sql.slice(closeIdx).match(/^\s+WITHIN\s+GROUP\s*\(\s*ORDER\s+BY\s+([^)]+)\)/i);
    out += sql.slice(last, m.index);
    if (tail) {
      out += `STRING_AGG(${inner} ORDER BY ${tail[1]})`;
      last = closeIdx + tail[0].length;
    } else {
      out += `STRING_AGG(${inner})`;
      last = closeIdx;
    }
    re.lastIndex = last;
  }
  out += sql.slice(last);
  return out;
}

function moveTops(sql) {
  // Each __TOP__n__ in a SELECT line → add LIMIT n at the end of that SELECT.
  // Simple case covers 99% of our queries: a single top-level SELECT per string, and at most one
  // TOP inside each subquery. For a subquery (inside parens), append LIMIT right before the
  // closing paren of its SELECT. For the outer query, append at the end (before trailing ;).
  const re = /__TOP__(\d+)__\s*/g;
  const marks = [];
  let m;
  while ((m = re.exec(sql))) marks.push({ at: m.index, n: m[1], raw: m[0] });
  if (!marks.length) return sql;
  // Walk from the end so we can inject without shifting earlier offsets.
  let out = sql;
  for (let k = marks.length - 1; k >= 0; k--) {
    const { at, n, raw } = marks[k];
    out = out.slice(0, at) + out.slice(at + raw.length);
    const limitTail = ` LIMIT ${n}`;
    // Find the enclosing paren (if any) that contains this SELECT.
    const close = findEnclosingSubqueryClose(out, at);
    if (close >= 0) {
      out = out.slice(0, close) + limitTail + ' ' + out.slice(close);
    } else {
      // Top-level: append before trailing semicolon or end.
      const trimmed = out.replace(/\s*;?\s*$/, '');
      out = trimmed + limitTail + out.slice(trimmed.length);
    }
  }
  return out;
}

function findEnclosingSubqueryClose(sql, pos) {
  // Scan right from pos, tracking depth starting at 0. First `)` that brings depth below 0 closes
  // the enclosing paren.
  let depth = 0;
  for (let i = pos; i < sql.length; i++) {
    const c = sql[i];
    if (c === "'") {
      i++;
      while (i < sql.length) { if (sql[i] === "'") { if (sql[i + 1] === "'") { i += 2; continue; } break; } i++; }
      continue;
    }
    if (c === '(') depth++;
    else if (c === ')') {
      if (depth === 0) return i;
      depth--;
    }
  }
  return -1;
}

// ---------------------------------------------------------------------------
// Driver
// ---------------------------------------------------------------------------

/** Rewrite `?` placeholders to $1, $2, …; return {sql, params}. Strings are skipped. */
export function bindParams(sqlText, params = []) {
  let idx = 0;
  const out = sqlText.replace(/'(?:[^']|'')*'|"(?:[^"]|"")*"|\?/g, (match) => {
    if (match !== '?') return match;
    idx++;
    return `$${idx}`;
  });
  return { sql: out, params: params.slice(0, idx) };
}

export function createPgDb({ connectionString, host, port = 5432, database, user, password, ssl, driver }) {
  // Driver: 'pg' (default, connects to a real Postgres) or 'pglite' (in-process, for tests).
  const useLite = driver === 'pglite';
  if (!useLite && !connectionString && !database) throw new Error('Postgres config: give DATABASE_URL, or SQLSERVER_HOST+DATABASE+USER+PASSWORD.');

  let clientPromise = null;
  async function client() {
    if (clientPromise) return clientPromise;
    clientPromise = (async () => {
      try {
        if (useLite) {
          const { PGlite } = await import('@electric-sql/pglite');
          const lite = new PGlite(connectionString || 'memory://');
          // Wrap to look like a pg.Pool: supports .query(text, params).
          return { lite, kind: 'lite' };
        }
        const { Pool } = await import('pg');
        const config = connectionString
          ? { connectionString, ssl: ssl ?? { rejectUnauthorized: false } }
          : { host, port, database, user, password, ssl: ssl ?? { rejectUnauthorized: false } };
        config.max = 4;
        const pool = new Pool(config);
        pool.on('error', (err) => console.error('[pg pool]', err.message));
        return { pool, kind: 'pool' };
      } catch (err) {
        clientPromise = null;
        console.error('[pg] connect:', err.message);
        throw new AppError(503, 'The database cannot be reached. Check the connection string and credentials.');
      }
    })();
    return clientPromise;
  }

  async function run(ctx, sqlText, params = []) {
    const translated = translate(sqlText);
    const bound = bindParams(translated, params);
    // Multi-statement text (e.g. the engine's cleanup) must go through the "simple query" protocol:
    // pg's extended protocol allows only one statement. We detect it by the absence of parameters
    // plus a `;` inside the text. For pglite the equivalent is `exec()` (no rows returned).
    const multi = bound.params.length === 0 && /;\s*\S/.test(bound.sql);
    try {
      if (ctx.kind === 'lite') {
        if (multi) { await ctx.lite.exec(bound.sql); return []; }
        const result = await ctx.lite.query(bound.sql, bound.params);
        return result.rows || [];
      }
      const pool = ctx.pool;
      if (multi) { await pool.query(bound.sql); return []; }
      const result = bound.params.length ? await pool.query(bound.sql, bound.params) : await pool.query(bound.sql);
      return result.rows || [];
    } catch (err) {
      throw toAppError(err);
    }
  }

  function toAppError(err) {
    if (err instanceof AppError) return err;
    const code = err.code;
    if (code === '23505' || code === '23503' || code === '23514') {
      console.error('[pg]', err.message);
      return new AppError(409, 'The data changed in the meantime, or a value is not allowed. Nothing was saved. Reload and try again.');
    }
    if (/ECONNREFUSED|ETIMEDOUT|terminating connection/i.test(err.message || '')) {
      return new AppError(503, 'The connection to the database was lost. Nothing was saved. Try again.');
    }
    return new Error(cleanMessage(err), { cause: err });
  }

  let queue = Promise.resolve();
  function inTurn(work) {
    const r = queue.then(work);
    queue = r.catch(() => {});
    return r;
  }

  let ready = null;
  function prepare() {
    ready ??= migrate().catch((err) => { ready = null; throw err; });
    return ready;
  }

  async function migrate() {
    const ctx = await client();
    const q = async (text, params = []) => {
      const bound = bindParams(text, params);
      const r = ctx.kind === 'lite' ? await ctx.lite.query(bound.sql, bound.params) : await ctx.pool.query(bound.sql, bound.params);
      return r.rows || [];
    };
    await q('CREATE SCHEMA IF NOT EXISTS store');
    await q(`CREATE TABLE IF NOT EXISTS store."SchemaVersions" (
      "Name" VARCHAR(100) NOT NULL PRIMARY KEY,
      "AppliedAt" TIMESTAMP(0) NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
    const files = (await readdir(MIGRATIONS)).filter((f) => f.endsWith('.sql')).sort();
    for (const file of files) {
      if ((await q('SELECT 1 AS x FROM store."SchemaVersions" WHERE "Name" = ?', [file])).length) continue;
      const text = await readFile(new URL(file, MIGRATIONS), 'utf8');
      if (ctx.kind === 'lite') {
        await ctx.lite.exec(text);
      } else {
        const c = await ctx.pool.connect();
        try {
          await c.query('BEGIN');
          await c.query(text);
          await c.query('COMMIT');
        } catch (err) {
          await c.query('ROLLBACK').catch(() => {});
          c.release();
          throw err;
        }
        c.release();
      }
      await q('INSERT INTO store."SchemaVersions" ("Name") VALUES (?)', [file]);
    }
  }

  return {
    database: database || connectionString || 'postgres',
    prepare,
    raw: async (sqlText) => {
      const ctx = await client();
      return run(ctx, sqlText);
    },
    async query(sqlText, params) {
      await prepare();
      const ctx = await client();
      return run(ctx, sqlText, params);
    },
    async transaction(fn) {
      await prepare();
      return inTurn(async () => {
        const ctx = await client();
        if (ctx.kind === 'lite') {
          // pglite has a transaction() helper that passes a tx object.
          return await ctx.lite.transaction(async (tx) => {
            return await fn(async (text, params = []) => {
              const translated = translate(text);
              const bound = bindParams(translated, params);
              const r = await tx.query(bound.sql, bound.params);
              return r.rows || [];
            });
          });
        }
        const c = await ctx.pool.connect();
        try {
          await c.query('BEGIN');
          const result = await fn(async (text, params = []) => {
            const translated = translate(text);
            const bound = bindParams(translated, params);
            const r = await c.query(bound.sql, bound.params);
            return r.rows || [];
          });
          await c.query('COMMIT');
          return result;
        } catch (err) {
          await c.query('ROLLBACK').catch(() => {});
          throw toAppError(err);
        } finally {
          c.release();
        }
      });
    },
    async close() {
      const ctx = clientPromise ? await clientPromise.catch(() => null) : null;
      if (!ctx) return;
      if (ctx.kind === 'lite') await ctx.lite.close().catch(() => {});
      else await ctx.pool.end().catch(() => {});
      clientPromise = null;
    },
  };
}
