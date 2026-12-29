import { NEAR_EXPIRY, OPEN_TASKS } from '../../../shared/platform.js';
import { useApi } from '../api.js';
import { day, daysLeft, ExpiryBadge, Loaded, localDate, number, PageHead, Tile, useSession } from '../ui.jsx';
import { byUrgency, TaskCard } from './Tasks.jsx';

export default function ShelfHome() {
  const { user } = useSession();
  const tasks = useApi('tasks');
  const batches = useApi('batches');
  const stock = batches.data || [];
  const sum = (f, zone) => stock.filter(f).reduce((s, b) => s + (zone ? b[zone] : b.warehouse + b.shelf), 0);
  const near = stock.filter((b) => b.warehouse + b.shelf > 0 && NEAR_EXPIRY.concat('EXPIRED').includes(b.expiryStatus)).sort((a, b) => a.daysLeft - b.daysLeft);
  const today = localDate();
  return (
    <>
      <PageHead title={`Hello, ${user.fullName.split(' ')[0]}`}><a className="btn btn-primary btn-lg" href="#/sell">Record a sale</a></PageHead>
      <Loaded api={tasks}>
        {(all) => {
          const open = all.filter((t) => OPEN_TASKS.includes(t.status) && t.status !== 'AWAITING_APPROVAL').sort(byUrgency);
          const count = (action) => open.filter((t) => action.includes(t.action)).length;
          return (
            <>
              <div className="tiles">
                <Tile label="Tasks to do" value={number(open.length)} note={`${open.filter((t) => t.assignedTo === user.id).length} assigned to you, ${open.filter((t) => t.overdue).length} overdue`} to="tasks" />
                <Tile label="Waiting for the shelf" value={number(count(['PLACE']))} note="placement tasks" to="tasks" />
                <Tile label="In the warehouse" value={number(sum(() => true, 'warehouse'))} to="inventory?zone=WAREHOUSE" />
                <Tile label="On the shelf" value={number(sum(() => true, 'shelf'))} to="inventory?zone=SHELF" />
                <Tile label="Expiring soon" tone="SOON" value={number(sum((b) => b.expiryStatus === 'SOON'))} to="inventory?status=SOON" />
                <Tile label="Critical" tone="CRITICAL" value={number(sum((b) => ['CRITICAL', 'TODAY'].includes(b.expiryStatus)))} to="inventory?status=URGENT" />
                <Tile label="Expired, still for sale" tone="EXPIRED" value={number(sum((b) => b.expiryStatus === 'EXPIRED'))} to="inventory?status=EXPIRED" />
                <Tile label="Finished today" value={number(all.filter((t) => t.status === 'COMPLETED' && t.completedAt?.slice(0, 10) === today).length)} to="tasks?view=history" />
              </div>
              <h2 className="table-title">Do these first</h2>
              {open.length ? <div className="task-list">{open.slice(0, 5).map((t) => <TaskCard key={t.id} task={t} />)}</div> : <div className="block empty muted">Everything is done.</div>}
              {open.length > 5 && <p><a className="btn btn-secondary" href="#/tasks">All {open.length} tasks</a></p>}
            </>
          );
        }}
      </Loaded>
      <section className="block">
        <h2>Next to expire</h2>
        {near.length ? <ul className="plain-list">{near.slice(0, 10).map((b) => (
          <li key={b.id}><a className="link-cell" href={`#/batches/${b.id}`}>{b.productName} <span className="muted">{b.code}{b.shelfLocation && `, ${b.shelfLocation}`}</span></a>
            <span className="right-part">{b.discount ? <span className="tag tag-warn">{b.discount}% off</span> : null}<ExpiryBadge status={b.expiryStatus} /><span className="nowrap">{day(b.expiryDate, b.expiryMonthOnly)} · {daysLeft(b)}</span></span></li>
        ))}</ul> : <p className="muted">Nothing expires soon.</p>}
      </section>
    </>
  );
}
