// Web Worker for the trained date-code model. Several run in parallel (services/dateCodeService.js).
//  - 'plan':      find text regions + lines in a photo, return the line images to recognise, those
//                 of each region as soon as they are found (the plan itself stays here, keyed by id)
//  - 'recognize': read one line image with the neural network
//  - 'assemble':  combine the recognised lines of a plan into OCR lines in photo coordinates
// Inference uses ONNX Runtime Web (WebAssembly SIMD, files served from /ort/); if that cannot
// start, the plain-JavaScript engine is used (same network and results, ~12x slower).
import { loadModel } from './convnet.js';
import { createOrtRunner } from './ortEngine.js';
import { recognizeLine, jsEngine, planImage, groupJobs, assembleImage } from './dateCodeReader.js';

let enginePromise = null;
const plans = new Map();

function getEngine(baseUrl) {
  if (!enginePromise) {
    enginePromise = (async () => {
      const dir = `${baseUrl}models/datecode/`;
      const specRes = await fetch(`${dir}model.json`);
      if (!specRes.ok) throw new Error('The date-code model files are missing (public/models/datecode).');
      const spec = await specRes.json();
      try {
        const onnx = await fetch(`${dir}datecode.onnx`);
        if (!onnx.ok) throw new Error('datecode.onnx missing');
        const infer = await createOrtRunner(await onnx.arrayBuffer(), `${baseUrl}ort/`);
        return { spec, infer, kind: 'onnx' };
      } catch (err) {
        console.warn('ONNX Runtime unavailable, using the JavaScript engine:', err?.message || err);
        const bin = await fetch(`${dir}weights.bin`);
        if (!bin.ok) throw new Error('The date-code model files are missing (public/models/datecode).');
        return { ...jsEngine(loadModel(spec, await bin.arrayBuffer())), kind: 'js' };
      }
    })().catch((e) => {
      enginePromise = null;
      throw e;
    });
  }
  return enginePromise;
}

self.onmessage = async (e) => {
  const msg = e.data;
  const { id, baseUrl } = msg;
  try {
    const engine = await getEngine(baseUrl);
    if (msg.type === 'warmup') {
      self.postMessage({ id, engine: engine.kind });
    } else if (msg.type === 'plan') {
      const onGroup = (group, index) => {
        const part = groupJobs(group, index).map(({ g, p, i, ext }) => ({ g, p, i, data: ext.data, width: ext.width }));
        self.postMessage({ id, part }, part.map((j) => j.data.buffer));
      };
      plans.set(id, planImage(msg.gray, msg.w, msg.h, engine.spec.inputHeight, { ...msg.options, onGroup }));
      self.postMessage({ id });
    } else if (msg.type === 'recognize') {
      self.postMessage({ id, chars: await recognizeLine(engine, msg.data, msg.width) });
    } else if (msg.type === 'assemble') {
      const planned = plans.get(msg.planId);
      plans.delete(msg.planId);
      if (!planned) throw new Error('Plan not found');
      self.postMessage({ id, result: assembleImage(engine.spec, planned, msg.chars) });
    } else if (msg.type === 'drop') {
      plans.delete(msg.planId);
      self.postMessage({ id });
    }
  } catch (err) {
    self.postMessage({ id, error: err?.message || String(err) });
  }
};
