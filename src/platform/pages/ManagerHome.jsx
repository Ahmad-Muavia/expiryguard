import { useState } from 'react';
import { EXPIRY_LABELS, TASK_LABELS, ZONE_LABELS } from '../../../shared/platform.js';
import { useApi } from '../api.js';
import { Bars, ChartCard, Columns, EXPIRY_COLORS, stepLabel, ZONE_COLORS } from '../charts.jsx';
import { ExpiryBadge, Loaded, localDate, number, PageHead, rupees, Tile } from '../ui.jsx';

const ago = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return localDate(d); };
const RANGES = [['Today', () => [ago(0), ago(0)]], ['7 days', () => [ago(6), ago(0)]], ['30 days', () => [ago(29), ago(0)]], ['60 days', () => [ago(59), ago(0)]], ['12 months', () => [ago(364), ago(0)]]];
const NONE = { categoryId: '', productId: '', batchId: '', supplierId: '', expiryStatus: '', zone: '', taskStatus: '' };
const ZONES = [['warehouse', 'Warehouse'], ['shelf', 'Shelf'], ['quarantined', 'Quarantine']];

export default function ManagerHome() {
  const [range, setRange] = useState(() => RANGES[2][1]());
  const [f, setF] = useState(NONE);
  const [measure, setMeasure] = useState('units');
  const [from, to] = range;
  const api = useApi(from && to ? `analytics?${new URLSearchParams({ from, to, ...Object.fromEntries(Object.entries(f).filter(([, v]) => v)) })}` : null);
  const batches = useApi('batches').data || [];
  const suppliers = useApi('suppliers').data || [];
  const products = [...new Map(batches.filter((b) => !f.categoryId || String(b.categoryId) === f.categoryId).map((b) => [b.productId, b.productName]))].sort((a, b) => a[1].localeCompare(b[1]));
  const categories = [...new Map(batches.map((b) => [b.categoryId, b.category]))].sort((a, b) => a[1].localeCompare(b[1]));
  const set = (key) => (e) => setF((o) => ({ ...o, [key]: e.target.value, ...(key === 'categoryId' ? { productId: '', batchId: '' } : key === 'productId' ? { batchId: '' } : {}) }));
  const filtered = Object.values(f).some(Boolean);
  // Links to the batches behind a figure keep the filters of this page.
  const link = (extra) => `inventory?${new URLSearchParams(Object.entries({ category: f.categoryId, product: f.productId, supplier: f.supplierId, status: f.expiryStatus, zone: f.zone, ...extra }).filter(([, v]) => v !== '' && v !== undefined))}`;
  const Select = (key, label, options) => <select key={key} aria-label={label} value={f[key]} onChange={set(key)}><option value="">{label}</option>{options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>;

  return (
    <>
      <PageHead title="Store overview"><a className="btn btn-secondary" href="#/reports">Reports and export</a></PageHead>
      <div className="filters">
        <div className="segmented" role="group" aria-label="Period">{RANGES.map(([label, make]) => <button key={label} type="button" className={make().join() === range.join() ? 'active' : ''} aria-pressed={make().join() === range.join()} onClick={() => setRange(make())}>{label}</button>)}</div>
        <input type="date" aria-label="From" value={from} max={to} onChange={(e) => setRange([e.target.value, to])} /><span className="muted">to</span><input type="date" aria-label="To" value={to} min={from} max={ago(0)} onChange={(e) => setRange([from, e.target.value])} />
        {Select('categoryId', 'All categories', categories)}{Select('productId', 'All products', products)}
        {f.productId && Select('batchId', 'All batches', batches.filter((b) => String(b.productId) === f.productId).map((b) => [b.id, b.code]))}
        {Select('supplierId', 'All suppliers', suppliers.map((s) => [s.id, s.name]))}{Select('expiryStatus', 'All expiry statuses', Object.entries(EXPIRY_LABELS))}{Select('zone', 'All places', Object.entries(ZONE_LABELS))}{Select('taskStatus', 'All task statuses', Object.entries(TASK_LABELS))}
        {filtered && <button type="button" className="btn btn-link btn-sm" onClick={() => setF(NONE)}>Clear filters</button>}
      </div>
      <Loaded api={api}>
        {(a) => {
          const k = a.kpis;
          const fast = a.products.filter((p) => p.sold > 0).slice(0, 6);
          const slow = a.products.filter((p) => p.stock > 0).sort((x, y) => x.perDay - y.perDay || y.stock - x.stock).slice(0, 6);
          const loss = a.lossOverTime.map((d) => ({ date: d.date, value: Math.max(0, d.writtenOff + d.unrecovered), lines: [['Written off', rupees(d.writtenOff)], ['Not credited by suppliers', rupees(d.unrecovered)]] }));
          const riskByCategory = a.categories.filter((c) => c.estimatedLoss > 0).sort((x, y) => y.estimatedLoss - x.estimatedLoss);
          const maxExpiring = a.expiring;
          return (
            <>
              <h2 className="table-title">Needs a decision</h2>
              <div className="tiles">
                <Tile label="Waiting for approval" value={number(k.approvals)} tone={k.approvals ? 'CRITICAL' : 'SAFE'} to="tasks?view=approval" />
                <Tile label="Estimated expiry loss" value={rupees(k.estimatedLoss)} note={k.uncertainLoss ? `${rupees(k.uncertainLoss)} of it with low confidence` : 'units likely to be left, at cost'} to={link({ status: 'NEAR' })} />
                <Tile label="Critical units" tone="CRITICAL" value={number(k.criticalUnits)} to={link({ status: 'URGENT' })} />
                <Tile label="Expired units" tone="EXPIRED" value={number(k.expiredUnits)} note={`${rupees(k.expiredValue)} at cost, not written off yet`} to={link({ status: 'EXPIRED' })} />
                <Tile label="Open tasks" value={number(k.openTasks)} note={`${number(k.overdueTasks)} overdue, ${number(k.completedTasks)} finished in this period`} to="tasks?view=open" />
              </div>
              <h2 className="table-title">Stock now</h2>
              <div className="tiles">
                <Tile label="Units in stock" value={number(k.units)} to={link()} />
                <Tile label="Purchase value" value={rupees(k.value)} note={k.withoutCost ? `${number(k.withoutCost)} batches have no cost` : ''} to={link()} />
                <Tile label="Warehouse" value={number(k.warehouse)} to={link({ zone: 'WAREHOUSE' })} />
                <Tile label="Shelf" value={number(k.shelf)} to={link({ zone: 'SHELF' })} />
                <Tile label="Near expiry" tone="SOON" value={number(k.nearUnits)} note={`${rupees(k.exposure)} at cost`} to={link({ status: 'NEAR' })} />
              </div>
              <h2 className="table-title">Sales and money, {stepLabel(a.from)} to {stepLabel(a.to)}</h2>
              <div className="tiles">
                <Tile label="Units sold" value={number(k.soldRange)} note={`${number(k.soldToday)} today, ${number(k.soldMonth)} this month`} to="sell" />
                <Tile label="Sales revenue" value={rupees(k.revenue)} note={`${rupees(k.profit)} above cost`} to="sell" />
                <Tile label="Given as discounts" value={rupees(k.discountImpact)} to="reports?type=sales" />
                <Tile label="Written off" value={rupees(k.writtenOff)} to="reports?type=money" />
                <Tile label="Supplier recovery" value={rupees(k.recovered)} note={`${rupees(k.awaitingCredit)} still expected`} to="returns" />
                <Tile label="Actual expiry loss" value={rupees(k.realizedLoss)} note="after supplier credits" to="reports?type=money" />
              </div>

              <div className="chart-grid">
                <ChartCard className="wide" title={a.byMonth ? 'Sales by month' : 'Sales by day'} empty={k.soldRange ? '' : 'No sales in this period.'}
                  tools={<div className="segmented" role="group" aria-label="Measure">{[['units', 'Units'], ['revenue', 'Rs.']].map(([m, l]) => <button key={m} type="button" className={measure === m ? 'active' : ''} aria-pressed={measure === m} onClick={() => setMeasure(m)}>{l}</button>)}</div>}
                  table={{ head: ['Date', 'Units', 'Revenue, Rs.'], rows: a.salesOverTime.map((d) => [stepLabel(d.date), d.units, d.revenue]) }}>
                  <Columns format={measure === 'units' ? (n) => `${number(n)} units` : rupees} data={a.salesOverTime.map((d) => ({ date: d.date, value: d[measure], lines: measure === 'units' ? [['Revenue', rupees(d.revenue)]] : [['Units', number(d.units)]] }))} />
                </ChartCard>
                <ChartCard title="Expiring within" note="Units that can still be sold. Each line includes the one above." table={{ head: ['Within', 'Units', 'Batches', 'At cost, Rs.'], rows: a.expiring.map((e) => [`${e.days} days`, e.units, e.batches, e.cost]) }}>
                  <Bars rows={maxExpiring.map((e) => ({ key: e.days, label: `${e.days} days`, parts: [{ label: 'Units', value: e.units, color: e.days === 7 ? EXPIRY_COLORS.CRITICAL : EXPIRY_COLORS.SOON }], text: `${number(e.units)} · ${rupees(e.cost)}`, to: link({ within: e.days }) }))} />
                </ChartCard>
                <ChartCard title="Stock by expiry status" empty={a.statuses.length ? '' : 'No stock.'} table={{ head: ['Status', 'Units', 'Batches', 'At cost, Rs.'], rows: a.statuses.map((s) => [EXPIRY_LABELS[s.status], s.units, s.batches, s.value]) }}>
                  <Bars rows={Object.keys(EXPIRY_LABELS).map((s) => a.statuses.find((x) => x.status === s)).filter(Boolean).map((s) => ({ key: s.status, label: EXPIRY_LABELS[s.status], badge: <ExpiryBadge status={s.status} />, parts: [{ label: 'Units', value: s.units, color: EXPIRY_COLORS[s.status] }], to: link({ status: s.status }) }))} />
                </ChartCard>
                <ChartCard title="Stock by category" empty={k.units ? '' : 'No stock.'} legend={ZONES.map(([z, l]) => [l, ZONE_COLORS[z]])} table={{ head: ['Category', 'Warehouse', 'Shelf', 'Quarantine', 'At cost, Rs.'], rows: a.categories.map((c) => [c.name, c.warehouse, c.shelf, c.quarantined, c.value]) }}>
                  <Bars rows={a.categories.filter((c) => c.warehouse + c.shelf + c.quarantined > 0).map((c) => ({ key: c.id, label: c.name, parts: ZONES.map(([z, l]) => ({ label: l, value: c[z], color: ZONE_COLORS[z] })), to: link({ category: c.id }) }))} />
                </ChartCard>
                <ChartCard title="Warehouse and shelf" empty={k.units ? '' : 'No stock.'} table={{ head: ['Place', 'Units'], rows: ZONES.map(([z, l]) => [l, k[z]]) }}>
                  <Bars rows={ZONES.map(([z, l]) => ({ key: z, label: l, parts: [{ label: 'Units', value: k[z], color: ZONE_COLORS[z] }], text: `${number(k[z])} (${Math.round((k[z] / Math.max(1, k.warehouse + k.shelf + k.quarantined)) * 100)}%)`, to: link({ zone: { warehouse: 'WAREHOUSE', shelf: 'SHELF', quarantined: 'QUARANTINE' }[z] }) }))} />
                </ChartCard>
                <ChartCard title="Selling fastest" note="Units sold in this period" empty={fast.length ? '' : 'No sales in this period.'} table={{ head: ['Product', 'Sold', 'Per day', 'For sale'], rows: a.products.filter((p) => p.sold).map((p) => [p.name, p.sold, p.perDay, p.stock]) }}>
                  <Bars rows={fast.map((p) => ({ key: p.id, label: p.name, parts: [{ label: 'Sold', value: p.sold, color: 'var(--green)' }], to: link({ product: p.id }) }))} />
                </ChartCard>
                <ChartCard title="Selling slowest" note="Units still for sale, and how many are sold a day" empty={slow.length ? '' : 'No stock.'} table={{ head: ['Product', 'For sale', 'Per day'], rows: slow.map((p) => [p.name, p.stock, p.perDay]) }}>
                  <Bars rows={slow.map((p) => ({ key: p.id, label: p.name, parts: [{ label: 'For sale', value: p.stock, color: '#8b9499' }], text: `${number(p.stock)} · ${p.perDay.toFixed(1)}/day`, to: link({ product: p.id }) }))} />
                </ChartCard>
                <ChartCard title="Estimated expiry loss by category" note="Units likely to be left at expiry, at purchase cost" empty={riskByCategory.length ? '' : 'No loss is expected.'} table={{ head: ['Category', 'Rs.'], rows: riskByCategory.map((c) => [c.name, c.estimatedLoss]) }}>
                  <Bars format={rupees} rows={riskByCategory.map((c) => ({ key: c.id, label: c.name, parts: [{ label: 'Estimated loss', value: c.estimatedLoss, color: EXPIRY_COLORS.CRITICAL }], to: link({ category: c.id, status: 'NEAR' }) }))} />
                </ChartCard>
                <ChartCard title="Actual expiry loss over time" note="Written-off cost and what suppliers did not credit" empty={loss.some((d) => d.value) ? '' : 'No loss in this period.'} table={{ head: ['Date', 'Written off, Rs.', 'Not credited, Rs.'], rows: a.lossOverTime.filter((d) => d.writtenOff || d.unrecovered).map((d) => [stepLabel(d.date), d.writtenOff, d.unrecovered]) }}>
                  <Columns data={loss} format={rupees} color={EXPIRY_COLORS.EXPIRED} height={130} />
                </ChartCard>
                <ChartCard title="Supplier returns" note="Sent in this period" empty={a.returns.some((r) => r.count) ? '' : 'No returns in this period.'} table={{ head: ['Status', 'Returns', 'Units', 'Cost, Rs.', 'Credit, Rs.'], rows: a.returns.map((r) => [{ SENT: 'Waiting for credit', CREDITED: 'Credited', REFUSED: 'Refused' }[r.status], r.count, r.units, r.cost, r.credit]) }}>
                  <Bars format={rupees} rows={[['Cost of returned units', a.returns.reduce((s, r) => s + r.cost, 0), '#8b9499'], ['Credited', a.returns.find((r) => r.status === 'CREDITED').credit, 'var(--green)'], ['Credit expected', a.returns.find((r) => r.status === 'SENT').credit, '#4a8fdb']].map(([label, value, color]) => ({ label, parts: [{ label, value, color }], to: 'returns' }))} />
                </ChartCard>
                <ChartCard title="Tasks finished by employee" empty={a.staff.length ? '' : 'No task was finished in this period.'} legend={[['On time', '#1c7a4d'], ['Late', '#b0622b']]} table={{ head: ['Employee', 'Finished', 'On time'], rows: a.staff.map((s) => [s.name, s.completed, s.onTime]) }}>
                  <Bars rows={a.staff.map((s) => ({ label: s.name, parts: [{ label: 'On time', value: s.onTime, color: '#1c7a4d' }, { label: 'Late', value: s.completed - s.onTime, color: '#b0622b' }], to: 'activity' }))} />
                </ChartCard>
                <ChartCard title="Open and finished actions" empty={a.actions.length ? '' : 'No actions in this period.'} legend={[['Finished', '#1c7a4d'], ['Open', '#4a8fdb']]} table={{ head: ['Action', 'Finished', 'Open'], rows: a.actions.map((x) => [x.label, x.completed, x.open]) }}>
                  <Bars rows={a.actions.map((x) => ({ key: x.action, label: x.label, parts: [{ label: 'Finished', value: x.completed, color: '#1c7a4d' }, { label: 'Open', value: x.open, color: '#4a8fdb' }], to: 'tasks?view=open' }))} />
                </ChartCard>
              </div>
            </>
          );
        }}
      </Loaded>
    </>
  );
}
