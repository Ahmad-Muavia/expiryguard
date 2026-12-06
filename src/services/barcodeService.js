import { BarcodeDetector } from 'barcode-detector/pure';

let detector = null;

export async function barcodeSupported() {
  return true;
}

async function getDetector() {
  if (detector) return detector;
  try {
    detector = new BarcodeDetector({
      formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'itf'],
    });
  } catch (err) {
    console.warn('BarcodeDetector init failed:', err);
    return null;
  }
  return detector;
}

/**
 * Detect a barcode from a canvas element.
 * Converts to ImageData first for maximum compatibility with the ZXing WASM polyfill.
 */
export async function detectBarcode(canvas) {
  const det = await getDetector();
  if (!det) return null;
  try {
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const results = await det.detect(imageData);
    if (!results.length) return null;
    const best = results[0];
    return {
      rawValue: best.rawValue,
      format: best.format,
      boundingBox: best.boundingBox || null,
      cornerPoints: best.cornerPoints || null,
    };
  } catch (err) {
    console.warn('Barcode detect error:', err);
    return null;
  }
}

/**
 * Detect a barcode from a data-URL image.
 */
export async function detectBarcodeFromDataUrl(dataUrl) {
  const det = await getDetector();
  if (!det) return null;
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = async () => {
      try {
        const c = document.createElement('canvas');
        c.width = img.naturalWidth;
        c.height = img.naturalHeight;
        const ctx = c.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(img, 0, 0);
        const imageData = ctx.getImageData(0, 0, c.width, c.height);
        const results = await det.detect(imageData);
        if (!results.length) { resolve(null); return; }
        resolve({ rawValue: results[0].rawValue, format: results[0].format });
      } catch (err) {
        console.warn('Barcode detect (dataUrl) error:', err);
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = dataUrl;
  });
}

// ---------------------------------------------------------------------------
// Local barcode memory (localStorage)
// ---------------------------------------------------------------------------
const BARCODE_MEMORY_KEY = 'expiryguard.barcodeMemory';

function loadMemory() {
  try { return JSON.parse(localStorage.getItem(BARCODE_MEMORY_KEY) || '{}'); } catch { return {}; }
}

function lookupLocal(barcode) {
  const mem = loadMemory();
  const entry = mem[barcode];
  if (!entry?.name) return null;
  return { ...entry, barcode, source: 'Saved from last scan' };
}

export function saveBarcode(barcode, name, brand) {
  if (!barcode || !name) return;
  const mem = loadMemory();
  mem[barcode] = { name, brand: brand || '', savedAt: new Date().toISOString() };
  try { localStorage.setItem(BARCODE_MEMORY_KEY, JSON.stringify(mem)); } catch { /* full */ }
}

// ---------------------------------------------------------------------------
// API lookups
// ---------------------------------------------------------------------------

async function lookupOpenFoodFacts(barcode) {
  try {
    const res = await fetch(
      `https://world.openfoodfacts.org/api/v2/product/${encodeURIComponent(barcode)}.json`,
      { signal: AbortSignal.timeout(5000) }
    );
    if (!res.ok) return null;
    const data = await res.json();
    if (data.status !== 1 || !data.product) return null;
    const p = data.product;
    return {
      name: p.product_name || p.product_name_en || '',
      brand: p.brands || '',
      quantity: p.quantity || '',
      imageUrl: p.image_front_small_url || '',
      barcode,
      source: 'Open Food Facts',
    };
  } catch { return null; }
}

async function lookupUpcItemDb(barcode) {
  try {
    const res = await fetch(
      `https://api.upcitemdb.com/prod/trial/lookup?upc=${encodeURIComponent(barcode)}`,
      { signal: AbortSignal.timeout(5000) }
    );
    if (!res.ok) return null;
    const data = await res.json();
    if (data.code !== 'OK' || !data.items?.length) return null;
    const item = data.items[0];
    return {
      name: item.title || '',
      brand: item.brand || '',
      quantity: '',
      imageUrl: item.images?.[0] || '',
      barcode,
      source: 'UPCitemdb',
    };
  } catch { return null; }
}

/**
 * Look up a barcode: local memory first, then Open Food Facts, then UPCitemdb.
 * Returns product info or null.
 */
export async function lookupBarcode(barcode) {
  const local = lookupLocal(barcode);
  if (local) return local;

  const off = await lookupOpenFoodFacts(barcode);
  if (off?.name) return off;

  const upc = await lookupUpcItemDb(barcode);
  if (upc?.name) return upc;

  return null;
}
