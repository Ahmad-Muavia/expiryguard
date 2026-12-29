// Puts the parts together: databases from .env.local, the API and the hourly expiry check.
import { createApi } from './api.js';
import { createDb } from './db.js';
import { runAllStores } from './services/engine.js';

const HOUR = 3600000;

/** env: SQLSERVER_HOST (required), SQLSERVER_DATABASE, SQLSERVER_DEMO_DATABASE, SQLSERVER_DRIVER, EXPIRYGUARD_LAN */
export function createPlatform(env) {
  const options = { host: env.SQLSERVER_HOST, driver: env.SQLSERVER_DRIVER || undefined };
  const live = env.SQLSERVER_DATABASE || 'ExpiryGuard';
  const demo = env.SQLSERVER_DEMO_DATABASE || 'ExpiryGuardDemo';
  if (live.toLowerCase() === demo.toLowerCase()) throw new Error('SQLSERVER_DATABASE and SQLSERVER_DEMO_DATABASE must be two different databases.');
  const databases = { live: createDb({ ...options, database: live }), demo: createDb({ ...options, database: demo }) };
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
