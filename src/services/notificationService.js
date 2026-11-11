// Browser notifications with per-session de-duplication.
import { getAlerts, tierFor } from './reminderService.js';
import { formatDaysRemaining } from '../utils/dateUtils.js';

const SESSION_KEY = 'expiryguard.notified';

export function notificationsSupported() {
  return typeof window !== 'undefined' && 'Notification' in window;
}

export function getPermission() {
  return notificationsSupported() ? Notification.permission : 'unsupported';
}

export async function requestPermission() {
  if (!notificationsSupported()) return 'unsupported';
  try {
    return await Notification.requestPermission();
  } catch {
    return Notification.permission;
  }
}

function getNotified() {
  try {
    return new Set(JSON.parse(sessionStorage.getItem(SESSION_KEY) || '[]'));
  } catch {
    return new Set();
  }
}

function saveNotified(set) {
  try {
    sessionStorage.setItem(SESSION_KEY, JSON.stringify([...set]));
  } catch {
    /* ignore */
  }
}

/**
 * Check products and show a browser notification for each product that needs
 * attention. Each product+tier is notified at most once per browser session.
 * Returns the number of notifications shown.
 */
export function runReminderCheck(products) {
  if (getPermission() !== 'granted') return 0;
  const notified = getNotified();
  let shown = 0;
  for (const p of getAlerts(products)) {
    const d = p.info.daysRemaining;
    const tierKey = d < 0 ? 'expired' : tierFor(d)?.days ?? 'soon';
    const key = `${p.id}:${tierKey}:${p.expiryDate || p.bestBeforeDate}`;
    if (notified.has(key)) continue;
    const body =
      d < 0 ? `${p.name} has expired (${formatDaysRemaining(d).toLowerCase()}).`
      : d === 0 ? `${p.name} expires today.`
      : `${p.name} expires in ${formatDaysRemaining(d)}.`;
    try {
      new Notification('ExpiryGuard reminder', { body, tag: key });
      notified.add(key);
      shown++;
    } catch (err) {
      console.warn('Notification failed', err);
    }
  }
  saveNotified(notified);
  return shown;
}
