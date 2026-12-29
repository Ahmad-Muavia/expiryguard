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

console.log('Sample stock of the online demo');
const { addDemoStock, addDemoSales, addDemoSpecialCases } = await import('../src/services/sampleData.js');
check('never added on localhost', (await addDemoStock('localhost')) === 0 && (await loadProducts()).length === 0);
await addProduct({ name: 'Mine' });
check('added once on the website, next to own products', (await addDemoStock('demo.example')) === 60 && (await loadProducts()).length === 61);
await deleteProduct((await loadProducts())[0].id);
check('deleted samples do not come back', (await addDemoStock('demo.example')) === 0 && (await loadProducts()).length === 60);

const before = (await loadProducts()).reduce((s, p) => s + p.quantity, 0);
check('sales and special cases never on localhost', (await addDemoSales('localhost')) + (await addDemoSpecialCases('localhost')) === 0);
check('past sales do not change the stock', (await addDemoSales('demo.example')) > 250 && (await loadProducts()).reduce((s, p) => s + p.quantity, 0) === before);
await addDemoSpecialCases('demo.example');
const types = new Set((await loadActions()).map((a) => a.type));
check('special cases once, with every kind of movement', (await loadProducts()).length === 68 && ['sold', 'removed', 'returned', 'received', 'done'].every((t) => types.has(t)) && (await addDemoSpecialCases('demo.example')) === 0, [...types]);

console.log(failures ? `\n${failures} FAILED` : '\nAll storage tests passed');
process.exit(failures ? 1 : 0);
