// Canvas-based image helpers used before OCR.

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not load the captured image.'));
    img.src = src;
  });
}

/**
 * Prepare a photo for OCR:
 *  - upscale small images / close-ups (Tesseract reads small print better when larger);
 *    whole-product photos are kept at most 1600 px (product names are large; keeps OCR fast)
 *  - convert to grayscale
 *  - stretch contrast (auto-levels using the 1st–99th percentile)
 * Returns { dataUrl, scale } (scale = output px per input px, to map boxes back).
 */
export async function enhanceForOcr(dataUrl) {
  const img = await loadImage(dataUrl);
  const scale = img.width < 1200 ? Math.max(1, Math.min(2, 2400 / img.width)) : Math.min(1, 1600 / Math.max(img.width, img.height));
  const w = Math.round(img.width * scale);
  const h = Math.round(img.height * scale);

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, w, h);

  const imgData = ctx.getImageData(0, 0, w, h);
  const px = imgData.data;
  const gray = new Uint8ClampedArray(w * h);
  const hist = new Uint32Array(256);
  for (let i = 0, j = 0; i < px.length; i += 4, j++) {
    const g = (px[i] * 0.299 + px[i + 1] * 0.587 + px[i + 2] * 0.114) | 0;
    gray[j] = g;
    hist[g]++;
  }
  const total = w * h;
  let lo = 0;
  let hi = 255;
  for (let acc = 0; lo < 255; lo++) { acc += hist[lo]; if (acc > total * 0.01) break; }
  for (let acc = 0; hi > 0; hi--) { acc += hist[hi]; if (acc > total * 0.01) break; }
  const range = Math.max(1, hi - lo);
  for (let i = 0, j = 0; i < px.length; i += 4, j++) {
    const v = ((gray[j] - lo) * 255) / range;
    px[i] = px[i + 1] = px[i + 2] = v;
  }
  ctx.putImageData(imgData, 0, 0);
  return { dataUrl: canvas.toDataURL('image/png'), scale: w / img.width };
}

/**
 * Read an image file chosen by the user (JPG, PNG, WebP, BMP, GIF) and return a PNG data URL.
 * Very large photos (e.g. 12 MP phone pictures) are scaled down to 2400 px wide to keep OCR fast.
 */
export async function loadImageFile(file) {
  if (!file) throw new Error('No file selected.');
  if (!file.type.startsWith('image/')) throw new Error('Please choose an image file (JPG, PNG or WebP).');
  const url = URL.createObjectURL(file);
  try {
    const img = await loadImage(url).catch(() => {
      throw new Error('This image format cannot be opened by the browser (HEIC photos from iPhone are not supported). Please use JPG or PNG.');
    });
    const scale = Math.min(1, 2400 / img.width);
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(img.width * scale);
    canvas.height = Math.round(img.height * scale);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff'; // transparent PNGs -> white background
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/png');
  } finally {
    URL.revokeObjectURL(url);
  }
}

// ---------------------------------------------------------------------------
// Dot-matrix / inkjet print support
// Dates on bottles and cans are often printed as separate dots. OCR reads each
// dot as noise. Blurring merges the dots into solid strokes, then a local
// (adaptive) threshold turns the image into clean black text on white.
// ---------------------------------------------------------------------------

function boxBlur(src, w, h, r) {
  if (r < 1) return src;
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  const size = 2 * r + 1;
  for (let y = 0; y < h; y++) {
    let acc = 0;
    const row = y * w;
    for (let x = -r; x <= r; x++) acc += src[row + Math.min(w - 1, Math.max(0, x))];
    for (let x = 0; x < w; x++) {
      tmp[row + x] = acc / size;
      acc += src[row + Math.min(w - 1, x + r + 1)] - src[row + Math.max(0, x - r)];
    }
  }
  for (let x = 0; x < w; x++) {
    let acc = 0;
    for (let y = -r; y <= r; y++) acc += tmp[Math.min(h - 1, Math.max(0, y)) * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = acc / size;
      acc += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x];
    }
  }
  return out;
}

/**
 * Prepare dot-matrix print for OCR.
 * @param {string} dataUrl
 * @param {object} opts  blur: dot-merging strength (relative to image size, ~0.006–0.02)
 *                       offset: threshold sensitivity (higher = less ink)
 */
export async function enhanceDotMatrix(dataUrl, { blur = 0.01, offset = 12, targetLong = 1800 } = {}) {
  const img = await loadImage(dataUrl);
  // Normalise size: aim for `targetLong` px on the long side (small webcam crops are upscaled)
  const scale = Math.min(4, Math.max(0.2, targetLong / Math.max(img.width, img.height)));
  const w = Math.round(img.width * scale);
  const h = Math.round(img.height * scale);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, w, h);
  const imgData = ctx.getImageData(0, 0, w, h);
  const px = imgData.data;

  let gray = new Float32Array(w * h);
  for (let i = 0, j = 0; i < px.length; i += 4, j++) gray[j] = px[i] * 0.299 + px[i + 1] * 0.587 + px[i + 2] * 0.114;

  const longSide = Math.max(w, h);
  const r = Math.max(1, Math.round(longSide * blur * 0.5));
  // two box-blur passes ≈ gaussian: merges neighbouring dots into strokes
  gray = boxBlur(boxBlur(gray, w, h, r), w, h, r);
  // local background estimate (large window) for uneven lighting / curved surfaces
  const bg = boxBlur(gray, w, h, Math.max(8, Math.round(longSide * 0.03)));

  for (let i = 0, j = 0; i < px.length; i += 4, j++) {
    const v = gray[j] < bg[j] - offset ? 0 : 255;
    px[i] = px[i + 1] = px[i + 2] = v;
  }
  ctx.putImageData(imgData, 0, 0);

  // Add a white border: Tesseract struggles with text touching the image edge
  const pad = Math.round(Math.min(w, h) * 0.15) + 20;
  const out = document.createElement('canvas');
  out.width = w + pad * 2;
  out.height = h + pad * 2;
  const octx = out.getContext('2d');
  octx.fillStyle = '#fff';
  octx.fillRect(0, 0, out.width, out.height);
  octx.drawImage(canvas, pad, pad);
  return out.toDataURL('image/png');
}

/** Rotate an image by `degrees` (90, -90, 180) and return a data URL. */
export async function rotateImage(dataUrl, degrees = 90) {
  const img = await loadImage(dataUrl);
  const rad = (degrees * Math.PI) / 180;
  const swap = degrees === 90 || degrees === -90;
  const canvas = document.createElement('canvas');
  canvas.width = swap ? img.height : img.width;
  canvas.height = swap ? img.width : img.height;
  const ctx = canvas.getContext('2d');
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate(rad);
  ctx.drawImage(img, -img.width / 2, -img.height / 2);
  return canvas.toDataURL('image/png');
}

/** Rotate an image by 90° clockwise (for labels printed sideways). */
export async function rotate90(dataUrl) {
  return rotateImage(dataUrl, 90);
}
