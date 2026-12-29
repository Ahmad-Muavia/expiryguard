// Charts of the management dashboard. Every chart can also be shown as a table.
import { useState } from 'react';
import { axisTicks } from '../services/inventoryAnalytics.js';
import { number } from './ui.jsx';

const short = (n) => (n >= 1e6 ? `${+(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${+(n / 1000).toFixed(1)}k` : `${n}`);

/** Title, legend and the switch between chart and table. table: { head: [...], rows: [[...]] } */
export function ChartCard({ title, note, legend, table, tools, empty, children, className = '' }) {
  const [asTable, setAsTable] = useState(false);
  return (
    <section className={`block chart-card ${className}`}>
      <div className="block-head">
        <h2>{title}</h2>
        <div className="head-tools">
          {tools}
          {table && !empty && <button type="button" className="btn btn-link btn-sm" aria-pressed={asTable} onClick={() => setAsTable(!asTable)}>{asTable ? 'Chart' : 'Table'}</button>}
        </div>
      </div>
      {note && <p className="muted small flush">{note}</p>}
      {empty ? <p className="muted chart-empty">{empty}</p> : asTable ? (
        <div className="scroll-x chart-table">
          <table className="table"><thead><tr>{table.head.map((h, i) => <th key={h} className={i ? 'right' : ''}>{h}</th>)}</tr></thead>
            <tbody>{table.rows.map((r) => <tr key={r[0]}>{r.map((c, i) => <td key={i} className={i ? 'right' : ''} data-label={i ? table.head[i] : undefined}>{typeof c === 'number' ? number(c) : c}</td>)}</tr>)}</tbody></table>
        </div>
      ) : (
        <>
          {legend && <p className="legend small">{legend.map(([label, color]) => <span key={label}><i className="key" style={{ background: color }} />{label}</span>)}</p>}
          {children}
        </>
      )}
    </section>
  );
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const stepLabel = (s) => { const [y, m, d] = s.split('-'); return d ? `${Number(d)} ${MONTHS[m - 1]}` : `${MONTHS[m - 1]} ${y}`; };

/** Columns over time. data: [{ date, value, lines: [[label, text]] }] */
export function Columns({ data, format = number, color = 'var(--green)', height = 170, onSelect }) {
  const [hover, setHover] = useState(null);
  const ticks = axisTicks(Math.max(...data.map((d) => d.value), 0));
  const top = ticks[ticks.length - 1];
  const every = Math.max(1, Math.ceil(data.length / 7));
  const tip = hover !== null && data[hover];
  return (
    <>
      <div className="tl" style={{ height }}>
        {ticks.map((t) => <span key={t} className="tl-grid" style={{ bottom: `${(t / top) * 100}%` }}><em>{short(t)}</em></span>)}
        <div className="tl-plot" onPointerLeave={() => setHover(null)}>
          {data.map((d, i) => (
            <button key={d.date} type="button" className="tl-col" tabIndex={i === (hover ?? data.length - 1) ? 0 : -1} aria-label={`${stepLabel(d.date)}: ${format(d.value)}`}
              onPointerEnter={() => setHover(i)} onFocus={() => setHover(i)} onBlur={() => setHover(null)} onClick={() => onSelect?.(d)}
              onKeyDown={(e) => { const next = { ArrowLeft: e.currentTarget.previousSibling, ArrowRight: e.currentTarget.nextSibling }[e.key]; if (next) { e.preventDefault(); next.focus(); } }}>
              <span style={{ height: d.value > 0 ? `max(3px, ${(d.value / top) * 100}%)` : 0, background: color }} />
            </button>
          ))}
        </div>
        {tip && (
          <div className="tip" style={{ left: `${Math.min(80, Math.max(20, ((hover + 0.5) / data.length) * 100))}%` }}>
            <strong>{stepLabel(tip.date)}</strong>
            <div>{format(tip.value)}</div>
            {tip.lines?.map(([label, text]) => <div key={label} className="tip-row"><span>{label}</span><span>{text}</span></div>)}
          </div>
        )}
      </div>
      <div className="tl-axis" aria-hidden="true">{data.map((d, i) => <span key={d.date}>{i % every === 0 && <em>{stepLabel(d.date)}</em>}</span>)}</div>
    </>
  );
}

/** Horizontal bars. rows: [{ key, label, parts: [{ label, value, color }], text, to (link), onClick }] */
export function Bars({ rows, format = number }) {
  const [hover, setHover] = useState(null);
  const total = (r) => r.parts.reduce((s, p) => s + p.value, 0);
  const max = Math.max(...rows.map(total), 1);
  return (
    <div className="bars" onPointerLeave={() => setHover(null)}>
      {rows.map((r) => {
        const Tag = r.to ? 'a' : 'div';
        return (
          <Tag key={r.key ?? r.label} className="bar-row" href={r.to ? `#/${r.to}` : undefined} tabIndex={0} onPointerEnter={() => setHover(r)} onFocus={() => setHover(r)} onBlur={() => setHover(null)}
            aria-label={`${r.label}: ${r.parts.map((p) => `${r.parts.length > 1 ? `${p.label} ` : ''}${format(p.value)}`).join(', ')}`}>
            <span className="bar-label">{r.badge || r.label}</span>
            <span className="cat-bar" style={{ width: '100%' }}>{r.parts.filter((p) => p.value > 0).map((p) => <i key={p.label} style={{ width: `${(p.value / max) * 100}%`, minWidth: 2, background: p.color }} />)}</span>
            <span className="cat-value">{r.text ?? format(total(r))}</span>
            {hover === r && r.parts.length > 1 && <span className="tip bar-tip"><strong>{r.label}</strong>{r.parts.map((p) => <span key={p.label} className="tip-row"><span>{p.label}</span><span>{format(p.value)}</span></span>)}</span>}
          </Tag>
        );
      })}
    </div>
  );
}
export const ZONE_COLORS = { warehouse: '#4a8fdb', shelf: '#1c7a4d', quarantined: '#b0622b' };
export const EXPIRY_COLORS = { SAFE: '#3f9468', SOON: '#d9a514', CRITICAL: '#c4560a', TODAY: '#c4560a', EXPIRED: '#b42318', UNKNOWN: '#8b9499' };
