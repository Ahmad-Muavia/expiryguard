import { useCallback, useMemo, useRef, useState } from 'react';
import { byFefo, discounted, isSellable } from '../../../shared/platform.js';
import BarcodePicker from '../../components/BarcodePicker.jsx';
import { request, useAction, useApi } from '../api.js';
import { parseCsv } from '../../services/stockService.js';
import { DataTable, day, ErrorNote, FormDialog, Loaded, number, PageHead, Picture, rupees, time, units, useSession } from '../ui.jsx';

const FIELDS = { code: /^(bar ?code|sku|code|item)$/, quantity: /^(quantity|qty|units)$/, unitPrice: /^(unit ?)?price$/, soldAt: /^(date|sold at|time|date ?time)$/, reference: /^(receipt|reference|transaction|invoice)( ?(no|number|id))?$/ };

function Till() {
  const { data: batches } = useApi('batches');
  const { data: products } = useApi('products');
  const settings = useApi('settings').data;
  const { run, busy, error, setError } = useAction();
  const [cart, setCart] = useState([]); // { key, productId, batchId, quantity }
  const [search, setSearch] = useState('');
  const [code, setCode] = useState('');
  const [done, setDone] = useState(null);
  const box = useRef(null);

  const shelf = useMemo(() => {
    const map = new Map();
    if (!settings) return map;
    for (const b of batches || []) if (b.shelf > 0 && isSellable(b, settings)) map.set(b.productId, [...(map.get(b.productId) || []), b].sort(byFefo));
    return map;
  }, [batches, settings]);
  const nameOf = (id) => products?.find((p) => p.id === id);
  const add = useCallback((productId) => {
    setDone(null);
    setError(null);
    setSearch('');
    setCart((c) => (c.some((l) => l.productId === productId && !l.batchId) ? c.map((l) => (l.productId === productId && !l.batchId ? { ...l, quantity: Number(l.quantity) + 1 } : l)) : [...c, { key: `${productId}-${Date.now()}`, productId, batchId: '', quantity: 1 }]));
  }, [setError]);
  const lookup = async (value) => {
    const { product } = await request('GET', `lookup?code=${encodeURIComponent(value)}`).catch(() => ({}));
    if (product) { add(product.id); setCode(''); }
    return !!product;
  };

  /** What the server will do: the batches of the line, first expired first out. */
  const plan = (line) => {
    const list = (shelf.get(line.productId) || []).filter((b) => !line.batchId || b.id === Number(line.batchId));
    let left = Number(line.quantity) || 0;
    const parts = [];
    for (const b of list) { if (left <= 0) break; const n = Math.min(left, b.shelf); parts.push({ b, n, price: discounted(b.unitPrice ?? 0, b.discount) }); left -= n; }
    return { parts, short: Math.max(0, left), total: parts.reduce((s, p) => s + p.n * p.price, 0) };
  };
  const plans = cart.map(plan);
  const total = plans.reduce((s, p) => s + p.total, 0);
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  const found = words.length ? (products || []).filter((p) => words.every((w) => `${p.name} ${p.brand} ${p.barcode} ${p.sku}`.toLowerCase().includes(w))).slice(0, 8) : [];
  const update = (key, change) => { setError(null); setCart((c) => c.map((l) => (l.key === key ? { ...l, ...change } : l))); };
  const save = async () => {
    const r = await run('POST', 'sales', { items: cart.map((l) => ({ productId: l.productId, batchId: l.batchId || null, quantity: l.quantity })) });
    if (!r) return;
    setCart([]);
    setDone(r);
    box.current?.querySelector('input')?.focus();
  };

  return (
    <div className="sell-layout">
      <section className="block" ref={box}>
        <h2>Add products</h2>
        <BarcodePicker value={code} onChange={setCode} onLookup={lookup} />
        <input type="search" className="sell-search" placeholder="Or search by name" aria-label="Search a product" value={search} onChange={(e) => setSearch(e.target.value)} />
        {found.length > 0 && <ul className="plain-list">{found.map((p) => {
          const list = shelf.get(p.id) || [];
          const n = list.reduce((s, b) => s + b.shelf, 0);
          return <li key={p.id}><button type="button" className="pick" disabled={!n} onClick={() => add(p.id)}><Picture src={p.image} name={p.name} size={36} /><span><strong>{p.name}</strong><span className="muted small on-own-line">{n ? `${number(n)} on the shelf` : 'None on the shelf for sale'}</span></span><span>{n ? rupees(discounted(list[0].unitPrice ?? 0, list[0].discount)) : ''}</span></button></li>;
        })}</ul>}
        {words.length > 0 && !found.length && <p className="muted">No product has this name.</p>}
      </section>
      <section className="block">
        <h2>This sale</h2>
        {done && <div className="notice notice-ok" role="status">Sale {done.saleId} saved: {rupees(done.total)}. {done.lines.map((l) => `${l.quantity} × ${l.name} from ${l.code}${l.assumed ? ' (assumed)' : ''}`).join(', ')}.</div>}
        {!cart.length ? <p className="muted">Scan or search a product.</p> : cart.map((l, i) => {
          const p = nameOf(l.productId);
          const { parts, short, total: sum } = plans[i];
          return (
            <div key={l.key} className="cart-line">
              <div className="cart-top"><strong>{p?.name}</strong><span>{rupees(sum)}</span></div>
              <div className="stock-units">
                <span className="stepper"><button type="button" aria-label="One less" disabled={l.quantity <= 1} onClick={() => update(l.key, { quantity: Number(l.quantity) - 1 })}>−</button><input type="number" min="1" aria-label="Units" value={l.quantity} onChange={(e) => update(l.key, { quantity: e.target.value })} /><button type="button" aria-label="One more" onClick={() => update(l.key, { quantity: Number(l.quantity) + 1 })}>+</button></span>
                <select aria-label="Batch" value={l.batchId} onChange={(e) => update(l.key, { batchId: e.target.value })}><option value="">Batch not known</option>{(shelf.get(l.productId) || []).map((b) => <option key={b.id} value={b.id}>{b.code}{b.lotNumber && ` ${b.lotNumber}`}, {b.expiryDate ? day(b.expiryDate, b.expiryMonthOnly) : 'no date'} ({b.shelf})</option>)}</select>
                <button type="button" className="btn btn-link btn-sm" onClick={() => setCart((c) => c.filter((x) => x.key !== l.key))}>Remove</button>
              </div>
              {short > 0 ? <div className="error-text">Only {units(Number(l.quantity) - short)} can be sold from the shelf.</div>
                : <div className="muted small">{parts.map((x) => `${x.n} from ${x.b.code} at ${rupees(x.price)}${x.b.discount ? ` (${x.b.discount}% off)` : ''}`).join(', ')}{!l.batchId && '. Assumed: first expired, first out'}</div>}
            </div>
          );
        })}
        <ErrorNote error={error} />
        {cart.length > 0 && <div className="cart-foot"><span>Total <strong>{rupees(total)}</strong></span><button className="btn btn-primary btn-lg" disabled={busy || plans.some((p) => p.short > 0 || !p.parts.length)} onClick={save}>{busy ? 'Saving…' : 'Confirm the sale'}</button></div>}
      </section>
    </div>
  );
}

export default function Sell() {
  const { may } = useSession();
  const sales = useApi('sales');
  const { run, busy, error, setError } = useAction();
  const [back, setBack] = useState(null);
  const [message, setMessage] = useState('');
  const [result, setResult] = useState(null);
  const file = useRef(null);
  const importFile = async (e) => {
    const chosen = e.target.files[0];
    e.target.value = '';
    if (!chosen) return;
    setResult(null);
    const [head = [], ...rows] = parseCsv(await chosen.text());
    const at = Object.fromEntries(Object.entries(FIELDS).map(([k, re]) => [k, head.findIndex((h) => re.test(h.toLowerCase().replace(/[_\s]+/g, ' ')))]));
    if (at.code < 0 || at.quantity < 0) { setError(new Error('The first row needs the columns "Barcode" and "Quantity". "Price", "Date" and "Receipt number" are optional.')); return; }
    const r = await run('POST', 'sales/import', { rows: rows.map((row) => Object.fromEntries(Object.entries(at).filter(([, i]) => i >= 0).map(([k, i]) => [k, row[i] ?? '']))) });
    if (r) setResult(r);
  };
  return (
    <>
      <PageHead title="Sales" note={may('sale.record') ? 'Stock leaves the shelf only through a recorded sale.' : 'Sales recorded at the shelf or imported from the till.'}>
        {may('sale.import') && <><button className="btn btn-secondary" disabled={busy} onClick={() => file.current.click()}>{busy ? 'Importing…' : 'Import till sales (CSV)'}</button><input ref={file} type="file" accept=".csv,text/csv" hidden onChange={importFile} /></>}
      </PageHead>
      {may('sale.record') && <Till />}
      {!back && may('sale.import') && <ErrorNote error={error} />}
      {result && <div className={`notice ${result.errors.length ? 'notice-warn' : 'notice-ok'}`} role="status">{number(result.sales)} sales with {units(result.units)} recorded.{result.errors.length > 0 && <ul>{result.errors.slice(0, 10).map((x) => <li key={x}>{x}</li>)}</ul>}</div>}
      {message && <div className="notice notice-ok" role="status">{message}</div>}
      <h2 className="table-title">Latest sales</h2>
      <Loaded api={sales}>
        {(list) => (
          <DataTable
            rows={list} empty="No sales yet."
            columns={[
              { key: 'soldAt', label: 'Time', render: (s) => time(s.soldAt) }, { key: 'saleId', label: 'Sale' }, { key: 'product', label: 'Product' },
              { key: 'batch', label: 'Batch', render: (s) => <><a href={`#/batches/${s.batchId}`}>{s.batch}</a>{s.assumed && <span className="muted small"> assumed</span>}</> },
              { key: 'quantity', label: 'Units', right: true, render: (s) => <>{number(s.quantity)}{s.returned > 0 && <span className="muted small on-own-line">{s.returned} returned</span>}</> },
              { key: 'unitPrice', label: 'Price', right: true, render: (s) => <>{rupees(s.unitPrice)}{s.unitPrice < s.listPrice && <s className="muted small on-own-line">{rupees(s.listPrice)}</s>}</> },
              { key: 'total', label: 'Total', right: true, value: (s) => (s.quantity - s.returned) * s.unitPrice, render: (s) => rupees((s.quantity - s.returned) * s.unitPrice) }, { key: 'employee', label: 'By' },
              ...(may('sale.record') ? [{ key: 'back', label: '', value: () => '', render: (s) => s.returned < s.quantity && <button type="button" className="btn btn-link btn-sm" onClick={() => { setError(null); setMessage(''); setBack(s); }}>Customer return</button> }] : []),
            ]}
          />
        )}
      </Loaded>
      {back && <FormDialog title={`Return: ${back.product}`} initial={{ quantity: 1, condition: 'GOOD' }} busy={busy} error={error} onClose={() => setBack(null)} submitLabel="Take it back"
        fields={[{ key: 'quantity', label: 'Units', type: 'number', min: 1, max: back.quantity - back.returned }, { key: 'condition', label: 'Condition', type: 'select', options: [['GOOD', 'Good: back on the shelf'], ['DAMAGED', 'Damaged: to quarantine']] }, { key: 'note', label: 'Note', type: 'textarea', optional: true }]}
        onSubmit={async (v) => { const r = await run('POST', `sales/${back.id}/return`, v); if (r) setMessage(`Give ${rupees(r.refund)} back to the customer. The units went to ${r.to === 'SHELF' ? 'the shelf' : 'quarantine'}.`); return r; }} />}
    </>
  );
}
