import { useRef, useState } from 'react';
import { Modal } from '../../components/common.jsx';
import { loadImageFile } from '../../services/imageProcessing.js';
import { parseProductList, PRODUCT_LIST_TEMPLATE } from '../../services/stockService.js';
import { useAction, useApi } from '../api.js';
import { download } from '../export.js';
import { DataTable, ErrorNote, Field, Loaded, number, PageHead, Picture, rupees, useSession } from '../ui.jsx';

const EMPTY = { name: '', brand: '', category: '', subcategory: '', barcode: '', cartonBarcode: '', unitsPerCarton: '', sku: '', unit: 'piece', sellingPrice: '', description: '', isActive: true };

async function shrink(file) {
  const img = new Image();
  img.src = await loadImageFile(file);
  await img.decode();
  const f = Math.min(1, 480 / Math.max(img.width, img.height));
  const c = document.createElement('canvas');
  c.width = Math.round(img.width * f); c.height = Math.round(img.height * f);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.82);
}

function ProductDialog({ product, categories, onClose }) {
  const { run, busy, error, setError } = useAction();
  const [v, setV] = useState(() => Object.fromEntries(Object.keys(EMPTY).map((k) => [k, product?.[k] ?? EMPTY[k]])));
  const [image, setImage] = useState(null); // new picture, saved with the form
  const f = error?.fields || {};
  const input = (k) => ({ id: `pr-${k}`, value: v[k], onChange: (e) => setV((o) => ({ ...o, [k]: e.target.value })) });
  const save = async (e) => {
    e.preventDefault();
    const saved = await run(product ? 'PUT' : 'POST', product ? `products/${product.id}` : 'products', v);
    if (!saved) return;
    if (image && !(await run('POST', `products/${product?.id || saved.id}/image`, { dataUrl: image }))) return;
    onClose();
  };
  return (
    <Modal title={product ? product.name : 'New product'} onClose={onClose} wide>
      <form className="product-form" onSubmit={save} noValidate>
        <div className="picture-row">
          {image ? <img className="pic" src={image} alt="" width={72} height={72} /> : <Picture src={product?.image} name={v.name} size={72} />}
          <label className="btn btn-secondary btn-sm">Choose a picture<input type="file" accept="image/*" hidden onChange={async (e) => { try { setImage(await shrink(e.target.files[0])); } catch (err) { setError(err); } }} /></label>
        </div>
        <div className="field-grid">
          <Field label="Product name" id="pr-name" error={f.name}><input type="text" maxLength={120} {...input('name')} /></Field>
          <Field label="Brand" id="pr-brand" optional><input type="text" maxLength={60} {...input('brand')} /></Field>
          <Field label="Category" id="pr-category"><input type="text" maxLength={40} list="pr-categories" {...input('category')} /></Field>
          <Field label="Subcategory" id="pr-subcategory" optional><input type="text" maxLength={40} {...input('subcategory')} /></Field>
          <Field label="Barcode" id="pr-barcode" optional error={f.barcode}><input type="text" maxLength={32} {...input('barcode')} /></Field>
          <Field label="Carton barcode" id="pr-cartonBarcode" optional error={f.cartonBarcode} hint="If it differs from the pack."><input type="text" maxLength={32} {...input('cartonBarcode')} /></Field>
          <Field label="Units per carton" id="pr-unitsPerCarton" optional><input type="number" min="1" {...input('unitsPerCarton')} /></Field>
          <Field label="SKU" id="pr-sku" error={f.sku} hint={product ? '' : 'Empty: the store gives one.'}><input type="text" maxLength={32} {...input('sku')} /></Field>
          <Field label="Unit of measurement" id="pr-unit"><input type="text" maxLength={20} list="pr-units" {...input('unit')} /></Field>
          <Field label="Default selling price, Rs." id="pr-sellingPrice" optional hint="For the next deliveries; existing batches keep theirs."><input type="number" min="0" step="any" {...input('sellingPrice')} /></Field>
        </div>
        <datalist id="pr-categories">{categories.map((c) => <option key={c.id} value={c.name} />)}</datalist>
        <datalist id="pr-units">{['piece', 'pack', 'bottle', 'kg', 'litre', 'dozen'].map((u) => <option key={u} value={u} />)}</datalist>
        <Field label="Description" id="pr-description" optional><textarea rows={2} maxLength={500} {...input('description')} /></Field>
        {product && <label className="checkbox"><input type="checkbox" checked={v.isActive} onChange={(e) => setV((o) => ({ ...o, isActive: e.target.checked }))} /> Active: can be received and sold</label>}
        <ErrorNote error={error} />
        <div className="actions flush"><button type="button" className="btn btn-secondary" onClick={onClose}>Cancel</button><button className="btn btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button></div>
      </form>
    </Modal>
  );
}

export default function ProductsPage({ navigate }) {
  const { may } = useSession();
  const products = useApi('products');
  const batches = useApi('batches').data || [];
  const categories = useApi('lists').data?.categories || [];
  const { run, busy, error, setError } = useAction();
  const [editing, setEditing] = useState(null); // product or 'new'
  const [imported, setImported] = useState(null);
  const file = useRef(null);
  const stock = new Map();
  for (const b of batches) { const s = stock.get(b.productId) || { units: 0, batches: 0 }; if (b.remaining) { s.units += b.remaining; s.batches++; } stock.set(b.productId, s); }

  const importList = async (e) => {
    const chosen = e.target.files[0];
    e.target.value = '';
    if (!chosen) return;
    setImported(null);
    try {
      const rows = parseProductList(await chosen.text());
      const r = await run('POST', 'products/import', { rows: rows.map((x) => ({ ...x, sellingPrice: x.price })) });
      if (r) setImported(r);
    } catch (err) { setError(err); }
  };
  return (
    <>
      <PageHead title="Products" note="Each product is registered once. Deliveries become its batches.">
        {may('product.edit') && <>
          <button className="btn btn-link btn-sm" onClick={() => download('product-list-example.csv', PRODUCT_LIST_TEMPLATE, 'text/csv')}>Example list</button>
          <button className="btn btn-secondary" disabled={busy} onClick={() => file.current.click()}>{busy ? 'Importing…' : 'Import a list (CSV)'}</button>
          <input ref={file} type="file" accept=".csv,text/csv" hidden onChange={importList} />
          <button className="btn btn-primary" onClick={() => setEditing('new')}>New product</button>
        </>}
      </PageHead>
      {!editing && <ErrorNote error={error} />}
      {imported && <div className={`notice ${imported.errors.length ? 'notice-warn' : 'notice-ok'}`} role="status">{number(imported.added)} products added.{imported.errors.length > 0 && <ul>{imported.errors.slice(0, 10).map((x) => <li key={x}>{x}</li>)}{imported.errors.length > 10 && <li>and {imported.errors.length - 10} more</li>}</ul>}</div>}
      <Loaded api={products}>
        {(list) => (
          <DataTable
            rows={list} initialSort={{ key: 'name', down: false }} empty="No products yet. They are added with the first delivery." onRow={(p) => (may('product.edit') ? setEditing(p) : navigate(`inventory?product=${p.id}&show=all`))}
            columns={[
              { key: 'image', label: '', value: () => '', render: (p) => <Picture src={p.image} name={p.name} /> },
              { key: 'name', label: 'Product', value: (p) => `${p.name} ${p.brand}`, render: (p) => <><button type="button" className="link-cell" onClick={() => (may('product.edit') ? setEditing(p) : navigate(`inventory?product=${p.id}&show=all`))}>{p.name}</button><span className="muted small on-own-line">{p.brand}{!p.isActive && ' (inactive)'}</span></> },
              { key: 'category', label: 'Category', render: (p) => <>{p.category}{p.subcategory && <span className="muted small on-own-line">{p.subcategory}</span>}</> },
              { key: 'barcode', label: 'Barcode', value: (p) => `${p.barcode} ${p.cartonBarcode}`, render: (p) => p.barcode || '—' },
              { key: 'sku', label: 'SKU' },
              { key: 'sellingPrice', label: 'Price', right: true, render: (p) => rupees(p.sellingPrice) },
              { key: 'units', label: 'In stock', right: true, value: (p) => stock.get(p.id)?.units || 0, render: (p) => { const s = stock.get(p.id); return s?.units ? <a href={`#/inventory?product=${p.id}`}>{number(s.units)} in {s.batches} {s.batches === 1 ? 'batch' : 'batches'}</a> : <span className="muted">0</span>; } },
            ]}
          />
        )}
      </Loaded>
      {editing && <ProductDialog product={editing === 'new' ? null : editing} categories={categories} onClose={() => { setEditing(null); setError(null); }} />}
    </>
  );
}
