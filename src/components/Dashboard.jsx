import { useMemo } from 'react';
import AlertPanel from './AlertPanel.jsx';
import ProductCard from './ProductCard.jsx';
import { withExpiryInfo, getAlerts } from '../services/reminderService.js';
import { STATUS } from '../utils/dateUtils.js';

export default function Dashboard({ products, navigate }) {
  const enriched = useMemo(() => withExpiryInfo(products), [products]);
  const alerts = useMemo(() => getAlerts(products), [products]);

  const count = (statuses) => enriched.filter((p) => statuses.includes(p.info.status)).length;
  const stats = [
    { label: 'Total products scanned', value: enriched.length, cls: 'stat-total' },
    { label: 'Expiring soon (≤ 30 days)', value: count([STATUS.SOON, STATUS.TODAY]), cls: 'stat-soon' },
    { label: 'Already expired', value: count([STATUS.EXPIRED]), cls: 'stat-expired' },
    { label: 'No expiry date', value: count([STATUS.UNKNOWN]), cls: 'stat-unknown' },
  ];

  const recent = [...enriched].sort((a, b) => (b.scanDate || '').localeCompare(a.scanDate || '')).slice(0, 6);

  return (
    <div className="dashboard">
      <section className="hero">
        <div>
          <h1>ExpiryGuard</h1>
          <p className="subtitle">Smart Product Expiry Tracking</p>
        </div>
        <button className="btn btn-primary btn-lg" onClick={() => navigate('scan')}>
          📷 Scan New Product
        </button>
      </section>

      <section className="stats">
        {stats.map((s) => (
          <div key={s.label} className={`stat ${s.cls}`}>
            <div className="stat-value">{s.value}</div>
            <div className="stat-label">{s.label}</div>
          </div>
        ))}
      </section>

      <div className="two-col">
        <section className="card">
          <div className="card-head">
            <h3>Expiry alerts</h3>
            <button className="btn btn-link" onClick={() => navigate('alerts')}>Open alerts →</button>
          </div>
          <AlertPanel alerts={alerts} limit={5} onViewAll={() => navigate('alerts')} />
        </section>

        <section className="card">
          <div className="card-head">
            <h3>Recently scanned</h3>
            <button className="btn btn-link" onClick={() => navigate('products')}>All products →</button>
          </div>
          {recent.length === 0 ? (
            <p className="muted">No products yet. Click “Scan New Product” to add your first one.</p>
          ) : (
            <div className="card-list">
              {recent.map((p) => (
                <ProductCard key={p.id} product={p} onClick={() => navigate('products', p.id)} />
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
