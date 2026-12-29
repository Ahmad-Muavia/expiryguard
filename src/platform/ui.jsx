// Small shared parts of the platform pages.
import { createContext, useContext, useMemo, useState } from 'react';
import { can, EXPIRY_LABELS, STOCK_LABELS, TASK_LABELS } from '../../shared/platform.js';
import { Modal } from '../components/common.jsx';

export const Session = createContext(null); // { user, navigate }
export const useSession = () => {
  const s = useContext(Session);
  return { ...s, may: (permission) => can(s.user.role, permission) };
};

export const number = (n) => Number(n || 0).toLocaleString('en-US');
export const rupees = (n) => (n === null || n === undefined ? '—' : `Rs.\u00a0${Number(n).toLocaleString('en-US', { minimumFractionDigits: Math.round(n * 100) % 100 ? 2 : 0, maximumFractionDigits: 2 })}`);
export const units = (n) => `${number(n)} ${Number(n) === 1 ? 'unit' : 'units'}`;
export const pad = (n) => String(n).padStart(2, '0');
export const localDate = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function day(value, monthOnly) {
  if (!value) return '—';
  const [y, m, d] = value.slice(0, 10).split('-');
  return monthOnly || !d ? `${MONTHS[m - 1]} ${y}` : `${Number(d)} ${MONTHS[m - 1]} ${y}`;
}
export const time = (value) => (value ? `${day(value)}, ${value.slice(11, 16)}` : '—');
export function daysLeft(b) {
  if (b.daysLeft === null) return 'No date';
  if (b.daysLeft === 0) return 'Today';
  if (b.daysLeft < 0) return `${number(-b.daysLeft)} ${b.daysLeft === -1 ? 'day' : 'days'} ago`;
  return `${number(b.daysLeft)} ${b.daysLeft === 1 ? 'day' : 'days'}`;
}

export const ExpiryBadge = ({ status }) => <span className={`badge exp-${status}`}><i className="dot" />{EXPIRY_LABELS[status]}</span>;
export const StockTag = ({ status }) => <span className="tag">{STOCK_LABELS[status]}</span>;
export const TaskTag = ({ task }) => <span className={`tag task-${task.overdue ? 'OVERDUE' : task.status}`}>{TASK_LABELS[task.status]}{task.overdue ? ' · overdue' : ''}</span>;

export function Picture({ src, name, size = 40 }) {
  return src
    ? <img className="pic" src={`/api/${src}`} alt="" width={size} height={size} loading="lazy" />
    : <span className="pic pic-none" style={{ width: size, height: size }} aria-hidden="true">{(name || '?').slice(0, 1).toUpperCase()}</span>;
}

export const PageHead = ({ title, note, children }) => (
  <div className="page-head">
    <div><h1>{title}</h1>{note && <p className="muted flush">{note}</p>}</div>
    {children && <div className="head-tools">{children}</div>}
  </div>
);

/** Loading, failed or empty; the children only when there is something to show. */
export function Loaded({ api, empty, isEmpty = (d) => Array.isArray(d) && !d.length, children }) {
  if (api.error && !api.data) return <div className="notice notice-error">{api.error.message} <button className="btn btn-link btn-sm" onClick={api.reload}>Try again</button></div>;
  if (!api.data) return <p className="muted loading" role="status"><span className="spin" /> Loading…</p>;
  return (
    <>
      {api.error && <div className="notice notice-warn">{api.error.message} The figures below may be out of date.</div>}
      {empty && isEmpty(api.data) ? <div className="empty muted">{empty}</div> : children(api.data)}
    </>
  );
}

export const ErrorNote = ({ error }) => (error ? <div className="notice notice-error flush" role="alert">{error.message}</div> : null);

export function Tile({ label, value, note, to, tone }) {
  const inside = (
    <>
      <span className="strip-label">{tone && <i className={`dot tone-${tone}`} />}{label}</span>
      <span className="strip-value">{value}</span>
      {note && <span className="muted small">{note}</span>}
    </>
  );
  return to ? <a className="tile" href={`#/${to}`}>{inside}</a> : <div className="tile">{inside}</div>;
}

export function Field({ label, id, error, hint, optional, children }) {
  return (
    <div className={`field ${error ? 'field-error' : ''}`}>
      <label htmlFor={id}>{label}{optional && <span className="muted"> (optional)</span>}</label>
      {children}
      {hint && <div className="hint">{hint}</div>}
      {error && <div className="error-text">{error}</div>}
    </div>
  );
}

/** A form in a dialog. fields: [{ key, label, type, options, hint, optional, min, max }]; onSubmit returns true to close. */
export function FormDialog({ title, note, fields, initial = {}, submitLabel = 'Save', danger, busy, error, onSubmit, onClose }) {
  const [values, setValues] = useState(initial);
  const submit = async (e) => {
    e.preventDefault();
    if (await onSubmit(values)) onClose();
  };
  const shown = fields.filter((f) => !f.when || f.when(values));
  return (
    <Modal title={title} onClose={onClose}>
      <form className="product-form" onSubmit={submit} noValidate>
        {note && <p className="muted flush">{note}</p>}
        {shown.map((f, i) => {
          const id = `fd-${f.key}`;
          const props = { id, value: values[f.key] ?? '', autoFocus: i === 0, onChange: (e) => setValues((v) => ({ ...v, [f.key]: e.target.value })) };
          if (f.type === 'checkbox') return <label key={f.key} className="checkbox"><input type="checkbox" checked={!!values[f.key]} onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.checked }))} /> {f.label}</label>;
          return (
            <Field key={f.key} id={id} label={f.label} optional={f.optional} hint={f.hint} error={error?.fields?.[f.key]}>
              {f.type === 'select' ? <select {...props}>{f.options.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
                : f.type === 'textarea' ? <textarea {...props} rows={3} maxLength={f.max || 300} />
                  : <input {...props} type={f.type || 'text'} min={f.min} max={f.max} step={f.step} list={f.list ? `${id}-list` : undefined} maxLength={f.maxLength} autoComplete={f.autoComplete} />}
              {f.list && <datalist id={`${id}-list`}>{f.list.map((x) => <option key={x} value={x} />)}</datalist>}
            </Field>
          );
        })}
        <ErrorNote error={error} />
        <div className="actions flush">
          <button type="button" className="btn btn-secondary" onClick={onClose}>Cancel</button>
          <button className={`btn ${danger ? 'btn-danger' : 'btn-primary'}`} disabled={busy}>{busy ? 'Saving…' : submitLabel}</button>
        </div>
      </form>
    </Modal>
  );
}

const PAGE = 25;
/**
 * A table with search, sorting and pages.
 * columns: [{ key, label, right, value(row): for sorting and search, render(row) }]
 */
export function DataTable({ rows, columns, rowKey = (r) => r.id, onRow, searchable = true, tools, initialSort, empty = 'Nothing to show.', pageSize = PAGE, isOpen }) {
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState(initialSort || null); // { key, down }
  const [page, setPage] = useState(0);
  const valueOf = (c, r) => (c.value ? c.value(r) : r[c.key]);
  const found = useMemo(() => {
    const words = search.toLowerCase().split(/\s+/).filter(Boolean);
    let list = words.length ? rows.filter((r) => { const text = columns.map((c) => valueOf(c, r) ?? '').join(' ').toLowerCase(); return words.every((w) => text.includes(w)); }) : rows;
    const c = sort && columns.find((x) => x.key === sort.key);
    if (c) {
      const dir = sort.down ? -1 : 1;
      list = [...list].sort((a, b) => {
        const x = valueOf(c, a); const y = valueOf(c, b);
        if (x === y) return 0;
        if (x === null || x === undefined || x === '') return 1; // empty values last, in both directions
        if (y === null || y === undefined || y === '') return -1;
        return dir * (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true }));
      });
    }
    return list;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, search, sort]);
  const pages = Math.max(1, Math.ceil(found.length / pageSize));
  const at = Math.min(page, pages - 1);
  return (
    <section className="block block-list">
      {(searchable || tools) && (
        <div className="list-tools">
          {searchable && <input type="search" value={search} placeholder="Search" aria-label="Search" onChange={(e) => { setSearch(e.target.value); setPage(0); }} />}
          {tools}
          <span className="list-count muted small">{number(found.length)} {found.length === 1 ? 'row' : 'rows'}</span>
        </div>
      )}
      <div className="scroll-x">
        <table className="table data-table">
          <thead>
            <tr>{columns.map((c) => (
              <th key={c.key} className={c.right ? 'right' : ''} aria-sort={sort?.key === c.key ? (sort.down ? 'descending' : 'ascending') : undefined}>
                {c.label && <button type="button" onClick={() => setSort((s) => ({ key: c.key, down: s?.key === c.key ? !s.down : false }))}>{c.label}<span className="sort-mark">{sort?.key === c.key ? (sort.down ? '↓' : '↑') : ''}</span></button>}
              </th>
            ))}</tr>
          </thead>
          <tbody>
            {found.slice(at * pageSize, (at + 1) * pageSize).map((r) => (
              <tr key={rowKey(r)} className={`${onRow ? 'clickable' : ''} ${isOpen?.(r) ? 'is-open' : ''}`} onClick={onRow && ((e) => { if (!e.target.closest('button, a, input, select')) onRow(r); })}>
                {columns.map((c) => <td key={c.key} className={c.right ? 'right' : ''} data-label={c.label || undefined}>{c.render ? c.render(r) : valueOf(c, r) ?? '—'}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
        {!found.length && <p className="empty muted flush">{rows.length ? 'Nothing matches the search.' : empty}</p>}
      </div>
      {pages > 1 && (
        <div className="list-foot">
          <span className="muted small">{number(at * pageSize + 1)}–{number(Math.min(found.length, (at + 1) * pageSize))} of {number(found.length)}</span>
          <span className="pager">
            <button type="button" aria-label="Previous page" disabled={at === 0} onClick={() => setPage(at - 1)}>‹</button>
            <button type="button" aria-label="Next page" disabled={at >= pages - 1} onClick={() => setPage(at + 1)}>›</button>
          </span>
        </div>
      )}
    </section>
  );
}
