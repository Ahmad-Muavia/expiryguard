// Combines the results of the OCR engines (pure JS, Node-testable; used by scanPipeline.js).
//  - dates: from the result that yields the most useful dates; fields it missed are filled in
//    from the other engine
//  - product name: suggestions from the text of all engines (see productName.js)
import { MAX_LIFE, parseOcrLines } from './dateParser.js';
import { suggestProductNames } from './productName.js';

const parse = (r) => parseOcrLines(r.lines, { overallConfidence: r.confidence });

/** How useful a parse is for this app: labelled dates count most. */
function parsedScore(parsed, result) {
  const letters = (result.text || '').replace(/\s/g, '').length;
  if (!letters) return -1;
  const labelled = Object.values(parsed.fields).filter(Boolean).length;
  const certain = parsed.candidates.filter((c) => c.label && !c.lowConfidence).length;
  return labelled * 10 + certain * 3 + parsed.candidates.length * 4 + (result.confidence || 0) / 25 + Math.min(letters, 40) / 40;
}

export function score(result) {
  return parsedScore(parse(result), result);
}

const valueOf = (parsed, id) => {
  const c = parsed.candidates.find((x) => x.id === id);
  return c && c.selected !== null ? c.interpretations[c.selected].value : null;
};

/** Can a manufacturing date belong to this expiry date? ("2026-12" is a part of "2026-12-31") */
const canBelong = (start, end) => !start || !end
  || (start < end && !end.startsWith(start) && end.slice(0, 4) - start.slice(0, 4) <= MAX_LIFE);

/** Add the other engine's dates for fields the primary result did not find. */
function mergeDates(primary, secondary) {
  const candidates = [...primary.candidates];
  const fields = { ...primary.fields };
  const end = valueOf(primary, fields.exp || fields.bb);
  for (const [type, id] of Object.entries(secondary.fields)) {
    if (!id || fields[type]) continue;
    if ((type === 'mfg' || type === 'pkd') && !canBelong(valueOf(secondary, id), end)) continue;
    const c = secondary.candidates.find((x) => x.id === id);
    if (!c) continue;
    // the same date may already be there without a label
    const same = candidates.find((x) => x.raw === c.raw && !Object.values(fields).includes(x.id));
    if (same) {
      fields[type] = same.id;
      continue;
    }
    const copy = { ...c, id: `t${c.id}`, notes: [...c.notes, 'Read by the other OCR engine.'] };
    candidates.push(copy);
    fields[type] = copy.id;
  }
  const hasEnd = fields.exp || fields.bb;
  const warnings = primary.warnings.filter((w) => !(hasEnd && /No (expiry date|date labelled as expiry)/.test(w)));
  return { ...primary, candidates, fields, warnings };
}

/**
 * Add the slower engine's result to one that is already on screen: what is there stays, missing
 * dates are filled in, and the product name is chosen from the text of both.
 */
export function addLater(first, model, other, { knownNames = [] } = {}) {
  const parsed = other ? mergeDates(first.parsed, parse(other)) : first.parsed;
  const names = suggestProductNames([model, other].filter(Boolean).map((r) => ({ engine: r.mode, lines: r.lines })), { knownNames });
  return {
    ocr: { ...first.ocr, ...(other ? { alternative: { mode: other.mode, text: other.text, confidence: other.confidence } } : {}) },
    parsed: { ...parsed, productNameGuess: names[0]?.text || '', productNameSuggestions: names },
  };
}

/** Was the expiry date read with certainty? */
export function sureExpiry(parsed) {
  const end = parsed.candidates.find((c) => c.id === (parsed.fields.exp || parsed.fields.bb));
  return !!end && !end.lowConfidence && !end.labelAssumed;
}

/**
 * Is a closer look at the date code needed (see zoomRead.js)? When there is no expiry date, when
 * it was read with low confidence or without its label, or when a manufacturing label was read but
 * not its date.
 */
export function needsZoom(parsed) {
  if (!parsed.fields.exp && !parsed.fields.bb) return true;
  // Dates printed one line above their labels (Olper's) are only understood from the whole block;
  // a small window would pair each date with the wrong label.
  if (parsed.candidates.some((c) => /print shifted/.test(c.labelSource || ''))) return false;
  if (!sureExpiry(parsed)) return true;
  const types = parsed.labelTypes || [];
  return !parsed.fields.mfg && !parsed.fields.pkd && (types.includes('mfg') || types.includes('pkd'));
}

/**
 * Dates read by zooming in replace those of the first reading: they were read enlarged and by
 * several windows. The first reading only fills a gap, and only if that makes sense. An expiry
 * date that was certain before is not replaced by an uncertain one.
 */
function preferZoom(parsed, zoom) {
  const zEnd = (zoom.fields.exp || zoom.fields.bb) && (sureExpiry(zoom) || !sureExpiry(parsed));
  const zStart = zoom.fields.mfg || zoom.fields.pkd;
  if (!zEnd && !zStart) return parsed;
  const primary = zEnd ? zoom : parsed;
  const secondary = zEnd ? parsed : zoom;
  // one end date and one start date: the other name for the same thing (EXP / BB) is not added
  const has = (p, a, b) => p.fields[a] || p.fields[b];
  const fields = { ...secondary.fields };
  if (has(primary, 'exp', 'bb')) fields.exp = fields.bb = null;
  if (has(primary, 'mfg', 'pkd')) fields.mfg = fields.pkd = null;
  const end = valueOf(primary, has(primary, 'exp', 'bb')) || valueOf(secondary, fields.exp || fields.bb);
  for (const k of ['mfg', 'pkd']) {
    const v = fields[k] && valueOf(secondary, fields[k]);
    const c = secondary.candidates.find((x) => x.id === fields[k]);
    if ((c && c.lowConfidence && secondary === parsed) || !canBelong(v, end)) fields[k] = null;
  }
  return mergeDates(primary, { ...secondary, fields });
}

/** Add what was read by zooming in (result of zoomRead.readZoomed, or null). */
export function addZoom(result, zoom) {
  if (!zoom) return result;
  const { ocr, parsed } = result;
  const { labelTypes, productNameGuess, productNameSuggestions } = parsed;
  return {
    ocr: { ...ocr, text: `${zoom.text}\n${ocr.text}`, lines: [...zoom.lines, ...ocr.lines] },
    parsed: { ...preferZoom(parsed, parse(zoom)), labelTypes, productNameGuess, productNameSuggestions },
  };
}

/**
 * @param results  [{ text, confidence, lines, mode: 'model'|'normal' }] (boxes in the same photo coordinates)
 * @param options  { knownNames }
 * @returns {{ ocr: {text, confidence, lines, mode, alternative?}, parsed }}
 */
export function combineResults(results, { knownNames = [] } = {}) {
  const runs = results.map((r) => ({ r, parsed: parse(r) }));
  runs.sort((a, b) => parsedScore(b.parsed, b.r) - parsedScore(a.parsed, a.r));
  const [best, other] = runs;
  let parsed = best.parsed;
  if (other) parsed = mergeDates(parsed, other.parsed);
  const labelTypes = [...new Set(runs.flatMap((x) => x.parsed.labelTypes))];
  const names = suggestProductNames(results.map((r) => ({ engine: r.mode, lines: r.lines })), { knownNames });
  parsed = { ...parsed, labelTypes, productNameGuess: names[0]?.text || '', productNameSuggestions: names };
  const ocr = {
    text: best.r.text,
    confidence: best.r.confidence,
    lines: best.r.lines,
    mode: best.r.mode,
    ...(other ? { alternative: { mode: other.r.mode, text: other.r.text, confidence: other.r.confidence } } : {}),
  };
  return { ocr, parsed };
}
