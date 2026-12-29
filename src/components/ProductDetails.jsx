import { useEffect, useState } from 'react';
import { StatusBadge } from './common.jsx';
import { formatDate, formatDateTime, formatDaysRemaining } from '../utils/dateUtils.js';
import { formatMoney, stockCost } from '../services/inventoryAnalytics.js';
import { getPhotoUrl } from '../services/storageService.js';

export default function ProductDetails({ product, onEdit, onDelete }) {
  const { info } = product;
  const [photoUrl, setPhotoUrl] = useState(null);
  useEffect(() => {
    let alive = true;
    setPhotoUrl(null);
    getPhotoUrl(product).then((u) => alive && setPhotoUrl(u));
    return () => {
      alive = false;
    };
  }, [product.id, product.photoPath]);
  return (
    <div className="details">
      {photoUrl && <img src={photoUrl} alt={`Scanned photo of ${product.name}`} className="captured-img" />}
      <dl className="details-grid">
        <dt>Status</dt>
        <dd><StatusBadge status={info.status} /></dd>
        <dt>Days remaining</dt>
        <dd>{formatDaysRemaining(info.daysRemaining)}</dd>
        <dt>Quantity</dt>
        <dd>{product.quantity ?? 1}</dd>
        <dt>Stock cost</dt>
        <dd>{stockCost(product) === null ? '—' : `${formatMoney(stockCost(product))} (Rs. ${Number(product.unitCost).toLocaleString('en-US')} each)`}</dd>
        <dt>Batch</dt>
        <dd>{product.batchNo || '—'}</dd>
        <dt>Category</dt>
        <dd>{product.category || '—'}</dd>
        <dt>Barcode</dt>
        <dd>{product.barcode || '—'}</dd>
        <dt>Manufacturing date</dt>
        <dd>{formatDate(product.mfgDate)}</dd>
        <dt>Expiry date</dt>
        <dd>
          {formatDate(product.expiryDate)}
          {product.expiryDate?.length === 7 && <span className="muted small"> (month only, counted to end of month)</span>}
        </dd>
        <dt>Best before</dt>
        <dd>{formatDate(product.bestBeforeDate)}</dd>
        <dt>Scanned</dt>
        <dd>{formatDateTime(product.scanDate)}</dd>
        {product.updatedAt && (
          <>
            <dt>Last edited</dt>
            <dd>{formatDateTime(product.updatedAt)}</dd>
          </>
        )}
      </dl>
      <h4>Original OCR text</h4>
      <pre className="ocr-text">{product.ocrText || '(entered manually – no OCR text)'}</pre>
      <div className="actions">
        <button className="btn btn-danger-outline" onClick={onDelete}>Delete</button>
        <button className="btn btn-primary" onClick={onEdit}>Edit</button>
      </div>
    </div>
  );
}
