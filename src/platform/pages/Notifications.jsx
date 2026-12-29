import { useState } from 'react';
import { useAction, useApi } from '../api.js';
import { Loaded, PageHead, time } from '../ui.jsx';

export default function Notifications({ navigate }) {
  const api = useApi('notifications');
  const { run, busy } = useAction();
  const [only, setOnly] = useState(false);
  const open = async (n) => { if (!n.read) await run('POST', 'notifications/read', { id: n.id }); navigate(n.link); };
  return (
    <>
      <PageHead title="Notifications"><label className="checkbox"><input type="checkbox" checked={only} onChange={(e) => setOnly(e.target.checked)} /> Unread only</label><button className="btn btn-secondary" disabled={busy || !api.data?.some((n) => !n.read)} onClick={() => run('POST', 'notifications/read')}>Mark all as read</button></PageHead>
      <Loaded api={api}>
        {(all) => {
          const list = only ? all.filter((n) => !n.read) : all;
          return list.length ? (
            <ul className="notes">{list.map((n) => (
              <li key={n.id} className={n.read ? '' : 'unread'}>
                <button type="button" className="note-main" onClick={() => open(n)}><strong>{n.title}</strong><span>{n.body}</span><span className="muted small">{time(n.at)}</span></button>
                <button type="button" className="btn btn-link btn-sm" onClick={() => run('POST', 'notifications/read', { id: n.id, unread: n.read })}>{n.read ? 'Mark as unread' : 'Mark as read'}</button>
              </li>
            ))}</ul>
          ) : <div className="block empty muted">{only ? 'Everything is read.' : 'No notifications yet.'}</div>;
        }}
      </Loaded>
    </>
  );
}
