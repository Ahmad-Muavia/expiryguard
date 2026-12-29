import { useCallback, useEffect, useRef, useState } from 'react';
import CameraScanner from '../components/CameraScanner.jsx';
import DateConfirmation from '../components/DateConfirmation.jsx';
import ImageCropper from '../components/ImageCropper.jsx';
import { analyzeImage, ENGINE_LABELS, PRINT_TYPES } from '../services/scanPipeline.js';
import { warmUpModel } from '../services/dateCodeService.js';
import { warmUpOcr } from '../services/ocrService.js';
import { rotate90, loadImageFile } from '../services/imageProcessing.js';
import { detectBarcodeFromDataUrl, lookupBarcode, saveBarcode, warmUpBarcode } from '../services/barcodeService.js';
import { findInCatalogue } from '../services/catalogue.js';
import { receiveStock, undoReceipt } from '../services/stockService.js';

const STEPS = ['Show product', 'Reading', 'Check & save'];
const LOOKUP_MS = 4000;
const PREFS_KEY = 'expiryguard.scanPrefs.v1';

function loadPrefs() {
  try {
    return { autoDetect: true, printType: 'auto', ...JSON.parse(localStorage.getItem(PREFS_KEY) || '{}') };
  } catch {
    return { autoDetect: true, printType: 'auto' };
  }
}

/**
 * Scan flow: live camera (auto-detects the date) or uploaded photo → automatic reading of the
 * whole picture (dates + product name) → check & correct → saved, and straight back to the camera.
 * The camera is unmounted outside the "camera" stage, which stops the webcam.
 *
 * The platform uses the same page with its own parts:
 *   identifyCode(code)  finds a product by barcode (default: the saved products, then the internet)
 *   receive(values)     saves; returns { record: { id }, message, undo }
 *   Review              the form of the last step
 *   barcodeFirst        a typed or scanned barcode keeps the product, then the camera reads the date
 */
export default function Scan({ products = [], onSaved, navigate, title = 'Scan Product', identifyCode, receive = receiveStock, Review = DateConfirmation, barcodeFirst = false, showSaved }) {
  const [prefs, setPrefs] = useState(loadPrefs);
  const [stage, setStage] = useState('camera'); // camera | analyzing | review
  const [image, setImage] = useState(null);
  const [analysis, setAnalysis] = useState(null); // { ocr, parsed, pending: the name is still being read }
  const [progress, setProgress] = useState({ status: '', progress: 0 });
  const [analyzeError, setAnalyzeError] = useState('');
  const [saved, setSaved] = useState(null); // the last delivery: { id, at, units, message, undo }
  const [undoing, setUndoing] = useState(false);
  const [typedCode, setTypedCode] = useState('');
  const [first, setFirst] = useState(null); // { code, product } entered before the date is read
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [saveFields, setSaveFields] = useState({}); // messages for single fields, from the server
  const [showRaw, setShowRaw] = useState(false);
  const [adjusting, setAdjusting] = useState(false);
  const [uploadError, setUploadError] = useState('');
  const [runId, setRunId] = useState(0);
  const [barcode, setBarcode] = useState({ code: '', product: null });
  const runRef = useRef(0);

  useEffect(() => {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
    } catch {
      /* preferences are a convenience only */
    }
  }, [prefs]);

  // Load the engines while the camera starts, so the first picture need not wait for them.
  useEffect(() => {
    warmUpModel().catch(() => {}).then(warmUpBarcode).catch(() => {}).then(warmUpOcr).catch(() => {});
  }, []);

  const lookup = useCallback(
    async (code) => {
      if (identifyCode) return identifyCode(code);
      const own = findInCatalogue(products, code);
      if (own) return own;
      const p = await lookupBarcode(code).catch(() => null);
      return p?.name ? { ...p, name: (p.brand ? `${p.name} · ${p.brand}` : p.name).slice(0, 120) } : null;
    },
    [products, identifyCode]
  );

  // Online barcode lookups run while the picture is read and may not hold it up for long.
  const identify = async (img, seen) => {
    const code = seen || (await detectBarcodeFromDataUrl(img).catch(() => null))?.rawValue || '';
    if (!code) return { code, product: null };
    const product = await Promise.race([lookup(code), new Promise((r) => setTimeout(() => r(null), LOOKUP_MS))]);
    return { code, product };
  };

  /** known: { code, product } if the barcode was seen before; live: what the camera already read in img */
  const analyze = async (img, known, live) => {
    const id = ++runRef.current;
    setImage(img);
    setAnalysis(null);
    setAnalyzeError('');
    setAdjusting(false);
    setProgress({ status: 'Starting…', progress: 0 });
    setStage('analyzing');
    let shown = false;
    try {
      const knownNames = products.map((p) => p.name);
      // As soon as the dates are certain they are shown; the name and the product follow.
      const show = (result, found, pending) => {
        if (runRef.current !== id) return;
        shown = true;
        setBarcode(found);
        setAnalysis({ ...result, pending });
        setRunId(id);
        setStage('review');
      };
      const seen = { code: known?.code || '', product: known?.product || null };
      let found = seen.product ? seen : null;
      const identified = found || identify(img, seen.code).then((r) => (found = r));
      const result = await analyzeImage(img, { printType: prefs.printType, knownNames, live, onDates: (r) => show(r, seen, true) }, setProgress);
      if (!found) show(result, seen, true); // an online lookup may take seconds
      show(result, await identified, false);
    } catch (err) {
      if (runRef.current !== id) return;
      console.error(err);
      if (shown) {
        setAnalysis((a) => a && { ...a, pending: false }); // the dates are there; the name is typed
        return;
      }
      setAnalyzeError(err.message || 'Reading the picture failed.');
    }
  };

  const backToCamera = () => {
    runRef.current++;
    setImage(null);
    setAnalysis(null);
    setAnalyzeError('');
    setSaveError('');
    setAdjusting(false);
    setBarcode({ code: '', product: null });
    setFirst(null);
    setStage('camera');
  };

  /** A typed barcode, or one from a handheld scanner (it types the number and presses Enter). */
  const enterCode = async (e) => {
    e.preventDefault();
    const code = typedCode.trim();
    if (!code) return;
    setTypedCode('');
    const run = runRef.current;
    const product = await Promise.race([lookup(code), new Promise((r) => setTimeout(() => r(null), LOOKUP_MS))]);
    if (runRef.current !== run) return; // a scan started in the meantime
    if (barcodeFirst) {
      setFirst({ code, product });
      return;
    }
    setBarcode({ code, product });
    manualEntry();
  };

  const undo = async () => {
    setUndoing(true);
    try {
      await undoReceipt(saved.undo);
      setSaved({ message: `Undone: ${saved.message}` });
    } catch (err) {
      setSaved({ ...saved, undo: null, error: err.message });
    } finally {
      setUndoing(false);
      onSaved();
    }
  };

  const manualEntry = () => {
    runRef.current++;
    setAnalysis({
      ocr: { text: '', confidence: null, lines: [] },
      parsed: { candidates: [], fields: {}, productNameGuess: '', productNameSuggestions: [], warnings: ['Reading was skipped. Enter the product details manually.'] },
    });
    setRunId(runRef.current);
    setStage('review');
  };

  const handleUpload = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = ''; // allow choosing the same file again
    if (!file) return;
    setUploadError('');
    try {
      const img = await loadImageFile(file);
      analyze(img, first);
    } catch (err) {
      setUploadError(err.message);
    }
  };

  const handleSave = async (values) => {
    setSaving(true);
    setSaveError('');
    setSaveFields({});
    try {
      const { record, message, undo: undoInfo } = await receive(values, image);
      // Remembered in this browser too, in case the product is deleted later
      if (values.barcode) saveBarcode(values.barcode, values.name, '');
      setSaved({ id: record.id, at: Date.now(), units: Number(values.quantity), message, undo: undoInfo });
      await onSaved();
      backToCamera();
    } catch (err) {
      setSaveError(err.message);
      setSaveFields(err.fields || {});
    } finally {
      setSaving(false);
    }
  };

  const stepIndex = { camera: 0, analyzing: 1, review: 2 }[stage];
  const pct = Math.round((progress.progress || 0) * 100);
  const uploadButton = (label) => (
    <label className="btn btn-secondary">
      {label}
      <input type="file" accept="image/*" onChange={handleUpload} hidden />
    </label>
  );

  return (
    <div className="scan-page">
      <h1>{title}</h1>
      <ol className="steps">
        {STEPS.map((s, i) => (
          <li key={s} className={i === stepIndex ? 'active' : i < stepIndex ? 'done' : ''}>
            <span>{i + 1}</span> {s}
          </li>
        ))}
      </ol>

      {stage === 'camera' && saved && (
        <div className={`notice ${saved.error ? 'notice-error' : 'notice-ok'} saved-note`} role="status">
          <span>{saved.message}{saved.error && ` ${saved.error}`}</span>
          {saved.undo && <button className="btn btn-secondary btn-sm" disabled={undoing} onClick={undo}>{undoing ? 'Undoing…' : 'Undo'}</button>}
          {showSaved ? showSaved(saved) : <button className="btn btn-link btn-sm" onClick={() => navigate('products')}>View products</button>}
        </div>
      )}

      {stage === 'camera' && (
        <section className="card">
          {barcodeFirst && (
            <form className="code-first" onSubmit={enterCode}>
              <label htmlFor="scan-code">Barcode</label>
              <input id="scan-code" type="text" autoFocus value={typedCode} maxLength={32} placeholder="Scan with a handheld scanner, type it, or show it to the camera" onChange={(e) => setTypedCode(e.target.value)} />
              <button className="btn btn-secondary" disabled={!typedCode.trim()}>Find product</button>
            </form>
          )}
          {first && (
            <div className={`notice ${first.product ? 'notice-ok' : 'notice-warn'} saved-note`} role="status">
              <span><strong>{first.product?.name || `New barcode ${first.code}`}</strong> {first.product ? 'found.' : 'is not registered yet.'} Now show the expiry date to the camera.</span>
              <button className="btn btn-secondary btn-sm" onClick={() => { setBarcode(first); manualEntry(); }}>Type the date instead</button>
              <button className="btn btn-link btn-sm" onClick={() => setFirst(null)}>Clear</button>
            </div>
          )}
          <CameraScanner
            onCapture={(img, meta) => {
              analyze(img, first || { code: meta?.barcode?.rawValue || '', product: meta?.barcode?.product || null }, meta?.live);
            }}
            onLookup={lookup}
            autoDetect={prefs.autoDetect}
            onAutoDetectChange={(v) => setPrefs((p) => ({ ...p, autoDetect: v }))}
          />
          <div className="upload-row">
            <span className="muted">or read a saved photo of the product:</span>
            {uploadButton('Upload Image')}
            {!barcodeFirst && <form className="code-entry" onSubmit={enterCode}>
              <input type="text" value={typedCode} maxLength={32} placeholder="Barcode or handheld scanner" aria-label="Barcode, typed or from a handheld scanner" onChange={(e) => setTypedCode(e.target.value)} />
              <button className="btn btn-secondary" disabled={!typedCode.trim()}>Find</button>
            </form>}
            <button className="btn btn-link btn-sm" onClick={() => { if (first) setBarcode(first); manualEntry(); }}>Enter details manually</button>
          </div>
          {uploadError && <div className="notice notice-error">{uploadError}</div>}
          <details className="scan-settings">
            <summary>Reading settings</summary>
            <label className="inline-field">
              Text recognition:&nbsp;
              <select value={prefs.printType} onChange={(e) => setPrefs((p) => ({ ...p, printType: e.target.value }))}>
                {Object.entries(PRINT_TYPES).map(([k, label]) => (
                  <option key={k} value={k}>{label}</option>
                ))}
              </select>
            </label>
            <p className="hint">
              Auto reads the date codes with the trained model and the product name with both engines. Live auto-detect always
              uses the trained model.
            </p>
          </details>
        </section>
      )}

      {stage === 'analyzing' && (
        <section className="card analyzing">
          {image && <img src={image} alt="Product being read" className="captured-img" />}
          {!analyzeError ? (
            <div className="progress-box" role="status" aria-live="polite">
              <div className="progress-label">
                <span>Reading the product name and dates… {progress.status && <span className="muted">({progress.status})</span>}</span>
                <span>{pct}%</span>
              </div>
              <div className="progress">
                <div className="progress-bar" style={{ width: `${pct}%` }} />
              </div>
            </div>
          ) : (
            <div className="notice notice-error">
              <strong>Reading failed:</strong> {analyzeError}
              <div className="actions left">
                <button className="btn btn-secondary btn-sm" onClick={() => analyze(image)}>Try again</button>
                <button className="btn btn-link btn-sm" onClick={manualEntry}>Enter details manually instead</button>
              </div>
            </div>
          )}
          <div className="actions left">
            <button className="btn btn-secondary" onClick={backToCamera}>Cancel</button>
          </div>
        </section>
      )}

      {stage === 'review' && analysis && (
        <div className="review-layout">
          <aside className="card review-side">
            {adjusting ? (
              <ImageCropper
                image={image}
                onApply={(cropped) => analyze(cropped, barcode)}
                onCancel={() => setAdjusting(false)}
                applyLabel="Read this part again"
                hint="If something was missed, drag a rectangle around the date code or product name and read it again."
              />
            ) : (
              <>
                {image && <img src={image} alt="Scanned product" className="captured-img" />}
                <div className="actions left">
                  <button className="btn btn-secondary btn-sm" onClick={backToCamera}>↺ Scan again</button>
                  {image && <button className="btn btn-secondary btn-sm" onClick={() => setAdjusting(true)}>Crop & read again</button>}
                  {image && <button className="btn btn-secondary btn-sm" onClick={async () => analyze(await rotate90(image), barcode)}>⟳ Rotate & read again</button>}
                </div>
              </>
            )}
            <div className="raw-head">
              <h4>
                Text read from the picture{' '}
                {analysis.ocr?.confidence != null && (
                  <span className="muted small">
                    ({ENGINE_LABELS[analysis.ocr.mode] ? `${ENGINE_LABELS[analysis.ocr.mode]}, ` : ''}confidence {Math.round(analysis.ocr.confidence)}%)
                  </span>
                )}
              </h4>
              <button className="btn btn-link btn-sm" onClick={() => setShowRaw((s) => !s)}>{showRaw ? 'Hide' : 'Show'}</button>
            </div>
            {showRaw && <pre className="ocr-text">{analysis.ocr?.text || '(no text recognized)'}</pre>}
            {showRaw && analysis.ocr?.alternative && (
              <details className="alt-ocr">
                <summary className="muted small">Also read by {ENGINE_LABELS[analysis.ocr.alternative.mode]}</summary>
                <pre className="ocr-text">{analysis.ocr.alternative.text || '(no text recognized)'}</pre>
              </details>
            )}
          </aside>
          <div className="review-main">
            {saveError && <div className="notice notice-error">{saveError}</div>}
            <Review key={runId} parsed={analysis.parsed} ocr={analysis.ocr} pending={!!analysis.pending} onSave={handleSave} onCancel={backToCamera} saving={saving} barcode={barcode.code} found={barcode.product} onLookup={lookup} products={products} lastSaved={saved?.units ? saved : null} image={image} errors={saveFields} />
          </div>
        </div>
      )}
    </div>
  );
}
