import { useCallback, useEffect, useRef, useState } from 'react';
import { detectBarcode } from '../services/barcodeService.js';
import { startCamera, stopStream, grabFrame } from '../services/cameraService.js';

/**
 * Barcode number with "Look up" and a camera scanner, for when the barcode is on another side of
 * the pack than the date. onLookup(code) finds the product; it returns true if one was found.
 * children: shown under the message
 */
export default function BarcodePicker({ value, onChange, onLookup, error, initialMessage = '', children }) {
  const [scanning, setScanning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null); // null: nothing done here yet
  const videoRef = useRef(null);

  const lookup = useCallback(async (code) => {
    if (!code) return;
    setBusy(true);
    setMessage('');
    const found = await onLookup(code);
    setBusy(false);
    setMessage(found ? 'Product found. Name filled in.' : 'New barcode. Type the name once; it is remembered for next time.');
  }, [onLookup]);
  const lookupRef = useRef(lookup);
  lookupRef.current = lookup;

  useEffect(() => {
    if (!scanning) return undefined;
    let stopped = false;
    let stream = null;
    (async () => {
      try {
        stream = await startCamera();
        if (stopped) return stopStream(stream);
        const video = videoRef.current;
        video.srcObject = stream;
        await video.play().catch(() => {});
        while (!stopped) {
          if (video.videoWidth) {
            const hit = await detectBarcode(grabFrame(video));
            if (hit && !stopped) {
              onChange(hit.rawValue);
              setScanning(false);
              lookupRef.current(hit.rawValue);
              return undefined;
            }
          }
          await new Promise((r) => setTimeout(r, 150));
        }
      } catch (err) {
        if (!stopped) {
          setMessage(`Could not start the camera: ${err.message}`);
          setScanning(false);
        }
      }
      return undefined;
    })();
    return () => {
      stopped = true;
      stopStream(stream);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scanning]);

  return (
    <div className={`field ${error ? 'field-error' : ''}`}>
      <label htmlFor="pf-barcode">Barcode <span className="muted">(optional)</span></label>
      {scanning && (
        <div className="barcode-cam-wrap">
          <video ref={videoRef} playsInline muted className="barcode-cam-video" />
          <div className="barcode-cam-hint">Point the camera at the barcode</div>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => setScanning(false)}>Cancel</button>
        </div>
      )}
      <div className="barcode-manual-row">
        <input
          id="pf-barcode" type="text" value={value} maxLength={32} placeholder="e.g. 8961002803001"
          onChange={(e) => onChange(e.target.value.trim())}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              lookup(value);
            }
          }}
        />
        <button type="button" className="btn btn-secondary btn-sm" disabled={!value || busy} onClick={() => lookup(value)}>{busy ? 'Looking…' : 'Look up'}</button>
        <button type="button" className="btn btn-secondary btn-sm" disabled={scanning || busy} onClick={() => setScanning(true)}>Scan barcode</button>
      </div>
      {(message ?? initialMessage) && <div className="hint" role="status">{message ?? initialMessage}</div>}
      {children}
      {error && <div className="error-text">{error}</div>}
    </div>
  );
}
