import { useEffect, useRef, useState } from 'react';
import { formatMoney, timeline } from '../services/inventoryAnalytics.js';
import { quantityOf } from '../utils/stock.js';

const SCALES = {
  day: { label: '30 days', step: 1, count: 31, every: 5 },
  week: { label: '12 weeks', step: 7, count: 12, every: 2 },
};
const HEIGHT = 180;

const dateAt = (days) => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days); };
const short = (days) => dateAt(days).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
export const rangeLabel = (min, max) => (min === max ? (min === 0 ? 'Today' : short(min)) : `${short(min)} to ${short(max)}`);

/** Top of the axis: 1, 2 or 5 times a power of ten, in at most 4 steps. */
function axisTicks(max) {
  const raw = Math.max(max, 1) / 3;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = Math.max(1, [1, 2, 5, 10].find((m) => m * power >= raw) * power);
  return Array.from({ length: Math.ceil(Math.max(max, 1) / step) + 1 }, (_, i) => i * step);
}
const tick = (n) => (n >= 1000 ? `${+(n / 1000).toFixed(1)}k` : String(n));

/** What expires when. Click a bar, or drag across several, to filter the page. */
export default function ExpiryTimeline({ rows, measure, range, onRange }) {
  const [scale, setScale] = useState('day');
  const [hover, setHover] = useState(null);
  const [drag, setDrag] = useState(null); // { from, to } while the mouse is held down
  const [focus, setFocus] = useState(0);
  const plot = useRef(null);

  const { step, count, every } = SCALES[scale];
  const bars = timeline(rows, { step, count });
  const ticks = axisTicks(Math.max(...bars.map((b) => b[measure])));
  const top = ticks[ticks.length - 1];
  const show = (n) => (measure === 'cost' ? formatMoney(n) : `${n.toLocaleString('en-US')} units`);

  const select = (from, to) => {
    const min = bars[Math.min(from, to)].min;
    const max = bars[Math.max(from, to)].max;
    onRange(range && range.min === min && range.max === max ? null : { min, max, label: rangeLabel(min, max) });
  };
  const latest = useRef(select);
  latest.current = select;

  useEffect(() => {
    if (!drag) return undefined;
    const up = () => { latest.current(drag.from, drag.to); setDrag(null); };
    const cancel = () => setDrag(null);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
    return () => {
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
    };
  }, [drag]);

  const chosen = (b, i) => {
    if (drag) return i >= Math.min(drag.from, drag.to) && i <= Math.max(drag.from, drag.to);
    return !range || (!range.noDate && b.max >= range.min && b.min <= range.max);
  };
  const onKeyDown = (e) => {
    const move = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!move) return;
    e.preventDefault();
    const next = Math.min(count - 1, Math.max(0, focus + move));
    setFocus(next);
    plot.current.children[next].focus();
  };
  const tip = hover !== null && bars[hover];

  return (
    <section className="block timeline">
      <div className="block-head">
        <h2>Expiring by date</h2>
        <div className="segmented" role="group" aria-label="Time shown">
          {Object.entries(SCALES).map(([key, s]) => (
            <button key={key} type="button" aria-pressed={scale === key} className={scale === key ? 'active' : ''} onClick={() => { setScale(key); setFocus(0); setHover(null); }}>{s.label}</button>
          ))}
        </div>
      </div>
      <p className="muted small flush">{measure === 'cost' ? 'Stock cost in Rs.' : 'Units'}, by {scale === 'day' ? 'day' : 'week'}. Click a bar or drag across several to filter.</p>

      <div className="tl" style={{ height: HEIGHT }}>
        {ticks.map((t) => <span key={t} className="tl-grid" style={{ bottom: `${(t / top) * 100}%` }}><em>{tick(t)}</em></span>)}
        <div className="tl-plot" ref={plot} onKeyDown={onKeyDown} onPointerLeave={() => setHover(null)}>
          {bars.map((b, i) => (
            <button
              key={b.min} type="button" tabIndex={i === focus ? 0 : -1} className={`tl-col ${chosen(b, i) ? '' : 'dim'}`}
              aria-label={`${rangeLabel(b.min, b.max)}: ${show(b[measure])}, ${b.batches} ${b.batches === 1 ? 'batch' : 'batches'}`}
              onPointerDown={(e) => { if (e.button === 0) setDrag({ from: i, to: i }); }}
              onPointerEnter={() => { setHover(i); setDrag((d) => d && { ...d, to: i }); }}
              onFocus={() => { setFocus(i); setHover(i); }} onBlur={() => setHover(null)}
              onClick={(e) => { if (e.detail === 0) select(i, i); }} // keyboard; the mouse is handled by pointerup
            >
              <span style={{ height: b[measure] ? `max(3px, ${(b[measure] / top) * 100}%)` : 0 }} />
            </button>
          ))}
        </div>
        {tip && (
          <div className="tip" style={{ left: `${Math.min(80, Math.max(20, ((hover + 0.5) / count) * 100))}%` }}>
            <strong>{rangeLabel(tip.min, tip.max)}</strong>
            {tip.batches === 0 ? <div>Nothing expires</div> : (
              <>
                <div>{show(tip[measure])}</div>
                {tip.products.slice(0, 4).map((p) => <div key={p.id} className="tip-row"><span>{p.name}</span><span>{quantityOf(p)}</span></div>)}
                {tip.batches > 4 && <div className="tip-more">and {tip.batches - 4} more</div>}
              </>
            )}
          </div>
        )}
      </div>
      <div className="tl-axis" aria-hidden="true">
        {bars.map((b, i) => <span key={b.min}>{i % every === 0 && <em>{i === 0 && scale === 'day' ? 'Today' : short(b.min)}</em>}</span>)}
      </div>
    </section>
  );
}
