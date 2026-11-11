/**
 * Engine comparison (npm run compare:engines [-- N] to use only the first N images per set):
 * Tesseract.js alone vs the trained date-code model alone vs Auto (both, combined exactly as
 * the app does it: dates from the stronger result, gaps filled from the other, product name
 * from the text of both). Runs offline with the local Tesseract data.
 *
 * Sets: real photos, close-ups of date codes, whole-product photos (date code small).
 * Writes training/engine_comparison.json.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createWorker } from 'tesseract.js';
import { readDateCodesAsync } from '../src/ml/dateCodeReader.js';
import { combineResults } from '../src/services/combineResults.js';
import { readPgm, tessLines, judgeParsed, judgeName } from './lib/evalUtils.mjs';
import { loadEngines } from './lib/engine.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LIMIT = Number(process.argv[2] || 0);
const { ort } = await loadEngines();
const worker = await createWorker('eng', 1, { langPath: path.join(root, 'public/tesseract/lang'), cachePath: path.join(root, 'training', '.tess-cache') });
await worker.setParameters({ preserve_interword_spaces: '1', tessedit_pageseg_mode: '3' });

const sets = [
  ['training/realtest', 'real photos'],
  ['training/testdata', 'close-ups of date codes'],
  ['training/fullscenes', 'whole-product photos'],
];
const report = {};
for (const [dir, name] of sets) {
  if (!fs.existsSync(path.join(root, dir, 'ground_truth.json'))) {
    console.log(`\n${name}: skipped (${dir} not generated)`);
    continue;
  }
  let gts = JSON.parse(fs.readFileSync(path.join(root, dir, 'ground_truth.json'), 'utf8'));
  if (LIMIT) gts = gts.slice(0, LIMIT);
  const tally = {};
  const add = (engine, parsed, gt) => {
    const t = (tally[engine] ??= { dates: 0, correct: 0, 'user-choice': 0, wrong: 0, missed: 0, names: 0, 'full name': 0 });
    for (const r of judgeParsed(parsed, gt.fields)) {
      t.dates++;
      t[r]++;
    }
    if (gt.name) {
      t.names++;
      if (judgeName(parsed.productNameGuess, gt) === 'full') t['full name']++;
    }
  };
  for (const gt of gts) {
    const img = readPgm(path.join(root, dir, `${gt.file}.pgm`));
    const m = { ...(await readDateCodesAsync(ort, img.gray, img.w, img.h)), mode: 'model' };
    const file = ['png', 'jpg'].map((e) => path.join(root, dir, `${gt.file}.${e}`)).find(fs.existsSync);
    const { data } = await worker.recognize(file, {}, { text: true, blocks: true });
    const t = { text: data.text, confidence: data.confidence, lines: tessLines(data), mode: 'normal' };
    add('Tesseract', combineResults([t]).parsed, gt);
    add('Trained model', combineResults([m]).parsed, gt);
    add('Auto (both)', combineResults([m, t]).parsed, gt);
  }
  for (const v of Object.values(tally)) {
    v['usable dates %'] = +((100 * (v.correct + v['user-choice'])) / Math.max(1, v.dates)).toFixed(1);
    if (v.names) v['full name %'] = +((100 * v['full name']) / v.names).toFixed(1);
    else {
      delete v.names;
      delete v['full name'];
    }
  }
  console.log(`\n${name} (${gts.length} images)`);
  console.table(tally);
  report[name] = tally;
}
await worker.terminate();
fs.writeFileSync(path.join(root, 'training', 'engine_comparison.json'), JSON.stringify(report, null, 1));
