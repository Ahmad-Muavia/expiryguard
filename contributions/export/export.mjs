const columns = ['Product', 'Manufacturing date', 'Expiry date', 'Best before'];
const cells = p => [p.name, p.manufacturingDate, p.expiryDate, p.bestBeforeDate].map(v => String(v ?? ''));
export function toCsv(products) {
  const quote = v => '"' + (/^[\s]*[=+\-@\t\r]/.test(v) ? "'" + v : v).replaceAll('"','""') + '"';
  return '\uFEFF' + [columns, ...products.map(cells)].map(row => row.map(quote).join(',')).join('\r\n');
}
export function downloadCsv(products) {
  const url = URL.createObjectURL(new Blob([toCsv(products)], {type:'text/csv;charset=utf-8'}));
  const a = document.createElement('a'); a.href=url; a.download='expiryguard-products.csv'; a.click(); setTimeout(()=>URL.revokeObjectURL(url),1000);
}
export function printReport(products) {
  const win = window.open('', '_blank'); if (!win) throw new Error('Allow pop-ups to print the report.');
  const doc = win.document; doc.title='ExpiryGuard product report';
  const h=doc.createElement('h1'); h.textContent=doc.title; doc.body.append(h);
  const table=doc.createElement('table'); table.style.cssText='border-collapse:collapse;width:100%';
  for (const [i,row] of [columns,...products.map(cells)].entries()) { const tr=table.insertRow(); for(const value of row){const cell=doc.createElement(i===0?'th':'td');cell.textContent=value;cell.style.cssText='border:1px solid #777;padding:8px;text-align:left';tr.append(cell);} }
  doc.body.append(table); win.focus(); win.print();
}
