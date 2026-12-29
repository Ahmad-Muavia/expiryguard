import { useCallback, useEffect, useRef, useState } from 'react';
import CameraScanner from '../components/CameraScanner.jsx';
import DateConfirmation from '../components/DateConfirmation.jsx';
import ImageCropper from '../components/ImageCropper.jsx';
import { analyzeImage, ENGINE_LABELS, PRINT_TYPES } from '../services/scanPipeline.js';
import { rotate90, loadImageFile } from '../services/imageProcessing.js';
import { detectBarcode, detectBarcodeFromDataUrl, lookupBarcode, saveBarcode } from '../services/barcodeService.js';
import { startCamera, stopStream, grabFrame } from '../services/cameraService.js';
import { addProduct, buildScanRecord } from '../services/storageService.js';
import { getExpiryInfo, STATUS_LABELS, formatDaysRemaining } from '../utils/dateUtils.js';

const STEPS = ['Show product', 'Name it', 'Reading', 'Check & save', 'Saved'];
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
 * whole picture (dates + product name) → check & correct → saved.
 * The camera is unmounted outside the "camera" stage, which stops the webcam.
 */
export default function Scan({ products = [], onSaved, navigate }) {
  const [prefs, setPrefs] = useState(loadPrefs);
  const [stage, setStage] = useState('camera'); // camera | name | analyzing | review | saved
  const [image, setImage] = useState(null);
  const [analysis, setAnalysis] = useState(null); // { ocr, parsed }
  const [progress, setProgress] = useState({ status: '', progress: 0 });
  const [analyzeError, setAnalyzeError] = useState('');
  const [saved, setSaved] = useState(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [showRaw, setShowRaw] = useState(false);
  const [adjusting, setAdjusting] = useState(false);
  const [uploadError, setUploadError] = useState('');
  const [runId, setRunId] = useState(0);
  const [presetName, setPresetName] = useState('');
  const [nameFilter, setNameFilter] = useState('');
  const [barcodeProduct, setBarcodeProduct] = useState(null);
  const [barcodeManual, setBarcodeManual] = useState('');
  const [barcodeLooking, setBarcodeLooking] = useState(false);
  const [scanningBarcode, setScanningBarcode] = useState(false);
  const barcodeValueRef = useRef(null);
  const barcodeCamRef = useRef(null);
  const barcodeCamStream = useRef(null);
  const runRef = useRef(0);
  const sourceRef = useRef('camera'); // where the picture came from: camera | upload | manual

  useEffect(() => {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
    } catch {
      /* preferences are a convenience only */
    }
  }, [prefs]);

  const goToNameStep = (img, meta) => {
    setImage(img);
    const bp = meta?.barcode?.product || meta?.barcodeProduct || null;
    setBarcodeProduct(bp);
    barcodeValueRef.current = meta?.barcode?.rawValue || bp?.barcode || null;
    const autoName = bp?.name ? (bp.brand ? `${bp.name} · ${bp.brand}` : bp.name) : '';
    setPresetName(autoName);
    setNameFilter('');
    setStage('name');
  };

  const analyze = async (img, nameOverride) => {
    const id = ++runRef.current;
    setImage(img);
    setAnalysis(null);
    setAnalyzeError('');
    setAdjusting(false);
    setProgress({ status: 'Starting…', progress: 0 });
    setStage('analyzing');
    try {
      const knownNames = products.map((p) => p.name);
      const result = await analyzeImage(img, { printType: prefs.printType, knownNames }, setProgress);
      if (runRef.current !== id) return;
      if (nameOverride) {
        result.parsed = { ...result.parsed, productNameGuess: nameOverride };
      }
      setAnalysis(result);
      setRunId(id);
      setStage('review');
    } catch (err) {
      if (runRef.current !== id) return;
      console.error(err);
      setAnalyzeError(err.message || 'Reading the picture failed.');
    }
  };

  const lookupManualBarcode = async () => {
    const code = barcodeManual.trim();
    if (!code) return;
    setBarcodeLooking(true);
    try {
      const product = await lookupBarcode(code);
      barcodeValueRef.current = code;
      if (product?.name) {
        setBarcodeProduct(product);
        setPresetName(product.brand ? `${product.name} · ${product.brand}` : product.name);
      } else {
        setBarcodeProduct(null);
      }
    } catch {
      alert('Barcode lookup failed. Check your internet connection.');
    } finally {
      setBarcodeLooking(false);
    }
  };

  const stopBarcodeCamera = useCallback(() => {
    setScanningBarcode(false);
    stopStream(barcodeCamStream.current);
    barcodeCamStream.current = null;
    if (barcodeCamRef.current) barcodeCamRef.current.srcObject = null;
  }, []);

  const startBarcodeCamera = useCallback(async () => {
    setScanningBarcode(true);
    try {
      const stream = await startCamera();
      barcodeCamStream.current = stream;
      const video = barcodeCamRef.current;
      if (video) {
        video.srcObject = stream;
        await video.play().catch(() => {});
      }
      let stopped = false;
      const scan = async () => {
        while (!stopped) {
          const v = barcodeCamRef.current;
          if (!v || !v.videoWidth) { await new Promise(r => setTimeout(r, 200)); continue; }
          try {
            const canvas = grabFrame(v);
            const result = await detectBarcode(canvas);
            if (result && !stopped) {
              stopped = true;
              stopStream(barcodeCamStream.current);
              barcodeCamStream.current = null;
              if (barcodeCamRef.current) barcodeCamRef.current.srcObject = null;
              setScanningBarcode(false);
              setBarcodeLooking(true);
              barcodeValueRef.current = result.rawValue;
              const product = await lookupBarcode(result.rawValue).catch(() => null);
              setBarcodeLooking(false);
              if (product?.name) {
                setBarcodeProduct(product);
                setPresetName(product.brand ? `${product.name} · ${product.brand}` : product.name);
              } else {
                setBarcodeProduct(null);
                setBarcodeManual(result.rawValue);
              }
              return;
            }
          } catch { /* ignore frame errors */ }
          await new Promise(r => setTimeout(r, 150));
        }
      };
      scan();
      // Auto-stop cleanup
      const cleanup = () => { stopped = true; };
      barcodeCamStream.current._stopScan = cleanup;
    } catch (err) {
      setScanningBarcode(false);
      alert('Could not start camera: ' + err.message);
    }
  }, []);

  const backToCamera = () => {
    runRef.current++;
    stopBarcodeCamera();
    setImage(null);
    setAnalysis(null);
    setAnalyzeError('');
    setSaveError('');
    setAdjusting(false);
    setPresetName('');
    setBarcodeProduct(null);
    setBarcodeManual('');
    barcodeValueRef.current = null;
    setStage('camera');
  };

  const manualEntry = () => {
    runRef.current++;
    sourceRef.current = 'manual';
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
      sourceRef.current = 'upload';
      // Try barcode detection on the uploaded image
      let barcodeProduct = null;
      const bc = await detectBarcodeFromDataUrl(img).catch(() => null);
      if (bc) barcodeProduct = await lookupBarcode(bc.rawValue).catch(() => null);
      goToNameStep(img, { barcodeProduct });
    } catch (err) {
      setUploadError(err.message);
    }
  };

  const handleSave = async (values) => {
    setSaving(true);
    setSaveError('');
    try {
      const source = sourceRef.current;
      const record = await addProduct(values, {
        photo: image,
        scan: buildScanRecord(analysis, values, source),
      });
      // Save barcode→name so next scan of this product auto-fills
      if (barcodeValueRef.current && values.name) {
        saveBarcode(barcodeValueRef.current, values.name, barcodeProduct?.brand || '');
      }
      setSaved(record);
      onSaved();
      setStage('saved');
    } catch (err) {
      setSaveError(err.message);
    } finally {
      setSaving(false);
    }
  };

  const stepIndex = { camera: 0, name: 1, analyzing: 2, review: 3, saved: 4 }[stage];
  const pct = Math.round((progress.progress || 0) * 100);
  const uploadButton = (label) => (
    <label className="btn btn-secondary">
      {label}
      <input type="file" accept="image/*" onChange={handleUpload} hidden />
    </label>
  );

  return (
    <div className="scan-page">
      <h1>Scan Product</h1>
      <ol className="steps">
        {STEPS.map((s, i) => (
          <li key={s} className={i === stepIndex ? 'active' : i < stepIndex ? 'done' : ''}>
            <span>{i + 1}</span> {s}
          </li>
        ))}
      </ol>

      {stage === 'camera' && (
        <section className="card">
          <CameraScanner
            onCapture={(img, meta) => {
              sourceRef.current = 'camera';
              goToNameStep(img, meta);
            }}
            autoDetect={prefs.autoDetect}
            onAutoDetectChange={(v) => setPrefs((p) => ({ ...p, autoDetect: v }))}
          />
          <div className="upload-row">
            <span className="muted">or read a saved photo of the product:</span>
            {uploadButton('🖼️ Upload Image')}
            <button className="btn btn-link btn-sm" onClick={manualEntry}>Enter details manually</button>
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

      {stage === 'name' && (
        <section className="card name-step">
          {image && <img src={image} alt="Captured product" className="captured-img" />}
          {barcodeProduct && (
            <div className="barcode-found">
              {barcodeProduct.imageUrl && <img src={barcodeProduct.imageUrl} alt="" className="barcode-thumb" />}
              <div className="barcode-found-info">
                <span className="barcode-badge">Barcode matched</span>
                <strong>{barcodeProduct.name}</strong>
                {barcodeProduct.brand && <span className="muted">{barcodeProduct.brand}</span>}
                {barcodeProduct.quantity && <span className="muted">{barcodeProduct.quantity}</span>}
              </div>
            </div>
          )}
          {!barcodeProduct && (
            <div className="barcode-scan-section">
              {scanningBarcode ? (
                <div className="barcode-cam-wrap">
                  <video ref={barcodeCamRef} playsInline muted className="barcode-cam-video" />
                  <div className="barcode-cam-hint">Point camera at the barcode…</div>
                  <button className="btn btn-secondary btn-sm" onClick={stopBarcodeCamera}>Cancel</button>
                </div>
              ) : (
                <button className="btn btn-primary barcode-scan-btn" onClick={startBarcodeCamera} disabled={barcodeLooking}>
                  {barcodeLooking ? 'Looking up product…' : '📷 Scan Barcode'}
                </button>
              )}
              <div className="barcode-or"><span className="muted small">or enter barcode number:</span></div>
              <div className="barcode-manual-row">
                <input
                  type="text"
                  className="barcode-input"
                  value={barcodeManual}
                  placeholder="e.g. 8961002803001"
                  onChange={(e) => setBarcodeManual(e.target.value.replace(/[^0-9]/g, ''))}
                  onKeyDown={(e) => { if (e.key === 'Enter') lookupManualBarcode(); }}
                  maxLength={20}
                />
                <button className="btn btn-secondary btn-sm" onClick={lookupManualBarcode} disabled={!barcodeManual.trim() || barcodeLooking}>
                  {barcodeLooking ? 'Looking…' : 'Look up'}
                </button>
              </div>
            </div>
          )}
          <h3>{barcodeProduct?.name ? 'Confirm product name' : 'What product is this?'}</h3>
          <input
            type="text"
            className="name-input"
            value={presetName}
            placeholder="Type product name…"
            autoFocus
            maxLength={120}
            onChange={(e) => { setPresetName(e.target.value); setNameFilter(e.target.value); }}
            onKeyDown={(e) => { if (e.key === 'Enter' && presetName.trim()) analyze(image, presetName.trim()); }}
          />
          {products.length > 0 && (
            <div className="saved-names">
              <span className="muted small">Recent products:</span>
              <div className="name-chips">
                {products
                  .filter((p, i, arr) => arr.findIndex((q) => q.name === p.name) === i)
                  .filter((p) => !nameFilter || p.name.toLowerCase().includes(nameFilter.toLowerCase()))
                  .slice(0, 8)
                  .map((p) => (
                    <button
                      key={p.id || p.name}
                      type="button"
                      className={`chip ${presetName === p.name ? 'chip-active' : ''}`}
                      onClick={() => setPresetName(p.name)}
                    >
                      {p.name}
                    </button>
                  ))}
              </div>
            </div>
          )}
          <div className="actions left">
            <button className="btn btn-primary" disabled={!presetName.trim()} onClick={() => analyze(image, presetName.trim())}>
              Continue → Read dates
            </button>
            <button className="btn btn-link btn-sm" onClick={() => analyze(image)}>
              Skip — let OCR try
            </button>
          </div>
          <div className="actions left" style={{ marginTop: '0.5rem' }}>
            <button className="btn btn-secondary btn-sm" onClick={backToCamera}>← Back</button>
          </div>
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
                onApply={(cropped) => analyze(cropped, presetName || undefined)}
                onCancel={() => setAdjusting(false)}
                applyLabel="Read this part again"
                hint="If something was missed, drag a rectangle around the date code or product name and read it again."
              />
            ) : (
              <>
                {image && <img src={image} alt="Scanned product" className="captured-img" />}
                <div className="actions left">
                  <button className="btn btn-secondary btn-sm" onClick={backToCamera}>↺ Scan again</button>
                  {image && <button className="btn btn-secondary btn-sm" onClick={() => setAdjusting(true)}>✂ Crop & read again</button>}
                  {image && <button className="btn btn-secondary btn-sm" onClick={async () => analyze(await rotate90(image), presetName || undefined)}>⟳ Rotate & read again</button>}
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
            <DateConfirmation key={runId} parsed={analysis.parsed} ocr={analysis.ocr} onSave={handleSave} onCancel={backToCamera} saving={saving} />
          </div>
        </div>
      )}

      {stage === 'saved' && saved && (
        <section className="card success">
          <div className="success-icon">✓</div>
          <h2>Product saved</h2>
          <p>
            <strong>{saved.name}</strong> was saved{{ cloud: ' to your account', sqlserver: ' to SQL Server' }[saved.storage] || ''}.{' '}
            {(() => {
              const info = getExpiryInfo(saved.expiryDate || saved.bestBeforeDate);
              return `Status: ${STATUS_LABELS[info.status]}${info.daysRemaining !== null ? ` (${formatDaysRemaining(info.daysRemaining)})` : ''}.`;
            })()}
          </p>
          {saved.saveWarnings?.map((w) => (
            <div key={w} className="notice notice-warn">The product was saved, but: {w}</div>
          ))}
          <div className="actions center">
            <button className="btn btn-primary" onClick={backToCamera}>Scan next product</button>
            <button className="btn btn-secondary" onClick={() => navigate('products')}>View My Products</button>
          </div>
        </section>
      )}
    </div>
  );
}
