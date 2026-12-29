/**
 * Unit tests for the scan logic around the OCR engines (fast, no images):
 * product-name suggestions, live auto-detect decisions, and combining two engines' results.
 * Run with: npm run test:scan
 */
import { tidyModelText, suggestProductNames } from '../src/services/productName.js';
import { createLiveDetector } from '../src/services/liveDetector.js';
import { addLater, addZoom, combineResults, needsZoom, sureExpiry } from '../src/services/combineResults.js';
import { parseText } from '../src/services/dateParser.js';
import { rotateGray, mapResultBoxes } from '../src/ml/imageTransforms.js';
import { filter2d } from '../src/ml/windowFilter.js';
import { enlargeIfSmall, createAngleCycle, findUpright, isUpright, LIVE_ANGLES } from '../src/services/robustRead.js';
import { readAgain, readZoomed, zoomBoxes, zoomWindows, voteDates } from '../src/services/zoomRead.js';
import { createLiveReader } from '../src/services/liveReader.js';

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
  check('live: a blurred straight frame is soon followed by another one', LIVE_ANGLES.every((a, i) => [0, 1, 2].some((k) => LIVE_ANGLES[(i + k) % LIVE_ANGLES.length] === 0)), LIVE_ANGLES);
}

console.log('Photos lying sideways or upside down');
{
  // a bright mark in the top left corner shows the position; only then is the text readable
  const w = 1200;
  const h = 1000;
  const photo = new Float32Array(w * h);
  for (let y = 0; y < 90; y++) photo.fill(255, y * w, y * w + 90);
  const read = async ({ gray, w: W, h: H }) => (gray[0] === 255 && gray[(H - 1) * W] !== 255 && gray[W - 1] !== 255
    ? { text: 'EXP 10/2028', confidence: 95, lines: [line('EXP 10/2028', 600, 20, { conf: 95 })] }
    : { text: '4 .4-24', confidence: 60, lines: [line('4 .4-24', 600, 20, { conf: 60 })] });
  const upright = { gray: photo, w, h };
  check('clearly read text is upright, a doubtful "date" is not', isUpright(await read(upright), upright) && !isUpright(await read({ gray: new Float32Array(4), w: 2, h: 2 }), upright));
  for (const [name, turnedBy, back] of [['sideways', 90, -90], ['sideways, the other way', -90, 90], ['upside down', 180, 180]]) {
    const lying = rotateGray(photo, w, h, turnedBy);
    const found = await findUpright(read, lying, await read(lying));
    check(`${name}: turned back exactly`, found?.angle === back && found.frame.w === w && found.frame.h === h && found.reading.text === 'EXP 10/2028', found?.angle);
  }
  check('no text in any position: nothing is turned', (await findUpright(async () => ({ text: '', confidence: 0, lines: [] }), upright, { confidence: 0, lines: [] })) === null);
}

console.log('Largest / smallest value around every pixel (WebAssembly and plain JavaScript)');
{
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  let same = 0;
  let right = 0;
  let n = 0;
  for (const [w, h] of [[1, 1], [7, 3], [33, 18], [64, 41]]) for (const r of [1, 2, 5, 9]) for (const isMax of [true, false]) {
    const src = Float32Array.from({ length: w * h }, () => 255 * random());
    const js = filter2d(src, w, h, r, isMax, false);
    const fast = filter2d(src, w, h, r, isMax);
    const slow = src.map((_, i) => {
      const [x, y] = [i % w, Math.floor(i / w)];
      let best = src[i];
      for (let v = Math.max(0, y - r); v <= Math.min(h - 1, y + r); v++) for (let u = Math.max(0, x - r); u <= Math.min(w - 1, x + r); u++) {
        best = isMax ? Math.max(best, src[v * w + u]) : Math.min(best, src[v * w + u]);
      }
      return best;
    });
    n++;
    right += js.every((v, i) => v === slow[i]);
    same += fast.every((v, i) => v === js[i]);
  }
  check('equal to looking at every pixel of the window', right === n, [right, n]);
  check('WebAssembly gives the same values', same === n, [same, n]);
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

  // the whole zoom, with a made-up reader that finds the same text in every window
  const frame = { gray: new Float32Array(W * H).fill(200), w: W, h: H };
  const label = [line('EXP:', 600, 20)];
  const zoomWith = async (lines, found, opts) => {
    let windows = 0;
    const out = await readZoomed(async () => ({ lines: found(++windows) }), frame, lines, opts);
    return { windows, text: out ? texts(out) : '' };
  };
  const all = zoomBoxes(label, W, H).reduce((k, b) => k + zoomWindows(b, W, H).length, 0);
  let z = await zoomWith(label, () => [word('MFG-11/2026', 160, 40), word('EXP-10/2028', 160, 110)]);
  check('both dates certain: stops after the first windows', z.windows === 8 && z.text === 'MFG: 11/2026 | EXP: 10/2028', z);
  z = await zoomWith(label, () => [word('EXP-10/2028', 160, 40)]);
  check('only the expiry date: a few more windows, not all of them', z.windows === 16 && z.windows < all && z.text === 'EXP: 10/2028', [z, all]);
  z = await zoomWith(label, () => [word('EXP-10/2028', 160, 40)], { more: new Promise(() => {}) });
  check('place known: does not wait for the other engine', z.text === 'EXP: 10/2028', z);
  z = await zoomWith([], () => [word('EXP-10/2028', 160, 40)], { more: Promise.resolve(label) });
  check('place unknown: uses the lines of the other engine', z.windows === 16 && z.text === 'EXP: 10/2028', z);

  check('zoom when no expiry date was read', needsZoom(parseText('MFG 01/2026')));
  const shifted = parseText('05 JAN 27\nEXP:07 OCT 26\nMFG: 2110 (18:39:15)');
  shifted.candidates.forEach((c) => (c.lowConfidence = true));
  check('no zoom when the print is shifted against its labels', !needsZoom(shifted));
  r = voteDates([win([word('MFG 05 JAN', 60, 10)]), win([word('MFG 05 JAN', 60, 10)])], W, H);
  check('a date without its year is not guessed from a window', r.lines.length === 0, texts(r));
  check('no zoom when both dates are clear', !needsZoom(parseText('MFG 01/2026 EXP 01/2028')));
  const tess = { mode: 'normal', confidence: 40, lines: [word('EXP-10/2022', 60, 40, 0)], text: 'EXP-10/2022' };
  const c = addZoom(combineResults([tess]), { text: '', ...voteDates([good, good], W, H) });
  const v = (k) => c.parsed.candidates.find((x) => x.id === c.parsed.fields[k])?.interpretations[0].value;
  check('zoomed dates replace a doubtful first reading', v('exp') === '2028-10' && v('mfg') === '2026-11', c.parsed.fields);
}

console.log('Live camera: look closer, then confirm');
{
  const [W, H] = [1920, 1080];
  const full = { gray: new Float32Array(W * H).fill(200), w: W, h: H };
  const at = (text, y) => ({ ...line(text, y, 20), words: text.split(' ').map((t) => ({ text: t, confidence: 95, bbox: { x0: 100, y0: y, x1: 300, y1: y + 20 } })) });
  // a made-up reader: `whole` is seen in the picture, `close` in every enlarged window
  const camera = (whole, close) => {
    const calls = { whole: 0, windows: 0 };
    const next = createLiveReader(async (f, { mode }) => {
      if (mode !== 'whole') return calls.whole++, { text: whole, confidence: 95, lines: [at(whole, 400)] };
      calls.windows++;
      return { text: close(), confidence: 95, lines: [{ ...at(close(), 40), bbox: { x0: 160, y0: 40, x1: 360, y1: 80 }, words: close().split(' ').map((t) => ({ text: t, confidence: 95, bbox: { x0: 160, y0: 40, x1: 360, y1: 80 } })) }] };
    });
    return { calls, next: async () => { Object.assign(calls, { whole: 0, windows: 0 }); return next(full); } };
  };
  const expiry = (r) => r.parsed.candidates.find((x) => x.id === (r.parsed.fields.exp || r.parsed.fields.bb))?.interpretations[0].value;

  let cam = camera('EXP 10/2028', () => 'EXP 10/2028');
  let r = await cam.next();
  check('date legible at once: no windows', expiry(r) === '2028-10' && cam.calls.windows === 0, cam.calls);
  check('boxes are in pixels of the full camera picture', r.result.lines[0].bbox.y0 === 600, r.result.lines[0].bbox);
  r = await cam.next();
  check('second picture: only the place of the date is read', r.again && expiry(r) === '2028-10' && cam.calls.whole === 0 && cam.calls.windows === 4, cam.calls);

  let shown = 'EXP 10/2028';
  cam = camera('EXP:', () => shown);
  r = await cam.next();
  check('only a label legible: a few windows find the date', !r.again && expiry(r) === '2028-10' && cam.calls.windows > 0 && cam.calls.windows <= 24, cam.calls);
  shown = 'EXP 11/2028';
  r = await cam.next();
  check('another date in the second picture: not confirmed, read in full', !r.again && cam.calls.whole === 1 && expiry(r) === '2028-11', cam.calls);
  shown = 'Net Wt';
  r = await cam.next();
  check('a blurred picture: nothing found', !r.again && !expiry(r), r.parsed.fields);
  shown = 'EXP 11/2028';
  r = await cam.next();
  check('...does not make it forget the date', r.again && expiry(r) === '2028-11' && cam.calls.whole === 0, cam.calls);
  check('a date found again is confirmed at once', createLiveDetector().push(r.parsed, r.again).state === 'ready');
  shown = 'Net Wt';
  cam = camera('EXP:', () => shown);
  await cam.next();
  shown = 'EXP 10/2028';
  r = await cam.next();
  check('only a label in the previous picture: its place is read at once', cam.calls.whole === 0 && cam.calls.windows > 0 && expiry(r) === '2028-10' && !r.again, cam.calls);
  cam = camera('Net Wt 500g', () => 'EXP 10/2028');
  r = await cam.next();
  check('nothing that looks like a date code: no windows', cam.calls.windows === 0 && !r.parsed.candidates.length, cam.calls);
  const date = { value: '2028-10', bbox: { x0: 900, y0: 500, x1: 1000, y1: 530 } };
  check('no text at the place: the date is not confirmed', !(await readAgain(async () => ({ lines: [] }), full, date)));
  // "MFG 10/2025" taken for the expiry date: seen again, but not as an expiry date
  const window = (text) => async () => ({ lines: [{ ...at(text, 40), bbox: { x0: 160, y0: 40, x1: 360, y1: 80 }, words: text.split(' ').map((t) => ({ text: t, confidence: 95, bbox: { x0: 160, y0: 40, x1: 360, y1: 80 } })) }] });
  const past = { ...date, value: '2025-10' };
  check('a manufacturing date is not confirmed as expiry date', (await readAgain(window('MFG 10/2025'), full, past)) === null);
  check('a date in the past is confirmed only with its label', !(await readAgain(window('10/2025'), full, past)) && (await readAgain(window('EXP 10/2025'), full, past)) === true);
  check('a date in the future needs no label', (await readAgain(window('10/2028'), full, date)) === true);
}

console.log('Dates first, product name later');
{
  const model = { mode: 'model', confidence: 97, text: 'EXP 10/2028', lines: [line('EXP 10/2028', 600, 20, { conf: 97 })] };
  const other = { mode: 'normal', confidence: 80, text: 'Golden Farm Rusk\nMFG 11/2026', lines: [line('Golden Farm Rusk', 100, 60), line('MFG 11/2026', 560, 20)] };
  const first = combineResults([model]);
  const exp = first.parsed.fields.exp;
  const later = addLater(first, model, other);
  const value = (k) => later.parsed.candidates.find((x) => x.id === later.parsed.fields[k])?.interpretations[0].value;
  check('the date on screen stays the same one', !!exp && later.parsed.fields.exp === exp && value('exp') === '2028-10', later.parsed.fields);
  check('the product name is added', later.parsed.productNameGuess === 'Golden Farm Rusk', later.parsed.productNameGuess);
  check('a date that only the other engine read is added', value('mfg') === '2026-11', later.parsed.fields);
  check('the text of the other engine is kept', later.ocr.mode === 'model' && later.ocr.alternative.text === other.text, later.ocr);
  check('the other engine failed: the dates stay', addLater(first, model, null).parsed.fields.exp === exp);
  check('certain: with its label and well read', sureExpiry(first.parsed));
  check('not certain: "1.12.26" may be the rest of 31.12.26', !sureExpiry(combineResults([{ ...model, text: '1.12.26', lines: [line('1.12.26', 600, 20)] }]).parsed));
  const guess = { text: 'EXP: 11/2029', confidence: 50, lines: [line('EXP: 11/2029', 600, 20, { conf: 50 })] };
  const old = { text: 'MFG: 02/2015', confidence: 95, lines: [line('MFG: 02/2015', 560, 20, { conf: 95 })] };
  check('a manufacturing date 13 years earlier belongs to something else', !addZoom(first, old).parsed.fields.mfg && !addLater(first, model, { ...old, mode: 'normal' }).parsed.fields.mfg);
  check('an uncertain closer look does not replace a certain date', addZoom(first, guess).parsed.fields.exp === exp);
}

console.log(failed ? `\n${failed} test(s) failed` : '\nAll scan-logic tests passed');
process.exit(failed ? 1 : 0);
