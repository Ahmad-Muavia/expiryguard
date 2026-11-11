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
 * text up to large headings, but not the edges of package graphics) → noise-adaptive threshold → horizontal dilation joins characters/dots into line
 * blobs → connected components → filters (size, ink density, shape) → one region per line.
 *
 * Pure JS, no DOM.
 */
import { downscaleGray } from './dateCodeReader.js';
import { filter2d, percentile } from './lineDetector.js';

const WORK_SIDE = 1000;

/**
 * Print map: morphological top-hat (closing - image for dark print, image - opening for
 * light print) with a window wider than text strokes. It responds to
 * strokes and dots up to ~2r px wide, but not to the soft or step edges of package graphics,
 * so text that touches a design element stays separate from it.
 */
function printMap(gray, w, h, r, polarity) {
  const dark = polarity === 'dark';
  const bg = filter2d(filter2d(gray, w, h, r, dark), w, h, r, !dark); // closing (dark) / opening (light)
  const out = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) out[i] = Math.max(0, dark ? bg[i] - gray[i] : gray[i] - bg[i]);
  return out;
}

/** Binary dilation with a (2rx+1) x (2ry+1) rectangle, via running counts. */
function dilate(bin, w, h, rx, ry) {
  const tmp = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const r = y * w;
    let cnt = 0;
    for (let x = 0; x <= Math.min(w - 1, rx); x++) cnt += bin[r + x];
    for (let x = 0; x < w; x++) {
      tmp[r + x] = cnt > 0 ? 1 : 0;
      if (x + rx + 1 < w) cnt += bin[r + x + rx + 1];
      if (x - rx >= 0) cnt -= bin[r + x - rx];
    }
  }
  const out = new Uint8Array(w * h);
  for (let x = 0; x < w; x++) {
    let cnt = 0;
    for (let y = 0; y <= Math.min(h - 1, ry); y++) cnt += tmp[y * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = cnt > 0 ? 1 : 0;
      if (y + ry + 1 < h) cnt += tmp[(y + ry + 1) * w + x];
      if (y - ry >= 0) cnt -= tmp[(y - ry) * w + x];
    }
  }
  return out;
}

/** Connected components (4-connected) → bounding boxes. */
function components(mask, w, h) {
  const label = new Int32Array(w * h);
  const out = [];
  const stack = [];
  let next = 0;
  for (let i = 0; i < w * h; i++) {
    if (!mask[i] || label[i]) continue;
    next++;
    label[i] = next;
    stack.push(i);
    let x0 = w, y0 = h, x1 = 0, y1 = 0, n = 0;
    while (stack.length) {
      const p = stack.pop();
      const x = p % w;
      const y = (p - x) / w;
      n++;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      if (x > 0 && mask[p - 1] && !label[p - 1]) { label[p - 1] = next; stack.push(p - 1); }
      if (x < w - 1 && mask[p + 1] && !label[p + 1]) { label[p + 1] = next; stack.push(p + 1); }
      if (y > 0 && mask[p - w] && !label[p - w]) { label[p - w] = next; stack.push(p - w); }
      if (y < h - 1 && mask[p + w] && !label[p + w]) { label[p + w] = next; stack.push(p + w); }
    }
    out.push({ x0, y0, x1: x1 + 1, y1: y1 + 1, n });
  }
  out.label = label; // component k has label k + 1
  return out;
}

function integral(bin, w, h) {
  const I = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += bin[y * w + x];
      I[(y + 1) * (w + 1) + x + 1] = I[y * (w + 1) + x + 1] + row;
    }
  }
  return (b) => I[b.y1 * (w + 1) + b.x1] - I[b.y0 * (w + 1) + b.x1] - I[b.y1 * (w + 1) + b.x0] + I[b.y0 * (w + 1) + b.x0];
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

/** Line-shaped blobs of print in one polarity. */
function lineBlobs(gray, w, h, polarity, maxH) {
  const g = printMap(gray, w, h, 10, polarity);
  const step = Math.max(1, Math.floor((w * h) / 150000));
  const med = percentile(g, 0.5, step);
  const dev = new Float32Array(Math.ceil(g.length / step));
  for (let i = 0, k = 0; i < g.length; i += step, k++) dev[k] = Math.abs(g[i] - med);
  const mad = percentile(dev, 0.5);
  const thr = Math.max(14, med + 7 * mad);
  const bin = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) bin[i] = g[i] > thr ? 1 : 0;
  const inkIn = integral(bin, w, h);
  // ink/background transitions along each row: text crosses many stroke edges per row,
  // the outline of a panel or shape only two
  const trans = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 1; x < w; x++) trans[y * w + x] = bin[y * w + x] !== bin[y * w + x - 1] ? 1 : 0;
  const transIn = integral(trans, w, h);

  // Character level: drop components that cannot be glyphs or dots - long thin outlines of
  // panels and shapes, big blurred edges, huge areas.
  const chars = components(bin, w, h);
  const keep = new Uint8Array(chars.length + 1);
  chars.forEach((c, k) => {
    const cw = c.x1 - c.x0;
    const ch = c.y1 - c.y0;
    const big = Math.max(cw, ch);
    if (ch > maxH || cw > 0.5 * w) return;
    if (big > 12 && c.n / (cw * ch) < 0.06) return; // sparse outline
    if (Math.min(cw, ch) <= 4 && big > 10 * Math.max(1, Math.min(cw, ch))) return; // straight edge / rule line
    keep[k + 1] = 1;
  });
  const glyphs = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) glyphs[i] = keep[chars.label[i]];

  // join characters/dots into line blobs; little vertical growth so stacked lines stay apart
  const blobs = components(dilate(glyphs, w, h, 5, 1), w, h);
  const lines = [];
  for (const b of blobs) {
    const bw = b.x1 - b.x0;
    const bh = b.y1 - b.y0;
    if (bh < 5 || bw < 10 || bh > maxH) continue;
    const dens = inkIn(b) / (bw * bh);
    if (dens < 0.12 || dens > 0.85) continue; // outlines of shapes / solid patches
    // a lone glyph (e.g. the "M" / "E" label set apart from a bottle date) is kept only to be
    // attached to a line on the same row
    const glyph = bw < 1.2 * bh;
    const perRow = transIn(b) / bh;
    if (!glyph && perRow < Math.max(4, 0.6 * (bw / bh))) continue; // edges of panels/shapes, not text
    lines.push({ ...b, h: textLineHeight(glyphs, w, b), dens, glyph });
  }
  return lines;
}

/**
 * Find text blocks.
 * @returns {{ regions: Array<{x0,y0,x1,y1,lineH}>, coverage }}  boxes in input pixels;
 *          lineH = text-line height in input pixels.
 */
export function findTextRegions(grayIn, wIn, hIn) {
  const f0 = Math.max(1, Math.max(wIn, hIn) / WORK_SIDE);
  const img = f0 > 1 ? downscaleGray(grayIn, wIn, hIn, f0) : { gray: grayIn, w: wIn, h: hIn };
  const { gray, w, h } = img;
  const f = wIn / w;
  const maxH = 0.3 * h;
  let lines = [...lineBlobs(gray, w, h, 'dark', maxH), ...lineBlobs(gray, w, h, 'light', maxH)];
  if (lines.length > 300) lines = lines.sort((a, b) => b.x1 - b.x0 - (a.x1 - a.x0)).slice(0, 300);

  // Each text line becomes one region. Pieces of the same line (words further apart than the
  // dilation joins) and the same line found in both polarities are merged. Lines stacked above
  // each other are NOT grouped: chaining across a busy package would rebuild one huge region.
  const parent = lines.map((_, i) => i);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  for (let i = 0; i < lines.length; i++) {
    for (let j = i + 1; j < lines.length; j++) {
      const a = lines[i];
      const b = lines[j];
      const hmin = Math.min(a.h, b.h);
      if (Math.max(a.h, b.h) > 1.8 * hmin) continue; // different text sizes
      const vover = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
      const hgap = Math.max(a.x0, b.x0) - Math.min(a.x1, b.x1);
      if (vover > 0.6 * hmin && hgap < 2 * hmin) parent[find(i)] = find(j);
    }
  }
  // groups made only of lone glyphs are not text lines
  const hasLine = new Set();
  lines.forEach((l, i) => !l.glyph && hasLine.add(find(i)));
  const groups = new Map();
  lines.forEach((l, i) => {
    const r = find(i);
    if (!hasLine.has(r)) return;
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r).push(l);
  });
  const regions = [];
  for (const ls of groups.values()) {
    const hs = ls.map((l) => l.h).sort((a, b) => a - b);
    const lineH = hs[Math.floor(hs.length / 2)];
    const m = Math.max(3, 0.35 * lineH);
    regions.push({
      x0: Math.max(0, Math.floor((Math.min(...ls.map((l) => l.x0)) - m) * f)),
      y0: Math.max(0, Math.floor((Math.min(...ls.map((l) => l.y0)) - m) * f)),
      x1: Math.min(wIn, Math.ceil((Math.max(...ls.map((l) => l.x1)) + m) * f)),
      y1: Math.min(hIn, Math.ceil((Math.max(...ls.map((l) => l.y1)) + m) * f)),
      lineH: lineH * f,
    });
  }
  let area = 0;
  for (const r of regions) area += (r.x1 - r.x0) * (r.y1 - r.y0);
  regions.sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
  return { regions, coverage: area / (wIn * hIn) };
}

/**
 * Cut a box out of a gray image and resample it by `scale` (area-average when shrinking,
 * bilinear when enlarging).
 */
export function cropScale(gray, w, h, box, scale) {
  const bw = box.x1 - box.x0;
  const bh = box.y1 - box.y0;
  const ow = Math.max(1, Math.round(bw * scale));
  const oh = Math.max(1, Math.round(bh * scale));
  const out = new Float32Array(ow * oh);
  if (scale < 1) {
    for (let y = 0; y < oh; y++) {
      const ya = box.y0 + Math.floor((y * bh) / oh);
      const yb = Math.max(ya + 1, box.y0 + Math.floor(((y + 1) * bh) / oh));
      for (let x = 0; x < ow; x++) {
        const xa = box.x0 + Math.floor((x * bw) / ow);
        const xb = Math.max(xa + 1, box.x0 + Math.floor(((x + 1) * bw) / ow));
        let acc = 0;
        for (let yy = ya; yy < yb; yy++) for (let xx = xa; xx < xb; xx++) acc += gray[yy * w + xx];
        out[y * ow + x] = acc / ((yb - ya) * (xb - xa));
      }
    }
  } else {
    for (let y = 0; y < oh; y++) {
      const sy = Math.min(h - 1, Math.max(0, box.y0 + (y + 0.5) / scale - 0.5));
      const y0 = Math.floor(sy);
      const y1 = Math.min(h - 1, y0 + 1);
      const fy = sy - y0;
      for (let x = 0; x < ow; x++) {
        const sx = Math.min(w - 1, Math.max(0, box.x0 + (x + 0.5) / scale - 0.5));
        const x0 = Math.floor(sx);
        const x1 = Math.min(w - 1, x0 + 1);
        const fx = sx - x0;
        out[y * ow + x] =
          gray[y0 * w + x0] * (1 - fx) * (1 - fy) + gray[y0 * w + x1] * fx * (1 - fy) +
          gray[y1 * w + x0] * (1 - fx) * fy + gray[y1 * w + x1] * fx * fy;
      }
    }
  }
  return { gray: out, w: ow, h: oh };
}
