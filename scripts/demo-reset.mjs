// `npm run demo:reset`: deletes the demo database (never the store's own) and fills it again.
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createDb } from '../server/db.js';
import { DEMO_PASSWORD, DEMO_USERS, seedDemo } from '../server/demo.js';

const envFile = fileURLToPath(new URL('../.env.local', import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile);
const { SQLSERVER_HOST: host, SQLSERVER_DATABASE: live = 'ExpiryGuard', SQLSERVER_DEMO_DATABASE: database = 'ExpiryGuardDemo', SQLSERVER_DRIVER: driver } = process.env;
if (!host) throw new Error('Set SQLSERVER_HOST in .env.local first.');
if (database.toLowerCase() === live.toLowerCase()) throw new Error('The demo database must not be the database of the store.');

const master = createDb({ host, database: 'master', driver: driver || undefined });
await master.raw(`IF DB_ID(N'${database}') IS NOT NULL
BEGIN
  IF OBJECT_ID(N'[${database}].store.Stores') IS NULL THROW 50010, 'This database was not made by ExpiryGuard, so it is not deleted.', 1;
  DECLARE @own INT;
  EXEC sp_executesql N'SELECT @n = COUNT(*) FROM [${database}].store.Stores WHERE IsDemo = 0', N'@n INT OUTPUT', @n = @own OUTPUT;
  IF @own > 0 THROW 50011, 'This database holds a store that is not a demo, so it is not deleted.', 1;
  ALTER DATABASE [${database}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE;
  DROP DATABASE [${database}];
END`);
await master.close();

const db = createDb({ host, database, driver: driver || undefined });
console.log(`Filling ${database} with two months of a demo store…`);
await seedDemo(db, new Date(), (line) => console.log(`  ${line}`));
await db.close();
console.log(`Done. Sign in to the demo store as ${DEMO_USERS.map((u) => u.username).join(', ')} with the password ${DEMO_PASSWORD}`);
