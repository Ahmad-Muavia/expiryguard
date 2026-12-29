// Quick regression tests for the date parser: `npm run test:parser`
import { parseText, parseOcrLines } from '../src/services/dateParser.js';

let failures = 0;
function check(name, cond, detail) {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}`, detail ?? '');
  }
}
const field = (r, type) => {
  const c = r.candidates.find((x) => x.id === r.fields[type]);
  if (!c) return null;
  return c.selected === null ? { ambiguous: c.interpretations.map((i) => i.value) } : c.interpretations[c.selected].value;
};

console.log('Labelled numeric dates');
let r = parseText('MFG: 12/05/2025\nEXP: 11/05/2027');
check('mfg read day-first by default', field(r, 'mfg') === '2025-05-12', field(r, 'mfg'));
check('exp read day-first by default', field(r, 'exp') === '2027-05-11', field(r, 'exp'));
check('month-first reading still offered', r.candidates[0].interpretations.length === 2 && r.candidates[0].dayFirstDefault, r.candidates[0]);

console.log('Ambiguity resolved by other date on label');
r = parseText('MFG: 25/05/2025\nEXP: 11/05/2027');
check('mfg DMY', field(r, 'mfg') === '2025-05-25', field(r, 'mfg'));
check('exp inferred DMY', field(r, 'exp') === '2027-05-11', field(r, 'exp'));
check('resolvedBy set', !!r.candidates[1].resolvedBy);

console.log('ISO + text formats');
r = parseText('Best Before 2026-06-12\nPacked on 12 JUN 2025');
check('bb iso', field(r, 'bb') === '2026-06-12', field(r, 'bb'));
check('pkd text', field(r, 'pkd') === '2025-06-12', field(r, 'pkd'));

r = parseText('USE BY JUNE 12, 2026');
check('MMM DD, YYYY', field(r, 'exp') === '2026-06-12', field(r, 'exp'));

r = parseText('EXP JUN 2026');
check('MMM YYYY month precision', field(r, 'exp') === '2026-06', field(r, 'exp'));

r = parseText('EXP. 06/2027  MFG. 01/2025');
check('MM/YYYY exp', field(r, 'exp') === '2027-06', field(r, 'exp'));
check('MM/YYYY mfg', field(r, 'mfg') === '2025-01', field(r, 'mfg'));

r = parseText('EXP 06/27');
check('MM/YY labelled', field(r, 'exp') === '2027-06', field(r, 'exp'));
r = parseText('Price 12.50');
check('unlabelled 12.50 ignored', r.candidates.length === 0, r.candidates);

r = parseText('DOM 2025.03.14 EXPIRY DATE 2027.03.13');
check('YYYY.MM.DD dom', field(r, 'mfg') === '2025-03-14', field(r, 'mfg'));
check('YYYY.MM.DD exp', field(r, 'exp') === '2027-03-13', field(r, 'exp'));

console.log('OCR noise');
r = parseText('EXP:12/O6/2O26');
check('O->0 fix', !!field(r, 'exp')?.ambiguous || field(r, 'exp'), field(r, 'exp'));
r = parseText('BEST BEFORE 15 0CT 2026');
check('0CT fix', field(r, 'bb') === '2026-10-15', field(r, 'bb'));
r = parseText('EXPORTED BY ACME 2026');
check('EXPORT not a label', r.fields.exp === null);

console.log('Dot-matrix bottle codes');
r = parseText('M 17/06/26 ST 183.81 RS 1205 01:34\nE 16/12/27 1.5L F7 B 1207-1210');
check('M label', field(r, 'mfg') === '2026-06-17', field(r, 'mfg'));
check('E label', field(r, 'exp') === '2027-12-16', field(r, 'exp'));
check('B batch not a date', r.candidates.length === 2, r.candidates.map((c) => c.raw));
r = parseText('W AT/06/26 ST 483 84 RS 1205');
check('AT/06/26 corrected to 17/06/26', r.candidates[0]?.interpretations[0].value === '2026-06-17', r.candidates);
check('correction flagged', r.candidates[0]?.corrected && r.candidates[0]?.lowConfidence);
r = parseText('PRICE A5/B0/CD');
check('nonsense not corrected', r.candidates.length === 0, r.candidates);
r = parseText('Made in USA 2025');
check('no false labels', r.candidates.length === 0 && r.fields.mfg === null);

console.log('MFG before EXP resolves ambiguity');
r = parseText('MFG 2026-03-01\nEXP 02/04/2026');
// 02/04/2026 = 2 Apr (after) or Feb 4 (before mfg) -> must be 2 Apr
check('exp resolved by mfg', field(r, 'exp') === '2026-04-02', field(r, 'exp'));

console.log('No expiry');
r = parseText('Organic Green Tea\nNet wt 100g');
check('no exp', r.fields.exp === null && r.warnings.some((w) => /No expiry/.test(w)));
check('name guess', r.productNameGuess === 'Organic Green Tea', r.productNameGuess);

console.log('Column layout using bounding boxes');
const w = (text, x0, y0, conf = 90) => ({ text, confidence: conf, bbox: { x0, y0, x1: x0 + text.length * 10, y1: y0 + 20 } });
r = parseOcrLines([
  { words: [w('MFG', 0, 0), w('EXP', 200, 0)] },
  { words: [w('01/2025', 0, 30), w('12/2026', 200, 30, 40)] },
]);
check('col mfg', field(r, 'mfg') === '2025-01', field(r, 'mfg'));
check('col exp', field(r, 'exp') === '2026-12', field(r, 'exp'));
check('low confidence flagged', r.candidates[1].lowConfidence === true);

console.log('Pakistani label formats');
r = parseText('Mfg. Date: 01-2025\nExp. Date: 12-2027');
check('DRAP MM-YYYY mfg', field(r, 'mfg') === '2025-01', field(r, 'mfg'));
check('DRAP MM-YYYY exp', field(r, 'exp') === '2027-12', field(r, 'exp'));
r = parseText('MFG.DATE 02/06/28 BEST BY 01/07/28 250 G');
check('MFG.DATE + BEST BY mfg', field(r, 'mfg') === '2028-06-02', field(r, 'mfg'));
check('MFG.DATE + BEST BY bb', field(r, 'bb') === '2028-07-01', field(r, 'bb'));
r = parseText('E 27-APR-2025 2V8-264 B.NO 9ER12P');
check('single-letter E + month name', field(r, 'exp') === '2025-04-27', field(r, 'exp'));
r = parseText('M 22APR29');
check('single-letter M + DDMMMYY', field(r, 'mfg') === '2029-04-22', field(r, 'mfg'));
r = parseText('EXP 170626 L2 14:22');
check('compact DDMMYY after label', field(r, 'exp') === '2026-06-17', field(r, 'exp'));
r = parseText('L 170626');
check('compact without date label ignored', r.candidates.length === 0, r.candidates);
r = parseText('PKD: 25-12-21\nBEST BEFORE 24-12-22');
check('PKD + BEST BEFORE', field(r, 'pkd') === '2021-12-25' && field(r, 'bb') === '2022-12-24', [field(r, 'pkd'), field(r, 'bb')]);
r = parseText('MFD. JUL-20\nBEST BEFORE: SEP-20');
check('MMM-YY month precision', field(r, 'mfg') === '2020-07' && field(r, 'bb') === '2020-09', [field(r, 'mfg'), field(r, 'bb')]);
r = parseText('Packing Date: 12-01-2026\nExpiry Date: 11-01-2028');
check('ambiguous pair read day-first', field(r, 'pkd') === '2026-01-12' && field(r, 'exp') === '2028-01-11', [field(r, 'pkd'), field(r, 'exp')]);
check('day-first default explained', /Pakistan/.test(r.candidates[0].resolvedBy || ''), r.candidates[0].resolvedBy);
r = parseText('Retail Price Rs. 50/- B 1207-1210 ST 183.81 01:34');
check('prices, batch and time are not dates', r.candidates.length === 0, r.candidates.map((c) => c.raw));
r = parseText('MFG: JAN 2026 EXP: JUL 2027');
check('oil MMM YYYY pair', field(r, 'mfg') === '2026-01' && field(r, 'exp') === '2027-07', [field(r, 'mfg'), field(r, 'exp')]);
r = parseText('USE BEFORE 11.2027');
check('MM.YYYY use before', field(r, 'exp') === '2027-11', field(r, 'exp'));


r = parseText('MFD.06.2029 EXP 07.2029');
check('label directly followed by "." then MM.YYYY', field(r, 'mfg') === '2029-06' && field(r, 'exp') === '2029-07', [field(r, 'mfg'), field(r, 'exp')]);
r = parseText('M 17/ 11/2025 REG NO 433234');
check('single-letter label with stray OCR space', field(r, 'mfg') === '2025-11-17', field(r, 'mfg'));
r = parseText('MFG EXP\n2028-11-20 2029-05-21');
check('column layout pairs dates with labels in order', field(r, 'mfg') === '2028-11-20' && field(r, 'exp') === '2029-05-21', [field(r, 'mfg'), field(r, 'exp')]);

r = parseText('MANUFACTURED ON: FE3-26 EXP AU6-27');
check('month look-alikes FE3/AU6 in date context', field(r, 'mfg') === '2026-02' && field(r, 'exp') === '2027-08', [field(r, 'mfg'), field(r, 'exp')]);
r = parseText('FE3 SALE');
check('look-alike fix only before a year', r.candidates.length === 0, r.candidates);

console.log('International formats: every separator, US / global / Asian order, month spellings');
const anyField = (r) => field(r, 'exp') ?? field(r, 'bb') ?? field(r, 'mfg');
const intl = [
  ['EXP 16/11/2027', '2027-11-16'], ['EXP 16-11-2027', '2027-11-16'], ['EXP 16.11.2027', '2027-11-16'],
  ['EXP 16 11 2027', '2027-11-16'], ['EXP 16 11 27', '2027-11-16'], ['EXP 11/16/2027', '2027-11-16'],
  ['EXP 11-16-27', '2027-11-16'], ['EXP 2027.11.16', '2027-11-16'], ['EXP 2027 11 16', '2027-11-16'],
  ['EXP 2027/11/16', '2027-11-16'], ['EXP 20271116', '2027-11-16'],
  ['EXP 16 NOV 2027', '2027-11-16'], ['EXP 16 Nov 2027', '2027-11-16'], ['EXP 16 nov 2027', '2027-11-16'],
  ['EXP 16 NOVEMBER 2027', '2027-11-16'], ['EXP 16 November 2027', '2027-11-16'], ['exp 16 november 2027', '2027-11-16'],
  ['EXP 16-Nov-27', '2027-11-16'], ['EXP 16.nov.2027', '2027-11-16'], ['EXP 16/NOV/2027', '2027-11-16'],
  ['EXP 16NOV27', '2027-11-16'],
  ['Best if used by NOV 16 27', '2027-11-16'], ['BEST BY Nov 16, 2027', '2027-11-16'], ['Use by November 6, 2027', '2027-11-06'],
  ['EXP 2027 NOV 16', '2027-11-16'], ['EXP 2027-Nov-16', '2027-11-16'],
  ['EXP NOV 2027', '2027-11'], ['EXP Nov-27', '2027-11'], ['EXP november 2027', '2027-11'], ['EXP 11/2027', '2027-11'],
  ['EXP 11 2027', '2027-11'], ['EXP 2027-11', '2027-11'], ["EXP NOV'27", '2027-11'], ['EXP Nov, 2027', '2027-11'],
  ['BEST IF USED BY:\nAUG 28 26\n06:34:03\n0175880/99B02265', '2026-08-28'],
  ['BEST BEFORE END\nJUL 2009', '2009-07'],
];
for (const [text, want] of intl) {
  r = parseText(text);
  check(`${JSON.stringify(text).slice(0, 40)} -> ${want}`, anyField(r) === want, anyField(r));
}
r = parseText('EXP 05/06/2027');
check('DD/MM vs MM/DD: day-first when both are valid', field(r, 'exp') === '2027-06-05', field(r, 'exp'));
r = parseText('MFG 02/13/2026 EXP 05/06/2027');
check('...but month-first evidence on the label still wins', field(r, 'exp') === '2027-05-06', field(r, 'exp'));
r = parseText('L 12 34 56 RS 120');
check('unlabelled number groups are not dates', r.candidates.length === 0, r.candidates.map((c) => c.raw));

console.log('Common sense: no labels printed');
const today = '2026-11-10';
r = parseText('22/12/2024\n22/12/2026', { today });
check('two unlabelled dates: earlier = MFG, later = EXP', field(r, 'mfg') === '2024-12-22' && field(r, 'exp') === '2026-12-22', [field(r, 'mfg'), field(r, 'exp')]);
check('...flagged as assumed', r.candidates.every((c) => c.labelAssumed) && r.warnings.some((x) => /No labels were printed/.test(x)), r.warnings);
r = parseText('15/03/2027  10/09/2026', { today });
check('order on the pack does not matter, the older date is MFG', field(r, 'mfg') === '2026-09-10' && field(r, 'exp') === '2027-03-15', [field(r, 'mfg'), field(r, 'exp')]);
r = parseText('L: 4035\n08/07/2021\n08/01/2023', { today });
check('ambiguous DD/MM dates: roles assigned, read day-first', field(r, 'mfg') === '2021-07-08' && field(r, 'exp') === '2023-01-08', [field(r, 'mfg'), field(r, 'exp')]);
r = parseText('05/06/2027\n06/05/2027', { today });
check('cannot tell which is older: nothing assumed', !r.fields.mfg && !r.fields.exp, r.fields);
r = parseText('MFG 25/01/2026\n29/07/2026', { today });
check('one labelled MFG + unlabelled later date = EXP', field(r, 'exp') === '2026-07-29', field(r, 'exp'));
r = parseText('EXP 29/07/2027\n13/01/2026', { today });
check('one labelled EXP + unlabelled earlier date = MFG', field(r, 'mfg') === '2026-01-13', field(r, 'mfg'));
r = parseText('MFG 10/01/2026\n09/07/2026', { today });
check('which is later depends on DD/MM vs MM/DD: not assumed', !r.fields.exp, field(r, 'exp'));
r = parseText('16/12/2027', { today });
check('a lone unlabelled date is taken as the expiry date', field(r, 'exp') === '2027-12-16' && r.candidates[0].labelAssumed, field(r, 'exp'));
r = parseText('MFG 17/06/26  EXP 16/12/27', { today });
check('labelled dates are never re-assigned', field(r, 'mfg') === '2026-06-17' && !r.candidates.some((c) => c.labelAssumed));

console.log('Common sense: no year printed');
r = parseText('BEST BEFORE 18 DEC', { today });
check('no year: this year', field(r, 'bb') === '2026-12-18' && r.candidates[0].yearAssumed, field(r, 'bb'));
check('...flagged for checking', r.warnings.some((x) => /no year printed/.test(x)), r.warnings);
r = parseText('Use By: 03 MAR 15:31', { today });
check('a time is never read as the year', !r.candidates.some((c) => c.interpretations.some((i) => i.value.startsWith('2015'))));
check('expiry already long past this year: next year', field(r, 'exp') === '2027-03-03', field(r, 'exp'));
r = parseText('USE BY 25 OCT', { today });
check('expiry a few weeks ago stays this year (shows as expired)', field(r, 'exp') === '2026-10-25', field(r, 'exp'));
r = parseText('PKD 05 DEC', { today });
check('manufacturing date in the future: last year', field(r, 'pkd') === '2025-12-05', field(r, 'pkd'));
r = parseText('Best before: Paras ennen\n072008', { today });
check('digits without separators need their own label on the same line (OCR noise)', r.candidates.length === 0, r.candidates.map((c) => c.raw));
r = parseText('EXP 170626', { today });
check('...and are still read next to it', field(r, 'exp') === '2026-06-17' || !!field(r, 'exp')?.ambiguous, field(r, 'exp'));
r = parseText('BEST BEFORE 18 SEP 18 SEP', { today });
check('"18 SEP 18 SEP" is two dates without a year, not 18 Sep 2018', !r.candidates.some((c) => c.interpretations.some((i) => i.value.startsWith('2018'))), r.candidates.map((c) => c.interpretations[0].value));
r = parseText('EXP 16 NOV 2027', { today });
check('a printed year is never replaced', field(r, 'exp') === '2027-11-16' && !r.candidates[0].yearAssumed);

console.log('Digit-count rules and DD/MM/YYYY (user formats for 6 Oct 2025)');
{
  const today = '2026-11-11';
  for (const f of ['061025', '06-10-25', '06/10/25', '06.10.25', '06 10 25', '6 10 25', '61025', '06-Oct-25', '06/Oct/25', '06.Oct.25', '06Oct25']) {
    r = parseText(`EXP ${f}`, { today });
    check(`EXP ${f} -> 06/10/2025`, field(r, 'exp') === '2025-10-06' && r.candidates[0].interpretations[r.candidates[0].selected].display === '06/10/2025', field(r, 'exp'));
  }
  for (const f of ['1025', '10 25', '10/25']) {
    r = parseText(`EXP ${f}`, { today });
    check(`EXP ${f} -> 10/2025 (month only)`, field(r, 'exp') === '2025-10', field(r, 'exp'));
  }
  for (const f of ['061025', '6 10 25']) {
    r = parseText(f, { today });
    check(`"${f}" alone on its line is read (label assumed)`, field(r, 'exp') === '2025-10-06' && r.candidates[0].labelAssumed, field(r, 'exp'));
  }
  r = parseText('1025', { today });
  check('4 digits alone on a line are not a date', r.candidates.length === 0, r.candidates.map((c) => c.raw));
  r = parseText('20122', { today });
  check('5 digits alone on a line are not a date (OCR noise)', r.candidates.length === 0, r.candidates.map((c) => c.raw));
  r = parseText('EXP 321025', { today });
  check('6 digits: day 32 rejected', r.candidates.length === 0, r.candidates.map((c) => c.raw));
  r = parseText('EXP 061325', { today });
  check('6 digits: month 13 rejected', r.candidates.length === 0, r.candidates.map((c) => c.raw));
  r = parseText('EXP 16427', { today });
  check('5 digits: impossible month 64 -> DD M YY', field(r, 'exp') === '2027-04-16', field(r, 'exp'));
  r = parseText('EXP 11226', { today });
  check('5 digits: D MM YY first (1/12/26, not 11/2/26)', field(r, 'exp') === '2026-12-01', field(r, 'exp'));
  r = parseText('M 71026\nE 6427', { today });
  check('Salva: M 71026 -> 07/10/2026', field(r, 'mfg') === '2026-10-07', field(r, 'mfg'));
  check('Salva: E 6427 -> MMYY impossible, 06/04/2027 flagged', field(r, 'exp') === '2027-04-06' && r.candidates[1].notes.some((n) => /carefully/.test(n)), field(r, 'exp'));
  r = parseText('MFG 021026 EXP 020627 09:02 SO2', { today });
  check('Peek Freans: 021026 / 020627', field(r, 'mfg') === '2026-10-02' && field(r, 'exp') === '2027-06-02', [field(r, 'mfg'), field(r, 'exp')]);
  r = parseText('CE A 6 1523 P 09/26 E 05/27\n5.6 RP 42.37 + ST 7.63 (18%) = RS 50', { today });
  check('Bistiks: P 09/26 E 05/27', field(r, 'pkd') === '2026-09' && field(r, 'exp') === '2027-05' && r.candidates.length === 2, r.candidates.map((c) => c.raw));
  r = parseText('MFG 06/11/2026 Batch No. 200231\nB.B 10/11/2026', { today });
  check('Shawarma bread: MFG + B.B day-first', field(r, 'mfg') === '2026-11-06' && field(r, 'bb') === '2026-11-10', [field(r, 'mfg'), field(r, 'bb')]);
  r = parseText('PROD: 21/01/21\nEXP: 21/05/21', { today });
  check('PROD: label', field(r, 'mfg') === '2021-01-21' && field(r, 'exp') === '2021-05-21', [field(r, 'mfg'), field(r, 'exp')]);
  r = parseText('EXP 06102025', { today });
  check('8 digits DDMMYYYY', field(r, 'exp') === '2025-10-06', field(r, 'exp'));
  r = parseText('EXP 20271116', { today });
  check('8 digits YYYYMMDD', field(r, 'exp') === '2027-11-16', field(r, 'exp'));
  r = parseText('X20 /\n7 1 026\n/2/2/22', { today });
  check('"/2/2/22" (date cut off after a separator) is not read', r.candidates.length === 0, r.candidates.map((c) => c.raw));
  r = parseText('22222', { today });
  check('"22222" alone (OCR noise) is not a date', r.candidates.length === 0, r.candidates.map((c) => c.raw));
  r = parseText('05 JAN 27 L 01\nEXP: 07 OCT 26\nMFG: 2110 (18:39:15)\nBatch: RP83.05+ST 14.95=RS 98', { today });
  check("Olper's: print shifted one line up -> EXP 05/01/2027, MFG 07/10/2026", field(r, 'exp') === '2027-01-05' && field(r, 'mfg') === '2026-10-07' && r.warnings.some((x) => /one line above/.test(x)), [field(r, 'mfg'), field(r, 'exp')]);
  r = parseText('05 JAN 22 L 01\nEXP: 07 OCT 26\nMFG: 2110 (18:39:15)', { today });
  check('shift not applied when it would put MFG after EXP', field(r, 'exp') === '2026-10-07' && !r.warnings.some((x) => /one line above/.test(x)), field(r, 'exp'));
  r = parseText('05 JAN 27\nEXP: 07 OCT 26\nMFG: 12 OCT 26', { today });
  check('no shift when every label has its own date', field(r, 'exp') === '2026-10-07' && field(r, 'mfg') === '2026-10-12', [field(r, 'mfg'), field(r, 'exp')]);
  r = parseText('MFG: 2110 (18:39:15)', { today });
  check('"MFG: 2110" (batch) is not 02/01/2010', r.candidates.length === 0, r.candidates.map((c) => c.raw));
  r = parseText('MFG: RPB3.05+ST 14.95', { today });
  check('price "3.05" is not March 2005', r.candidates.length === 0, r.candidates.map((c) => c.raw));
  r = parseText('EXP 061065', { today });
  check('implausible year (2065) on a digit code rejected', r.candidates.length === 0, r.candidates.map((c) => c.raw));
}

console.log('--- PDF improvement report: new format coverage ---');

// Test case 01: EXP 2026/DEC -> December 2026, month precision
r = parseText('EXP 2026/DEC');
check('YYYY/MMM: EXP 2026/DEC -> 2026-12 month', field(r, 'exp') === '2026-12', field(r, 'exp'));

r = parseText('EXP 2026-DEC');
check('YYYY-MMM: EXP 2026-DEC -> 2026-12 month', field(r, 'exp') === '2026-12', field(r, 'exp'));

r = parseText('EXP 2026 DEC');
check('YYYY MMM: EXP 2026 DEC -> 2026-12 month', field(r, 'exp') === '2026-12', field(r, 'exp'));

r = parseText('EXP 2026.DEC');
check('YYYY.MMM: EXP 2026.DEC -> 2026-12 month', field(r, 'exp') === '2026-12', field(r, 'exp'));

r = parseText('MFG 2025/JAN EXP 2026/JAN');
check('YYYY/MMM pair: roles and month precision', field(r, 'mfg') === '2025-01' && field(r, 'exp') === '2026-01', [field(r, 'mfg'), field(r, 'exp')]);

// Test case 16: LOT 20261231; no EXP -> lot only, not a date
r = parseText('LOT 20261231\nSN 120627');
check('LOT number not read as date', r.candidates.length === 0, r.candidates.map((c) => c.raw));

r = parseText('LOT 2026-12-31');
check('LOT with separators not read as date', r.candidates.length === 0, r.candidates.map((c) => c.raw));

r = parseText('BATCH 2026-12-31');
check('BATCH number not read as date', r.candidates.length === 0, r.candidates.map((c) => c.raw));

r = parseText('SN 2026-12-31');
check('SN number not read as date', r.candidates.length === 0, r.candidates.map((c) => c.raw));

r = parseText('BARCODE 20261231');
check('BARCODE number not read as date', r.candidates.length === 0, r.candidates.map((c) => c.raw));

r = parseText('LOT 12345\nEXP 2027-01-15');
check('LOT excluded but EXP still recognized', r.candidates.length === 1 && field(r, 'exp') === '2027-01-15', field(r, 'exp'));

// Test case 10: invalid dates rejected
r = parseText('EXP 29/02/2027');
check('reject invalid leap date (2027 not leap)', r.candidates.length === 0, r.candidates.map((c) => c.raw));

r = parseText('EXP 31/04/2026');
check('reject invalid date (Apr has 30 days)', r.candidates.length === 0, r.candidates.map((c) => c.raw));

r = parseText('EXP 29/02/2028');
check('accept valid leap date (2028 is leap)', field(r, 'exp') === '2028-02-29', field(r, 'exp'));

// Test case 11: invalid month rejected
r = parseText('EXP 00/2026');
check('reject month 00', r.candidates.length === 0, r.candidates.map((c) => c.raw));

r = parseText('EXP 13/2026');
check('reject month 13', r.candidates.length === 0, r.candidates.map((c) => c.raw));

// Test case 12: MFG after EXP -> conflict warning
r = parseText('MFG 2028-06-15\nEXP 2027-06-15');
check('MFG after EXP: conflict warning', r.warnings.some((w) => /manufacturing date appears to be.*after the expiry/i.test(w)), r.warnings);

// Test case 17: EXP and best before on same label -> separate fields
r = parseText('EXP 2027-12-31\nBEST BEFORE 2027-06-30');
check('EXP and BB separate fields', field(r, 'exp') === '2027-12-31' && field(r, 'bb') === '2027-06-30', [field(r, 'exp'), field(r, 'bb')]);

// Arabic-Indic digit normalization
r = parseText('EXP ۲۰۲۸/۰۴');
check('Arabic-Indic: EXP ۲۰۲۸/۰۴ -> 2028-04', field(r, 'exp') === '2028-04', field(r, 'exp'));

r = parseText('EXP ٢٠٢٨-٠٤');
check('Eastern Arabic-Indic: EXP ٢٠٢٨-٠٤ -> 2028-04', field(r, 'exp') === '2028-04', field(r, 'exp'));

// Non-date text near dates should not interfere
r = parseText('PRICE 2026.00\nTEL 012-2026123\nCOPYRIGHT 2025');
check('PRICE/TEL/COPYRIGHT not dates', r.candidates.length === 0, r.candidates.map((c) => c.raw));

// Test that YYYY MMM with day still uses day pattern (3b wins over 3c)
r = parseText('EXP 2026/DEC/15');
check('YYYY/MMM/DD uses day precision', field(r, 'exp') === '2026-12-15', field(r, 'exp'));

r = parseText('MFG 2025 JANUARY 10\nEXP 2027 NOVEMBER 16');
check('YYYY MONTH DD full text', field(r, 'mfg') === '2025-01-10' && field(r, 'exp') === '2027-11-16', [field(r, 'mfg'), field(r, 'exp')]);

// Dash after single-letter labels: M- 25 09 26, E- 22 07 27
console.log('Single-letter labels with dash separator');
r = parseText('M- 25 09 26');
check('M- recognized as MFG label', field(r, 'mfg') === '2026-09-25', field(r, 'mfg'));

r = parseText('E- 22 07 27');
check('E- recognized as EXP label', field(r, 'exp') === '2027-07-22', field(r, 'exp'));

r = parseText('M- 25 09 26 B#1 13\nE- 22 07 27 08:47');
check('two-line M-/E- with trailing noise (space after dash)', field(r, 'mfg') === '2026-09-25' && field(r, 'exp') === '2027-07-22',
  [field(r, 'mfg'), field(r, 'exp')]);

r = parseText('M-25 09 26 B#113\nE-22 07 27 08:47');
check('two-line M-/E- no space after dash (real OCR)', field(r, 'mfg') === '2026-09-25' && field(r, 'exp') === '2027-07-22',
  [field(r, 'mfg'), field(r, 'exp')]);

// Labels on the line BELOW the dates (column layout, values above labels)
console.log('Labels below dates (column layout)');
r = parseText('2028-05-20 2029-01-15\nMFG EXP');
check('labels below: MFG and EXP paired by column order',
  field(r, 'mfg') === '2028-05-20' && field(r, 'exp') === '2029-01-15',
  [field(r, 'mfg'), field(r, 'exp')]);

r = parseText('2027-11-01\nEXP');
check('single label below single date', field(r, 'exp') === '2027-11-01', field(r, 'exp'));

r = parseText('05 2026 04 2028\nMFG EXP');
check('space-separated MM YYYY with labels below (column order)',
  field(r, 'mfg') === '2026-05' && field(r, 'exp') === '2028-04',
  [field(r, 'mfg'), field(r, 'exp')]);

// Vertical column: each date on its own line, labels several lines below
console.log('Labels below dates (vertical column, skipping date-only lines)');
r = parseText('ST3U\n05 2026\n04 2028\nLOT MFG EXP');
check('vertical column: MFG from labels 2 lines below',
  field(r, 'mfg') === '2026-05',
  field(r, 'mfg'));
check('vertical column: EXP from labels 1 line below',
  field(r, 'exp') === '2028-04',
  field(r, 'exp'));

r = parseText('2028-05-20\n2029-01-15\nMFG EXP');
check('two ISO dates on separate lines, labels below both',
  field(r, 'mfg') === '2028-05-20' && field(r, 'exp') === '2029-01-15',
  [field(r, 'mfg'), field(r, 'exp')]);

// Space-separated MM YY with single-letter labels and trailing time
console.log('MM YY with single-letter labels + trailing time');
r = parseText('M 11 26 E 11 27 21 22');
check('MFG from M 11 26 (MM YY)', field(r, 'mfg') === '2026-11', field(r, 'mfg'));
check('EXP from E 11 27 (time 21 22 excluded)', field(r, 'exp') === '2027-11', field(r, 'exp'));

r = parseText('M 11 26\nE 11 27 21 22');
check('multiline: same result', field(r, 'mfg') === '2026-11' && field(r, 'exp') === '2027-11',
  [field(r, 'mfg'), field(r, 'exp')]);

// Multi-label header with row-based values (MFD / BB / Net Weight)
console.log('Multi-label header with row-based values');
r = parseText('MFD / BB / Net Weight\n06 11 26 2\n05 05 27 04:47\n41 G RS 50');
check('row-based MFD detected', field(r, 'mfg') === '2026-11-06', field(r, 'mfg'));
check('row-based BB detected', field(r, 'bb') === '2027-05-05', field(r, 'bb'));

r = parseText('MFG / EXP\n01 06 26\n15 12 27');
check('MFG/EXP row header: mfg', field(r, 'mfg') === '2026-06-01', field(r, 'mfg'));
check('MFG/EXP row header: exp', field(r, 'exp') === '2027-12-15', field(r, 'exp'));

r = parseText('MFD BB\n2026-01-15\n2027-06-30');
check('MFD BB header with ISO dates', field(r, 'mfg') === '2026-01-15' && field(r, 'bb') === '2027-06-30',
  [field(r, 'mfg'), field(r, 'bb')]);

// Codes on real packs photographed by the user (2026-12-29)
console.log('Labels joined to the date, GS1 codes, misread labels');
const both = (text, mfg, exp) => {
  const x = parseText(text);
  check(JSON.stringify(text), field(x, 'mfg') === mfg && field(x, 'exp') === exp, [field(x, 'mfg'), field(x, 'exp')]);
};
both('MFG-11/2026\nEXP-10/2028', '2026-11', '2028-10');
both('MFG.01.01.24\nEXP.31.12.26', '2024-01-01', '2026-12-31');
both('B(10) S-335\nM(11) 07-26\nE(17) 07-28', '2026-07', '2028-07');
both('(11)260731(17)280700', '2026-07-31', '2028-07');
both('Mf9 : 10/25 E%P:09/28', '2025-10', '2028-09');
both('E4P-10/2028', null, '2028-10');
check('a code with a dash is not a date', parseText('LOT AB-11/2026').candidates.length === 0);
check('the P of M.R.P. is not "packed"', parseText('M.R.P. 12.30').candidates.length === 0);
check('MM.YY without a label is not reported', parseText('03.26').candidates.length === 0);
check('...except when zooming in, without a role', (() => {
  const c = parseOcrLines([{ text: '03.26' }], { keepShort: true }).candidates;
  return c.length === 1;
})());

// What the reader makes of small print, faint print and batch numbers
console.log('Codes that only look like dates, smudged labels, labels in columns');
const none = (text) => check(`${JSON.stringify(text)}: no date`, parseText(text).candidates.length === 0, parseText(text).fields);
none('EXP\nBR6/29:99');
none('EXP.:\n0116P30 BE');
none('EXP\nBF0J15:2.26');
none('MC1BB 0116');
check('"B.E0915" is a batch number, not an expiry date', field(parseText('B.E0915'), 'exp') === null);
both('Mf9: 10/25 E4F109/28', '2025-10', '2028-09'); // the colon read as a 1
both('E10/25 E: 4P109/28', '2025-10', '2028-09'); // what is left of "MFG:" is not an expiry label
both('E10/25 EXP:09/28', '2025-10', '2028-09');
both('Mf9: 10/25 EF:09/28', '2025-10', '2028-09');
{
  const at = (text, x, y, charConfidence) => ({ text, words: [{ text, confidence: 90, bbox: { x0: x, y0: y, x1: x + 20 * text.length, y1: y + 30 }, ...(charConfidence && { charConfidence }) }] });
  const get = (lines, type) => field(parseOcrLines(lines), type);
  check('a label far to the side of a date is not its label', !parseOcrLines([at('EXP:', 0, 0), at('10/25', 700, 60)]).candidates.length);
  check('...one in the same column is', get([at('EXP:', 700, 0), at('10/28', 690, 40)], 'exp') === '2028-10');
  const smudged = parseOcrLines([at('E4P:09/28', 0, 0, [95, 30, 60, 90, 98, 99, 97, 98, 99])]).candidates[0];
  check('a smudged label does not make the date uncertain', smudged.confidence === 97 && !smudged.lowConfidence, smudged);
  const cut = parseOcrLines([at('1.12.26', 0, 0)]);
  check('"1.12.26" may be the rest of 31.12.26: not taken as the expiry date', !cut.fields.exp && cut.candidates[0].lowConfidence, cut.fields);
  const old = { text: 'MFG 0915', words: [{ text: 'MFG', confidence: 90 }, { text: '0915', confidence: 40 }] };
  const life = parseOcrLines([old, { text: 'EXP:31.12.26', words: [{ text: 'EXP:31.12.26', confidence: 95 }] }]);
  check('a doubtful manufacturing date 11 years before the expiry date is not taken', !life.fields.mfg && field(life, 'exp') === '2026-12-31', life.fields);
}

console.log(failures ? `\n${failures} FAILED` : '\nAll parser tests passed');
process.exit(failures ? 1 : 0);
