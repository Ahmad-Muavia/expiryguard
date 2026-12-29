/**
 * Tests for the trained date-code model and the whole-image reading pipeline
 * (run with: npm run test:model;  add -- --quick to test every 4th image only)
 *
 *  1. Parity: both inference engines must reproduce PyTorch's output on a fixture line: plain
 *     JavaScript exactly, ONNX Runtime Web (8-bit weights) the same text.
 *  2. Close-ups (training/testdata): synthetic photos of date-code areas, held-out seed.
 *  3. Whole products (training/fullscenes): synthetic package photos where the date code is a
 *     small part of the picture, incl. the REAL dot-matrix code pasted onto packages; at photo
 *     size and shrunk to a 1280x720 webcam frame. Dates and product names are scored.
 *  4. Real photos (training/realtest, never used for training), also inverted.
 *
 * Exit code 1 if parity fails or accuracy drops below the thresholds at the bottom.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runModel, ctcDecode } from '../src/ml/convnet.js';
import { readDateCodesAsync, normalizeLine } from '../src/ml/dateCodeReader.js';
import { downscaleGray } from '../src/ml/imageTransforms.js';
import { parseOcrLines } from '../src/services/dateParser.js';
import { readPgm, judgeParsed, judgeName } from './lib/evalUtils.mjs';
import { loadEngines } from './lib/engine.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const QUICK = process.argv.includes('--quick');
let failures = 0;
const { model, ort } = await loadEngines();
console.log(`Model: ${model.spec.name}, ${model.spec.layers.length} layers, ${model.spec.numWeights} weights, trained ${model.spec.trainedSteps} steps${QUICK ? ' (quick run: every 4th image)' : ''}`);

// ---------------------------------------------------------------- 1. parity
{
  // a candidate model (MODEL_DIR) is checked against its own fixture, written next to it at export
  const fxPath = process.env.MODEL_DIR ? path.resolve(root, process.env.MODEL_DIR, 'parity_fixture.json') : path.join(root, 'training', 'parity_fixture.json');
  const fx = JSON.parse(fs.readFileSync(fxPath, 'utf8'));
  const input = normalizeLine(Float32Array.from(fx.pixels));
  for (const [name, out, limit, exact] of [['JavaScript engine', runModel(model, input, fx.width), 1e-3, true], ['ONNX Runtime, 8-bit', await ort.infer(input, fx.width), 0.1, false]]) {
    let maxDiff = 0;
    fx.probs_first_rows.forEach((row, t) => row.forEach((p, k) => {
      maxDiff = Math.max(maxDiff, Math.abs(p - out.probs[t * out.K + k]));
    }));
    const argmax = [];
    for (let t = 0; t < out.T; t++) {
      let b = 0;
      for (let k = 1; k < out.K; k++) if (out.probs[t * out.K + k] > out.probs[t * out.K + b]) b = k;
      argmax.push(b);
    }
    const other = argmax.filter((v, i) => v !== fx.argmax[i]).length;
    const text = ctcDecode(model, out).map((c) => c.char).join('').trim();
    const ok = maxDiff < limit && argmax.length === fx.argmax.length && text === fx.text && !(exact && other);
    if (!ok) failures++;
    console.log(`[parity, ${name}] ${ok ? 'PASS' : 'FAIL'}  max prob diff ${maxDiff.toExponential(2)}, ${other} of ${argmax.length} steps differ, read "${text}" (truth "${fx.text}")`);
  }
}

// ---------------------------------------------------------------- 2-4. end-to-end
const pct = (n, d) => +((100 * n) / Math.max(1, d)).toFixed(1);

async function runSet(dir, label, { invert = false, fitWebcam = false, verbose = false } = {}) {
  const gtFile = path.join(dir, 'ground_truth.json');
  if (!fs.existsSync(gtFile)) {
    console.log(`\n[${label}] skipped (no ${path.relative(root, gtFile)})`);
    return null;
  }
  let gts = JSON.parse(fs.readFileSync(gtFile, 'utf8'));
  if (QUICK && gts.length > 8) gts = gts.filter((_, i) => i % 4 === 0);
  const dates = {};
  const names = { full: 0, partial: 0, none: 0, n: 0 };
  const errors = [];
  const t0 = Date.now();
  for (const gt of gts) {
    let img = readPgm(path.join(dir, `${gt.file}.pgm`));
    if (invert) for (let i = 0; i < img.gray.length; i++) img.gray[i] = 255 - img.gray[i];
    if (fitWebcam) {
      const f = Math.max(img.w / 1280, img.h / 720);
      if (f > 1) img = downscaleGray(img.gray, img.w, img.h, f);
    }
    const ocr = await readDateCodesAsync(ort, img.gray, img.w, img.h);
    const parsed = parseOcrLines(ocr.lines, { overallConfidence: ocr.confidence });
    const res = judgeParsed(parsed, gt.fields);
    for (const group of ['all', gt.kind === 'real' ? 'real code' : gt.style || gt.kind || 'real']) {
      dates[group] ??= { dates: 0, correct: 0, 'user-choice': 0, wrong: 0, missed: 0 };
      for (const r of res) {
        dates[group].dates++;
        dates[group][r]++;
      }
    }
    if (gt.name) {
      names.n++;
      names[judgeName(parsed.productNameGuess, gt)]++;
    }
    if (res.some((r) => r === 'wrong' || r === 'missed')) errors.push({ file: gt.file, res, truth: gt.lines, read: ocr.lines.map((l) => l.text) });
    if (verbose) console.log(`  ${gt.file}: ${res.join(', ')}  read ${JSON.stringify(ocr.lines.map((l) => l.text))}`);
  }
  for (const v of Object.values(dates)) {
    v['auto-correct %'] = pct(v.correct, v.dates);
    v['usable %'] = pct(v.correct + v['user-choice'], v.dates);
  }
  console.log(`\n[${label}] ${gts.length} images, ${((Date.now() - t0) / gts.length).toFixed(0)} ms/image (one thread)`);
  console.table(dates);
  if (names.n) console.log(`  product name: full name ${names.full}/${names.n} (${pct(names.full, names.n)}%), brand or product only ${names.partial}, not found ${names.none}`);
  if (errors.length && !verbose) {
    errors.slice(0, 4).forEach((e) => console.log(`  e.g. ${e.file} ${e.res.join(',')}\n      truth ${JSON.stringify(e.truth)}\n      read  ${JSON.stringify(e.read.slice(0, 6))}`));
  }
  return { dates, names };
}

const closeUps = await runSet(path.join(root, 'training', 'testdata'), 'close-ups of date codes (synthetic, held-out)');
const full = await runSet(path.join(root, 'training', 'fullscenes'), 'whole-product photos');
const fullCam = await runSet(path.join(root, 'training', 'fullscenes'), 'whole-product photos at webcam size (1280x720)', { fitWebcam: true });
const real = await runSet(path.join(root, 'training', 'realtest'), 'real photos', { verbose: true });
const realInv = await runSet(path.join(root, 'training', 'realtest'), 'real photos, inverted (light print on dark)', { verbose: true, invert: true });

// ---------------------------------------------------------------- thresholds
function need(label, value, min) {
  const ok = value >= min;
  if (!ok) failures++;
  console.log(`${ok ? 'pass' : 'FAIL'}: ${label} ${value}% (minimum ${min}%)`);
}
console.log('');
if (closeUps) need('close-ups, usable dates', closeUps.dates.all['usable %'], 84);
if (full) {
  need('whole-product photos, usable dates', full.dates.all['usable %'], 82);
  if (full.dates['real code']) need('whole-product photos with the real dot-matrix code, usable dates', full.dates['real code']['usable %'], 75);
  need('whole-product photos, full product name (trained model alone)', pct(full.names.full, full.names.n), 60);
}
if (fullCam) need('whole-product photos at webcam size, usable dates', fullCam.dates.all['usable %'], 78);
if (real) need('real photos', real.dates.all['usable %'], 100);
if (realInv) need('real photos inverted', realInv.dates.all['usable %'], 100);
console.log(failures ? `\n${failures} check(s) failed` : '\nAll model checks passed');
process.exit(failures ? 1 : 0);
