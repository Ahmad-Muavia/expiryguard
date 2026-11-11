// Loads the trained model for Node scripts: ONNX Runtime (fast) + the JS engine (reference).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadModel } from '../../src/ml/convnet.js';
import { createOrtRunner } from '../../src/ml/ortEngine.js';
import { jsEngine } from '../../src/ml/dateCodeReader.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
// MODEL_DIR=training/runs/v4/export lets a test use a candidate model without replacing the app's one.
const dir = process.env.MODEL_DIR ? path.resolve(root, process.env.MODEL_DIR) : path.join(root, 'public/models/datecode');

export function loadJsModel() {
  const spec = JSON.parse(fs.readFileSync(path.join(dir, 'model.json'), 'utf8'));
  const bin = fs.readFileSync(path.join(dir, 'weights.bin'));
  return loadModel(spec, bin.buffer.slice(bin.byteOffset, bin.byteOffset + bin.byteLength));
}

export async function loadEngines() {
  const model = loadJsModel();
  const infer = await createOrtRunner(fs.readFileSync(path.join(dir, 'datecode.onnx')));
  return { model, js: jsEngine(model), ort: { spec: model.spec, infer } };
}
