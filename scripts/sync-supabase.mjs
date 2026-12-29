// Supabase -> SQL Server.  npm run sync:login  (once)   npm run sync  (copy now)
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { loadEnv } from 'vite';
import { cloudErrorText, createCloudClient, syncProducts } from '../server/cloudSync.js';
import { createSqlServerStore } from '../server/sqlServer.js';

function ask(question, hidden = false) {
  const output = new Writable({
    write(chunk, _enc, done) {
      if (!hidden) process.stdout.write(chunk);
      done();
    },
  });
  if (hidden) process.stdout.write(question);
  const rl = createInterface({ input: process.stdin, output, terminal: process.stdin.isTTY });
  return new Promise((resolve) => {
    rl.question(question, (answer) => {
      rl.close();
      if (hidden) process.stdout.write('\n');
      resolve(answer);
    });
  });
}

try {
  const env = loadEnv('development', process.cwd(), ['SQLSERVER_', 'VITE_SUPABASE_']);
  if (!env.VITE_SUPABASE_URL || !env.VITE_SUPABASE_ANON_KEY) throw new Error('Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY in .env.local.');
  const client = createCloudClient({ url: env.VITE_SUPABASE_URL, key: env.VITE_SUPABASE_ANON_KEY });

  if (process.argv[2] === 'login') {
    if (!process.stdin.isTTY) throw new Error('Run this in a terminal window.');
    console.log('Sign in with the account you use on the ExpiryGuard website.');
    const email = (await ask('Email: ')).trim();
    const { error } = await client.auth.signInWithPassword({ email, password: await ask('Password (not shown): ', true) });
    if (error) throw new Error(cloudErrorText(error));
    console.log('Signed in. The password was not saved.');
  }

  if (!env.SQLSERVER_HOST) throw new Error('Set SQLSERVER_HOST in .env.local.');
  const store = createSqlServerStore({
    host: env.SQLSERVER_HOST,
    database: env.SQLSERVER_DATABASE || undefined,
    driver: env.SQLSERVER_DRIVER || undefined,
  });
  const r = await syncProducts(client, store);
  console.log(`${r.total} products in Supabase: ${r.added} added, ${r.updated} updated in SQL Server (${store.database}).`);
  r.problems.forEach((p) => console.warn(p));
  process.exit(r.problems.length ? 1 : 0);
} catch (err) {
  console.error(`Sync failed: ${err.message}`);
  process.exit(1);
}
