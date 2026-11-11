// Webcam access via the MediaDevices API. No React code in here.

export function cameraSupported() {
  return typeof navigator !== 'undefined' && !!navigator.mediaDevices && !!navigator.mediaDevices.getUserMedia;
}

/** Start a camera stream. Pass a deviceId to use a specific camera. */
export async function startCamera(deviceId) {
  if (!window.isSecureContext) {
    throw new CameraError(
      'insecure',
      'Camera access needs a secure page. Open the app at http://localhost:5173 (not an IP address), or use HTTPS.'
    );
  }
  if (!cameraSupported()) {
    throw new CameraError('unsupported', 'This browser does not support camera access. Please use a recent Chrome, Edge or Firefox.');
  }
  const video = {
    width: { ideal: 1920 },
    height: { ideal: 1080 },
    ...(deviceId ? { deviceId: { exact: deviceId } } : { facingMode: 'environment' }),
  };
  try {
    return await navigator.mediaDevices.getUserMedia({ video, audio: false });
  } catch (err) {
    // Retry with minimal constraints if the camera can't do the requested resolution
    if (err && (err.name === 'OverconstrainedError' || err.name === 'ConstraintNotSatisfiedError')) {
      try {
        return await navigator.mediaDevices.getUserMedia({
          video: deviceId ? { deviceId: { exact: deviceId } } : true,
          audio: false,
        });
      } catch (err2) {
        throw toCameraError(err2);
      }
    }
    throw toCameraError(err);
  }
}

export function stopStream(stream) {
  if (!stream) return;
  stream.getTracks().forEach((t) => t.stop());
}

/** List video input devices. Labels are only available after permission is granted. */
export async function listCameras() {
  if (!cameraSupported() || !navigator.mediaDevices.enumerateDevices) return [];
  const devices = await navigator.mediaDevices.enumerateDevices();
  return devices
    .filter((d) => d.kind === 'videoinput')
    .map((d, i) => ({ deviceId: d.deviceId, label: d.label || `Camera ${i + 1}` }));
}

/**
 * Draw the current video frame to a canvas.
 * crop (optional): region in 0–1 video coordinates { x, y, w, h }.
 * Returns the canvas.
 */
export function grabFrame(videoEl, crop) {
  const vw = videoEl.videoWidth;
  const vh = videoEl.videoHeight;
  if (!vw || !vh) throw new Error('The camera is not ready yet. Wait a moment and try again.');
  const c = crop || { x: 0, y: 0, w: 1, h: 1 };
  const sx = Math.round(c.x * vw);
  const sy = Math.round(c.y * vh);
  const sw = Math.round(c.w * vw);
  const sh = Math.round(c.h * vh);
  const canvas = document.createElement('canvas');
  canvas.width = sw;
  canvas.height = sh;
  canvas.getContext('2d', { willReadFrequently: true }).drawImage(videoEl, sx, sy, sw, sh, 0, 0, sw, sh);
  return canvas;
}

/** Sharpness score: variance of the Laplacian on a downsampled grayscale copy. */
export function sharpness(canvas) {
  const scale = Math.min(1, 400 / canvas.width);
  const w = Math.max(3, Math.round(canvas.width * scale));
  const h = Math.max(3, Math.round(canvas.height * scale));
  const small = document.createElement('canvas');
  small.width = w;
  small.height = h;
  const ctx = small.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(canvas, 0, 0, w, h);
  const d = ctx.getImageData(0, 0, w, h).data;
  const g = new Float32Array(w * h);
  for (let i = 0, j = 0; i < d.length; i += 4, j++) g[j] = d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114;
  let sum = 0;
  let sumSq = 0;
  let n = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const lap = 4 * g[i] - g[i - 1] - g[i + 1] - g[i - w] - g[i + w];
      sum += lap;
      sumSq += lap * lap;
      n++;
    }
  }
  const mean = sum / n;
  return sumSq / n - mean * mean;
}

/** Capture one frame and return a PNG data URL. */
export function captureFrame(videoEl, crop) {
  return grabFrame(videoEl, crop).toDataURL('image/png');
}

/**
 * Capture several frames over ~half a second and keep the sharpest one.
 * This reduces motion blur when the product is held by hand.
 */
export async function captureSharpestFrame(videoEl, crop, { frames = 8, intervalMs = 60 } = {}) {
  let best = null;
  let bestScore = -1;
  for (let i = 0; i < frames; i++) {
    const c = grabFrame(videoEl, crop);
    const s = sharpness(c);
    if (s > bestScore) {
      best = c;
      bestScore = s;
    }
    if (i < frames - 1) await new Promise((r) => setTimeout(r, intervalMs));
  }
  return best.toDataURL('image/png');
}

export class CameraError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function toCameraError(err) {
  const name = err && err.name;
  switch (name) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
      return new CameraError(
        'denied',
        'Camera permission was denied. Click the camera icon in the address bar, choose "Allow", then press "Try again".'
      );
    case 'NotFoundError':
    case 'DevicesNotFoundError':
      return new CameraError('notfound', 'No camera was found. Connect a webcam and press "Try again".');
    case 'NotReadableError':
    case 'TrackStartError':
      return new CameraError(
        'busy',
        'The camera is in use by another application (e.g. Zoom, Teams, Camera app). Close it and press "Try again".'
      );
    case 'OverconstrainedError':
      return new CameraError('overconstrained', 'The selected camera is not available. Try another camera.');
    case 'SecurityError':
      return new CameraError('insecure', 'Camera access is blocked by browser security settings.');
    default:
      return new CameraError('unknown', `Could not start the camera: ${err?.message || name || 'unknown error'}`);
  }
}
