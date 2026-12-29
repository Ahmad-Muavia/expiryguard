// Dashboard numbers, tasks, CSV and browser-mode stock actions: `npm run test:inventory`
const mem = new Map();
globalThis.localStorage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
const { analyze, buildTasks, toCsv, findInCatalogue, recordedWaste } = await import('../src/services/inventoryAnalytics.js');
const { sampleProducts, isSample } = await import('../src/services/sampleData.js');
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

let a = analyze(stock, {}, today);
check('at risk: today to 30 days, sold-out left out', a.risk.batches === 4 && a.risk.units === 40, a.risk);
check('unknown cost is counted as unknown, not zero', a.risk.cost === 3000 && a.noCost === 1, a);
check('expired is separate from at risk', a.expired.cost === 1000 && a.expired.batches === 1, a.expired);
check('windows add up to expired + at risk', a.windows.reduce((s, w) => s + w.value, 0) === 4000, a.windows);
check('categories add up to the cost at risk', a.categories.reduce((s, c) => s + c.value, 0) === a.risk.cost && a.categories[0].name === 'Dairy', a.categories);
check('rows: soonest first', a.rows.map((r) => r.id).join() === 'old,now,week,two,edge', a.rows.map((r) => r.id));
a = analyze(stock, { category: 'Bakery', windowKey: 'fortnight' }, today);
check('filters', a.rows.length === 1 && a.risk.cost === 1000, a.rows);
check('without any cost, units are measured', analyze(stock.map((x) => ({ ...x, unitCost: null })), {}, today).measure === 'units');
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

const sample = sampleProducts(today);
check('sample: 60 marked batches in every window', sample.length === 60 && sample.every(isSample) && analyze(sample, {}, today).windows.every((w) => w.value > 0));

const rec = await addProduct({ name: 'Milk', quantity: '5', unitCost: '20.5', batchNo: 'B1' });
await recordAction(rec.id, { type: 'sold', quantity: 2 });
let msg = '';
await recordAction(rec.id, { type: 'removed', quantity: 4 }).catch((e) => (msg = e.message));
check('browser mode: sale recorded, overselling refused', (await loadProducts())[0].quantity === 3 && (await loadActions()).length === 1 && /not that many/.test(msg));
await deleteProduct(rec.id);
check('browser mode: history deleted with the product', (await loadActions()).length === 0);

console.log(failures ? `\n${failures} FAILED` : '\nAll inventory tests passed');
process.exit(failures ? 1 : 0);
