// Category analysis: what to reorder, what sells slowly. The page and its rules come from the browser-only version.
import { useCallback, useMemo } from 'react';
import Analysis from '../../pages/Analysis.jsx';
import { request, useApi } from '../api.js';
import { Loaded, useSession } from '../ui.jsx';

export default function Plan() {
  const { navigate } = useSession();
  const api = useApi('batches');
  const load = useCallback(async () => (await request('GET', 'daily-sales')).map((s) => ({ type: 'sold', productId: String(s.batchId), quantity: s.units, createdAt: `${s.day}T12:00:00` })), []);
  const products = useMemo(() => (api.data || []).map((b) => ({
    id: String(b.id), name: b.brand ? `${b.productName}, ${b.brand}` : b.productName, barcode: b.barcode || b.sku, category: b.category, unitCost: b.unitCost ?? '', quantity: b.warehouse + b.shelf, expiryDate: b.expiryDate || '', scanDate: b.receivedDate,
  })), [api.data]);
  return <Loaded api={api}>{() => <Analysis products={products} load={load} navigate={(page, id) => navigate('batches', id)} />}</Loaded>;
}
