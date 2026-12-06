/**
 * Product-name suggestions from OCR lines of a whole-product photo.
 *
 * The product name is normally the biggest text on the pack (sometimes on two lines: brand
 * above product). So lines are ranked by text height, with packaging boilerplate (ingredients,
 * net weight, price, address, storage advice, dates) pushed down. Two stacked lines of similar
 * size are also offered joined. Lines read by both engines count more; when they agree the
 * Tesseract spelling is used (it has a dictionary). Names of products the user saved before
 * are matched first, so re-scanning a known product fills the name exactly.
 *
 * Pure JS (Node-testable). Always shown to the user as editable suggestions.
 */

const BOILERPLATE = new RegExp(
  [
    'ingredient', 'net\\s*(wt|weight|vol|content)', '\\bweight\\b', '\\bwt\\b', '\\brs\\b', 'price', 'retail', '\\bmrp\\b',
    '\\bstore\\b', '\\bkeep\\b', 'manufactur', 'marketed', 'distribut', '\\bpacked\\b', '\\bbatch\\b', '\\blot\\b', 'made in',
    'pakistan', 'lahore', 'karachi', 'islamabad', 'faisalabad', 'rawalpindi', 'peshawar', 'multan', 'hyderabad',
    'korangi', 'industrial\\s*area', '\\bsector\\b', '\\bplot\\b', '\\bphase\\b', '\\bblock\\b',
    'address', 'customer', '\\bcare\\b', 'www', 'http', '\\.com', '\\bhalal\\b',
    'private\\s*limited', '\\bpvt\\b', '\\bltd\\b', '\\binc\\b', '\\bcorp\\b',
    'vitamin', 'contain', 'nutrition', 'energy', 'kcal', 'protein', '\\bfat\\b', 'serving', 'licen[cs]e', '\\breg\\b',
    '\\bdrap\\b', 'psqca', '\\bpfa\\b', 'expiry', '\\bexp\\b', '\\bmfg\\b', '\\bmfd\\b', 'best before', 'use by',
    'sunlight', 'cool and dry', 'directions', 'warning', 'allergen', 'preservative', 'permitted', 'flavour', 'emulsifier',
  ].join('|'),
  'i'
);

const letters = (s) => (s.match(/[A-Za-z]/g) || []).length;
const alnum = (s) => (s.match(/[A-Za-z0-9]/g) || []).length;
const norm = (s) => (s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

export function similarity(a, b) {
  a = norm(a);
  b = norm(b);
  if (!a.length || !b.length) return a === b ? 1 : 0;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return 1 - prev[b.length] / Math.max(a.length, b.length);
}

const LOOKALIKE = { 0: 'O', 1: 'I', 5: 'S', 8: 'B', 6: 'G', 2: 'Z', 9: 'G' };

/**
 * The date-code model reads letter-like digits inside words ("FO0DS", "Va11ey") and mixes case.
 * In words that are mostly letters, such digits become letters, and case is normalised
 * (ALL CAPS stays caps, otherwise Title case).
 */
export function tidyModelText(text) {
  return text
    .split(/\s+/)
    .map((w) => {
      const l = letters(w);
      const a = alnum(w);
      if (!a || l / a < 0.5) return w; // numbers stay as they are ("500g", "1.5L")
      let out = '';
      for (const ch of w) out += /[0-9]/.test(ch) && LOOKALIKE[ch] ? LOOKALIKE[ch] : ch;
      const upper = (out.match(/[A-Z]/g) || []).length;
      const lw = letters(out);
      if (upper / Math.max(1, lw) >= 0.7) return out.toUpperCase();
      // a lower-case word: inside it, "I" (or a "1" read as I) is almost always a lower-case l
      return out.charAt(0).toUpperCase() + out.slice(1).replace(/I/g, 'l').toLowerCase();
    })
    .join(' ');
}

const clean = (t) => t.replace(/[^A-Za-z0-9&'\-.% ]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);

function lineHeight(line, engine) {
  const words = (line.words || []).filter((w) => w.bbox);
  let h = 0;
  if (words.length) {
    const hs = words.map((w) => w.bbox.y1 - w.bbox.y0).sort((a, b) => a - b);
    h = hs[Math.floor(hs.length / 2)];
  } else if (line.bbox) h = line.bbox.y1 - line.bbox.y0;
  // model line boxes include ~22% padding above and below the text
  return engine === 'model' ? h / 1.44 : h;
}

function candidatesFrom(lines, engine) {
  const out = [];
  lines.forEach((line, index) => {
    let text = clean(engine === 'model' ? tidyModelText(line.text || '') : line.text || '');
    const l = letters(text);
    const a = alnum(text);
    if (l < 3 || l / Math.max(1, a) < 0.75) return; // codes, prices, dates
    if (/\d{1,2}\s*[/.\-]\s*\d{1,2}/.test(text)) return;
    if (/^([Il|1])\1*$/i.test(text.replace(/\s/g, ''))) return; // barcode stripes read as I/l/|
    const confs = (line.words || []).map((w) => w.confidence).filter((c) => typeof c === 'number');
    const conf = confs.length ? confs.reduce((s, c) => s + c, 0) / confs.length : line.confidence ?? 70;
    if (conf < 40) return;
    const height = lineHeight(line, engine);
    let score = Math.max(1, height) * (0.5 + conf / 200);
    if (BOILERPLATE.test(text)) score *= 0.15;
    const nWords = text.split(' ').length;
    if (nWords > 6 || text.length > 40) score *= 0.3; // sentences: packaging text, not a name
    if (l < 4) score *= 0.5;
    let bbox = line.bbox || null;
    if (bbox && engine === 'model') {
      // model line boxes are padded above and below; use the text core for layout checks
      const cy = (bbox.y0 + bbox.y1) / 2;
      bbox = { ...bbox, y0: cy - height / 2, y1: cy + height / 2 };
    }
    out.push({ text, score, height, bbox, engine, index });
  });
  return out;
}

/** Two stacked lines of similar size (brand above product) are also offered joined. */
function joinedCandidates(out) {
  const extra = [];
  for (const a of out) {
    for (const b of out) {
      if (a === b || a.engine !== b.engine || !a.bbox || !b.bbox || b.bbox.y0 <= a.bbox.y0) continue;
      const hmin = Math.min(a.height, b.height);
      if (Math.max(a.height, b.height) > 1.6 * hmin) continue;
      const gap = b.bbox.y0 - a.bbox.y1;
      if (gap > 0.9 * Math.max(a.height, b.height) || gap < -0.5 * hmin) continue;
      const ca = (a.bbox.x0 + a.bbox.x1) / 2;
      const cb = (b.bbox.x0 + b.bbox.x1) / 2;
      const half = Math.max(a.bbox.x1 - a.bbox.x0, b.bbox.x1 - b.bbox.x0) / 2;
      if (Math.abs(ca - cb) > half) continue;
      if (BOILERPLATE.test(a.text) || BOILERPLATE.test(b.text)) continue;
      extra.push({
        text: `${a.text} ${b.text}`,
        score: Math.max(a.score, b.score) * 1.1,
        height: (a.height + b.height) / 2,
        bbox: { x0: Math.min(a.bbox.x0, b.bbox.x0), y0: a.bbox.y0, x1: Math.max(a.bbox.x1, b.bbox.x1), y1: b.bbox.y1 },
        engine: a.engine,
        joined: true,
      });
    }
  }
  return extra;
}

/**
 * @param sources    [{ engine: 'model'|'normal', lines: [{ text, confidence, bbox, words }] }]
 *                   (bboxes of all sources in the same image coordinates)
 * @param knownNames names of products saved before
 * @returns [{ text, reason }] best first (at most `max`)
 */
export function suggestProductNames(sources, { knownNames = [], max = 4 } = {}) {
  let cands = sources.flatMap((s) => candidatesFrom(s.lines || [], s.engine));

  // agreement between engines: the same line read by both counts more and appears once, with
  // Tesseract's dictionary spelling - unless Tesseract cut part of it off ("ANUT BUTTER" vs
  // "PEANUT BUTTER"), then the longer model reading is kept
  const merged = new Set();
  for (const c of cands) {
    if (c.engine !== 'model') continue;
    const twin = cands.find((o) => o.engine === 'normal' && !merged.has(o) && similarity(o.text, c.text) >= 0.75);
    if (!twin) continue;
    const tLast = norm(twin.text).split(' ').pop();
    const modelMoreComplete = norm(c.text).length > norm(twin.text).length + 1 && norm(c.text).endsWith(tLast.slice(-3));
    if (!modelMoreComplete) c.text = twin.text;
    c.score = Math.max(twin.score, c.score) * 1.3;
    merged.add(twin);
  }
  cands = cands.filter((c) => !merged.has(c));
  // joined after the agreement step, so a two-line name uses the best reading of each line
  cands = [...cands, ...joinedCandidates(cands)];
  cands.sort((a, b) => b.score - a.score);

  const out = [];
  const add = (text, reason) => {
    if (!text || out.some((o) => similarity(o.text, text) >= 0.85)) return;
    out.push({ text, reason });
  };

  // products saved before: match against every line and pair of lines
  if (knownNames.length) {
    const texts = [...new Set([...cands.map((c) => c.text), ...sources.flatMap((s) => (s.lines || []).map((l) => clean(l.text || '')))])];
    const scored = [];
    // every word read anywhere on the pack (names are often split over lines of different sizes)
    const allWords = [...new Set(texts.flatMap((t) => norm(t).split(' ')).filter((w) => w.length >= 2))];
    for (const name of new Set(knownNames.filter(Boolean))) {
      let best = 0;
      for (const t of texts) {
        best = Math.max(best, similarity(name, t));
        // the saved name may be part of a longer line
        const n = norm(name);
        if (n.length >= 4 && norm(t).includes(n)) best = Math.max(best, 0.95);
      }
      // word by word: most of the name's words found (allowing OCR slips), enough letters to be specific
      const words = norm(name).split(' ').filter((w) => w.length >= 3);
      const found = words.filter((w) => allWords.some((o) => similarity(w, o) >= 0.8));
      const letters = found.join('').length;
      if (words.length && found.length / words.length >= 0.75 && letters >= 7) best = Math.max(best, 0.8 + 0.1 * (found.length / words.length));
      if (best >= 0.8) scored.push({ name, best });
    }
    scored.sort((a, b) => b.best - a.best).forEach((s) => add(s.name, 'Matches a product you saved before'));
  }

  // alternatives must be reasonably close to the best candidate (small print is rarely the name)
  const top = cands[0]?.score || 0;
  for (const c of cands) {
    if (out.length >= max) break;
    if (c.score < 0.3 * top) break;
    add(c.text, c.joined ? 'Two lines of the largest text' : 'Largest text on the pack');
  }
  return out.slice(0, max);
}
