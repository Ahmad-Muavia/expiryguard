import { useCallback, useEffect, useMemo, useState } from 'react';
import Home from './pages/Home.jsx';
import Scan from './pages/Scan.jsx';
import Products from './pages/Products.jsx';
import Alerts from './pages/Alerts.jsx';
import { loadProducts } from './services/storageService.js';
import { getAlerts } from './services/reminderService.js';
import { runReminderCheck } from './services/notificationService.js';

const PAGES = [
  { key: 'home', label: 'Dashboard' },
  { key: 'scan', label: 'Scan Product' },
  { key: 'products', label: 'My Products' },
  { key: 'alerts', label: 'Expiry Alerts' },
];

// Simple hash router: #/scan, #/products, #/products/<id>, #/alerts
function readHash() {
  const [, page = 'home', param = null] = window.location.hash.replace(/^#/, '').split('/');
  return { page: PAGES.some((p) => p.key === page) ? page : 'home', param };
}

export default function App() {
  const [route, setRoute] = useState(readHash);
  const [products, setProducts] = useState(loadProducts);

  useEffect(() => {
    const onHash = () => setRoute(readHash());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const navigate = useCallback((page, param) => {
    window.location.hash = `/${page}${param ? `/${param}` : ''}`;
  }, []);

  const refresh = useCallback(() => setProducts(loadProducts()), []);

  // Reminder check when the app opens (and whenever products change);
  // notifications are de-duplicated per browser session.
  useEffect(() => {
    runReminderCheck(products);
  }, [products]);

  const alertCount = useMemo(() => getAlerts(products).length, [products]);

  let page;
  switch (route.page) {
    case 'scan':
      page = <Scan onSaved={refresh} navigate={navigate} />;
      break;
    case 'products':
      page = <Products products={products} onChanged={refresh} navigate={navigate} focusId={route.param} />;
      break;
    case 'alerts':
      page = <Alerts products={products} />;
      break;
    default:
      page = <Home products={products} navigate={navigate} />;
  }

  return (
    <div className="app">
      <header className="topbar">
        <a className="brand" href="#/">
          <span className="brand-logo">EG</span>
          <span>ExpiryGuard</span>
        </a>
        <nav className="nav">
          {PAGES.map((p) => (
            <a key={p.key} href={`#/${p.key === 'home' ? '' : p.key}`} className={route.page === p.key ? 'active' : ''}>
              {p.label}
              {p.key === 'alerts' && alertCount > 0 && <span className="nav-count">{alertCount}</span>}
            </a>
          ))}
        </nav>
      </header>
      {/* key forces Scan to remount (and the camera to stop) when leaving the page */}
      <main className="container" key={route.page}>
        {page}
      </main>
      <footer className="footer">ExpiryGuard prototype · data is stored only in this browser (localStorage)</footer>
    </div>
  );
}
