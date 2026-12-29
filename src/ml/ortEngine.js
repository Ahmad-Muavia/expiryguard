/**
 * Fast inference for DateCodeNet with ONNX Runtime Web (WebAssembly + SIMD), ~12x faster than
 * the plain-JavaScript engine in convnet.js. Both compute the same network (the test suite
 * checks they agree); convnet.js stays as the fallback if WebAssembly is unavailable.
 *
 * Works in the browser (main thread or Web Worker) and in Node.
 */
import * as ort from 'onnxruntime-web/wasm';

/**
 * @param modelBytes  contents of datecode.onnx (ArrayBuffer/Uint8Array)
 * @param wasmBase    URL of the folder holding ort-wasm-simd-threaded.wasm (browser); omit in Node
 * @returns {Promise<(input: Float32Array, width: number) => Promise<{probs, T, K}>>}
 */
export async function createOrtRunner(modelBytes, wasmBase) {
  ort.env.wasm.numThreads = 1; // parallelism comes from running several workers
  if (wasmBase) {
    ort.env.wasm.wasmPaths = {
      wasm: `${wasmBase}ort-wasm-simd-threaded.wasm`,
      mjs: `${wasmBase}ort-wasm-simd-threaded.mjs`,
    };
  }
  const session = await ort.InferenceSession.create(
    modelBytes instanceof Uint8Array ? modelBytes : new Uint8Array(modelBytes),
    { executionProviders: ['wasm'], graphOptimizationLevel: 'all' }
  );
  return async (input, width) => {
    const out = await session.run({ image: new ort.Tensor('float32', input, [1, 1, 32, width]) });
    const logits = out.logits;
    const [, K, T] = logits.dims;
    const x = logits.data;
    // softmax per time step, same layout as convnet.runModel: probs[s * K + k]
    const probs = new Float32Array(T * K);
    for (let s = 0; s < T; s++) {
      let max = -Infinity;
      for (let k = 0; k < K; k++) max = Math.max(max, x[k * T + s]);
      let sum = 0;
      for (let k = 0; k < K; k++) {
        const e = Math.exp(x[k * T + s] - max);
        probs[s * K + k] = e;
        sum += e;
      }
      for (let k = 0; k < K; k++) probs[s * K + k] /= sum;
    }
    return { probs, T, K };
  };
}
