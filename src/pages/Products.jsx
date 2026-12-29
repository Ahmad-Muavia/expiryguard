import { useEffect, useMemo, useState } from 'react';
import ProductTable from '../components/ProductTable.jsx';
import ProductForm from '../components/ProductForm.jsx';
import StockModal from '../components/StockModal.jsx';
import ProductDetails from '../components/ProductDetails.jsx';
import { Modal, ConfirmDialog } from '../components/common.jsx';
import { withExpiryInfo } from '../services/reminderService.js';
import { deleteProduct } from '../services/storageService.js';
import { editProduct, importProductList, PRODUCT_LIST_TEMPLATE } from '../services/stockService.js';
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
  const [grouped, setGrouped] = useState(true);
  const [importing, setImporting] = useState(false);
  const [imported, setImported] = useState(null);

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
      .filter((p) => !q || p.name.toLowerCase().includes(q) || [p.ocrText, p.batchNo, p.barcode, p.cartonBarcode, p.category].some((x) => (x || '').toLowerCase().includes(q)))
      .sort((a, b) => ORDER[a.info.status] - ORDER[b.info.status] || (a.info.daysRemaining ?? 0) - (b.info.daysRemaining ?? 0));
  }, [enriched, query, filter]);

  const closeViewing = () => {
    setViewing(null);
    if (focusId) navigate('products');
  };

  const startEdit = (p) => {
    setViewing(null);
    setEditing({ id: p.id, values: { name: p.name, quantity: p.quantity ?? 1, barcode: p.barcode || '', batchNo: p.batchNo || '', category: p.category || '', unitCost: p.unitCost ?? '', cartonBarcode: p.cartonBarcode || '', unitsPerCarton: p.unitsPerCarton ?? '', mfgDate: p.mfgDate, expiryDate: p.expiryDate, bestBeforeDate: p.bestBeforeDate } });
  };

  const saveEdit = async (values) => {
    try {
      const others = await editProduct(editing.id, values);
      setEditing(null);
      onChanged();
      setMessage(others ? `Product updated. Its name, category and carton details were also changed on ${others} other ${others === 1 ? 'batch' : 'batches'}.` : 'Product updated.');
    } catch (err) {
      setError(err.message);
    }
  };

  const importList = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = ''; // allow choosing the same file again
    if (!file) return;
    setImporting(true);
    setError('');
    setImported(null);
    try {
      setImported(await importProductList(await file.text()));
    } catch (err) {
      setError(err.message);
    } finally {
      setImporting(false);
      onChanged();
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
        <h1>My products</h1>
        <div className="head-tools">
          <a className="btn btn-link btn-sm" download="product-list-example.csv" href={`data:text/csv;charset=utf-8,${encodeURIComponent(PRODUCT_LIST_TEMPLATE)}`}>Example file</a>
          <label className={`btn btn-secondary ${importing ? 'is-busy' : ''}`}>
            {importing ? 'Importing…' : 'Import product list'}
            <input type="file" accept=".csv,text/csv" onChange={importList} disabled={importing} hidden />
          </label>
          <button className="btn btn-primary" onClick={() => navigate('scan')}>Scan product</button>
        </div>
      </div>
      {imported && (
        <div className={`notice ${imported.errors.length ? 'notice-warn' : 'notice-ok'}`} role="status">
          {imported.added} products added, {imported.known} already known.{' '}
          {imported.errors.slice(0, 5).map((x) => <div key={x}>{x}</div>)}
          {imported.errors.length > 5 && <div>And {imported.errors.length - 5} more rows with problems.</div>}
          <button className="btn btn-link btn-sm" onClick={() => setImported(null)}>Dismiss</button>
        </div>
      )}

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
        <label className="checkbox"><input type="checkbox" checked={grouped} onChange={(e) => setGrouped(e.target.checked)} /> One row per product</label>
      </div>

      {enriched.length === 0 ? (
        <div className="card empty">
          <p>You haven't saved any products yet.</p>
          <button className="btn btn-primary" onClick={() => navigate('scan')}>Scan your first product</button>
        </div>
      ) : visible.length === 0 ? (
        <div className="card empty"><p>No products match your search or filter.</p></div>
      ) : (
        <ProductTable products={visible} grouped={grouped} onView={setViewing} onEdit={startEdit} onDelete={setDeleting} onStock={setMoving} />
      )}

      {moving && (
        <StockModal product={moving} products={products} onClose={() => setMoving(null)} onSaved={async (msg) => { setMoving(null); setMessage(msg); await onChanged(); }} />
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
