import { useCallback, useMemo, useRef, useState } from 'react';
import { ConfirmDialog } from './common.jsx';
import ExpiryTimeline from './ExpiryTimeline.jsx';
import StockPanel from './StockPanel.jsx';
import { withExpiryInfo } from '../services/reminderService.js';
import { recordAction } from '../services/storageService.js';
import { formatDate } from '../utils/dateUtils.js';
import { quantityOf } from '../utils/stock.js';
import { analyze, formatMoney, recommend, sortRows, stockCost, toCsv } from '../services/inventoryAnalytics.js';

const PAGE = 15;
const NO_FILTER = { category: null, range: null, search: '', noCost: false };
const COLUMNS = [
  { key: 'name', label: 'Product' },
  { key: 'batch', label: 'Batch' },
  { key: 'category', label: 'Category' },
  { key: 'expiry', label: 'Expires' },
  { key: 'quantity', label: 'Units', right: true },
  { key: 'cost', label: 'Stock cost', right: true },
];

const number = (n) => n.toLocaleString('en-US');
const batches = (n) => `${number(n)} ${n === 1 ? 'batch' : 'batches'}`;
const units = (n) => `${number(n)} ${n === 1 ? 'unit' : 'units'}`;

function timeLeft(days) {
  if (days === null) return 'No date';
  if (days === 0) return 'Today';
  if (days === 1) return 'Tomorrow';
  if (days === -1) return 'Yesterday';
  return days < 0 ? `${number(-days)} days ago` : `In ${number(days)} days`;
}

function download(name, text) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** The stock on hand by expiry date. Every number and bar filters the list; a row opens the batch. */
export default function Dashboard({ products, onChanged, navigate }) {
  const [filter, setFilterState] = useState(NO_FILTER);
  const [unitView, setUnitView] = useState(false);
  const [sort, setSort] = useState({ key: 'expiry', descending: false });
  const [page, setPage] = useState(0);
  const [openId, setOpenId] = useState(null);
  const [picked, setPicked] = useState(() => new Set());
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null); // { ok, text }
  const opener = useRef(null);

  const a = useMemo(() => analyze(products, filter), [products, filter]);
  const rows = useMemo(() => sortRows(a.rows, sort.key, sort.descending), [a, sort]);
  const opened = useMemo(() => withExpiryInfo(products.filter((p) => p.id === openId))[0], [products, openId]);

  const closePanel = useCallback(() => {
    setOpenId(null);
    opener.current?.focus?.({ preventScroll: true });
  }, []);

  if (!products.length) {
    return (
      <div className="card empty">
        <h1>No stock yet</h1>
        <p>Scan your first product to see what is about to expire.</p>
        <div className="actions center">
          <button className="btn btn-primary" onClick={() => navigate('scan')}>Scan a product</button>
        </div>
      </div>
    );
  }

  const setFilter = (change) => { setFilterState((f) => ({ ...f, ...change })); setPage(0); setPicked(new Set()); };
  const measure = a.hasCost && !unitView ? 'cost' : 'units';
  const show = (n) => (measure === 'cost' ? formatMoney(n) : units(n));

  const pages = Math.max(1, Math.ceil(rows.length / PAGE));
  const current = Math.min(page, pages - 1); // the list can get shorter after a sale
  const visible = rows.slice(current * PAGE, (current + 1) * PAGE);
  const chosen = rows.filter((p) => picked.has(p.id));
  const allPicked = visible.length > 0 && visible.every((p) => picked.has(p.id));
  const index = rows.findIndex((p) => p.id === openId);

  const toggle = (list, on) => setPicked((old) => {
    const next = new Set(old);
    for (const p of list) if (on) next.add(p.id); else next.delete(p.id);
    return next;
  });
  const open = (p) => { opener.current = document.getElementById(`open-${p.id}`); setOpenId(p.id); };
  const step = (by) => {
    const next = index + by;
    setPage(Math.floor(next / PAGE));
    setOpenId(rows[next].id);
  };
  const exportRows = (list) => download(`expiry-report-${new Date().toLocaleDateString('en-CA')}.csv`, toCsv(list));

  const removePicked = async () => {
    setBusy(true);
    let done = 0;
    try {
      for (const p of chosen) {
        await recordAction(p.id, { type: 'removed', quantity: quantityOf(p) });
        done++;
      }
      setMessage({ ok: true, text: `${batches(done)} recorded as removed.` });
    } catch (err) {
      setMessage({ ok: false, text: `${done} of ${batches(chosen.length)} recorded as removed, then: ${err.message}` });
    }
    setPicked(new Set());
    setConfirming(false);
    setBusy(false);
    await onChanged();
  };

  const chips = [
    filter.range && { text: filter.range.label, clear: { range: null } },
    filter.category && { text: filter.category, clear: { category: null } },
    filter.noCost && { text: 'No unit cost', clear: { noCost: false } },
    filter.search.trim() && { text: `“${filter.search.trim()}”`, clear: { search: '' } },
  ].filter(Boolean);
  const maxCategory = Math.max(...a.categories.map((c) => c.all[measure]), 1);
  const markedLabel = filter.range ? filter.range.label : 'Expired or due within 30 days';

  return (
    <div className="dashboard">
      <div className="page-head">
        <div>
          <h1>Stock expiry</h1>
          <p className="muted flush">
            {new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}.{' '}
            {batches(a.stock.batches)}, {units(a.stock.units)}{a.hasCost && `, ${formatMoney(a.stock.cost)}`} on hand.
          </p>
        </div>
        <div className="head-tools">
          {a.hasCost && (
            <div className="segmented" role="group" aria-label="Show amounts as">
              <button type="button" aria-pressed={!unitView} className={unitView ? '' : 'active'} onClick={() => setUnitView(false)}>Cost</button>
              <button type="button" aria-pressed={unitView} className={unitView ? 'active' : ''} onClick={() => setUnitView(true)}>Units</button>
            </div>
          )}
          <button className="btn btn-primary" onClick={() => navigate('scan')}>Scan product</button>
        </div>
      </div>

      <section className="strip" aria-label="Stock by time to expiry">
        {a.buckets.filter((b) => b.key !== 'nodate' || b.batches > 0 || filter.range?.key === 'nodate').map((b) => (
          <button key={b.key} type="button" aria-pressed={filter.range?.key === b.key} onClick={() => setFilter({ range: filter.range?.key === b.key ? null : b })}>
            <span className={`strip-label bucket-${b.key}`}><i className="dot" />{b.label}</span>
            <span className="strip-value">{measure === 'cost' ? formatMoney(b.cost) : number(b.units)}</span>
            <span className="muted small">{batches(b.batches)}{measure === 'cost' && `, ${units(b.units)}`}</span>
          </button>
        ))}
      </section>

      <div className="charts">
        <ExpiryTimeline rows={a.scope} measure={measure} range={filter.range} onRange={(range) => setFilter({ range })} />

        <section className="block">
          <div className="block-head"><h2>By category</h2></div>
          <p className="legend small">
            <span><i className="key key-marked" />{markedLabel}</span>
            <span><i className="key key-rest" />Other stock</span>
          </p>
          {a.categories.length === 0 && <p className="muted">No stock matches.</p>}
          <div className="cats">
            {a.categories.map((c) => {
              const all = c.all[measure];
              const marked = c.marked[measure];
              return (
                <button
                  key={c.name} type="button" aria-pressed={filter.category === c.name} className={filter.category && filter.category !== c.name ? 'dim' : ''}
                  title={`${c.name}: ${show(marked)} of ${show(all)}`}
                  onClick={() => setFilter({ category: filter.category === c.name ? null : c.name })}
                >
                  <span className="cat-name">{c.name}</span>
                  <span className="cat-bar">
                    <i className="key-marked" style={{ width: `${(marked / maxCategory) * 100}%` }} />
                    <i className="key-rest" style={{ width: `${((all - marked) / maxCategory) * 100}%` }} />
                  </span>
                  <span className="cat-value">
                    {all ? <>{number(Math.round(marked))}<span className="muted"> / {number(Math.round(all))}</span></> : <span className="muted">No unit cost</span>}
                  </span>
                </button>
              );
            })}
          </div>
        </section>
      </div>

      <section className="block block-list" aria-label="Stock list">
        <div className="list-tools">
          <input type="search" placeholder="Search name, batch or barcode" aria-label="Search stock" value={filter.search} onChange={(e) => setFilter({ search: e.target.value })} />
          {chips.map((c) => (
            <button key={c.text} type="button" className="filter-chip" aria-label={`Remove filter ${c.text}`} onClick={() => setFilter(c.clear)}>{c.text}<span aria-hidden="true">×</span></button>
          ))}
          {chips.length > 1 && <button type="button" className="btn btn-link btn-sm" onClick={() => setFilter(NO_FILTER)}>Clear all</button>}
          <span className="list-count muted small">{batches(rows.length)}</span>
          <button className="btn btn-secondary btn-sm" disabled={!rows.length} onClick={() => exportRows(rows)}>Export CSV</button>
        </div>

        {message && (
          <div className={`notice ${message.ok ? 'notice-ok' : 'notice-error'} list-message`} role="status">
            {message.text} <button className="btn btn-link btn-sm" onClick={() => setMessage(null)}>Dismiss</button>
          </div>
        )}
        {chosen.length > 0 && (
          <div className="bulk" role="status">
            <strong>{batches(chosen.length)} selected</strong>
            <span>{units(chosen.reduce((s, p) => s + quantityOf(p), 0))}{a.hasCost && `, ${formatMoney(chosen.reduce((s, p) => s + (stockCost(p) || 0), 0))}`}</span>
            <button className="btn btn-secondary btn-sm" onClick={() => exportRows(chosen)}>Export selected</button>
            <button className="btn btn-secondary btn-sm" onClick={() => setConfirming(true)}>Remove from stock</button>
            <button className="btn btn-link btn-sm" onClick={() => setPicked(new Set())}>Clear selection</button>
          </div>
        )}

        {rows.length === 0 ? (
          <p className="empty muted">No stock matches these filters.</p>
        ) : (
          <table className="table stock-table">
            <thead>
              <tr>
                <th className="pick"><input type="checkbox" aria-label="Select all on this page" checked={allPicked} onChange={(e) => toggle(visible, e.target.checked)} /></th>
                {COLUMNS.filter((c) => c.key !== 'cost' || a.hasCost).map((c) => (
                  <th key={c.key} className={`col-${c.key} ${c.right ? 'right' : ''}`} aria-sort={sort.key === c.key ? (sort.descending ? 'descending' : 'ascending') : 'none'}>
                    <button type="button" onClick={() => { setSort({ key: c.key, descending: sort.key === c.key && !sort.descending }); setPage(0); }}>
                      {c.label}<span className="sort-mark" aria-hidden="true">{sort.key === c.key ? (sort.descending ? '▾' : '▴') : ''}</span>
                    </button>
                  </th>
                ))}
                <th className="col-next">Suggested action</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((p) => (
                <tr key={p.id} className={p.id === openId ? 'is-open' : ''} onClick={() => open(p)}>
                  <td className="pick" onClick={(e) => e.stopPropagation()}>
                    <input type="checkbox" aria-label={`Select ${p.name} ${p.batchNo || ''}`} checked={picked.has(p.id)} onChange={(e) => toggle([p], e.target.checked)} />
                  </td>
                  <td className="col-name"><button type="button" id={`open-${p.id}`} className="link-cell">{p.name}</button></td>
                  <td className="col-batch">{p.batchNo || '—'}</td>
                  <td className="col-category">{p.category || '—'}</td>
                  <td className="col-expiry">
                    <span className={`when state-${p.info.status}`}><i className="dot" />{timeLeft(p.info.daysRemaining)}</span>
                    {p.info.daysRemaining !== null && <span className="muted date">{formatDate(p.expiryDate || p.bestBeforeDate)}</span>}
                  </td>
                  <td className="col-quantity right">{number(quantityOf(p))}</td>
                  {a.hasCost && <td className="col-cost right">{stockCost(p) === null ? '—' : formatMoney(stockCost(p))}</td>}
                  <td className="col-next">{recommend(p.info)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        <div className="list-foot">
          {a.hasCost && a.missingCost > 0 && !filter.noCost ? (
            <span className="muted small">
              Costs leave out {batches(a.missingCost)} with no unit cost. <button type="button" className="btn btn-link btn-sm" onClick={() => setFilter({ ...NO_FILTER, noCost: true })}>Show them</button>
            </span>
          ) : <span />}
          {pages > 1 && (
            <span className="pager">
              <span className="muted small">{current * PAGE + 1} to {Math.min(rows.length, (current + 1) * PAGE)} of {rows.length}</span>
              <button type="button" aria-label="Previous page" disabled={current === 0} onClick={() => setPage(current - 1)}>‹</button>
              <button type="button" aria-label="Next page" disabled={current === pages - 1} onClick={() => setPage(current + 1)}>›</button>
            </span>
          )}
        </div>
      </section>

      {opened && (
        <StockPanel
          product={opened} products={products} onOpen={setOpenId} position={index >= 0 ? { index, count: rows.length } : null} onStep={step}
          onClose={closePanel} onChanged={onChanged} onOpenRecord={() => navigate('products', opened.id)}
        />
      )}
      {confirming && (
        <ConfirmDialog
          title="Remove from stock?"
          message={`Record all units of ${batches(chosen.length)} as removed (expired or damaged). Their stock becomes 0; the products and their history are kept.`}
          confirmLabel={busy ? 'Saving…' : 'Remove from stock'} danger busy={busy}
          onConfirm={removePicked} onCancel={() => { if (!busy) setConfirming(false); }}
        />
      )}
    </div>
  );
}
