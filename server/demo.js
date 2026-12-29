// The demo store: two months of a small supermarket, made by running the real operations (deliveries,
// shelf placement, sales, approvals, returns) with past dates. No figure is written directly.
import { byFefo, isSellable } from '../shared/platform.js';
import { addDays, dateOf, lockStore, stamp } from './services/common.js';
import { createStore, insertUser } from './services/auth.js';
import { saveProduct, saveSupplier } from './services/catalog.js';
import { runEngine } from './services/engine.js';
import { receive, reportIssue, resolveIssue, sell, readBatches, transfer, customerReturn } from './services/stock.js';
import { completeTask, decideTask, listTasks, listReturns, settleReturn } from './services/tasks.js';

export const DEMO_PASSWORD = 'expiry-demo-1';
export const DEMO_USERS = [
  { username: 'operator', fullName: 'Ayesha Malik', role: 'OPERATOR' },
  { username: 'shelf', fullName: 'Bilal Ahmed', role: 'SHELF' },
  { username: 'shelf2', fullName: 'Sana Tariq', role: 'SHELF' },
  { username: 'manager', fullName: 'Usman Khan', role: 'MANAGEMENT' },
];

// Invented suppliers; brand names only make the products recognisable.
const SUPPLIERS = [
  { name: 'Punjab Dairy Distributors', contactName: 'Kamran', phone: '042-0000001', acceptsReturns: false },
  { name: 'City Bakers Supply', contactName: 'Nadia', phone: '042-0000002', acceptsReturns: true, acceptsExpired: true, returnNoticeDays: 0, creditPercent: 60, policyNote: 'Takes unsold bread back with the next delivery.' },
  { name: 'Al-Karam Snacks Trading', contactName: 'Faisal', phone: '042-0000003', acceptsReturns: true, returnNoticeDays: 10, creditPercent: 65, policyNote: 'Full packs only, at least 10 days before expiry.' },
  { name: 'Indus Beverages', contactName: 'Hira', phone: '042-0000004', acceptsReturns: false },
  { name: 'Ravi Grocers Wholesale', contactName: 'Tahir', phone: '042-0000005', acceptsReturns: true, returnNoticeDays: 15, creditPercent: 80, policyNote: 'Credit note within a week.' },
  { name: 'Frosty Foods Logistics', contactName: 'Zain', phone: '042-0000006', acceptsReturns: false },
  { name: 'CarePlus Distribution', contactName: 'Mehwish', phone: '042-0000007', acceptsReturns: true, returnNoticeDays: 30, creditPercent: 70 },
];

// [name, brand, category, supplier no, cost, price, units per carton, sold per day, shelf, [[received days ago, expires in days, cartons], ...]]
const PRODUCTS = [
  ['Full Cream Milk 1 L', 'Olpers', 'Dairy', 0, 290, 330, 12, 9, 'Chiller 1', [[58, 2, 22], [30, 28, 24], [6, 52, 20]]],
  ['Fresh Milk 250 ml', 'Prema', 'Dairy', 0, 78, 95, 24, 14, 'Chiller 1', [[12, 0, 9], [4, 5, 5]]],
  ['Plain Yogurt 400 g', 'Nestle', 'Dairy', 0, 145, 180, 12, 5, 'Chiller 2', [[14, 1, 6], [3, 12, 4]]],
  ['Cheddar Slices 200 g', 'Adams', 'Dairy', 0, 410, 495, 10, 1.4, 'Chiller 2', [[50, 24, 10], [10, 80, 5]]],
  ['Salted Butter 200 g', 'Nurpur', 'Dairy', 0, 370, 440, 20, 1.8, 'Chiller 2', [[45, 60, 9]]],
  ['Milk Bread Large', 'Dawn', 'Bakery', 1, 150, 185, 10, 11, 'Bakery stand', [[5, -1, 6], [1, 3, 4]]],
  ['Bran Bread', 'Dawn', 'Bakery', 1, 160, 200, 10, 3, 'Bakery stand', [[4, 0, 2], [1, 4, 2]]],
  ['Fruit Cake 300 g', 'Bake Parlor', 'Bakery', 1, 210, 270, 12, 1.2, 'Bakery stand', [[25, 6, 5]]],
  ['Cake Rusk 350 g', 'Dawn', 'Bakery', 1, 175, 220, 12, 2.2, 'Bakery stand', [[30, 45, 9]]],
  ['TUC Original 100 g', 'LU', 'Snacks', 2, 80, 120, 24, 7, 'Aisle 2, bay 1', [[56, 48, 18], [8, 121, 6]]],
  ['Prince Chocolate Biscuits', 'LU', 'Snacks', 2, 62, 80, 24, 8, 'Aisle 2, bay 1', [[40, 90, 20]]],
  ['Sooper Family Pack', 'Peek Freans', 'Snacks', 2, 105, 130, 12, 6, 'Aisle 2, bay 2', [[35, 21, 25], [5, 140, 12]]],
  ['Potato Chips Masala 60 g', "Lay's", 'Snacks', 2, 78, 100, 30, 10, 'Aisle 2, bay 3', [[33, 17, 16], [3, 75, 6]]],
  ['Salted Peanuts 200 g', 'Tasty', 'Snacks', 2, 190, 250, 20, 0.7, 'Aisle 2, bay 3', [[55, 26, 6]]],
  ['Chocolate Wafer 40 g', 'Candyland', 'Snacks', 2, 28, 40, 48, 4, 'Checkout 1', [[59, -6, 9], [12, 110, 4]]],
  ['Cola 1.5 L', 'Pepsi', 'Beverages', 3, 165, 200, 6, 9, 'Aisle 3, bay 1', [[50, 62, 60], [6, 130, 20]]],
  ['Mango Juice 1 L', 'Nestle Fruita Vitals', 'Beverages', 3, 285, 350, 12, 3, 'Aisle 3, bay 2', [[48, 27, 22]]],
  ['Mineral Water 1.5 L', 'Aquafina', 'Beverages', 3, 72, 100, 6, 16, 'Aisle 3, bay 1', [[42, 210, 120], [4, 300, 40]]],
  ['Black Tea 475 g', 'Tapal Danedar', 'Beverages', 3, 940, 1090, 12, 1.5, 'Aisle 3, bay 4', [[57, 330, 8]]],
  ['Basmati Rice 5 kg', 'Guard', 'Grocery', 4, 1750, 2050, 4, 1.3, 'Aisle 4, bay 1', [[52, 260, 24]]],
  ['Cooking Oil 1 L', 'Dalda', 'Grocery', 4, 530, 600, 12, 4, 'Aisle 4, bay 2', [[49, 190, 24]]],
  ['Tomato Ketchup 800 g', 'National', 'Grocery', 4, 395, 480, 12, 1.6, 'Aisle 4, bay 3', [[51, 29, 11], [9, 220, 4]]],
  ['Soya Sauce 300 ml', 'Rose Palace', 'Grocery', 4, 210, 270, 20, 0.6, 'Aisle 4, bay 3', [[46, 19, 4]]],
  ['Baking Soda 100 g', 'Rossmoor', 'Grocery', 4, 60, 90, 24, 0.5, 'Aisle 4, bay 4', [[54, 640, 3]]],
  ['Instant Noodles Chicken', 'Knorr', 'Grocery', 4, 48, 60, 48, 12, 'Aisle 4, bay 4', [[38, 110, 14]]],
  ['Chicken Nuggets 1 kg', "K&N's", 'Frozen', 5, 1420, 1690, 6, 1.6, 'Freezer 1', [[47, 5, 20], [11, 95, 8]]],
  ['Paratha Pack of 20', 'Dawn', 'Frozen', 5, 640, 760, 8, 2.4, 'Freezer 1', [[36, 58, 16]]],
  ['Vanilla Ice Cream 1 L', "Wall's", 'Frozen', 5, 520, 640, 6, 1.8, 'Freezer 2', [[44, 120, 18]]],
  ['French Fries 1 kg', 'Mon Salwa', 'Frozen', 5, 490, 620, 8, 1, 'Freezer 2', [[53, -3, 9]]],
  ['Shampoo 185 ml', 'Sunsilk', 'Personal care', 6, 365, 450, 12, 1.2, 'Aisle 5, bay 1', [[56, 520, 9]]],
  ['Toothpaste 150 g', 'Colgate', 'Personal care', 6, 270, 340, 12, 2, 'Aisle 5, bay 1', [[50, 410, 13]]],
  ['Hand Wash 220 ml', 'Lifebuoy', 'Personal care', 6, 235, 300, 12, 0.6, 'Aisle 5, bay 2', [[41, 28, 5]]],
];
const DAYS = 60;

/** The same numbers every time, so that the demo can be explained. */
function random(seed) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/** EAN-13 with the prefix 20-29, which is reserved for use inside a store: no real product has it. */
function ean(n) {
  const digits = `2900000${String(n).padStart(5, '0')}`;
  const sum = [...digits].reduce((s, d, i) => s + Number(d) * (i % 2 ? 3 : 1), 0);
  return digits + ((10 - (sum % 10)) % 10);
}

export async function seedDemo(db, now = new Date(), log = () => {}) {
  if ((await db.query('SELECT TOP 1 1 AS x FROM store.Users')).length) throw new Error('The demo database already has data.');
  const rnd = random(7);
  // Thousands of small transactions: let SQL Server write them to disk in groups while filling.
  await db.query('ALTER DATABASE CURRENT SET DELAYED_DURABILITY = FORCED');
  const people = {};
  const storeId = await db.transaction(async (q) => {
    await lockStore(q, 0);
    const id = await createStore(q, { name: 'Demo Mart, Lahore', isDemo: true });
    for (const u of DEMO_USERS) people[u.username] = await insertUser(q, id, { ...u, password: DEMO_PASSWORD });
    return id;
  });
  const at = (daysAgo, hour, minute = 0) => { const d = addDays(now, -daysAgo); d.setHours(hour, minute, 0, 0); return d > now ? new Date(now) : d; };
  const as = (who, time) => ({ storeId, userId: people[who], role: DEMO_USERS.find((u) => u.username === who).role, now: time });

  const start = as('manager', at(DAYS, 8));
  const suppliers = [];
  for (const s of SUPPLIERS) suppliers.push((await saveSupplier(db, start, null, s, true)).id);
  const products = [];
  for (const [i, [name, brand, category, supplier, cost, price, perCarton, perDay, shelf, deliveries]] of PRODUCTS.entries()) {
    const { id } = await saveProduct(db, as('operator', at(DAYS, 9)), null, { name, brand, category, barcode: ean(i + 1), unitsPerCarton: perCarton, sellingPrice: price, unit: 'piece' });
    products.push({ id, name, supplier: suppliers[supplier], cost, price, perCarton, perDay, shelf, deliveries });
  }
  const shelfOf = new Map(products.map((p) => [p.id, p.shelf]));

  for (let ago = DAYS; ago >= 0; ago--) {
    const day = at(ago, 9);
    for (const [i, p] of products.entries()) {
      for (const [k, [received, expires, cartons]] of p.deliveries.entries()) {
        if (received !== ago) continue;
        await receive(db, as('operator', at(ago, 9, i % 50)), {
          productId: p.id, supplierId: p.supplier, quantity: cartons * p.perCarton, cartons, unitsPerCarton: p.perCarton, unitCost: p.cost, unitPrice: p.price,
          expiryDate: dateOf(addDays(now, expires)), receivedDate: dateOf(day), lotNumber: `L${String(i + 1).padStart(2, '0')}${k + 1}${received}`, warehouseLocation: `Rack ${'ABCDEF'[i % 6]}${(i % 4) + 1}`, source: 'MANUAL',
        });
      }
    }
    await runEngine(db, storeId, at(ago, 10));
    // The last day stays open: its tasks and approvals are for whoever tries the demo.
    if (ago > 0) await workDay(ago);
    if (ago > 0 || now.getHours() >= 12) await sellDay(ago);
    if (!ago) await runEngine(db, storeId, now);
    if (ago % 10 === 0) log(`${ago} days left to simulate`);
  }

  // Everybody has read the news of the past weeks.
  await db.query(`INSERT INTO store.NotificationReads (NotificationId, UserId, ReadAt) SELECT n.NotificationId, u.UserId, n.CreatedAt FROM store.Notifications n
    JOIN store.Users u ON u.StoreId = n.StoreId AND (n.UserId = u.UserId OR n.RoleCode = u.RoleCode) WHERE n.StoreId = ? AND n.CreatedAt < ?`, [storeId, stamp(at(2, 0))]);
  await db.query('ALTER DATABASE CURRENT SET DELAYED_DURABILITY = DISABLED');
  return storeId;

  async function workDay(ago) {
    const manager = as('manager', at(ago, 11));
    for (const t of await listTasks(db, manager)) {
      if (t.status !== 'AWAITING_APPROVAL' || (ago <= 2 && t.action !== 'DISPOSE')) continue;
      const reject = t.action === 'DISCOUNT' && t.id % 9 === 0;
      await decideTask(db, manager, t.id, reject ? { decision: 'REJECTED', note: 'Sells well enough at the full price for now.' } : { decision: 'APPROVED' });
    }
    for (const r of await listReturns(db, manager)) {
      if (r.status === 'SENT' && r.sentAt < dateOf(addDays(at(ago, 0), -5))) await settleReturn(db, manager, r.id, { credit: r.expected, reference: `CN-${1000 + r.id}` });
    }
    let n = 0;
    for (const t of (await listTasks(db, manager)).reverse()) {
      if (!['PENDING', 'APPROVED', 'IN_PROGRESS'].includes(t.status) || (ago === 1 && t.action === 'DISCOUNT')) continue;
      n++;
      const who = t.assignedTo ? (t.assignedTo === people.shelf ? 'shelf' : 'shelf2') : n % 3 ? 'shelf' : 'shelf2';
      const p = products.find((x) => x.id === t.productId);
      const floor = ['PLACE', 'ROTATE'].includes(t.action);
      const [{ Quantity: stored } = { Quantity: 0 }] = floor ? await db.query("SELECT Quantity FROM store.InventoryBalances WHERE BatchId = ? AND Zone = 'WAREHOUSE'", [t.batchId]) : [];
      if (floor && !stored) continue; // a return took the rest; the expiry check closes the task
      await completeTask(db, as(who, at(ago, 12, n % 60)), t.id, floor ? { quantity: Math.min(t.quantity - t.done, stored, Math.max(p.perCarton * 2, Math.ceil(p.perDay * 10))), location: shelfOf.get(t.productId), finish: true } : {});
    }
    // Refill shelves that would run empty, from the batch that expires first.
    const stock = await readBatches(db.query, storeId, dateOf(at(ago, 12)), 'Remaining > 0');
    for (const p of products) {
      const mine = stock.filter((b) => b.productId === p.id && isSellable(b, { sellOnExpiryDay: false })).sort(byFefo);
      const onShelf = mine.reduce((s, b) => s + b.shelf, 0);
      const next = mine.find((b) => b.warehouse > 0);
      if (next && onShelf < p.perDay * 3) await transfer(db, as('shelf', at(ago, 14)), next.id, { type: 'TO_SHELF', quantity: Math.min(next.warehouse, Math.max(p.perCarton, Math.ceil(p.perDay * 8))), location: p.shelf });
    }
    if (ago === 20) {
      const b = stock.find((x) => x.shelf > 6);
      await reportIssue(db, as('shelf2', at(ago, 16)), { kind: 'DIFFERENCE', batchId: b.id, zone: 'SHELF', counted: b.shelf - 2, note: 'Counted twice.' });
      await resolveIssue(db, as('manager', at(ago, 17)), 1, { adjust: true });
    }
    if (ago === 9) {
      const b = stock.find((x) => x.shelf > 10);
      await transfer(db, as('shelf', at(ago, 16)), b.id, { type: 'QUARANTINE', from: 'SHELF', quantity: 2, note: 'Packaging torn.' });
    }
  }

  async function sellDay(ago) {
    const weekend = [0, 6].includes(at(ago, 12).getDay()) ? 1.35 : 1;
    const wanted = products.map((p) => {
      const mean = p.perDay * weekend * (0.6 + rnd() * 0.8) * (ago ? 1 : 0.4);
      return { productId: p.id, units: Math.floor(mean) + (rnd() < mean % 1 ? 1 : 0) };
    });
    const stock = await readBatches(db.query, storeId, dateOf(at(ago, 12)), 'Shelf > 0');
    const free = new Map();
    for (const b of stock) if (isSellable(b, { sellOnExpiryDay: false })) free.set(b.productId, (free.get(b.productId) || 0) + b.shelf);
    // Several customers a day, each with a few products.
    const baskets = Array.from({ length: ago ? 7 : 3 }, () => []);
    for (const w of wanted) {
      let left = Math.min(w.units, free.get(w.productId) || 0);
      while (left > 0) {
        const n = Math.min(left, 1 + Math.floor(rnd() * 6));
        baskets[Math.floor(rnd() * baskets.length)].push({ productId: w.productId, quantity: n });
        left -= n;
      }
    }
    let first = null;
    for (const [i, items] of baskets.entries()) {
      if (!items.length) continue;
      const sale = await sell(db, as(i % 2 ? 'shelf' : 'shelf2', at(ago, 15 + (i % 6), (i * 17) % 60)), { items });
      first ??= sale;
    }
    if (ago === 15 && first) {
      const [item] = await db.query('SELECT TOP 1 SaleItemId FROM store.SaleItems WHERE SaleId = ?', [first.saleId]);
      await customerReturn(db, as('shelf', at(ago, 20)), item.SaleItemId, { quantity: 1, condition: 'GOOD', note: 'Bought by mistake.' });
    }
  }
}
