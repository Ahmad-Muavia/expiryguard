import { useRef, useState } from 'react';

/**
 * Shows an image and lets the user drag a rectangle to crop it.
 * onApply(dataUrl) receives the cropped image (at full resolution).
 */
export default function ImageCropper({ image, onApply, onCancel, applyLabel = 'Apply crop', hint = 'Drag a rectangle tightly around the date code, then click “Apply crop”.' }) {
  const imgRef = useRef(null);
  const [start, setStart] = useState(null);
  const [rect, setRect] = useState(null); // in displayed-image pixels
  const [error, setError] = useState('');

  const pos = (e) => {
    const b = imgRef.current.getBoundingClientRect();
    return {
      x: Math.min(b.width, Math.max(0, e.clientX - b.left)),
      y: Math.min(b.height, Math.max(0, e.clientY - b.top)),
    };
  };

  const onDown = (e) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    const p = pos(e);
    setStart(p);
    setRect({ x: p.x, y: p.y, w: 0, h: 0 });
    setError('');
  };
  const onMove = (e) => {
    if (!start) return;
    const p = pos(e);
    setRect({ x: Math.min(start.x, p.x), y: Math.min(start.y, p.y), w: Math.abs(p.x - start.x), h: Math.abs(p.y - start.y) });
  };
  const onUp = () => setStart(null);

  const apply = () => {
    const img = imgRef.current;
    if (!rect || rect.w < 10 || rect.h < 10) {
      setError('Drag a rectangle around the part to read first.');
      return;
    }
    const sx = img.naturalWidth / img.clientWidth;
    const sy = img.naturalHeight / img.clientHeight;
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(rect.w * sx);
    canvas.height = Math.round(rect.h * sy);
    canvas.getContext('2d').drawImage(img, rect.x * sx, rect.y * sy, rect.w * sx, rect.h * sy, 0, 0, canvas.width, canvas.height);
    onApply(canvas.toDataURL('image/png'));
  };

  return (
    <div className="cropper-wrap">
      <p className="hint">{hint}</p>
      <div className="cropper" onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp}>
        <img ref={imgRef} src={image} alt="Captured product label" draggable={false} />
        {rect && rect.w > 0 && (
          <div className="crop-rect" style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h }} />
        )}
      </div>
      {error && <div className="notice notice-error">{error}</div>}
      <div className="actions left">
        <button className="btn btn-primary" onClick={apply}>{applyLabel}</button>
        <button className="btn btn-secondary" onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}
