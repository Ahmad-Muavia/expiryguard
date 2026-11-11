/**
 * Real-photo test: the user's photos of real date codes (training/realtest/web, kept out of git),
 * read exactly as the app reads an uploaded photo: trained model (with tilt retry and enlarging)
 * + Tesseract, combined.
 *
 *   node scripts/test-real-photos.mjs [--no-retry] [--verbose]
 *
 * Per true date: correct (right date, right role) | role (right date, MFG/EXP role swapped) |
 * choice (offered for the user to pick, DD/MM vs MM/DD) | missed. Also counted: invented dates
 * (a selected date that is not on the pack) - these matter most.
 * Note: Tesseract runs without the app's canvas "enhance" step (browser only).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createWorker } from 'tesseract.js';
import { readDateCodesAsync } from '../src/ml/dateCodeReader.js';
import { combineResults } from '../src/services/combineResults.js';
import { readRobust } from '../src/services/robustRead.js';
import { readPgm, tessLines } from './lib/evalUtils.mjs';
import { loadEngines } from './lib/engine.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(root, 'training/realtest/web');
const retry = !process.argv.includes('--no-retry');
const verbose = process.argv.includes('--verbose');
if (!fs.existsSync(path.join(dir, 'ground_truth.json'))) {
  console.log('No real photos in training/realtest/web - skipped.');
  process.exit(0);
}
const only = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1] : null;
const photos = JSON.parse(fs.readFileSync(path.join(dir, 'ground_truth.json'), 'utf8')).photos.filter((p) => !only || p.file.includes(only));
const { ort } = await loadEngines();
const worker = await createWorker('eng', 1, { langPath: path.join(root, 'public/tesseract/lang'), cachePath: path.join(root, 'training/.tess-cache') });

const roleOf = (field) => (field === 'mfg' || field === 'pkd' ? 'start' : 'end');
const matches = (truth, value) => (truth.startsWith('*') ? value.slice(4) === truth.slice(1) : value === truth);

const tally = { correct: 0, role: 0, choice: 0, missed: 0, invented: 0, dates: 0 };
console.log(`Real photos (${photos.length}), tilt retry ${retry ? 'on' : 'off'}\n`);
for (const p of photos) {
  const img = readPgm(path.join(dir, `${p.file}.pgm`));
  const read = (f) => readDateCodesAsync(ort, f.gray, f.w, f.h);
  const m = { ...(retry ? await readRobust(read, img) : await read(img)), mode: 'model' };
  const { data } = await worker.recognize(path.join(dir, `${p.file}.png`), {}, { text: true, blocks: true });
  const t = { text: data.text, confidence: data.confidence, lines: tessLines(data), mode: 'normal' };
  const { parsed } = combineResults([m, t]);

  const found = Object.entries(parsed.fields)
    .filter(([, id]) => id)
    .map(([field, id]) => ({ field, c: parsed.candidates.find((x) => x.id === id) }));
  const used = new Set();
  const verdicts = p.dates.map((d) => {
    tally.dates++;
    const accepted = d.either || [d.value];
    for (const { field, c } of found) {
      const values = c.selected !== null ? [c.interpretations[c.selected].value] : c.interpretations.map((i) => i.value);
      if (!values.some((v) => accepted.some((a) => matches(a, v)))) continue;
      used.add(c.id);
      if (roleOf(field) !== d.role) return 'role';
      return c.selected === null && !d.either ? 'choice' : c.selected === null ? 'choice' : 'correct';
    }
    return 'missed';
  });
  verdicts.forEach((v) => tally[v]++);
  const invented = found.filter(({ c }) => !used.has(c.id) && c.selected !== null);
  tally.invented += invented.length;
  const show = found
    .map(({ field, c }) => `${field}=${c.selected !== null ? c.interpretations[c.selected].value : 'ask'}`)
    .join(' ');
  const ok = verdicts.every((v) => v === 'correct' || v === 'choice') && !invented.length;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${p.file.padEnd(18)} ${verdicts.join(',').padEnd(22) || '(no dates on it)'.padEnd(22)} ${
    m.angle ? `[turned ${m.angle}°] ` : ''}${show}${invented.length ? `  INVENTED: ${invented.map(({ c }) => c.raw).join(', ')}` : ''}`);
  if (verbose) console.log('       model:', JSON.stringify(m.lines.map((l) => l.text)).slice(0, 160));
  if (verbose) console.log('       parsed:', parsed.candidates.map((c) => `${c.label || '-'}<${c.labelSource || ''}> ${c.raw}`).join(' | '), parsed.warnings.filter((x) => /label|shift/.test(x)).join(' '));
}
await worker.terminate();
const pct = (n) => `${((100 * n) / Math.max(1, tally.dates)).toFixed(0)}%`;
console.log(`\n${tally.dates} dates: correct ${tally.correct} (${pct(tally.correct)}), user picks DD/MM ${tally.choice}, ` +
  `role swapped ${tally.role}, missed ${tally.missed} (${pct(tally.missed)}); invented dates: ${tally.invented}`);
