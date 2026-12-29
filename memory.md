# ExpiryGuard – Change Log for Review

This file records every change made to the project, so each one can be reviewed.
Newest entries go at the top. Each entry lists what changed, why, which files were touched,
and how it was tested.

## Project snapshot (as of 2026-11-11)

- **What it does:** a browser-only React + Vite app. It reads product photos from the webcam or
  an upload, finds the product name and the MFG / EXP / BB / PKD dates, asks the user to confirm
  them, saves products to localStorage, and shows expiry status and alerts.
- **Reading engines:** DateCodeNet (our own CTC model for dot-matrix/inkjet print, run with ONNX
  Runtime Web in Web Workers) and Tesseract.js. In Auto mode, `combineResults.js` merges the two.
- **Main code:**
  - `src/ml/`: finding text regions, finding lines, running the model
  - `src/services/`: scan pipeline, date parser, product-name suggestions, live detector, storage,
    reminders, notifications
  - `src/utils/dateUtils.js`: expiry status (Safe >30 days, Expiring Soon 1–30, Today, Expired,
    Unknown)
- **Tests:** `npm run test:parser`, `npm run test:scan`, `npm run test:model`,
  `npm run test:quick`, `npm run compare:engines`
- **Version control:** git repository (initial commit `031e55c`). `training/realtest/web/` (real
  photos) is kept out of git.

---

## Changes

<!-- Template for each entry:
### YYYY-MM-DD – Short title
- **What:** 
- **Why:** 
- **Files:** 
- **Tested:** (commands run and their results)
- **Review notes / open questions:** 
-->

### 2026-12-29 – Viva guide

- **What:** `docs/ExpiryGuard_Viva_Guide.pdf` (source `docs/viva/guide.html`): technology, models, rules, demo script,
  questions and answers. The model of the app was measured again; README section 8 now describes version 5.
- **Why:** requested.

### 2026-12-29 – Retail platform: accounts, roles, central database

- **What:** the app on localhost is now a store platform with three roles, batches in warehouse, shelf and
  quarantine, a stock ledger, sales, tasks and approvals, recommendations, supplier returns, dashboards,
  reports (CSV, Excel), notifications, activity log, settings and a demo store. The scanner is the same.
  The website stays the browser-only version.
- **Why:** requested.
- **Files:** new `server/`, `shared/`, `database/migrations/`, `src/platform/`, `docs/PLATFORM.md`,
  `DetectedDates.jsx`, `scripts/demo-reset.mjs`, `test-platform*.mjs`; changed `main.jsx`, `App.jsx`, `Scan.jsx`,
  `DateConfirmation.jsx`, `Analysis.jsx`, `storageService.js`, `stockService.js`. Deleted: the earlier
  single-user SQL Server API and its test.
- **Database:** new schema `store`; `dbo.Products` and `dbo.StockActions` are not touched.
- **Tested:** see `docs/PLATFORM.md`, section 10. A freeze found on the way (many readers waiting for one open
  transaction used up all driver threads) is fixed in `server/db.js` and has a test.
- **Review notes:** no real webcam, handheld scanner or till was tested.

### 2026-12-29 – Date detection about 2.5 times faster

- **What:** photos show the dates as soon as they are certain; the product name follows. The live camera
  now also looks closer (zoom), so it finds small date codes on a whole pack. Photos lying sideways or
  upside down are recognised and turned. The barcode engine is part of the app; it used to be downloaded
  from the internet at the first scan, which took about a second and failed offline.
- **Model:** the same trained weights, stored as 8-bit numbers: 0.8 MB instead of 3 MB, about 1.6x
  faster, same error rate. `training/datecode_float.onnx` is the 32-bit version it is made from
  (`training/quantize_onnx.py`). It was not trained again.
- **Also fixed:** `E10/25 EXP:09/28` (first label only half read) gave 10/25 as expiry date; digits inside
  batch numbers were taken for dates; a manufacturing date more than 8 years before the expiry date.
- **Why:** requested: reading took too long.
- **Files:** new `src/ml/windowFilter.js`, `src/services/liveReader.js`, `training/quantize_onnx.py`;
  `lineDetector.js`, `textRegions.js`, `dateCodeReader.js`, `dateCode.worker.js`, `dateCodeService.js`,
  `zoomRead.js`, `scanPipeline.js`, `robustRead.js`, `combineResults.js`, `dateParser.js`,
  `liveDetector.js`, `barcodeService.js`, `CameraScanner.jsx`, `Scan.jsx`, `DateConfirmation.jsx`, tests.
- **Tested:** all suites, the model test on newly generated test sets, and Edge with the old and the new
  version reading in turns: five real photos 4.0 s before, 1.6 s now on average (one of them is not
  faster: 1.9 and 2.0 s), a photo without a date 8.9 and 6.8 s. Live camera with simulated webcam videos
  of the five packs: expiry date right in all, after 1.4 to 3.3 s, the hardest after 8 to 9 s; before,
  nothing was found within 14 s. Accuracy figures: README, section 8.
- **Review notes:** not tested with a real webcam. The five photos were also used to develop this.

### 2026-12-29 – Sample stock removed from the website

- **What:** the website starts empty; `sampleData.js` is gone. Browsers that already had the samples lose
  them (batch `DEMO-001`...) and their history on the next visit; own products stay.
- **Why:** requested.
- **Files:** `sampleData.js` (deleted), `main.jsx`, `App.jsx`, `storageService.js`, `scripts/test-storage.mjs`, README.
- **Tested:** `test:storage`, `test:inventory`, `test:stock`, build, live site in a new and a returning browser.

### 2026-12-29 – Action Center removed

- **What:** the *Action Center* page and its menu entry are gone, with the code only it used (task list,
  recorded waste). Sales, removals, returns and deliveries are recorded in the dashboard's side panel or
  under My Products, as before. The sample products were also deleted from the `ExpiryGuard` database.
- **Why:** requested.
- **Files:** `pages/Actions.jsx` (deleted), `App.jsx`, `Analysis.jsx`, `inventoryAnalytics.js`, `sampleData.js`,
  `StockModal.jsx`, `index.css`, tests, README, tech PDF.
- **Tested:** `test:inventory`, `test:storage`, `test:stock`, `test:scan`, `test:parser`, build, pages in Edge.

### 2026-12-29 – Sample data of every kind

- **What:** 8 more sample products (no date, no cost, no category, no barcode, month-only dates, sold
  out, no stock yet) and a history of sample sales, removals, returns, deliveries and finished tasks.
  The website adds them by itself; the `ExpiryGuard` database got them once, by a script.
- **Why:** requested, to check every page.
- **Files:** `sampleData.js`, `main.jsx`, `scripts/test-storage.mjs`; `sqlServer.js` (history sorted by time).
- **Review notes:** to remove all samples and their history from SQL Server:
  `DELETE FROM ExpiryGuard.dbo.Products WHERE BatchNo LIKE 'DEMO-%';`

### 2026-12-29 – Cartons, batches per product, category analysis

- **What:** deliveries by carton; same barcode + same expiry adds to the batch, another expiry starts a
  new one; undo; carton barcodes; sales take the first to expire; product list import; category guessed
  from the name; one row per product in My Products; new Category Analysis page. The scan page goes
  straight back to the camera after saving. The website's sample stock also gets sample sales.
- **Why:** requested: less work for the person scanning, correct dates per delivery, analysis per category.
- **Files:** new `catalogue.js`, `stockService.js`, `categoryAnalysis.js`, `Analysis.jsx`,
  `scripts/test-stock.mjs`; `DateConfirmation`, `ProductForm`, `ProductTable`, `StockForm`, `StockPanel`,
  `Scan`, `Products`, `storageService.js`, `sampleData.js`, `server/`, `sqlserver-schema.sql`.
- **Database:** two new columns that may be empty, `CartonBarcode` and `UnitsPerCarton`, added on first use.
- **Tested:** all suites, build, and the full flow in Edge with SQL Server (temporary database) and with
  browser storage. Not tested: a real webcam and a handheld scanner.
- **Review notes:** without a barcode, products are matched by exact name after a person confirms it. The
  analysis is a simple average, not a forecast.

### 2026-12-29 – Dashboard redesigned as a working stock screen

- **What:** the dashboard's numbers, day/week chart, category list and stock list now filter each
  other. Added: drag across days, search, sorting, pages, a side panel per batch (shelf life, history,
  stock movements), and removing several batches at once. All pages share a plainer style: dark header,
  status dots instead of coloured pills, no emoji on buttons.
- **Why:** requested: interactive, and looking like a real product instead of a template.
- **Files:** `Dashboard.jsx`, new `ExpiryTimeline.jsx`, `StockPanel.jsx`, `StockForm.jsx` (also used by
  `StockModal.jsx`), `inventoryAnalytics.js` (`analyze`, `timeline`, `sortRows`), `index.css`, small
  text changes in the pages; unused `ProductCard.jsx` deleted.
- **Tested:** parser, scan, storage, inventory and SQL Server suites, build, and a click-through in Edge
  (filters, drag, keyboard, sale, removal, export, 390 px phone width) with browser storage.

### 2026-12-29 – Sample stock on the online demo

- **What:** the website adds 60 sample batches (`DEMO-`) to the visitor's browser on the first visit.
  Deleted samples do not come back. Localhost is never filled by the app.
- **Why:** requested: the demo should show a filled dashboard; the website has no database.
- **Files:** `sampleData.js`, `main.jsx`, `App.jsx` (footer), `scripts/test-storage.mjs`, README.
- **Tested:** `test:storage`, build, and the live site in Edge.

### 2026-12-29 – Sample stock removed

- **What:** the *Load / Remove sample stock* buttons and `sampleData.js` are gone; only scanned or
  typed products are shown.
- **Why:** requested: the database should hold only real scans.
- **Files:** `Dashboard.jsx`, `scripts/test-inventory.mjs`, README.
- **Tested:** `test:inventory`, `test:storage`, `test:scan`, build, dashboard opened in Edge.

### 2026-12-29 – Supabase set aside; localhost + SQL Server is the main version

- **What:** the Supabase database, sign-in, photo upload, scan history and the sync to SQL Server were
  taken out. Localhost saves in SQL Server; the Vercel site is a demo that saves in the visitor's
  browser. Both show the same pages. Also removed: Visual Studio cache (`.vs`), design pictures,
  unused functions, the merged branch `sql-server-storage`. Vite updated (security fix).
- **Why:** requested: focus on localhost and SSMS, keep the website only as a demo.
- **Files:** `storageService.js`, `App.jsx`, `Scan.jsx`, `ProductDetails.jsx`, `server/`,
  `database/sqlserver-schema.sql`, `package.json`, README, tech-stack PDF.
- **Tested:** in a fresh copy (`npm ci`): all test suites, `test-datecode-model --quick`, build, the full
  flow in Edge with SQL Server, and a text comparison of all pages in both versions (only the footer
  differs).
- **Review notes:** the last version with Supabase is the Git tag `with-supabase`.

### 2026-12-29 – Reading small date codes on real pack photos (zoom)

- **What:** when no clear expiry date is read, the app now looks closer: small overlapping windows
  around the place where a label or a date-like text was seen are enlarged and read one by one, and
  the windows vote. If the first reading saw nothing useful, a quick look over the photo finds the
  place. For dates stamped across small print, a second try removes the thin strokes first.
- **Parser:** `EXP.31.12.26` and `MFG-11/2026` (label joined to the date) were read by the model but
  refused by the parser. Also new: GS1 codes `M(11) 07-26`, `E(17) 07-28`, `(17)280731`; labels with
  one misread letter (`E4P`, `MF9`); the `P` of `M.R.P.` is no longer "packed".
- **Why:** five photos of real packs (medicine boxes, a bottle) gave no date, or a wrong one.
- **Files:** `src/services/zoomRead.js` (new), `scanPipeline.js`, `combineResults.js`, `robustRead.js`,
  `dateParser.js`, `scripts/test-date-parser.mjs`, `scripts/test-scan-logic.mjs`.
- **Tested:** the five photos in Edge through the real pipeline: expiry 5 of 5 (before: 0), manufacturing
  date 4 of 5 (on the bottle it is stamped over bold text under a glare; left blank). The same photos
  tilted 4-6 degrees, dimmed and blurred (20 readings): expiry right in 14, blank in 6, wrong in 0.
  All `npm run test:*` suites, `test-datecode-model --quick` and the build pass. Clear date photo still
  1.6 s; small codes 4-6 s (bottle 15 s); a photo without any date 11.6 s (was about 9 s).
- **Review notes:** a date with little support is left blank or marked "verify", never guessed. The
  live camera does not zoom (too slow per frame); a captured or uploaded photo does.

### 2026-12-29 – Inventory dashboard, action center, faster scanning

- **What:** batch number, unit cost, category and barcode per product; management dashboard; Action
  Center with stock actions; CSV export; sample stock; new status **Urgent** (1–7 days).
- **Scanning:** the name step before reading is gone. The barcode (own products first) or the picture
  gives the name. A photo without a date took 42 s because every angle was tried four times; now about
  9 s (each angle once, no new try after 8 s). UPCitemdb removed: it blocks browser requests.
- **Files:** `inventoryAnalytics.js`, `sampleData.js`, `utils/stock.js`, `Dashboard.jsx`, `Actions.jsx`,
  `StockModal.jsx`, `BarcodePicker.jsx`, `Scan.jsx`, `storageService.js`, `server/`, both SQL schemas.
- **Tested:** `test:inventory`, `test:sqlserver`, `test:sync`, `test:scan`, `test:parser`, `test:storage`,
  `test-datecode-model --quick`, and the full flow in Edge. The Supabase SQL was run on a local
  Postgres engine, **not** on a real Supabase project.
- **Review notes:** run `supabase/schema.sql` again before using this version with Supabase.

### 2026-12-29 – Supabase to SQL Server sync

- **What:** `npm run sync` (and `npm run dev`, every minute) copies the signed-in user's products from
  Supabase to SQL Server. One way, no deletions, newer edit wins. New table `dbo.CloudSync` links the ids.
- **Why:** to see products scanned on the website or a phone in SSMS.
- **Files:** `server/cloudSync.js`, `server/sqlServer.js`, `server/sqlServerPlugin.js`,
  `scripts/sync-supabase.mjs`, `scripts/test-cloud-sync.mjs`, `database/sqlserver-schema.sql`.
- **Tested:** `npm run test:sync` against a stand-in Supabase server. **Not tested** with the real
  project: on this date its address did not exist in DNS (paused or deleted project).

### 2026-12-29 – SQL Server (SSMS) storage and quantity

- **What:** products can be saved in a local SQL Server database (`SQLSERVER_HOST` in `.env.local`).
  A Vite plugin serves `/api/sqlserver/*` to this computer only and writes to `dbo.Products`;
  `DaysRemaining` and `Status` are computed columns. New **Quantity** field (not in Supabase mode).
- **Why:** to see every scanned product in SSMS.
- **Files:** `server/`, `database/sqlserver-schema.sql`, `src/services/sqlServerClient.js`,
  `storageService.js`, `App.jsx`, `main.jsx`, product form/table/details, `validators.js`,
  `vite.config.js`, `scripts/test-sqlserver.mjs`. New optional dependency `msnodesqlv8`.
- **Tested:** `npm run test:sqlserver`.
- **Review notes:** SQL Server takes priority over Supabase when both are set. Photos and scan history
  are not stored in SQL Server. The Supabase table has no quantity column.

### 2026-11-12 – Vercel deployment fix

- **What:**
  - `vercel.json` rewritten as a single static Vite site: `framework: vite`, `npm run build`,
    output `dist`, plus cache headers for the model, ONNX Runtime and Tesseract files.
  - The `services` block was removed. It declared `training/` as a Python service, which made the
    build fail with `[MISSING_SERVICE_CONFIG] Service "training" ... must specify an "entrypoint"`.
  - New `.vercelignore` (training/, docs/, memory.md, .env.local).
- **Why:** `training/` is offline PyTorch training, not a web service, and is far too large for
  Vercel's Python functions. The app is a static site: all reading runs in the browser.
- **Tested:** `vercel.json` parses, and `npm run build` produces `dist/` with `models/`, `ort/` and
  `tesseract/` (67 MB). Not tested: an actual Vercel build (needs your push).
- **Review notes:**
  - The committed `.env.example` on GitHub contains the real Supabase URL and publishable key; the
    local copy is empty but not committed. A publishable/anon key is public by design (it ships in
    the browser bundle; RLS protects the data), but the template should be committed empty.
  - On Vercel, set `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` as environment variables, then
    redeploy (Vite builds them into the site).
  - In Supabase → Authentication → URL Configuration, set the Site URL to the Vercel address so
    confirmation emails link there.
- **Files:** `vercel.json`, `.vercelignore` (new).

### 2026-11-12 – Cloud database (Supabase), model v5 deployed

**Status: code done, browser-mode and logic tested. The cloud mode is NOT tested yet: it needs your
Supabase project (URL + anon key) – see "To do by you".**

#### A. Model v5 deployed (fixes the Olper's photo)
- v5 = v4 fine-tuned 1,000 steps with the curled-top 7 variants (validation CER 3.93%).
- Real photos (21 photos, 33 dates, same code):

  | Model | Correct | Invented | Olper's |
  |---|---|---|---|
  | v3 | 22 | 2 | wrong (27 read as 22) |
  | v4 | 20 | 4 | wrong |
  | **v5** | **23** | 2 | **correct: MFG 07/10/2026, EXP 05/01/2027** (shift rule) |

  v5's two invented dates are the collage "03 MAR" (as v3) and Salva `1029` → 10/2029 (new).
- `test-datecode-model --quick` with v5:

  | Check | v3 | v5 |
  |---|---|---|
  | Close-ups | 93.7% | 93.7% |
  | Whole-product photos | 88.2% | **91.2%** |
  | Webcam size | 79.4% | 79.4% |

  JS and ONNX engines match PyTorch (max diff 4.8e-7).
- Copied to `public/models/datecode/`, with `training/parity_fixture.json` set to v5's.
- Backup of v3 (model files + fixture): `training/runs/v3/export_backup/`. To roll back, copy them
  back.
- `test-datecode-model.mjs`: with `MODEL_DIR`, it now uses the candidate's own parity fixture.

#### B. Cloud database
- **Choice:** Supabase (PostgreSQL + Auth + Storage), as asked: cloud, with products, photos,
  scan history and import. `@supabase/supabase-js` pinned at **2.118.0** (released 2026-10-15;
  2.119.0 was only a week old).
- `supabase/schema.sql` (run once in the Supabase SQL editor):
  - `products` table: dates as text `YYYY-MM-DD`/`YYYY-MM`, checked by regex; `local_id` for the
    import, unique per user.
  - `scans` table: source, engine, OCR text and confidence, `detected`, `saved`, `corrections`,
    `candidates` and `warnings` as jsonb; `photo_path`.
  - Private bucket `scan-photos` (5 MB limit, jpeg/png/webp).
  - Row level security on both tables and the bucket: each user only reads and writes their own
    rows and their own `<user id>/` folder.
- `src/services/supabaseClient.js`: client from `VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY`
  (`.env.local`; template `.env.example`; `.env*` added to `.gitignore`). Without them:
  browser storage as before.
- `src/services/authService.js` + `src/components/AuthPanel.jsx`: email + password sign in /
  sign up, plus "Use without an account" (browser storage).
- `src/services/storageService.js` (rewritten, now **async**): same functions, cloud when signed
  in, otherwise localStorage.
  - Photos are compressed to JPEG at most 1280 px before upload.
  - If the photo or history upload fails after the product row is saved, the product is kept and a
    warning is shown.
  - `buildScanRecord` stores what was read, what was saved, and the corrections.
  - `importLocalProducts` copies the browser products once (an upsert, so importing twice is
    harmless); the browser copy is kept.
- `src/App.jsx`:
  - checks the sign-in state and loads products asynchronously, with a "Try again" on error;
  - offers the import with "Copy to my account" / "Not now";
  - shows the account email and a Sign out link in the header, and the storage mode in the footer.
- Other pages:
  - `Scan.jsx`: remembers whether the picture came from the camera, an upload or manual entry; saves
    the photo and history; shows save warnings.
  - `Products.jsx`: edits and deletes are async (a delete also removes the photo).
  - `ProductDetails.jsx`: shows the scan photo through a 10-minute signed link.

#### Tested
- `npm run test:storage` (new, 16 checks): browser mode add/load/update/delete, no import or
  photo without an account, scan record detected/saved/corrections. All pass.
- `npm run test:parser` 149 pass, `npm run test:scan` pass, `npm run build` ok,
  `test-datecode-model --quick` all pass.
- **Not tested:** the app in a browser, and anything against a real Supabase project (sign-up,
  RLS, uploads, import). `schema.sql` has not been run anywhere yet.

#### To do by you
1. Create a Supabase project and run `supabase/schema.sql` in its SQL editor.
2. Put the URL and anon key in `.env.local` (see `.env.example`), then restart `npm run dev`.
3. Create an account in the app, scan a product, and check the `products`, `scans` and Storage
   tabs in Supabase.

#### Review notes / open questions
- Supabase sends a confirmation email on sign-up by default. For a prototype you can turn it off
  (Authentication → Email → Confirm email).
- Photos are private; links expire after 10 minutes and are re-created when details are opened.
- Browser mode stores neither photos nor scan history (localStorage is too small for photos).

#### Files touched
`supabase/schema.sql` (new), `.env.example` (new), `.gitignore`, `package.json`,
`package-lock.json`, `src/services/supabaseClient.js` (new), `src/services/authService.js` (new),
`src/components/AuthPanel.jsx` (new), `src/services/storageService.js`, `src/App.jsx`,
`src/pages/Scan.jsx`, `src/pages/Products.jsx`, `src/components/ProductDetails.jsx`,
`src/index.css`, `scripts/test-storage.mjs` (new), `scripts/test-datecode-model.mjs`,
`public/models/datecode/*` (v5), `training/parity_fixture.json`, `README.md`.

### 2026-11-12 – Olper's milk carton: closely stacked inkjet lines, labels shifted by one line

**Status: done. Olper's photo now reads correctly with model v5, which is deployed (see next entry).**

The photo (`training/realtest/web/olpers_milk_box`): an inkjet block printed slightly turned,
between the carton's own bold labels, and **one line too high**:

| Printed label | Inkjet text beside / above it | Meaning |
|---|---|---|
| (none, above "EXP:") | `05 JAN 27 L 01` | expiry date |
| `EXP:` | `07 OCT 26` | manufacturing date |
| `MFG:` | `2110 (18:39:15)` | batch + time |
| `Batch:` | `RP83.05+ST 14.95=RS 98` | price |

Read naively, EXP would be 07/10/2026 (already past: the milk would show as expired).

#### A. Text detection (`src/ml/lineDetector.js`, `src/ml/dateCodeReader.js`)
- **Alternative deskew angle.** The sharpest projection profile was at −3.5°, because there the
  bold labels (half a line off) line up with the inkjet rows and fill the gaps between them. At
  −2°/−2.25° the four lines separate cleanly. The detector now also tries ±0.5/1/1.5° around the
  sharpest angle; the angle that separates the most lines (if more than the sharpest) is
  returned as `alt`. `planLines` plans it as a second reading next to the dark/light polarity
  plans, and the model's confidence chooses (`pickBest`), as for polarity.
- **Region read at its own size as well.** The region finder estimated an 85 px line height for
  30 px text (the turned lines blur into one band), so the region was shrunk to 0.56× and became
  unreadable. A region that would be shrunk but is more than 2.2 line heights tall is now also
  read at scale 1; overlapping lines are de-duplicated by confidence.
- **Merged-line readings dropped.** A line whose box spans two or more separately read lines
  (and is not more confident) is dropped in `finishLines`.
- Tried and **reverted** (both caused regressions): recursive splitting of a band into 3–4 lines
  (`can_bb` stopped reading) and a turned row-profile line-height estimate in `textRegions.js`
  (the label region split in two with a 102 px estimate).

#### B. Parser (`src/services/dateParser.js`)
- **Shifted print (Pass 2b).** If a date with no label sits on the line just above a block of
  labelled lines, and the last label of the block has no date beside it, each date is matched to
  the label one line below. This only happens if manufacturing then comes before expiry. A
  warning is shown and each date is flagged. Tests: Olper's text → MFG 07/10/2026, EXP
  05/01/2027; no shift when every label has a date, or when it would put MFG after EXP.
- MM/YY dates must have a plausible year (±15 years): a price `RPB3.05` is not March 2005.
- 4-digit D M YY fallback only for years within 5 of today: `MFG: 2110` is not 02/01/2010.
- A digit code alone on its line is accepted only as 6 or 8 digits (was 5+): the model read
  noise on the UK photo as `20122` → invented 02/01/2022.

#### C. Model
- v4 finished (1,500 steps, validation CER 4.33%). Per-format comparison, 150 images per cell,
  same images for both (`training/runs/v4/eval_formats.log`):

  | Group | v3 | v4 |
  |---|---|---|
  | PK short codes, wide-spaced (solid) | 32.7% | **77.3%** |
  | PK short codes, wide-spaced (dot) | 66.7% | **79.3%** |
  | PK short codes (dot / solid) | 74.0 / 94.7% | 74.0 / 92.7% |
  | Pakistani original set (dot / solid) | 76.7 / 94.0% | 79.3 / 94.7% |
  | Other groups | | within ±3 points (noise at n=150) |

- But on the **real photos** v4 was worse: 20/33 correct with 4 invented dates, against v3's
  22/33 with 2 invented (same code). **v4 is not deployed.**
- `training/glyphs.py`: three curled-top 7 variants added (the Olper's 7 looks like "?" without the
  dot and was read as 2: `05 JAN 22`). v5 fine-tune from v4 started: `train.py --init
  runs/v4/best.pt --steps 1000 --lr 8e-4 --out runs/v5`.

#### D. Test tooling
- `scripts/lib/engine.mjs`: `MODEL_DIR=training/runs/v4/export` runs the tests with a candidate
  model without replacing the app's one.
- `scripts/test-real-photos.mjs`: `--only <name>` and, with `--verbose`, the parsed candidates.
- Note: `export.py` overwrites `training/parity_fixture.json` (used by `test:model`). The v4
  fixture was moved to `training/runs/v4/export/` and v3's restored.

#### Tested
- `npm run test:parser`: 149 pass. `npm run test:scan`: pass. `npm run build`: ok.
- `node scripts/test-datecode-model.mjs --quick`: all pass, numbers **identical** with and without
  the detector changes:
  - close-ups: 93.7%
  - whole-product photos: 88.2%
  - real dot-matrix code: 100%
  - product name: 94.7%
  - webcam size: 79.4%
- Real photos (21 photos, 33 dates, v3): **22 correct, 2 invented**. Before today's changes: 23/31
  with 1 invented (13 more dates in the set now, so not directly comparable). Changes:
  - `can_bb`, `hico_lid_rotated`, `peekfreans_compact`: correct.
  - `uk_18sep`: no longer invents `20122`.
  - `collage_milk` (regression): the new detector now also reads "03 MAR" (no year), printed on
    another pack in the collage, and the parser pairs it with "Best before". The reading is real
    text, not noise; it is the parser's pairing that is wrong on this multi-product collage.
    Left as is.
  - **Olper's still fails.** The four lines are now found (`05 JAN 22 L 01`, `EXP:07 OCT 26`,
    `MFG: 2110 (18:39:15)`, the price line), but 27 is read as 22. Then the shift rule correctly
    refuses (MFG would be after EXP), and the dates are reported as printed. The result is EXP
    07/10/2026 and MFG 05/01/2022, both wrong. Waiting for v5.

#### Review notes / open questions
- The shift rule is a new kind of inference: it changes which label a date belongs to. It only
  fires on the exact layout described, and always warns.
- The Olper's photo still fails on the 7. Until a model reads it, the app shows the dates as
  printed, with the expiry 07/10/2026 already past.

#### Files touched
`src/ml/lineDetector.js`, `src/ml/dateCodeReader.js`, `src/services/dateParser.js`,
`scripts/test-date-parser.mjs`, `scripts/test-real-photos.mjs`, `scripts/lib/engine.mjs`,
`training/glyphs.py`, `training/realtest/web/` (photo + ground truth), `dist/` (rebuilt).

### 2026-11-11 – Digit-code date rules, day-first reading, DD/MM/YYYY, rotated photos, v4 training

**Status: done. v4 finished training and was evaluated in the next entry (not deployed).**

#### A. Date parser rules (`src/services/dateParser.js`)
- **What:**
  - Digit codes without separators are read by digit count, day-first only:
    - 6 digits = DD MM YY (`061025` → 06/10/2025). Day must be 1–31 and real for that month;
      month must be 1–12.
    - 5 digits = D MM YY (`61025` → 06/10/2025). If that month is impossible, DD M YY
      (`16427` → 16/04/2027).
    - 4 digits = MM YY, month only (`1025` → 10/2025). If the month is impossible, D M YY
      (`6427` → 06/04/2027), with a "check this one carefully" note.
    - 8 digits = DD MM YYYY, or YYYY MM DD when it starts with 20 and is valid.
  - New formats: `10 25` (MM YY with a space, needs a label); `PROD` / `PROD:` as a manufacturing
    label; single-letter labels `M` / `E` / `P` in front of digit codes and space-separated dates
    (`M 71026`, `E 6 10 25`).
  - **Day-first default:** a date that fits both DD/MM and MM/DD is no longer left for the user
    to choose. Evidence on the label is still used first (another date that can only be one
    order; manufacturing before expiry). If nothing decides, DD/MM is selected, marked
    `dayFirstDefault`, and the month-first reading stays selectable on the review page.
  - Display format is DD/MM/YYYY (`MM/YYYY (month only)` for month-only dates).
  - Safety checks:
    - A digit code needs a date label on the same line. Codes of 5 or more digits are also
      accepted alone on their line, in their primary reading only.
    - The year must be within 15 years of today.
    - A run of one repeated digit (`22222`) is rejected.
    - A date that starts right after its own separator (`/2/2/22`) is rejected.
- **Why:** User-supplied format list (all must read as 6 Oct 2025) and digit-count rules; real
  photos of Salva (`M 71026` / `E 6427`), Peek Freans (`MFG 021026 EXP 020627`), Bakeri Bistiks
  (`P 09/26 E 05/27`), shawarma bread (`MFG 06/11/2026`, `B.B 10/11/2026`).
- **Review notes / open questions:**
  - `E 6427` on the Salva pack is read as 06/04/2027 through the D M YY fallback. This is my
    reading of the photo (6 months after `M 71026`); please confirm against the pack.
  - The day-first default replaces the earlier "never guess, always ask" policy. A US-style pack
    with both numbers ≤ 12 will be read day-first unless the user picks the other reading.
  - The fallbacks (DD M YY, D M YY) are my addition to the user's rules; they only apply when
    the main rule gives an impossible month.

#### B. Other app changes
- `src/utils/dateUtils.js`: `formatDate` now returns DD/MM/YYYY (MM/YYYY for month-only) on the
  dashboard, product list, details and alerts.
- `src/components/DateConfirmation.jsx`: for a day-first default, the choice box says "Read
  day-first (DD/MM/YYYY). Change it if this pack prints month-first".
- `src/services/robustRead.js`: photos in which no expiry date is found are also read turned
  90°, −90° and 180° (`PHOTO_RETRY_ANGLES`), after the existing ±10/20/30° tilts. The live
  camera still uses only the small tilts.

#### C. Tests and test data
- `scripts/test-date-parser.mjs`: 6 tests that expected "ambiguous, user must choose" now expect
  the day-first reading; about 40 new tests cover the user's formats, the digit-count rules, the
  photo texts and the safety checks.
- `training/realtest/web/`: 6 new real photos with ground truth (Bistiks, Peek Freans, Hico lid
  sideways, Salva ×2, shawarma label upside down). Photos 1–5 of the 11 supplied were already
  in the set. The real photos are used **for testing only, not for training**: 11 photos are too
  few to train on, and using them would leave nothing real to measure against.
- **Tested:**
  - `npm run test:parser`: all 144 pass.
  - `npm run test:scan`: all pass.
  - `npm run build`: builds.
  - `node scripts/test-real-photos.mjs` (20 real photos, 31 dates, model v3 + Tesseract):

    | Run | Correct | Missed | Invented |
    |---|---|---|---|
    | Before the changes | 20 (65%) | 11 | 2 |
    | After parser + rotation changes | 23 (74%) | 8 | 1 |

    This test was not re-run after the `/2/2/22` rule was added (covered by a parser test only),
    which should remove the last invented date.
  - Still failing with model v3:
    - Salva: the model reads the widely spaced digits as `7 1 026`.
    - Bistiks: `P 09/26` is missed (small print on a busy pack).
    - Madame Loik: the `PROD:` line is misread.
    - Shawarma: the MFG line is misread as `0811/28...`.
    - `pouch_two_dates` and `uk_18sep`: failed before these changes too.

#### D. Model training (v4) – in progress
- **What:**
  - `training/textgen.py`: new `gen_code_line` / `code_date` generate the user's short code
    formats (`M 71026`, `MFG 021026 EXP 020627 09:02`, `P 09/26 E 05/27`, `06 10 25`,
    `06-Oct-25`, bare `71026`, batch lines such as `52WT18`).
  - `training/synth.py`: 20% of training lines come from `gen_code_line` (`CODE_LINE_P`); 40%
    of those use letter-spaced print (`widen_style`), as on the Salva pack. Word spaces in solid
    print grow with the letter spacing so they stay distinguishable.
  - `training/eval_formats.py`: two new test groups, "PK short codes (user formats)" and
    "PK short codes, wide-spaced".
  - Fine-tune started: `py -3.14 train.py --init runs/v3/best.pt --steps 1500 --lr 1e-3 --out
    runs/v4` (log: `training/runs_v4.log`). Expected to take about 4.5 hours on this CPU.
- **Why:** v3 never saw letter-spaced digits or the 4/5-digit codes during training.
- **Still to do when training finishes:**
  1. `py -3.14 eval_formats.py runs/v3/best.pt runs/v4/best.pt` (same images for both).
  2. If v4 is better: export with `export.py` and `export_onnx.py` (back up the v3 files first).
  3. `node scripts/test-real-photos.mjs`, `npm run test:quick`.
  4. Record the results here and update the README results table.
- **Review notes:** `gen_line` and `gen_label` are unchanged, so the saved test sets and the
  `evaluate.py` sets stay comparable. The validation set used during training now includes code
  lines, so v4's validation CER is not directly comparable with v3's log.

#### Files touched
`src/services/dateParser.js`, `src/services/robustRead.js`, `src/utils/dateUtils.js`,
`src/components/DateConfirmation.jsx`, `scripts/test-date-parser.mjs`, `training/textgen.py`,
`training/synth.py`, `training/eval_formats.py`, `training/realtest/web/` (6 photos +
`ground_truth.json`), `README.md`, `dist/` (rebuilt).

### 2026-11-11 – Added this change log
- **What:** Created `memory.md` to track changes for review.
- **Why:** User request: keep a record of every change so it can be reviewed.
- **Files:** `memory.md` (new)
- **Tested:** n/a (documentation only)

### 2026-11-11 – Put the project under git
- **What:** Ran `git init` (branch `main`), added `.gitattributes` so `*.pgm`, `*.onnx` and `*.traineddata` are treated as binary, and made the initial commit (no Claude co-author line).
- **Why:** User asked for the code to be pushed to GitHub.
- **Files:** `.gitattributes` (new), `.git/`
- **Tested:** `git log` shows one commit by Ahmad-Muavia. Not pushed yet, because the push needs the user's permission.
