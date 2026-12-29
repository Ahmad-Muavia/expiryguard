/**
 * Date-code reader: line detection + the trained DateCodeNet recogniser.
 *
 * Output has the same shape as the Tesseract wrapper (ocrService.recognizeImage), so the
 * date parser can use either:  { text, confidence, lines: [{ text, confidence, bbox, words }] }
 *
 * Pure JS (no DOM), usable in a Web Worker and in Node tests.
 */
import { runModel, ctcDecode } from './convnet.js';
import { cropScale, downscaleGray } from './imageTransforms.js';
import { detectionImage, detectLines, extractLine } from './lineDetector.js';
import { DARK, LIGHT, findTextRegions } from './textRegions.js';
import { parseOcrLines } from '../services/dateParser.js';

const MAX_SIDE = 1600; // detection/extraction resolution cap
const MAX_LINES = 24;

/** Per-image normalisation – must match training/train.py normalize(). */
export function normalizeLine(data) {
  const n = data.length;
  let mean = 0;
  for (let i = 0; i < n; i++) mean += data[i] / 255;
  mean /= n;
  let v = 0;
  for (let i = 0; i < n; i++) {
    const d = data[i] / 255 - mean;
    v += d * d;
  }
  const std = Math.sqrt(v / n) + 0.01;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = (data[i] / 255 - mean) / std;
  return out;
}

/**
 * CTC sometimes emits a wide punctuation mark twice ("26--01--2018"). Printed codes do not
 * contain doubled separators, so adjacent identical separators are merged into one.
 */
function mergeRepeatedSeparators(chars) {
  const out = [];
  for (const c of chars) {
    const prev = out[out.length - 1];
    if (prev && prev.char === c.char && '-/.:'.includes(c.char)) {
      prev.t1 = c.t1;
      prev.prob = Math.min(prev.prob, c.prob);
      continue;
    }
    out.push({ ...c });
  }
  return out;
}

/**
 * Recognise one already-cropped line image (Float32 gray, height = 32) with an engine:
 * { spec, infer(input, width) => Promise<{probs, T, K}> } (ortEngine.createOrtRunner, or the
 * JS engine wrapped by jsEngine()).
 */
export async function recognizeLine(engine, data, width) {
  const out = await engine.infer(normalizeLine(data), width);
  return mergeRepeatedSeparators(ctcDecode(engine, out));
}

/** Wrap a convnet.loadModel() model as an engine. */
export function jsEngine(model) {
  return { spec: model.spec, infer: async (input, width) => runModel(model, input, width) };
}

function charsToWords(chars, ext, toOrig, ds) {
  const words = [];
  let cur = null;
  for (const ch of chars) {
    if (ch.char === ' ') {
      if (cur) words.push(cur);
      cur = null;
      continue;
    }
    if (!cur) cur = { chars: [] };
    cur.chars.push(ch);
  }
  if (cur) words.push(cur);
  return words.map((wd) => {
    const first = wd.chars[0];
    const last = wd.chars[wd.chars.length - 1];
    const a = ext.map(first.t0 * ds - ds * 0.5);
    const b = ext.map((last.t1 + 1) * ds + ds * 0.5);
    const bbox = toOrig({
      x0: Math.min(a.x, b.x),
      x1: Math.max(a.x, b.x),
      y0: ext.box.y0,
      y1: ext.box.y1,
    });
    return {
      text: wd.chars.map((c) => c.char).join(''),
      confidence: Math.round(100 * Math.min(...wd.chars.map((c) => c.prob))),
      charConfidence: wd.chars.map((c) => Math.round(100 * c.prob)),
      bbox,
    };
  });
}

/**
 * Step 1 – find the text lines of one polarity and cut them out (cheap; no neural network).
 * @param img  { gray, w, h, factor, small } from planCandidates()
 * Returns a plan: { det, toOrig, items: [{ ln, ext }] } where ext.data/ext.width is the
 * 32-px line image to recognise.
 */
function planLines(img, inputHeight, polarity) {
  const toOrig = (b) => ({
    x0: Math.round(b.x0 * img.factor),
    y0: Math.round(b.y0 * img.factor),
    x1: Math.round(b.x1 * img.factor),
    y1: Math.round(b.y1 * img.factor),
  });
  const cutOut = (angle, lines) => lines
    .map((ln) => ({ ln, ext: extractLine(img.gray, img.w, img.h, angle, ln, inputHeight) }))
    .filter((it) => it.ext.width >= 12);
  const det = detectLines(img.small, polarity);
  // keep the strongest lines if there are too many (e.g. a whole package photo)
  let cand = det.lines;
  if (cand.length > MAX_LINES) {
    cand = [...cand].sort((a, b) => b.mass - a.mass).slice(0, MAX_LINES).sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
  }
  const plan = { det, toOrig, items: cutOut(det.angle, cand) };
  // a nearby deskew angle that separates more lines (see detectFromPoints): planned as well
  if (det.alt) {
    const items = cutOut(det.alt.angle, det.alt.lines.slice(0, MAX_LINES));
    if (items.length) plan.alt = { det: det.alt, toOrig, items };
  }
  return plan;
}

/**
 * Step 3 – combine per-line recognition results (chars from recognizeLine, same order
 * as plan.items) into OCR lines with words, boxes and confidences.
 */
export function assembleLines(spec, plan, charsPerItem) {
  const ds = spec.downsample || 4;
  const recognised = plan.items.map(({ ln, ext }, i) => {
    const chars = charsPerItem[i] || [];
    const text = chars.map((c) => c.char).join('').replace(/\s+/g, ' ').trim();
    const visible = chars.filter((c) => c.char !== ' ');
    const conf = visible.length ? visible.reduce((s, c) => s + c.prob, 0) / visible.length : 0;
    return { ln, ext, chars, text, conf, n: visible.length };
  });

  // Where the detector offered a band both whole and split in two, keep the reading the
  // model is more confident about (two lines squeezed into one crop, or half a line, both
  // give low-confidence output).
  const quality = (items) => {
    const n = items.reduce((s, r) => s + r.n, 0);
    return n ? items.reduce((s, r) => s + r.conf * r.n, 0) / n : 0;
  };
  const drop = new Set();
  const groups = new Set(recognised.filter((r) => r.ln.group).map((r) => r.ln.group));
  for (const g of groups) {
    const whole = recognised.filter((r) => r.ln.group === g && r.ln.role === 'whole');
    const parts = recognised.filter((r) => r.ln.group === g && r.ln.role === 'part');
    const loser = quality(whole) > quality(parts) + 0.02 ? parts : whole;
    loser.forEach((r) => drop.add(r));
  }

  const lines = [];
  for (const r of recognised) {
    if (drop.has(r) || !r.text) continue;
    if (r.conf < 0.4 && r.n < 3) continue; // noise blob
    lines.push({
      text: r.text,
      confidence: Math.round(r.conf * 100),
      bbox: plan.toOrig(r.ext.box),
      words: charsToWords(r.chars, r.ext, plan.toOrig, ds),
    });
  }
  const det = plan.det;
  const totalChars = lines.reduce((s, l) => s + l.text.length, 0);
  const confidence = totalChars
    ? lines.reduce((s, l) => s + l.confidence * l.text.length, 0) / totalChars
    : 0;
  return {
    text: lines.map((l) => l.text).join('\n'),
    confidence,
    lines,
    detection: { angle: (det.angle * 180) / Math.PI, polarity: det.polarity, count: det.lines.length },
  };
}

/**
 * Whether print is dark-on-light or light-on-dark cannot be decided reliably from pixels
 * alone for dotted print (the gaps between dots look as "thin" as the dots). So lines are
 * planned for both polarities; if both find the same lines only one plan is kept, otherwise
 * both are recognised and the model's confidence decides (see pickBest). In a text region that was
 * found in one polarity only, the other one is not tried (see textRegions.js).
 */
export function planCandidates(gray, w, h, inputHeight = 32, polarity = DARK | LIGHT) {
  const factor = Math.max(w, h) / MAX_SIDE;
  const img = factor > 1 ? downscaleGray(gray, w, h, factor) : { gray, w, h };
  img.factor = w / img.w;
  img.small = detectionImage(img.gray, img.w, img.h);
  const none = { items: [] };
  const dark = polarity & DARK ? planLines(img, inputHeight, 'dark') : none;
  const light = polarity & LIGHT ? planLines(img, inputHeight, 'light') : none;
  const boxes = (p) => p.items.filter((it) => it.ln.role !== 'whole').map((it) => it.ext.box);
  const iou = (a, b) => {
    const ix = Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0));
    const iy = Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
    const inter = ix * iy;
    const area = (r) => (r.x1 - r.x0) * (r.y1 - r.y0);
    return inter / Math.max(1, area(a) + area(b) - inter);
  };
  const bd = boxes(dark);
  const bl = boxes(light);
  const same = bd.length === bl.length && bd.every((b) => bl.some((c) => iou(b, c) > 0.6));
  const withAlt = (plans) => plans.flatMap((p) => (p.alt ? [p, p.alt] : [p]));
  if (same || !light.items.length) return withAlt([dark]);
  if (!dark.items.length) return withAlt([light]);
  return withAlt([dark, light]);
}

/** Of several assembled results, keep the one with the most confidently read characters. */
export function pickBest(results) {
  const value = (r) => r.lines.reduce((s, l) => s + (l.confidence / 100) ** 2 * l.text.replace(/\s/g, '').length, 0);
  return results.reduce((best, r) => (value(r) > value(best) ? r : best));
}

// ---------------------------------------------------------------------------
// Whole-image reading: text regions → per-region crops → lines → model
// ---------------------------------------------------------------------------

/** Text-line height (px) the region crops are scaled to: what the line detector works best at. */
function regionScale(lineH) {
  if (lineH > 80) return 48 / lineH; // big headings: shrink (the detector handles text up to ~80 px)
  if (lineH < 20) return Math.min(3, 28 / lineH); // tiny print: enlarge
  return 1;
}

/**
 * Step 1 for a whole photo. A photo of a full package is split into text regions (see
 * textRegions.js), each cut out and scaled to a standard text height, as a person would crop
 * it; each crop is then planned like a close-up. A close-up (little text, or large text) is
 * also planned as a whole, as close-ups were always read; assembleImage keeps whichever of the
 * two readings yields more dates.
 *
 * Returns { groups: [{ plans, box, scale }], regions } – recognise every plans[].items[].ext.
 * onGroup(group, index) is called as soon as a group is planned, so that reading can start.
 */
export function planImage(gray, w, h, inputHeight = 32, { mode = 'auto', onGroup } = {}) {
  const groups = [];
  const add = (group) => {
    groups.push(group);
    onGroup?.(group, groups.length - 1);
  };
  const { regions } = mode === 'whole' ? { regions: [] } : findTextRegions(gray, w, h);
  // close-up: little text, a strip or small picture, or large text (a cropped / close photo)
  const hs = regions.map((r) => r.lineH).sort((a, b) => a - b);
  const medianLineH = hs.length ? hs[Math.floor(hs.length / 2)] : 0;
  const strip = Math.max(w, h) > 2.3 * Math.min(w, h); // a crop around a code line
  const closeUp = mode === 'whole' || regions.length <= 4 || strip || Math.max(w, h) <= 1100 || medianLineH >= 0.1 * Math.min(w, h);
  if (closeUp) add({ plans: planCandidates(gray, w, h, inputHeight), box: { x0: 0, y0: 0 }, scale: 1, whole: true });
  if (mode !== 'whole') {
    for (const r of regions) {
      const scales = [regionScale(r.lineH)];
      // The line height of a block of several closely printed, slightly turned lines is easily
      // overestimated (they blur into one band): a 4-line inkjet block on a milk carton measured
      // 85 px for 30 px text and was shrunk until unreadable. A region that would be shrunk is
      // therefore also read at its own size; overlapping lines from the two readings are
      // de-duplicated by the model's confidence (finishLines).
      if (scales[0] < 1) scales.push(1);
      for (const scale of scales) {
        const crop = cropScale(gray, w, h, r, scale);
        if (crop.w < 12 || crop.h < 8) continue;
        const plans = planCandidates(crop.gray, crop.w, crop.h, inputHeight, r.polarity);
        if (plans.some((p) => p.items.length)) add({ plans, box: r, scale });
      }
    }
  }
  return { groups, regions };
}

/** Every line image of a group that has to be recognised, in a flat list: [{ g, p, i, ext }]. */
export const groupJobs = (group, g) => group.plans.flatMap((plan, p) => plan.items.map((it, i) => ({ g, p, i, ext: it.ext })));

/** ... of all groups */
export const planJobs = (planned) => planned.groups.flatMap(groupJobs);

const iouSmall = (a, b) => {
  const ix = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
  const iy = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
  if (ix <= 0 || iy <= 0) return 0;
  return (ix * iy) / Math.max(1, Math.min((a.x1 - a.x0) * (a.y1 - a.y0), (b.x1 - b.x0) * (b.y1 - b.y0)));
};

/**
 * Step 3 for a whole photo: chars[g][p][i] (recognised line chars, same layout as the plans).
 * Each region keeps its better polarity, boxes go back to photo coordinates, a line found by
 * two overlapping regions is kept once (the more confident reading), and lines are put in
 * reading order. For a close-up read both ways, the reading with more dates is kept.
 */
export function assembleImage(spec, planned, chars) {
  const whole = [];
  const parts = [];
  planned.groups.forEach((grp, g) => {
    const best = pickBest(grp.plans.map((plan, p) => assembleLines(spec, plan, (chars[g] && chars[g][p]) || [])));
    const tf = (b) => ({
      x0: Math.round(grp.box.x0 + b.x0 / grp.scale),
      y0: Math.round(grp.box.y0 + b.y0 / grp.scale),
      x1: Math.round(grp.box.x0 + b.x1 / grp.scale),
      y1: Math.round(grp.box.y0 + b.y1 / grp.scale),
    });
    for (const l of best.lines) {
      (grp.whole ? whole : parts).push({ ...l, bbox: tf(l.bbox), words: l.words.map((wd) => ({ ...wd, bbox: tf(wd.bbox) })) });
    }
  });
  const detection = { regions: planned.regions.length, groups: planned.groups.length };
  const fromParts = finishLines(parts, detection);
  if (!planned.groups.some((g) => g.whole)) return fromParts;
  const fromWhole = finishLines(whole, { ...detection, read: 'whole' });
  // the whole-image reading is the proven one for close-ups; use the regions only if they find more
  const a = dateCounts(fromWhole);
  const b = dateCounts(fromParts);
  return b.labelled > a.labelled || (a.dates === 0 && b.dates > 0) ? fromParts : fromWhole;
}

function dateCounts(result) {
  if (!result.lines.length) return { labelled: 0, dates: 0 };
  const parsed = parseOcrLines(result.lines, { overallConfidence: result.confidence });
  return { labelled: Object.values(parsed.fields).filter(Boolean).length, dates: parsed.candidates.length };
}

const lineValue = (l) => (l.confidence / 100) ** 2 * l.text.replace(/\s/g, '').length;

/** Share of a's characters that appear, in order, in b (longest common subsequence / |a|). */
function containedIn(a, b) {
  a = a.replace(/\s/g, '');
  b = b.replace(/\s/g, '');
  if (!a.length) return 1;
  let prev = new Uint16Array(b.length + 1);
  for (let i = 1; i <= a.length; i++) {
    const cur = new Uint16Array(b.length + 1);
    for (let j = 1; j <= b.length; j++) cur[j] = a[i - 1] === b[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1]);
    prev = cur;
  }
  return prev[b.length] / a.length;
}

/**
 * Is line l (weaker) the same text as the already kept line k? Overlapping boxes alone are not
 * enough: two close printed lines (M ... / E ...) overlap once padded. So l must also either
 * repeat k's text, or be a less confident reading sitting on the same text line.
 */
function isDuplicate(l, k) {
  if (iouSmall(k.bbox, l.bbox) <= 0.5) return false;
  if (containedIn(l.text, k.text) >= 0.6) return true;
  const kc = (k.bbox.y0 + k.bbox.y1) / 2;
  const lc = (l.bbox.y0 + l.bbox.y1) / 2;
  return l.confidence < k.confidence - 15 && Math.abs(kc - lc) < 0.25 * (k.bbox.y1 - k.bbox.y0);
}

/** Drop lines found twice by overlapping regions (keep the more confident) and sort into reading order. */
function finishLines(all, detection) {
  const kept = [];
  for (const l of [...all].sort((a, b) => lineValue(b) - lineValue(a))) {
    if (kept.some((k) => isDuplicate(l, k))) continue;
    kept.push(l);
  }
  // A reading of two lines squeezed into one crop (from a region read at two scales) spans two or
  // more lines that were read on their own: it is dropped. ("ExP:0705c/6 27" over "05 JAN 27" and
  // "EXP: 07 OCT 26" on a milk carton.)
  const spans = (l, k) => {
    const cy = (k.bbox.y0 + k.bbox.y1) / 2;
    const ox = Math.min(l.bbox.x1, k.bbox.x1) - Math.max(l.bbox.x0, k.bbox.x0);
    return k !== l && cy > l.bbox.y0 && cy < l.bbox.y1 && ox > 0.5 * (k.bbox.x1 - k.bbox.x0) &&
      k.bbox.y1 - k.bbox.y0 < 0.75 * (l.bbox.y1 - l.bbox.y0);
  };
  for (let i = kept.length - 1; i >= 0; i--) {
    const l = kept[i];
    const inside = kept.filter((k) => spans(l, k));
    if (inside.length >= 2 && inside.every((k) => k.confidence >= l.confidence - 5)) kept.splice(i, 1);
  }
  // rows top to bottom (lines overlapping vertically by half are one row), then left to right
  kept.sort((a, b) => a.bbox.y0 - b.bbox.y0);
  const rows = [];
  for (const l of kept) {
    const row = rows.find((r) => {
      const ov = Math.min(r.y1, l.bbox.y1) - Math.max(r.y0, l.bbox.y0);
      return ov > 0.5 * Math.min(r.y1 - r.y0, l.bbox.y1 - l.bbox.y0);
    });
    if (row) {
      row.lines.push(l);
      row.y0 = Math.min(row.y0, l.bbox.y0);
      row.y1 = Math.max(row.y1, l.bbox.y1);
    } else rows.push({ y0: l.bbox.y0, y1: l.bbox.y1, lines: [l] });
  }
  rows.sort((a, b) => a.y0 - b.y0);
  const lines = rows.flatMap((r) => r.lines.sort((a, b) => a.bbox.x0 - b.bbox.x0));
  const totalChars = lines.reduce((s, l) => s + l.text.length, 0);
  const confidence = totalChars ? lines.reduce((s, l) => s + l.confidence * l.text.length, 0) / totalChars : 0;
  return { text: lines.map((l) => l.text).join('\n'), confidence, lines, detection };
}

/** All steps with an async engine (see recognizeLine). */
export async function readDateCodesAsync(engine, gray, w, h, { onProgress, mode = 'auto' } = {}) {
  const planned = planImage(gray, w, h, engine.spec.inputHeight, { mode });
  const jobs = planJobs(planned);
  const chars = planned.groups.map((grp) => grp.plans.map((p) => new Array(p.items.length)));
  let n = 0;
  for (const j of jobs) {
    chars[j.g][j.p][j.i] = await recognizeLine(engine, j.ext.data, j.ext.width);
    onProgress?.(++n / jobs.length);
  }
  return assembleImage(engine.spec, planned, chars);
}
