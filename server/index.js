// `npm start`: the built website (dist) and the API in one Node process, without Vite.
import { createServer } from 'node:http';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPlatform } from './platform.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const envFile = join(root, '.env.local');
if (existsSync(envFile)) process.loadEnvFile(envFile);
const { env } = process;
if (!env.SQLSERVER_HOST && !env.DATABASE_URL) {
  console.error('Set one of:');
  console.error('  DATABASE_URL="postgres://user:pw@host:5432/db"   (Supabase, Neon, Render Postgres)');
  console.error('  SQLSERVER_HOST=localhost                          (local SSMS, Windows Auth)');
  console.error('  SQLSERVER_HOST=... + SQLSERVER_USER + SQLSERVER_PASSWORD  (Azure SQL)');
  process.exit(1);
}
// On a cloud host the server must listen on every interface so the platform's router can reach it.
const cloud = !!(env.DATABASE_URL || env.SQLSERVER_USER);
const dist = join(root, 'dist');
if (!existsSync(join(dist, 'index.html'))) {
  console.error('The website is not built yet. Run: npm run build');
  process.exit(1);
}

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
};
const platform = createPlatform(env);

function serveFile(req, res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  if (!['GET', 'HEAD'].includes(req.method)) { res.statusCode = 405; return res.end(); }
  let path;
  try {
    path = normalize(join(dist, decodeURIComponent(new URL(req.url, 'http://x').pathname)));
  } catch {
    res.statusCode = 400;
    return res.end();
  }
  if (path !== dist && !path.startsWith(dist + sep)) { res.statusCode = 404; return res.end(); }
  const isFile = existsSync(path) && statSync(path).isFile();
  if (!isFile && extname(path)) { res.statusCode = 404; return res.end(); }
  const file = isFile ? path : join(dist, 'index.html');
  res.setHeader('Content-Type', TYPES[extname(file)] || 'application/octet-stream');
  res.setHeader('Cache-Control', /[\\/]assets[\\/]/.test(file) ? 'public, max-age=31536000, immutable' : 'no-cache');
  if (req.method === 'HEAD') return res.end();
  return createReadStream(file).on('error', () => res.destroy()).pipe(res);
}

const port = Number(env.PORT) || 8080;
const bindAll = cloud || platform.lan;
createServer((req, res) => platform.handler(req, res, () => serveFile(req, res))).listen(port, bindAll ? '0.0.0.0' : '127.0.0.1', () => {
  if (cloud) console.log(`ExpiryGuard runs on port ${port} and talks to the cloud database`);
  else console.log(`ExpiryGuard runs on http://localhost:${port}${platform.lan ? ' and is open to other devices in this network' : ''}`);
  platform.start();
});
