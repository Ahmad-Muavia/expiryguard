/**
 * Minimal inference engine for the exported DateCodeNet (see training/model.py).
 * Supports exactly what the exported model uses: Conv2d (BatchNorm already folded in),
 * optional ReLU, and MaxPool2d. Tensors are CHW Float32Arrays. Runs in the browser
 * (main thread or Web Worker) and in Node, with no dependencies.
 */

/** Parse model.json + weights.bin (ArrayBuffer) into a ready-to-run model. */
export function loadModel(spec, weightsBuffer) {
  const weights = new Float32Array(weightsBuffer);
  if (weights.length !== spec.numWeights) {
    throw new Error(`Model weights are incomplete (${weights.length} of ${spec.numWeights} values).`);
  }
  // Pre-pack each conv layer's weights for the GEMM micro-kernel:
  // [ocBlock of 4][k][4 output channels] so the 4 weights used together are adjacent.
  const packed = spec.layers.map((L) => {
    if (L.type !== 'conv') return null;
    const K = L.inC * L.kh * L.kw;
    const blocks = Math.ceil(L.outC / 4);
    const pw = new Float32Array(blocks * K * 4);
    for (let oc = 0; oc < L.outC; oc++) {
      const blk = oc >> 2;
      const lane = oc & 3;
      for (let k = 0; k < K; k++) pw[(blk * K + k) * 4 + lane] = weights[L.w + oc * K + k];
    }
    return pw;
  });
  return { spec, weights, packed };
}

/**
 * Convolution as im2col + matrix multiply with a 4x4 register-blocked micro-kernel
 * (4 output channels x 4 output positions per inner loop).
 */
function conv2d(x, C, H, W, L, weights, pw) {
  const { outC, kh, kw, sh, sw, ph, pw: padW } = L;
  const OH = Math.floor((H + 2 * ph - kh) / sh) + 1;
  const OW = Math.floor((W + 2 * padW - kw) / sw) + 1;
  const P = OH * OW;
  const K = C * kh * kw;
  // im2col, position-major: col[p * K + k] (contiguous along k for the inner loop)
  const col = new Float32Array(K * P);
  for (let ic = 0; ic < C; ic++) {
    for (let ky = 0; ky < kh; ky++) {
      for (let kx = 0; kx < kw; kx++) {
        const k = (ic * kh + ky) * kw + kx;
        for (let oy = 0; oy < OH; oy++) {
          const iy = oy * sh - ph + ky;
          if (iy < 0 || iy >= H) continue;
          const irow = ic * H * W + iy * W;
          let ci = oy * OW * K + k;
          for (let ox = 0; ox < OW; ox++, ci += K) {
            const ix = ox * sw - padW + kx;
            if (ix >= 0 && ix < W) col[ci] = x[irow + ix];
          }
        }
      }
    }
  }
  const out = new Float32Array(outC * P);
  const P4 = P - (P % 4);
  const blocks = Math.ceil(outC / 4);
  for (let blk = 0; blk < blocks; blk++) {
    const oc0 = blk * 4;
    const wb = blk * K * 4;
    const nOc = Math.min(4, outC - oc0);
    const b0 = weights[L.b + oc0];
    const b1 = nOc > 1 ? weights[L.b + oc0 + 1] : 0;
    const b2 = nOc > 2 ? weights[L.b + oc0 + 2] : 0;
    const b3 = nOc > 3 ? weights[L.b + oc0 + 3] : 0;
    for (let p = 0; p < P4; p += 4) {
      let a00 = b0, a01 = b0, a02 = b0, a03 = b0;
      let a10 = b1, a11 = b1, a12 = b1, a13 = b1;
      let a20 = b2, a21 = b2, a22 = b2, a23 = b2;
      let a30 = b3, a31 = b3, a32 = b3, a33 = b3;
      const q0 = p * K;
      const q1 = q0 + K;
      const q2 = q1 + K;
      const q3 = q2 + K;
      for (let k = 0, wi = wb; k < K; k++, wi += 4) {
        const w0 = pw[wi], w1 = pw[wi + 1], w2 = pw[wi + 2], w3 = pw[wi + 3];
        const c0 = col[q0 + k], c1 = col[q1 + k], c2 = col[q2 + k], c3 = col[q3 + k];
        a00 += w0 * c0; a01 += w0 * c1; a02 += w0 * c2; a03 += w0 * c3;
        a10 += w1 * c0; a11 += w1 * c1; a12 += w1 * c2; a13 += w1 * c3;
        a20 += w2 * c0; a21 += w2 * c1; a22 += w2 * c2; a23 += w2 * c3;
        a30 += w3 * c0; a31 += w3 * c1; a32 += w3 * c2; a33 += w3 * c3;
      }
      const o0 = oc0 * P + p;
      out[o0] = a00; out[o0 + 1] = a01; out[o0 + 2] = a02; out[o0 + 3] = a03;
      if (nOc > 1) { const o = o0 + P; out[o] = a10; out[o + 1] = a11; out[o + 2] = a12; out[o + 3] = a13; }
      if (nOc > 2) { const o = o0 + 2 * P; out[o] = a20; out[o + 1] = a21; out[o + 2] = a22; out[o + 3] = a23; }
      if (nOc > 3) { const o = o0 + 3 * P; out[o] = a30; out[o + 1] = a31; out[o + 2] = a32; out[o + 3] = a33; }
    }
    // leftover positions
    for (let p = P4; p < P; p++) {
      for (let j = 0; j < nOc; j++) {
        let acc = weights[L.b + oc0 + j];
        for (let k = 0; k < K; k++) acc += pw[wb + k * 4 + j] * col[p * K + k];
        out[(oc0 + j) * P + p] = acc;
      }
    }
  }
  if (L.relu) for (let i = 0; i < out.length; i++) if (out[i] < 0) out[i] = 0;
  return { x: out, C: outC, H: OH, W: OW };
}

function maxpool(x, C, H, W, kh, kw) {
  const OH = Math.floor(H / kh);
  const OW = Math.floor(W / kw);
  const out = new Float32Array(C * OH * OW);
  for (let c = 0; c < C; c++) {
    for (let oy = 0; oy < OH; oy++) {
      for (let ox = 0; ox < OW; ox++) {
        let m = -Infinity;
        for (let dy = 0; dy < kh; dy++) {
          const row = c * H * W + (oy * kh + dy) * W + ox * kw;
          for (let dx = 0; dx < kw; dx++) if (x[row + dx] > m) m = x[row + dx];
        }
        out[c * OH * OW + oy * OW + ox] = m;
      }
    }
  }
  return { x: out, C, H: OH, W: OW };
}

/**
 * Run the network on one normalised line image (Float32Array, height = spec.inputHeight).
 * Returns { probs: Float32Array(T * K), T, K } with softmax probabilities per time step.
 */
export function runModel(model, input, width) {
  const { spec, weights } = model;
  let t = { x: input, C: 1, H: spec.inputHeight, W: width };
  spec.layers.forEach((L, li) => {
    if (L.type === 'conv') t = conv2d(t.x, t.C, t.H, t.W, L, weights, model.packed[li]);
    else if (L.type === 'maxpool') t = maxpool(t.x, t.C, t.H, t.W, L.kh, L.kw);
    else throw new Error(`Unsupported layer ${L.type}`);
  });
  if (t.H !== 1) throw new Error('Unexpected output height');
  const K = t.C;
  const T = t.W;
  const probs = new Float32Array(T * K);
  for (let s = 0; s < T; s++) {
    let max = -Infinity;
    for (let k = 0; k < K; k++) max = Math.max(max, t.x[k * T + s]);
    let sum = 0;
    for (let k = 0; k < K; k++) {
      const e = Math.exp(t.x[k * T + s] - max);
      probs[s * K + k] = e;
      sum += e;
    }
    for (let k = 0; k < K; k++) probs[s * K + k] /= sum;
  }
  return { probs, T, K };
}

/**
 * Greedy CTC decoding that keeps where each character was seen and how sure the model was.
 * Returns [{ char, t0, t1, prob }] (t in output time steps; 1 step = `downsample` input px).
 */
export function ctcDecode(model, { probs, T, K }) {
  const { charset, blank } = model.spec;
  const chars = [];
  let prev = blank;
  for (let s = 0; s < T; s++) {
    let best = 0;
    let bp = -1;
    for (let k = 0; k < K; k++) {
      if (probs[s * K + k] > bp) {
        bp = probs[s * K + k];
        best = k;
      }
    }
    if (best !== blank) {
      if (best === prev && chars.length) {
        const c = chars[chars.length - 1];
        c.t1 = s;
        c.prob = Math.max(c.prob, bp);
      } else {
        chars.push({ char: charset[best - 1], t0: s, t1: s, prob: bp });
      }
    }
    prev = best;
  }
  return chars;
}
