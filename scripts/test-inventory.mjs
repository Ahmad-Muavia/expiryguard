// Dashboard numbers, tasks, CSV and browser-mode stock actions: `npm run test:inventory`
const mem = new Map();
globalThis.localStorage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
const { analyze, timeline, sortRows, buildTasks, toCsv, recordedWaste } = await import('../src/services/inventoryAnalytics.js');
const { findInCatalogue } = await import('../src/services/catalogue.js');
const { addProduct, loadProducts, recordAction, loadActions, deleteProduct } = await import('../src/services/storageService.js');
const { withExpiryInfo, getAlerts } = await import('../src/services/reminderService.js');

let failures = 0;
function check(name, cond, detail) {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}`, detail ?? '');
  }
}
const today = new Date(2026, 11, 31);
const p = (id, days, more) => {
  const d = new Date(2026, 11, 31 + days);
  return { id, name: id, quantity: 10, unitCost: 100, category: 'Dairy', expiryDate: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`, ...more };
};
const stock = [p('old', -1), p('now', 0), p('week', 7), p('two', 8, { category: 'Bakery' }), p('edge', 30, { unitCost: null }), p('safe', 31), p('gone', 2, { quantity: 0 }), p('none', 0, { expiryDate: '' })];

const ids = (list) => list.map((r) => r.id).join();
const bucket = (x, key) => x.buckets.find((b) => b.key === key);
let a = analyze(stock, {}, today);
check('time split: sold-out left out, every batch in one part', a.buckets.map((b) => b.batches).join() === '1,2,2,1,1' && a.stock.batches === 7, a.buckets);
check('unknown cost is counted as unknown, not zero', bucket(a, 'month').cost === 1000 && bucket(a, 'month').units === 20 && a.missingCost === 1, a.buckets);
check('categories add up to all stock and to what needs attention', a.categories.reduce((s, c) => s + c.all.cost, 0) === a.stock.cost && a.categories.reduce((s, c) => s + c.marked.batches, 0) === 5, a.categories);
check('rows: soonest first, no date last', ids(a.rows) === 'old,now,week,two,edge,safe,none', ids(a.rows));
a = analyze(stock, { category: 'Bakery', range: { min: 8, max: 30 } }, today);
check('filters combine; the charts keep their other choices', ids(a.rows) === 'two' && bucket(a, 'week').batches === 0 && a.categories.length === 2, a);
check('no-date and no-cost filters', ids(analyze(stock, { range: { noDate: true } }, today).rows) === 'none' && ids(analyze(stock, { noCost: true }, today).rows) === 'edge');
check('search looks at name and category', ids(analyze(stock, { search: ' BAKE' }, today).rows) === 'two');
const rows = analyze(stock, {}, today).rows;
const days = timeline(rows);
check('timeline by day: today to 30 days', days.length === 31 && ids(days[0].products) === 'now' && days[7].cost === 1000 && ids(days[30].products) === 'edge', days);
check('timeline by week', timeline(rows, { step: 7, count: 12 }).map((w) => w.batches).join() === '1,2,0,0,2,0,0,0,0,0,0,0');
check('sorting: missing values last both ways', ids(sortRows(rows, 'cost')).endsWith('edge') && ids(sortRows(rows, 'cost', true)).endsWith('edge') && ids(sortRows(rows, 'expiry', true)) === 'safe,edge,two,week,now,old,none', ids(sortRows(rows, 'expiry', true)));
check('without any cost, units are measured', !analyze(stock.map((x) => ({ ...x, unitCost: null })), {}, today).hasCost);
check('empty stock', analyze([], {}, today).rows.length === 0);
check('sold-out products raise no alert', !getAlerts([p('gone', 0, { quantity: 0 })]).length);

const at = (s) => new Date(2026, 11, 31, 10, 0, s).toISOString();
const done = { productId: 'week', type: 'done', note: 'Move to front, mark down', createdAt: at(1) };
const isDone = (acts, day = today) => buildTasks(stock, acts, day).find((t) => t.product.id === 'week').done;
check('tasks: expired to 15 days and missing dates', buildTasks(stock, [], today).map((t) => t.product.id).join() === 'old,now,week,two,none');
check('done, then reopened', isDone([done]) && !isDone([done, { ...done, type: 'reopened', createdAt: at(2) }]));
check('done task opens again at the next stage', !isDone([done], new Date(2027, 0, 7)));
check('recorded waste', recordedWaste(stock, [{ productId: 'old', type: 'removed', quantity: 3, createdAt: at(0) }, { productId: 'old', type: 'sold', quantity: 2, createdAt: at(0) }], today) === 300);

const csv = toCsv(withExpiryInfo([p('=1+1', 3), p('Milk, "full"\nدودھ', 3)], today));
check('CSV: formulas disarmed, quotes and Urdu kept', csv.includes("'=1+1,") && csv.includes('"Milk, ""full""\nدودھ"') && csv.startsWith('\uFEFFProduct,'), csv);
check('catalogue: newest product with the barcode', findInCatalogue([p('a', 1, { barcode: '1', scanDate: '2026-01' }), p('b', 1, { barcode: '1', scanDate: '2026-02' })], '1').name === 'b' && findInCatalogue(stock, '') === null);


const rec = await addProduct({ name: 'Milk', quantity: '5', unitCost: '20.5', batchNo: 'B1' });
await recordAction(rec.id, { type: 'sold', quantity: 2 });
let msg = '';
await recordAction(rec.id, { type: 'removed', quantity: 4 }).catch((e) => (msg = e.message));
check('browser mode: sale recorded, overselling refused', (await loadProducts())[0].quantity === 3 && (await loadActions()).length === 1 && /not that many/.test(msg));
await deleteProduct(rec.id);
check('browser mode: history deleted with the product', (await loadActions()).length === 0);

console.log(failures ? `\n${failures} FAILED` : '\nAll inventory tests passed');
process.exit(failures ? 1 : 0);
