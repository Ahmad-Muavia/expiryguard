// Sample stock for the online demo, which has no database. Every batch number starts with DEMO-.
import { addProduct, loadActions, loadProducts } from './storageService.js';
import { isSqlServerActive } from './sqlServerClient.js';

const PREFIX = 'DEMO-';
const ADDED_KEY = 'expiryguard.demoStock.v1';
const SALES_KEY = 'expiryguard.demoSales.v1';
const ACTIONS_KEY = 'expiryguard.actions.v1';

// name, category, unit cost, days until expiry of its batches
const ITEMS = [
  ['Fresh milk 1L', 'Dairy', 290, [0, 5, 13]], ['Yogurt 400g', 'Dairy', 180, [3, 11, 20]], ['Cheese slices', 'Dairy', 520, [14, 48, 95]],
  ['Butter 200g', 'Dairy', 410, [22, 70, 130]], ['Sliced bread', 'Bakery', 140, [-2, 1, 4]], ['Fruit cake', 'Bakery', 350, [6, 17, 40]],
  ['Rusk 300g', 'Bakery', 160, [26, 60, 110]], ['Orange juice 1L', 'Beverages', 260, [12, 45, 120]], ['Mango nectar', 'Beverages', 190, [19, 75, 150]],
  ['Cola 1.5L', 'Beverages', 170, [33, 90, 160]], ['Mineral water 1.5L', 'Beverages', 80, [140, 220, 300]], ['Potato chips', 'Snacks', 90, [-5, 24, 65]],
  ['Chocolate biscuits', 'Snacks', 80, [28, 85, 170]], ['Salted peanuts', 'Snacks', 150, [9, 75, 140]], ['Cooking oil 1L', 'Grocery', 560, [100, 160, 250]],
  ['Basmati rice 5kg', 'Grocery', 1850, [180, 240, 330]], ['Tomato ketchup', 'Grocery', 320, [16, 125, 210]], ['Frozen nuggets', 'Frozen', 780, [7, 55, 115]],
  ['Paracetamol 500mg', 'Medicine', 35, [-12, 30, 400]], ['Cough syrup', 'Medicine', 145, [10, 200, 380]],
];

// Units sold in the last 30 days, in the order of ITEMS
const SOLD = [1200, 210, 60, 90, 720, 60, 45, 240, 120, 420, 900, 330, 45, 60, 150, 20, 75, 300, 45, 12];

export function sampleProducts(today = new Date()) {
  const iso = (n) => {
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() + n);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  return ITEMS.flatMap(([name, category, unitCost, days], i) =>
    days.map((d, j) => ({
      name, category, unitCost, unitsPerCarton: 12, scanDate: new Date(today.getTime() - 40 * 86400000).toISOString(),
      quantity: 12 + ((i * 17 + j * 23) % 60),
      batchNo: `${PREFIX}${String(i * 3 + j + 1).padStart(3, '0')}`,
      barcode: `200000000${String(i + 1).padStart(4, '0')}`, // the 200 range is reserved for use inside a store
      mfgDate: iso(Math.min(-1, d - 180)),
      expiryDate: iso(d),
      bestBeforeDate: '',
      ocrText: '',
    }))
  );
}

/** Only the website is a demo. On this computer the app shows the real products only. */
export const isOnlineDemo = (host = window.location.hostname) =>
  !isSqlServerActive() && !['localhost', '127.0.0.1', '[::1]'].includes(host);

/** Fill the online demo on the first visit. Deleted samples do not come back. */
export async function addDemoStock(host) {
  if (!isOnlineDemo(host) || localStorage.getItem(ADDED_KEY)) return 0;
  localStorage.setItem(ADDED_KEY, new Date().toISOString());
  const list = sampleProducts();
  for (const p of list) await addProduct(p);
  return list.length;
}

/** Past sales of the sample products, so the category analysis has something to show. Online demo only. */
export async function addDemoSales(host, today = new Date()) {
  if (!isOnlineDemo(host) || localStorage.getItem(SALES_KEY)) return 0;
  localStorage.setItem(SALES_KEY, today.toISOString());
  const samples = (await loadProducts()).filter((p) => p.batchNo.startsWith(PREFIX));
  const sales = ITEMS.flatMap(([name], i) => {
    const batch = samples.find((p) => p.name === name);
    if (!batch) return [];
    return Array.from({ length: 15 }, (_, n) => ({
      id: `demo-sale-${i}-${n}`, productId: batch.id, type: 'sold', quantity: Math.floor(SOLD[i] / 15) + (n < SOLD[i] % 15 ? 1 : 0),
      note: 'Sample sale', createdAt: new Date(today.getTime() - (n * 2 + 1) * 86400000).toISOString(),
    })).filter((x) => x.quantity > 0);
  });
  const all = [...sales, ...(await loadActions())].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  localStorage.setItem(ACTIONS_KEY, JSON.stringify(all));
  return sales.length;
}
