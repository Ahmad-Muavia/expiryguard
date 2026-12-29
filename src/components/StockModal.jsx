import { Modal } from './common.jsx';
import StockForm from './StockForm.jsx';
import { quantityOf } from '../utils/stock.js';

export default function StockModal({ product, initialType, onClose, onSaved }) {
  return (
    <Modal title={product.name} onClose={onClose}>
      <p className="muted">{product.batchNo ? `Batch ${product.batchNo}, ` : ''}{quantityOf(product)} in stock</p>
      <StockForm product={product} initialType={initialType} autoFocus onCancel={onClose} onSaved={onSaved} />
    </Modal>
  );
}
