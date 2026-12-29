// Browser side of the SQL Server storage: calls the API that `npm run dev` serves on this computer
// (server/sqlServerPlugin.js).
const BASE = '/api/sqlserver';
let active = false;

export const isSqlServerActive = () => active;

/** Called once before the app starts. Stays off on a deployed site or without SQLSERVER_HOST. */
export async function initSqlServer() {
  if (!['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname)) return;
  try {
    const res = await fetch(`${BASE}/status`, { signal: AbortSignal.timeout(5000) });
    active = res.ok && (await res.json()).sqlServer === true;
  } catch {
    active = false; // not served here (the answer is the app's own HTML page)
  }
}

export async function sqlRequest(method, path, body) {
  let res;
  try {
    res = await fetch(`${BASE}/${path}`, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new Error('The local server cannot be reached. Check that "npm run dev" is still running.');
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.error || `The local server answered with error ${res.status}.`);
  return data;
}
