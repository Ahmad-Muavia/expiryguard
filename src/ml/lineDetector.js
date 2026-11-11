/**
 * Finds text lines in a grayscale image (classical image processing, no model).
 *
 *  1. Local background subtraction -> "ink" map (dark-on-light or light-on-dark).
 *  2. Threshold the ink map.
 *  3. Deskew: try angles -10..10 degrees and keep the one whose row profile is sharpest.
 *  4. Horizontal projection profile -> text bands; merge split bands, drop noise.
 *  5. Each band is split horizontally at very wide gaps into separate text blocks.
 *
 * Works on dotted print because the profile is smoothed over a few pixels, so the gaps
 * between dot rows do not split a line.
 *
 * gray: Float32Array/Uint8Array (0..255), row-major, size w*h.
 * Returns { angle, polarity, lines: [{ y0, y1, x0, x1 }] } in deskewed coordinates, where
 *   deskewed (u, v) relates to the image (x, y) by  v = y*cos(a) - x*sin(a),  u = x*cos(a) + y*sin(a).
 */

export function boxBlur(src, w, h, r, ry = r) {
  // separable running-mean blur with clamped edges (horizontal radius r, vertical radius ry)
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
  for (let x = 0; x < w; x++) {
    let acc = 0;
    for (let i = -ry; i <= ry; i++) acc += tmp[Math.min(h - 1, Math.max(0, i)) * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = acc / winY;
      acc += tmp[Math.min(h - 1, y + ry + 1) * w + x] - tmp[Math.max(0, y - ry) * w + x];
    }
  }
  return out;
}

/**
 * p-quantile of non-negative values in 0..256 (grey-level differences), from a histogram with
 * 1/16-level bins: O(n) instead of sorting.
 */
export function percentile(arr, p, step = 1) {
  const BINS = 4096;
  const hist = new Uint32Array(BINS);
  let n = 0;
  for (let i = 0; i < arr.length; i += step, n++) {
    const b = Math.floor(arr[i] * 16);
    hist[b < 0 ? 0 : b >= BINS ? BINS - 1 : b]++;
  }
  const target = Math.min(n - 1, Math.floor(p * n));
  let acc = 0;
  for (let b = 0; b < BINS; b++) {
    acc += hist[b];
    if (acc > target) return (b + 0.5) / 16;
  }
  return 0;
}

/**
 * Sliding-window max (isMax) or min over 1-D runs, O(n) with a monotonic deque.
 * Values are negated for min so one tight loop serves both (no per-pixel closures).
 */
const DQ = { idx: new Int32Array(0), val: new Float32Array(0) };
function slide1d(src, dst, n, stride, offset, r, isMax) {
  if (DQ.idx.length < n) {
    DQ.idx = new Int32Array(n);
    DQ.val = new Float32Array(n);
  }
  const di = DQ.idx;
  const dv = DQ.val;
  const sg = isMax ? 1 : -1;
  let head = 0;
  let tail = 0;
  for (let i = 0; i < n + r; i++) {
    if (i < n) {
      const x = sg * src[offset + i * stride];
      while (tail > head && x >= dv[tail - 1]) tail--;
      di[tail] = i;
      dv[tail++] = x;
    }
    const c = i - r; // output index whose window [c-r, c+r] is now complete
    if (c >= 0) {
      while (di[head] < c - r) head++;
      dst[offset + c * stride] = sg * dv[head];
    }
  }
}

export function filter2d(src, w, h, r, isMax) {
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) slide1d(src, tmp, w, 1, y * w, r, isMax);
  for (let x = 0; x < w; x++) slide1d(tmp, out, h, w, x, r, isMax);
  return out;
}

/**
 * Ink map for one polarity via a morphological top-hat: a grayscale closing (dark print) or
 * opening (light print) with a window wider than a stroke removes the strokes/dots but keeps
 * large regions (stickers, shadows, package graphics). The difference is the print itself.
 */
export function inkMap(gray, w, h, polarity) {
  const r = Math.max(4, Math.min(15, Math.round(Math.min(w, h) / 36)));
  const dark = polarity === 'dark';
  const bg = filter2d(filter2d(gray, w, h, r, dark), w, h, r, !dark);
  const ink = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const d = dark ? bg[i] - gray[i] : gray[i] - bg[i];
    ink[i] = d > 0 ? d : 0;
  }
  // smoothing so dots/strokes become solid regions and noise averages out; less vertically,
  // so that the small gap between two closely printed lines survives
  return boxBlur(ink, w, h, 2, 1);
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

function shrink(gray, w, h, f) {
  const nw = Math.max(1, Math.round(w / f));
  const nh = Math.max(1, Math.round(h / f));
  const out = new Float32Array(nw * nh);
  for (let y = 0; y < nh; y++) {
    const ya = Math.floor((y * h) / nh);
    const yb = Math.max(ya + 1, Math.floor(((y + 1) * h) / nh));
    for (let x = 0; x < nw; x++) {
      const xa = Math.floor((x * w) / nw);
      const xb = Math.max(xa + 1, Math.floor(((x + 1) * w) / nw));
      let acc = 0;
      for (let yy = ya; yy < yb; yy++) for (let xx = xa; xx < xb; xx++) acc += gray[yy * w + xx];
      out[y * nw + x] = acc / ((yb - ya) * (xb - xa));
    }
  }
  return { gray: out, w: nw, h: nh, f: w / nw };
}

export function detectLines(grayIn, wIn, hIn, { polarity = 'auto' } = {}) {
  // Detect at a reduced resolution: area-averaging suppresses texture/sensor noise.
  const small = Math.max(wIn, hIn) > DETECT_MAX_SIDE
    ? shrink(grayIn, wIn, hIn, Math.max(wIn, hIn) / DETECT_MAX_SIDE)
    : { gray: grayIn, w: wIn, h: hIn, f: 1 };
  const { gray, w, h, f } = small;
  // Polarity: in the correct polarity the top-hat responds to the strokes, which cover far
  // fewer pixels than the gaps around them (what the opposite polarity responds to). So the
  // map whose strong responses are sparser is the print.
  const step0 = Math.max(1, Math.floor((w * h) / 200000));
  let pol = polarity;
  let ink;
  if (polarity === 'auto') {
    const dk = inkMap(gray, w, h, 'dark');
    const lt = inkMap(gray, w, h, 'light');
    const strongFraction = (m) => {
      const t = 0.5 * percentile(m, 0.995, step0);
      let n = 0;
      let k = 0;
      for (let i = 0; i < m.length; i += step0, k++) if (m[i] > t) n++;
      return n / Math.max(1, k);
    };
    pol = strongFraction(lt) < 0.8 * strongFraction(dk) ? 'light' : 'dark';
    ink = pol === 'dark' ? dk : lt;
  } else {
    ink = inkMap(gray, w, h, pol);
  }
  const p995 = percentile(ink, 0.995, step0);
  const med = percentile(ink, 0.5, step0);
  // median absolute deviation of the (mostly background) ink map = noise level
  const devs = new Float32Array(Math.ceil(ink.length / step0));
  for (let i = 0, k = 0; i < ink.length; i += step0, k++) devs[k] = Math.abs(ink[i] - med);
  const mad = percentile(devs, 0.5);
  const thr = Math.max(6, 0.3 * p995, med + 6 * mad);
  const pts = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const v = ink[y * w + x];
      if (v > thr) pts.push(x, y, v);
    }
  }
  let best = null;
  if (pts.length >= 30) {
    best = detectFromPoints(pts, w, h, 1);
    best.polarity = pol;
  }
  if (!best) return { angle: 0, polarity: 'dark', lines: [] };
  // back to input resolution (rotation is about the origin, so coordinates scale linearly)
  const up = (ls) => ls.map((l) => ({ ...l, y0: l.y0 * f, y1: l.y1 * f, x0: l.x0 * f, x1: l.x1 * f }));
  best.lines = up(best.lines);
  if (best.alt) best.alt = { ...best.alt, lines: up(best.alt.lines), polarity: pol };
  return best;
}

function profileFor(pts, angle, w, h) {
  const s = Math.sin(angle);
  const c = Math.cos(angle);
  const off = Math.ceil(w * Math.abs(s)) + 2;
  const n = Math.ceil(h * c + w * Math.abs(s)) + 4;
  const prof = new Float32Array(n);
  for (let i = 0; i < pts.length; i += 3) {
    const v = pts[i + 1] * c - pts[i] * s + off;
    const k = Math.round(v);
    if (k >= 0 && k < n) prof[k] += 1;
  }
  return { prof, off };
}

function detectFromPoints(pts, w, h, step) {
  // 1) deskew: coarse search, then refine
  const sharp = (angle) => {
    const { prof } = profileFor(pts, angle, w, h);
    const sm = smooth1d(prof, 1);
    let s2 = 0;
    for (let i = 0; i < sm.length; i++) s2 += sm[i] * sm[i];
    return s2;
  };
  let bestA = 0;
  let bestS = -1;
  for (let deg = -10; deg <= 10; deg += 1) {
    const sc = sharp((deg * Math.PI) / 180);
    if (sc > bestS) {
      bestS = sc;
      bestA = deg;
    }
  }
  for (let deg = bestA - 0.75; deg <= bestA + 0.75; deg += 0.25) {
    const sc = sharp((deg * Math.PI) / 180);
    if (sc > bestS) {
      bestS = sc;
      bestA = deg;
    }
  }
  // 2) + 3) text bands at one angle (degrees)
  const bandsAt = (deg) => {
  const angle = (deg * Math.PI) / 180;
  const { prof, off } = profileFor(pts, angle, w, h);

  // 2) bands from the smoothed profile
  const sm = smooth1d(prof, 2);
  let maxP = 0;
  for (const v of sm) maxP = Math.max(maxP, v);
  let bands = runs(sm, maxP * 0.06).map(([a, b]) => ({ a, b }));
  if (!bands.length) return null;

  // 3) merge bands separated by small gaps (dot rows, accents), relative to typical height
  const typical = () => {
    const hs = bands.map((b) => b.b - b.a).sort((x, y) => x - y);
    return hs[Math.floor(hs.length * 0.75)] || 1;
  };
  let th = typical();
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
  th = typical();
  const minH = Math.max(4 / step, 0.35 * th);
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
  return { angle, prof, off, sm, bands: out };
  };

  // The sharpest profile is not always the right angle: when two layers of print sit half a line
  // apart (bold labels printed on a carton, the inkjet date lines between them), lining one layer
  // up with the other's gaps can look "sharp". So angles near the sharpest one are tried too; the
  // nearby angle that separates the most lines (more than the sharpest, with the same strict
  // valley tests) is returned as `alt`, a second line plan for the reader.
  const res = bandsAt(bestA);
  if (!res) return { angle: (bestA * Math.PI) / 180, lines: [], contrast: 0 };
  const main = linesFor(res);
  const lineCount = (r) => r.lines.filter((l) => l.role !== 'whole').length;
  let alt = null;
  for (const d of [-0.5, 0.5, -1, 1, -1.5, 1.5]) {
    const r = bandsAt(bestA + d);
    if (!r) continue;
    const ln = linesFor(r);
    if (lineCount(ln) > lineCount(alt || main)) alt = ln;
  }
  // The alternative is not trusted on line count alone: the reader recognises both and keeps the
  // reading the model is more confident about (see planLines / pickBest).
  return alt ? { ...main, alt } : main;

  // 4) horizontal extent of each band (in deskewed u coordinate)
  function linesFor({ angle, off, sm, bands }) {
  const s = Math.sin(angle);
  const c = Math.cos(angle);
  const lines = [];
  for (const b of bands) {
    const bh = b.b - b.a;
    const cols = new Map();
    let mass = 0;
    let uMin = Infinity;
    let uMax = -Infinity;
    const us = [];
    for (let i = 0; i < pts.length; i += 3) {
      const v = pts[i + 1] * c - pts[i] * s + off;
      if (v < b.a || v > b.b) continue;
      const u = pts[i] * c + pts[i + 1] * s;
      us.push(u);
      mass++;
      if (u < uMin) uMin = u;
      if (u > uMax) uMax = u;
    }
    if (mass < 15) continue;
    // Horizontal extent: one span per band (labels in columns stay on one line for the parser).
    // Isolated specks far from the text (tiny clusters separated by > 3 line heights) are ignored.
    const binW = Math.max(1, bh / 4);
    const nb = Math.ceil((uMax - uMin) / binW) + 1;
    const hist = new Float32Array(nb);
    for (const u of us) hist[Math.floor((u - uMin) / binW)]++;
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
    let segMass = 0;
    for (const [c0, c1] of clusters) {
      let m = 0;
      for (let i = c0; i < c1; i++) m += hist[i];
      if (m < 10 && (c1 - c0) * binW < bh * 0.25) continue; // speck
      i0 = Math.min(i0, c0);
      i1 = Math.max(i1, c1);
      segMass += m;
    }
    if (!Number.isFinite(i0) || segMass < 10) continue;
    lines.push({ y0: b.a - off, y1: b.b - off, x0: uMin + i0 * binW, x1: uMin + i1 * binW, mass: segMass, role: b.role, group: b.group });
  }
  // contrast: how well separated lines are from the gaps between them (for polarity choice)
  let inBand = 0;
  let nIn = 0;
  let outBand = 0;
  let nOut = 0;
  for (let i = 0; i < sm.length; i++) {
    const v = i - off;
    if (lines.some((l) => v >= l.y0 && v <= l.y1)) {
      inBand += sm[i];
      nIn++;
    } else {
      outBand += sm[i];
      nOut++;
    }
  }
  const contrast = nIn ? inBand / nIn / (outBand / Math.max(1, nOut) + 1e-3) : 0;
  // drop specks: segments with far less ink per area than the real text lines
  const dens = (l) => l.mass / Math.max(1, (l.x1 - l.x0) * (l.y1 - l.y0));
  const topDens = Math.max(0, ...lines.map((l) => (l.x1 - l.x0 > 3 * (l.y1 - l.y0) ? dens(l) : 0)));
  const maxMass = Math.max(0, ...lines.map((l) => l.mass));
  const kept = lines.filter((l) => l.mass >= 0.08 * maxMass && (!topDens || dens(l) >= 0.3 * topDens));
  kept.sort((p, q) => p.y0 - q.y0 || p.x0 - q.x0);
  return { angle, lines: kept, contrast };
  }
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
  const data = new Float32Array(outW * outH);
  const sample = (x, y) => {
    if (x < 0) x = 0;
    if (y < 0) y = 0;
    if (x > w - 1) x = w - 1;
    if (y > h - 1) y = h - 1;
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const x1 = Math.min(w - 1, x0 + 1);
    const y1 = Math.min(h - 1, y0 + 1);
    const fx = x - x0;
    const fy = y - y0;
    return (
      gray[y0 * w + x0] * (1 - fx) * (1 - fy) +
      gray[y0 * w + x1] * fx * (1 - fy) +
      gray[y1 * w + x0] * (1 - fx) * fy +
      gray[y1 * w + x1] * fx * fy
    );
  };
  for (let oy = 0; oy < outH; oy++) {
    for (let ox = 0; ox < outW; ox++) {
      let acc = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const u = u0 + (ox + (sx + 0.5) / ss) / scale;
          const v = v0 + (oy + (sy + 0.5) / ss) / scale;
          // inverse rotation: x = u*c - v*s, y = u*s + v*c
          acc += sample(u * c - v * s, u * s + v * c);
        }
      }
      data[oy * outW + ox] = acc / (ss * ss);
    }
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
