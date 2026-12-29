// Sample stock for the online demo, which has no database. Every batch number starts with DEMO-.
import { addProduct, loadActions, loadProducts } from './storageService.js';
import { buildTasks } from './inventoryAnalytics.js';
import { isSqlServerActive } from './sqlServerClient.js';

const PREFIX = 'DEMO-';
const ADDED_KEY = 'expiryguard.demoStock.v1';
const SALES_KEY = 'expiryguard.demoSales.v1';
const SPECIAL_KEY = 'expiryguard.demoSpecialCases.v1';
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

const isoFrom = (today) => (n) => {
  const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const daysAgo = (today, n) => new Date(today.getTime() - n * 86400000).toISOString();

export function sampleProducts(today = new Date()) {
  const iso = isoFrom(today);
  return ITEMS.flatMap(([name, category, unitCost, days], i) =>
    days.map((d, j) => ({
      name, category, unitCost, unitsPerCarton: 12, scanDate: daysAgo(today, 40),
      quantity: 12 + ((i * 17 + j * 23) % 60),
      batchNo: `${PREFIX}${String(i * 3 + j + 1).padStart(3, '0')}`,
      barcode: `200000000${String(i + 1).padStart(4, '0')}`, // the 200 range is reserved for use inside a store
      cartonBarcode: `1200000001${String(i + 1).padStart(4, '0')}`,
      mfgDate: iso(Math.min(-1, d - 180)),
      expiryDate: iso(d),
      bestBeforeDate: '',
      ocrText: '',
    }))
  );
}

/** One product for every special case: missing date, cost, category or barcode, month-only dates, sold out, no stock yet. */
export function sampleSpecialCases(today = new Date()) {
  const iso = isoFrom(today);
  const list = [
    { name: 'Local honey 500g', category: 'Grocery', unitCost: 650, quantity: 14, expiryDate: iso(200), barcode: '', cartonBarcode: '', unitsPerCarton: null },
    { name: 'Shampoo 200ml', category: 'Personal care', unitCost: 420, quantity: 36 },
    { name: 'Dish wash liquid', category: 'Household', unitCost: null, quantity: 24, expiryDate: iso(300) },
    { name: 'Energy drink 250ml', category: '', unitCost: 120, quantity: 48, expiryDate: iso(25) },
    { name: 'Eye drops 10ml', category: 'Medicine', unitCost: 210, quantity: 30, mfgDate: iso(-300).slice(0, 7), expiryDate: iso(60).slice(0, 7) },
    { name: 'Green tea 25 bags', category: 'Beverages', unitCost: 380, quantity: 40, bestBeforeDate: iso(150).slice(0, 7) },
    { name: 'Ice cream 1L', category: 'Frozen', unitCost: 700, quantity: 0, expiryDate: iso(90) },
    { name: 'Corn flakes 250g', category: 'Grocery', unitCost: 340, quantity: 0, unitsPerCarton: 24 },
  ];
  return list.map((p, i) => ({
    unitsPerCarton: 12, barcode: `20000000090${String(i + 1).padStart(2, '0')}`, cartonBarcode: `12000000090${String(i + 1).padStart(3, '0')}`,
    batchNo: `${PREFIX}${String(ITEMS.length * 3 + i + 1).padStart(3, '0')}`,
    mfgDate: '', expiryDate: '', bestBeforeDate: '', ocrText: '', scanDate: daysAgo(today, 35), ...p,
  }));
}

/** Past sales, newest first. `find(name)` gives the batch they are recorded on. */
export function sampleSales(find, today = new Date()) {
  return ITEMS.flatMap(([name], i) => {
    const batch = find(name);
    if (!batch) return [];
    return Array.from({ length: 15 }, (_, n) => ({
      productId: batch.id, type: 'sold', quantity: Math.floor(SOLD[i] / 15) + (n < SOLD[i] % 15 ? 1 : 0),
      note: 'Sample sale', createdAt: daysAgo(today, n * 2 + 1),
    })).filter((x) => x.quantity > 0);
  });
}

/** Past removals, returns, deliveries and tasks. `tasks` come from buildTasks. */
export function sampleHistory(find, tasks, today = new Date()) {
  const past = [
    ['Ice cream 1L', 'sold', 60, 9, 'Sample sale'], ['Ice cream 1L', 'sold', 60, 4, 'Sample sale'], ['Eye drops 10ml', 'sold', 25, 6, 'Sample sale'],
    ['Sliced bread', 'removed', 15, 8, 'Sample: past its date'], ['Yogurt 400g', 'removed', 9, 5, 'Sample: damaged in the fridge'], ['Potato chips', 'removed', 6, 2, 'Sample: torn packs'],
    ['Cough syrup', 'returned', 24, 12, 'Sample: too much stock'], ['Fruit cake', 'returned', 12, 3, 'Sample: wrong flavour delivered'],
    ['Fresh milk 1L', 'received', 120, 7, 'Sample: 10 cartons'], ['Mineral water 1.5L', 'received', 240, 10, 'Sample: 20 cartons'], ['Cola 1.5L', 'received', 60, 1.5, 'Sample: 5 cartons'],
  ].flatMap(([name, type, quantity, ago, note]) => {
    const batch = find(name);
    return batch ? [{ productId: batch.id, type, quantity, note, createdAt: daysAgo(today, ago) }] : [];
  });
  const samples = tasks.filter((t) => t.product.batchNo?.startsWith(PREFIX) && t.product.info.daysRemaining > 0);
  return [...past, ...samples.slice(0, 3).map((t, i) => ({ productId: t.product.id, type: 'done', quantity: 0, note: t.action, createdAt: daysAgo(today, 0.05 * (i + 1)) }))];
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

async function addActions(list) {
  const all = [...list.map((a, i) => ({ id: `demo-${a.type}-${a.createdAt}-${i}`, ...a })), ...(await loadActions())];
  localStorage.setItem(ACTIONS_KEY, JSON.stringify(all.sort((a, b) => b.createdAt.localeCompare(a.createdAt))));
  return list.length;
}
const finder = (products) => (name) => products.find((p) => p.name === name && p.batchNo.startsWith(PREFIX));

/** Past sales of the sample products, so the category analysis has something to show. Online demo only. */
export async function addDemoSales(host, today = new Date()) {
  if (!isOnlineDemo(host) || localStorage.getItem(SALES_KEY)) return 0;
  localStorage.setItem(SALES_KEY, today.toISOString());
  return addActions(sampleSales(finder(await loadProducts()), today));
}

/** The special cases, and a history of every kind of stock movement. Online demo only. */
export async function addDemoSpecialCases(host, today = new Date()) {
  if (!isOnlineDemo(host) || localStorage.getItem(SPECIAL_KEY)) return 0;
  localStorage.setItem(SPECIAL_KEY, today.toISOString());
  for (const p of sampleSpecialCases(today)) await addProduct(p);
  const products = await loadProducts();
  return addActions(sampleHistory(finder(products), buildTasks(products, [], today), today));
}
