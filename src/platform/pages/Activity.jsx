import { useEffect, useState } from 'react';
import { ROLES } from '../../../shared/platform.js';
import { request, useApi } from '../api.js';
import { DataTable, Loaded, PageHead, time } from '../ui.jsx';

const LINKS = { batch: 'batches', task: 'tasks' };

export default function Activity() {
  const [userId, setUserId] = useState('');
  const users = useApi('users').data || [];
  const api = useApi(`activity${userId ? `?userId=${userId}` : ''}`);
  const [older, setOlder] = useState([]);
  useEffect(() => setOlder([]), [userId]);
  return (
    <>
      <PageHead title="Activity" note="Who did what. Entries cannot be changed or deleted." />
      <Loaded api={api}>
        {(newest) => {
          const list = [...newest, ...older.filter((o) => !newest.some((n) => n.id === o.id))];
          const more = async () => setOlder([...older, ...(await request('GET', `activity?before=${list.at(-1).id}${userId ? `&userId=${userId}` : ''}`).catch(() => []))]);
          return (
            <>
              <DataTable
                rows={list} pageSize={50} empty="No activity yet."
                tools={<select aria-label="Employee" value={userId} onChange={(e) => setUserId(e.target.value)}><option value="">All employees</option>{users.map((u) => <option key={u.id} value={u.id}>{u.fullName}</option>)}</select>}
                columns={[
                  { key: 'at', label: 'Time', render: (a) => <span className="nowrap">{time(a.at)}</span> }, { key: 'employee', label: 'Employee', render: (a) => <>{a.employee}<span className="muted small on-own-line">{ROLES[a.role] || 'automatic'}</span></> },
                  { key: 'action', label: 'Action', value: (a) => a.action.replace('.', ' ') }, { key: 'detail', label: 'Details', render: (a) => (LINKS[a.entity] && a.entityId ? <a className="plain-link" href={`#/${LINKS[a.entity]}/${a.entityId}`}>{a.detail}</a> : a.detail) },
                ]}
              />
              {newest.length === 200 && <p className="center"><button className="btn btn-secondary" onClick={more}>Load older entries</button></p>}
            </>
          );
        }}
      </Loaded>
    </>
  );
}
