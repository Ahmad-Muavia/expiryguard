/**
 * Grayscale image transforms for reading tilted or small text (pure JS, Node-testable).
 *
 * The line detector straightens only small tilts (a few degrees). A date code printed on a can
 * lid or photographed at an angle is often tilted 10-30 degrees, so the picture is turned before
 * reading; small pictures are enlarged first. Boxes found in the transformed picture are mapped
 * back to the original picture's coordinates.
 */

function sample(gray, w, h, x, y) {
  // bilinear, edges repeated (no black corners that would look like print)
  x = Math.min(Math.max(x, 0), w - 1);
  y = Math.min(Math.max(y, 0), h - 1);
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.min(x0 + 1, w - 1);
  const y1 = Math.min(y0 + 1, h - 1);
  const fx = x - x0;
  const fy = y - y0;
  const a = gray[y0 * w + x0] + (gray[y0 * w + x1] - gray[y0 * w + x0]) * fx;
  const b = gray[y1 * w + x0] + (gray[y1 * w + x1] - gray[y1 * w + x0]) * fx;
  return a + (b - a) * fy;
}

/** Enlarge (or shrink) by factor f. */
export function resizeGray(gray, w, h, f) {
  const W = Math.max(1, Math.round(w * f));
  const H = Math.max(1, Math.round(h * f));
  const out = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    const sy = (y + 0.5) / f - 0.5;
    for (let x = 0; x < W; x++) out[y * W + x] = sample(gray, w, h, (x + 0.5) / f - 0.5, sy);
  }
  return { gray: out, w: W, h: H };
}

/**
 * Turn the picture by `deg` degrees (positive = clockwise on screen). The canvas grows so no
 * corner is cut off. Returns the picture plus `toSource(x, y)` mapping a point back.
 */
export function rotateGray(gray, w, h, deg) {
  const t = (deg * Math.PI) / 180;
  const c = Math.cos(t);
  const s = Math.sin(t);
  const W = Math.ceil(Math.abs(w * c) + Math.abs(h * s));
  const H = Math.ceil(Math.abs(w * s) + Math.abs(h * c));
  const cx = w / 2;
  const cy = h / 2;
  const CX = W / 2;
  const CY = H / 2;
  const out = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    const dy = y - CY;
    for (let x = 0; x < W; x++) {
      const dx = x - CX;
      out[y * W + x] = sample(gray, w, h, c * dx + s * dy + cx, -s * dx + c * dy + cy);
    }
  }
  const toSource = (x, y) => [c * (x - CX) + s * (y - CY) + cx, -s * (x - CX) + c * (y - CY) + cy];
  return { gray: out, w: W, h: H, toSource };
}

/**
 * Map every line / word box of an OCR result with `toSource` (a point mapper).
 * The box keeps the text's own width and height around its mapped centre: the bounding box of
 * the turned corners would be far too tall for a long line (and the text height is used to
 * rank product-name candidates).
 */
export function mapResultBoxes(result, toSource, srcW, srcH) {
  const dist = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]);
  const box = (b) => {
    if (!b) return b;
    const cx = (b.x0 + b.x1) / 2;
    const cy = (b.y0 + b.y1) / 2;
    const [mx, my] = toSource(cx, cy);
    const hw = dist(toSource(b.x0, cy), toSource(b.x1, cy)) / 2;
    const hh = dist(toSource(cx, b.y0), toSource(cx, b.y1)) / 2;
    const clampX = (v) => Math.min(Math.max(v, 0), srcW);
    const clampY = (v) => Math.min(Math.max(v, 0), srcH);
    return { x0: clampX(mx - hw), y0: clampY(my - hh), x1: clampX(mx + hw), y1: clampY(my + hh) };
  };
  return {
    ...result,
    lines: (result.lines || []).map((l) => ({ ...l, bbox: box(l.bbox), words: (l.words || []).map((wd) => ({ ...wd, bbox: box(wd.bbox) })) })),
  };
}
