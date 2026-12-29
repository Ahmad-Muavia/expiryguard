// Rules without a database: FEFO, forecast, recommendations, permissions. `npm run test:rules`
import { byFefo, can, discounted, forecast, recommend, salesRate } from '../shared/platform.js';

let failures = 0;
let count = 0;
function check(name, cond, detail) {
  count++;
  if (!cond) { failures++; console.log(`  FAIL ${name}`, detail ?? ''); } else console.log(`  ok   ${name}`);
}
const settings = { sellOnExpiryDay: false, soonDiscount: 20, criticalDiscount: 40, soonDays: 30, criticalDays: 7 };
const day = (n) => new Date(Date.UTC(2027, 0, 1 + n)).toISOString().slice(0, 10);
let id = 0;
const batch = (daysLeft, o = {}) => ({
  id: ++id, code: `B${id}`, warehouse: 0, shelf: 50, quarantined: 0, daysLeft, dateVerified: true, expiryDate: daysLeft === null ? null : day(daysLeft), receivedDate: '2026-12-01', discount: null, everOnShelf: true, supplier: null,
  expiryStatus: daysLeft === null ? 'UNKNOWN' : daysLeft < 0 ? 'EXPIRED' : daysLeft === 0 ? 'TODAY' : daysLeft <= 7 ? 'CRITICAL' : daysLeft <= 30 ? 'SOON' : 'SAFE', ...o,
});
const rate = (perDay, confidence = 'HIGH') => ({ perDay, confidence });
const one = (b, perDay = 0, more = [], s = settings) => recommend([b, ...more], rate(perDay), s)[0];

console.log('First expired, first out');
const a = batch(60, { receivedDate: '2026-12-05' });
const b = batch(20, { receivedDate: '2026-12-09' });
const c = batch(60, { receivedDate: '2026-12-01' });
const n = batch(null);
check('earliest expiry first, then received first, no date last', [a, n, b, c].sort(byFefo).map((x) => x.id).join() === [b, c, a, n].map((x) => x.id).join());

console.log('Sales rate and forecast');
check('30 days: units / days', salesRate(60, 90, 30).perDay === 2 && salesRate(60, 90, 30).confidence === 'HIGH');
check('a new product: low confidence, not a daily rate from one day', salesRate(20, 1, 30).confidence === 'LOW' && salesRate(20, 1, 30).perDay === 20 / 7);
const early = batch(10, { shelf: 30 });
const late = batch(20, { shelf: 30 });
const f = forecast([late, early], 2, settings);
check('the first batch sells 20 of 30 in 10 days', f.get(early.id).expected === 20 && f.get(early.id).unsold === 10, f);
check('the next batch gets only the sales that are left', f.get(late.id).expected === 20 && f.get(late.id).unsold === 10, f);
check('no date: nothing is counted as unsold', forecast([n], 0, settings).get(n.id).unsold === 0);

console.log('Recommendations');
check('safe and selling: nothing to do', one(batch(200), 2).action === 'NONE');
check('safe, but too much stock: order less', one(batch(100, { shelf: 500 }), 1).action === 'REDUCE');
check('near expiry, sells in time: monitor', one(batch(20, { shelf: 20 }), 2).action === 'MONITOR');
let r = one(batch(20), 1);
check('near expiry with leftovers: 20% discount, waits for approval', r.action === 'DISCOUNT' && r.tasks[0].discountPercent === 20 && r.unsold === 30, r);
check('critical: 40%', one(batch(5), 1).tasks[0].discountPercent === 40);
check('already discounted enough: monitor', one(batch(20, { discount: 20 }), 1).action === 'MONITOR');
check('critical and only 20% off: raise it', one(batch(5, { discount: 20 }), 1).action === 'DISCOUNT');
check('only a few left over: no discount', one(batch(20), 2.4).action === 'MONITOR');
const supplier = { name: 'S', acceptsReturns: true, acceptsExpired: false, returnNoticeDays: 10, creditPercent: 80 };
r = one(batch(20, { supplier }), 1);
check('supplier takes it back in time: return of the units that will be left', r.action === 'RETURN' && r.tasks[0].quantity === 30, r);
check('return deadline passed: discount instead', one(batch(9, { supplier }), 1).action === 'DISCOUNT');
check('supplier pays little: discount instead', one(batch(20, { supplier: { ...supplier, creditPercent: 20 } }), 1).action === 'DISCOUNT');
check('low confidence is said in the reason', /Low confidence/.test(recommend([batch(20)], rate(0.1, 'LOW'), settings)[0].reason));
r = one(batch(-2, { warehouse: 5, shelf: 10 }));
check('expired: quarantine everything, never a discount', r.action === 'QUARANTINE' && r.tasks.length === 1 && r.tasks[0].quantity === 15, r);
check('expired in quarantine: dispose', one(batch(-2, { shelf: 0, quarantined: 8 })).action === 'DISPOSE');
check('expired in quarantine, supplier takes expired: return', one(batch(-2, { shelf: 0, quarantined: 8, supplier: { ...supplier, acceptsExpired: true } })).action === 'RETURN');
check('expires today: quarantine by default', one(batch(0)).action === 'QUARANTINE');
check('expires today, store sells on that day: discount', one(batch(0), 1, [], { ...settings, sellOnExpiryDay: true }).action === 'DISCOUNT');
check('date not checked: verify, no task for the shelf', (r = one(batch(50, { dateVerified: false, expiryStatus: 'UNKNOWN', shelf: 0, warehouse: 9 }))).action === 'VERIFY' && r.tasks.length === 0);
check('new stock in the warehouse: place it', one(batch(100, { shelf: 0, warehouse: 40, everOnShelf: false }), 1).action === 'PLACE');
check('earlier batch in the warehouse, later one on the shelf: rotate', one(batch(40, { shelf: 0, warehouse: 20 }), 5, [batch(90)]).action === 'ROTATE');
check('later batch stays in the warehouse while the earlier one is on the shelf', one(batch(90, { shelf: 0, warehouse: 20 }), 5, [batch(40)]).tasks.length === 0);

console.log('Permissions');
const roles = (p) => ['OPERATOR', 'SHELF', 'MANAGEMENT'].filter((x) => can(x, p)).join();
check('receiving: operator only', roles('stock.receive') === 'OPERATOR');
check('moving and selling: shelf staff only', roles('stock.move') === 'SHELF' && roles('sale.record') === 'SHELF');
check('approvals, settings, reports: management only', roles('task.manage') === 'MANAGEMENT' && roles('settings.manage') === 'MANAGEMENT' && roles('reports.view') === 'MANAGEMENT');
check('costs are not shown to shelf staff', roles('cost.view') === 'OPERATOR,MANAGEMENT');
check('unknown permission: nobody', roles('anything') === '');
check('discounted price', discounted(120, 20) === 96 && discounted(99.99, 15) === 84.99);

console.log(failures ? `\n${failures} of ${count} FAILED` : `\nAll ${count} rule tests passed`);
process.exit(failures ? 1 : 0);
