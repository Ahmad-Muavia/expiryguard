// Turns a product photo into dates + product name.
//  - "model":  the trained DateCodeNet (dot-matrix / inkjet / printed text, whole photo)
//  - "normal": Tesseract.js (general printed text)
//  - "auto":   both in parallel. The model is much faster and normally reads the dates, if need be
//              with a closer look (zoomRead.js); they are shown as soon as they are certain. The
//              product name is taken from the text of both, matched against products saved before.
import { recognizeImage } from './ocrService.js';
import { readWithModel, toGray } from './dateCodeService.js';
import { findUpright, isUpright, readRobust, readAtAngle } from './robustRead.js';
import { enhanceForOcr, rotateImage } from './imageProcessing.js';
import { addLater, addZoom, combineResults, needsZoom, sureExpiry } from './combineResults.js';
import { readZoomed } from './zoomRead.js';
import { createLiveReader } from './liveReader.js';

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

const MAX_ZOOM_MS = 6000;
const MAX_RETRY_MS = 6000;
const MIN_RETRY_MS = 3000;
const START_WINDOWS = 24; // for a manufacturing date once the expiry date is certain

/**
 * Analyse a photo.
 * @param {string} image  data URL
 * @param {{printType?: 'auto'|'model'|'normal', enhance?: boolean, knownNames?: string[]}} opts
 * opts.live     what the live camera already read in this picture (see liveReader.js): not read again
 * opts.onDates  called with a result as soon as the expiry date is certain; the product name (and
 *               dates that take longer) follow in the returned result
 * @param {(p:{status:string,progress:number})=>void} onProgress
 * @returns {Promise<{ ocr: {text, confidence, lines, mode, alternative?}, parsed }>}
 *          parsed = dateParser result + productNameSuggestions from all engines
 */
async function analyzeOnce(image, opts = {}, onProgress, turned = null) {
  const { printType = 'auto', enhance = true, knownNames = [], live = null, onDates } = opts;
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

  const useModel = want.includes('model');
  let gray = turned?.frame || null;
  const frame = () => (gray ??= toGray(image)); // decoded once, when it is needed
  const read = async (e) => {
    if (e === 'normal') return tesseractPass(image, enhance, report('normal'));
    const known = turned?.reading || live;
    if (known) return { ...known, mode: 'model' };
    return { ...(await readAtAngle((f) => readWithModel(f, report('model')), await frame(), 0)), mode: 'model' };
  };
  const errors = [];
  const tasks = Object.fromEntries(want.map((e) => [e, read(e).catch((err) => {
    console.error(`${ENGINE_LABELS[e]} failed`, err);
    errors.push(err);
    return null;
  })]));

  const model = useModel ? await tasks.model : null;
  const started = Date.now();
  const lookCloser = async (options) => readZoomed((f) => readWithModel(f, null, { mode: 'whole' }), await frame(), model.lines, {
    maxMs: MAX_ZOOM_MS,
    onProgress: (p) => onProgress?.({ status: 'Looking closer at the date…', progress: p }),
    ...options,
  }).catch((err) => {
    console.error('Zoom reading failed', err);
    return null;
  });

  const tryingAngle = (a) => onProgress?.({ status: `No date found straight on; trying the text turned ${Math.abs(a)}°…`, progress: 0.9 });
  const nameToo = async (result) => addLater(result, model, await tasks.normal, { knownNames });

  // 1) The model alone. If its expiry date is certain it is shown at once; the rest follows.
  let zoom = null;
  if (model) {
    const first = addZoom(combineResults([model], { knownNames }), model.zoom);
    if (sureExpiry(first.parsed)) {
      onDates?.(first);
      if (!needsZoom(first.parsed)) return nameToo(first);
      // a label such as "MFG" was seen, but not its date
      const start = (await lookCloser({ maxWindows: START_WINDOWS, scout: false }))?.lines.filter((l) => /^(MFG|PKD)/.test(l.text));
      return nameToo(start?.length ? addZoom(first, { text: start.map((l) => l.text).join('\n'), lines: start }) : first);
    }

    // 2) A photo lying sideways or upside down is turned, and then read like any other.
    const upright = !turned && !isUpright(model, await frame())
      && (await findUpright((f) => readWithModel(f, null), await frame(), model, tryingAngle));
    if (upright) {
      const result = await analyzeOnce(await rotateImage(image, upright.angle), opts, onProgress, upright);
      if (result.parsed.fields.exp || result.parsed.fields.bb) return result;
    }

    // 3) Look closer at the date code, as a person would. The model's own text shows where to look;
    // the lines found by Tesseract are used if that leads nowhere.
    zoom = await lookCloser({ more: tasks.normal?.then((r) => r?.lines || []) });
    const seen = addZoom(first, zoom);
    if (sureExpiry(seen.parsed)) {
      onDates?.(seen);
      return nameToo(seen);
    }
    zoom ??= model.zoom;
  }

  // 4) Both engines together
  const done = (await Promise.all(want.map((e) => tasks[e]))).filter(Boolean);
  if (!done.length) throw errors[0];
  const result = addZoom(combineResults(done, { knownNames }), zoom);
  if (!model || turned || result.parsed.fields.exp || result.parsed.fields.bb) return result;

  // 5) Still no expiry date: the text may be tilted.
  const tilted = await readRobust((f) => readWithModel(f, null), await frame(), {
    first: model,
    maxMs: Math.max(MIN_RETRY_MS, MAX_RETRY_MS - (Date.now() - started)),
    onAngle: tryingAngle,
  });
  if (tilted === model) return result;
  return addZoom(combineResults([{ ...tilted, mode: 'model' }, ...done.filter((r) => r !== model)], { knownNames }), zoom);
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

/** Reads the live camera with the trained model only (fast; Tesseract runs after capture). */
export const startLiveReader = () => createLiveReader((frame, options) => readWithModel(frame, null, options));
