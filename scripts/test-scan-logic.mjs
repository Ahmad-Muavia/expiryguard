/**
 * Unit tests for the scan logic around the OCR engines (fast, no images):
 * product-name suggestions, live auto-detect decisions, and combining two engines' results.
 * Run with: npm run test:scan
 */
import { tidyModelText, suggestProductNames } from '../src/services/productName.js';
import { createLiveDetector } from '../src/services/liveDetector.js';
import { combineResults } from '../src/services/combineResults.js';
import { parseText } from '../src/services/dateParser.js';
import { rotateGray, mapResultBoxes } from '../src/ml/imageTransforms.js';
import { enlargeIfSmall, createAngleCycle } from '../src/services/robustRead.js';

import { zoomBoxes, zoomWindows, voteDates } from '../src/services/zoomRead.js';
import { needsZoom } from '../src/services/combineResults.js';

let failed = 0;
function check(name, ok, got) {
  if (!ok) failed++;
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : `  (got ${JSON.stringify(got)})`}`);
}

// A line as an OCR engine returns it: text, box, one word per token with a height
const line = (text, y, h, { x = 100, conf = 90 } = {}) => {
  const words = text.split(' ').map((t, i) => ({ text: t, confidence: conf, bbox: { x0: x + i * h * 3, y0: y, x1: x + (i + 1) * h * 3, y1: y + h } }));
  return { text, confidence: conf, bbox: { x0: x, y0: y, x1: x + words.length * h * 3, y1: y + h }, words };
};

console.log('Model text tidying');
check('digits in words become letters', tidyModelText('MEHRAN FO0DS') === 'MEHRAN FOODS', tidyModelText('MEHRAN FO0DS'));
check('I inside lower-case words is l', tidyModelText('Va11ey') === 'Valley', tidyModelText('Va11ey'));
check('mixed case normalised', tidyModelText('TomatO KetChup') === 'Tomato Ketchup', tidyModelText('TomatO KetChup'));
check('numbers stay numbers', tidyModelText('Net Wt 500g') === 'Net Wt 500g', tidyModelText('Net Wt 500g'));

console.log('Product name suggestions');
let s = suggestProductNames([{ engine: 'normal', lines: [line('Ingredients: wheat flour, sugar, salt', 400, 14), line('Golden Farm Rusk', 100, 60), line('Net Wt. 250g', 300, 20), line('Rs. 120/-', 350, 20)] }]);
check('largest text wins over packaging text', s[0]?.text === 'Golden Farm Rusk', s);
check('boilerplate and prices are not suggested', !s.some((x) => /Ingredients|Net Wt|Rs\./.test(x.text)), s);
s = suggestProductNames([{ engine: 'normal', lines: [line('Royal Taste', 100, 50, { x: 120 }), line('Corn Flakes', 160, 48, { x: 110 })] }]);
check('two stacked lines offered joined', s.some((x) => x.text === 'Royal Taste Corn Flakes'), s);
s = suggestProductNames([{ engine: 'normal', lines: [line('NOOR', 100, 60), line('BASMATI RICE 5kg', 300, 30)] }], { knownNames: ['Noor Basmati Rice'] });
check('a product saved before is matched first', s[0]?.text === 'Noor Basmati Rice' && /saved before/.test(s[0].reason), s);
s = suggestProductNames([
  { engine: 'model', lines: [line('GREEN LEAF PEANUT BUTTER', 100, 72)] },
  { engine: 'normal', lines: [line('GREEN LEAF ANUT BUTTER', 100, 50)] },
]);
check('a cut-off Tesseract reading does not replace the complete one', s[0]?.text === 'GREEN LEAF PEANUT BUTTER', s);
s = suggestProductNames([
  { engine: 'model', lines: [line('Sunny Dav Tea', 100, 72)] },
  { engine: 'normal', lines: [line('Sunny Day Tea', 100, 50)] },
]);
check('agreeing readings use the dictionary spelling', s[0]?.text === 'Sunny Day Tea' && s.length === 1, s);
check('no text, no suggestion', suggestProductNames([{ engine: 'normal', lines: [] }]).length === 0);

console.log('Live auto-detect');
const exp = parseText('EXP 16/12/2027');
const mfgOnly = parseText('MFG 17/06/2026');
const misread = parseText('EXP 16/12/2021');
const none = parseText('Net Wt 500g');
let d = createLiveDetector();
check('nothing found: searching', d.push(none).state === 'searching');
check('first read of a date: not yet ready', d.push(exp).state === 'checking');
check('second identical read: ready', d.push(exp).state === 'ready');
d = createLiveDetector();
d.push(exp);
check('a different second read is not confirmed', d.push(misread).state === 'checking');
d = createLiveDetector({ waitReads: 2 });
d.push(mfgOnly);
check('manufacturing date only: waits for the expiry date', d.push(mfgOnly).state === 'waiting');
d.push(mfgOnly);
check('...then goes ahead with what was found', d.push(mfgOnly).state === 'ready');

console.log('Combining two engines');
const lines = (t) => t.split('\n').map((x, i) => line(x, i * 40, 30));
const model = { text: 'M 17/06/26 ST 183', confidence: 95, lines: lines('M 17/06/26 ST 183'), mode: 'model' };
const tess = { text: 'Golden Farm Rusk\nEXP 16/12/2027', confidence: 80, lines: [line('Golden Farm Rusk', 0, 80), line('EXP 16/12/2027', 120, 20)], mode: 'normal' };
const c = combineResults([model, tess]);
const val = (f) => {
  const cand = c.parsed.candidates.find((x) => x.id === c.parsed.fields[f]);
  return cand && cand.selected !== null ? cand.interpretations[cand.selected].value : null;
};
check('dates found by either engine are both used', val('mfg') === '2026-06-17' && val('exp') === '2027-12-16', c.parsed.fields);
check('name from the engine that read it', c.parsed.productNameGuess === 'Golden Farm Rusk', c.parsed.productNameGuess);
check('no stale "no expiry" warning after merging', !c.parsed.warnings.some((w) => /No expiry/.test(w)), c.parsed.warnings);

console.log('Tilted / small pictures');
{
  // a bright picture with one dark square; turned 25 degrees, its box must map back to the square
  const w = 200, h = 120;
  const g = new Float32Array(w * h).fill(220);
  for (let y = 40; y < 60; y++) for (let x = 90; x < 130; x++) g[y * w + x] = 20;
  const rot = rotateGray(g, w, h, 25);
  let x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1;
  for (let y = 0; y < rot.h; y++) for (let x = 0; x < rot.w; x++) if (rot.gray[y * rot.w + x] < 120) {
    x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x + 1); y1 = Math.max(y1, y + 1);
  }
  check('rotation keeps the whole picture (canvas grows)', rot.w > w && rot.h > h, [rot.w, rot.h]);
  const back = mapResultBoxes({ lines: [{ text: 'x', bbox: { x0, y0, x1, y1 }, words: [] }] }, rot.toSource, w, h).lines[0].bbox;
  const near = (a, b) => Math.abs(a - b) <= 3;
  check('a box found in the turned picture maps back onto the original', near((back.x0 + back.x1) / 2, 110) && near((back.y0 + back.y1) / 2, 50), back);
  check('...keeping its size (no inflation from the turn)', near(back.x1 - back.x0, x1 - x0) && near(back.y1 - back.y0, y1 - y0), [back, x1 - x0, y1 - y0]);
  const big = enlargeIfSmall({ gray: g, w, h });
  check('small pictures are enlarged', big.f > 2 && big.w === Math.round(w * big.f), big.f);
  check('camera-size pictures are not', enlargeIfSmall({ gray: new Float32Array(1280 * 720), w: 1280, h: 720 }).f === 1);
}
{
  const cyc = createAngleCycle([0, -10, 10]);
  check('live: starts straight', cyc.current() === 0);
  check('live: a miss tries the next angle', cyc.update(false) === -10);
  check('live: an angle that finds dates is kept', cyc.update(true) === -10 && cyc.update(false) === -10);
  check('live: ...until it misses twice', cyc.update(false) === 10);
}

console.log('Zooming in on the date code');
{
  const W = 900;
  const H = 1200;
  const boxes = zoomBoxes([line('EXP:', 600, 20), line('Tasty snack', 100, 60)], W, H);
  check('looks at the label, not at other text', boxes.length === 1 && boxes[0].y0 < 600 && boxes[0].y1 > 620 && boxes[0].y0 > 400, boxes);
  check('nothing date-like, no zoom', zoomBoxes([line('Tasty snack', 100, 60)], W, H).length === 0);
  check('windows stay inside the photo', zoomWindows(boxes[0], W, H).every((w) => w.x0 >= 0 && w.y0 >= 0 && w.x1 <= W && w.y1 <= H));

  // a window at (x, y); lines given in window pixels (scale 1), 20 px high text
  const win = (lines, x = 100, y = 500) => ({ win: { x0: x, y0: y, x1: x + 400, y1: y + 100, unit: 20, scale: 1 }, lines });
  const word = (text, x, y, conf = 98) => ({ text, confidence: conf, bbox: { x0: x, y0: y, x1: x + text.length * 10, y1: y + 20 }, words: [{ text, confidence: conf, bbox: { x0: x, y0: y, x1: x + text.length * 10, y1: y + 20 } }] });
  const texts = (r) => r.lines.map((l) => l.text).join(' | ');

  const good = win([word('MFG-11/2026', 60, 10), word('EXP-10/2028', 60, 40)]);
  let r = voteDates([good, good], W, H);
  check('two windows agree: accepted', r.solid && texts(r) === 'MFG: 11/2026 | EXP: 10/2028', texts(r));
  r = voteDates([good, good, win([word('EXP-10/2022', 60, 40, 70)])], W, H);
  check('a misreading at the same place is outvoted', /10\/2028/.test(texts(r)) && !/2022/.test(texts(r)), texts(r));
  r = voteDates([good, win([word('1/2026', 0, 10)])], W, H);
  check('a date cut off by the window is ignored', /11\/2026/.test(texts(r)), texts(r));
  r = voteDates([win([word('MFG.:', 30, 10), word('EXP.:', 30, 45)]), win([word('03.26', 200, 12), word('05.27', 200, 40)]), win([word('03.26', 200, 12), word('05.27', 200, 40)])], W, H);
  check('values in their own column: earlier = MFG, later = EXP', texts(r) === 'MFG: 03.26 | EXP: 05.27', texts(r));
  check('...marked as uncertain', r.lines.every((l) => l.confidence <= 60), r.lines.map((l) => l.confidence));
  r = voteDates([win([word('03.26', 200, 12), word('05.27', 200, 40)])], W, H);
  check('numbers without any label on the pack are not taken for dates', r.lines.length === 0, texts(r));
  r = voteDates([win([word('EXP.31.12.26', 60, 40), word('MFG:', 60, 10)]), win([word('EXP.31.12.26', 60, 40), word('12.26', 200, 80)])], W, H);
  check('a piece of the expiry date is not the manufacturing date', texts(r) === 'EXP: 31.12.26', texts(r));

  check('zoom when no expiry date was read', needsZoom(parseText('MFG 01/2026')));
  const shifted = parseText('05 JAN 27\nEXP:07 OCT 26\nMFG: 2110 (18:39:15)');
  shifted.candidates.forEach((c) => (c.lowConfidence = true));
  check('no zoom when the print is shifted against its labels', !needsZoom(shifted));
  r = voteDates([win([word('MFG 05 JAN', 60, 10)]), win([word('MFG 05 JAN', 60, 10)])], W, H);
  check('a date without its year is not guessed from a window', r.lines.length === 0, texts(r));
  check('no zoom when both dates are clear', !needsZoom(parseText('MFG 01/2026 EXP 01/2028')));
  const tess = { mode: 'normal', confidence: 40, lines: [word('EXP-10/2022', 60, 40, 0)], text: 'EXP-10/2022' };
  const c = combineResults([tess], { zoom: voteDates([good, good], W, H) });
  const v = (k) => c.parsed.candidates.find((x) => x.id === c.parsed.fields[k])?.interpretations[0].value;
  check('zoomed dates replace a doubtful first reading', v('exp') === '2028-10' && v('mfg') === '2026-11', c.parsed.fields);
}

console.log(failed ? `\n${failed} test(s) failed` : '\nAll scan-logic tests passed');
process.exit(failed ? 1 : 0);
