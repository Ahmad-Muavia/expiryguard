import { StatusBadge } from './common.jsx';
import { formatDate, formatDaysRemaining } from '../utils/dateUtils.js';

/** products must already include `info` (see reminderService.withExpiryInfo). */
export default function ProductTable({ products, onView, onEdit, onDelete }) {
  if (!products.length) return null;
  const showQuantity = products.some((p) => p.quantity);
  return (
    <div className="table-wrap">
      <table className="table">
        <thead>
          <tr>
            <th>Product</th>
            {showQuantity && <th>Quantity</th>}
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
              <td data-label="Product" className="strong">{p.name}</td>
              {showQuantity && <td data-label="Quantity">{p.quantity ?? 1}</td>}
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
