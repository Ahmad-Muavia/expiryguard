import { cloneElement, useState } from 'react';
import { ACTION_LABELS, MOVEMENT_LABELS, ZONE_LABELS } from '../../../shared/platform.js';
import DateField from '../../components/DateField.jsx';
import { Modal } from '../../components/common.jsx';
import { useAction, useApi } from '../api.js';
import { day, daysLeft, ErrorNote, ExpiryBadge, Field, FormDialog, Loaded, number, PageHead, rupees, StockTag, TaskTag, time, units, useSession } from '../ui.jsx';

function CorrectDialog({ batch, onClose }) {
  const { run, busy, error } = useAction();
  const suppliers = useApi('suppliers').data || [];
  const month = (date, only) => (date ? (only ? date.slice(0, 7) : date) : '');
  const [v, setV] = useState({
    expiryDate: month(batch.expiryDate, batch.expiryMonthOnly), mfgDate: month(batch.mfgDate, batch.mfgMonthOnly), dateKind: batch.dateKind, noExpiry: batch.dateVerified && !batch.expiryDate, lotNumber: batch.lotNumber,
    unitCost: batch.unitCost ?? '', unitPrice: batch.unitPrice ?? '', supplierName: batch.supplier, warehouseLocation: batch.warehouseLocation, quantity: batch.initial,
  });
  const set = (k) => (x) => setV((o) => ({ ...o, [k]: x }));
  const input = (k) => ({ id: `cb-${k}`, value: v[k], onChange: (e) => set(k)(e.target.value) });
  const save = async (e) => {
    e.preventDefault();
    if (await run('PUT', `batches/${batch.id}`, { ...v, expiryDate: v.noExpiry ? '' : v.expiryDate })) onClose();
  };
  const f = error?.fields || {};
  return (
    <Modal title={batch.dateVerified ? `Correct ${batch.code}` : `Enter the date of ${batch.code}`} onClose={onClose} wide>
      <form className="product-form" onSubmit={save} noValidate>
        {!v.noExpiry && <DateField id="cb-exp" label={v.dateKind === 'BB' ? 'Best before date' : 'Expiry date'} value={v.expiryDate} onChange={set('expiryDate')} error={f.expiryDate} />}
        <label className="checkbox"><input type="checkbox" checked={v.noExpiry} onChange={(e) => set('noExpiry')(e.target.checked)} /> This product has no expiry date</label>
        <DateField id="cb-mfg" label="Manufacturing date" optional value={v.mfgDate} onChange={set('mfgDate')} error={f.mfgDate} />
        <div className="field-grid">
          <Field label="Batch / lot number" id="cb-lotNumber" optional><input type="text" maxLength={40} {...input('lotNumber')} /></Field>
          <Field label="Received units" id="cb-quantity" error={f.quantity} hint={batch.warehouse !== batch.initial ? 'Fixed: units have left the warehouse.' : ''}><input type="number" min="1" disabled={batch.warehouse !== batch.initial} {...input('quantity')} /></Field>
          <Field label="Cost per unit, Rs." id="cb-unitCost" error={f.unitCost}><input type="number" min="0" step="any" {...input('unitCost')} /></Field>
          <Field label="Price per unit, Rs." id="cb-unitPrice" error={f.unitPrice}><input type="number" min="0" step="any" {...input('unitPrice')} /></Field>
          <Field label="Supplier" id="cb-supplierName" optional><input type="text" list="cb-suppliers" {...input('supplierName')} /></Field>
          <Field label="Place in the warehouse" id="cb-warehouseLocation" optional><input type="text" maxLength={40} {...input('warehouseLocation')} /></Field>
        </div>
        <datalist id="cb-suppliers">{suppliers.map((s) => <option key={s.id} value={s.name} />)}</datalist>
        <p className="muted small flush">Every correction is written to the activity log with the old and the new value.</p>
        <ErrorNote error={error} />
        <div className="actions flush"><button type="button" className="btn btn-secondary" onClick={onClose}>Cancel</button><button className="btn btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button></div>
      </form>
    </Modal>
  );
}

const ACTIONS = [['DISCOUNT', 'Discount'], ['RETURN', 'Return to supplier'], ['QUARANTINE', 'Move to quarantine'], ['DISPOSE', 'Dispose of quarantined units'], ['PLACE', 'Place on shelf']];

export default function BatchPage({ param }) {
  const { may } = useSession();
  const api = useApi(`batches/${param}`);
  const lists = useApi('lists').data;
  const { run, busy, error, setError } = useAction();
  const [dialog, setDialog] = useState(null);
  const open = (name) => { setError(null); setDialog(name); };
  const shelves = (lists?.locations || []).filter((l) => l.zone === 'SHELF').map((l) => l.name);

  return (
    <Loaded api={api}>
      {({ batch: b, movements, receipts, tasks, ocrText }) => {
        const send = (path, map = (v) => v) => async (v) => run('POST', path, map(v));
        const dialogs = {
          toShelf: <FormDialog title="Move to the shelf" note={`${units(b.warehouse)} in the warehouse${b.warehouseLocation ? `, ${b.warehouseLocation}` : ''}.`} initial={{ quantity: b.warehouse, location: b.shelfLocation }} submitLabel="Move"
            fields={[{ key: 'quantity', label: 'Units', type: 'number', min: 1, max: b.warehouse }, { key: 'location', label: 'Shelf', list: shelves, maxLength: 40, optional: true }]} onSubmit={send(`batches/${b.id}/move`, (v) => ({ ...v, type: 'TO_SHELF' }))} />,
          toWarehouse: <FormDialog title="Back to the warehouse" note={`${units(b.shelf)} on the shelf.`} initial={{ quantity: b.shelf }} submitLabel="Move" fields={[{ key: 'quantity', label: 'Units', type: 'number', min: 1, max: b.shelf }]} onSubmit={send(`batches/${b.id}/move`, (v) => ({ ...v, type: 'TO_WAREHOUSE' }))} />,
          quarantine: <FormDialog title="Take damaged units out of sale" note="They go to quarantine. Management decides whether they are written off." danger submitLabel="Move to quarantine" initial={{ quantity: 1, from: b.shelf ? 'SHELF' : 'WAREHOUSE' }}
            fields={[{ key: 'quantity', label: 'Units', type: 'number', min: 1 }, { key: 'from', label: 'From', type: 'select', options: [['SHELF', `Shelf (${b.shelf})`], ['WAREHOUSE', `Warehouse (${b.warehouse})`]] }, { key: 'note', label: 'What is wrong?', type: 'textarea' }]} onSubmit={send(`batches/${b.id}/move`, (v) => ({ ...v, type: 'QUARANTINE' }))} />,
          shelf: <FormDialog title="Change the shelf" initial={{ location: b.shelfLocation }} fields={[{ key: 'location', label: 'Shelf', list: shelves, maxLength: 40 }]} onSubmit={send(`batches/${b.id}/shelf`)} />,
          count: <FormDialog title="Stock check" note="Count the units of this batch. A difference goes to management; the stock changes only after their approval." initial={{ zone: b.shelf ? 'SHELF' : 'WAREHOUSE', counted: '' }} submitLabel="Report the count"
            fields={[{ key: 'zone', label: 'Place', type: 'select', options: [['SHELF', 'Shelf'], ['WAREHOUSE', 'Warehouse']] }, { key: 'counted', label: 'Units counted', type: 'number', min: 0 }, { key: 'note', label: 'Note', type: 'textarea', optional: true }]}
            onSubmit={async (v) => { const r = await run('POST', 'issues', { ...v, kind: 'DIFFERENCE', batchId: b.id }); if (r) open({ message: r.matches ? 'The count matches the recorded stock.' : 'The difference was reported to management.' }); return false; }} />,
          problem: <FormDialog title="Report a problem" fields={[{ key: 'note', label: 'What is the problem?', type: 'textarea', max: 500 }]} submitLabel="Send to management" onSubmit={send('issues', (v) => ({ ...v, kind: 'OTHER', batchId: b.id }))} />,
          action: <FormDialog title="Start an action" note="It counts as approved by you and goes to the shelf staff." initial={{ action: 'DISCOUNT', discountPercent: 20, priority: 'MEDIUM', assignedTo: '' }} submitLabel="Create the task"
            fields={[{ key: 'action', label: 'Action', type: 'select', options: ACTIONS }, { key: 'discountPercent', label: 'Discount in percent', type: 'number', min: 1, max: 90, when: (v) => v.action === 'DISCOUNT' }, { key: 'quantity', label: 'Units', type: 'number', min: 1, optional: true, hint: 'Empty: all units it can apply to.', when: (v) => v.action !== 'DISCOUNT' },
              { key: 'reason', label: 'Reason', type: 'textarea' }, { key: 'priority', label: 'Priority', type: 'select', options: [['HIGH', 'High'], ['MEDIUM', 'Medium'], ['LOW', 'Low']] }, { key: 'assignedTo', label: 'Assigned to', type: 'select', options: [['', 'Any shelf staff'], ...(lists?.staff || []).map((s) => [s.id, s.name])] }]}
            onSubmit={send('tasks', (v) => ({ ...v, batchId: b.id }))} />,
        };
        const shown = typeof dialog === 'string' && dialogs[dialog];
        const sellable = b.warehouse + b.shelf;
        return (
          <>
            <p className="crumbs"><a href="#/inventory">Inventory</a> › <a href={`#/inventory?product=${b.productId}&show=all`}>{b.productName}</a> › {b.code}</p>
            <PageHead title={`${b.productName}, ${b.code}`} note={[b.brand, b.category, b.barcode || b.sku].filter(Boolean).join(' · ')}>
              {may('batch.correct') && <button className={`btn ${b.dateVerified ? 'btn-secondary' : 'btn-primary'}`} onClick={() => open('correct')}>{b.dateVerified ? 'Correct' : 'Enter the date'}</button>}
              {may('stock.move') && b.warehouse > 0 && <button className="btn btn-primary" onClick={() => open('toShelf')}>To the shelf</button>}
              {may('stock.move') && b.shelf > 0 && <button className="btn btn-secondary" onClick={() => open('toWarehouse')}>To the warehouse</button>}
              {may('task.manage') && b.remaining > 0 && <button className="btn btn-primary" onClick={() => open('action')}>Start an action</button>}
            </PageHead>
            {dialog?.message && <div className="notice notice-ok" role="status">{dialog.message}</div>}

            <div className="tiles">
              <div className="tile"><span className="strip-label"><ExpiryBadge status={b.expiryStatus} /></span><span className="strip-value">{daysLeft(b)}</span><span className="muted small">{b.expiryDate ? `${b.dateKind === 'BB' ? 'Best before' : 'Expires'} ${day(b.expiryDate, b.expiryMonthOnly)}` : b.dateVerified ? 'This product has no date' : 'Date not checked yet'}</span></div>
              <div className="tile"><span className="strip-label">Warehouse</span><span className="strip-value">{number(b.warehouse)}</span><span className="muted small">{b.warehouseLocation || 'No place entered'}</span></div>
              <div className="tile"><span className="strip-label">Shelf</span><span className="strip-value">{number(b.shelf)}</span><span className="muted small">{b.shelfLocation || (b.shelf ? 'No shelf entered' : '')} {may('stock.move') && b.shelf > 0 && <button type="button" className="btn-plain" onClick={() => open('shelf')}>Change</button>}</span></div>
              <div className="tile"><span className="strip-label">Quarantine</span><span className="strip-value">{number(b.quarantined)}</span><span className="muted small">Not for sale</span></div>
              <div className="tile"><span className="strip-label">Sold</span><span className="strip-value">{number(b.sold)}</span><span className="muted small">of {number(b.initial)} received</span></div>
            </div>

            <div className="two-col batch-cols">
              <section className="block">
                <h2>Recommendation</h2>
                {b.advice ? (
                  <>
                    <p className="advice-title">{ACTION_LABELS[b.advice.action]} {b.advice.confidence === 'LOW' && sellable > 0 && <span className="tag tag-warn">Low confidence</span>}</p>
                    <p>{b.advice.reason}</p>
                    {sellable > 0 && b.daysLeft !== null && <dl className="facts"><div><dt>Sold a day</dt><dd>{b.advice.perDay.toFixed(1)}</dd></div><div><dt>Will sell in time</dt><dd>{number(b.advice.expected)}</dd></div><div><dt>May be left</dt><dd>{number(b.advice.unsold)}{may('cost.view') && b.unitCost !== null && b.advice.unsold > 0 && <span className="muted small on-own-line">{rupees(b.advice.unsold * b.unitCost)} at cost</span>}</dd></div></dl>}
                  </>
                ) : <p className="muted">{b.remaining ? 'Not checked yet.' : 'Nothing is left of this batch.'}</p>}
                {(may('stock.move') || may('issue.report')) && b.remaining > 0 && (
                  <div className="actions left">
                    <button className="btn btn-secondary btn-sm" onClick={() => open('count')}>Count the stock</button>
                    {may('stock.move') && sellable > 0 && <button className="btn btn-secondary btn-sm" onClick={() => open('quarantine')}>Damaged units</button>}
                    <button className="btn btn-secondary btn-sm" onClick={() => open('problem')}>Report a problem</button>
                  </div>
                )}
              </section>
              <section className="block">
                <h2>Details</h2>
                <dl className="details-grid batch-details">
                  <dt>Stock status</dt><dd><StockTag status={b.stockStatus} /></dd>
                  <dt>Lot number</dt><dd>{b.lotNumber || '—'}</dd>
                  <dt>Manufactured</dt><dd>{day(b.mfgDate, b.mfgMonthOnly)}</dd>
                  <dt>Received</dt><dd>{day(b.receivedDate)}</dd>
                  <dt>Supplier</dt><dd>{b.supplier || '—'}</dd>
                  {may('cost.view') && <><dt>Cost per unit</dt><dd>{rupees(b.unitCost)}</dd></>}
                  <dt>Price per unit</dt><dd>{rupees(b.unitPrice)}{b.discount ? <span className="tag tag-warn"> {b.discount}% off: {rupees(Math.round(b.unitPrice * (100 - b.discount)) / 100)}</span> : ''}</dd>
                </dl>
              </section>
            </div>

            {tasks.length > 0 && (
              <section className="block block-list"><div className="list-tools"><h2>Tasks</h2></div>
                <table className="table"><thead><tr><th>Action</th><th>Status</th><th>Reason</th><th>Created</th><th>Done</th></tr></thead>
                  <tbody>{tasks.map((t) => <tr key={t.id}><td data-label="Action">{may('task.view') ? <a className="link-cell" href={`#/tasks/${t.id}`}>{ACTION_LABELS[t.action]}</a> : ACTION_LABELS[t.action]}{t.discountPercent && ` ${t.discountPercent}%`}</td><td data-label="Status"><TaskTag task={t} /></td><td className="small">{t.reason}</td><td data-label="Created">{time(t.createdAt)}</td><td data-label="Done">{t.completedBy ? `${t.completedBy}, ${time(t.completedAt)}` : '—'}</td></tr>)}</tbody></table>
              </section>
            )}
            <section className="block block-list"><div className="list-tools"><h2>Stock movements</h2><span className="list-count muted small">Never changed or deleted</span></div>
              <table className="table"><thead><tr><th>Time</th><th>Movement</th><th className="right">Units</th><th>From</th><th>To</th><th>Employee</th><th>Note</th></tr></thead>
                <tbody>{movements.map((m) => <tr key={m.id}><td data-label="Time">{time(m.at)}</td><td data-label="Movement">{MOVEMENT_LABELS[m.type]}</td><td className="right" data-label="Units">{number(m.quantity)}</td><td data-label="From">{ZONE_LABELS[m.fromZone] || '—'}</td><td data-label="To">{ZONE_LABELS[m.toZone] || '—'}</td><td data-label="Employee">{m.employee}</td><td className="small muted">{m.notes}</td></tr>)}</tbody></table>
            </section>
            <section className="block block-list"><div className="list-tools"><h2>Deliveries</h2></div>
              <table className="table"><thead><tr><th>Received</th><th className="right">Units</th><th className="right">Cartons</th>{may('cost.view') && <th className="right">Unit cost</th>}<th>Supplier</th><th>Employee</th></tr></thead>
                <tbody>{receipts.map((r) => <tr key={r.id}><td data-label="Received">{day(r.receivedDate)}</td><td className="right" data-label="Units">{number(r.quantity)}</td><td className="right" data-label="Cartons">{r.cartons ? `${r.cartons} × ${r.unitsPerCarton ?? '?'}` : '—'}</td>{may('cost.view') && <td className="right" data-label="Unit cost">{rupees(r.unitCost)}</td>}<td data-label="Supplier">{r.supplier || '—'}</td><td data-label="Employee">{r.employee}</td></tr>)}</tbody></table>
            </section>
            {ocrText && <details className="scan-settings"><summary>Text read from the pack</summary><pre className="ocr-text">{ocrText}</pre></details>}

            {dialog === 'correct' && <CorrectDialog batch={b} onClose={() => setDialog(null)} />}
            {shown && cloneElement(shown, { busy, error, onClose: () => setDialog(null) })}
          </>
        );
      }}
    </Loaded>
  );
}
