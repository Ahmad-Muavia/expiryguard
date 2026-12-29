// Turns a product photo into dates + product name.
//  - "model":  the trained DateCodeNet (dot-matrix / inkjet / printed text, whole photo)
//  - "normal": Tesseract.js (general printed text)
//  - "auto":   both in parallel; dates from the stronger result (gaps filled from the other),
//              product name from the text of both, matched against products saved before.
import { recognizeImage } from './ocrService.js';
import { readWithModel, toGray } from './dateCodeService.js';
import { readRobust, readAtAngle, createAngleCycle } from './robustRead.js';
import { enhanceForOcr, rotateImage } from './imageProcessing.js';
import { parseOcrLines } from './dateParser.js';
import { combineResults } from './combineResults.js';

export const PRINT_TYPES = {
  auto: 'Auto (trained model + Tesseract, recommended)',
  model: 'Trained date-code model only (fastest)',
  normal: 'Tesseract only',
};

export const ENGINE_LABELS = {
  model: 'trained date-code model',
  normal: 'Tesseract OCR',
  both: 'trained model + Tesseract',
};

async function tesseractPass(image, enhance, onProgress) {
  let input = image;
  let scale = 1;
  if (enhance) ({ dataUrl: input, scale } = await enhanceForOcr(image));
  const r = await recognizeImage(input, onProgress, { psm: '3' });
  if (scale !== 1) {
    const tf = (b) => b && { x0: b.x0 / scale, y0: b.y0 / scale, x1: b.x1 / scale, y1: b.y1 / scale };
    r.lines = r.lines.map((l) => ({ ...l, bbox: tf(l.bbox), words: l.words.map((w) => ({ ...w, bbox: tf(w.bbox) })) }));
  }
  return { ...r, mode: 'normal' };
}

const MAX_RETRY_MS = 8000;

async function modelPass(image, onProgress) {
  const frame = await toGray(image);
  let retry = '';
  const read = (f) =>
    readWithModel(f, (p) => onProgress?.({ ...p, status: retry ? `${retry} ${p.status}` : p.status }));
  const r = await readRobust(read, frame, {
    maxMs: MAX_RETRY_MS,
    onAngle: (a) => {
      retry = `No date found straight on; trying the text turned ${Math.abs(a)}°…`;
    },
  });
  return { ...r, mode: 'model' };
}

/**
 * Analyse a photo.
 * @param {string} image  data URL
 * @param {{printType?: 'auto'|'model'|'normal', enhance?: boolean, knownNames?: string[]}} opts
 * @param {(p:{status:string,progress:number})=>void} onProgress
 * @returns {Promise<{ ocr: {text, confidence, lines, mode, alternative?}, parsed }>}
 *          parsed = dateParser result + productNameSuggestions from all engines
 */
async function analyzeOnce(image, { printType = 'auto', enhance = true, knownNames = [] } = {}, onProgress) {
  const progress = { model: 0, normal: 0 };
  const status = { model: '', normal: '' };
  const want = printType === 'auto' ? ['model', 'normal'] : [printType];
  const report = (engine) => (p) => {
    progress[engine] = p.progress || 0;
    status[engine] = p.status || '';
    const avg = want.reduce((s, e) => s + progress[e], 0) / want.length;
    const label = want.length > 1 ? want.map((e) => `${e === 'model' ? 'Model' : 'Tesseract'}: ${Math.round(progress[e] * 100)}%`).join(' · ') : status[engine];
    onProgress?.({ status: label, progress: avg });
  };

  const tasks = want.map((e) =>
    (e === 'model' ? modelPass(image, report('model')) : tesseractPass(image, enhance, report('normal'))).then(
      (r) => ({ ok: true, r }),
      (err) => {
        console.error(`${ENGINE_LABELS[e]} failed`, err);
        return { ok: false, err };
      }
    )
  );
  const done = (await Promise.all(tasks)).filter((t) => t.ok).map((t) => t.r);
  if (!done.length) throw (await Promise.all(tasks)).find((t) => !t.ok).err;

  return combineResults(done, { knownNames });
}

export async function analyzeImage(image, opts = {}, onProgress) {
  const result = await analyzeOnce(image, opts, onProgress);
  // The model has already tried every angle itself (readRobust); only Tesseract alone needs this.
  if (opts.printType !== 'normal' || result.parsed.fields.exp || result.parsed.fields.bb) return result;

  let best = result;
  for (const angle of [90, -90, 180]) {
    onProgress?.({ status: `No date found; trying image rotated ${angle}°…`, progress: 0.85 });
    const rotated = await rotateImage(image, angle);
    const r = await analyzeOnce(rotated, opts, null);
    if (r.parsed.fields.exp || r.parsed.fields.bb) return r;
    if (r.parsed.candidates.length > best.parsed.candidates.length) best = r;
  }
  return best;
}

/**
 * Live camera scan of one frame: trained model only (fast; Tesseract runs after capture).
 * @param frame { gray, w, h }
 * @returns {Promise<{ result, parsed }>}
 */
const liveAngles = createAngleCycle();

export async function scanFrame(frame) {
  const result = await readAtAngle((f) => readWithModel(f, null), frame, liveAngles.current());
  const parsed = parseOcrLines(result.lines, { overallConfidence: result.confidence });
  liveAngles.update(parsed.candidates.length > 0);
  return { result, parsed };
}
