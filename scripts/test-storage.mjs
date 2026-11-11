// Storage layer tests: `npm run test:storage`
// Browser-storage mode (no Supabase keys) and the scan-history record. The cloud mode needs a real
// Supabase project and is checked by hand (see README, "Cloud database").
const mem = new Map();
globalThis.localStorage = {
  getItem: (k) => (mem.has(k) ? mem.get(k) : null),
  setItem: (k, v) => mem.set(k, String(v)),
  removeItem: (k) => mem.delete(k),
};

const { addProduct, loadProducts, updateProduct, deleteProduct, buildScanRecord, localProductsToImport, getPhotoUrl } =
  await import('../src/services/storageService.js');
const { parseText } = await import('../src/services/dateParser.js');
const { isCloudConfigured } = await import('../src/services/supabaseClient.js');

let failures = 0;
function check(name, cond, detail) {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}`, detail ?? '');
  }
}

console.log('Browser storage (no cloud keys)');
check('cloud not configured in Node', !isCloudConfigured);
let p = await addProduct({ name: '  Olpers Milk ', mfgDate: '2026-10-07', expiryDate: '2027-01-05', ocrText: 'EXP 05 JAN 27' }, { photo: 'data:x', scan: {} });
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
await deleteProduct(p.id);
check('delete removes it', (await loadProducts()).length === 0);
check('no import offered without a cloud account', localProductsToImport().length === 0);
check('no photo link without a cloud account', (await getPhotoUrl({ photoPath: 'a/b.jpg' })) === null);

console.log('Scan history record');
const parsed = parseText('MFG 021026 EXP 020627 09:02', { today: '2026-11-11' });
parsed.productNameGuess = 'Peek Freans Sandwich';
const analysis = { ocr: { text: 'MFG 021026 EXP 020627 09:02', confidence: 88, mode: 'model' }, parsed };
let rec = buildScanRecord(analysis, { name: 'Peek Freans Sandwich', mfgDate: '2026-10-02', expiryDate: '2027-06-02', bestBeforeDate: '' }, 'camera');
check('detected dates recorded', rec.detected.mfgDate === '2026-10-02' && rec.detected.expiryDate === '2027-06-02', rec.detected);
check('nothing corrected when saved as read', Object.keys(rec.corrections).length === 0, rec.corrections);
check('candidates and OCR kept', rec.candidates.length === 2 && rec.ocr_text.includes('021026') && rec.engine === 'model' && rec.ocr_confidence === 88, rec);
rec = buildScanRecord(analysis, { name: 'Peek Freans Lemon', mfgDate: '2026-10-02', expiryDate: '2027-06-20', bestBeforeDate: '' }, 'upload');
check('corrections list the changed fields only', JSON.stringify(Object.keys(rec.corrections).sort()) === JSON.stringify(['expiryDate', 'name']), rec.corrections);
check('correction has detected and saved value', rec.corrections.expiryDate.detected === '2027-06-02' && rec.corrections.expiryDate.saved === '2027-06-20', rec.corrections);
const amb = parseText('PKD 05/03/2026', { today: '2026-11-11' });
rec = buildScanRecord({ ocr: {}, parsed: amb }, { name: 'X', mfgDate: '2026-03-05' }, 'camera');
check('packed-on date fills the manufacturing field', rec.detected.mfgDate === '2026-03-05', rec.detected);
rec = buildScanRecord({ ocr: { text: '' }, parsed: { candidates: [], fields: {}, warnings: [] } }, { name: 'Tea', expiryDate: '2027-01-01' }, 'manual');
check('manual entry: no corrections recorded', Object.keys(rec.corrections).length === 0 && rec.source === 'manual', rec);

console.log(failures ? `\n${failures} FAILED` : '\nAll storage tests passed');
process.exit(failures ? 1 : 0);
