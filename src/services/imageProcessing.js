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
 *  - enlarge small pictures (at most twice), shrink big ones: 1600 px on the long side. Tesseract
 *    is mostly needed for the product name, which is large, and its time grows with the pixels
 *  - convert to grayscale
 *  - stretch contrast (auto-levels using the 1st–99th percentile)
 * Returns { dataUrl, scale } (scale = output px per input px, to map boxes back).
 */
export async function enhanceForOcr(dataUrl) {
  const img = await loadImage(dataUrl);
  const side = Math.max(img.width, img.height);
  const scale = side < 1200 ? Math.min(2, 1600 / side) : Math.min(1, 1600 / side);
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
