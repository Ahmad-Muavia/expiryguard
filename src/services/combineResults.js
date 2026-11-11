// Combines the results of the OCR engines (pure JS, Node-testable; used by scanPipeline.js).
//  - dates: from the result that yields the most useful dates; fields it missed are filled in
//    from the other engine
//  - product name: suggestions from the text of all engines (see productName.js)
import { parseOcrLines } from './dateParser.js';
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

/** Add the other engine's dates for fields the primary result did not find. */
function mergeDates(primary, secondary) {
  const candidates = [...primary.candidates];
  const fields = { ...primary.fields };
  for (const [type, id] of Object.entries(secondary.fields)) {
    if (!id || fields[type]) continue;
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
 * @param results  [{ text, confidence, lines, mode: 'model'|'normal' }] (boxes in the same photo coordinates)
 * @returns {{ ocr: {text, confidence, lines, mode, alternative?}, parsed }}
 */
export function combineResults(results, { knownNames = [] } = {}) {
  const runs = results.map((r) => ({ r, parsed: parse(r) }));
  runs.sort((a, b) => parsedScore(b.parsed, b.r) - parsedScore(a.parsed, a.r));
  const [best, other] = runs;
  let parsed = best.parsed;
  if (other) parsed = mergeDates(parsed, other.parsed);
  const names = suggestProductNames(results.map((r) => ({ engine: r.mode, lines: r.lines })), { knownNames });
  parsed = { ...parsed, productNameGuess: names[0]?.text || '', productNameSuggestions: names };
  const ocr = {
    text: best.r.text,
    confidence: best.r.confidence,
    lines: best.r.lines,
    mode: best.r.mode,
    ...(other ? { alternative: { mode: other.r.mode, text: other.r.text, confidence: other.r.confidence } } : {}),
  };
  return { ocr, parsed };
}
