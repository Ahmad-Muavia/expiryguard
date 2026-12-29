// Same product or not, deliveries, sales over batches, product list, category analysis: `npm run test:stock`
const mem = new Map();
globalThis.localStorage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
const cat = await import('../src/services/catalogue.js');
const stock = await import('../src/services/stockService.js');
const { analyzeSales } = await import('../src/services/categoryAnalysis.js');
const { loadProducts, loadActions, recordAction, addProduct } = await import('../src/services/storageService.js');

let failures = 0;
function check(name, cond, detail) {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}`, detail ?? '');
  }
}
const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return d.toLocaleDateString('en-CA'); };
const PACK = '8961234567897';
const CARTON = '18961234567894';
const units = async () => (await loadProducts()).map((p) => `${p.expiryDate}:${p.quantity}`).sort().join();

console.log('Deliveries');
const sauce = { name: 'Soya Sauce', barcode: PACK, unitsPerCarton: 20, category: 'Grocery', unitCost: '320' };
let r = await stock.receiveStock({ ...sauce, quantity: 200, expiryDate: day(14) });
check('first delivery: new product', /new product/.test(r.message) && (await units()) === `${day(14)}:200`, r);
r = await stock.receiveStock({ name: 'soya sauce', barcode: PACK, quantity: 100, expiryDate: day(14) });
check('same barcode and expiry: added to the batch', /now has 300/.test(r.message) && (await units()) === `${day(14)}:300`, r);
await stock.undoReceipt(r.undo);
check('undo takes the units and the action back', (await units()) === `${day(14)}:200` && (await loadActions()).length === 0);
r = await stock.receiveStock({ name: 'x', barcode: PACK, quantity: 200, expiryDate: day(28) });
let all = await loadProducts();
check('other expiry: new batch, the old one keeps its date and units', (await units()) === `${day(14)}:200,${day(28)}:200` && /400 units in total/.test(r.message), r);
check('the new batch gets the saved name, category, cost and carton size', all[0].name === 'Soya Sauce' && all[0].category === 'Grocery' && all[0].unitCost === 320 && all[0].unitsPerCarton === 20, all[0]);
await stock.undoReceipt(r.undo);
check('undo removes a new batch', (await units()) === `${day(14)}:200`);
await stock.receiveStock({ name: 'x', barcode: PACK, quantity: 200, expiryDate: day(28) });
r = await stock.receiveStock({ name: 'Soya Sauce', barcode: PACK, cartonBarcode: CARTON, quantity: 40, expiryDate: day(28) });
all = await loadProducts();
check('carton code saved on every batch', all.length === 2 && all.every((p) => p.cartonBarcode === CARTON));
check('batch numbers that differ stay apart', cat.planReceipt([{ ...all[0], batchNo: 'A' }], { ...all[0], batchNo: 'B' }).kind === 'new-batch');
let error = '';
await stock.receiveStock({ ...sauce, quantity: 0 }).catch((e) => (error = e.message));
check('zero units refused', /at least 1/.test(error));

console.log('Recognising a product');
const f = (code, list = all) => cat.findInCatalogue(list, code);
check('pack code: single packs; carton code: whole cartons', f(PACK).singlePack && !f(CARTON).singlePack && f(CARTON).name === 'Soya Sauce' && f(CARTON).unitsPerCarton === 20);
const noCarton = all.map((p) => ({ ...p, cartonBarcode: '' }));
check('a 14-digit carton code is recognised from the pack code', f(CARTON, noCarton)?.cartonBarcode === CARTON && f(CARTON, noCarton).barcode === PACK && f('18961234999994', noCarton) === null);
check('UPC-A and EAN-13 readings are the same', !!f('012345678905', [{ id: '1', name: 'a', barcode: '12345678905' }]) && !!f('0012345678905', [{ id: '1', name: 'a', barcode: '012345678905' }]));
check('two barcodes are two products, even with one name', cat.matchProduct(all, { name: 'Soya Sauce', barcode: '5555' }) === null);
check('without a barcode the name decides, also in Urdu', cat.matchProduct(all, { name: ' SOYA  sauce ' })?.barcode === PACK && cat.matchProduct([{ id: '1', name: 'دودھ' }], { name: 'دہی' }) === null);
const guesses = { 'Olpers Full Cream Milk': 'Dairy', 'Dairy Milk Chocolate': 'Snacks', 'Chocolate syrup': 'Snacks', 'Cough syrup': 'Medicine', 'Paracetamol 500mg': 'Medicine', 'Rose Palace Soya Sauce': 'Grocery', 'Sliced bread': 'Bakery', 'Steak knife': '', '': '' };
check('category guesses', Object.entries(guesses).every(([n, c]) => cat.guessCategory(n) === c), Object.keys(guesses).map((n) => [n, cat.guessCategory(n)]));

console.log('Sales over batches');
await addProduct({ ...sauce, quantity: 5, expiryDate: day(-3) });
all = await loadProducts();
const batches = cat.sellable(cat.groupOf(all, all[0]).items);
check('first to expire first, expired never', batches.map((p) => p.expiryDate).join() === `${day(14)},${day(28)}`);
const parts = cat.splitSale(batches, 250);
check('250 = 200 + 50', parts.map((x) => x.units).join() === '200,50' && cat.splitSale(batches, 441) === null, parts);
await stock.recordSale(parts);
check('saved on both batches', (await units()) === `${day(-3)}:5,${day(14)}:0,${day(28)}:190`, await units());
check('editing one batch renames the others', (await stock.editProduct(all[0].id, { ...all[0], name: 'Soy Sauce' })) === 2 && (await loadProducts()).every((p) => p.name === 'Soy Sauce'));

console.log('Product list');
const csv = '\uFEFFName;Barcode;Carton barcode;Category;Units per carton;Unit cost\r\n"Milk; 1L";111;;dairy;12;Rs. 1,290\r\nSoy Sauce;;;;;\r\nBad;8.96E+12;;;;\r\n;5;;;;\r\nMilk again;111;;;;\r\n';
r = await stock.importProductList(csv);
const milk = (await loadProducts()).find((p) => p.name === 'Milk; 1L');
check('added, known and bad rows', r.added === 1 && r.known === 2 && r.errors.length === 2, r);
check('imported without stock', milk?.quantity === 0 && milk.unitsPerCarton === 12 && milk.unitCost === 1290 && milk.category === 'Dairy', milk);
r = await stock.receiveStock({ name: 'Milk', barcode: '111', quantity: 24, expiryDate: day(5) });
check('its first delivery fills that record', r.record.id === milk.id && (await loadProducts()).filter((p) => p.barcode === '111').length === 1 && r.record.quantity === 24, r);
await stock.undoReceipt(r.undo);
check('undo keeps the product in the list', (await loadProducts()).find((p) => p.id === milk.id)?.quantity === 0);
error = '';
await stock.importProductList('a,b\n1,2').catch((e) => (error = e.message));
check('a file without names is refused', /Name/.test(error));

console.log('Category analysis');
const old = new Date(Date.now() - 60 * 86400000).toISOString();
const p = (id, category, quantity, days, unitCost = 10) => ({ id, name: id, category, quantity, unitCost, expiryDate: days === null ? '' : day(days), scanDate: old });
const sold = (productId, quantity, ago = 5) => ({ productId, type: 'sold', quantity, createdAt: new Date(Date.now() - ago * 86400000).toISOString() });
const list = [p('milk', 'Dairy', 10, 20), p('yogurt', 'Dairy', 20, 20), p('cheese', 'Dairy', 30, 60), p('biscuit', 'Snacks', 250, 59, 80), p('syrup', 'Medicine', 200, 900), p('new', 'Medicine', 5, 100), p('bad', 'Snacks', 50, -2)];
let a = analyzeSales(list, [sold('milk', 150), sold('yogurt', 120), sold('cheese', 30), sold('biscuit', 80), sold('syrup', 30), sold('syrup', 500, 45), sold('bad', 30)], { leadDays: 3 });
const state = (id) => a.rows.find((x) => x.id === id);
check('running low: now, soon, enough', state('milk').state === 'order' && state('yogurt').state === 'soon' && state('yogurt').orderWithin === 2 && state('cheese').state === 'ok', a.rows);
check('will expire unsold: 250 - 80/30 x 60 = 90', state('biscuit').state === 'waste' && state('biscuit').left === 90 && state('biscuit').leftCost === 7200, state('biscuit'));
check('slow: only the last 30 days count', state('syrup').state === 'slow' && state('syrup').sold === 30, state('syrup'));
check('no sales is not called slow; expired stock cannot be sold', state('new').state === 'nosales' && state('bad').stock === 0 && state('bad').state === 'order');
const dairy = a.categories.find((c) => c.name === 'Dairy');
check('category totals', dairy.sold === 300 && dairy.stock === 60 && Math.round(dairy.lasts) === 6 && dairy.toOrder === 2, dairy);
a = analyzeSales([{ ...list[0], scanDate: new Date().toISOString() }], [sold('milk', 14, 1)]);
check('a new product: rate over at least 7 days, not 30', a.rows[0].perDay === 2, a.rows[0]);
check('nothing saved', analyzeSales([], []).rows.length === 0);

console.log(failures ? `\n${failures} FAILED` : '\nAll stock tests passed');
process.exit(failures ? 1 : 0);
