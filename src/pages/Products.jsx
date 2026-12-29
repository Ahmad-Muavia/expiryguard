import { useEffect, useMemo, useState } from 'react';
import ProductTable from '../components/ProductTable.jsx';
import ProductForm from '../components/ProductForm.jsx';
import StockModal from '../components/StockModal.jsx';
import ProductDetails from '../components/ProductDetails.jsx';
import { Modal, ConfirmDialog } from '../components/common.jsx';
import { withExpiryInfo } from '../services/reminderService.js';
import { updateProduct, deleteProduct } from '../services/storageService.js';
import { STATUS_LABELS } from '../utils/dateUtils.js';

const ORDER = { expired: 0, today: 1, urgent: 2, soon: 3, safe: 4, unknown: 5 };

export default function Products({ products, onChanged, navigate, focusId }) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [viewing, setViewing] = useState(null);
  const [editing, setEditing] = useState(null); // { id, values }
  const [deleting, setDeleting] = useState(null);
  const [moving, setMoving] = useState(null); // product whose stock is changed
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  const enriched = useMemo(() => withExpiryInfo(products), [products]);

  // open details when arriving from the dashboard (#/products/<id>)
  useEffect(() => {
    if (focusId) {
      const p = enriched.find((x) => x.id === focusId);
      if (p) setViewing(p);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusId]);

  useEffect(() => {
    if (!message) return undefined;
    const t = setTimeout(() => setMessage(''), 3500);
    return () => clearTimeout(t);
  }, [message]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return enriched
      .filter((p) => filter === 'all' || p.info.status === filter)
      .filter((p) => !q || p.name.toLowerCase().includes(q) || [p.ocrText, p.batchNo, p.barcode, p.category].some((x) => (x || '').toLowerCase().includes(q)))
      .sort((a, b) => ORDER[a.info.status] - ORDER[b.info.status] || (a.info.daysRemaining ?? 0) - (b.info.daysRemaining ?? 0));
  }, [enriched, query, filter]);

  const closeViewing = () => {
    setViewing(null);
    if (focusId) navigate('products');
  };

  const startEdit = (p) => {
    setViewing(null);
    setEditing({ id: p.id, values: { name: p.name, quantity: p.quantity ?? 1, barcode: p.barcode || '', batchNo: p.batchNo || '', category: p.category || '', unitCost: p.unitCost ?? '', mfgDate: p.mfgDate, expiryDate: p.expiryDate, bestBeforeDate: p.bestBeforeDate } });
  };

  const saveEdit = async (values) => {
    try {
      await updateProduct(editing.id, values);
      setEditing(null);
      onChanged();
      setMessage('Product updated.');
    } catch (err) {
      setError(err.message);
    }
  };

  const confirmDelete = async () => {
    try {
      await deleteProduct(deleting.id);
      setDeleting(null);
      setViewing(null);
      onChanged();
      setMessage('Product deleted.');
    } catch (err) {
      setError(err.message);
    }
  };

  return (
    <div className="products-page">
      <div className="page-head">
        <h1>My Products</h1>
        <button className="btn btn-primary" onClick={() => navigate('scan')}>📷 Scan New Product</button>
      </div>

      {message && <div className="notice notice-ok">{message}</div>}
      {error && <div className="notice notice-error">{error}</div>}

      <div className="toolbar">
        <input type="search" placeholder="Search products…" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search products" />
        <select value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Filter by status">
          <option value="all">All statuses ({enriched.length})</option>
          {Object.entries(STATUS_LABELS).map(([k, label]) => (
            <option key={k} value={k}>
              {label} ({enriched.filter((p) => p.info.status === k).length})
            </option>
          ))}
        </select>
      </div>

      {enriched.length === 0 ? (
        <div className="card empty">
          <p>You haven't saved any products yet.</p>
          <button className="btn btn-primary" onClick={() => navigate('scan')}>Scan your first product</button>
        </div>
      ) : visible.length === 0 ? (
        <div className="card empty"><p>No products match your search or filter.</p></div>
      ) : (
        <ProductTable products={visible} onView={setViewing} onEdit={startEdit} onDelete={setDeleting} onStock={setMoving} />
      )}

      {moving && (
        <StockModal product={moving} onClose={() => setMoving(null)} onSaved={async (msg) => { setMoving(null); setMessage(msg); await onChanged(); }} />
      )}

      {viewing && (
        <Modal title={viewing.name} onClose={closeViewing} wide>
          <ProductDetails product={viewing} onEdit={() => startEdit(viewing)} onDelete={() => setDeleting(viewing)} />
        </Modal>
      )}

      {editing && (
        <Modal title="Edit product" onClose={() => setEditing(null)} wide>
          <ProductForm
            values={editing.values}
            onChange={(k, v) => setEditing((e) => ({ ...e, values: { ...e.values, [k]: v } }))}
            onSubmit={saveEdit}
            submitLabel="Save changes"
            onCancel={() => setEditing(null)}
          />
        </Modal>
      )}

      {deleting && (
        <ConfirmDialog
          title="Delete product?"
          message={`Are you sure you want to delete "${deleting.name}"? This cannot be undone.`}
          confirmLabel="Delete"
          danger
          onConfirm={confirmDelete}
          onCancel={() => setDeleting(null)}
        />
      )}
    </div>
  );
}
