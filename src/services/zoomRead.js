/**
 * Zooming in on the date code of a photo (pure JS, Node-testable; used by scanPipeline.js).
 *
 * On a photo of a whole pack the date code is often only 15-25 px high and surrounded by other
 * print (a DataMatrix square, a barcode, labels in another column). The model can read such small
 * print, but the line detector cannot separate it in one large picture. A person would move the
 * camera closer; this module does the same with the photo:
 *  1. zoomBoxes()    where to look closer: around what the first reading did recognise (a label
 *                    such as "EXP", "MRP" or "Batch", something date-like, a long number)
 *  2. zoomWindows()  small overlapping windows over that place, each enlarged and read on its own;
 *                    in two sizes, because the height of the text is only an estimate
 *  3. voteDates()    the same date is seen by several windows, so they vote. A date cut off by the
 *                    edge of a window is ignored, and of two readings at the same spot the one
 *                    with more votes wins. A date with too little support is marked as uncertain.
 * When the first reading recognised nothing useful, scoutWindows() has a quick look over all
 * printed parts of the photo to find the place first.
 * Windows that show no expiry date are read once more with thin strokes removed (thickOnly): a date
 * stamped across the small print of the label then stands on its own.
 * readZoomed() puts this together: the windows nearest to the place come first, and it stops as soon
 * as more of them would not change the result.
 */
import { cropScale } from '../ml/imageTransforms.js';
import { filter2d } from '../ml/windowFilter.js';
import { MAX_LIFE, parseOcrLines } from './dateParser.js';

const HINTS = [
  // date-like: 07-28, 11/2026, 31.12.26
  [/(?<!\d)\d{1,2}\s?[/.\-]\s?(?:\d{1,2}\s?[/.\-]\s?)?(?:20)?[2-4]\d(?!\d)/, 4],
  // labels printed around the code
  [/(?<![A-Z])(?:M[FE][GD69]|EXP|EXPIRY|BEST\s?BEFORE|USE\s?BY|PKD|PROD)(?![A-Z])/, 4],
  [/(?<![A-Z])(?:M\.?\s?R\.?\s?P|BATCH|LOT|B\.?\s?NO|B\s?#)/, 3],
  // long codes (batch number, GTIN)
  [/\d{4,}/, 1.5],
];

export function hintScore(text) {
  const t = text.toUpperCase();
  return HINTS.reduce((s, [re, v]) => s + (re.test(t) ? v : 0), 0);
}

const gapX = (a, b) => Math.max(a.x0, b.x0) - Math.min(a.x1, b.x1);
const gapY = (a, b) => Math.max(a.y0, b.y0) - Math.min(a.y1, b.y1);

/**
 * Where to look closer.
 * @param lines  recognised lines of all engines [{ text, bbox }], in photo coordinates
 * @returns [{ x0, y0, x1, y1, cx, cy, unit, score }] best first; unit = assumed text height
 */
export function zoomBoxes(lines, w, h, { max = 2, minScore = 3 } = {}) {
  const side = Math.max(w, h);
  const hints = lines
    .filter((l) => l.bbox && l.text)
    .map((l) => ({ ...l.bbox, score: hintScore(l.text), date: HINTS[0][0].test(l.text), lineH: l.bbox.y1 - l.bbox.y0 }))
    .filter((l) => l.score > 0 && l.lineH > 4 && l.lineH < 0.12 * side);
  // hints close to each other belong to one printed block
  const groups = [];
  for (const l of hints.sort((a, b) => b.score - a.score)) {
    const near = 0.05 * side;
    const g = groups.find((k) => gapY(k, l) < near && gapX(k, l) < 2 * near);
    if (!g) {
      groups.push({ ...l });
      continue;
    }
    g.x0 = Math.min(g.x0, l.x0);
    g.y0 = Math.min(g.y0, l.y0);
    g.x1 = Math.max(g.x1, l.x1);
    g.y1 = Math.max(g.y1, l.y1);
    g.lineH = Math.min(g.lineH, l.lineH);
    g.score += l.score;
    g.date = g.date || l.date;
  }
  return groups
    .filter((g) => g.score >= minScore) // a long number alone is not worth the time
    .sort((a, b) => b.score - a.score)
    .slice(0, max)
    .map((g) => {
      // a box around tilted print is taller than the print, so the text height is kept in the
      // range in which print is legible but was missed by the first reading
      const unit = Math.min(0.0225 * side, Math.max(0.0165 * side, g.lineH));
      // the value may be a column to the right of its label, or on the lines above / below it
      const left = 5 * unit;
      const right = 12 * unit;
      const padY = 2.5 * unit;
      return {
        x0: Math.max(0, g.x0 - left),
        y0: Math.max(0, g.y0 - padY),
        x1: Math.min(w, g.x1 + right),
        y1: Math.min(h, g.y1 + padY),
        cx: (g.x0 + g.x1) / 2 + (g.date ? 0 : 5 * unit), // only labels seen so far: start beside them
        cy: (g.y0 + g.y1) / 2,
        unit,
        score: g.score,
      };
    });
}

const WINDOWS = [[12, 5], [14, 3.2]]; // width x height, in text heights
const SIZES = [1, 0.75]; // of the estimated text height
const READ_HEIGHT = 55; // text height (px) after enlarging
const PARALLEL = 4; // windows read at the same time
const ROUND = 8; // windows read before the votes are counted again
const EXTRA_ROUNDS = 1; // to look for the manufacturing date once the expiry date is certain
const STILL_ROUNDS = 2; // stop when this many rounds in a row brought no further support

/** Enlarge small print; larger print is legible as it is, unless it is too big for the line detector. */
const scaleFor = (unit) => (unit > 80 ? READ_HEIGHT / unit : Math.max(1, READ_HEIGHT / unit));

/** Overlapping windows over a box, those nearest to its centre first. */
export function zoomWindows(box, w, h) {
  const out = [];
  for (const [size, [kw, kh]] of SIZES.flatMap((k) => WINDOWS.map((win) => [k, win]))) {
    const unit = size * box.unit;
    const ww = Math.min(w, kw * unit);
    const wh = Math.min(h, kh * unit);
    const nx = Math.max(1, Math.ceil((box.x1 - box.x0 - ww) / (ww / 3)) + 1);
    const ny = Math.max(1, Math.ceil((box.y1 - box.y0 - wh) / (wh / 2)) + 1);
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const x0 = Math.round(Math.max(0, Math.min(w - ww, box.x0 + (i * ww) / 3)));
        const y0 = Math.round(Math.max(0, Math.min(h - wh, box.y0 + (j * wh) / 2)));
        const x1 = Math.round(x0 + ww);
        const y1 = Math.round(y0 + wh);
        const dist = Math.hypot(((x0 + x1) / 2 - box.cx) / ww, ((y0 + y1) / 2 - box.cy) / wh);
        out.push({ x0, y0, x1, y1, unit, scale: scaleFor(unit), dist });
      }
    }
  }
  return out.sort((a, b) => a.dist - b.dist);
}

/**
 * A coarse look over the whole photo: windows side by side, only where there is something printed
 * (many dark/light changes along the rows), most text-like first.
 */
export function scoutWindows({ gray, w, h }, { max = 28 } = {}) {
  const unit = 0.021 * Math.max(w, h);
  const ww = Math.round(Math.min(w, 13 * unit));
  const wh = Math.round(Math.min(h, 5.5 * unit));
  const nx = Math.ceil((w - ww) / (0.75 * ww)) + 1;
  const ny = Math.ceil((h - wh) / (0.7 * wh)) + 1;
  const gap = Math.max(1, Math.round(0.12 * unit)); // about a stroke width
  const out = [];
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const x0 = nx > 1 ? Math.round((i * (w - ww)) / (nx - 1)) : 0;
      const y0 = ny > 1 ? Math.round((j * (h - wh)) / (ny - 1)) : 0;
      let edges = 0;
      let n = 0;
      for (let y = y0; y < y0 + wh; y += 3) {
        for (let x = x0; x + gap < x0 + ww; x += gap, n++) if (Math.abs(gray[y * w + x] - gray[y * w + x + gap]) > 18) edges++;
      }
      const ink = edges / Math.max(1, n);
      if (ink > 0.02) out.push({ x0, y0, x1: x0 + ww, y1: y0 + wh, unit, scale: scaleFor(unit), ink });
    }
  }
  return out.sort((a, b) => b.ink - a.ink).slice(0, max);
}

/**
 * Remove dark strokes thinner than about a sixth of the text height (morphological closing).
 * Bold stamped or inkjet characters keep their shape; the small print under them disappears.
 */
export function thickOnly({ gray, w, h }, textHeight) {
  const r = Math.max(1, Math.round(0.08 * textHeight));
  return { gray: filter2d(filter2d(gray, w, h, r, true), w, h, r, false), w, h };
}

const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
// a run of digits ("0215") is easily a part of a batch number
const KIND_WEIGHT = { 'numeric-full': 1.4, 'numeric-compact': 0.4, 'numeric-space': 0.6, 'numeric-space-my-short': 0.4 };
const MIN_VOTES = 0.5; // less support than this is a guess: left for the user to fill in
const START = ['mfg', 'pkd'];
const LABEL_WORD = { mfg: 'MFG', pkd: 'PKD', exp: 'EXP', bb: 'BEST BEFORE' };

/** Nothing is manufactured in the future: such a date ('2028-10' or '2028-10-05') can only be an end date. */
function isFuture(value) {
  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  return value > today.slice(0, value.length);
}

/**
 * @param reads  [{ win, lines }] lines of each window, boxes in window (enlarged) pixels
 * @returns {{ lines, solid }} one line per accepted date ("EXP: 05.27"), in photo coordinates;
 *          solid = both a start and an end date are well supported (no need to read on);
 *          sureEnd = the end date is
 */
export function voteDates(reads, w, h) {
  const seen = []; // every sighting of a date
  const labelsSeen = new Set();
  for (const { win, lines } of reads) {
    const parsed = parseOcrLines(lines, { keepShort: true });
    for (const t of parsed.labelTypes) labelsSeen.add(t);
    const m = 0.3 * win.unit * win.scale;
    const ww = (win.x1 - win.x0) * win.scale;
    for (const c of parsed.candidates) {
      if (!c.bbox || c.selected === null) continue;
      if (c.yearAssumed) continue; // "05 JAN": the year is outside the window
      const at = c.lineText.indexOf(c.raw);
      const first = at <= 0;
      const last = at < 0 || at + c.raw.length >= c.lineText.length;
      if ((first && c.bbox.x0 < m && win.x0 > 0) || (last && c.bbox.x1 > ww - m && win.x1 < w)) continue; // cut off
      // "11/20" is the beginning of "11/2026", not November 2020
      if (c.kind === 'numeric-my-short' && /\D20$/.test(c.raw)) continue;
      // a label behind the date belongs to the next one, which the window cuts off
      const byPrint = c.label && c.labelSource === 'same line' && !(at >= 0 && c.lineText.indexOf(c.labelText, at + c.raw.length) >= 0);
      seen.push({
        value: c.interpretations[c.selected].value,
        raw: c.raw,
        label: byPrint ? c.label : null,
        weight: ((c.confidence ?? 50) / 100) ** 3 * (KIND_WEIGHT[c.kind] ?? 1) * (c.corrected ? 0.5 : 1) * (first && /^\d\D/.test(c.raw) ? 0.5 : 1),
        x: win.x0 + (c.bbox.x0 + c.bbox.x1) / 2 / win.scale,
        y: win.y0 + (c.bbox.y0 + c.bbox.y1) / 2 / win.scale,
        bw: (c.bbox.x1 - c.bbox.x0) / win.scale,
        unit: win.unit,
        confidence: c.confidence ?? 50,
      });
    }
  }
  let groups = [];
  for (const s of seen) {
    let g = groups.find((k) => k.value === s.value);
    if (!g) groups.push((g = { value: s.value, items: [], votes: 0 }));
    g.items.push(s);
    g.votes += s.weight;
  }
  groups.forEach((g) => {
    g.x = median(g.items.map((s) => s.x));
    g.y = median(g.items.map((s) => s.y));
    g.bw = median(g.items.map((s) => s.bw));
    g.unit = g.items[0].unit;
    const by = {};
    for (const s of g.items) if (s.label) by[s.label] = (by[s.label] || 0) + s.weight;
    g.label = Object.keys(by).sort((a, b) => by[b] - by[a])[0] || null;
  });
  groups.sort((a, b) => b.votes - a.votes);
  // two readings of the same print: the one with more votes stays, and is doubtful if it was close
  const longest = (g) => g.items.reduce((m, s) => (s.raw.length > m.length ? s.raw : m), '');
  const kept = [];
  for (const g of groups) {
    const rival = kept.find((k) => Math.abs(k.y - g.y) < 0.6 * g.unit && Math.abs(k.x - g.x) < 0.5 * (k.bw + g.bw));
    if (rival) {
      if (longest(g).length > longest(rival).length && longest(g).includes(longest(rival)) && g.votes > 0.3 * rival.votes) {
        kept[kept.indexOf(rival)] = g; // the rival is only a part of this date
        continue;
      }
      if (g.votes > 0.5 * rival.votes) rival.doubtful = true;
      continue;
    }
    kept.push(g);
  }
  // one start and one end date: the best supported ones
  const isStart = (g) => START.includes(g.label);
  // a manufacturing date in the future: its label was not read correctly
  for (const g of kept) if (isStart(g) && isFuture(g.value)) g.label = null;
  // "12.26" and "1.12.26" are pieces of "31.12.26", not a manufacturing date
  const digits = (g) => longest(g).replace(/\D/g, '');
  const lifeOk = (a, b) => a.value < b.value && !isFuture(a.value) && !digits(b).endsWith(digits(a)) && +b.value.slice(0, 4) - +a.value.slice(0, 4) <= MAX_LIFE;
  let end = kept.find((g) => g.label && !isStart(g) && g.votes >= MIN_VOTES);
  let start = kept.find((g) => g.label && isStart(g) && g.votes >= MIN_VOTES);
  if (start && end && !lifeOk(start, end)) {
    // one of the two is wrong: the better supported one stays
    if (start.votes > end.votes) end = null;
    else start = null;
  }
  // A value printed in a column of its own has its label on another line. Of two dates, the earlier
  // is the manufacturing date and the later the expiry date; one in the future is the expiry date.
  const free = kept.filter((g) => !g.label && g.votes >= 0.8);
  const hasStart = START.some((t) => labelsSeen.has(t));
  const hasEnd = labelsSeen.has('exp') || labelsSeen.has('bb');
  const give = (g, label) => Object.assign(g, { label, assumed: true });
  if (start && !end && hasEnd) {
    const g = free.find((k) => lifeOk(start, k));
    if (g) end = give(g, 'exp');
  } else if (end && !start && hasStart) {
    const g = free.find((k) => lifeOk(k, end));
    if (g) start = give(g, 'mfg');
  } else if (!start && !end && (hasStart || hasEnd) && free.length) {
    const [a, b] = free.slice(0, 2).sort((p, q) => (p.value < q.value ? -1 : 1));
    if (b && lifeOk(a, b)) {
      start = give(a, 'mfg');
      end = give(b, 'exp');
    } else if (hasEnd && isFuture(free[0].value)) end = give(free[0], 'exp');
  }
  const lines = [start, end].filter(Boolean).sort((a, b) => a.y - b.y).map((g) => {
    const top = g.items.reduce((m, s) => (s.raw.length > m.raw.length || (s.raw.length === m.raw.length && s.weight > m.weight) ? s : m));
    const sure = !g.doubtful && !g.assumed && g.votes >= 1.3;
    const confidence = sure ? Math.max(70, top.confidence) : Math.min(60, top.confidence);
    const box = {
      x0: Math.max(0, Math.round(g.x - g.bw / 2)),
      x1: Math.min(w, Math.round(g.x + g.bw / 2)),
      y0: Math.max(0, Math.round(g.y - 0.6 * g.unit)),
      y1: Math.min(h, Math.round(g.y + 0.6 * g.unit)),
    };
    const words = [`${LABEL_WORD[g.label]}:`, ...top.raw.split(/\s+/)].map((text) => ({ text, confidence, bbox: box }));
    return { text: words.map((x) => x.text).join(' '), confidence, bbox: box, words };
  });
  const ok = (g) => g && !g.doubtful && g.votes >= 1.6;
  return { lines, solid: !!(ok(start) && ok(end) && start.value < end.value), sureEnd: !!ok(end), groups: kept };
}

/** Read windows of a photo, a few at a time: [{ win, lines }]. */
async function readWindows(read, { gray, w, h }, wins, { prepare, onRead }) {
  const queue = [...wins];
  const reads = [];
  await Promise.all(Array.from({ length: PARALLEL }, async () => {
    while (queue.length) {
      const win = queue.shift();
      const { lines } = await read(prepare(cropScale(gray, w, h, win, win.scale), win));
      reads.push({ win, lines });
      onRead?.();
    }
  }));
  return reads;
}

const plain = (crop) => crop;
const thick = (crop, win) => thickOnly(crop, win.unit * win.scale);

/**
 * A quick second look, for the live camera: is an expiry date of the previous picture read again at
 * its place in this one? The nearest windows are read as they are and with thin strokes removed.
 * @param date  { value: '2028-10', bbox }
 * @returns true / false, or null when it turns out to be the manufacturing date
 */
export async function readAgain(read, frame, { value, bbox }) {
  const { w, h } = frame;
  const unit = (bbox.y1 - bbox.y0) / 1.2;
  const cx = (bbox.x0 + bbox.x1) / 2;
  const cy = (bbox.y0 + bbox.y1) / 2;
  const place = {
    x0: Math.max(0, cx - 9 * unit), x1: Math.min(w, cx + 9 * unit), y0: Math.max(0, cy - 4 * unit), y1: Math.min(h, cy + 4 * unit), cx, cy, unit,
  };
  const nearest = zoomWindows(place, w, h).slice(0, PARALLEL);
  const reads = [];
  for (const prepare of [plain, thick]) {
    reads.push(...(await readWindows(read, frame, nearest, { prepare })));
    const g = voteDates(reads, w, h).groups.find((x) => x.value === value && x.votes >= 0.8);
    if (g && START.includes(g.label)) return null;
    // a date in the past could be the manufacturing date: then its label has to be read again too
    if (g && (g.label || isFuture(value))) return true;
  }
  return false;
}

/**
 * @param read        async ({ gray, w, h }) => { lines } reads one enlarged window
 * @param frame       { gray, w, h } the photo
 * @param lines       what the model recognised in the whole photo: it shows where to look, and its
 *                    dates count as one more sighting
 * @param more        promise of the lines of the slower engine, waited for only if `lines` do not
 *                    lead to an expiry date
 * @param scout       look all over the photo when nothing shows where the date is
 * @param places      where to look (from zoomBoxes), if that is known already
 * @param skip        leave out so many of the nearest windows (live camera: they were read, without
 *                    success, in the picture before)
 * @param maxMs       start no further windows after this time
 * @param maxWindows  ... or after this many windows
 * @returns { text, confidence, lines, solid, sureEnd } or null when no date was found
 */
export async function readZoomed(read, frame, lines, { more = null, scout = true, places = null, skip = 0, maxMs = 6000, maxWindows = 64, onProgress } = {}) {
  const { w, h } = frame;
  let started = Date.now();
  let windows = 0;
  const spent = () => Math.max((Date.now() - started) / maxMs, windows / maxWindows);
  const onRead = () => {
    windows++;
    onProgress?.(Math.min(1, spent()));
  };
  const readAll = (wins, prepare) => readWindows(read, frame, wins, { prepare, onRead });

  let best = null;
  let support = 0;
  let still = 0;
  let extra = 0;
  const hasEnd = (r) => !!r && r.lines.some((l) => !/^(MFG|PKD)/.test(l.text));
  const value = (r) => (r ? r.lines.length + (hasEnd(r) ? 2 : 0) + (r.solid ? 1 : 0) : 0);
  /** Count the votes; true when more windows would not change the result. */
  const settled = (reads, r = voteDates(reads, w, h)) => {
    if (value(r) >= value(best)) best = r;
    const now = r.groups.reduce((n, g) => n + (g.label ? g.votes : 0), 0);
    still = now > support + 0.1 ? 0 : still + 1;
    support = Math.max(support, now);
    if (r.solid || (hasEnd(r) && still >= STILL_ROUNDS)) return true;
    // With the expiry date certain, only a little more is spent on the manufacturing date: on many
    // packs it is not printed, or not legible.
    return r.sureEnd && ++extra > EXTRA_ROUNDS;
  };

  let done = false;
  const scouted = [];
  /** Count the votes of a place, and choose where in it to look next. */
  const count = (p) => {
    const r = voteDates(p.reads, w, h);
    done = settled(p.reads, r);
    // The other date is printed close to the one found: beside it, or on the next line.
    const g = r.groups.find((x) => x.votes >= MIN_VOTES);
    if (!g) return;
    p.found = true;
    p.start = START.includes(g.label);
    const side = g.label && !START.includes(g.label) ? -1 : 1; // before an expiry date, after a manufacturing date
    const [x, y] = [g.x + side * 2 * g.unit, g.y + side * 0.75 * g.unit];
    const off = (win) => Math.hypot(((win.x0 + win.x1) / 2 - x) / (win.x1 - win.x0), ((win.y0 + win.y1) / 2 - y) / (win.y1 - win.y0));
    p.wins.sort((a, b) => off(a) - off(b));
  };
  /** Read the windows of some places in turns, until `share` of the time is spent. */
  const readPlaces = async (boxes, share = 1) => {
    if (done || !boxes.length) return;
    const whole = { win: { x0: 0, y0: 0, x1: w, y1: h, unit: boxes[0].unit, scale: 1 }, lines };
    const open = boxes.map((box) => {
      const wins = zoomWindows(box, w, h);
      return { wins: wins.slice(skip % wins.length), reads: [whole, ...scouted] };
    });
    count(open[0]);
    for (let turn = 0; ; turn++) {
      const left = open.filter((p) => p.wins.length);
      if (!left.length) return;
      const p = left.find((x) => x.found) || left[turn % left.length];
      const wins = p.wins.splice(0, ROUND);
      const before = p.start;
      for (const prepare of [plain, thick]) {
        if (done || spent() >= share) return;
        // not needed, or the manufacturing date was found just now: the next windows are aimed beside it
        if (prepare === thick && (hasEnd(best) || (p.start && !before))) continue;
        p.reads.push(...(await readAll(wins, prepare)));
        count(p);
      }
    }
  };

  const boxes = places || zoomBoxes(lines, w, h);
  await readPlaces(boxes, more ? 0.67 : 1);
  if (more && !hasEnd(best)) {
    const waiting = Date.now();
    const all = zoomBoxes([...lines, ...(await more)], w, h);
    started += Date.now() - waiting; // the wait does not count
    const isNew = (b) => !boxes.some((k) => b.cx > k.x0 && b.cx < k.x1 && b.cy > k.y0 && b.cy < k.y1);
    const others = all.filter(isNew);
    await readPlaces(others);
    boxes.push(...others);
  }
  if (!boxes.length && scout) {
    const wins = scoutWindows(frame);
    while (wins.length && !done && spent() < 0.5) {
      scouted.push(...(await readAll(wins.splice(0, ROUND), plain)));
      done = settled(scouted);
    }
    const seen = scouted.flatMap(({ win, lines: ls }) => ls.map((l) => ({
      text: l.text,
      bbox: {
        x0: win.x0 + l.bbox.x0 / win.scale,
        x1: win.x0 + l.bbox.x1 / win.scale,
        y0: win.y0 + l.bbox.y0 / win.scale,
        y1: win.y0 + l.bbox.y1 / win.scale,
      },
    })));
    await readPlaces(zoomBoxes(seen, w, h));
  }
  if (!best?.lines.length) return null;
  const confidence = best.lines.reduce((n, l) => n + l.confidence, 0) / best.lines.length;
  return { ...best, text: best.lines.map((l) => l.text).join('\n'), confidence };
}
