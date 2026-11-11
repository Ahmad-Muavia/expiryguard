// OCR with Tesseract.js. No React code in here.
// Uses local assets in /public/tesseract when available (copied on `npm install`),
// otherwise Tesseract.js downloads them from its CDN on first use.
import { createWorker } from 'tesseract.js';

let workerPromise = null;
let progressListener = null;

const BASE = import.meta.env.BASE_URL || '/';

async function localAssetsAvailable() {
  try {
    const res = await fetch(`${BASE}tesseract/lang/eng.traineddata.gz`, { method: 'HEAD' });
    const type = res.headers.get('content-type') || '';
    return res.ok && !type.includes('text/html');
  } catch {
    return false;
  }
}

const STATUS_TEXT = {
  'loading tesseract core': 'Loading OCR engine…',
  'initializing tesseract': 'Starting OCR engine…',
  'initialized tesseract': 'OCR engine ready',
  'loading language traineddata': 'Loading English language data…',
  'loading language traineddata (from cache)': 'Loading English language data…',
  'loaded language traineddata': 'Language data loaded',
  'initializing api': 'Preparing recognizer…',
  'initialized api': 'Recognizer ready',
  'recognizing text': 'Reading text from image…',
};

function getWorker() {
  if (!workerPromise) {
    workerPromise = (async () => {
      const local = await localAssetsAvailable();
      const options = {
        logger: (m) => {
          if (progressListener) {
            progressListener({ status: STATUS_TEXT[m.status] || m.status, progress: m.progress ?? 0 });
          }
        },
        errorHandler: (e) => console.error('Tesseract error', e),
      };
      if (local) {
        options.workerPath = `${BASE}tesseract/worker.min.js`;
        options.corePath = `${BASE}tesseract/core`;
        options.langPath = `${BASE}tesseract/lang`;
      }
      const worker = await createWorker('eng', 1, options); // 1 = LSTM engine
      await worker.setParameters({ preserve_interword_spaces: '1' });
      return worker;
    })().catch((err) => {
      workerPromise = null; // allow retry
      throw err;
    });
  }
  return workerPromise;
}

/** Flatten Tesseract's block → paragraph → line → word tree. */
function extractLines(data) {
  const lines = [];
  for (const block of data.blocks || []) {
    for (const para of block.paragraphs || []) {
      for (const line of para.lines || []) {
        lines.push({
          text: (line.text || '').trim(),
          confidence: line.confidence,
          bbox: line.bbox,
          words: (line.words || []).map((w) => ({ text: w.text, confidence: w.confidence, bbox: w.bbox })),
        });
      }
    }
  }
  // Fallback for builds that only return flat lines
  if (!lines.length && Array.isArray(data.lines)) {
    return data.lines.map((l) => ({
      text: l.text.trim(),
      confidence: l.confidence,
      bbox: l.bbox,
      words: (l.words || []).map((w) => ({ text: w.text, confidence: w.confidence, bbox: w.bbox })),
    }));
  }
  return lines;
}

/**
 * Run OCR on an image (data URL / canvas / blob).
 * onProgress receives { status, progress (0–1) }.
 * Resolves to { text, confidence, lines }.
 */
// Characters used in printed batch/date codes (dot-matrix mode)
export const CODE_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ/.-: ';

/**
 * options.psm: '3' automatic layout (default), '6' single block of text (short codes)
 * options.whitelist: restrict recognised characters (e.g. CODE_CHARS); '' = all
 */
export async function recognizeImage(image, onProgress, { psm = '3', whitelist = '' } = {}) {
  progressListener = onProgress || null;
  try {
    onProgress?.({ status: 'Loading OCR engine…', progress: 0 });
    const worker = await getWorker();
    await worker.setParameters({ tessedit_pageseg_mode: psm, tessedit_char_whitelist: whitelist });
    const { data } = await worker.recognize(image, {}, { text: true, blocks: true });
    const lines = extractLines(data);
    return {
      text: (data.text || '').trim(),
      confidence: typeof data.confidence === 'number' ? data.confidence : null,
      lines,
    };
  } catch (err) {
    const msg = err?.message || String(err);
    if (/fetch|network|load/i.test(msg)) {
      throw new Error(
        'The OCR engine could not load its files. Run "npm install" again (it copies OCR files into public/tesseract) or check your internet connection, then retry.'
      );
    }
    throw new Error(`OCR failed: ${msg}`);
  } finally {
    progressListener = null;
  }
}

/** Free OCR memory (optional). */
export async function terminateOcr() {
  if (workerPromise) {
    const w = await workerPromise.catch(() => null);
    workerPromise = null;
    if (w) await w.terminate();
  }
}
