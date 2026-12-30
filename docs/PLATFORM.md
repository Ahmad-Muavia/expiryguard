# ExpiryGuard: technical documentation

How the store platform works. Installation is in the [README](../README.md); the date-code model is in its section 8.

## 1. Architecture

```
Browser (React)                       Node server                         SQL Server
 scanner: camera, date model, OCR      server/api.js: who may do what      ExpiryGuard      your store
 src/platform: pages per role   JSON   server/services: rules, SQL    ODBC ExpiryGuardDemo  demo store
 polls /api/pulse every 4 s    ----->  hourly expiry check           ----> schema "store"
```

- **Pictures stay in the browser.** The date-code model and the text recognition run there. Only the values a person confirmed go to the server (and the product picture, if chosen).
- **One central database.** No page keeps stock of its own. After a change by anybody, `/api/pulse` returns another number and open pages load their data again, within about 4 seconds.
- **Two ways to run, one server code:** inside Vite (`npm run dev`) or alone with the built pages (`npm start`).
- **Without a server** the same build opens the earlier browser-only version for one person. `src/main.jsx` decides this by asking `/api/session`.

## 2. Roles

The server checks every request against `shared/platform.js`; the menus only hide what would be refused.

| | Inventory Operator | Shelf Staff | Management |
|---|---|---|---|
| Receive deliveries, correct a batch | yes | | |
| Products | add, edit | see | add, edit, import |
| Suppliers | add | | add, edit, return policy |
| Costs | see | hidden (removed by the server) | see |
| Move stock: shelf, warehouse, quarantine | | yes | |
| Sales | | record, customer returns | see, import from the till |
| Tasks | | carry out | approve, reject, create, assign, cancel |
| Stock differences, problems | report | report | decide |
| Reports, activity, employees, settings, supplier credits | | | yes |

## 3. Workflow

1. **Receive.** The operator scans the barcode (camera, handheld scanner or keyboard), then shows the date. Known products are filled in; new ones are registered once. The date from the picture is always shown for checking. Same product, date, supplier, cost, price and lot: the units join that batch. Anything different starts a new batch. An unreadable date can be marked "check it later": the batch then stays in the warehouse as *Unknown*.
2. **Place.** A placement task appears for the shelf staff. They enter how many units went to which shelf.
3. **Sell.** The shelf staff record sales, or management imports a till file (columns *Barcode, Quantity*, optional *Price, Date, Receipt*). If the batch is not chosen, units are taken by FEFO: earliest expiry first, then earliest delivery. Such sales are marked **assumed**, because the till does not know the batch.
4. **Expiry check.** Runs at start, every hour and after each change. It updates recommendations and tasks and sends each notification once.
5. **Decide.** Discounts, supplier returns and disposals wait for management. Then the shelf staff carry them out, and only then price or stock change.
6. **Settle.** A supplier return counts as recovered only when management records the credit.

## 4. Rules

**Expiry status** (days are settings): *Safe* over 30, *Expiring soon* 8 to 30, *Critical* 1 to 7, *Expires today*, *Expired*, *Unknown*. A month-only date counts to the end of the month. The status is calculated when it is read, so it is right even if the hourly check did not run. It is separate from the **stock status** (in warehouse, on shelf, partially sold, sold out, quarantined, returned, disposed).

**Recommendations** are rules, not machine learning. Machine learning reads the dates.

- Sold per day = units sold in the last 30 days / days the product was in the store (at most 30).
- Expected sales = sold per day x days until the last day of sale, given to the batches in FEFO order. The rest *may be left*.
- With little sales history the result is marked **low confidence**.

| Situation | Recommendation |
|---|---|
| Date not checked | Check the date |
| Expired, or last day and not sellable | Move to quarantine |
| Expired units in quarantine | Return if the supplier takes expired stock, otherwise dispose |
| Near expiry, units may be left, supplier credits at least 50% in time | Return to supplier |
| Near expiry, at least 10% may be left | Discount (20%, critical 40%; settings) |
| Earlier batch in the warehouse, later one on the shelf | Rotate |
| New stock, or an empty shelf | Place on shelf |

A rejected suggestion, or a percentage management changed, is not asked again until the batch reaches a later expiry stage.

**Money**

| Figure | Calculation |
|---|---|
| Near-expiry exposure | units for sale near expiry x unit cost. Not a loss |
| Estimated expiry loss | units that may be left x unit cost |
| Written off | disposed units x unit cost |
| Supplier recovery | credits recorded |
| Actual expiry loss | written off + cost of settled returns - credits |
| Discount impact | (list price - price paid) x units |
| Stock difference | missing units at cost, from accepted stock checks |

## 5. Database

Everything is in the schema `store` ([database/migrations](../database/migrations)). The server runs new files of `database/migrations` once and notes them in `store.SchemaVersions`. The earlier tables `dbo.Products` and `dbo.StockActions` are never changed.

| Tables | Content |
|---|---|
| Stores, Roles, Users, Sessions | store and settings, employees, sign-ins |
| Categories, Products, ProductImages, Suppliers, StockLocations | master data |
| Batches, Receipts, InventoryBalances | batch with dates, cost and price; deliveries; units per batch and place |
| StockMovements | the ledger: every change of stock with person, time, reason |
| Sales, SaleItems, Discounts | sales per batch, price reductions |
| Recommendations, Tasks, Approvals, Issues | suggestions, work, decisions, reported differences |
| SupplierReturns, FinancialRecords | returns and credits; write-offs, costs and credits |
| ExpiryAlerts, Notifications, NotificationReads | announced stages, messages, read marks |
| AuditLog, Requests | activity history; ids of handled requests |

In SSMS: `SELECT * FROM ExpiryGuard.store.CurrentStock ORDER BY DaysRemaining;`

**Correct stock**

- A movement changes the balance and writes the ledger in one transaction: both or neither.
- Balances cannot be negative (CHECK), and triggers refuse changes to the ledger, the financial records and the activity log. The tests check that each balance equals the sum of its movements.
- Changes of one store run one after the other (application lock), so two people cannot sell the same unit.
- Every change carries an id. A double click or a repeated request takes effect once.

## 6. API

JSON under `/api`. All addresses need a session except `session`, `login`, `signup` and `setup`.

| Address | Purpose |
|---|---|
| `GET session`, `POST login, signup, setup, logout, password`, `PUT profile` | sign-in and own account |
| `GET pulse, lists, settings`, `PUT settings` | change number, choices for forms, settings |
| `users`, `products`, `suppliers` (`GET`, `POST`, `PUT /:id`), `DELETE users/:id`, `POST products/import`, `products/:id/image` | master data |
| `GET lookup?code=` | product of a barcode or carton barcode |
| `GET batches`, `batches/:id`, `PUT batches/:id`, `POST batches/:id/move`, `/shelf`, `POST receipts` | stock |
| `GET, POST sales`, `POST sales/import`, `sales/:id/return` | sales |
| `GET, POST tasks`, `POST tasks/:id/start, complete, decide, assign, cancel` | tasks and approvals |
| `GET, POST issues`, `POST issues/:id/resolve`; `GET returns`, `POST returns/:id/settle` | stock checks, supplier returns |
| `GET operator, analytics, daily-sales, movements, activity, notifications`, `POST notifications/read` | dashboards and reports |
| `GET, POST old-records` | copy records of the earlier version |

A till can use `POST sales/import` with `{ rows: [{ code, quantity, unitPrice, soldAt, reference }] }`. A row with a receipt number that was imported before is not counted twice.

## 7. Frontend

`src/platform/`: `PlatformApp.jsx` (menu per role), `api.js` (requests, refresh), `ui.jsx` (tables, forms, tags), `charts.jsx`, `export.js` (CSV, Excel), `platform.css`, and one file per page in `pages/`. The operator's `Receive.jsx` uses the same scanner (`src/pages/Scan.jsx`) as the browser-only version, with its own form.

## 8. Security

- Passwords: scrypt with salt, at least 8 characters; locked for a while after repeated wrong ones; first passwords must be changed.
- Sign-up: the first page (`#/signup`) lets a new employee ask for an *Inventory Operator* or *Shelf Staff* account. It cannot be used until management ticks *Active: may sign in* under *Employees*; management is notified. At most 50 requests wait at a time.
- Sessions: random token in an HttpOnly, SameSite=Strict cookie, 12 hours; the database holds only its hash. Opening the website in a new tab ends the earlier session, so everybody logs in each time; reloading the page does not.
- Only management can add, change or delete employees. Deleting removes the sign-in and frees the user name; the row stays (`DeletedAt`), so that history keeps the name.
- All values go to SQL Server as parameters. Every query is limited to the employee's store.
- Pictures: only real JPEG, PNG or WebP files up to a fixed size.
- SQL Server is used with the Windows login of whoever starts the server, so there is no database password. `.env.local` is not in Git, and nothing from it reaches the browser.
- The server accepts only this computer unless `EXPIRYGUARD_LAN=1` is set.

## 9. Deployment

**On the store's computer:** `npm install`, fill `.env.local`, `npm run build`, `npm start` (port 8080, `PORT` changes it). To start it with Windows, make a Task Scheduler entry that runs `npm start` in this folder.

**Other devices in the store:** set `EXPIRYGUARD_LAN=1` and open `http://<name of the computer>:8080`. Browsers allow the camera only on `localhost` or HTTPS, so for scanning from a phone put a reverse proxy with a certificate (e.g. Caddy) in front.

**On the internet:** the full platform now runs on **Render.com** against a **Supabase** PostgreSQL database — live at <https://expiryguard-m1jq.onrender.com>. `server/db.js` dispatches to `server/db-pg.js` when `DATABASE_URL` is set; that module translates the T-SQL queries the services use to PostgreSQL at runtime, so one codebase serves both environments. Full guide: [DEPLOY.md](DEPLOY.md). Alternative on SQL Server (Azure SQL via `mssql`): set `SQLSERVER_HOST` + `SQLSERVER_USER` + `SQLSERVER_PASSWORD` instead.

**Backup:** back up the database in SSMS (*Tasks > Back Up*).

## 10. Tests

`npm test` runs everything. `npm run test:platform` uses real SQL Server with temporary databases.

| Suite | Covers |
|---|---|
| `test:rules` (33 checks) | FEFO, forecast, recommendations, permissions |
| `test:platform` (130) | delivery to report, supplier return, expiry and write-off; dates, FEFO, double and simultaneous requests, rollback, stock checks; roles, hostile requests, store isolation, readers during a change; migration, till import, reports |
| `test:parser`, `scan`, `model`, `stock`, `inventory`, `storage` | the scanner and the browser-only version |

Checked by hand-written browser scripts in Edge on 2026-12-29: setup, the three roles signed in at once, a photo read and saved, placement, sale, approval, discount, return, disposal, stock check, migration, exports (opened in Excel), and every page at 1366 and 390 pixels width.

## 11. Limits

- Not tested with a real webcam, a real handheld scanner or a real till.
- The hourly check runs only while the server runs; it catches up at the next start.
- Notifications appear inside the app. There is no email or phone push.
- The forecast is an average. It knows nothing about seasons, holidays or the effect of a discount.
