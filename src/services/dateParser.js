/**
 * dateParser.js – Date recognition for product labels.
 *
 * Pure JavaScript, no UI and no browser APIs, so it can be unit-tested in Node.
 *
 * Input:  structured OCR lines  [{ text, words: [{ text, confidence, bbox }] }]
 *         (or plain text via parseText()).
 * Output: {
 *   candidates: [...every date found, with label, interpretations, confidence],
 *   fields:     { mfg, exp, bb, pkd } -> candidate id or null,
 *   productNameGuess, productNameSuggestions: [{ text, reason }],
 *   warnings:   [...]
 * }
 *
 * Rules implemented (see project spec):
 *  - Dates are classified by nearby labels (same line, or the line above using
 *    bounding-box column alignment).
 *  - Ambiguous numeric dates (e.g. 05/06/2026) keep BOTH interpretations.
 *    They are resolved only from evidence (another unambiguous date on the
 *    same label, or MFG must be before EXP); otherwise the user must choose.
 *  - Month/year dates keep month precision ("2027-06"); no day is invented.
 *  - Low-confidence OCR words are flagged.
 *  - Nothing is ever invented: if no expiry date is found, fields.exp is null.
 */

import { suggestProductNames } from './productName.js';

export const LABEL_TYPES = {
  mfg: 'Manufacturing date',
  exp: 'Expiry date',
  bb: 'Best before',
  pkd: 'Packed on',
};

export const LOW_CONFIDENCE_THRESHOLD = 65;
export const MAX_LIFE = 8; // years between manufacture and expiry of a real product

const MONTHS = {
  JAN: 1, JANUARY: 1, FEB: 2, FEBRUARY: 2, MAR: 3, MARCH: 3, APR: 4, APRIL: 4,
  MAY: 5, JUN: 6, JUNE: 6, JUL: 7, JULY: 7, AUG: 8, AUGUST: 8,
  SEP: 9, SEPT: 9, SEPTEMBER: 9, OCT: 10, OCTOBER: 10, NOV: 11, NOVEMBER: 11,
  DEC: 12, DECEMBER: 12,
};

// Longest alternatives first so "JUNE" wins over "JUN".
const MONTH_RE =
  '(JANUARY|FEBRUARY|MARCH|APRIL|JUNE|JULY|AUGUST|SEPTEMBER|OCTOBER|NOVEMBER|DECEMBER|SEPT|JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)';

// ---------------------------------------------------------------------------
// Label patterns (applied to upper-cased text). Order inside each regex is
// longest-first. (?![A-Z]) prevents matching "EXPORT", "BBQ", "DOMESTIC"...
// ---------------------------------------------------------------------------
// What must follow a single-letter label: a numeric date or a month-name date.
// Also compact codes ("M 71026", "E 6427", "M 021026") and space-separated ones ("E 6 10 25").
const SINGLE_LETTER_DATE_AHEAD = String.raw
  `\s?[:.-]?\s?(?:\d{1,4}\s?[/.-]\s?\d|\d{1,2}[\s.\-/]?${MONTH_RE}|${MONTH_RE}[\s.\-/']?\d{2}|\d{4,8}(?![\d/.\-:])|\d{1,2} \d{1,2} \d{2}(?!\d)|\d{1,2} \d{2,4}(?!\d))`;

const LABEL_PATTERNS = [
  {
    type: 'bb', // (not the end of a code: "MC1BB")
    re: /BEST\s*BEFORE(?:\s*END)?|BEST\s*IF\s*USED\s*BY|BEST\s*BY|(?<![A-Z]|[A-Z]\d)B\.?\s?B\.?\s?E?(?![A-Z])/g,
  },
  {
    type: 'exp',
    re: /USE\s*BEFORE|USE\s*BY|EXPIRATION(?:\s*DATE)?|EXPIRY(?:\s*DATE)?|EXPIRES?(?:\s*ON)?|(?<![A-Z])EXP(?:\.?\s*DATE|D)?(?![A-Z])|(?<![A-Z])E\.X\.P\.?/g,
  },
  {
    type: 'mfg',
    re: /DATE\s*OF\s*MANUFACTURE|MANUFACTUR(?:ED|ING|E)(?:\s*(?:ON|DATE))?|(?<![A-Z])MFG\.?(?:\s*DATE)?(?![A-Z])|(?<![A-Z])MFGD(?![A-Z])|(?<![A-Z])MFD(?![A-Z])|(?<![A-Z])DOM(?![A-Z])|(?<![A-Z])PROD(?:UCTION)?\.?\s*DATE|(?<![A-Z])PROD(?![A-Z])/g,
  },
  {
    type: 'pkd',
    re: /PACKED(?:\s*ON)?|PACKAGING\s*DATE|PACKING\s*DATE|(?<![A-Z])PKD(?![A-Z])|(?<![A-Z])PKG\.?\s*DATE|PACK\s*DATE/g,
  },
  // Single-letter codes used on bottles/cans ("M 17/06/26", "E 16/12/27", "P 01/02/26", "E 27-APR-2025").
  // Only accepted when a date follows immediately, and not as the end of "B.E0915" (a batch number).
  { type: 'mfg', re: new RegExp(`(?<![A-Z0-9]|[A-Z]\\.)M(?=${SINGLE_LETTER_DATE_AHEAD})`, 'g') },
  { type: 'exp', re: new RegExp(`(?<![A-Z0-9]|[A-Z]\\.)E(?=${SINGLE_LETTER_DATE_AHEAD})`, 'g') },
  // (not the P of "M.R.P. 12.30")
  { type: 'pkd', re: new RegExp(`(?<![A-Z0-9])(?<!R\\.?\\s?)P(?=${SINGLE_LETTER_DATE_AHEAD})`, 'g') },
  // GS1 codes on medicine packs, with or without a letter: "M(11) 07-26", "E(17) 07-28"
  // (11 = production, 13 = packaging, 15 = best before, 17 = expiry)
  { type: 'mfg', re: /(?:(?<![A-Z0-9])M(?:FG)?\.?\s?)?\(11\)(?=\s?[:.-]?\s?\d)/g },
  { type: 'pkd', re: /(?:(?<![A-Z0-9])P\s?)?\(13\)(?=\s?[:.-]?\s?\d)/g },
  { type: 'bb', re: /(?:(?<![A-Z0-9])(?:BB?|E)\s?)?\(15\)(?=\s?[:.-]?\s?\d)/g },
  { type: 'exp', re: /(?:(?<![A-Z0-9])E(?:XP)?\.?\s?)?\(17\)(?=\s?[:.-]?\s?\d)/g },
  // MFG / EXP with one misread letter ("MF9: 10/25", "E4P-10/2028", "E%P:09/28"): only right
  // before a date
  { type: 'mfg', re: new RegExp(`(?<![A-Z0-9])M[FE][GDS03569C](?=${SINGLE_LETTER_DATE_AHEAD})`, 'g') },
  { type: 'exp', re: new RegExp(`(?<![A-Z0-9])(?:E(?:[:.]?\\s?[%4XKY][FPRB]P?|[PF]|\\s?XP|%PT)|E?XPP?)(?=${SINGLE_LETTER_DATE_AHEAD})`, 'g') },
];

// ---------------------------------------------------------------------------
// Non-date prefixes: numbers after these keywords are lot/batch/serial codes,
// prices, phone numbers or barcodes — not dates. Checked after label association.
// ---------------------------------------------------------------------------
const NON_DATE_WORDS = /(?:LOT|BATCH|BN|B\.?\s?N|SN|S\.?\s?N|SERIAL|BARCODE|BAR\s*CODE|COPYRIGHT|PRICE|MRP|TEL|TELEPHONE|PHONE|REG\.?\s*NO|SR\.?\s*NO)\.?\s*[:.]?\s*$/;

// ---------------------------------------------------------------------------
// Text normalisation (length-preserving so character offsets stay valid)
// ---------------------------------------------------------------------------

/** Normalize Arabic-Indic (٠١٢…٩) and Extended Arabic-Indic (۰۱۲…۹) digits to ASCII 0-9. */
function normalizeArabicIndic(text) {
  return text
    .replace(/[٠-٩]/g, (c) => String(c.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (c) => String(c.charCodeAt(0) - 0x06F0));
}

/** Fix common OCR confusions inside digit-heavy runs: O->0, I/l/|->1, S->5. */
function fixDigitRuns(text) {
  return text.replace(/[0-9OoIl|S][0-9OoIl|S/\-.]{3,}/g, (run) => {
    const digits = (run.match(/[0-9]/g) || []).length;
    if (digits < 3) return run;
    return run.replace(/[Oo]/g, '0').replace(/[Il|]/g, '1').replace(/S/g, '5');
  });
}

/** Fix month names where OCR read a letter O as zero (0CT, N0V). */
function fixMonthNames(text) {
  // Digit/letter look-alikes inside month abbreviations, only when a year follows
  // (dot-matrix B/8/3, G/6, S/5 confusions): "FE3-26" -> "FEB-26", "AU6 2027" -> "AUG 2027".
  const YEAR_AHEAD = String.raw`(?=[\s\-/.']?\d{2})`;
  return text
    .replace(/(?<![A-Z0-9])0CT/g, 'OCT')
    .replace(/N0V/g, 'NOV')
    .replace(/(?<![A-Z0-9])0CT0BER/g, 'OCTOBER')
    .replace(new RegExp(`(?<![A-Z0-9])FE[83]${YEAR_AHEAD}`, 'g'), 'FEB')
    .replace(new RegExp(`(?<![A-Z0-9])AU6${YEAR_AHEAD}`, 'g'), 'AUG')
    .replace(new RegExp(`(?<![A-Z0-9])5EP${YEAR_AHEAD}`, 'g'), 'SEP')
    .replace(new RegExp(`(?<![A-Z0-9])5EPT${YEAR_AHEAD}`, 'g'), 'SEPT')
    .replace(new RegExp(`(?<![A-Z0-9])DE[CG(]${YEAR_AHEAD}`, 'g'), 'DEC')
    .replace(new RegExp(`(?<![A-Z0-9])JU[1I]${YEAR_AHEAD}`, 'g'), 'JUL')
    .replace(new RegExp(`(?<![A-Z0-9])MA[V]${YEAR_AHEAD}`, 'g'), 'MAY');
}

/**
 * Fix letters inside text that is clearly shaped like a numeric date, e.g.
 * dot-matrix "17/06/26" read as "AT/06/26". Only applied when the run has the
 * exact NN/NN/NN(NN) shape and at least 4 real digits, and every letter has a
 * known digit look-alike. Corrected dates are flagged for the user to verify.
 */
const LOOKALIKE_DIGIT = { O: '0', Q: '0', D: '0', U: '0', I: '1', L: '1', A: '1', T: '7', Z: '2', S: '5', B: '8', G: '6' };
function fixDateShapes(text) {
  return text.replace(
    /(?<![A-Z0-9])([0-9A-Z]{1,2})([/.-])([0-9A-Z]{1,2})\2([0-9A-Z]{2,4})(?![A-Z0-9])/g,
    (run) => {
      const digits = (run.match(/[0-9]/g) || []).length;
      const letters = run.match(/[A-Z]/g) || [];
      if (!letters.length || digits < 4 || letters.length > 2) return run;
      if (!letters.every((l) => LOOKALIKE_DIGIT[l])) return run;
      return run.replace(/[A-Z]/g, (l) => LOOKALIKE_DIGIT[l]);
    }
  );
}

function fixLabelDash(text) {
  return text.replace(/(?<![A-Z])([MEP])-(?=\s?\d)/g, '$1 ');
}

/**
 * The colon after a label read as a 1: "EXP109/28" is EXP:09/28 (there is no month 109).
 */
function fixLabelColon(text) {
  return text.replace(/(XPP?|(?<![A-Z0-9])(?:E(?:[:.]?\s?[%4XKY])?[FPRB]P?|M[FE][GDS03569C]))1(?=(?:0[1-9]|1[0-2])[/.\-]\d{2}(?!\d))/g, '$1:');
}

export function normalizeLine(text) {
  // toUpperCase is length-preserving for the characters we care about; guard anyway.
  let up = text.toUpperCase();
  if (up.length !== text.length) up = text.replace(/[a-z]/g, (c) => c.toUpperCase());
  return fixLabelColon(fixDateShapes(fixMonthNames(fixDigitRuns(fixLabelDash(normalizeArabicIndic(up))))));
}

// ---------------------------------------------------------------------------
// Date helpers
// ---------------------------------------------------------------------------
const pad = (n) => String(n).padStart(2, '0');

function isValidDay(y, m, d) {
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function normYear(yStr) {
  if (yStr.length === 2) return 2000 + parseInt(yStr, 10);
  if (yStr.length === 4) return parseInt(yStr, 10);
  return NaN;
}
const yearOk = (y) => y >= 1990 && y <= 2100;

function dayInterp(y, m, d, format) {
  if (!yearOk(y) || !isValidDay(y, m, d)) return null;
  return {
    value: `${y}-${pad(m)}-${pad(d)}`,
    precision: 'day',
    format,
    display: `${pad(d)}/${pad(m)}/${y}`, // DD/MM/YYYY everywhere in the app
  };
}

// Dates printed as bare digit groups (no separators, or spaces) are only believed when the
// year is plausible for a product label: within 15 years of today.
const plausibleYear = (y) => Math.abs(y - parseToday.getFullYear()) <= 15;

function monthInterp(y, m, format) {
  if (!yearOk(y) || m < 1 || m > 12) return null;
  return {
    value: `${y}-${pad(m)}`,
    precision: 'month',
    format,
    display: `${pad(m)}/${y} (month only)`,
  };
}

// ---------------------------------------------------------------------------
// Date candidate extraction from one normalised line
// ---------------------------------------------------------------------------
/**
 * Three numbers with one separator: YYYY-MM-DD, or DD/MM vs MM/DD (both valid -> the user chooses).
 * A year-first date with a 2-digit year (YY.MM.DD) is not assumed: in Pakistan DD.MM.YY is the norm.
 */
function numericTriple(a, b, c, sep) {
  if (a.length === 4) {
    // YYYY-MM-DD (YYYY-DD-MM is practically never printed)
    if (c.length > 2) return null;
    const i = dayInterp(+a, +b, +c, `YYYY${sep}MM${sep}DD`);
    return i ? { interpretations: [i] } : null;
  }
  if (a.length > 2 || c.length === 3) return null;
  const y = normYear(c);
  const yf = c.length === 2 ? 'YY' : 'YYYY';
  const dmy = dayInterp(y, +b, +a, `DD${sep}MM${sep}${yf}`);
  const mdy = dayInterp(y, +a, +b, `MM${sep}DD${sep}${yf}`);
  if (dmy && mdy && dmy.value !== mdy.value) {
    return {
      interpretations: [dmy, mdy],
      ambiguous: true,
      numericOrder: null,
    };
  }
  if (dmy) return { interpretations: [dmy], numericOrder: +a > 12 ? 'DMY' : null };
  if (mdy) return { interpretations: [mdy], numericOrder: +b > 12 ? 'MDY' : null };
  return null;
}

/**
 * A date printed as one run of digits (see DATE_PATTERNS 7). Day-first only: the user's rule is
 * that digit codes on Pakistani packs are DD MM YY, so no month-first reading is offered.
 */
function compactDate(s) {
  const NOTE = (f) => `Printed without separators: read as ${f} (day, month, year). Please verify.`;
  const day = (d, mo, yy, f) => {
    const y = normYear(yy);
    return plausibleYear(y) ? dayInterp(y, +mo, +d, f) : null;
  };
  if (s.length === 6) {
    const i = day(s.slice(0, 2), s.slice(2, 4), s.slice(4), 'DDMMYY');
    return i ? { interpretations: [i], note: NOTE('DD MM YY') } : null;
  }
  if (s.length === 5) {
    const i = day(s[0], s.slice(1, 3), s.slice(3), 'DMMYY');
    if (i) return { interpretations: [i], note: NOTE('D MM YY') };
    const j = day(s.slice(0, 2), s[2], s.slice(3), 'DDMYY');
    return j ? { interpretations: [j], note: `${NOTE('DD M YY')} (D MM YY would give an impossible month)` } : null;
  }
  if (s.length === 4) {
    const y = normYear(s.slice(2));
    const i = plausibleYear(y) ? monthInterp(y, +s.slice(0, 2), 'MMYY') : null;
    if (i) return { interpretations: [i], note: 'Printed without separators: read as MM YY (month, year). Please verify.' };
    // a guess, so only for a year close to today ("MFG: 2110" batch code is not 02/01/2010)
    const j = Math.abs(normYear(s.slice(2)) - parseToday.getFullYear()) <= 5 ? day(s[0], s[1], s.slice(2), 'DMYY') : null;
    return j
      ? { interpretations: [j], note: 'Printed without separators: MM YY would give an impossible month, so it was read as D M YY (day, month, year). Please check this one carefully.' }
      : null;
  }
  if (s.length === 8) {
    const ymd = s.startsWith('20') ? day(s.slice(6), s.slice(4, 6), s.slice(0, 4), 'YYYYMMDD') : null;
    if (ymd) return { interpretations: [ymd], note: 'Printed without separators (read as year-month-day). Please verify.' };
    const i = day(s.slice(0, 2), s.slice(2, 4), s.slice(4), 'DDMMYYYY');
    return i ? { interpretations: [i], note: NOTE('DD MM YYYY') } : null;
  }
  return null;
}

// "Today" for dates printed without a year (set per parse; tests pass a fixed date)
let parseToday = new Date();
const isoDay = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

// A year is never followed by ":" and a digit - that number is a time ("03 MAR 15:31").
const YEAR_END = String.raw`(?!\d|\s?:\s?\d)`;
// ...nor by a month name: then it is the day of the next date ("18 SEP 18 SEP" is not 18 Sep 2018).
const NOT_NEXT_DAY = `(?![\\s\\-/.]*${MONTH_RE}(?![A-Z]))`;

// A month/year may not continue a longer code ("12-11/2026", "LOT AB-11/2026"), but the dash after
// a date label is only punctuation ("MFG-11/2026", also with one letter misread).
const LABEL_BEFORE_DASH = String.raw`(?<=(?:M[FE][A-Z0-9]|E[A-Z0-9%]?P|XP|PKD|PROD|BBE?|DATE|BY|BEFORE)-)`;
const NOT_IN_CODE = String.raw`(?:${LABEL_BEFORE_DASH}|(?<![\d/\-])(?<!\d\.))`;

const DATE_PATTERNS = [
  // 1) Full numeric with three parts and the same separator: 12/06/2026, 2026-06-12, 12.06.26
  {
    kind: 'numeric-full',
    re: new RegExp(String.raw`(?<!\d)(\d{1,4})\s?([/\-.,])\s?(\d{1,2})\s?\2\s?(\d{2,4})` + YEAR_END, 'g'),
    build(m) {
      // "/2/2/22": a date that starts right after its own separator has lost its first digits
      // (or is OCR noise). Reading the rest would give a wrong date, so it is not read at all.
      // After a letter it is only the punctuation of the label: "EXP.31.12.26".
      if (m.index > 0 && m.input[m.index - 1] === m[2] && !/[A-Z]/.test(m.input[m.index - 2] || '')) return null;
      return numericTriple(m[1], m[3], m[4], m[2] === ',' ? '/' : m[2]);
    },
  },
  // 2) DD MMM YYYY / 12-JUN-26 / 12JUN2026
  {
    kind: 'text-dmy',
    re: new RegExp(`(?<!\\d)(\\d{1,2})(?:ST|ND|RD|TH)?[\\s\\-/.]*${MONTH_RE}(?![A-Z])[\\s\\-/.,']*(\\d{4}|\\d{2})${YEAR_END}${NOT_NEXT_DAY}`, 'g'),
    build(m) {
      const d = +m[1];
      const mo = MONTHS[m[2]];
      const y = normYear(m[3]);
      const i = dayInterp(y, mo, d, m[3].length === 2 ? 'DD MMM YY' : 'DD MMM YYYY');
      return i ? { interpretations: [i] } : null;
    },
  },
  // 3) MMM DD, YYYY / JUNE 12 2026 / US "AUG 28 26" (the month name settles the order)
  {
    kind: 'text-mdy',
    re: new RegExp(`(?<![A-Z])${MONTH_RE}(?![A-Z])[\\s.\\-/]*(\\d{1,2})(?:ST|ND|RD|TH)?[\\s,.\\-/]+(\\d{4}|\\d{2})${YEAR_END}`, 'g'),
    build(m) {
      const mo = MONTHS[m[1]];
      const short = m[3].length === 2;
      const i = dayInterp(normYear(m[3]), mo, +m[2], short ? 'MMM DD YY' : 'MMM DD, YYYY');
      return i ? { interpretations: [i], note: short ? 'Read as month-day-year (US style). Please verify.' : null } : null;
    },
  },
  // 3b) YYYY MMM DD / 2027-NOV-16 (East Asian order)
  {
    kind: 'text-ymd',
    re: new RegExp(`(?<!\\d)(\\d{4})[\\s\\-/.]*${MONTH_RE}(?![A-Z])[\\s\\-/.]*(\\d{1,2})(?!\\d|\\s?:\\s?\\d)`, 'g'),
    build(m) {
      const i = dayInterp(+m[1], MONTHS[m[2]], +m[3], 'YYYY MMM DD');
      return i ? { interpretations: [i] } : null;
    },
  },
  // 3c) YYYY/MMM – year first, month name, no day: "2026/DEC", "2026-JAN", "2026 DEC"
  {
    kind: 'text-ym',
    re: new RegExp(`(?<!\\d)(\\d{4})[\\s\\-/.,]*${MONTH_RE}(?![A-Z])(?![\\s\\-/.,]*\\d{1,2}(?!\\d|\\s?:\\s?\\d))`, 'g'),
    build(m) {
      const i = monthInterp(+m[1], MONTHS[m[2]], 'YYYY MMM');
      return i ? { interpretations: [i] } : null;
    },
  },
  // 3d) DD MMM with no year ("USE BY 03 MAR 15:31", "BEST BEFORE 18 SEP"): the year is assumed
  //     (this year, adjusted once the label is known) and clearly flagged for the user to check.
  {
    kind: 'text-dm',
    requiresLabel: true,
    re: new RegExp(`(?<![\\dA-Z])(\\d{1,2})(?:ST|ND|RD|TH)?[\\s\\-/.]*${MONTH_RE}(?![A-Z])(?![\\s\\-/.,']*\\d{2,4}(?!\\d|\\s?:\\s?\\d))`, 'g'),
    build(m) {
      const i = dayInterp(parseToday.getFullYear(), MONTHS[m[2]], +m[1], 'DD MMM');
      return i ? { interpretations: [i], yearAssumed: true } : null;
    },
  },
  // 4) MMM YYYY / JUN-26 / JUN'26
  {
    kind: 'text-my',
    re: new RegExp(`(?<![A-Z])${MONTH_RE}(?![A-Z])[\\s\\-/.,']*(\\d{4}|\\d{2})${YEAR_END}${NOT_NEXT_DAY}`, 'g'),
    build(m) {
      const mo = MONTHS[m[1]];
      const y = normYear(m[2]);
      const i = monthInterp(y, mo, m[2].length === 2 ? 'MMM YY' : 'MMM YYYY');
      if (!i) return null;
      // "JUN 26" could also be "June 26th" without a year -> treat as less certain.
      return { interpretations: [i], note: m[2].length === 2 ? 'Two-digit year assumed (e.g. 26 → 2026).' : null };
    },
  },
  // 5) MM/YYYY (a dash in front is fine after a label: "MFG-11/2026")
  {
    kind: 'numeric-my',
    re: new RegExp(String.raw`${NOT_IN_CODE}(\d{1,2})\s?([/\-.])\s?(20 \d{2}|\d{4})(?![/\-.]?\d)`, 'g'),
    build(m) {
      const i = monthInterp(+m[3].replace(' ', ''), +m[1], `MM${m[2]}YYYY`); // "11/20 26": a gap inside the year
      return i ? { interpretations: [i] } : null;
    },
  },
  // 6) YYYY/MM
  {
    kind: 'numeric-ym',
    re: /(?<![\d/\-])(?<!\d\.)(\d{4})([/\-.])(\d{1,2})(?![/\-.]?\d)/g,
    build(m) {
      const i = monthInterp(+m[1], +m[3], `YYYY${m[2]}MM`);
      return i ? { interpretations: [i] } : null;
    },
  },
  // 6b) GS1 date after its code: "(17)280731" is year-month-day; day 00 = the month only
  {
    kind: 'gs1',
    re: /(?<=\(1[1357]\)\s?)(\d{2})(\d{2})(\d{2})(?!\d)/g,
    build(m) {
      const y = normYear(m[1]);
      if (!plausibleYear(y)) return null;
      const i = m[3] === '00' ? monthInterp(y, +m[2], 'YYMM00') : dayInterp(y, +m[2], +m[3], 'YYMMDD');
      return i ? { interpretations: [i] } : null;
    },
  },
  // 7) Compact codes without separators, read by digit count (day-first, as printed in Pakistan):
  //      6 digits  DDMMYY    "061025" -> 06/10/2025   (day 1-31, month 1-12)
  //      5 digits  DMMYY     "61025"  -> 06/10/2025   (if the month is impossible: DDMYY, "16427" -> 16/04/2027)
  //      4 digits  MMYY      "1025"   -> 10/2025      (if the month is impossible: DMYY,  "6427"  -> 06/04/2027)
  //      8 digits  DDMMYYYY  "06102025", or YYYYMMDD "20251006"
  //    Only next to a date label on the same line (M/E/P, MFG, EXP...), or - for 6 and 8
  //    digits - when the number is alone on its line (then the label is assumed and flagged).
  {
    kind: 'numeric-compact',
    sameLineLabel: true,
    requiresLabel: true,
    re: /(?<![\d/\-:])(?<!\d\.)(\d{4,8})(?![\d/\-.]|\s?:\s?\d)/g,
    build(m) {
      const r = compactDate(m[1]);
      // Alone on a line only as 6 or 8 digits (DDMMYY, DDMMYYYY), never a run of one repeated
      // digit. 5 digits alone are too easily OCR noise ("20122" read from a smudge is not
      // 02/01/2022): "71026" needs its label ("M 71026").
      const len = m[1].length;
      return r ? { ...r, wholeLineOk: (len === 6 || len === 8) && !/^(\d)\1+$/.test(m[1]) } : null;
    },
  },
  // 8) MM/YY – only accepted when a date label precedes it on the same line
  {
    kind: 'numeric-my-short',
    requiresLabel: true,
    re: new RegExp(String.raw`${NOT_IN_CODE}(\d{1,2})([/\-.])(\d{2})(?![/\-.]?\d)`, 'g'),
    build(m) {
      const i = monthInterp(normYear(m[3]), +m[1], `MM${m[2]}YY`);
      // a price such as "83.05" read as "3.05" is not March 2005: the year must be plausible
      return i && plausibleYear(normYear(m[3])) ? { interpretations: [i], note: 'Read as MM/YY (month/year). Please verify.' } : null;
    },
  },
  // 9) Space as separator: "16 11 2027", "2027 11 16", "11 2027" - only after a date label
  //    (otherwise groups of numbers such as batch codes would be taken for dates)
  {
    kind: 'numeric-space',
    sameLineLabel: true,
    requiresLabel: true,
    re: new RegExp(String.raw`(?<![\d/\-.:])(\d{1,4}) (\d{1,2}) (\d{2,4})` + YEAR_END + String.raw`(?![/\-.]\d)`, 'g'),
    build(m) {
      const r = numericTriple(m[1], m[2], m[3], ' ');
      if (!r || !r.interpretations.every((i) => plausibleYear(+i.value.slice(0, 4)))) return null;
      // If the last part is 2-digit and followed by " DD" (space + 2 digits), the two together
      // may be a time without colon (e.g. "21 22" = 21:22). Drop the last part and use MM YY.
      if (m[3].length === 2) {
        const after = m.input.slice(m.index + m[0].length);
        if (/^ \d{2}(?!\d)/.test(after)) {
          const hh = +m[3], mm = +after.slice(1, 3);
          if (hh < 24 && mm < 60) {
            const my = monthInterp(normYear(m[2]), +m[1], 'MM YY');
            if (my && plausibleYear(normYear(m[2]))) {
              // Shorten the match so it only consumes "MM YY", not the time digits
              m[0] = `${m[1]} ${m[2]}`;
              return { interpretations: [my], note: 'Followed by what looks like a time; read as MM YY.' };
            }
            return null;
          }
        }
      }
      return { ...r, wholeLineOk: true, note: 'Separated by spaces. Please verify.' };
    },
  },
  // "EXP 10 25" -> 10/2025 (MM YY with a space) - only after a date label on the same line
  {
    kind: 'numeric-space-my-short',
    sameLineLabel: true,
    requiresLabel: true,
    re: /(?<![\d/\-.:])(\d{1,2}) (\d{2})(?![\d/\-.:]| ?\d)/g,
    build(m) {
      const i = monthInterp(normYear(m[2]), +m[1], 'MM YY');
      return i && plausibleYear(normYear(m[2])) ? { interpretations: [i], note: 'Read as MM YY (month year). Please verify.' } : null;
    },
  },
  {
    kind: 'numeric-space-my',
    sameLineLabel: true,
    requiresLabel: true,
    re: new RegExp(String.raw`(?<![\d/\-.:])(\d{1,2}) (\d{4})` + YEAR_END + String.raw`(?![/\-.]?\d)`, 'g'),
    build(m) {
      const i = monthInterp(+m[2], +m[1], 'MM YYYY');
      return i ? { interpretations: [i] } : null;
    },
  },
  // (Compact YYYYMMDD, "EXP 20271116", is handled by 7.)
];

function findLabelsInLine(norm) {
  const found = [];
  for (const { type, re } of LABEL_PATTERNS) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(norm))) {
      if (!m[0].trim()) { re.lastIndex++; continue; }
      found.push({ type, text: m[0].trim(), start: m.index, end: m.index + m[0].length });
    }
  }
  return removeOverlaps(found);
}

function findDatesInLine(norm) {
  const found = [];
  DATE_PATTERNS.forEach((p, priority) => {
    p.re.lastIndex = 0;
    let m;
    while ((m = p.re.exec(norm))) {
      const built = p.build(m);
      if (built) {
        found.push({
          kind: p.kind,
          requiresLabel: !!p.requiresLabel,
          sameLineLabel: !!p.sameLineLabel,
          start: m.index,
          end: m.index + m[0].length,
          raw: m[0].trim(),
          priority,
          ...built,
        });
      }
      if (m[0].length === 0) p.re.lastIndex++;
    }
  });
  return removeOverlaps(found);
}

/** Keep the longest (then highest priority) non-overlapping matches, in text order. */
function removeOverlaps(items) {
  const sorted = [...items].sort(
    (a, b) => b.end - b.start - (a.end - a.start) || (a.priority ?? 0) - (b.priority ?? 0)
  );
  const kept = [];
  for (const it of sorted) {
    if (!kept.some((k) => it.start < k.end && k.start < it.end)) kept.push(it);
  }
  return kept.sort((a, b) => a.start - b.start);
}

// ---------------------------------------------------------------------------
// Bounding boxes / confidence helpers
// ---------------------------------------------------------------------------
function wordsInRange(line, start, end) {
  return (line.words || []).filter((w) => w.start < end && start < w.end);
}

function unionBox(words) {
  const boxes = words.map((w) => w.bbox).filter(Boolean);
  if (!boxes.length) return null;
  return {
    x0: Math.min(...boxes.map((b) => b.x0)),
    y0: Math.min(...boxes.map((b) => b.y0)),
    x1: Math.max(...boxes.map((b) => b.x1)),
    y1: Math.max(...boxes.map((b) => b.y1)),
  };
}
const centerX = (b) => (b.x0 + b.x1) / 2;
/** Of labels above or below a date, the one printed in the same column (null if none is). */
function labelInColumn(labels, date) {
  const gap = (l) => Math.max(l.box.x0, date.x0) - Math.min(l.box.x1, date.x1);
  const off = (l) => Math.abs(centerX(l.box) - centerX(date));
  return labels.filter((l) => gap(l) < 0.5 * (date.x1 - date.x0)).sort((a, b) => off(a) - off(b))[0] || null;
}

// ---------------------------------------------------------------------------
// Line preparation
// ---------------------------------------------------------------------------

/**
 * Turn OCR lines into { text, norm, words:[{text, confidence, bbox, start, end}] }
 * where start/end are character offsets into `text`.
 */
export function prepareLines(ocrLines) {
  return ocrLines
    .map((ln) => {
      const words = (ln.words || []).filter((w) => w.text && w.text.trim());
      let text;
      let mapped;
      if (words.length) {
        let pos = 0;
        mapped = words.map((w) => {
          const t = w.text.trim();
          const item = { text: t, confidence: w.confidence ?? null, chars: w.charConfidence?.length === t.length ? w.charConfidence : null, bbox: w.bbox || null, start: pos, end: pos + t.length };
          pos += t.length + 1;
          return item;
        });
        text = mapped.map((w) => w.text).join(' ');
      } else {
        text = (ln.text || '').replace(/\s+/g, ' ').trim();
        mapped = [];
      }
      return { text, norm: normalizeLine(text), words: mapped, bbox: ln.bbox || unionBox(mapped) };
    })
    .filter((l) => l.text.length > 0);
}

/** Plain text -> lines without boxes/confidence (used for tests or manual paste). */
export function linesFromText(text) {
  return text.split(/\r?\n/).map((t) => ({ text: t, words: [] }));
}

/**
 * Which of two date candidates is earlier? Works when one or both are still ambiguous
 * (DD/MM vs MM/DD): if every reading of one is before every reading of the other, or if
 * both readings orders (one printer = one format) agree. null when it cannot be told.
 */
function olderOf(a, b) {
  const vals = (c) => (c.selected !== null ? [c.interpretations[c.selected]] : c.interpretations).map((i) => i.value).sort();
  const va = vals(a);
  const vb = vals(b);
  if (va[va.length - 1] < vb[0]) return a;
  if (vb[vb.length - 1] < va[0]) return b;
  const reading = (c, o) => (c.selected !== null ? c.interpretations[c.selected] : c.interpretations.find((i) => i.format.startsWith(o)));
  const verdicts = ['DD', 'MM']
    .map((o) => [reading(a, o), reading(b, o)])
    .filter(([x, y]) => x && y)
    .map(([x, y]) => (x.value < y.value ? a : y.value < x.value ? b : null));
  return verdicts.length && verdicts.every((v) => v && v === verdicts[0]) ? verdicts[0] : null;
}

// ---------------------------------------------------------------------------
// Main entry point
// ---------------------------------------------------------------------------
/**
 * keepShort: also return "03.26" (MM.YY) when no label is next to it, without giving it a role.
 * Used when zooming in, where the label may be outside the window (see zoomRead.js).
 */
export function parseOcrLines(ocrLines, { overallConfidence = null, today = null, keepShort = false } = {}) {
  parseToday = today ? new Date(today) : new Date();
  const lines = prepareLines(ocrLines);
  const warnings = [];

  // Pass 1: find labels and dates per line
  const perLine = lines.map((line) => ({
    labels: findLabelsInLine(line.norm),
    dates: findDatesInLine(line.norm),
  }));

  let nextId = 1;
  const candidates = [];

  lines.forEach((line, li) => {
    const { labels, dates } = perLine[li];
    dates.forEach((d) => {
      // ---- Label association -------------------------------------------
      let label = null;
      let labelSource = null;

      // (a) closest label before the date on the same line, with no other date in between
      const before = labels
        .filter((l) => l.end <= d.start)
        .filter((l) => !dates.some((o) => o !== d && o.start >= l.end && o.end <= d.start))
        .sort((a, b) => b.end - a.end)[0];
      if (before) {
        label = before;
        labelSource = 'same line';
      }

      // (b) label immediately after the date, e.g. "12/06/2026 EXP" (rare). Not if digits follow the
      //     label: in "10/25 EXP:09/2" it belongs to the next date, which could not be read.
      if (!label) {
        const after = labels.find(
          (l) => l.start >= d.end && l.start - d.end <= 2 && !dates.some((o) => o.start >= d.end && o.start < l.start)
        );
        if (after && !dates.some((o) => o.start >= after.end) && !/^[^A-Z\d]{0,3}\d/i.test(line.norm.slice(after.end))) {
          label = after;
          labelSource = 'same line';
        }
      }

      // (c) label on the line above (or further above, skipping date-only lines)
      //     Handles both column layouts ("MFG EXP" / "01/25 01/27") and row layouts
      //     ("MFD / BB / Net Weight" header with one date per row below).
      if (!label && li > 0) {
        let headerIdx = -1;
        for (let above = li - 1; above >= Math.max(0, li - 4); above--) {
          const hasFreeLbl = perLine[above].labels.some((l) => !perLine[above].dates.some((pd) => pd.start >= l.end));
          if (hasFreeLbl) { headerIdx = above; break; }
          if (!perLine[above].dates.length) break;
        }
        if (headerIdx >= 0) {
          const prev = perLine[headerIdx];
          const prevLine = lines[headerIdx];
          const free = prev.labels.filter((l) => !prev.dates.some((pd) => pd.start >= l.end));
          if (free.length) {
            const dBox = unionBox(wordsInRange(line, d.start, d.end));
            const withBoxes = free.map((l) => ({ ...l, box: unionBox(wordsInRange(prevLine, l.start, l.end)) }));
            const pairable = dates.filter((o) => !o.requiresLabel);
            if (headerIdx === li - 1 && pairable.length === free.length && pairable.length > 1 && pairable.includes(d)) {
              label = free[pairable.indexOf(d)];
              labelSource = 'line above (column order)';
            } else if (free.length >= 2) {
              // Row layout: header has N labels, N date rows below (one date per row)
              const dateRows = [];
              for (let r = headerIdx + 1; r < lines.length && dateRows.length < free.length; r++) {
                if (perLine[r].dates.length >= 1) dateRows.push({ li: r, date: perLine[r].dates[0] });
                else break;
              }
              if (dateRows.length >= 2 && dateRows.length <= free.length) {
                const rowIdx = dateRows.findIndex((dr) => dr.li === li && dr.date === d);
                if (rowIdx >= 0 && free[rowIdx]) {
                  label = free[rowIdx];
                  labelSource = 'line above (row order)';
                }
              }
            }
            const placed = dBox && withBoxes.every((l) => l.box);
            if (!label && placed) {
              label = labelInColumn(withBoxes, dBox);
              if (label) labelSource = 'line above (aligned by position)';
            }
            if (!label && !placed) {
              const k = dates.indexOf(d);
              if (free[k]) {
                label = free[k];
                labelSource = 'line above';
              } else if (free.length === 1 && dates.length === 1) {
                label = free[0];
                labelSource = 'line above';
              }
            }
          }
        }
      }

      // (d) label on a line below (column layouts like "05 2026" / "04 2028" / "LOT MFG EXP")
      //     Search up to 3 lines down, skipping lines that have only dates and no labels.
      if (!label) {
        for (let below = li + 1; below < Math.min(li + 4, lines.length); below++) {
          const next = perLine[below];
          const nextLine = lines[below];
          const free = next.labels.filter((l) => !next.dates.some((pd) => pd.start >= l.end));
          if (!free.length) {
            if (next.dates.length) continue; // skip date-only lines (vertical column layouts)
            break; // empty line or text-only line with no labels — stop searching
          }
          // Collect all dates from consecutive date lines above the label line
          const allDates = [];
          for (let k = below - 1; k >= 0; k--) {
            if (perLine[k].dates.length) allDates.unshift(...perLine[k].dates);
            else break;
          }
          const dBox = unionBox(wordsInRange(line, d.start, d.end));
          const withBoxes = free.map((l) => ({ ...l, box: unionBox(wordsInRange(nextLine, l.start, l.end)) }));
          if (dBox && withBoxes.every((l) => l.box)) {
            label = labelInColumn(withBoxes, dBox);
            if (label) labelSource = 'line below (aligned by position)';
          } else if (free.length === allDates.length) {
            const k = allDates.indexOf(d);
            if (k >= 0 && free[k]) {
              label = free[k];
              labelSource = 'line below (column order)';
            }
          } else if (free.length === 1 && allDates.length === 1) {
            label = free[0];
            labelSource = 'line below';
          }
          break; // found a line with labels — stop searching
        }
      }

      // Skip dates preceded by a non-date keyword (LOT, BATCH, SN, etc.)
      if (!label) {
        const textBefore = line.norm.slice(Math.max(0, d.start - 40), d.start);
        if (NON_DATE_WORDS.test(textBefore)) return;
      }

      // A bare digit code alone on its line ("71026" under a smudged "M") is still a date.
      const wholeLine = !!d.wholeLineOk && line.norm.trim() === d.raw;
      const short = keepShort && d.kind === 'numeric-my-short';
      if (d.requiresLabel && !label && !wholeLine && !short) return;
      // digits joined to other letters or digits are a part of a code ("0116P30", "BF0J15:2.26")
      const inCode = /[A-Z\d]\S*$/.test(line.norm.slice(0, d.start)) || /^\S*[A-Z\d]/.test(line.norm.slice(d.end));
      if (d.requiresLabel && inCode && labelSource !== 'same line') return;
      if (d.sameLineLabel && labelSource !== 'same line') {
        const columnLayout = labelSource && (labelSource.includes('column order') || labelSource.includes('row order') || labelSource.includes('aligned'));
        if (columnLayout) { /* column association is reliable enough */ }
        else if (!wholeLine) return;
        else { label = null; labelSource = null; }
      }

      // ---- Confidence ----------------------------------------------------
      const words = wordsInRange(line, d.start, d.end);
      // After its label only the date's own characters count, where they are known: in "E4P:09/28"
      // the label is smudged, not the date.
      const own = labelSource === 'same line' && label.end <= d.start;
      const confs = words.map((w) => (own && w.chars ? Math.min(...w.chars.slice(Math.max(0, d.start - w.start), d.end - w.start)) : w.confidence))
        .filter((c) => typeof c === 'number');
      const confidence = confs.length ? Math.round(Math.min(...confs)) : null;

      const notes = [];
      if (d.note) notes.push(d.note);
      // Did OCR-correction change any character of this date? (e.g. "AT/06/26" -> "17/06/26")
      const original = line.text.slice(d.start, d.end).toUpperCase();
      const correctedText = line.norm.slice(d.start, d.end);
      const corrected = original !== correctedText;
      if (corrected) {
        notes.push(`OCR read "${original.trim()}"; corrected to "${correctedText.trim()}". Please check this against the product.`);
      }
      // "1.12.26" at the start of a line may be the rest of "31.12.26"
      const cutOff = /^\d\s?[/.\-]/.test(correctedText.trim()) && !line.norm.slice(0, d.start).trim();
      if (cutOff) notes.push('The first digit may be missing. Please check this against the product.');

      candidates.push({
        id: `d${nextId++}`,
        raw: corrected ? line.norm.slice(d.start, d.end).trim() : line.text.slice(d.start, d.end).trim() || d.raw,
        corrected,
        lineText: line.text,
        lineIndex: li,
        kind: d.kind,
        label: label ? label.type : null,
        labelText: label ? label.text : null,
        labelSource,
        interpretations: d.interpretations,
        ambiguous: !!d.ambiguous,
        numericOrder: d.numericOrder || null,
        bbox: unionBox(words),
        yearAssumed: !!d.yearAssumed,
        cutOff,
        selected: d.ambiguous ? null : 0,
        resolvedBy: null,
        confidence,
        lowConfidence: corrected || cutOff || (confidence !== null && confidence < LOW_CONFIDENCE_THRESHOLD),
        notes,
      });
    });
  });

  // Pass 2: resolve ambiguous DD/MM vs MM/DD using other dates on the same label
  const orders = new Set(candidates.map((c) => c.numericOrder).filter(Boolean));
  if (orders.size === 1) {
    const order = [...orders][0];
    const evidence = candidates.find((c) => c.numericOrder === order);
    candidates
      .filter((c) => c.ambiguous && c.selected === null)
      .forEach((c) => {
        const idx = c.interpretations.findIndex((i) => i.format.startsWith(order === 'DMY' ? 'DD' : 'MM'));
        if (idx >= 0) {
          c.selected = idx;
          c.resolvedBy = `Another date on this label ("${evidence.raw}") can only be ${
            order === 'DMY' ? 'day/month/year' : 'month/day/year'
          }, so the same format was applied.`;
        }
      });
  } else if (orders.size > 1) {
    warnings.push('Dates on this label use conflicting formats. Please check each date carefully.');
  }

  // Pass 2b: inkjet print shifted one line up against the labels printed on the pack
  // (Olper's milk: "05 JAN 27" above "EXP:", "EXP: 07 OCT 26", "MFG: 2110 (18:39:15)").
  // Read as printed, the expiry would be the manufacturing date. Shifted only when the layout
  // proves it: a date with no label on the line just above the first labelled line, the last
  // label of the block has no date beside it, and after the shift the start date is before the end date.
  {
    const labelled = candidates.filter((c) => c.label && c.labelSource === 'same line');
    const labelLines = [...new Set(labelled.map((c) => c.lineIndex))].sort((a, b) => a - b);
    const first = labelLines[0];
    if (labelLines.length && labelLines.every((li, k) => li === first + k)) {
      const above = candidates.filter((c) => !c.label && c.lineIndex === first - 1);
      const after = first + labelLines.length;
      const lastLabels = after < lines.length ? perLine[after].labels : [];
      const lastHasDate = candidates.some((c) => c.lineIndex === after);
      if (above.length === 1 && lastLabels.length === 1 && !lastHasDate) {
        // the date on line k belongs to the label on line k + 1
        const moves = [{ c: above[0], label: perLine[first].labels[0] }];
        labelLines.forEach((li) => {
          const c = labelled.find((x) => x.lineIndex === li);
          const next = li + 1 === after ? lastLabels[0] : perLine[li + 1].labels[0];
          if (next) moves.push({ c, label: next });
        });
        const typeOf = (m) => m.label.type;
        const startM = moves.find((m) => typeOf(m) === 'mfg' || typeOf(m) === 'pkd');
        const endM = moves.find((m) => typeOf(m) === 'exp' || typeOf(m) === 'bb');
        if (moves.every((m) => m.label) && startM && endM && olderOf(startM.c, endM.c) === startM.c) {
          for (const { c, label } of moves) {
            c.label = label.type;
            c.labelText = label.text;
            c.labelSource = 'label one line below (print shifted)';
            c.notes.push(`The date print is shifted one line up against the printed labels: this date was matched to "${label.text}" on the line below. Please check.`);
          }
          warnings.push('The printed dates sit one line above their labels (the printer was misaligned). Each date was matched to the label below it. Please check before saving.');
        }
      }
    }
  }

  // Pass 2c: "E10/25 EXP:09/28": a product has one expiry date. A lone "E" before an earlier date on
  // the same line is what is left of a label such as "MFG" that was only read in part.
  for (const c of candidates) {
    const same = candidates.filter((o) => o !== c && o.lineIndex === c.lineIndex && o.labelSource === 'same line');
    if (c.labelText !== 'E' || same.some((o) => o.label === 'mfg')) continue;
    if (!same.some((o) => o.label === 'exp' && o.labelText !== 'E' && olderOf(c, o) === c)) continue;
    c.label = 'mfg';
    c.lowConfidence = true;
    c.notes.push('Its label was read as "E", but the expiry date follows on the same line. Please check this against the product.');
  }

  // Pass 3: choose one candidate per field type
  const fields = { mfg: null, exp: null, bb: null, pkd: null };
  for (const type of Object.keys(fields)) {
    const ofType = candidates.filter((c) => c.label === type);
    if (ofType.length) {
      fields[type] = ofType[0].id;
      if (ofType.length > 1) {
        warnings.push(`More than one ${LABEL_TYPES[type].toLowerCase()} was found. The first one was used. You can choose a different one below.`);
      }
    }
  }

  const byId = (id) => candidates.find((c) => c.id === id);

  // Pass 3b: dates printed without labels - common sense, always flagged for the user to check:
  // of two dates, the earlier is the manufacturing date and the later the expiry date; a single
  // date next to a labelled one takes the other role; a lone date on the pack is the expiry date.
  const assume = (c, type, why) => {
    c.label = type;
    c.labelText = null;
    c.labelSource = 'assumed (no label printed)';
    c.labelAssumed = true;
    c.notes.push(why);
    if (!fields[type]) fields[type] = c.id;
  };
  // (a date that is probably cut off, with nothing to say what it is, is left for the user to choose)
  const unlabeled = candidates.filter((c) => !c.label && !c.cutOff);
  const startId = fields.mfg || fields.pkd;
  const endId = fields.exp || fields.bb;
  if (unlabeled.length === 2 && !startId && !endId) {
    const older = olderOf(unlabeled[0], unlabeled[1]);
    if (older) {
      const newer = older === unlabeled[0] ? unlabeled[1] : unlabeled[0];
      assume(older, 'mfg', 'No label was printed: the earlier of the two dates was taken as the manufacturing date. Please check.');
      assume(newer, 'exp', 'No label was printed: the later of the two dates was taken as the expiry date. Please check.');
      warnings.push('No labels were printed next to the dates: the earlier date was taken as manufacturing and the later one as expiry. Please check before saving.');
    }
  } else if (unlabeled.length === 1) {
    const c = unlabeled[0];
    if (startId && !endId && olderOf(byId(startId), c) === byId(startId)) {
      assume(c, 'exp', 'No label was printed: this date is after the manufacturing date, so it was taken as the expiry date. Please check.');
    } else if (endId && !startId && olderOf(c, byId(endId)) === c) {
      assume(c, 'mfg', 'No label was printed: this date is before the expiry date, so it was taken as the manufacturing date. Please check.');
    } else if (!startId && !endId && candidates.length === 1) {
      assume(c, 'exp', 'Only one date was printed, without a label: it was taken as the expiry date. Please check.');
    }
  }

  // Pass 3c: dates printed without a year - this year, unless that makes no sense for the label
  // (an expiry date already more than two months past -> next year; a manufacturing date in the
  // future -> last year). Flagged for the user to check.
  const todayIso = isoDay(parseToday);
  const daysFromToday = (n) => {
    const d = new Date(parseToday);
    d.setDate(d.getDate() + n);
    return isoDay(d);
  };
  candidates
    .filter((c) => c.yearAssumed)
    .forEach((c) => {
      const cur = c.interpretations[0];
      const [y, m, d] = cur.value.split('-').map(Number);
      let year = y;
      let why = `no year was printed, so this year (${y}) was assumed`;
      if ((c.label === 'exp' || c.label === 'bb') && cur.value < daysFromToday(-60)) {
        year = y + 1;
        why = `no year was printed; ${cur.display.replace(/\/\d{4}$/, '')} this year has already passed, so next year (${year}) was assumed`;
      } else if ((c.label === 'mfg' || c.label === 'pkd') && cur.value > todayIso) {
        year = y - 1;
        why = `no year was printed; this year's date is still in the future, so last year (${year}) was assumed`;
      }
      const adjusted = year !== y ? dayInterp(year, m, d, 'DD MMM') : cur;
      if (adjusted) c.interpretations = [adjusted];
      const shown = c.interpretations[0].display;
      c.notes.push(`Read as ${shown}: ${why}. Please check.`);
      warnings.push(`"${c.raw}" has no year printed; it was read as ${shown}. Please check the year.`);
    });

  // Pass 4: the manufacturing/packing date must be before the expiry/best-before date.
  // Use it to discard impossible interpretations.
  const startC = (fields.mfg && byId(fields.mfg)) || (fields.pkd && byId(fields.pkd));
  const endC = (fields.exp && byId(fields.exp)) || (fields.bb && byId(fields.bb));
  if (startC && endC) {
    const pairResolve = (target, other, targetMustBeAfter) => {
      if (target.selected !== null || other.selected === null) return;
      const ref = other.interpretations[other.selected].value;
      const ok = target.interpretations
        .map((i, idx) => ({ i, idx }))
        .filter(({ i }) => (targetMustBeAfter ? i.value > ref : i.value < ref));
      if (ok.length === 1) {
        target.selected = ok[0].idx;
        target.resolvedBy = targetMustBeAfter
          ? 'Only one reading of this date falls after the manufacturing date.'
          : 'Only one reading of this date falls before the expiry date.';
      }
    };
    pairResolve(endC, startC, true);
    pairResolve(startC, endC, false);

    // Both ambiguous: one printer uses one format for both dates. If only one shared
    // format (DD/MM or MM/DD) puts manufacturing before expiry, that format is proven.
    if (startC.selected === null && endC.selected === null) {
      const order = (c, o) => c.interpretations.findIndex((i) => i.format.startsWith(o));
      const fits = ['DD', 'MM'].filter((o) => {
        const a = order(startC, o);
        const z = order(endC, o);
        return a >= 0 && z >= 0 && startC.interpretations[a].value < endC.interpretations[z].value;
      });
      if (fits.length === 1) {
        const o = fits[0];
        const why = `Both dates on this label use the same format, and only ${
          o === 'DD' ? 'day/month' : 'month/day'
        } puts the manufacturing date before the expiry date.`;
        for (const c of [startC, endC]) {
          c.selected = order(c, o);
          c.resolvedBy = why;
        }
      }
    }
  }

  // Too many years between the two dates: a poorly read manufacturing date ("0915", from a batch
  // number) is not taken over, but can still be chosen.
  if (startC?.lowConfidence && startC.selected !== null && endC && endC.selected !== null) {
    const year = (c) => +c.interpretations[c.selected].value.slice(0, 4);
    if (year(endC) - year(startC) > MAX_LIFE) for (const t of ['mfg', 'pkd']) if (fields[t] === startC.id) fields[t] = null;
  }

  // Pass 4b: warn when the manufacturing date is after the expiry date (conflict, no swap)
  if (startC && endC) {
    const sv = startC.selected !== null ? startC.interpretations[startC.selected].value : null;
    const ev = endC.selected !== null ? endC.interpretations[endC.selected].value : null;
    if (sv && ev && sv >= ev) {
      warnings.push('The manufacturing date appears to be on or after the expiry date. Please check both dates — if the labels are wrong, reassign them below.');
    }
  }

  // Pass 5: still ambiguous after all the evidence above -> day first (DD/MM/YYYY), the format
  // printed on products in Pakistan. The month-first reading stays available to pick instead.
  candidates
    .filter((c) => c.ambiguous && c.selected === null)
    .forEach((c) => {
      const idx = c.interpretations.findIndex((i) => i.format.startsWith('DD'));
      if (idx < 0) return;
      c.selected = idx;
      c.dayFirstDefault = true;
      c.resolvedBy = 'Read day-first (DD/MM/YYYY), the standard on labels in Pakistan.';
      c.notes.push(`Read day-first as ${c.interpretations[idx].display}. If this pack prints month-first, choose the other reading.`);
    });

  // Final warnings
  candidates
    .filter((c) => c.ambiguous && c.selected === null)
    .forEach((c) => warnings.push(`"${c.raw}" is ambiguous (${c.interpretations.map((i) => i.display).join(' or ')}). Please choose the correct one.`));
  if (candidates.some((c) => c.lowConfidence)) {
    warnings.push('Some dates were read with low OCR confidence. Please verify them against the product.');
  }
  if (overallConfidence !== null && overallConfidence < 50) {
    warnings.push(`Overall OCR confidence is low (${Math.round(overallConfidence)}%). Consider retaking the photo closer and with better lighting.`);
  }
  if (!fields.exp && !fields.bb) {
    const unlabeled = candidates.filter((c) => !c.label);
    warnings.push(
      unlabeled.length
        ? 'No date labelled as expiry was found. If one of the detected dates is the expiry date, assign it below, or enter it manually.'
        : 'No expiry date was detected. Please enter it manually if the product has one.'
    );
  }

  const names = nameSuggestions(lines);
  return {
    candidates,
    fields,
    labelTypes: [...new Set(perLine.flatMap((p) => p.labels.map((l) => l.type)))],
    productNameGuess: (names[0] && names[0].text) || '',
    productNameSuggestions: names,
    warnings,
  };
}

export function parseText(text, opts) {
  return parseOcrLines(linesFromText(text), opts);
}

// ---------------------------------------------------------------------------
// Product name guess (see productName.js). Always shown to the user as a suggestion.
// ---------------------------------------------------------------------------
function nameSuggestions(lines) {
  return suggestProductNames([{ engine: 'normal', lines: lines.map((l) => ({ text: l.text, words: l.words, bbox: l.bbox })) }]);
}
