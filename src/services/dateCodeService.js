// Runs the trained date-code model in the browser, entirely in Web Workers (the page stays
// responsive, which matters for the live camera scan):
//  1. one worker finds the text regions and lines in the photo and cuts out the line images
//  2. all workers recognise the lines in parallel with the neural network, the others already while
//     the first one is still searching
//  3. the planning worker combines them into { text, confidence, lines } (same shape as ocrService)
// four at most: each takes about 100 MB, and more of them save only a tenth of the time
const POOL_SIZE = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1));
const BASE_URL = new URL(import.meta.env.BASE_URL || '/', window.location.href).href;

let pool = null;
let nextId = 1;
let planTurn = 0;
const pending = new Map();

function failAll(message) {
  for (const p of pending.values()) p.reject(new Error(message));
  pending.clear();
}

function getPool() {
  if (!pool) {
    pool = Array.from({ length: POOL_SIZE }, () => {
      const w = new Worker(new URL('../ml/dateCode.worker.js', import.meta.url), { type: 'module' });
      w.onmessage = (e) => {
        const p = pending.get(e.data.id);
        if (!p) return;
        if (e.data.part) {
          p.onPart(e.data.part);
          return;
        }
        pending.delete(e.data.id);
        if (e.data.error) p.reject(new Error(e.data.error));
        else p.resolve(e.data);
      };
      w.onerror = (e) => {
        failAll(e.message || 'The date-code model stopped unexpectedly.');
        pool?.forEach((x) => x.terminate());
        pool = null;
      };
      return w;
    });
  }
  return pool;
}

function call(worker, msg, transfer = [], onPart = null) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject, onPart });
    worker.postMessage({ ...msg, id, baseUrl: BASE_URL }, transfer);
  });
}

/** Start the workers and load the model in the background (e.g. when the Scan page opens). */
export function warmUpModel() {
  return Promise.all(getPool().map((w) => call(w, { type: 'warmup' }))).then((r) => r[0]?.engine);
}

/** Decode a data URL into luminance values (0..255). */
export async function toGray(dataUrl) {
  const img = new Image();
  img.src = dataUrl;
  await img.decode();
  const canvas = document.createElement('canvas');
  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0);
  return grayFromImageData(ctx.getImageData(0, 0, canvas.width, canvas.height));
}

export function grayFromImageData({ data, width, height }) {
  const gray = new Float32Array(width * height);
  for (let i = 0, j = 0; j < gray.length; i += 4, j++) gray[j] = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
  return { gray, w: width, h: height };
}

/**
 * Read date codes (and other text) with the trained model.
 * @param source    data URL, or { gray: Float32Array, w, h } (e.g. a live camera frame)
 * @param options   { mode: 'auto' | 'whole' } (see dateCodeReader.planImage)
 * @returns {Promise<{text, confidence, lines, detection}>}
 */
export async function readWithModel(source, onProgress, options = {}) {
  onProgress?.({ status: 'Loading trained date-code model…', progress: 0.02 });
  const { gray, w, h } = typeof source === 'string' ? await toGray(source) : source;
  const workers = getPool();
  const planner = workers[planTurn++ % workers.length];
  onProgress?.({ status: 'Finding text on the product…', progress: 0.08 });
  const jobs = []; // lines to be read, the longest last
  const chars = []; // what was read: chars[g][p][i]
  let found = 0;
  let done = 0;
  let progress = 0.08;
  let searching = true;
  let waiting = []; // workers without a line to read
  const wake = () => {
    for (const resume of waiting) resume();
    waiting = [];
  };
  const addLines = (part) => {
    for (const j of part) ((chars[j.g] ??= [])[j.p] ??= [])[j.i] = null;
    found += part.length;
    jobs.push(...part);
    jobs.sort((a, b) => a.width - b.width); // longest first, so the workers finish at about the same time
    wake();
  };
  const copy = gray.slice(); // the caller keeps its array
  const plan = call(planner, { type: 'plan', gray: copy, w, h, options }, [copy.buffer], addLines).finally(() => {
    searching = false;
    wake();
  });
  const readLines = async (worker) => {
    if (worker === planner) await plan;
    while (jobs.length || searching) {
      const j = jobs.pop();
      if (!j) {
        await new Promise((resume) => waiting.push(resume));
        continue;
      }
      const r = await call(worker, { type: 'recognize', data: j.data, width: j.width }, [j.data.buffer]);
      chars[j.g][j.p][j.i] = r.chars;
      done++;
      progress = Math.max(progress, 0.12 + 0.86 * (done / found) * (searching ? 0.5 : 1));
      onProgress?.({ status: `Reading text line ${Math.min(done + 1, found)} of ${found}…`, progress });
    }
  };
  let planned;
  try {
    [planned] = await Promise.all([plan, ...workers.map(readLines)]);
  } catch (err) {
    plan.then((p) => call(planner, { type: 'drop', planId: p.id })).catch(() => {});
    throw err;
  }
  const { result } = await call(planner, { type: 'assemble', planId: planned.id, chars });
  return result;
}
