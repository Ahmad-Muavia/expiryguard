import { useCallback, useEffect, useRef, useState } from 'react';
import { startCamera, stopStream, listCameras, captureSharpestFrame, grabFrame } from '../services/cameraService.js';
import { grayFromImageData, warmUpModel } from '../services/dateCodeService.js';
import { startLiveReader } from '../services/scanPipeline.js';
import { createLiveDetector } from '../services/liveDetector.js';
import { detectBarcode, detectBarcodeFromDataUrl, lookupBarcode, barcodeSupported } from '../services/barcodeService.js';

const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const BARCODE_SIDE = 1280; // enough for barcodes, and quick

/** The canvas itself, or a copy with at most `side` pixels on the long side. */
function shrink(canvas, side) {
  const f = side / Math.max(canvas.width, canvas.height);
  if (f >= 1) return canvas;
  const small = document.createElement('canvas');
  small.width = Math.round(canvas.width * f);
  small.height = Math.round(canvas.height * f);
  small.getContext('2d', { willReadFrequently: true }).drawImage(canvas, 0, 0, small.width, small.height);
  return small;
}

const grayOf = (canvas) => grayFromImageData(canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, canvas.width, canvas.height));

/**
 * Live webcam view.
 * Auto-detect (default): every camera frame is read by the trained model in the background;
 * text it finds is outlined, dates in green. As soon as a date is confirmed by two consecutive
 * reads, the frame is handed over (onCapture) and the app moves on to the review page.
 * "Capture now" takes the sharpest of several frames immediately.
 * The stream stops when this component unmounts.
 */
export default function CameraScanner({ onLookup = lookupBarcode, onCapture, autoDetect = true, onAutoDetectChange }) {
  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const doneRef = useRef(false);
  const [cameras, setCameras] = useState([]);
  const [deviceId, setDeviceId] = useState('');
  const [state, setState] = useState('starting'); // starting | live | error
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [aspect, setAspect] = useState(16 / 9);
  const [capturing, setCapturing] = useState(false);
  const [live, setLive] = useState({ state: 'loading', message: 'Loading the date-code model…' });
  const [overlay, setOverlay] = useState(null); // { w, h, boxes: [{ x0, y0, x1, y1, date }] }
  const [barcodeInfo, setBarcodeInfo] = useState(null); // { rawValue, product: { name, brand, ... } | null }
  const lookupRef = useRef(onLookup);
  lookupRef.current = onLookup;
  const barcodeRef = useRef(null); // persists found barcode across frames
  const [hasBarcodeApi, setHasBarcodeApi] = useState(true);

  useEffect(() => {
    warmUpModel().catch(() => {});
    barcodeSupported().then((ok) => setHasBarcodeApi(ok));
  }, []);

  useEffect(() => {
    let cancelled = false;
    setState('starting');
    setError('');

    (async () => {
      try {
        const stream = await startCamera(deviceId || undefined);
        if (cancelled) {
          stopStream(stream);
          return;
        }
        streamRef.current = stream;
        const video = videoRef.current;
        if (video) {
          video.srcObject = stream;
          await video.play().catch(() => {});
          if (video.videoWidth && video.videoHeight) setAspect(video.videoWidth / video.videoHeight);
        }
        setState('live');
        // Device labels are available only after permission is granted
        const cams = await listCameras().catch(() => []);
        if (!cancelled) {
          setCameras(cams);
          const activeId = stream.getVideoTracks()[0]?.getSettings?.().deviceId;
          if (!deviceId && activeId) setDeviceId(activeId);
        }
      } catch (err) {
        if (!cancelled) {
          setError(err.message || 'Could not start the camera.');
          setState('error');
        }
      }
    })();

    return () => {
      cancelled = true;
      stopStream(streamRef.current);
      streamRef.current = null;
      if (videoRef.current) videoRef.current.srcObject = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deviceId, attempt]);

  const finish = useCallback(
    (dataUrl, meta) => {
      if (doneRef.current) return;
      doneRef.current = true;
      onCapture(dataUrl, meta);
    },
    [onCapture]
  );

  // Live auto-detect loop: one frame at a time, as fast as the model reads them.
  useEffect(() => {
    if (state !== 'live' || !autoDetect) {
      setOverlay(null);
      return undefined;
    }
    let stop = false;
    barcodeRef.current = null;
    setBarcodeInfo(null);
    const detector = createLiveDetector();
    const readFrame = startLiveReader();
    let shown = null; // the reading on screen, and the picture it was made from
    let picture = null;
    let searching = false; // for a barcode
    let codeBox = null; // where it was seen, and in which picture

    // Runs beside the date reading and never holds it up.
    const lookForBarcode = async (canvas) => {
      searching = true;
      const small = shrink(canvas, BARCODE_SIDE);
      const found = await detectBarcode(small).catch(() => null);
      searching = false;
      if (!found || stop) return;
      barcodeRef.current = found;
      setBarcodeInfo({ rawValue: found.rawValue, product: null, looking: true });
      if (found.boundingBox) {
        const { x, y, width, height } = found.boundingBox;
        const f = canvas.width / small.width;
        codeBox = { canvas, x0: f * x, y0: f * y, x1: f * (x + width), y1: f * (y + height), barcode: true };
      }
      const product = await lookupRef.current(found.rawValue);
      if (stop) return;
      barcodeRef.current = { ...found, product };
      setBarcodeInfo({ rawValue: found.rawValue, product, looking: false });
    };

    (async () => {
      try {
        await warmUpModel();
      } catch (err) {
        setLive({ state: 'error', message: `The date-code model could not load: ${err.message}` });
        return;
      }
      setLive({ state: 'searching', message: 'Looking for a date… show the product to the camera.' });
      while (!stop) {
        const video = videoRef.current;
        if (!video || !video.videoWidth || document.hidden) {
          await pause(300);
          continue;
        }
        let canvas;
        try {
          canvas = grabFrame(video);
        } catch {
          await pause(200);
          continue;
        }
        if (!barcodeRef.current && !searching) lookForBarcode(canvas);
        const res = await readFrame(grayOf(canvas)).catch((err) => {
          console.error('Live scan failed', err);
          return null;
        });
        if (stop) break;

        if (!res) {
          setLive({ state: 'error', message: 'Live scan failed. You can still use “Capture now”.' });
          await pause(1500);
          continue;
        }

        if (res.result !== shown) picture = canvas;
        shown = res.result;
        const squash = (s) => (s || '').replace(/\s+/g, '');
        const dateLines = new Set(res.parsed.candidates.map((c) => squash(c.lineText)));
        const lines = [...res.result.lines, ...(res.result.zoom?.lines || [])];
        const boxes = lines.map((l) => ({ ...l.bbox, date: dateLines.has(squash(l.text)) }));
        if (codeBox?.canvas === canvas) boxes.push(codeBox);
        setOverlay({ w: canvas.width, h: canvas.height, boxes });

        const verdict = detector.push(res.parsed, res.again);
        setLive(verdict);
        if (verdict.state === 'ready') {
          finish(picture.toDataURL('image/jpeg', 0.95), {
            source: 'auto',
            live: res.result,
            barcode: barcodeRef.current || null,
          });
          break;
        }
        await pause(60);
      }
    })();
    return () => {
      stop = true;
    };
  }, [state, autoDetect, finish]);

  const handleCapture = useCallback(async () => {
    setCapturing(true);
    setError('');
    try {
      const dataUrl = await captureSharpestFrame(videoRef.current, null);
      // If auto-detect didn't find a barcode, try on the captured frame
      const bc = barcodeRef.current || (await detectBarcodeFromDataUrl(dataUrl).catch(() => null));
      finish(dataUrl, { source: 'manual', barcode: bc });
    } catch (err) {
      setError(err.message);
      setCapturing(false);
    }
  }, [finish]);

  const liveClass = { ready: 'ok', waiting: 'ok', checking: 'warn', error: 'error' }[live.state] || 'info';

  return (
    <div className="camera">
      <div className="camera-view">
        <div className={`camera-stage ${state === 'live' ? '' : 'hidden'}`} style={{ aspectRatio: aspect, '--ar': aspect }}>
          <video
            ref={videoRef}
            playsInline
            muted
            onLoadedMetadata={(e) => e.target.videoWidth && setAspect(e.target.videoWidth / e.target.videoHeight)}
          />
          {overlay && (
            <svg className="camera-overlay" viewBox={`0 0 ${overlay.w} ${overlay.h}`} preserveAspectRatio="none" aria-hidden="true">
              {overlay.boxes.map((b, i) => (
                <rect key={i} x={b.x0} y={b.y0} width={b.x1 - b.x0} height={b.y1 - b.y0} className={b.barcode ? 'box-barcode' : b.date ? 'box-date' : 'box-text'} />
              ))}
            </svg>
          )}
          {state === 'live' && autoDetect && (
            <div className={`live-status live-${liveClass}`} role="status" aria-live="polite">
              {live.state !== 'ready' && live.state !== 'error' && <span className="live-dot" />}
              {live.message}
            </div>
          )}
        </div>
        {state === 'starting' && (
          <div className="camera-placeholder">
            <div className="spinner" />
            <p>Starting camera… If your browser asks for permission, choose “Allow”.</p>
          </div>
        )}
        {state === 'error' && (
          <div className="camera-placeholder camera-error">
            <p className="error-title">Camera unavailable</p>
            <p>{error}</p>
            <button className="btn btn-primary" onClick={() => setAttempt((a) => a + 1)}>
              Try again
            </button>
          </div>
        )}
      </div>

      {state === 'live' && error && <div className="notice notice-error">{error}</div>}

      {barcodeInfo && (
        <div className="barcode-status">
          <span className="barcode-badge">Barcode</span>
          <span className="barcode-value">{barcodeInfo.rawValue}</span>
          {barcodeInfo.looking && <span className="muted">Looking up product…</span>}
          {barcodeInfo.product?.name && <span className="barcode-name">{barcodeInfo.product.name}{barcodeInfo.product.brand ? ` · ${barcodeInfo.product.brand}` : ''}</span>}
          {barcodeInfo.product === null && !barcodeInfo.looking && <span className="muted">New barcode</span>}
        </div>
      )}

      <div className="camera-controls">
        {cameras.length > 1 && (
          <label className="inline-field">
            Camera:&nbsp;
            <select value={deviceId} onChange={(e) => setDeviceId(e.target.value)}>
              {cameras.map((c) => (
                <option key={c.deviceId} value={c.deviceId}>
                  {c.label}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="checkbox">
          <input type="checkbox" checked={autoDetect} onChange={(e) => onAutoDetectChange?.(e.target.checked)} />
          Auto-detect the date (continue automatically)
        </label>
        <button className={`btn btn-lg ${autoDetect ? 'btn-secondary' : 'btn-primary'}`} onClick={handleCapture} disabled={state !== 'live' || capturing}>
          {capturing ? 'Capturing…' : 'Capture now'}
        </button>
      </div>
      <p className="hint center">
        {hasBarcodeApi
          ? 'Show the barcode to identify the product, then flip to show the date code. Both are detected automatically. Turn the product slowly until outlined in green.'
          : 'Hold the whole product in view, with the side that has the date code facing the camera. Turn the product slowly until the date is outlined in green. Use even light without glare.'}
      </p>
    </div>
  );
}
