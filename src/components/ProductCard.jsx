import { StatusBadge } from './common.jsx';
import { formatDate, formatDaysRemaining } from '../utils/dateUtils.js';

/** Compact product card. `product` must include `info`. */
export default function ProductCard({ product, onClick }) {
  const { info } = product;
  return (
    <button type="button" className={`product-card border-${info.status}`} onClick={onClick}>
      <div className="product-card-top">
        <span className="strong">{product.name}</span>
        <StatusBadge status={info.status} />
      </div>
      <div className="product-card-meta">
        <span>Expiry: {formatDate(product.expiryDate || product.bestBeforeDate)}</span>
        <span>{formatDaysRemaining(info.daysRemaining)}</span>
      </div>
    </button>
  );
}
