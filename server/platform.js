// Puts the parts together: databases from .env.local, the API and the hourly expiry check.
import { createApi } from './api.js';
import { createDb } from './db.js';
import { runAllStores } from './services/engine.js';

const HOUR = 3600000;

/** Three setups:
 *  - LOCAL (Windows Auth): SQLSERVER_HOST (required), SQLSERVER_DATABASE, SQLSERVER_DEMO_DATABASE,
 *    SQLSERVER_DRIVER, EXPIRYGUARD_LAN. Uses the laptop's ODBC driver.
 *  - CLOUD SQL SERVER (Azure SQL): also SQLSERVER_USER + SQLSERVER_PASSWORD, SQLSERVER_PORT.
 *  - CLOUD POSTGRES (Supabase, Neon, Render Postgres): DATABASE_URL="postgres://user:pw@host:5432/db".
 *    Takes precedence over the SQL Server variables; the T-SQL in services is translated at runtime. */
export function createPlatform(env) {
  const pg = !!env.DATABASE_URL;
  const base = pg
    ? { connectionString: env.DATABASE_URL, ssl: env.PGSSL === '0' ? false : undefined }
    : { host: env.SQLSERVER_HOST, driver: env.SQLSERVER_DRIVER || undefined };
  if (!pg && env.SQLSERVER_USER) {
    base.user = env.SQLSERVER_USER;
    base.password = env.SQLSERVER_PASSWORD;
    if (env.SQLSERVER_PORT) base.port = Number(env.SQLSERVER_PORT);
    if (env.SQLSERVER_ENCRYPT === '0') base.encrypt = false;
    if (env.SQLSERVER_TRUST_CERT === '1') base.trustServerCertificate = true;
  }
  const live = env.SQLSERVER_DATABASE || 'ExpiryGuard';
  // Demo DB: only the local path keeps a second database by default. Cloud (Supabase, Azure)
  // typically gives one DB per project, so it's opt-in via SQLSERVER_DEMO_DATABASE / DEMO_DATABASE_URL.
  const demoUrl = env.DEMO_DATABASE_URL;
  const demoDb = env.SQLSERVER_DEMO_DATABASE || (pg || env.SQLSERVER_USER ? null : 'ExpiryGuardDemo');
  if (!pg && demoDb && live.toLowerCase() === demoDb.toLowerCase()) throw new Error('SQLSERVER_DATABASE and SQLSERVER_DEMO_DATABASE must be two different databases.');
  const databases = { live: pg ? createDb(base) : createDb({ ...base, database: live }) };
  if (pg && demoUrl) databases.demo = createDb({ connectionString: demoUrl, ssl: base.ssl });
  else if (!pg && demoDb) databases.demo = createDb({ ...base, database: demoDb });
  // On a cloud host every request comes from a public IP, so the LAN gate must be on; otherwise
  // every /api call is blocked as "open to this computer only".
  const lan = env.EXPIRYGUARD_LAN === '1' || pg || !!env.SQLSERVER_USER;

  let timer = null;
  const check = async () => {
    for (const db of Object.values(databases)) await runAllStores(db).catch((err) => console.error(`[expiry check, ${db.database}]`, err.message));
  };
  return {
    databases, lan, handler: createApi({ databases, lan }),
    /** Check now and every hour, whether or not anybody has the website open. */
    start() {
      check();
      timer ??= setInterval(check, HOUR);
      timer.unref();
    },
    async stop() {
      clearInterval(timer);
      await Promise.all(Object.values(databases).map((db) => db.close()));
    },
  };
}
