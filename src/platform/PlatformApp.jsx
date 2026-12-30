// The platform: sign-in, navigation by role, and the pages.
import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { getSession, markSignedIn, markSignedOut, request, usePulse, whenSignedOut } from './api.js';
import { can } from '../../shared/platform.js';
import { Session } from './ui.jsx';
import SignIn, { FirstPassword } from './pages/SignIn.jsx';
import './platform.css';

const page = (load) => lazy(load);
const PAGES = {
  receive: page(() => import('./pages/Receive.jsx')),
  inventory: page(() => import('./pages/Inventory.jsx')),
  batches: page(() => import('./pages/BatchPage.jsx')),
  products: page(() => import('./pages/ProductsPage.jsx')),
  suppliers: page(() => import('./pages/Suppliers.jsx')),
  tasks: page(() => import('./pages/Tasks.jsx')),
  sell: page(() => import('./pages/Sell.jsx')),
  plan: page(() => import('./pages/Plan.jsx')),
  returns: page(() => import('./pages/Returns.jsx')),
  issues: page(() => import('./pages/Issues.jsx')),
  reports: page(() => import('./pages/Reports.jsx')),
  activity: page(() => import('./pages/Activity.jsx')),
  staff: page(() => import('./pages/Staff.jsx')),
  settings: page(() => import('./pages/Settings.jsx')),
  notifications: page(() => import('./pages/Notifications.jsx')),
  profile: page(() => import('./pages/Profile.jsx')),
};
const HOMES = {
  OPERATOR: page(() => import('./pages/OperatorHome.jsx')),
  SHELF: page(() => import('./pages/ShelfHome.jsx')),
  MANAGEMENT: page(() => import('./pages/ManagerHome.jsx')),
};

// [page, label, permission or null], in groups
const MENU = {
  OPERATOR: [['', [['home', 'Dashboard'], ['receive', 'Receive stock'], ['inventory', 'Inventory'], ['products', 'Products'], ['suppliers', 'Suppliers']]]],
  SHELF: [['', [['home', 'Today'], ['tasks', 'Tasks'], ['sell', 'Sales'], ['inventory', 'Stock']]]],
  MANAGEMENT: [
    ['', [['home', 'Dashboard'], ['tasks', 'Approvals and tasks'], ['reports', 'Reports']]],
    ['Stock', [['inventory', 'Inventory'], ['plan', 'Category analysis'], ['products', 'Products'], ['issues', 'Stock checks']]],
    ['Suppliers', [['suppliers', 'Suppliers'], ['returns', 'Supplier returns']]],
    ['Store', [['activity', 'Activity'], ['staff', 'Employees'], ['settings', 'Settings']]],
  ],
};
const EXTRA = ['batches', 'notifications', 'profile'];
const AUTH_PAGES = ['signup', 'login']; // for visitors; somebody signed in sees the dashboard there
const NEEDS = { receive: 'stock.receive', sell: 'sale.view', tasks: 'task.view', plan: 'reports.view', returns: 'return.view', issues: 'issue.resolve', reports: 'reports.view', activity: 'activity.view', staff: 'users.manage', settings: 'settings.manage' };

/** '#/inventory?status=SOON' -> { page, param, query } */
function readHash() {
  const [path, search = ''] = window.location.hash.replace(/^#\/?/, '').split('?');
  const [name = '', param = null] = path.split('/');
  return { page: name || 'home', param, query: Object.fromEntries(new URLSearchParams(search)) };
}

export default function PlatformApp({ initial }) {
  const [session, setSession] = useState(initial);
  const [route, setRoute] = useState(readHash);
  const [menuOpen, setMenuOpen] = useState(false);
  const { user } = session;
  const isAuthPage = AUTH_PAGES.includes(route.page);

  useEffect(() => {
    const onHash = () => { setRoute(readHash()); setMenuOpen(false); window.scrollTo(0, 0); };
    window.addEventListener('hashchange', onHash);
    whenSignedOut(() => { markSignedOut(); setSession((s) => (s.user ? { ...s, user: null, ended: true } : s)); });
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  const unread = usePulse(!!user && !user.mustChangePassword);
  const navigate = useCallback((to, param) => { window.location.hash = `/${to}${param ? `/${param}` : ''}`; }, []);
  const reloadSession = useCallback(async () => { const s = await getSession(); if (s) setSession(s); }, []);
  const value = useMemo(() => ({ user, navigate, reloadSession }), [user, navigate, reloadSession]);

  if (!user) return <SignIn session={session} page={isAuthPage ? route.page : route.page === 'home' && !session.ended ? 'signup' : 'login'} navigate={navigate} onSignedIn={(u) => { markSignedIn(); setSession({ ...session, user: u, ended: false, needsSetup: false }); window.location.hash = '/'; }} />;
  if (user.mustChangePassword) return <FirstPassword user={user} onDone={reloadSession} />;

  const signOut = async () => {
    await request('POST', 'logout').catch(() => {});
    markSignedOut();
    navigate('login');
    setSession({ ...session, user: null, ended: false });
    reloadSession();
  };
  const groups = MENU[user.role];
  const pageName = isAuthPage ? 'home' : route.page;
  const allowed = pageName === 'home' || EXTRA.includes(route.page) || (PAGES[route.page] && (!NEEDS[route.page] || can(user.role, NEEDS[route.page])));
  const Page = pageName === 'home' ? HOMES[user.role] : PAGES[route.page];
  const current = pageName === 'batches' ? 'inventory' : pageName;

  return (
    <Session.Provider value={value}>
      <div className={`shell ${menuOpen ? 'menu-open' : ''}`}>
        <header className="bar">
          <button type="button" className="menu-button" aria-label="Menu" aria-expanded={menuOpen} onClick={() => setMenuOpen(!menuOpen)}>☰</button>
          <a className="brand" href="#/"><span className="brand-logo">EG</span><span>ExpiryGuard</span></a>
          <a className="bar-bell" href="#/notifications" aria-label={`Notifications, ${unread} unread`}>Alerts{unread > 0 && <span className="nav-count">{unread > 99 ? '99+' : unread}</span>}</a>
        </header>
        <aside className="side">
          <a className="brand side-brand" href="#/"><span className="brand-logo">EG</span><span>ExpiryGuard</span></a>
          <div className="side-store">{user.demo ? <><span className="demo-mark">DEMO</span> invented data</> : user.roleName}</div>
          <nav aria-label="Pages">
            {groups.map(([title, items]) => (
              <div key={title} className="side-group">
                {title && <div className="side-title">{title}</div>}
                {items.map(([key, label]) => <a key={key} href={key === 'home' ? '#/' : `#/${key}`} aria-current={current === key ? 'page' : undefined}>{label}</a>)}
              </div>
            ))}
            <div className="side-group">
              <a href="#/notifications" aria-current={current === 'notifications' ? 'page' : undefined}>Notifications{unread > 0 && <span className="nav-count">{unread > 99 ? '99+' : unread}</span>}</a>
            </div>
          </nav>
          <div className="side-user">
            <a href="#/profile" aria-current={current === 'profile' ? 'page' : undefined}><strong>{user.fullName}</strong><span>{user.roleName}</span></a>
            <button type="button" onClick={signOut}>Sign out</button>
          </div>
        </aside>
        {menuOpen && <button type="button" className="shade" aria-label="Close the menu" onClick={() => setMenuOpen(false)} />}
        <main className="content" key={`${pageName}/${route.param || ''}`}>
          <Suspense fallback={<p className="muted">Loading…</p>}>
            {allowed ? <Page param={route.param} query={route.query} navigate={navigate} /> : <div className="empty"><h1>Page not found</h1><p className="muted">It does not exist, or your role may not open it.</p><a className="btn btn-secondary" href="#/">To the dashboard</a></div>}
          </Suspense>
        </main>
      </div>
    </Session.Provider>
  );
}
