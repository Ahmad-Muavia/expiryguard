/**
 * Text-region proposals for WHOLE-PRODUCT photos.
 *
 * The line detector (lineDetector.js) works on a crop that contains just the text: it builds one
 * projection profile across the whole image. On a full package photo that fails (the product
 * name, a paragraph of ingredients and the small date code side by side become one "line", and
 * big graphics drown out faint dotted print). This module does what a person does when cropping:
 * it finds every block of text in the photo, and returns each block as its own crop, rescaled so
 * the text is a standard height. Each crop then goes through the normal line detector + model.
 *
 * Method (at ~1000 px): morphological top-hat in both polarities (thin strokes and dots of any
 * text up to large headings, but not the edges of package graphics) → noise-adaptive threshold →
 * horizontal dilation joins characters/dots into line blobs → connected components → filters
 * (size, ink density, shape) → merging of neighbouring blobs into regions. This is done twice, with
 * a plain and a stricter threshold (see SHARE), and the second pass adds the lines the first missed.
 *
 * Pure JS, no DOM.
 */
import { downscaleGray } from './imageTransforms.js';
import { noiseLevel, quantiles, topHat } from './lineDetector.js';
import { filter2d } from './windowFilter.js';

const WORK_SIDE = 1000;
// Strict threshold: print is at least this strong compared with the strongest stroke within NEAR
// pixels. With the plain threshold alone, the texture of cardboard or cloth (much weaker than the
// print, but above the noise) can tie all the lines of a label into one blob that is too big for
// text, and every one of them is lost. With the strict one alone, faint print beside bold print is.
const SHARE = 0.5;
const NEAR = 12;
const MAX_BLOBS = 300;
export const DARK = 1; // dark print on a lighter ground
export const LIGHT = 2;

/** Binary dilation with a (2rx+1) x 3 rectangle. */
function dilate(bin, w, h, rx) {
  const wide = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let until = -1; // last column reached by the set pixels so far
    for (let x = 0; x < Math.min(rx, w); x++) if (bin[row + x]) until = x + rx;
    for (let x = 0; x < w; x++) {
      if (x + rx < w && bin[row + x + rx]) until = x + 2 * rx;
      if (x <= until) wide[row + x] = 1;
    }
  }
  const out = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) out[i] = wide[i] | (i >= w ? wide[i - w] : 0) | (i + w < w * h ? wide[i + w] : 0);
  return out;
}

/**
 * Connected components (4-connected) of a mask, in reading order: { x0, y0, x1, y1, n, runs }.
 * Works on runs (stretches of set pixels in a row): a run joins the runs it touches in the row
 * above. runs lists the component's stretches as [first pixel index, last + 1].
 */
function components(mask, w, h) {
  const from = [];
  const to = [];
  const parent = [];
  const find = (i) => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]];
    return i;
  };
  let above = 0; // runs of the row above: above .. first - 1
  for (let y = 0; y < h; y++) {
    const first = from.length;
    const end = (y + 1) * w;
    for (let i = y * w; i < end; i++) {
      if (!mask[i]) continue;
      const a = i;
      while (i < end && mask[i]) i++;
      const id = from.length;
      from.push(a);
      to.push(i);
      parent.push(id);
      while (above < first && to[above] + w <= a) above++;
      for (let k = above; k < first && from[k] + w < i; k++) {
        const p = find(k);
        const q = find(id);
        if (p < q) parent[q] = p;
        else parent[p] = q;
      }
    }
    above = first;
  }
  const byRoot = new Map();
  for (let k = 0; k < from.length; k++) {
    const y = Math.floor(from[k] / w);
    const x0 = from[k] - y * w;
    const x1 = to[k] - y * w;
    const root = find(k);
    let c = byRoot.get(root);
    if (!c) byRoot.set(root, (c = { x0, y0: y, x1, y1: y + 1, n: 0, runs: [] }));
    c.x0 = Math.min(c.x0, x0);
    c.x1 = Math.max(c.x1, x1);
    c.y1 = y + 1;
    c.n += x1 - x0;
    c.runs.push([from[k], to[k]]);
  }
  return [...byRoot.values()];
}

/**
 * Height of one text line inside a blob. Closely printed lines can merge into one blob, so the
 * row profile of the glyph pixels is split into bands and the median band height is used.
 */
function textLineHeight(glyphs, w, b) {
  const bh = b.y1 - b.y0;
  const prof = new Float32Array(bh);
  let max = 0;
  for (let y = 0; y < bh; y++) {
    let n = 0;
    const row = (b.y0 + y) * w;
    for (let x = b.x0; x < b.x1; x++) n += glyphs[row + x];
    prof[y] = n;
    if (n > max) max = n;
  }
  const runs = [];
  let start = -1;
  for (let y = 0; y <= bh; y++) {
    const on = y < bh && prof[y] > 0.12 * max;
    if (on && start < 0) start = y;
    if (!on && start >= 0) {
      const last = runs[runs.length - 1];
      if (last && start - last[1] <= 3) last[1] = y; // gaps between dot rows are not line gaps
      else runs.push([start, y]);
      start = -1;
    }
  }
  const bands = runs.map(([a, c]) => c - a).filter((hh) => hh >= 3);
  if (bands.length < 2) {
    // two lines touching: a clear valley in the middle of the (smoothed) profile
    let best = -1;
    let bestV = Infinity;
    const sm = (y) => (prof[Math.max(0, y - 1)] + prof[y] + prof[Math.min(bh - 1, y + 1)]) / 3;
    for (let y = Math.ceil(bh * 0.3); y <= Math.floor(bh * 0.7); y++) {
      const v = sm(y);
      if (v < bestV) {
        bestV = v;
        best = y;
      }
    }
    if (best > 0 && bestV < 0.3 * max) return Math.max(best, bh - best);
    return bh;
  }
  bands.sort((a, c) => a - c);
  return Math.min(bh, bands[Math.floor(bands.length / 2)] + 2);
}

/** Line-shaped blobs of print in one polarity: [with the plain threshold, with the strict one]. */
function lineBlobs(gray, w, h, polarity, maxH) {
  // The window (21 px) is wider than text strokes: the map responds to strokes and dots, but not to
  // the soft or step edges of package graphics, so text that touches a design element stays
  // separate from it.
  const g = topHat(gray, w, h, 10, polarity);
  const step = Math.max(1, Math.floor((w * h) / 150000));
  const [med] = quantiles(g, [0.5], step);
  const thr = Math.max(14, med + 7 * noiseLevel(g, step, med));
  const strongest = filter2d(g, w, h, NEAR, true);
  return [0, SHARE].map((share) => {
    const bin = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) if (g[i] > thr && g[i] > share * strongest[i]) bin[i] = 1;
    return blobsOf(bin, w, h, maxH, share > 0).map((b) => ({ ...b, polarity: polarity === 'dark' ? DARK : LIGHT }));
  });
}

/** Blobs of a mask that look like a line of text: { x0, y0, x1, y1, h, glyph }. */
function blobsOf(bin, w, h, maxH, strict) {
  // Character level: drop components that cannot be glyphs or dots - long thin outlines of
  // panels and shapes, big blurred edges, huge areas.
  const glyphs = new Uint8Array(w * h);
  for (const c of components(bin, w, h)) {
    const cw = c.x1 - c.x0;
    const ch = c.y1 - c.y0;
    const big = Math.max(cw, ch);
    if (ch > maxH || cw > 0.5 * w) continue;
    if (big > 12 && c.n / (cw * ch) < 0.06) continue; // sparse outline
    if (Math.min(cw, ch) <= 4 && big > 10 * Math.max(1, Math.min(cw, ch))) continue; // straight edge / rule line
    for (const [a, b] of c.runs) glyphs.fill(1, a, b);
  }

  // join characters/dots into line blobs; little vertical growth so stacked lines stay apart
  const lines = [];
  for (const { x0, y0, x1, y1 } of components(dilate(glyphs, w, h, 5), w, h)) {
    const bw = x1 - x0;
    const bh = y1 - y0;
    if (bh < 5 || bw < 10 || bh > maxH) continue;
    // ink, and ink/background transitions along each row: text crosses many stroke edges per
    // row, the outline of a panel or shape only two
    let ink = 0;
    let edges = 0;
    for (let y = y0; y < y1; y++) {
      let last = x0 > 0 ? bin[y * w + x0 - 1] : bin[y * w];
      for (let i = y * w + x0; i < y * w + x1; i++) {
        ink += bin[i];
        edges += bin[i] ^ last;
        last = bin[i];
      }
    }
    const dens = ink / (bw * bh);
    if (dens < 0.12 || dens > 0.85) continue; // outlines of shapes / solid patches
    // a lone glyph (e.g. the "M" / "E" label set apart from a bottle date) is kept only to be
    // attached to a line on the same row
    const glyph = bw < 1.2 * bh;
    if (!glyph && edges / bh < Math.max(4, 0.6 * (bw / bh))) continue; // edges of panels/shapes, not text
    const b = { x0, y0, x1, y1 };
    lines.push({ ...b, h: glyph && strict ? bh : textLineHeight(glyphs, w, b), glyph });
  }
  return lines;
}

const area = (b) => (b.x1 - b.x0) * (b.y1 - b.y0);
const overlap = (a, b) => Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)) * Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
const sameBox = (a, b) => overlap(a, b) > 0.6 * (area(a) + area(b) - overlap(a, b));

/** The regions made of blobs that belong together; belong(a, b, h, gap): h = lower text height. */
function merge(blobs, belong) {
  const parent = blobs.map((_, i) => i);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  for (let i = 0; i < blobs.length; i++) {
    for (let j = i + 1; j < blobs.length; j++) {
      const a = blobs[i];
      const b = blobs[j];
      const h = Math.min(a.h, b.h);
      if (Math.max(a.h, b.h) > 1.8 * h) continue; // different text sizes
      if (belong(a, b, h, Math.max(a.x0, b.x0) - Math.min(a.x1, b.x1))) parent[find(i)] = find(j);
    }
  }
  const groups = new Map();
  blobs.forEach((b, i) => {
    const r = find(i);
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r).push(b);
  });
  return [...groups.values()].filter((bs) => bs.some((b) => !b.glyph)).map((bs) => ({
    x0: Math.min(...bs.map((b) => b.x0)),
    y0: Math.min(...bs.map((b) => b.y0)),
    x1: Math.max(...bs.map((b) => b.x1)),
    y1: Math.max(...bs.map((b) => b.y1)),
    h: bs.map((b) => b.h).sort((p, q) => p - q)[Math.floor(bs.length / 2)],
    polarity: bs.reduce((p, b) => p | b.polarity, 0),
  }));
}

/** Plain threshold: blobs on the same row, up to two text heights apart. */
function regionsOf(blobs) {
  const most = blobs.length > MAX_BLOBS ? [...blobs].sort((a, b) => b.x1 - b.x0 - (a.x1 - a.x0)).slice(0, MAX_BLOBS) : blobs;
  return merge(most, (a, b, h, gap) => Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) > 0.6 * h && gap < 2 * h);
}

/**
 * Strict threshold: only blobs that follow each other on one (possibly tilted) line are joined, so
 * that closely printed lines stay apart. Text found in both polarities (the spaces between bold
 * letters look like light print) is one blob.
 */
function rowsOf(blobs) {
  const lines = [];
  for (const b of [...blobs].sort((p, q) => area(q) - area(p)).slice(0, MAX_BLOBS)) {
    const twin = lines.find((k) => sameBox(k, b));
    if (twin) {
      twin.polarity |= b.polarity;
      twin.h = Math.max(twin.h, b.h);
      twin.glyph &&= b.glyph;
    } else lines.push(b);
  }
  return merge(lines, (a, b, h, gap) => {
    const [low, high] = [a.y1 - a.y0, b.y1 - b.y0].sort((p, q) => p - q);
    const dx = Math.abs(a.x0 + a.x1 - b.x0 - b.x1) / 2;
    const dy = Math.abs(a.y0 + a.y1 - b.y0 - b.y1) / 2;
    return gap <= 3 * h && gap >= -0.5 * h && high < 2 * low && dy < 0.3 * high + 0.08 * dx;
  });
}

/**
 * Find text blocks.
 * @returns {{ regions: Array<{x0,y0,x1,y1,lineH,polarity}>, coverage }}  boxes in input pixels;
 *          lineH = text-line height in input pixels; polarity = DARK, LIGHT or both (DARK | LIGHT).
 */
export function findTextRegions(grayIn, wIn, hIn) {
  const f0 = Math.max(1, Math.max(wIn, hIn) / WORK_SIDE);
  const img = f0 > 1 ? downscaleGray(grayIn, wIn, hIn, f0) : { gray: grayIn, w: wIn, h: hIn };
  const { gray, w, h } = img;
  const f = wIn / w;
  const maxH = 0.3 * h;
  const dark = lineBlobs(gray, w, h, 'dark', maxH);
  const light = lineBlobs(gray, w, h, 'light', maxH);
  const rows = regionsOf([...dark[0], ...light[0]]);
  // lines the plain threshold did not find: not the same box, nor a part of a line found whole
  const known = (r, q) => sameBox(r, q) || (overlap(r, q) > 0.8 * area(r) && q.y1 - q.y0 < 1.6 * (r.y1 - r.y0));
  rows.push(...rowsOf([...dark[1], ...light[1]]).filter((r) => !rows.some((q) => known(r, q))));
  const regions = rows.map((r) => {
    const m = Math.max(3, 0.35 * r.h);
    return {
      x0: Math.max(0, Math.floor((r.x0 - m) * f)),
      y0: Math.max(0, Math.floor((r.y0 - m) * f)),
      x1: Math.min(wIn, Math.ceil((r.x1 + m) * f)),
      y1: Math.min(hIn, Math.ceil((r.y1 + m) * f)),
      lineH: r.h * f,
      polarity: r.polarity,
    };
  });
  regions.sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
  return { regions, coverage: regions.reduce((n, r) => n + area(r), 0) / (wIn * hIn) };
}
