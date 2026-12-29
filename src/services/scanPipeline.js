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
import { combineResults, needsZoom } from './combineResults.js';
import { readZoomed } from './zoomRead.js';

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

const MAX_ZOOM_MS = 9000;
const MAX_RETRY_MS = 8000;
const MIN_RETRY_MS = 3000;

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

  const frame = want.includes('model') ? await toGray(image) : null;
  const straight = async () => ({ ...(await readAtAngle((f) => readWithModel(f, report('model')), frame, 0)), mode: 'model' });
  const tasks = want.map((e) =>
    (e === 'model' ? straight() : tesseractPass(image, enhance, report('normal'))).then(
      (r) => ({ ok: true, r }),
      (err) => {
        console.error(`${ENGINE_LABELS[e]} failed`, err);
        return { ok: false, err };
      }
    )
  );
  const done = (await Promise.all(tasks)).filter((t) => t.ok).map((t) => t.r);
  if (!done.length) throw (await Promise.all(tasks)).find((t) => !t.ok).err;

  const first = combineResults(done, { knownNames });
  const model = done.find((r) => r.mode === 'model');
  if (!model || !needsZoom(first.parsed)) return first;

  // 1) Something of the date code was recognised: look closer, as a person would.
  const started = Date.now();
  const zoom = await readZoomed((f) => readWithModel(f, null, { mode: 'whole' }), frame, done.flatMap((r) => r.lines), {
    maxMs: MAX_ZOOM_MS,
    onProgress: (p) => onProgress?.({ status: 'Looking closer at the date…', progress: p }),
  }).catch((err) => {
    console.error('Zoom reading failed', err);
    return null;
  });
  const closer = zoom ? combineResults(done, { knownNames, zoom }) : first;
  if (closer.parsed.fields.exp || closer.parsed.fields.bb) return closer;

  // 2) Still no expiry date: the text may be tilted, sideways or upside down.
  const turned = await readRobust((f) => readWithModel(f, null), frame, {
    first: model,
    maxMs: Math.max(MIN_RETRY_MS, MAX_RETRY_MS - (Date.now() - started)),
    onAngle: (a) => onProgress?.({ status: `No date found straight on; trying the text turned ${Math.abs(a)}°…`, progress: 0.9 }),
  });
  if (turned === model) return closer;
  const others = done.filter((r) => r !== model);
  return combineResults([{ ...turned, mode: 'model' }, ...others], { knownNames, zoom });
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
