import { StatusBadge } from './common.jsx';
import { formatDate, formatDaysRemaining } from '../utils/dateUtils.js';

/** products must already include `info` (see reminderService.withExpiryInfo). */
export default function ProductTable({ products, onView, onEdit, onDelete, onStock }) {
  if (!products.length) return null;
  return (
    <div className="table-wrap">
      <table className="table">
        <thead>
          <tr>
            <th>Product</th>
            <th className="right">Quantity</th>
            <th>Manufactured</th>
            <th>Expiry</th>
            <th>Days remaining</th>
            <th>Status</th>
            <th className="right">Actions</th>
          </tr>
        </thead>
        <tbody>
          {products.map((p) => (
            <tr key={p.id}>
              <td data-label="Product"><span className="strong">{p.name}</span>{(p.batchNo || p.category) && <div className="muted small">{[p.batchNo && `Batch ${p.batchNo}`, p.category].filter(Boolean).join(' · ')}</div>}</td>
              <td data-label="Quantity" className="right">{(p.quantity ?? 1) || 'Sold out'}</td>
              <td data-label="Manufactured">{formatDate(p.mfgDate)}</td>
              <td data-label="Expiry">
                {formatDate(p.expiryDate)}
                {!p.expiryDate && p.bestBeforeDate && <div className="muted small">BB {formatDate(p.bestBeforeDate)}</div>}
              </td>
              <td data-label="Days remaining">{formatDaysRemaining(p.info.daysRemaining)}</td>
              <td data-label="Status">
                <StatusBadge status={p.info.status} />
              </td>
              <td className="right actions-cell">
                <button className="btn btn-sm btn-secondary" onClick={() => onStock(p)}>Stock</button>
                <button className="btn btn-sm btn-secondary" onClick={() => onView(p)}>View</button>
                <button className="btn btn-sm btn-secondary" onClick={() => onEdit(p)}>Edit</button>
                <button className="btn btn-sm btn-danger-outline" onClick={() => onDelete(p)}>Delete</button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
