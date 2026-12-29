// Storage layer tests: `npm run test:storage`
// Browser storage, as used by the deployed demo (SQL Server: test-sqlserver.mjs).
const mem = new Map();
globalThis.localStorage = {
  getItem: (k) => (mem.has(k) ? mem.get(k) : null),
  setItem: (k, v) => mem.set(k, String(v)),
  removeItem: (k) => mem.delete(k),
};

const { addProduct, loadProducts, updateProduct, deleteProduct, localProductsToImport, loadActions, recordAction } =
  await import('../src/services/storageService.js');

let failures = 0;
function check(name, cond, detail) {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}`, detail ?? '');
  }
}

console.log('Browser storage');
let p = await addProduct({ name: '  Olpers Milk ', mfgDate: '2026-10-07', expiryDate: '2027-01-05', ocrText: 'EXP 05 JAN 27' });
check('add returns a record with id and trimmed name', p.id && p.name === 'Olpers Milk', p);
check('status computed', typeof p.expiryStatus === 'string', p.expiryStatus);
let all = await loadProducts();
check('load returns it', all.length === 1 && all[0].id === p.id, all);
p = await updateProduct(p.id, { name: 'Olpers Full Cream', expiryDate: '2027-01' });
check('update keeps id, changes fields, sets updatedAt', p.name === 'Olpers Full Cream' && p.expiryDate === '2027-01' && p.updatedAt, p);
let threw = false;
try {
  await updateProduct('nope', { name: 'x' });
} catch {
  threw = true;
}
check('update of a missing product throws', threw);
await updateProduct(p.id, { quantity: 5 });
await recordAction(p.id, { type: 'sold', quantity: 2 });
check('a sale lowers the quantity and is recorded', (await loadProducts())[0].quantity === 3 && (await loadActions())[0].type === 'sold', await loadActions());
threw = false;
try {
  await recordAction(p.id, { type: 'sold', quantity: 9 });
} catch {
  threw = true;
}
check('more than the stock cannot be sold', threw && (await loadProducts())[0].quantity === 3);
await deleteProduct(p.id);
check('delete removes it and its history', (await loadProducts()).length === 0 && (await loadActions()).length === 0);
check('no copy offered without SQL Server', localProductsToImport().length === 0);

console.log('Sample products the website used to add');
const { removeOldSamples } = await import('../src/services/storageService.js');
const own = await addProduct({ name: 'Mine', batchNo: 'DEMO-X', quantity: 5 });
const sample = await addProduct({ name: 'Sample', batchNo: 'DEMO-001', quantity: 5 });
await recordAction(own.id, { type: 'sold', quantity: 1 });
await recordAction(sample.id, { type: 'sold', quantity: 1 });
removeOldSamples();
check('nothing removed in a browser that never got samples', (await loadProducts()).length === 2);
localStorage.setItem('expiryguard.demoStock.v1', 'x');
removeOldSamples();
check('samples and their history removed, own products kept', (await loadProducts()).map((p) => p.name).join() === 'Mine' && (await loadActions()).map((a) => a.productId).join() === own.id);
check('done once', localStorage.getItem('expiryguard.demoStock.v1') === null);

console.log(failures ? `\n${failures} FAILED` : '\nAll storage tests passed');
process.exit(failures ? 1 : 0);
