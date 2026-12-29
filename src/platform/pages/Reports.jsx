import { useState } from 'react';
import { ACTION_LABELS, EXPIRY_LABELS, MOVEMENT_LABELS, STOCK_LABELS, TASK_LABELS, ZONE_LABELS } from '../../../shared/platform.js';
import { useApi } from '../api.js';
import { exportCsv, exportXlsx } from '../export.js';
import { DataTable, Loaded, localDate, PageHead } from '../ui.jsx';

const ago = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return localDate(d); };
const within = (value, { from, to }) => value && value.slice(0, 10) >= from && value.slice(0, 10) <= to;
const show = (v) => (v ? v.replace('T', ' ').slice(0, 16) : '');
const NUMBER = 1; // third value of a column: right-aligned number

/** path(range), and the rows as arrays under the columns [title, value(row), NUMBER?] */
const REPORTS = {
  stock: { label: 'Stock on hand', path: () => 'batches', rows: (d) => d.filter((b) => b.remaining > 0), columns: [
    ['Product', (b) => b.productName], ['Brand', (b) => b.brand], ['Category', (b) => b.category], ['Barcode', (b) => b.barcode], ['Batch', (b) => b.code], ['Lot', (b) => b.lotNumber], ['Supplier', (b) => b.supplier], ['Received', (b) => b.receivedDate], ['Expiry', (b) => b.expiryDate || ''], ['Days left', (b) => b.daysLeft, NUMBER],
    ['Expiry status', (b) => EXPIRY_LABELS[b.expiryStatus]], ['Stock status', (b) => STOCK_LABELS[b.stockStatus]], ['Warehouse', (b) => b.warehouse, NUMBER], ['Shelf', (b) => b.shelf, NUMBER], ['Quarantine', (b) => b.quarantined, NUMBER], ['Total', (b) => b.remaining, NUMBER], ['Unit cost', (b) => b.unitCost, NUMBER], ['Value at cost', (b) => (b.unitCost === null ? null : b.remaining * b.unitCost), NUMBER]] },
  expiry: { label: 'Expiry risk', path: () => 'batches', rows: (d) => d.filter((b) => b.remaining > 0 && ['SOON', 'CRITICAL', 'TODAY', 'EXPIRED', 'UNKNOWN'].includes(b.expiryStatus)).sort((a, b) => (a.daysLeft ?? 1e6) - (b.daysLeft ?? 1e6)), columns: [
    ['Product', (b) => b.productName], ['Category', (b) => b.category], ['Batch', (b) => b.code], ['Expiry', (b) => b.expiryDate || ''], ['Days left', (b) => b.daysLeft, NUMBER], ['Expiry status', (b) => EXPIRY_LABELS[b.expiryStatus]], ['Units', (b) => b.remaining, NUMBER], ['Sold per day', (b) => b.advice?.perDay ?? null, NUMBER], ['Likely left', (b) => b.advice?.unsold ?? null, NUMBER],
    ['Estimated loss', (b) => (b.expiryStatus === 'EXPIRED' ? b.remaining : b.advice?.unsold || 0) * (b.unitCost || 0), NUMBER], ['Confidence', (b) => b.advice?.confidence || ''], ['Recommended', (b) => ACTION_LABELS[b.advice?.action] || ''], ['Reason', (b) => b.advice?.reason || '']] },
  sales: { label: 'Sales', dated: true, path: (r) => `sales?from=${r.from}&to=${r.to}`, rows: (d) => d, columns: [
    ['Time', (s) => show(s.soldAt)], ['Sale', (s) => s.saleId, NUMBER], ['Till receipt', (s) => s.reference], ['Product', (s) => s.product], ['Batch', (s) => s.batch], ['Batch assumed', (s) => (s.assumed ? 'yes' : 'no')], ['Units', (s) => s.quantity, NUMBER], ['Returned', (s) => s.returned, NUMBER], ['List price', (s) => s.listPrice, NUMBER], ['Price', (s) => s.unitPrice, NUMBER],
    ['Revenue', (s) => (s.quantity - s.returned) * s.unitPrice, NUMBER], ['Discount', (s) => Math.max(0, s.listPrice - s.unitPrice) * (s.quantity - s.returned), NUMBER], ['Employee', (s) => s.employee]] },
  movements: { label: 'Stock movements', dated: true, path: (r) => `movements?from=${r.from}&to=${r.to}`, rows: (d) => d, columns: [
    ['Time', (m) => show(m.at)], ['Movement', (m) => MOVEMENT_LABELS[m.type]], ['Product', (m) => m.product], ['Batch', (m) => m.batch], ['From', (m) => ZONE_LABELS[m.fromZone] || ''], ['To', (m) => ZONE_LABELS[m.toZone] || ''], ['Units', (m) => m.quantity, NUMBER], ['Employee', (m) => m.employee], ['Task', (m) => m.taskId, NUMBER], ['Sale', (m) => m.saleId, NUMBER], ['Note', (m) => m.notes]] },
  money: { label: 'Losses and recovery', dated: true, path: (r) => `analytics?from=${r.from}&to=${r.to}`, rows: ({ kpis: k }) => [
    ['Sales revenue', k.revenue, 'Sold units at the price paid'], ['Above purchase cost', k.profit, 'Revenue minus the cost of the sold units'], ['Given as discounts', k.discountImpact, 'List price minus price paid'], ['Written off', k.writtenOff, 'Cost of disposed units'], ['Cost of settled supplier returns', k.returnCost, 'Cost of units sent back, after the supplier answered'],
    ['Supplier recovery', k.recovered, 'Credits received'], ['Actual expiry loss', k.realizedLoss, 'Written off + settled returns − credits'], ['Stock differences', k.stockDifference, 'Missing units at cost, accepted at stock checks'], ['Now: near-expiry stock at cost', k.exposure, 'Not a loss yet'], ['Now: estimated expiry loss', k.estimatedLoss, 'Units likely to be left at expiry, at cost'],
    ['Now: expired stock not written off', k.expiredValue, 'At cost'], ['Now: supplier credit expected', k.awaitingCredit, 'Not counted as recovered']].map((r, i) => ({ id: i, r })), columns: [['Figure', (x) => x.r[0]], ['Rs.', (x) => x.r[1], NUMBER], ['Meaning', (x) => x.r[2]]] },
  tasks: { label: 'Tasks and approvals', dated: true, path: () => 'tasks', rows: (d, r) => d.filter((t) => within(t.createdAt, r)), columns: [
    ['Task', (t) => t.id, NUMBER], ['Action', (t) => ACTION_LABELS[t.action]], ['Product', (t) => t.product], ['Batch', (t) => t.batch], ['Units', (t) => t.quantity, NUMBER], ['Done', (t) => t.done, NUMBER], ['Discount %', (t) => t.discountPercent, NUMBER], ['Status', (t) => TASK_LABELS[t.overdue ? 'OVERDUE' : t.status]], ['Created', (t) => show(t.createdAt)], ['Due', (t) => show(t.dueAt)],
    ['Decided by', (t) => t.decidedBy], ['Finished by', (t) => t.completedBy], ['Finished', (t) => show(t.completedAt)], ['Reason', (t) => t.reason]] },
  returns: { label: 'Supplier returns', dated: true, path: () => 'returns', rows: (d, r) => d.filter((x) => within(x.sentAt, r)), columns: [
    ['Sent', (r) => show(r.sentAt)], ['Supplier', (r) => r.supplier], ['Product', (r) => r.product], ['Batch', (r) => r.batch], ['Units', (r) => r.quantity, NUMBER], ['Cost', (r) => r.cost, NUMBER], ['Expected', (r) => r.expected, NUMBER], ['Credited', (r) => r.credit, NUMBER], ['Status', (r) => ({ SENT: 'Waiting for credit', CREDITED: 'Credited', REFUSED: 'Refused' })[r.status]], ['Credit note', (r) => r.reference]] },
};

export default function Reports({ query, navigate }) {
  const type = REPORTS[query.type] ? query.type : 'stock';
  const report = REPORTS[type];
  const [range, setRange] = useState({ from: ago(29), to: ago(0) });
  const api = useApi(range.from && range.to ? report.path(range) : null);
  const name = `expiryguard-${type}-${report.dated ? `${range.from}-to-${range.to}` : localDate()}`;
  const save = (write, rows) => write(name, report.label, report.columns.map(([title]) => title), rows.map((r) => report.columns.map(([, get]) => get(r))));
  return (
    <>
      <PageHead title="Reports" />
      <div className="filters">
        <select aria-label="Report" value={type} onChange={(e) => navigate(`reports?type=${e.target.value}`)}>{Object.entries(REPORTS).map(([k, r]) => <option key={k} value={k}>{r.label}</option>)}</select>
        {report.dated ? <><input type="date" aria-label="From" value={range.from} max={range.to} onChange={(e) => setRange({ ...range, from: e.target.value })} /><span className="muted">to</span><input type="date" aria-label="To" value={range.to} min={range.from} max={ago(0)} onChange={(e) => setRange({ ...range, to: e.target.value })} /></> : <span className="muted">As of now</span>}
      </div>
      <div key={type}>
        <Loaded api={api}>
          {(data) => {
            // The answer of the previous report may still be here for a moment.
            const fits = type === 'money' ? !!data.kpis : Array.isArray(data);
            const rows = fits ? report.rows(data, range) : [];
            return (
              <DataTable
                rows={rows} rowKey={(r) => r.id} empty="No records in this period."
                tools={<><button type="button" className="btn btn-secondary btn-sm" disabled={!rows.length} onClick={() => save(exportXlsx, rows)}>Export to Excel</button><button type="button" className="btn btn-secondary btn-sm" disabled={!rows.length} onClick={() => save(exportCsv, rows)}>Export to CSV</button></>}
                columns={report.columns.map(([title, get, isNumber]) => ({ key: title, label: title, right: !!isNumber, value: get, render: (r) => { const v = get(r); return v === null || v === undefined || v === '' ? '—' : isNumber ? Number(v).toLocaleString('en-US', { maximumFractionDigits: 2 }) : <span className={title === 'Reason' ? 'small' : ''}>{v}</span>; } }))}
              />
            );
          }}
        </Loaded>
      </div>
    </>
  );
}
