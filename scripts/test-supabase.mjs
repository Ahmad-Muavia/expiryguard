// One-off verification: connect to the Supabase project in DATABASE_URL, run the migration, do a
// round-trip insert/select, then close. Logs the first error and exits 1 if anything fails.
import { readFileSync, existsSync } from 'node:fs';
import { createPgDb } from '../server/db-pg.js';

const envFile = new URL('../.env.local', import.meta.url);
if (existsSync(envFile)) process.loadEnvFile(envFile);
const url = process.env.DATABASE_URL;
if (!url) { console.error('DATABASE_URL not set'); process.exit(1); }
console.log('target:', url.replace(/:[^:@/]+@/, ':***@'));

const db = createPgDb({ connectionString: url, ssl: { rejectUnauthorized: false } });
try {
  console.log('running migration...');
  await db.prepare();
  const schemas = await db.raw("SELECT nspname FROM pg_namespace WHERE nspname = 'store'");
  console.log('store schema:', schemas.length ? 'present' : 'MISSING');

  const tables = await db.raw("SELECT tablename FROM pg_tables WHERE schemaname = 'store' ORDER BY tablename");
  console.log('tables in store (' + tables.length + '):', tables.map((t) => t.tablename).join(', '));

  const already = (await db.query('SELECT TOP 1 1 AS x FROM store.Stores')).length > 0;
  if (!already) {
    const [s] = await db.query('INSERT INTO store.Stores (Name, IsDemo) OUTPUT inserted.StoreId VALUES (?, ?)', ['Demo', 0]);
    console.log('inserted demo store:', s.StoreId);
    await db.query('INSERT INTO store.Categories (StoreId, Name) VALUES (?, ?)', [s.StoreId, 'Dairy']);
    console.log('inserted demo category');
  } else {
    console.log('data already present; leaving as-is');
  }

  const counts = await db.query('SELECT COUNT(*) AS c FROM store.Stores');
  console.log('stores row count:', counts[0]?.c);
  console.log('OK');
} catch (err) {
  console.error('FAILED:', err.message);
  console.error(err.stack);
  process.exitCode = 1;
} finally {
  await db.close();
}
