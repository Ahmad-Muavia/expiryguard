import { Fragment, useState } from 'react';
import { StatusBadge } from './common.jsx';
import { formatDate, formatDaysRemaining } from '../utils/dateUtils.js';
import { quantityOf } from '../utils/stock.js';
import { expiryOf, groupProducts } from '../services/catalogue.js';

/** products must already include `info` (see reminderService.withExpiryInfo). */
export default function ProductTable({ products, grouped = false, onView, onEdit, onDelete, onStock }) {
  const [open, setOpen] = useState(() => new Set());
  if (!products.length) return null;
  const toggle = (id) => setOpen((old) => { const next = new Set(old); if (!next.delete(id)) next.add(id); return next; });

  // products come sorted by urgency; a product stands where its most urgent batch is
  const groups = (grouped ? groupProducts(products) : products.map((p) => ({ items: [p] })))
    .map((g) => {
      const items = [...g.items].sort((a, b) => products.indexOf(a) - products.indexOf(b));
      return { ...g, items, first: items.find((p) => quantityOf(p) > 0) || items[0] };
    })
    .sort((a, b) => products.indexOf(a.items[0]) - products.indexOf(b.items[0]));

  const row = (p, inGroup = false) => (
    <tr key={p.id} className={inGroup ? 'batch-row' : ''}>
      <td data-label="Product"><span className="strong">{p.name}</span>{(p.batchNo || p.category) && <div className="muted small">{[p.batchNo && `Batch ${p.batchNo}`, p.category].filter(Boolean).join(' · ')}</div>}</td>
      <td data-label="Quantity" className="right">{(p.quantity ?? 1) || (expiryOf(p) ? 'Sold out' : 'None yet')}</td>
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
  );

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
          {groups.map((g) => g.items.length === 1 ? row(g.items[0]) : (
            <Fragment key={g.items[0].id}>
              <tr className="group-row" onClick={() => toggle(g.items[0].id)}>
                <td data-label="Product">
                  <button type="button" className="link-cell" aria-expanded={open.has(g.items[0].id)}><span className="twist" aria-hidden="true">{open.has(g.items[0].id) ? '▾' : '▸'}</span>{g.name}</button>
                  <div className="muted small">{[`${g.items.length} batches`, g.category].filter(Boolean).join(' · ')}</div>
                </td>
                <td data-label="Quantity" className="right">{g.units || 'Sold out'}</td>
                <td className="group-gap" />
                <td data-label="Next expiry">{formatDate(expiryOf(g.first))}</td>
                <td data-label="Days remaining">{formatDaysRemaining(g.first.info.daysRemaining)}</td>
                <td data-label="Status"><StatusBadge status={g.first.info.status} /></td>
                <td className="right muted small">{open.has(g.items[0].id) ? 'Hide batches' : 'Show batches'}</td>
              </tr>
              {open.has(g.items[0].id) && g.items.map((p) => row(p, true))}
            </Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
}
