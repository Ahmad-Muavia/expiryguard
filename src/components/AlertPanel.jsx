import { StatusBadge } from './common.jsx';
import { formatDate, formatDaysRemaining } from '../utils/dateUtils.js';

/** List of products needing attention. `alerts` come from reminderService.getAlerts. */
export default function AlertPanel({ alerts, limit, onViewAll }) {
  if (!alerts.length) {
    return <div className="notice notice-ok">✓ No products are expired or expiring in the next 30 days.</div>;
  }
  const shown = limit ? alerts.slice(0, limit) : alerts;
  return (
    <div className="alert-panel">
      {shown.map((p) => (
        <div key={p.id} className={`alert-row alert-${p.info.status}`}>
          <div>
            <div className="strong">{p.name}</div>
            <div className="muted small">Expiry: {formatDate(p.expiryDate || p.bestBeforeDate)}</div>
          </div>
          <div className="alert-right">
            <span className="small">{formatDaysRemaining(p.info.daysRemaining)}</span>
            <StatusBadge status={p.info.status} />
          </div>
        </div>
      ))}
      {limit && alerts.length > limit && (
        <button className="btn btn-link" onClick={onViewAll}>
          View all {alerts.length} alerts →
        </button>
      )}
    </div>
  );
}
