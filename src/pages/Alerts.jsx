import { useMemo, useState } from 'react';
import AlertPanel from '../components/AlertPanel.jsx';
import { groupReminders, getAlerts } from '../services/reminderService.js';
import { getPermission, requestPermission, runReminderCheck, notificationsSupported } from '../services/notificationService.js';
import { formatDate, formatDaysRemaining } from '../utils/dateUtils.js';

export default function Alerts({ products }) {
  const [permission, setPermission] = useState(getPermission());
  const [message, setMessage] = useState('');
  const { groups, expired } = useMemo(() => groupReminders(products), [products]);
  const alerts = useMemo(() => getAlerts(products), [products]);

  const enable = async () => {
    const p = await requestPermission();
    setPermission(p);
    if (p === 'granted') {
      const n = runReminderCheck(products);
      setMessage(n ? `${n} notification(s) shown.` : 'Notifications enabled. No new reminders for this session.');
    } else if (p === 'denied') {
      setMessage('Notifications are blocked. Allow them from the lock icon in the address bar to enable reminders.');
    }
  };

  const checkNow = () => {
    const n = runReminderCheck(products);
    setMessage(n ? `${n} notification(s) shown.` : 'No new reminders. Each product is notified once per browser session.');
  };

  return (
    <div className="alerts-page">
      <h1>Expiry Alerts</h1>

      <section className="card">
        <h3>Browser notifications</h3>
        {!notificationsSupported() ? (
          <p className="muted">This browser does not support notifications. Alerts are still shown on this page and the dashboard.</p>
        ) : (
          <>
            <p>
              Status: <strong>{permission === 'granted' ? 'Enabled' : permission === 'denied' ? 'Blocked' : 'Not enabled yet'}</strong>. ExpiryGuard checks your
              products each time it opens and notifies you once per session for each product that needs attention.
            </p>
            <div className="actions left">
              {permission !== 'granted' && (
                <button className="btn btn-primary" onClick={enable} disabled={permission === 'denied'}>
                  Enable browser notifications
                </button>
              )}
              {permission === 'granted' && (
                <button className="btn btn-secondary" onClick={checkNow}>
                  Check reminders now
                </button>
              )}
            </div>
          </>
        )}
        {message && <div className="notice notice-info">{message}</div>}
      </section>

      <section className="card">
        <h3>Products needing attention ({alerts.length})</h3>
        <AlertPanel alerts={alerts} />
      </section>

      <section>
        <h3>Reminder schedule demonstration</h3>
        <p className="muted small">Products that would trigger each reminder today, based on days remaining.</p>
        <div className="tiers">
          {groups.map((g) => (
            <div key={g.days} className={`tier tier-${g.days}`}>
              <div className="tier-head">
                <strong>{g.label}</strong>
                <span className="muted small">{g.range}</span>
              </div>
              {g.products.length === 0 ? (
                <p className="muted small">No products</p>
              ) : (
                <ul>
                  {g.products.map((p) => (
                    <li key={p.id}>
                      <span className="strong">{p.name}</span>
                      <span className="small">{formatDate(p.expiryDate || p.bestBeforeDate)} · {formatDaysRemaining(p.info.daysRemaining)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ))}
          <div className="tier tier-expired">
            <div className="tier-head">
              <strong>Expired</strong>
              <span className="muted small">Past expiry date</span>
            </div>
            {expired.length === 0 ? (
              <p className="muted small">No products</p>
            ) : (
              <ul>
                {expired.map((p) => (
                  <li key={p.id}>
                    <span className="strong">{p.name}</span>
                    <span className="small">{formatDate(p.expiryDate || p.bestBeforeDate)} · {formatDaysRemaining(p.info.daysRemaining)}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
