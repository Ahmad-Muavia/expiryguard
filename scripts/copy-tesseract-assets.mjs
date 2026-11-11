// Copies the Tesseract.js worker, WASM core and English language data from
// node_modules into public/tesseract so OCR runs fully offline from localhost.
// If anything is missing, the app falls back to Tesseract.js' default CDN.
import { existsSync, mkdirSync, copyFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const nm = join(root, 'node_modules');
const out = join(root, 'public', 'tesseract');

function copy(src, dest) {
  if (!existsSync(src)) {
    console.warn(`[tesseract-assets] missing: ${src}`);
    return false;
  }
  mkdirSync(dirname(dest), { recursive: true });
  copyFileSync(src, dest);
  return true;
}

let ok = true;

// 1. Worker script
ok = copy(join(nm, 'tesseract.js', 'dist', 'worker.min.js'), join(out, 'worker.min.js')) && ok;

// 2. WASM core (all variants – Tesseract picks the right one for the browser)
const coreDir = join(nm, 'tesseract.js-core');
if (existsSync(coreDir)) {
  for (const f of readdirSync(coreDir)) {
    if (/^tesseract-core.*\.(js|wasm)$/.test(f)) copy(join(coreDir, f), join(out, 'core', f));
  }
} else {
  console.warn('[tesseract-assets] tesseract.js-core not found');
  ok = false;
}

// 3. English language data
const langCandidates = [
  join(nm, '@tesseract.js-data', 'eng', '4.0.0_best_int', 'eng.traineddata.gz'),
  join(nm, '@tesseract.js-data', 'eng', '4.0.0', 'eng.traineddata.gz'),
];
const lang = langCandidates.find(existsSync);
ok = (lang ? copy(lang, join(out, 'lang', 'eng.traineddata.gz')) : false) && ok;

console.log(
  ok
    ? '[tesseract-assets] OCR assets copied to public/tesseract (offline OCR enabled)'
    : '[tesseract-assets] some assets missing – OCR will download them from the CDN on first use'
);

// 4. ONNX Runtime Web WebAssembly files (fast inference for the trained date-code model).
// Served from public/ort so nothing is downloaded at run time.
const ortDir = join(nm, 'onnxruntime-web', 'dist');
let ortOk = true;
for (const f of ['ort-wasm-simd-threaded.wasm', 'ort-wasm-simd-threaded.mjs']) {
  ortOk = copy(join(ortDir, f), join(root, 'public', 'ort', f)) && ortOk;
}
console.log(
  ortOk
    ? '[ort-assets] ONNX Runtime files copied to public/ort'
    : '[ort-assets] ONNX Runtime files missing – the app will use its slower built-in JavaScript engine'
);
