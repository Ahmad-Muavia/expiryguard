/**
 * Finds text lines in a grayscale image (classical image processing, no model).
 *
 *  1. Local background subtraction -> "ink" map (dark-on-light or light-on-dark).
 *  2. Threshold the ink map.
 *  3. Deskew: try angles -10..10 degrees and keep the one whose row profile is sharpest.
 *  4. Horizontal projection profile -> text bands; merge split bands, drop noise.
 *  5. The horizontal extent of each band gives the line.
 *
 * Works on dotted print because the profile is smoothed over a few pixels, so the gaps
 * between dot rows do not split a line.
 *
 * Lines are given in deskewed coordinates: a deskewed point (u, v) relates to the image point
 * (x, y) by  v = y*cos(a) - x*sin(a),  u = x*cos(a) + y*sin(a).
 *
 * These steps run for every photo, camera frame and zoom window, so the loops are written for
 * speed: pictures are walked row by row, and the ink pixels are kept in typed arrays.
 */
import { downscaleGray } from './imageTransforms.js';
import { filter2d } from './windowFilter.js';

/** Running-mean blur with clamped edges (horizontal radius r, vertical radius ry). */
export function boxBlur(src, w, h, r, ry = r) {
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  const win = 2 * r + 1;
  const winY = 2 * ry + 1;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let acc = 0;
    for (let i = -r; i <= r; i++) acc += src[row + Math.min(w - 1, Math.max(0, i))];
    for (let x = 0; x < w; x++) {
      tmp[row + x] = acc / win;
      acc += src[row + Math.min(w - 1, x + r + 1)] - src[row + Math.max(0, x - r)];
    }
  }
  const acc = new Float64Array(w); // one running sum per column
  for (let i = -ry; i <= ry; i++) {
    const row = Math.min(h - 1, Math.max(0, i)) * w;
    for (let x = 0; x < w; x++) acc[x] += tmp[row + x];
  }
  for (let y = 0; y < h; y++) {
    const row = y * w;
    const add = Math.min(h - 1, y + ry + 1) * w;
    const sub = Math.max(0, y - ry) * w;
    for (let x = 0; x < w; x++) {
      out[row + x] = acc[x] / winY;
      acc[x] += tmp[add + x] - tmp[sub + x];
    }
  }
  return out;
}

/**
 * Quantiles (each p of ps) of non-negative values in 0..256 (grey-level differences), from a
 * histogram with 1/16-level bins: O(n) instead of sorting. Every step-th value is counted.
 */
export function quantiles(arr, ps, step = 1) {
  const BINS = 4096;
  const hist = new Uint32Array(BINS);
  let n = 0;
  for (let i = 0; i < arr.length; i += step, n++) {
    const b = (arr[i] * 16) | 0;
    hist[b < BINS ? b : BINS - 1]++;
  }
  return ps.map((p) => {
    const target = Math.min(n - 1, Math.floor(p * n));
    let acc = 0;
    for (let b = 0; b < BINS; b++) {
      acc += hist[b];
      if (acc > target) return (b + 0.5) / 16;
    }
    return 0;
  });
}

/** Median of a map and the median distance from it (= noise level of a mostly empty map). */
export function noiseLevel(map, step, median) {
  const devs = new Float32Array(Math.ceil(map.length / step));
  for (let i = 0, k = 0; i < map.length; i += step, k++) devs[k] = Math.abs(map[i] - median);
  return quantiles(devs, [0.5])[0];
}

/**
 * Ink map for one polarity via a morphological top-hat: a grayscale closing (dark print) or
 * opening (light print) with a window wider than a stroke (2r+1 px) removes the strokes/dots but
 * keeps large regions (stickers, shadows, package graphics). The difference is the print itself.
 */
export function topHat(gray, w, h, r, polarity) {
  const dark = polarity === 'dark';
  const bg = filter2d(filter2d(gray, w, h, r, dark), w, h, r, !dark);
  const ink = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) ink[i] = dark ? bg[i] - gray[i] : gray[i] - bg[i];
  return ink;
}

function smooth1d(a, r) {
  const out = new Float32Array(a.length);
  let acc = 0;
  const n = a.length;
  for (let i = -r; i <= r; i++) acc += a[Math.min(n - 1, Math.max(0, i))];
  for (let i = 0; i < n; i++) {
    out[i] = acc / (2 * r + 1);
    acc += a[Math.min(n - 1, i + r + 1)] - a[Math.max(0, i - r)];
  }
  return out;
}

function runs(profile, thr) {
  const out = [];
  let start = -1;
  for (let i = 0; i <= profile.length; i++) {
    const on = i < profile.length && profile[i] > thr;
    if (on && start < 0) start = i;
    if (!on && start >= 0) {
      out.push([start, i]);
      start = -1;
    }
  }
  return out;
}

const DETECT_MAX_SIDE = 900;

/** The picture lines are detected in: area-averaging suppresses texture and sensor noise. */
export function detectionImage(gray, w, h) {
  const side = Math.max(w, h);
  if (side <= DETECT_MAX_SIDE) return { gray, w, h, f: 1 };
  const small = downscaleGray(gray, w, h, side / DETECT_MAX_SIDE);
  return { ...small, f: w / small.w };
}

/**
 * @param image     from detectionImage()
 * @param polarity  'dark' (print on a lighter ground) or 'light'
 * @returns {{ angle, polarity, lines: [{ y0, y1, x0, x1, mass, role, group }], alt? }} lines in the
 *          coordinates of the picture given to detectionImage()
 */
export function detectLines({ gray, w, h, f }, polarity) {
  const r = Math.max(4, Math.min(15, Math.round(Math.min(w, h) / 36)));
  // smoothing so dots/strokes become solid regions and noise averages out; less vertically,
  // so that the small gap between two closely printed lines survives
  const ink = boxBlur(topHat(gray, w, h, r, polarity), w, h, 2, 1);
  const step = Math.max(1, Math.floor((w * h) / 200000));
  const [p995, med] = quantiles(ink, [0.995, 0.5], step);
  const thr = Math.max(6, 0.3 * p995, med + 6 * noiseLevel(ink, step, med));
  // the ink pixels
  const xs = new Int16Array(w * h);
  const ys = new Int16Array(w * h);
  let n = 0;
  for (let y = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i++) {
      if (ink[i] > thr) {
        xs[n] = x;
        ys[n++] = y;
      }
    }
  }
  if (n < 10) return { angle: 0, polarity, lines: [] };
  const best = detectFromPoints({ xs, ys, n }, w, h);
  // back to input resolution (rotation is about the origin, so coordinates scale linearly)
  const up = (ls) => ls.map((l) => ({ ...l, y0: l.y0 * f, y1: l.y1 * f, x0: l.x0 * f, x1: l.x1 * f }));
  return { ...best, polarity, lines: up(best.lines), ...(best.alt && { alt: { ...best.alt, polarity, lines: up(best.alt.lines) } }) };
}

/** Number of ink pixels per deskewed row (v + off). */
function profileFor({ xs, ys, n }, angle, w, h) {
  const s = Math.sin(angle);
  const c = Math.cos(angle);
  const off = Math.ceil(Math.max(0, w * s)) + 2; // rows above the picture's own first row
  const prof = new Int32Array(Math.ceil(h * c + w * Math.abs(s)) + 4);
  for (let i = 0; i < n; i++) {
    const k = Math.floor(ys[i] * c - xs[i] * s + off + 0.5);
    if (k < prof.length) prof[k]++;
  }
  return { prof, off };
}

function detectFromPoints(pts, w, h) {
  // 1) deskew: coarse search, then refine
  const sharp = (deg) => {
    const sm = smooth1d(profileFor(pts, (deg * Math.PI) / 180, w, h).prof, 1);
    let s2 = 0;
    for (let i = 0; i < sm.length; i++) s2 += sm[i] * sm[i];
    return s2;
  };
  let bestA = 0;
  let bestS = -1;
  const tryAngle = (deg) => {
    const sc = sharp(deg);
    if (sc > bestS) {
      bestS = sc;
      bestA = deg;
    }
  };
  for (let deg = -10; deg <= 10; deg += 1) tryAngle(deg);
  const coarse = bestA;
  for (let deg = coarse - 0.75; deg <= bestA + 0.75; deg += 0.25) tryAngle(deg);

  // The sharpest profile is not always the right angle: when two layers of print sit half a line
  // apart (bold labels printed on a carton, the inkjet date lines between them), lining one layer
  // up with the other's gaps can look "sharp". So angles near the sharpest one are tried too; the
  // nearby angle that separates the most lines (more than the sharpest, with the same strict
  // valley tests) is returned as `alt`, a second line plan for the reader.
  const res = bandsAt(pts, w, h, bestA);
  if (!res) return { angle: (bestA * Math.PI) / 180, lines: [] };
  const main = linesFor(pts, res);
  const count = (list) => list.filter((l) => l.role !== 'whole').length;
  let alt = null;
  for (const d of [-0.5, 0.5, -1, 1, -1.5, 1.5]) {
    const near = bandsAt(pts, w, h, bestA + d);
    const most = count((alt || main).lines);
    if (!near || count(near.bands) <= most) continue; // a band gives one line at most
    const ln = linesFor(pts, near);
    if (count(ln.lines) > most) alt = ln;
  }
  // The alternative is not trusted on line count alone: the reader recognises both and keeps the
  // reading the model is more confident about (see planLines / pickBest).
  return alt ? { ...main, alt } : main;
}

/** Text bands (row ranges of the profile) at one angle, in degrees. */
function bandsAt(pts, w, h, deg) {
  const angle = (deg * Math.PI) / 180;
  const { prof, off } = profileFor(pts, angle, w, h);

  // 2) bands from the smoothed profile
  const sm = smooth1d(prof, 2);
  let maxP = 0;
  for (const v of sm) maxP = Math.max(maxP, v);
  const bands = runs(sm, maxP * 0.06).map(([a, b]) => ({ a, b }));
  if (!bands.length) return null;

  // 3) merge bands separated by small gaps (dot rows, accents), relative to typical height
  const heights = bands.map((b) => b.b - b.a).sort((x, y) => x - y);
  const th = heights[Math.floor(heights.length * 0.75)] || 1;
  const merged = [];
  for (const b of bands) {
    const last = merged[merged.length - 1];
    if (last && b.a - last.b < Math.max(2, 0.22 * th) && b.b - last.a < 1.8 * th) last.b = b.b;
    else merged.push({ ...b });
  }
  // Bands that may contain two lines printed close together (a clear valley in the profile with
  // tall enough ink on both sides) are offered BOTH ways: as the whole band and as two parts.
  // The reader recognises both and keeps the reading the model is more confident about,
  // because a profile alone cannot tell a gap between lines from a gap between dot rows.
  const fine = smooth1d(prof, 1);
  const findSplit = (cur) => {
    const hgt = cur.b - cur.a;
    let peak = 0;
    for (let i = cur.a; i < cur.b; i++) peak = Math.max(peak, fine[i]);
    let best = -1;
    let bestV = Infinity;
    for (let i = cur.a + Math.ceil(hgt * 0.3); i <= cur.b - Math.ceil(hgt * 0.3); i++) {
      if (fine[i] < bestV) {
        bestV = fine[i];
        best = i;
      }
    }
    if (best < 0 || bestV > 0.35 * peak) return null; // dips between dot rows stay above ~0.5
    let pl = 0;
    let pr = 0;
    for (let i = cur.a; i < best; i++) pl = Math.max(pl, fine[i]);
    for (let i = best; i < cur.b; i++) pr = Math.max(pr, fine[i]);
    if (Math.min(pl, pr) - bestV < 0.4 * peak) return null; // no real valley
    return best;
  };
  const minH = Math.max(4, 0.35 * th);
  const out = [];
  let group = 0;
  for (const b of merged) {
    if (b.b - b.a < minH) continue; // slivers: noise, cut-off lines at the image edge
    const cut = b.b - b.a > 1.4 * minH ? findSplit(b) : null;
    if (cut === null) {
      out.push({ ...b, role: 'single' });
      continue;
    }
    group++;
    out.push({ ...b, role: 'whole', group });
    out.push({ a: b.a, b: cut, role: 'part', group }, { a: cut + 1, b: b.b, role: 'part', group });
  }
  return { angle, off, rows: sm.length, bands: out };
}

/** 4) The horizontal extent of each band (in deskewed u coordinates) makes it a line. */
function linesFor({ xs, ys, n }, { angle, off, rows, bands }) {
  const s = Math.sin(angle);
  const c = Math.cos(angle);
  // The band of each profile row. Bands do not overlap, except that the two parts of a split band
  // lie inside the whole one: hence two lists.
  const lists = [new Int16Array(rows + 1).fill(-1), new Int16Array(rows + 1).fill(-1)];
  bands.forEach((b, k) => lists[b.role === 'part' ? 1 : 0].fill(k, b.a, b.b + 1));
  const stat = bands.map(() => ({ mass: 0, uMin: Infinity, uMax: -Infinity }));
  const each = (visit) => {
    for (const list of lists) {
      for (let i = 0; i < n; i++) {
        const v = ys[i] * c - xs[i] * s + off;
        const k = v < list.length ? list[Math.floor(v)] : -1;
        if (k >= 0 && v <= bands[k].b) visit(k, xs[i] * c + ys[i] * s);
      }
    }
  };
  each((k, u) => {
    const t = stat[k];
    t.mass++;
    if (u < t.uMin) t.uMin = u;
    if (u > t.uMax) t.uMax = u;
  });
  stat.forEach((t, k) => {
    t.binW = Math.max(1, (bands[k].b - bands[k].a) / 4);
    t.hist = new Int32Array(t.mass < 15 ? 0 : Math.ceil((t.uMax - t.uMin) / t.binW) + 1);
  });
  each((k, u) => {
    const t = stat[k];
    if (t.hist.length) t.hist[Math.floor((u - t.uMin) / t.binW)]++;
  });

  const lines = [];
  bands.forEach((b, k) => {
    const { hist, binW, uMin } = stat[k];
    const nb = hist.length;
    if (!nb) return;
    const bh = b.b - b.a;
    // One span per band (labels in columns stay on one line for the parser). Isolated specks far
    // from the text (tiny clusters separated by > 3 line heights) are ignored.
    const clusters = [];
    let start = -1;
    let gap = 0;
    for (let i = 0; i <= nb; i++) {
      const on = i < nb && hist[i] > 0;
      if (on) {
        if (start < 0) start = i;
        else if (gap * binW > 3 * bh) {
          clusters.push([start, i - gap]);
          start = i;
        }
        gap = 0;
      } else if (start >= 0) gap++;
    }
    if (start >= 0) clusters.push([start, nb - gap]);
    let i0 = Infinity;
    let i1 = -Infinity;
    let mass = 0;
    for (const [c0, c1] of clusters) {
      let m = 0;
      for (let i = c0; i < c1; i++) m += hist[i];
      if (m < 10 && (c1 - c0) * binW < bh * 0.25) continue; // speck
      i0 = Math.min(i0, c0);
      i1 = Math.max(i1, c1);
      mass += m;
    }
    if (!Number.isFinite(i0) || mass < 10) return;
    lines.push({ y0: b.a - off, y1: b.b - off, x0: uMin + i0 * binW, x1: uMin + i1 * binW, mass, role: b.role, group: b.group });
  });
  // drop specks: segments with far less ink per area than the real text lines
  const dens = (l) => l.mass / Math.max(1, (l.x1 - l.x0) * (l.y1 - l.y0));
  const topDens = Math.max(0, ...lines.map((l) => (l.x1 - l.x0 > 3 * (l.y1 - l.y0) ? dens(l) : 0)));
  const maxMass = Math.max(0, ...lines.map((l) => l.mass));
  const kept = lines.filter((l) => l.mass >= 0.08 * maxMass && (!topDens || dens(l) >= 0.3 * topDens));
  kept.sort((p, q) => p.y0 - q.y0 || p.x0 - q.x0);
  return { angle, lines: kept };
}

/**
 * Cut a line out of the image (deskewed) and resample it to the model input height.
 * Returns { data: Float32Array, width, height, map(u) -> image x, box: {x0,y0,x1,y1} }.
 */
export function extractLine(gray, w, h, angle, line, outH = 32) {
  const bh = line.y1 - line.y0;
  const padV = Math.max(2, bh * 0.22);
  const padU = Math.max(3, bh * 0.45);
  const v0 = line.y0 - padV;
  const v1 = line.y1 + padV;
  const u0 = line.x0 - padU;
  const u1 = line.x1 + padU;
  const scale = outH / (v1 - v0); // output px per image px
  const outW = Math.max(8, Math.round((u1 - u0) * scale));
  const s = Math.sin(angle);
  const c = Math.cos(angle);
  // supersample when shrinking so thin dots are averaged, not skipped
  const ss = Math.min(4, Math.max(1, Math.ceil(1 / scale)));
  // inverse rotation: x = u*c - v*s, y = u*s + v*c; the parts with u are the same for every row
  const uc = new Float64Array(outW * ss);
  const us = new Float64Array(outW * ss);
  for (let ox = 0, k = 0; ox < outW; ox++) {
    for (let sx = 0; sx < ss; sx++, k++) {
      const u = u0 + (ox + (sx + 0.5) / ss) / scale;
      uc[k] = u * c;
      us[k] = u * s;
    }
  }
  const data = new Float32Array(outW * outH);
  const acc = new Float64Array(outW);
  for (let oy = 0; oy < outH; oy++) {
    acc.fill(0);
    for (let sy = 0; sy < ss; sy++) {
      const v = v0 + (oy + (sy + 0.5) / ss) / scale;
      const vs = v * s;
      const vc = v * c;
      for (let ox = 0, k = 0; ox < outW; ox++) {
        let sum = acc[ox];
        for (let sx = 0; sx < ss; sx++, k++) {
          // bilinear, edges repeated
          let x = uc[k] - vs;
          let y = us[k] + vc;
          if (x < 0) x = 0;
          else if (x > w - 1) x = w - 1;
          if (y < 0) y = 0;
          else if (y > h - 1) y = h - 1;
          const x0 = x | 0;
          const y0 = y | 0;
          const fx = x - x0;
          const fy = y - y0;
          const i = y0 * w + x0;
          const right = x0 < w - 1 ? 1 : 0;
          const down = y0 < h - 1 ? w : 0;
          sum +=
            gray[i] * (1 - fx) * (1 - fy) +
            gray[i + right] * fx * (1 - fy) +
            gray[i + down] * (1 - fx) * fy +
            gray[i + down + right] * fx * fy;
        }
        acc[ox] = sum;
      }
    }
    for (let ox = 0; ox < outW; ox++) data[oy * outW + ox] = acc[ox] / (ss * ss);
  }
  const corners = [
    [u0, v0], [u1, v0], [u0, v1], [u1, v1],
  ].map(([u, v]) => [u * c - v * s, u * s + v * c]);
  const box = {
    x0: Math.max(0, Math.min(...corners.map((p) => p[0]))),
    y0: Math.max(0, Math.min(...corners.map((p) => p[1]))),
    x1: Math.min(w, Math.max(...corners.map((p) => p[0]))),
    y1: Math.min(h, Math.max(...corners.map((p) => p[1]))),
  };
  // map an output column back to an image x (at the line's vertical centre)
  const vc = (v0 + v1) / 2;
  const map = (ox) => {
    const u = u0 + ox / scale;
    return { x: u * c - vc * s, y: u * s + vc * c };
  };
  return { data, width: outW, height: outH, map, box, scale };
}
