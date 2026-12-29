/**
 * Maximum or minimum over a square window around every pixel (grayscale dilation / erosion): the
 * heaviest step of the search for text, so it runs in WebAssembly, four pixels at a time.
 *
 * The window is built up by doubling. If every value is replaced by the larger one of itself and its
 * neighbour, it holds the maximum of 2 pixels; doing that again with the value 2 places further on
 * gives the maximum of 4, then 8, 16 ... Two overlapping runs then fill the window exactly. First
 * along the rows, then along the columns: about 10 simple passes, however large the window is.
 */

/*
 * The WebAssembly module, by hand; `max` and `min` differ in one instruction:
 *   (func (param $p i32) (param $end i32) (param $shift i32)
 *     (loop
 *       (v128.store (local.get $p)
 *         (f32x4.max (v128.load (local.get $p)) (v128.load (i32.add (local.get $p) (local.get $shift)))))
 *       (br_if 0 (i32.lt_u (local.tee $p (i32.add (local.get $p) (i32.const 16))) (local.get $end)))))
 */
const loop = (f32x4) => [
  0x00, 0x03, 0x40, 0x20, 0x00, 0x20, 0x00, 0xfd, 0x00, 0x00, 0x00, 0x20, 0x00, 0x20, 0x02, 0x6a, 0xfd, 0x00, 0x00, 0x00,
  0xfd, f32x4, 0x01, 0xfd, 0x0b, 0x00, 0x00, 0x20, 0x00, 0x41, 0x10, 0x6a, 0x22, 0x00, 0x20, 0x01, 0x49, 0x0d, 0x00, 0x0b, 0x0b,
];
const MAX = loop(0xe9);
const MIN = loop(0xe8);
const MODULE = [
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, // "\0asm", version 1
  0x01, 0x07, 0x01, 0x60, 0x03, 0x7f, 0x7f, 0x7f, 0x00, // type: (i32, i32, i32) -> ()
  0x03, 0x03, 0x02, 0x00, 0x00, // two functions of that type
  0x05, 0x03, 0x01, 0x00, 0x01, // one memory
  0x07, 0x13, 0x03, 0x03, 0x6d, 0x61, 0x78, 0x00, 0x00, 0x03, 0x6d, 0x69, 0x6e, 0x00, 0x01, 0x03, 0x6d, 0x65, 0x6d, 0x02, 0x00, // exports max, min, mem
  0x0a, 3 + MAX.length + MIN.length, 0x02, MAX.length, ...MAX, MIN.length, ...MIN, // code
];

let wasm = null;
try {
  wasm = new WebAssembly.Instance(new WebAssembly.Module(new Uint8Array(MODULE))).exports;
} catch {
  /* no WebAssembly SIMD in this browser: plain JavaScript below */
}

/** The passes in plain JavaScript (same result). */
function shiftedInJs(a, shift, isMax) {
  if (isMax) for (let i = 0, j = shift; j < a.length; i++, j++) a[i] = Math.max(a[i], a[j]);
  else for (let i = 0, j = shift; j < a.length; i++, j++) a[i] = Math.min(a[i], a[j]);
}

/**
 * Maximum (isMax) or minimum over (2r+1) x (2r+1) pixels; the window is cut off at the edges.
 * @param src  Float32Array of w * h values between 0 and 1e9
 */
export function filter2d(src, w, h, r, isMax, useWasm = !!wasm) {
  const size = 2 * r + 1;
  let run = 1;
  while (2 * run <= size) run *= 2;
  // the picture with a border of r pixels that never win a comparison
  const wide = w + 2 * r;
  const n = wide * (h + 2 * r);
  const bytes = 4 * n + 16;
  if (useWasm && wasm.mem.buffer.byteLength < bytes) wasm.mem.grow(Math.ceil((bytes - wasm.mem.buffer.byteLength) / 65536));
  const a = useWasm ? new Float32Array(wasm.mem.buffer, 0, n) : new Float32Array(n);
  a.fill(isMax ? 0 : 1e9);
  for (let y = 0; y < h; y++) a.set(src.subarray(y * w, y * w + w), (y + r) * wide + r);
  const pass = (shift) => {
    if (useWasm) wasm[isMax ? 'max' : 'min'](0, 4 * (n - shift), 4 * shift);
    else shiftedInJs(a, shift, isMax);
  };
  for (const step of [1, wide]) {
    for (let s = 1; s < run; s *= 2) pass(s * step);
    pass((size - run) * step);
  }
  // every value now stands for the window that begins there: r pixels up and left of its centre
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) out.set(a.subarray(y * wide, y * wide + w), y * w);
  return out;
}
