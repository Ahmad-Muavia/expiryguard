import { useState } from 'react';
import { ACTION_LABELS, OPEN_TASKS } from '../../../shared/platform.js';
import { Modal } from '../../components/common.jsx';
import { useAction, useApi } from '../api.js';
import { DataTable, ErrorNote, Field, FormDialog, Loaded, number, PageHead, rupees, TaskTag, time, units, useSession } from '../ui.jsx';

const ORDER = { HIGH: 0, MEDIUM: 1, LOW: 2 };
export const byUrgency = (a, b) => b.overdue - a.overdue || ORDER[a.priority] - ORDER[b.priority] || a.dueAt.localeCompare(b.dueAt);
const WHAT = {
  PLACE: (t) => `Put ${units(t.quantity - t.done)} on the shelf`, ROTATE: (t) => `Put ${units(t.quantity - t.done)} at the front of the shelf`, DISCOUNT: (t) => `Label ${units(t.quantity)}: ${t.discountPercent}% off`,
  RETURN: (t) => `Send ${units(t.quantity)} back to the supplier`, QUARANTINE: (t) => `Take ${units(t.quantity)} out of sale`, DISPOSE: (t) => `Dispose of ${units(t.quantity)}`,
};
const DO = { PLACE: 'Placed', ROTATE: 'Placed', DISCOUNT: 'Labels are on', RETURN: 'Sent back', QUARANTINE: 'Moved to quarantine', DISPOSE: 'Disposed of' };

/** What shelf staff do to finish a task. */
export function CompleteDialog({ task, onClose }) {
  const { run, busy, error } = useAction();
  const lists = useApi('lists').data;
  const batch = useApi(`batches/${task.batchId}`).data?.batch;
  const floor = ['PLACE', 'ROTATE'].includes(task.action);
  const open = task.quantity - task.done;
  const [quantity, setQuantity] = useState(String(open));
  const [location, setLocation] = useState('');
  const [note, setNote] = useState('');
  const [finish, setFinish] = useState(true);
  const partial = floor && Number(quantity) < open;
  const save = async (e) => {
    e.preventDefault();
    if (await run('POST', `tasks/${task.id}/complete`, { ...(floor || ['RETURN', 'DISPOSE'].includes(task.action) ? { quantity } : {}), ...(floor ? { location: location || batch?.shelfLocation || '' } : {}), finish, note })) onClose();
  };
  return (
    <Modal title={WHAT[task.action](task)} onClose={onClose}>
      <form className="product-form" onSubmit={save} noValidate>
        <p className="flush"><strong>{task.product}</strong>, batch {task.batch}{batch && <span className="muted on-own-line">{batch.warehouse} in the warehouse{batch.warehouseLocation && ` (${batch.warehouseLocation})`}, {batch.shelf} on the shelf{batch.shelfLocation && ` (${batch.shelfLocation})`}</span>}</p>
        {task.action === 'DISCOUNT' && batch?.unitPrice && <p className="price-label">New price <strong>{rupees(Math.round(batch.unitPrice * (100 - task.discountPercent)) / 100)}</strong> <s>{rupees(batch.unitPrice)}</s></p>}
        {(floor || ['RETURN', 'DISPOSE'].includes(task.action)) && <Field label="Units" id="td-quantity"><input id="td-quantity" type="number" min="1" max={open} value={quantity} autoFocus onChange={(e) => setQuantity(e.target.value)} /></Field>}
        {floor && <Field label="Shelf" id="td-location" optional><input id="td-location" type="text" maxLength={40} list="td-shelves" placeholder={batch?.shelfLocation || 'e.g. Aisle 2, bay 1'} value={location} onChange={(e) => setLocation(e.target.value)} /><datalist id="td-shelves">{(lists?.locations || []).filter((l) => l.zone === 'SHELF').map((l) => <option key={l.id} value={l.name} />)}</datalist></Field>}
        {partial && <label className="checkbox"><input type="checkbox" checked={finish} onChange={(e) => setFinish(e.target.checked)} /> The task is finished; the other {number(open - Number(quantity))} stay in the warehouse</label>}
        <Field label="Note" id="td-note" optional><input id="td-note" type="text" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        <ErrorNote error={error} />
        <div className="actions flush"><button type="button" className="btn btn-secondary" onClick={onClose}>Cancel</button><button className="btn btn-primary btn-lg" disabled={busy}>{busy ? 'Saving…' : DO[task.action]}</button></div>
      </form>
    </Modal>
  );
}

function DecideDialog({ task, approve, onClose }) {
  const { run, busy, error } = useAction();
  const batch = useApi(`batches/${task.batchId}`).data?.batch;
  const facts = batch && [
    ['Stock at cost', rupees((batch.warehouse + batch.shelf + batch.quarantined) * (batch.unitCost || 0))], ['Units that may be left', number(batch.advice?.unsold || 0)], ['Estimated loss without action', rupees((batch.advice?.unsold || 0) * (batch.unitCost || 0))],
  ];
  const fields = [
    ...(approve && task.action === 'DISCOUNT' ? [{ key: 'discountPercent', label: 'Discount in percent', type: 'number', min: 1, max: 90 }] : []),
    ...(approve && task.action !== 'DISCOUNT' ? [{ key: 'quantity', label: 'Units', type: 'number', min: 1 }] : []),
    { key: 'note', label: approve ? 'Note' : 'Reason', type: 'textarea', optional: approve },
  ];
  return (
    <FormDialog
      title={`${approve ? 'Approve' : 'Reject'}: ${ACTION_LABELS[task.action].toLowerCase()}, ${task.product}`} fields={fields} initial={{ discountPercent: task.discountPercent, quantity: task.quantity, note: '' }}
      note={approve && facts ? facts.map(([k, v]) => `${k}: ${v}`).join(' · ') : null} submitLabel={approve ? 'Approve' : 'Reject'} danger={!approve} busy={busy} error={error} onClose={onClose}
      onSubmit={(v) => run('POST', `tasks/${task.id}/decide`, { decision: approve ? 'APPROVED' : 'REJECTED', note: v.note, ...(approve && task.action === 'DISCOUNT' ? { discountPercent: v.discountPercent } : approve ? { quantity: v.quantity } : {}) })}
    />
  );
}

/** One open task as a card with its next step. */
export function TaskCard({ task: t, highlight }) {
  const { user, may } = useSession();
  const lists = useApi(may('task.manage') ? 'lists' : null).data;
  const { run, busy, error } = useAction();
  const [dialog, setDialog] = useState(null);
  const others = t.assignedTo && t.assignedTo !== user.id;
  return (
    <article className={`task-card prio-${t.priority} ${highlight ? 'is-open' : ''}`} id={`task-${t.id}`}>
      <div className="task-main">
        <div className="task-top"><strong>{WHAT[t.action](t)}</strong> <TaskTag task={t} /></div>
        <a className="link-cell" href={`#/batches/${t.batchId}`}>{t.product} <span className="muted">{t.batch}</span></a>
        <p className="flush">{t.reason}</p>
        {t.decision && <p className="flush muted small">{t.decision === 'APPROVED' ? 'Approved' : 'Rejected'} by {t.decidedBy}{t.decisionNote && `: ${t.decisionNote}`}</p>}
        <p className="flush muted small">Due {time(t.dueAt)} · {t.assignee ? `assigned to ${t.assignee}` : 'any shelf staff'}{t.done > 0 && ` · ${t.done} of ${t.quantity} done`}</p>
        <ErrorNote error={error} />
      </div>
      <div className="task-actions">
        {may('task.work') && t.status !== 'AWAITING_APPROVAL' && !others && <>
          <button className="btn btn-primary" onClick={() => setDialog('complete')}>{DO[t.action]}…</button>
          {t.status !== 'IN_PROGRESS' && <button className="btn btn-secondary" disabled={busy} onClick={() => run('POST', `tasks/${t.id}/start`)}>I will do it</button>}
        </>}
        {may('task.manage') && t.status === 'AWAITING_APPROVAL' && <><button className="btn btn-primary" onClick={() => setDialog('approve')}>Approve…</button><button className="btn btn-secondary" onClick={() => setDialog('reject')}>Reject…</button></>}
        {may('task.manage') && t.status !== 'AWAITING_APPROVAL' && <>
          <select aria-label="Assigned to" value={t.assignedTo || ''} disabled={busy} onChange={(e) => run('POST', `tasks/${t.id}/assign`, { userId: e.target.value })}><option value="">Any shelf staff</option>{(lists?.staff || []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
          <button className="btn btn-link btn-sm" onClick={() => setDialog('cancel')}>Cancel the task</button>
        </>}
      </div>
      {dialog === 'complete' && <CompleteDialog task={t} onClose={() => setDialog(null)} />}
      {(dialog === 'approve' || dialog === 'reject') && <DecideDialog task={t} approve={dialog === 'approve'} onClose={() => setDialog(null)} />}
      {dialog === 'cancel' && <FormDialog title="Cancel this task" fields={[{ key: 'note', label: 'Reason', type: 'textarea' }]} submitLabel="Cancel the task" danger busy={busy} error={error} onClose={() => setDialog(null)} onSubmit={(v) => run('POST', `tasks/${t.id}/cancel`, v)} />}
    </article>
  );
}

export default function Tasks({ param, query, navigate }) {
  const { may, user } = useSession();
  const api = useApi('tasks');
  const manager = may('task.manage');
  const view = query.view || (manager ? 'approval' : 'open');
  return (
    <>
      <PageHead title={manager ? 'Approvals and tasks' : 'Tasks'} />
      <Loaded api={api}>
        {(all) => {
          const open = all.filter((t) => OPEN_TASKS.includes(t.status)).sort(byUrgency);
          const one = param && all.find((t) => String(t.id) === param);
          const views = {
            ...(manager ? { approval: ['Waiting for you', open.filter((t) => t.status === 'AWAITING_APPROVAL')] } : {}),
            open: [manager ? 'With the shelf staff' : 'To do', open.filter((t) => t.status !== 'AWAITING_APPROVAL')],
            ...(manager ? {} : { mine: ['Mine', open.filter((t) => t.assignedTo === user.id && t.status !== 'AWAITING_APPROVAL')], approval: ['Waiting for approval', open.filter((t) => t.status === 'AWAITING_APPROVAL')] }),
            history: ['Finished', all.filter((t) => !OPEN_TASKS.includes(t.status))],
          };
          const list = views[view]?.[1] || [];
          return (
            <>
              {one && <section className="block"><h2>Task {one.id}</h2>{OPEN_TASKS.includes(one.status) ? <TaskCard task={one} /> : <p><TaskTag task={one} /> {WHAT[one.action](one)}: <a href={`#/batches/${one.batchId}`}>{one.product} {one.batch}</a>. {one.completedBy ? `Done by ${one.completedBy}, ${time(one.completedAt)}.` : one.decidedBy ? `Rejected by ${one.decidedBy}: ${one.decisionNote}` : one.notes}</p>}</section>}
              <div className="tabs" role="tablist">
                {Object.entries(views).map(([key, [label, items]]) => <button key={key} type="button" role="tab" aria-selected={view === key} onClick={() => navigate(`tasks?view=${key}`)}>{label} <span className="muted">{number(items.length)}</span></button>)}
              </div>
              {view === 'history' ? (
                <DataTable
                  rows={list} onRow={(t) => navigate('batches', t.batchId)} empty="Nothing is finished yet."
                  columns={[
                    { key: 'action', label: 'Action', value: (t) => ACTION_LABELS[t.action] }, { key: 'product', label: 'Product', value: (t) => `${t.product} ${t.batch}`, render: (t) => <><a className="link-cell" href={`#/batches/${t.batchId}`}>{t.product}</a> <span className="muted">{t.batch}</span></> },
                    { key: 'done', label: 'Units', right: true, render: (t) => number(t.done || t.quantity) }, { key: 'status', label: 'Status', render: (t) => <TaskTag task={t} /> },
                    { key: 'completedBy', label: 'By', render: (t) => t.completedBy || t.decidedBy || 'ExpiryGuard' }, { key: 'completedAt', label: 'When', value: (t) => t.completedAt || t.decidedAt, render: (t) => time(t.completedAt || t.decidedAt) },
                    { key: 'notes', label: 'Note', render: (t) => <span className="small">{t.notes || t.decisionNote || '—'}</span> },
                  ]}
                />
              ) : list.length ? <div className="task-list">{list.map((t) => <TaskCard key={t.id} task={t} highlight={String(t.id) === param} />)}</div>
                : <div className="block empty muted">{view === 'approval' && manager ? 'Nothing is waiting for your approval.' : 'Nothing to do here.'}</div>}
            </>
          );
        }}
      </Loaded>
    </>
  );
}
