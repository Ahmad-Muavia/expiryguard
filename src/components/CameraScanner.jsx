import { useCallback, useEffect, useRef, useState } from 'react';
import { startCamera, stopStream, listCameras, captureSharpestFrame, grabFrame } from '../services/cameraService.js';
import { grayFromImageData, warmUpModel } from '../services/dateCodeService.js';
import { scanFrame } from '../services/scanPipeline.js';
import { createLiveDetector } from '../services/liveDetector.js';

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Live webcam view.
 * Auto-detect (default): every camera frame is read by the trained model in the background;
 * text it finds is outlined, dates in green. As soon as a date is confirmed by two consecutive
 * reads, the frame is handed over (onCapture) and the app moves on to the review page.
 * "Capture now" takes the sharpest of several frames immediately.
 * The stream stops when this component unmounts.
 */
export default function CameraScanner({ onCapture, autoDetect = true, onAutoDetectChange }) {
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

  useEffect(() => {
    warmUpModel().catch(() => {}); // load the model while the camera starts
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
    const detector = createLiveDetector();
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
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        const frame = grayFromImageData(ctx.getImageData(0, 0, canvas.width, canvas.height));
        let res;
        try {
          res = await scanFrame(frame);
        } catch (err) {
          console.error('Live scan failed', err);
          setLive({ state: 'error', message: `Live scan failed: ${err.message}. You can still use “Capture now”.` });
          await pause(1500);
          continue;
        }
        if (stop) break;
        const squash = (s) => (s || '').replace(/\s+/g, '');
        const dateLines = new Set(res.parsed.candidates.map((c) => squash(c.lineText)));
        setOverlay({
          w: canvas.width,
          h: canvas.height,
          boxes: res.result.lines.map((l) => ({ ...l.bbox, date: dateLines.has(squash(l.text)) })),
        });
        const verdict = detector.push(res.parsed);
        setLive(verdict);
        if (verdict.state === 'ready') {
          finish(canvas.toDataURL('image/jpeg', 0.95), { source: 'auto', live: res });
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
      finish(await captureSharpestFrame(videoRef.current, null), { source: 'manual' });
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
                <rect key={i} x={b.x0} y={b.y0} width={b.x1 - b.x0} height={b.y1 - b.y0} className={b.date ? 'box-date' : 'box-text'} />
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
          {capturing ? 'Capturing…' : '📸 Capture now'}
        </button>
      </div>
      <p className="hint center">
        Hold the whole product in view, with the side that has the date code facing the camera; the product name and the date are
        read from the same picture. Turn the product slowly until the date is outlined in green. Use even light without glare.
      </p>
    </div>
  );
}
