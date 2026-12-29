// Product records: SQL Server on this computer when it is set up (see sqlServerClient.js), else the
// cloud database (Supabase) when it is configured and the user is signed in, otherwise browser
// storage (localStorage).
//
// All functions are async. Products always have the same shape in the app:
//   { id, name, quantity, barcode, batchNo, category, unitCost (number or null), mfgDate, expiryDate, bestBeforeDate, ocrText, scanDate, updatedAt,
//     expiryStatus, photoPath }   dates: 'YYYY-MM-DD', 'YYYY-MM' or ''
import { getExpiryInfo } from '../utils/dateUtils.js';
import { supabase, isCloudConfigured, PHOTO_BUCKET } from './supabaseClient.js';
import { ACTION_EFFECT, quantityOf, validateAction } from '../utils/stock.js';
import { isSqlServerActive, sqlRequest } from './sqlServerClient.js';

const KEY = 'expiryguard.products.v1';
const IMPORTED_KEY = 'expiryguard.importedTo.v1'; // user ids the browser products were imported to

/** The date used for status: expiry date, or best before date if no expiry date. */
export function statusDateOf(product) {
  return product.expiryDate || product.bestBeforeDate || '';
}

export function computeStatus(product) {
  return getExpiryInfo(statusDateOf(product)).status;
}

// ---------------------------------------------------------------------------
// Which store is used
// ---------------------------------------------------------------------------
let cloudUserId = null;

/** Set by the app after sign-in / sign-out. */
export function setCloudUser(user) {
  cloudUserId = user?.id ?? null;
}

const useCloud = () => !isSqlServerActive() && isCloudConfigured && !!cloudUserId;

const withStatus = (p) => ({ ...p, expiryStatus: computeStatus(p) });

// ---------------------------------------------------------------------------
// Browser storage (fallback, and the source for the one-time import)
// ---------------------------------------------------------------------------
function loadLocal() {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    const data = JSON.parse(raw);
    return Array.isArray(data) ? data : [];
  } catch (err) {
    console.error('Could not read saved products', err);
    return [];
  }
}

function persistLocal(products) {
  try {
    localStorage.setItem(KEY, JSON.stringify(products));
  } catch (err) {
    // Quota exceeded or storage disabled
    throw new Error('Could not save to browser storage. It may be full or disabled. ' + (err.message || ''));
  }
}

function newId() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
  return `p_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function clean(input) {
  return {
    name: (input.name || '').trim(),
    quantity: quantityOf(input),
    barcode: (input.barcode || '').trim(),
    batchNo: (input.batchNo || '').trim(),
    category: input.category || '',
    unitCost: [undefined, null, ''].includes(input.unitCost) ? null : Number(input.unitCost),
    mfgDate: input.mfgDate || '',
    expiryDate: input.expiryDate || '',
    bestBeforeDate: input.bestBeforeDate || '',
  };
}

// ---------------------------------------------------------------------------
// Cloud rows <-> app objects
// ---------------------------------------------------------------------------
const orNull = (v) => (v ? v : null);

function fromRow(r) {
  return {
    id: r.id,
    name: r.name,
    quantity: r.quantity ?? 1,
    barcode: r.barcode || '',
    batchNo: r.batch_no || '',
    category: r.category || '',
    unitCost: r.unit_cost ?? null,
    mfgDate: r.mfg_date || '',
    expiryDate: r.expiry_date || '',
    bestBeforeDate: r.best_before_date || '',
    ocrText: r.ocr_text || '',
    scanDate: r.scan_date,
    updatedAt: r.updated_at,
    expiryStatus: r.expiry_status,
    photoPath: r.photo_path || null,
  };
}

function toRow(p) {
  return {
    name: p.name,
    quantity: quantityOf(p),
    barcode: orNull(p.barcode),
    batch_no: orNull(p.batchNo),
    category: orNull(p.category),
    unit_cost: p.unitCost ?? null,
    mfg_date: orNull(p.mfgDate),
    expiry_date: orNull(p.expiryDate),
    best_before_date: orNull(p.bestBeforeDate),
    expiry_status: computeStatus(p),
  };
}

function cloudError(error, what) {
  const m = error?.message || String(error);
  if (/failed to fetch|network/i.test(m)) return new Error(`Could not ${what}: the database cannot be reached. Check your internet connection.`);
  if (/(relation|column) .* does not exist|schema cache/i.test(m)) {
    return new Error(`Could not ${what}: the database tables are missing or out of date. Run supabase/schema.sql in the Supabase SQL editor.`);
  }
  return new Error(`Could not ${what}: ${m}`);
}

// ---------------------------------------------------------------------------
// Photos
// ---------------------------------------------------------------------------
/** A data URL picture -> JPEG Blob, at most 1280 px on the long side (keeps uploads small). */
export async function photoBlob(dataUrl, maxSide = 1280) {
  const img = await new Promise((resolve, reject) => {
    const i = new Image();
    i.onload = () => resolve(i);
    i.onerror = () => reject(new Error('Could not read the picture.'));
    i.src = dataUrl;
  });
  const f = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(img.naturalWidth * f);
  canvas.height = Math.round(img.naturalHeight * f);
  canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not compress the picture.'))), 'image/jpeg', 0.85)
  );
}

async function uploadPhoto(productId, dataUrl) {
  const path = `${cloudUserId}/${productId}.jpg`;
  const blob = await photoBlob(dataUrl);
  const { error } = await supabase.storage.from(PHOTO_BUCKET).upload(path, blob, { contentType: 'image/jpeg', upsert: true });
  if (error) throw cloudError(error, 'upload the photo');
  return path;
}

/** A temporary link to a product's photo (cloud only), or null. */
export async function getPhotoUrl(product) {
  if (!useCloud() || !product.photoPath) return null;
  const { data, error } = await supabase.storage.from(PHOTO_BUCKET).createSignedUrl(product.photoPath, 600);
  if (error) {
    console.warn('Photo link failed', error);
    return null;
  }
  return data.signedUrl;
}

// ---------------------------------------------------------------------------
// Products
// ---------------------------------------------------------------------------
export async function loadProducts() {
  if (isSqlServerActive()) return (await sqlRequest('GET', 'products')).map(withStatus);
  if (!useCloud()) return loadLocal();
  const { data, error } = await supabase.from('products').select('*').order('scan_date', { ascending: false });
  if (error) throw cloudError(error, 'load your products');
  return data.map(fromRow);
}

/**
 * Create a product. Returns the saved record.
 * @param input  { name, mfgDate, expiryDate, bestBeforeDate, ocrText }
 * @param extra  { photo: data URL of the scanned picture, scan: scan-history entry (see buildScanRecord) }
 *               Both are stored in the cloud only.
 */
export async function addProduct(input, { photo = null, scan = null } = {}) {
  const base = { ...clean(input), ocrText: input.ocrText || '' };
  if (isSqlServerActive()) return { ...withStatus(await sqlRequest('POST', 'products', base)), storage: 'sqlserver' };
  if (!useCloud()) {
    const record = { id: newId(), ...base, scanDate: new Date().toISOString(), updatedAt: null };
    record.expiryStatus = computeStatus(record);
    const products = loadLocal();
    products.unshift(record);
    persistLocal(products);
    return record;
  }
  const { data, error } = await supabase
    .from('products')
    .insert({ ...toRow(base), ocr_text: base.ocrText })
    .select()
    .single();
  if (error) throw cloudError(error, 'save the product');
  let record = fromRow(data);

  // The product is saved at this point; a failed photo or history upload must not lose it.
  const problems = [];
  if (photo) {
    try {
      const photoPath = await uploadPhoto(record.id, photo);
      const { error: e2 } = await supabase.from('products').update({ photo_path: photoPath }).eq('id', record.id);
      if (e2) throw cloudError(e2, 'link the photo');
      record = { ...record, photoPath };
    } catch (err) {
      problems.push(err.message);
    }
  }
  if (scan) {
    const { error: e3 } = await supabase.from('scans').insert({ ...scan, product_id: record.id, photo_path: record.photoPath });
    if (e3) problems.push(cloudError(e3, 'save the scan history').message);
  }
  if (problems.length) record.saveWarnings = problems;
  record.storage = 'cloud';
  return record;
}

export async function updateProduct(id, changes) {
  if (isSqlServerActive()) return withStatus(await sqlRequest('PUT', `products/${id}`, clean(changes)));
  if (!useCloud()) {
    const products = loadLocal();
    const idx = products.findIndex((p) => p.id === id);
    if (idx === -1) throw new Error('Product not found.');
    const updated = { ...products[idx], ...clean({ ...products[idx], ...changes }), updatedAt: new Date().toISOString() };
    updated.expiryStatus = computeStatus(updated);
    products[idx] = updated;
    persistLocal(products);
    return updated;
  }
  const { data, error } = await supabase
    .from('products')
    .update({ ...toRow(clean(changes)), updated_at: new Date().toISOString() })
    .eq('id', id)
    .select()
    .single();
  if (error) throw cloudError(error, 'update the product');
  return fromRow(data);
}

export async function deleteProduct(id) {
  if (isSqlServerActive()) {
    await sqlRequest('DELETE', `products/${id}`);
    return;
  }
  if (!useCloud()) {
    persistLocal(loadLocal().filter((p) => p.id !== id));
    localStorage.setItem(ACTIONS_KEY, JSON.stringify(localActions().filter((a) => a.productId !== id)));
    return;
  }
  const { data, error } = await supabase.from('products').delete().eq('id', id).select('photo_path');
  if (error) throw cloudError(error, 'delete the product');
  const paths = (data || []).map((r) => r.photo_path).filter(Boolean);
  if (paths.length) await supabase.storage.from(PHOTO_BUCKET).remove(paths); // best effort
}

// ---------------------------------------------------------------------------
// Stock actions: sold, removed, returned, received, and finished tasks
// ---------------------------------------------------------------------------
const ACTIONS_KEY = 'expiryguard.actions.v1';

function localActions() {
  try {
    return JSON.parse(localStorage.getItem(ACTIONS_KEY) || '[]');
  } catch {
    return [];
  }
}

/** Newest first: { id, productId, type, quantity, note, createdAt } */
export async function loadActions() {
  if (isSqlServerActive()) return sqlRequest('GET', 'actions');
  if (!useCloud()) return localActions();
  const { data, error } = await supabase.from('stock_actions').select('*').order('created_at', { ascending: false }).limit(1000);
  if (error) throw cloudError(error, 'load the stock actions');
  return data.map((r) => ({ id: r.id, productId: r.product_id, type: r.action_type, quantity: r.quantity, note: r.note, createdAt: r.created_at }));
}

/** Change a product's quantity and record why (see ACTION_EFFECT). */
export async function recordAction(productId, { type, quantity = 0, note = '' }) {
  const problem = validateAction({ type, quantity });
  if (problem) throw new Error(problem);
  const units = ACTION_EFFECT[type] ? Number(quantity) : 0;
  if (isSqlServerActive()) {
    await sqlRequest('POST', `products/${productId}/actions`, { type, quantity: units, note });
    return;
  }
  if (useCloud()) {
    const { error } = await supabase.rpc('record_stock_action', { p_product: productId, p_type: type, p_quantity: units, p_note: note });
    if (error) throw cloudError(error, 'record the stock change');
    return;
  }
  const products = loadLocal();
  const p = products.find((x) => x.id === productId);
  if (!p) throw new Error('Product not found.');
  const left = quantityOf(p) + ACTION_EFFECT[type] * units;
  if (left < 0) throw new Error('There are not that many units in stock.');
  if (units) {
    Object.assign(p, { quantity: left, updatedAt: new Date().toISOString() });
    persistLocal(products);
  }
  const action = { id: newId(), productId, type, quantity: units, note, createdAt: new Date().toISOString() };
  localStorage.setItem(ACTIONS_KEY, JSON.stringify([action, ...localActions()].slice(0, 1000)));
}

// ---------------------------------------------------------------------------
// Scan history
// ---------------------------------------------------------------------------
const FIELD_FOR_TYPE = { mfg: 'mfgDate', exp: 'expiryDate', bb: 'bestBeforeDate' };

/**
 * What the app read vs what was saved, for the scans table.
 * @param analysis  { ocr, parsed } from analyzeImage (or the manual-entry stub)
 * @param saved     the values the user saved
 * @param source    'camera' | 'upload' | 'manual'
 */
export function buildScanRecord(analysis, saved, source) {
  const parsed = analysis?.parsed || { candidates: [], fields: {} };
  const ocr = analysis?.ocr || {};
  const byId = (id) => parsed.candidates.find((c) => c.id === id);
  const valueOf = (type) => {
    const c = parsed.fields?.[type] && byId(parsed.fields[type]);
    return c && c.selected !== null ? c.interpretations[c.selected].value : null;
  };
  const detected = { name: parsed.productNameGuess || null, mfgDate: null, expiryDate: null, bestBeforeDate: null };
  for (const [type, field] of Object.entries(FIELD_FOR_TYPE)) detected[field] = valueOf(type);
  if (!detected.mfgDate) detected.mfgDate = valueOf('pkd'); // packed-on fills the manufacturing field
  const final = { name: saved.name?.trim() || null, mfgDate: saved.mfgDate || null, expiryDate: saved.expiryDate || null, bestBeforeDate: saved.bestBeforeDate || null };
  const corrections = {};
  if (source !== 'manual') {
    for (const k of Object.keys(final)) if ((detected[k] || null) !== final[k]) corrections[k] = { detected: detected[k], saved: final[k] };
  }
  return {
    source,
    engine: ocr.mode || null,
    ocr_text: ocr.text || '',
    ocr_confidence: typeof ocr.confidence === 'number' ? ocr.confidence : null,
    detected,
    saved: final,
    corrections,
    candidates: parsed.candidates.map((c) => ({
      raw: c.raw,
      label: c.label,
      labelText: c.labelText,
      labelSource: c.labelSource,
      readings: c.interpretations.map((i) => i.value),
      selected: c.selected,
      confidence: c.confidence,
    })),
    warnings: parsed.warnings || [],
  };
}

// ---------------------------------------------------------------------------
// One-time import of the products saved in this browser
// ---------------------------------------------------------------------------
const importTarget = () => (isSqlServerActive() ? 'sqlserver' : cloudUserId);

function importedTo() {
  try {
    return JSON.parse(localStorage.getItem(IMPORTED_KEY) || '[]');
  } catch {
    return [];
  }
}

/** Products in this browser that have not been copied to SQL Server / the signed-in account yet. */
export function localProductsToImport() {
  if (!(isSqlServerActive() || useCloud()) || importedTo().includes(importTarget())) return [];
  return loadLocal();
}

/**
 * Copy this browser's products to SQL Server or the cloud account. Products already imported are skipped
 * (local_id is unique per user). The browser copy is kept as a backup. Returns the number copied.
 */
export async function importLocalProducts() {
  const local = loadLocal();
  if (isSqlServerActive()) {
    // One at a time: if one fails, trying again skips those already copied.
    for (const p of local) {
      await sqlRequest('POST', 'products', { ...clean(p), ocrText: p.ocrText || '', scanDate: p.scanDate, localId: String(p.id) });
    }
  } else if (local.length) {
    const rows = local.map((p) => ({
      ...toRow(p),
      ocr_text: p.ocrText || '',
      scan_date: p.scanDate || new Date().toISOString(),
      updated_at: p.updatedAt || null,
      local_id: String(p.id),
    }));
    const { error } = await supabase.from('products').upsert(rows, { onConflict: 'user_id,local_id', ignoreDuplicates: true });
    if (error) throw cloudError(error, 'import your products');
  }
  dismissImport();
  return local.length;
}

/** Do not offer the import again for this account in this browser. */
export function dismissImport() {
  try {
    localStorage.setItem(IMPORTED_KEY, JSON.stringify([...new Set([...importedTo(), importTarget()])]));
  } catch {
    /* only a convenience */
  }
}
