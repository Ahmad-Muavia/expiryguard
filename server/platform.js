// Puts the parts together: databases from .env.local, the API and the hourly expiry check.
import { createApi } from './api.js';
import { createDb } from './db.js';
import { runAllStores } from './services/engine.js';

const HOUR = 3600000;

/** Local (Windows Auth): SQLSERVER_HOST (required), SQLSERVER_DATABASE, SQLSERVER_DEMO_DATABASE,
 *  SQLSERVER_DRIVER, EXPIRYGUARD_LAN.
 *  Cloud (Azure SQL etc.): also SQLSERVER_USER + SQLSERVER_PASSWORD, and optionally SQLSERVER_PORT.
 *  When SQLSERVER_USER is set the cross-platform mssql driver is used and the connection is
 *  encrypted; SQLSERVER_DEMO_DATABASE is optional (free Azure tier has one database per server). */
export function createPlatform(env) {
  const base = { host: env.SQLSERVER_HOST, driver: env.SQLSERVER_DRIVER || undefined };
  if (env.SQLSERVER_USER) {
    base.user = env.SQLSERVER_USER;
    base.password = env.SQLSERVER_PASSWORD;
    if (env.SQLSERVER_PORT) base.port = Number(env.SQLSERVER_PORT);
    if (env.SQLSERVER_ENCRYPT === '0') base.encrypt = false;
    if (env.SQLSERVER_TRUST_CERT === '1') base.trustServerCertificate = true;
  }
  const live = env.SQLSERVER_DATABASE || 'ExpiryGuard';
  const demo = env.SQLSERVER_DEMO_DATABASE || (env.SQLSERVER_USER ? null : 'ExpiryGuardDemo');
  if (demo && live.toLowerCase() === demo.toLowerCase()) throw new Error('SQLSERVER_DATABASE and SQLSERVER_DEMO_DATABASE must be two different databases.');
  const databases = { live: createDb({ ...base, database: live }) };
  if (demo) databases.demo = createDb({ ...base, database: demo });
  const lan = env.EXPIRYGUARD_LAN === '1';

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
