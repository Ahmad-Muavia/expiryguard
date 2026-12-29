import { useEffect, useState } from 'react';
import { useAction, useApi } from '../api.js';
import { download } from '../export.js';
import { loadProducts } from '../../services/storageService.js';
import { ErrorNote, Field, Loaded, localDate, number, PageHead, units } from '../ui.jsx';

function StoreForm({ settings }) {
  const { run, busy, error } = useAction();
  const [v, setV] = useState(settings);
  const [saved, setSaved] = useState(false);
  const f = error?.fields || {};
  const input = (key) => ({ id: `set-${key}`, value: v[key], onChange: (e) => { setSaved(false); setV((o) => ({ ...o, [key]: e.target.value })); } });
  const box = (key) => ({ type: 'checkbox', checked: v[key], onChange: (e) => { setSaved(false); setV((o) => ({ ...o, [key]: e.target.checked })); } });
  return (
    <form className="block product-form" onSubmit={async (e) => { e.preventDefault(); setSaved(!!(await run('PUT', 'settings', v))); }}>
      <h2>Store</h2>
      <div className="field-grid"><Field label="Name" id="set-name"><input type="text" maxLength={100} {...input('name')} /></Field><Field label="Address" id="set-address" optional><input type="text" maxLength={200} {...input('address')} /></Field></div>
      <h2>Expiry</h2>
      <div className="field-grid">
        <Field label="Critical, days before expiry" id="set-criticalDays"><input type="number" min="1" max="60" {...input('criticalDays')} /></Field>
        <Field label="Expiring soon, days before expiry" id="set-soonDays" error={f.soonDays}><input type="number" min="2" max="365" {...input('soonDays')} /></Field>
        <Field label="Sales speed from the last … days" id="set-salesWindowDays"><input type="number" min="7" max="365" {...input('salesWindowDays')} /></Field>
      </div>
      <label className="checkbox"><input {...box('sellOnExpiryDay')} /> Units may still be sold on the expiry day</label>
      <h2>Suggested discounts and approvals</h2>
      <div className="field-grid">
        <Field label="Expiring soon, percent off" id="set-soonDiscount"><input type="number" min="1" max="90" {...input('soonDiscount')} /></Field>
        <Field label="Critical, percent off" id="set-criticalDiscount"><input type="number" min="1" max="90" {...input('criticalDiscount')} /></Field>
      </div>
      <label className="checkbox"><input {...box('writeOffApproval')} /> Disposal needs an approval (discounts and supplier returns always do)</label>
      <ErrorNote error={error} />
      {saved && <div className="notice notice-ok flush" role="status">Saved. All statuses follow the new settings now.</div>}
      <div><button className="btn btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save the settings'}</button></div>
    </form>
  );
}

function OldRecords() {
  const table = useApi('old-records');
  const [browser, setBrowser] = useState([]);
  useEffect(() => { loadProducts().then(setBrowser); }, []);
  const { run, busy, error } = useAction();
  const [result, setResult] = useState(null);
  const inTable = table.data?.records || [];
  if (table.data && !inTable.length && !browser.length && !result) return null;
  const copy = async (body) => { const r = await run('POST', 'old-records', body); if (r) setResult(r); };
  const backup = () => download(`expiryguard-old-records-${localDate()}.json`, JSON.stringify({ browser, table: inTable }, null, 2), 'application/json');
  const total = (list) => list.reduce((s, r) => s + Number(r.quantity ?? 1), 0);
  return (
    <section className="block">
      <h2>Records of the previous version</h2>
      <p className="muted">They are copied into the warehouse as batches. The originals stay where they are. Records without a date wait for the operator to check them.</p>
      {[[inTable, 'in the old table dbo.Products', { fromTable: true }], [browser, 'saved in this browser', { records: browser }]].filter(([list]) => list.length).map(([list, where, body]) => (
        <p key={where} className="old-row"><span>{number(list.length)} records with {units(total(list))} {where}</span><button className="btn btn-primary btn-sm" disabled={busy} onClick={() => copy(body)}>{busy ? 'Copying…' : 'Copy them'}</button></p>
      ))}
      <button className="btn btn-link btn-sm" onClick={backup}>Download a backup first</button>
      <ErrorNote error={error} />
      {result && <div className={`notice ${result.problems.length ? 'notice-warn' : 'notice-ok'}`} role="status">{number(result.copied)} records copied, {units(result.units)}{result.verified ? ', and the total was checked' : '. The total does not match: check the inventory'}. {result.skipped > 0 && `${result.skipped} were copied before. `}{result.withoutStock > 0 && `${result.withoutStock} without stock became products only. `}{result.problems.length > 0 && <ul>{result.problems.map((x) => <li key={x}>{x}</li>)}</ul>}</div>}
    </section>
  );
}

export default function Settings() {
  const api = useApi('settings');
  return (
    <>
      <PageHead title="Settings" />
      <Loaded api={api}>{(s) => <><StoreForm settings={s} />{!s.isDemo && <OldRecords />}</>}</Loaded>
    </>
  );
}
