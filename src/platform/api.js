// Browser side of the platform API (server/api.js).
import { useCallback, useEffect, useRef, useState } from 'react';

export class ApiError extends Error {
  constructor(message, status, fields) {
    super(message);
    this.status = status; // 0: the server could not be reached
    this.fields = fields || {};
  }
}

const listeners = new Set();
let onSignedOut = () => {};
export const whenSignedOut = (fn) => { onSignedOut = fn; };

/** { user, needsSetup, hasDemo } or null when there is no platform server (browser-only build). */
export async function getSession() {
  try {
    const res = await fetch('/api/session', { signal: AbortSignal.timeout(15000) });
    if (!/json/.test(res.headers.get('content-type') || '')) return null; // the website's own HTML page
    const data = await res.json();
    if (res.ok) return data.platform ? data : null;
    return { platform: true, user: null, problem: data.error };
  } catch {
    return null;
  }
}

// Every time the website is opened somebody has to log in; reloading the page does not count as opening.
// The mark lives in sessionStorage, so it ends with the tab. localStorage tells the other tabs, because
// all tabs share one session cookie and must not go on under somebody else's name.
const TAB_MARK = 'eg_signed_in';
export function markSignedIn() {
  sessionStorage.setItem(TAB_MARK, '1');
  localStorage.setItem(TAB_MARK, newRequestId());
}
export const markSignedOut = () => sessionStorage.removeItem(TAB_MARK);
window.addEventListener('storage', (e) => { if (e.key === TAB_MARK && sessionStorage.getItem(TAB_MARK)) onSignedOut(); });

/** The session when the website is opened. A session left over from an earlier visit is ended. */
export async function openSession() {
  const session = await getSession();
  if (!session?.user || sessionStorage.getItem(TAB_MARK)) return session;
  await request('POST', 'logout').catch(() => {});
  return { ...session, user: null };
}

/** crypto.randomUUID is missing on plain http from another device. */
const newRequestId = () => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');

export async function request(method, path, body, requestId = newRequestId()) {
  let res;
  try {
    res = await fetch(`/api/${path}`, {
      method,
      headers: method === 'GET' ? undefined : { 'Content-Type': 'application/json', 'X-Request-Id': requestId },
      body: method === 'GET' ? undefined : JSON.stringify(body || {}),
    });
  } catch {
    throw new ApiError('The server cannot be reached. Check the connection, then try again.', 0);
  }
  const data = await res.json().catch(() => null);
  if (res.status === 401 && !['login', 'setup'].includes(path)) onSignedOut();
  if (!res.ok) throw new ApiError(data?.error || `The server answered with error ${res.status}.`, res.status, data?.fields);
  return data;
}

export const refreshAll = () => listeners.forEach((fn) => fn());

/** Data of one address, read again whenever anything in the store changed. The old data stays visible meanwhile. */
export function useApi(path) {
  const [state, setState] = useState({ data: null, error: null });
  const latest = useRef(0);
  const reload = useCallback(async () => {
    if (!path) return;
    const id = ++latest.current;
    try {
      const data = await request('GET', path);
      if (id === latest.current) setState({ data, error: null });
    } catch (error) {
      if (id === latest.current) setState((s) => ({ data: s.data, error }));
    }
  }, [path]);
  useEffect(() => {
    reload();
    listeners.add(reload);
    return () => { listeners.delete(reload); latest.current++; };
  }, [reload]);
  return { ...state, reload };
}

/** Sends changes. A retry after a lost connection carries the same request id, so it cannot be saved twice. */
export function createSender() {
  let pending = null; // { key, id } of a request without an answer
  return async (method, path, body) => {
    const key = `${method} ${path} ${JSON.stringify(body)}`;
    if (pending?.key !== key) pending = { key, id: newRequestId() };
    try {
      const data = await request(method, path, body, pending.id);
      pending = null;
      refreshAll();
      return data ?? {};
    } catch (err) {
      if (err.status) pending = null;
      throw err;
    }
  };
}

/** run(method, path, body) returns the answer, or undefined after an error (shown through `error`). */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const sender = useRef(null);
  sender.current ??= createSender();
  const run = useCallback(async (method, path, body) => {
    setBusy(true);
    setError(null);
    try {
      return await sender.current(method, path, body);
    } catch (err) {
      setError(err);
      return undefined;
    } finally {
      setBusy(false);
    }
  }, []);
  return { run, busy, error, setError };
}

const PULSE_MS = 4000;
/** Asks every few seconds whether anything changed. Returns the number of unread notifications. */
export function usePulse(active) {
  const [unread, setUnread] = useState(0);
  useEffect(() => {
    if (!active) return undefined;
    let version = null;
    let stopped = false;
    let timer;
    const ask = async () => {
      if (!document.hidden) {
        try {
          const p = await request('GET', 'pulse');
          if (stopped) return;
          setUnread(p.unread);
          if (version !== null && version !== p.version) refreshAll();
          version = p.version;
        } catch { /* shown by the page itself */ }
      }
      if (!stopped) timer = setTimeout(ask, PULSE_MS);
    };
    const now = () => { if (!document.hidden) { clearTimeout(timer); ask(); } };
    ask();
    document.addEventListener('visibilitychange', now);
    return () => { stopped = true; clearTimeout(timer); document.removeEventListener('visibilitychange', now); };
  }, [active]);
  return unread;
}
