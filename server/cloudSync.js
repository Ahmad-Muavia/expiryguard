// One-way sync: products in the Supabase account (scanned on the website or a phone) -> SQL Server.
// Signs in as a normal user, so row level security applies and only that user's products are read.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { createClient } from '@supabase/supabase-js';

const PAGE = 500;

/** Outside the project, so it is never committed, synced by OneDrive or served by Vite. */
export const SESSION_FILE = join(process.env.LOCALAPPDATA || join(homedir(), '.config'), 'ExpiryGuard', 'supabase-session.json');

/** Keeps the sign-in (tokens, never the password) in a file, the way a browser keeps it in localStorage. */
function fileStorage(file) {
  const read = () => {
    try {
      return JSON.parse(readFileSync(file, 'utf8'));
    } catch {
      return {};
    }
  };
  const write = (data) => {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(data), { mode: 0o600 });
  };
  return {
    getItem: (key) => read()[key] ?? null,
    setItem: (key, value) => write({ ...read(), [key]: value }),
    removeItem: (key) => {
      const { [key]: _removed, ...rest } = read();
      if (Object.keys(rest).length) write(rest);
      else rmSync(file, { force: true });
    },
  };
}

export function createCloudClient({ url, key, sessionFile = SESSION_FILE }) {
  return createClient(url, key, {
    auth: { storage: fileStorage(sessionFile), persistSession: true, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

const unreachable = (message) => /fetch failed|failed to fetch|network/i.test(message);

export function cloudErrorText(error) {
  const m = error?.message || String(error);
  return unreachable(m)
    ? 'Supabase cannot be reached. Check your internet connection, and that the project is not paused in the Supabase dashboard.'
    : m;
}

async function loadCloudProducts(client) {
  const rows = [];
  for (;;) {
    const { data, error } = await client.from('products').select('*').order('id').range(rows.length, rows.length + PAGE - 1);
    if (error) throw new Error(cloudErrorText(error));
    rows.push(...data);
    if (data.length < PAGE) return rows;
  }
}

/**
 * Copy new and changed products to SQL Server. Nothing is ever deleted in either place.
 * Returns { total, added, updated, problems: [text] }.
 */
export async function syncProducts(client, store) {
  const { data, error } = await client.auth.getSession();
  if (error && unreachable(error.message)) throw new Error(cloudErrorText(error));
  if (!data.session) throw new Error('Not signed in to Supabase. Run: npm run sync:login');

  const rows = await loadCloudProducts(client);
  const known = await store.cloudProducts();
  const result = { total: rows.length, added: 0, updated: 0, problems: [] };
  for (const r of rows) {
    const product = {
      cloudId: r.id,
      localId: r.local_id,
      name: r.name,
      quantity: r.quantity ?? undefined,
      barcode: r.barcode || '',
      batchNo: r.batch_no || '',
      category: r.category || '',
      unitCost: r.unit_cost ?? null,
      mfgDate: r.mfg_date || '',
      expiryDate: r.expiry_date || '',
      bestBeforeDate: r.best_before_date || '',
      ocrText: r.ocr_text || '',
      scanDate: r.scan_date,
      updatedAt: r.updated_at,
    };
    try {
      const change = await store.saveFromCloud(product, known.get(r.id));
      if (change) result[change] += 1;
    } catch (err) {
      if (err.status !== 400) throw err; // SQL Server itself failed: stop
      result.problems.push(`"${r.name}" was not copied: ${err.message}`);
    }
  }
  return result;
}
