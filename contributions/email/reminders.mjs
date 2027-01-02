// Pure selection logic. ISO calendar dates only, UTC, no invented month-only dates.
export function dueReminders(products, today, thresholds=[30,15,7,1,0]) {
  const day = value => {if(!/^\d{4}-\d{2}-\d{2}$/.test(value??'')) return NaN; const n=Date.parse(value+'T00:00:00Z');return Number.isFinite(n)&&new Date(n).toISOString().slice(0,10)===value?n:NaN;};
  if (!Number.isFinite(day(today))) throw new Error('Invalid current date');
  return products.flatMap(p=>{const expiry=p.expiryDate||p.bestBeforeDate; const remaining=(day(expiry)-day(today))/86400000; return thresholds.includes(remaining)?[{id:p.id,name:p.name,expiryDate:expiry,days:remaining}]:[];});
}
