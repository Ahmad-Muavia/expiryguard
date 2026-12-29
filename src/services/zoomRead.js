/**
 * Zooming in on the date code of a photo (pure JS, Node-testable; used by scanPipeline.js).
 *
 * On a photo of a whole pack the date code is often only 15-25 px high and surrounded by other
 * print (a DataMatrix square, a barcode, labels in another column). The model can read such small
 * print, but the line detector cannot separate it in one large picture. A person would move the
 * camera closer; this module does the same with the photo:
 *  1. zoomBoxes()    where to look closer: around what the first reading did recognise (a label
 *                    such as "EXP", "MRP" or "Batch", something date-like, a long number)
 *  2. zoomWindows()  small overlapping windows over that place, each enlarged and read on its own
 *  3. voteDates()    the same date is seen by several windows, so they vote. A date cut off by the
 *                    edge of a window is ignored, and of two readings at the same spot the one
 *                    with more votes wins. A date with too little support is marked as uncertain.
 * When the first reading recognised nothing useful, scoutWindows() has a quick look over all
 * printed parts of the photo to find the place first.
 * If that finds no expiry date, the windows are read once more with thin strokes removed
 * (thickOnly): a date stamped across the small print of the label then stands on its own.
 */
import { cropScale } from '../ml/textRegions.js';
import { filter2d } from '../ml/lineDetector.js';
import { parseOcrLines } from './dateParser.js';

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
    .filter((l) => l.score > 0 && l.lineH > 4 && l.lineH < 0.15 * h);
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
const READ_HEIGHT = 55; // text height (px) after enlarging

/** Overlapping windows over a box, those nearest to its centre first. */
export function zoomWindows(box, w, h) {
  const out = [];
  for (const [kw, kh] of WINDOWS) {
    const ww = Math.min(w, kw * box.unit);
    const wh = Math.min(h, kh * box.unit);
    const nx = Math.max(1, Math.ceil((box.x1 - box.x0 - ww) / (ww / 3)) + 1);
    const ny = Math.max(1, Math.ceil((box.y1 - box.y0 - wh) / (wh / 2)) + 1);
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const x0 = Math.round(Math.max(0, Math.min(w - ww, box.x0 + (i * ww) / 3)));
        const y0 = Math.round(Math.max(0, Math.min(h - wh, box.y0 + (j * wh) / 2)));
        const x1 = Math.round(x0 + ww);
        const y1 = Math.round(y0 + wh);
        const dist = Math.hypot(((x0 + x1) / 2 - box.cx) / ww, ((y0 + y1) / 2 - box.cy) / wh);
        out.push({ x0, y0, x1, y1, unit: box.unit, scale: Math.max(1, READ_HEIGHT / box.unit), dist });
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
      if (ink > 0.02) out.push({ x0, y0, x1: x0 + ww, y1: y0 + wh, unit, scale: Math.max(1, READ_HEIGHT / unit), ink });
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
const MAX_LIFE = 8; // years between manufacture and expiry of a real product
const START = ['mfg', 'pkd'];
const LABEL_WORD = { mfg: 'MFG', pkd: 'PKD', exp: 'EXP', bb: 'BEST BEFORE' };

/**
 * @param reads  [{ win, lines }] lines of each window, boxes in window (enlarged) pixels
 * @returns {{ lines, solid }} one line per accepted date ("EXP: 05.27"), in photo coordinates;
 *          solid = both a start and an end date are well supported (no need to read on)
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
      const byPrint = c.label && c.labelSource === 'same line';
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
  // "12.26" is a piece of "31.12.26", not a manufacturing date
  const lifeOk = (a, b) => a.value < b.value && !b.value.startsWith(a.value) && +b.value.slice(0, 4) - +a.value.slice(0, 4) <= MAX_LIFE;
  let end = kept.find((g) => g.label && !isStart(g) && g.votes >= MIN_VOTES);
  let start = kept.find((g) => g.label && isStart(g) && g.votes >= MIN_VOTES);
  if (start && end && !lifeOk(start, end)) {
    // one of the two is wrong: the better supported one stays
    if (start.votes > end.votes) end = null;
    else start = null;
  }
  // A value printed in a column of its own has its label on another line. With both labels on the
  // pack, the earlier date is the manufacturing date and the later one the expiry date.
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
  } else if (!start && !end && hasStart && hasEnd && free.length >= 2) {
    const [a, b] = free[0].value < free[1].value ? free : [free[1], free[0]];
    if (lifeOk(a, b)) {
      start = give(a, 'mfg');
      end = give(b, 'exp');
    }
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
  return { lines, solid: !!(ok(start) && ok(end) && start.value < end.value), groups: kept };
}

/**
 * @param read   async ({ gray, w, h }) => { lines } reads one enlarged window
 * @param frame  { gray, w, h } the photo
 * @param lines  what the first reading recognised (all engines)
 * @param maxMs  start no further windows after this time
 * @returns { text, confidence, lines, solid } or null when no date was found
 */
export async function readZoomed(read, frame, lines, { maxMs = 8000, parallel = 4, onProgress } = {}) {
  const started = Date.now();
  const late = (share = 1) => Date.now() - started > share * maxMs;
  const { w, h } = frame;
  let best = null;
  const hasEnd = (r) => !!r && r.lines.some((l) => !/^(MFG|PKD)/.test(l.text));
  const value = (r) => (r ? r.lines.length + (hasEnd(r) ? 2 : 0) + (r.solid ? 1 : 0) : 0);
  /** Read windows (several at a time); after each round `enough` may stop it. */
  const readAll = async (wins, prepare, { share = 1, enough = () => false } = {}) => {
    const reads = [];
    for (let k = 0; k < wins.length && !late(share); k += 2 * parallel) {
      const queue = wins.slice(k, k + 2 * parallel);
      await Promise.all(Array.from({ length: parallel }, async () => {
        while (queue.length) {
          const win = queue.shift();
          const r = await read(prepare(cropScale(frame.gray, w, h, win, win.scale), win));
          reads.push({ win, lines: r.lines });
          onProgress?.(Math.min(1, (Date.now() - started) / maxMs));
        }
      }));
      if (enough(reads)) break;
    }
    return reads;
  };
  const plain = (crop) => crop;
  const thick = (crop, win) => thickOnly(crop, win.unit * win.scale);
  const vote = (reads) => {
    const r = voteDates([...scouted, ...reads], w, h);
    if (value(r) >= value(best)) best = r;
    return r.solid;
  };

  const finish = () => {
    if (!best?.lines.length) return null;
    const confidence = best.lines.reduce((n, l) => n + l.confidence, 0) / best.lines.length;
    return { text: best.lines.map((l) => l.text).join('\n'), confidence, lines: best.lines, solid: best.solid, groups: best.groups };
  };

  let scouted = [];
  let boxes = zoomBoxes(lines, w, h);
  if (!boxes.length) {
    scouted = await readAll(scoutWindows(frame), plain, { share: 0.5, enough: vote });
    if (best?.solid) return finish();
    const found = scouted.flatMap(({ win, lines: ls }) => ls.map((l) => ({
      text: l.text,
      bbox: {
        x0: win.x0 + l.bbox.x0 / win.scale,
        x1: win.x0 + l.bbox.x1 / win.scale,
        y0: win.y0 + l.bbox.y0 / win.scale,
        y1: win.y0 + l.bbox.y1 / win.scale,
      },
    })));
    boxes = zoomBoxes(found, w, h);
    if (!boxes.length) return null;
  }
  const places = boxes.map((box) => zoomWindows(box, w, h));
  for (const [prepare, share] of [[plain, 0.75], [thick, 1]]) {
    for (const wins of places) {
      await readAll(wins, prepare, { share, enough: vote });
      if (best?.solid) break;
    }
    if (hasEnd(best) || late()) break;
  }
  return finish();
}
