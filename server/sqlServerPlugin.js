// Vite plugin: serves /api/sqlserver/* from `npm run dev` and `npm run preview`, because a browser
// cannot talk to SQL Server itself. Active only when SQLSERVER_HOST is set in .env.local.
// Only this computer can use it: the API has no sign-in and writes with your Windows login.
import { loadEnv } from 'vite';
import { existsSync } from 'node:fs';
import { createSqlServerStore, StoreError } from './sqlServer.js';
import { createCloudClient, SESSION_FILE, syncProducts } from './cloudSync.js';

const BASE = '/api/sqlserver';
const SYNC_EVERY = 60 * 1000;
const MAX_BODY = 1024 * 1024;
const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;
const LOCAL_ADDRESS = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

function checkCaller(req) {
  const { host = '', origin } = req.headers;
  const ok = LOCAL_ADDRESS.has(req.socket.remoteAddress) && LOCAL_HOST.test(host) && (!origin || origin === `http://${host}`);
  if (!ok) throw new StoreError(403, 'The SQL Server connection can only be used from this computer.');
}

async function readJson(req) {
  if (!/^application\/json\b/.test(req.headers['content-type'] || '')) throw new StoreError(415, 'Expected JSON.');
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new StoreError(413, 'The product data is too large.');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new StoreError(400, 'Invalid JSON.');
  }
}

export function createHandler(store) {
  return async (req, res, next) => {
    const path = (req.url || '').split('?')[0];
    if (path !== BASE && !path.startsWith(`${BASE}/`)) return next();
    const send = (status, body) => {
      res.statusCode = status;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.end(JSON.stringify(body));
    };
    try {
      checkCaller(req);
      const [resource, id, sub] = path.slice(BASE.length + 1).split('/');
      const route = `${req.method} ${resource}${id ? '/id' : ''}${sub ? `/${sub}` : ''}`;
      if (route === 'GET status') return send(200, { sqlServer: true, database: store.database });
      if (route === 'GET products') return send(200, await store.list());
      if (route === 'POST products') return send(200, await store.add(await readJson(req)));
      if (route === 'PUT products/id') return send(200, await store.update(id, await readJson(req)));
      if (route === 'GET actions') return send(200, await store.actions());
      if (route === 'POST products/id/actions') {
        await store.recordAction(id, await readJson(req));
        return send(200, null);
      }
      if (route === 'DELETE products/id') {
        await store.remove(id);
        return send(200, null);
      }
      return send(404, { error: 'Not found.' });
    } catch (err) {
      if (!(err instanceof StoreError)) console.error('[SQL Server]', err);
      return send(err.status || 500, { error: err instanceof StoreError ? err.message : 'Unexpected server error.' });
    }
  };
}

/** Copy products from Supabase now and every minute. Waits for `npm run sync:login` to have been run. */
function startCloudSync(server, store, env) {
  let last = '';
  let timer;
  let stopped = false;
  const log = (text) => {
    if (text && text !== last) console.log(`[Supabase sync] ${text}`); // the same problem is shown once
    last = text;
  };
  const tick = async () => {
    try {
      if (existsSync(SESSION_FILE)) {
        const client = createCloudClient({ url: env.VITE_SUPABASE_URL, key: env.VITE_SUPABASE_ANON_KEY });
        const r = await syncProducts(client, store);
        const changes = r.added || r.updated ? `${r.added} added, ${r.updated} updated in SQL Server. ` : '';
        log(changes + r.problems.join(' '));
      }
    } catch (err) {
      log(err.message);
    }
    if (!stopped) timer = setTimeout(tick, SYNC_EVERY);
  };
  server.httpServer?.once('listening', tick);
  server.httpServer?.once('close', () => {
    stopped = true;
    clearTimeout(timer);
  });
}

export function sqlServerPlugin() {
  let store = null;
  let env = {};
  const install = (server) => {
    if (!store) return;
    server.middlewares.use(createHandler(store));
    if (env.VITE_SUPABASE_URL && env.VITE_SUPABASE_ANON_KEY) startCloudSync(server, store, env);
  };
  return {
    name: 'expiryguard-sqlserver',
    configResolved(config) {
      if (config.command === 'build') return;
      env = loadEnv(config.mode, config.root, ['SQLSERVER_', 'VITE_SUPABASE_']);
      if (!env.SQLSERVER_HOST) return;
      store = createSqlServerStore({
        host: env.SQLSERVER_HOST,
        database: env.SQLSERVER_DATABASE || undefined,
        driver: env.SQLSERVER_DRIVER || undefined,
      });
    },
    configureServer: install,
    configurePreviewServer: install,
  };
}
