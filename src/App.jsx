import { useCallback, useEffect, useMemo, useState } from 'react';
import Home from './pages/Home.jsx';
import Scan from './pages/Scan.jsx';
import Products from './pages/Products.jsx';
import Alerts from './pages/Alerts.jsx';
import Actions from './pages/Actions.jsx';
import Analysis from './pages/Analysis.jsx';
import { loadProducts, localProductsToImport, importLocalProducts, dismissImport } from './services/storageService.js';
import { isSqlServerActive } from './services/sqlServerClient.js';
import { isOnlineDemo } from './services/sampleData.js';
import { getAlerts } from './services/reminderService.js';
import { runReminderCheck } from './services/notificationService.js';

const PAGES = [
  { key: 'home', label: 'Dashboard' },
  { key: 'scan', label: 'Scan Product' },
  { key: 'products', label: 'My Products' },
  { key: 'actions', label: 'Action Center' },
  { key: 'analysis', label: 'Category Analysis' },
  { key: 'alerts', label: 'Expiry Alerts' },
];

// Simple hash router: #/scan, #/products, #/products/<id>, #/alerts
function readHash() {
  const [, page = 'home', param = null] = window.location.hash.replace(/^#/, '').split('/');
  return { page: PAGES.some((p) => p.key === page) ? page : 'home', param };
}

export default function App() {
  // Fixed before the first render (main.jsx).
  const sqlServer = isSqlServerActive();
  const [route, setRoute] = useState(readHash);
  const [products, setProducts] = useState([]);
  const [loading, setLoading] = useState(true); // until the first answer, "no products" is not known
  const [loadError, setLoadError] = useState('');
  const [importCount, setImportCount] = useState(0);
  const [importMsg, setImportMsg] = useState('');
  const [importing, setImporting] = useState(false);

  const refresh = useCallback(async () => {
    try {
      setProducts(await loadProducts());
      setLoadError('');
    } catch (err) {
      setLoadError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    setImportCount(localProductsToImport().length);
    refresh();
  }, [refresh]);

  useEffect(() => {
    const onHash = () => setRoute(readHash());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const navigate = useCallback((page, param) => {
    window.location.hash = `/${page}${param ? `/${param}` : ''}`;
  }, []);

  // Reminder check when the app opens (and whenever products change);
  // notifications are de-duplicated per browser session.
  useEffect(() => {
    runReminderCheck(products);
  }, [products]);

  const alertCount = useMemo(() => getAlerts(products).length, [products]);

  const runImport = async () => {
    setImporting(true);
    try {
      const n = await importLocalProducts();
      setImportCount(0);
      setImportMsg(`${n} product${n === 1 ? '' : 's'} copied to SQL Server. The copy in this browser is kept as a backup.`);
      await refresh();
    } catch (err) {
      setImportMsg('');
      setLoadError(err.message);
    } finally {
      setImporting(false);
    }
  };

  let page;
  switch (route.page) {
    case 'scan':
      page = <Scan products={products} onSaved={refresh} navigate={navigate} />;
      break;
    case 'products':
      page = <Products products={products} onChanged={refresh} navigate={navigate} focusId={route.param} />;
      break;
    case 'actions':
      page = <Actions products={products} onChanged={refresh} navigate={navigate} />;
      break;
    case 'analysis':
      page = <Analysis products={products} navigate={navigate} />;
      break;
    case 'alerts':
      page = <Alerts products={products} />;
      break;
    default:
      page = <Home products={products} onChanged={refresh} navigate={navigate} />;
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
        {loadError && (
          <div className="notice notice-error">
            {loadError} <button className="btn btn-link btn-sm" onClick={refresh}>Try again</button>
          </div>
        )}
        {importCount > 0 && (
          <div className="notice notice-warn import-offer">
            {importCount} product{importCount === 1 ? ' is' : 's are'} saved in this browser from before. Copy{' '}
            {importCount === 1 ? 'it' : 'them'} to SQL Server?{' '}
            <button className="btn btn-primary btn-sm" disabled={importing} onClick={runImport}>
              {importing ? 'Copying…' : 'Copy to SQL Server'}
            </button>{' '}
            <button className="btn btn-link btn-sm" onClick={() => { dismissImport(); setImportCount(0); }}>Not now</button>
          </div>
        )}
        {importMsg && <div className="notice notice-ok">{importMsg}</div>}
        {loading ? <p className="muted">Loading…</p> : loadError && !products.length ? null : page}
      </main>
      <footer className="footer">
        ExpiryGuard prototype ·{' '}
        {sqlServer ? 'data is saved in SQL Server on this computer' : `${isOnlineDemo() ? 'online demo with sample stock, ' : ''}data is stored only in this browser (localStorage)`}
      </footer>
    </div>
  );
}
