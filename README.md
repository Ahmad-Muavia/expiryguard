# ExpiryGuard: retail inventory and expiry loss prevention

ExpiryGuard follows every batch of a store from the delivery to the sale, and warns before stock expires.
A neural network trained for this project reads the printed dates from the camera picture, so nobody has
to type them.

- **Inventory Operator:** scans deliveries: barcode, then expiry date.
- **Shelf Staff:** puts stock on the shelf, records sales, carries out tasks.
- **Management:** approves discounts, returns and disposals; sees stock, sales, losses and reports.

Everybody has an own account and works on the same database. How it works inside:
[technical documentation](docs/PLATFORM.md). Cloud deployment:
[Supabase + Render guide](docs/DEPLOY.md). For the viva: [technology and viva guide](docs/ExpiryGuard_Viva_Guide.pdf).

| Where it runs | What it does |
|---|---|
| **Online:** https://expiryguard-m1jq.onrender.com | the whole platform on Render; every employee signs in from any device, data lives in Supabase (PostgreSQL) |
| **Local:** `npm run dev`, http://localhost:5173 | the whole platform on this laptop against SQL Server through SSMS ([setup](#sql-server-ssms)) |

**The scanner**

- **Whole-product pictures:** no cropping needed. Every block of text in the photo is found
  and read separately, the small date code as well as the large product name.
- **Automatic:** while the camera is on, frames are read continuously. When a date has been read
  the same way twice in a row, the app continues on its own.
- **Two local engines:**
  - **DateCodeNet**, a small neural network trained for this project on synthetic images of date
    codes in the formats used on products in Pakistan, including dot-matrix / inkjet print (see
    [section 8](#8-the-trained-date-code-model)). It runs in the browser with ONNX Runtime Web
    (WebAssembly).
  - **Tesseract.js** for normal printed text.

  In *Auto* mode both engines run in parallel. The trained model is much faster and normally reads
  the dates, which are shown as soon as they are certain. Tesseract mainly helps with the product
  name and fills in dates the model missed. Names of products you saved before are recognised.

## 1. Requirements

- **Node.js 22 or newer** (LTS recommended): download from https://nodejs.org and install with default options.
  Check with `node -v` and `npm -v` in a new terminal.
- A recent **Chrome, Edge or Firefox**.
- A webcam (built-in or USB).
- For the full platform on this laptop: Windows with SQL Server (Express is enough) and *ODBC Driver 18 for SQL Server*.
- For the online deployment: nothing to install locally (see [docs/DEPLOY.md](docs/DEPLOY.md)).

## 2. Install and run

```bash
cd expiryguard     # the project folder
npm install        # installs React, Vite, Tesseract.js, ONNX Runtime Web; copies their files into public/
npm run dev        # starts http://localhost:5173 and opens it in your browser
```

Other commands:

```bash
npm run build        # production build into dist/
npm start            # the full platform from dist/, without Vite, on http://localhost:8080
npm run demo:reset   # fill the demo store again (about a minute)
npm test             # all tests below (the model test takes ~6 min with the generated test sets, see section 8)
npm run test:parser  # date-parser tests (Pakistani formats, ambiguity rules, OCR noise)
npm run test:stock     # same product or not, deliveries, sales over batches, category analysis
npm run test:inventory # dashboard numbers, CSV export, stock actions
npm run test:storage # browser storage, as used by the online demo
npm run test:rules   # FEFO, recommendations, permissions
npm run test:platform # the whole server on SQL Server (uses temporary databases)
npm run test:pg       # the Postgres port: translator + migration + key queries on in-process pglite
npm run test:scan    # product-name suggestions, live auto-detect decisions, combining engines
npm run test:model   # model parity (JS + ONNX vs PyTorch) + end-to-end accuracy on held-out images
npm run compare:engines  # Tesseract vs trained model vs Auto (dates and product names)
```

Everything runs offline. `npm install` copies the Tesseract worker, WASM engine and English
language data (~11 MB) into `public/tesseract/`, and the ONNX Runtime WebAssembly files (~15 MB)
into `public/ort/`. The barcode reader's engine is part of the build. If the Tesseract files are
missing, Tesseract.js downloads them from its CDN on the first scan instead. If ONNX Runtime cannot
start, the model runs on its built-in JavaScript engine (same results, much slower). Only looking up
an unknown barcode in Open Food Facts needs the internet.

## 3. Allowing camera access

1. Open the app at **http://localhost:5173**. Browsers only allow the camera on `localhost` or HTTPS,
   so an address like `http://192.168.x.x:5173` will not work.
2. Click **Scan New Product**. The browser asks to use your camera; click **Allow**.
3. If you clicked *Block* by mistake: click the camera/lock icon on the left of the address bar,
   set *Camera* to *Allow*, then press **Try again** in the app (or reload).
4. Windows: also check *Settings → Privacy & security → Camera* → "Camera access" and
   "Let desktop apps access your camera" are **On** and your browser is allowed.

## 4. How to scan

In the full platform this is **Receive stock** of the Inventory Operator, with a longer form (cartons, cost,
price, supplier, place). The steps below use the names of the website.

1. **Dashboard → Scan product**. The camera starts and the model loads (a second or two).
2. **Show the product.** Hold the whole product in view, with the side that has the date code facing
   the camera, then turn it slowly. Text the model sees is outlined; lines containing a date turn
   green, and the status line says what was read ("Reading EXP 16/12/27… hold still").
3. When the same date has been read on two frames in a row, the app **continues automatically**. If
   only a manufacturing date is visible, it waits a few frames for the expiry date first. The review
   page opens with these dates, and the product name follows a moment later.
   - **Capture now** takes the picture immediately; untick *Auto-detect* to scan only manually.
   - **Upload Image** reads a saved photo (JPG/PNG/WebP) the same way.
4. Review: the form at the top is already filled in.
   - **Product name:** filled in from the largest text on the pack. Other suggestions are shown as
     buttons, and a product you saved before is suggested first.
   - *Date recognition status* shows what was found, from which label, and the OCR confidence.
   - *Detected dates* lists every date found, shown as **DD/MM/YYYY**. A date that could be read
     two ways (e.g. `05/03/2026`) is read **day-first** (05/03/2026 = 5 March) unless something on
     the label proves month-first; the other reading stays one click away. Use **Use as:
     Manufacturing / Expiry / Best before** to reassign a date.
   - Edit any field. Each date can be a **Full date** or **Month only** (e.g. `06/2027` is kept as
     June 2027, with no day invented).
   - Something missed? **Crop & read again** reads just the part you select, and **Rotate & read
     again** handles sideways text. **Scan again** returns to the camera.
5. **Confirm and Save Product**. It appears in **My Products**, and the dashboard updates.
   The camera is ready for the next product at once.
   A handheld barcode scanner works too: click the barcode box on the scan page and scan.

## 5. Features

The website and the scanner. For the platform see the [technical documentation](docs/PLATFORM.md).

| Area | What it does |
|---|---|
| Dashboard | Stock by time to expiry in cost or units. Click a number, a category or a day (or drag across several days) to filter everything; search, sort, page and export the list. A row opens a side panel with shelf life, history and a form to record sales, removals, returns and deliveries. Several batches can be removed at once |
| Product catalogue | A barcode saved once fills in the name, category, unit cost and units per carton the next time (searched in your saved products first, then online in Open Food Facts). The carton may have another barcode than the pack. **My Products → Import product list** adds products from a CSV file (from Excel: *Save as CSV*) before their first delivery |
| Deliveries | Cartons x units per carton = units. The same product with the same expiry date is added to that batch; another expiry date starts a new batch, so older stock keeps its own date. The form says what saving will do; **Undo** takes back the last one. A name read from the picture that matches a saved product is confirmed by a person first |
| Sales | A sale takes the batches that expire first, or only the chosen batch |
| Category Analysis | Units sold in the last 30 days, how long the stock lasts, what to order, what sells slowly, and what will probably expire unsold, per category and product. Needs recorded sales |
| Scan | Live webcam with automatic date detection (text outlined live, continues by itself), Capture now, camera switcher, photo upload, whole-picture reading with progress, crop/rotate & read again, raw OCR text |
| Product name | Suggested from the largest text on the pack (two-line names joined, packaging text such as ingredients/price/address ignored, both engines combined); products saved before are recognised |
| Date recognition | Pakistani label formats (day-first dates, DRAP `MM-YYYY`, `DDMMMYY`, bottle codes `M`/`E`/`P`). Labels MFG/MFD/Mfg. Date/DOM/Manufactured/PROD, EXP/Expiry/Expiration/Use by/Use before, BB/BBE/B.B/B.B.E/Best before, PKD/Packed on/Packing date; formats DD/MM/YYYY, MM/DD/YYYY, YYYY-MM-DD, DD.MM.YYYY, MM/YYYY, YYYY/MM, MMM YYYY, DD MMM YYYY, MMM DD, YYYY, 2-digit years, and MM/YY only next to a label. Digit codes without separators: see [Digit codes](#digit-codes-and-day-first-reading) |
| Ambiguity | Evidence first (another date on the label like `25/05/2025` proves DD/MM; or MFG must be before EXP). If nothing decides, the date is read **day-first (DD/MM/YYYY)**, says so, and offers the month-first reading to pick instead |
| Display | All dates are shown as DD/MM/YYYY (month-only dates as MM/YYYY) |
| My Products | Search, filter by status, view details (incl. original OCR text), edit, delete with confirmation |
| Status | Safe (>30 days), Expiring Soon (8–30), Urgent (1–7), Expires Today, Expired, Unknown. Recalculated live every time. Month-only expiry counts to the end of that month. If there is no expiry date, the best-before date is used |
| Alerts | Products needing attention, 30/15/7/1-day reminder groups, browser notifications (once per product per session) |

### Digit codes and day-first reading

All of these are read as **06/10/2025** (6 October 2025):
`061025`, `06-10-25`, `06/10/25`, `06.10.25`, `06 10 25`, `6 10 25`, `61025`, `06-Oct-25`,
`06/Oct/25`, `06.Oct.25`, `06Oct25`; and `1025`, `10 25`, `10/25` as **10/2025** (month only).

| Printed | Read as | Checks |
|---|---|---|
| 6 digits `061025` | DD MM YY | day 1–31 (and real for that month), month 1–12 |
| 5 digits `61025` | D MM YY | month 1–12; if the month is impossible, DD M YY (`16427` → 16/04/2027) |
| 4 digits `1025` | MM YY (month only) | month 1–12; if the month is impossible, D M YY (`6427` → 06/04/2027), flagged to check |
| 8 digits `06102025` / `20251006` | DD MM YYYY / YYYY MM DD | |

A digit code is only taken as a date next to a date label on the same line (`M`, `E`, `P`, `MFG`,
`EXP`, `BB`…), or, for 5 digits and more, when it stands alone on its line (the role is then
assumed and flagged). The year must be within 15 years of today. Batch numbers, prices and times are
not read as dates.

### SQL Server (SSMS)

1. Copy `.env.example` to `.env.local`. `SQLSERVER_HOST=localhost` is the default instance; use
   `localhost\NAME` for a named one. ExpiryGuard signs in with your Windows login, without a password.
2. Run `npm run dev`. The databases and tables are created on first use.
3. **Set up your store:** the first page asks for the store and your management account. The other
   employees sign up on the first page and you approve them under *Employees* (tick *Active: may sign in*),
   or you add them there yourself; then each chooses an own password at the first sign-in.
4. **Records of the earlier version** (table `dbo.Products`, or saved in the browser): *Settings* offers to
   copy them, with a backup to download. The originals are not changed.

**Demo store:** run `npm run demo:reset` once, then choose *Try the demo store* on the sign-in page. It has two
months of invented data in its own database, `ExpiryGuardDemo`. Users `operator`, `shelf`, `shelf2` and `manager`,
password `expiry-demo-1`. Run the command again to start over.

In SSMS:

```sql
SELECT * FROM ExpiryGuard.store.CurrentStock ORDER BY DaysRemaining;
```

Change stock only in the app: it keeps quantities, history and money consistent.

### Online deployment (Supabase + Render)

Live: **https://expiryguard-m1jq.onrender.com** — the same app, but the data lives in a
PostgreSQL database on Supabase. Set up once in the browser (store name + first management
account) and every employee signs in from their phone, tablet or laptop against the same data.

The server itself is written in T-SQL throughout. When `DATABASE_URL=postgres://…` is set, a
translator in [server/db-pg.js](server/db-pg.js) rewrites every query to PostgreSQL on the fly
(OUTPUT → RETURNING, CROSS/OUTER APPLY → LATERAL, SELECT TOP → LIMIT, DATEDIFF/DATEADD → interval
arithmetic, CONVERT(char(N), x, 23/126) → TO_CHAR, ISNULL → COALESCE, sp_getapplock →
pg_advisory_xact_lock, identifiers quoted so case is kept…). Full guide and the deploy steps:
[docs/DEPLOY.md](docs/DEPLOY.md). Design brief: [docs/ExpiryGuard_Cloud_Deploy.pdf](docs/ExpiryGuard_Cloud_Deploy.pdf).

Browsing the cloud data: use the Supabase **SQL Editor** on the project page, with the schema
set to `store`:

```sql
SELECT * FROM store."CurrentStock" ORDER BY "DaysLeft";
```

## 6. Project structure

```
src/
  components/   Dashboard, CameraScanner (live auto-detect), DateConfirmation, DateField,
                ProductForm, ImageCropper, ProductTable, ProductDetails, AlertPanel, common
  pages/        Home, Scan, Products, Analysis, Alerts
  services/     cameraService (getUserMedia), ocrService (Tesseract.js), dateCodeService (model in
                Web Workers), scanPipeline (runs the engines), combineResults (merges them),
                zoomRead (enlarges small date codes), robustRead (other angles),
                liveReader (reads the camera pictures one after another),
                productName (name suggestions), liveDetector (when a live date is confirmed),
                dateParser (date recognition, no UI), imageProcessing (canvas),
                storageService (the browser-only version),
                inventoryAnalytics (dashboard numbers), categoryAnalysis, barcodeService,
                catalogue (which batches are the same product), stockService (deliveries, sales, product list),
                reminderService, notificationService
  utils/        dateUtils (status/format), validators
  ml/           textRegions.js (finds text blocks in a whole photo), lineDetector.js (text lines),
                windowFilter.js (their heaviest step, in WebAssembly), imageTransforms.js,
                dateCodeReader.js (regions -> lines -> model -> words with boxes),
                ortEngine.js (ONNX Runtime inference), convnet.js (plain-JS inference, fallback),
                dateCode.worker.js (Web Worker)
  platform/     the pages of the full platform: menu, one file per page, tables, charts, export
shared/         platform.js: roles, FEFO, recommendations (used by server and pages)
server/         api.js (addresses, permissions), db.js (dispatcher), db-pg.js (Postgres + T-SQL translator),
                db-cloud.js (Azure SQL via mssql), services/ (stock, tasks, reports...), demo.js
database/       migrations/ (SQL Server, run by the server on first use)
                migrations-pg/ (PostgreSQL mirror used by the cloud deploy)
public/models/datecode/   trained model: datecode.onnx (8-bit, for ONNX Runtime) + model.json/weights.bin
                (32-bit, for the JS engine)
scripts/        copy-tesseract-assets.mjs (postinstall: Tesseract + ONNX Runtime files),
                test-date-parser.mjs, test-scan-logic.mjs, test-datecode-model.mjs, compare-engines.mjs
training/       Python: synthetic data generator, model, training, evaluation, export (JS + ONNX),
                8-bit version (quantize_onnx.py), test-set generators (close-ups, whole-product photos)
```

## 7. Troubleshooting

**Camera**
- *"Camera permission was denied"*: see section 3, then press **Try again**.
- *"No camera was found"*: connect a webcam and check Device Manager shows it.
- *"Camera is in use by another application"*: close Zoom/Teams/Camera app, then **Try again**.
- *"Camera access needs a secure page"*: use `http://localhost:5173`, not an IP address.
- Black video: choose a different camera in the *Camera* dropdown, or reload the page.

**OCR**
- *"The date-code model files are missing"*: `public/models/datecode/` must contain `datecode.onnx`,
  `model.json` and `weights.bin` (they are part of the project; get them back from Git if deleted).
- *Small date codes on a photo of the whole pack*: when no clear expiry date is read, the app enlarges
  the area around the code and reads it again, in photos and with the live camera. Holding the pack
  closer and straight still gives the best result.
- *Sideways or upside-down photos*: if nothing clearly read in a photo looks like a date or its label,
  it is turned by 90°, −90° or 180° until something does, and then read like any other. Print tilted by
  up to 30° is tried as well. The live camera only tries the small tilts, so hold the pack upright in
  front of the webcam.
- *The date is never outlined in green*: the date code is too small, blurred or reflecting light.
  Bring the side with the code a little closer (laptop webcams have fixed focus, so not closer than
  ~25 cm), tilt it to remove glare, and hold still for a moment. Very small print (< 2 mm) may not be
  readable from a whole-product distance; show just the code side, or use **Capture now** and then
  **Crop & read again** on the review page.
- *Wrong or missing product name*: pick another suggestion or type it. The next time you scan the same
  product, the saved name is suggested first.
- *Dot-matrix / inkjet codes* (dates made of separate dots, common on bottles, cans and cartons) are
  read by the trained date-code model; leave *Reading settings* on **Auto**. Dates corrected from OCR
  look-alikes are flagged for you to verify.
- *Scanning makes the laptop busy*: live auto-detect uses several CPU cores while the camera page is
  open. It pauses when the tab is hidden; untick *Auto-detect* to scan only with **Capture now**.
- *"OCR engine could not load its files"*: run `npm install` again (re-copies `public/tesseract`), or
  check your internet connection if those files are missing.
- If reading fails completely, use **Enter details manually**.

**Data**
- *No sign-in page on localhost*: check `SQLSERVER_HOST` in `.env.local`, then restart `npm run dev`.
- *"The database cannot be reached"* (local): start the *SQL Server* service (Windows: Services), then try again.
- *"The database cannot be reached"* (online): the Supabase project may have paused after 7 days of
  inactivity. Open <https://supabase.com/dashboard> once to resume; next request on the Render URL works.
- *The online URL is slow on the first request*: Render's free plan sleeps the service after 15 min of
  no traffic. The first request after a sleep takes ~30 s; the next ones are normal.
- *Forgotten password*: management sets a new first password under *Employees*.

## 8. The trained date-code model

Date codes on Pakistani products are often printed by continuous-inkjet or dot-matrix coders
(bottles, cans, cartons, tetra packs). Tesseract was trained on normal fonts and cannot read
those dotted characters reliably. ExpiryGuard therefore includes **DateCodeNet**, a small neural
network trained for this project. Training and evaluation run locally in Python, and inference
runs in the browser (ONNX Runtime Web, with a plain-JavaScript fallback), so nothing is sent
anywhere and no API key is needed.

### Training data (synthetic, generated locally)

No public dataset of Pakistani dot-matrix date codes exists, so the training images are
generated (`training/synth.py`, `training/textgen.py`):

- **Text** follows the label formats used in Pakistan:
  - day-first dates (`DD/MM/YY`, `DD-MM-YYYY`, `DD.MM.YY`), `DD MMM YYYY`, `DDMMMYY`;
  - DRAP-style month dates on medicines (`Mfg. Date: 01-2025`, `Exp. Date: 12-2027`);
  - `MMM-YY`, `MM/YYYY`, ISO dates;
  - bottle codes (`M 17/06/26` / `E 16/12/27`);
  - labels: `MFG`, `MFD`, `Mfg. Date`, `EXP`, `Expiry Date`, `Use Before`, `Best Before`, `BB`, `B.B.E`, `PKD`, `Packing Date`;
  - other tokens printed next to dates: batch numbers (`B.No.`, `BATCH`, `LOT`, `B 1207-1210`), prices (`MRP Rs.120`, `Retail Price Rs. 50/-`), times, volumes, plant codes and registration numbers.
- **Print styles:**
  - about 72% dotted: a hand-made 5×7 printer font with brand-specific variants (slashed zero, flagged 1, "b"-shaped 6, straight 7…), plus TrueType fonts sampled onto a printhead lattice of 7–16 dots;
  - the rest solid fonts.
- **The dot simulator** mimics how inkjet coders fire: vertical strokes are separate dots, horizontal strokes merge into dashes. It also varies dot size, ink bleed, missing dots and wobble.
- **Camera effects:** skew, italic shear, bottle curvature, blur, motion blur, noise, JPEG artefacts, glare, uneven lighting, coloured packaging, light print on dark surfaces, and fragments of neighbouring lines.
- **Data volume:** every training batch is newly generated, so the model never sees the same image twice.

### Model

A fully convolutional CTC line recogniser (`training/model.py`, about 0.74 M parameters):
32-px-high line image → 9 convolution layers → one character distribution per 2 pixel columns
→ CTC decoding. The browser uses a version with 8-bit weights (`training/quantize_onnx.py`): 0.8 MB
instead of 3 MB and about 1.6x faster, with almost the same accuracy (see *Results*). Text lines are found first by classical image processing
(`src/ml/lineDetector.js`, top-hat ink map + deskew + projection profile). When two lines may
be printed very close together, both "one line" and "two lines" are recognised and the model's
confidence decides.

### Reading a whole product photo

The line detector expects a crop that contains only text. On a photo of a whole package, the
product name, a paragraph of ingredients and the small date code would all end up in one profile,
and the big graphics would drown out faint dotted print. So `src/ml/textRegions.js` first does what
a person does when cropping:

1. **Find print.** A morphological top-hat is run in both polarities at ~1000 px. It responds to
   strokes and dots, but not to the soft or straight edges of package graphics, so a date code
   touching a coloured shape is still found.
2. **Clean up.** A noise-adaptive threshold is applied, and edge-like components are dropped (long,
   thin or sparse ones). Characters are then joined into line blobs. A second pass with a stricter
   threshold adds the lines that the texture of cardboard or cloth had tied together.
3. **Make regions.** Each text line becomes a region. A single label letter set apart from its date
   (the `M` / `E` on bottles) is attached to its line. When two lines touch, the real line height
   is measured from the row profile.
4. **Read each region.** The region is cut out at full resolution and scaled to a standard text
   height. It then goes through the normal line detector and the model.
5. **Merge.** Lines are mapped back to photo coordinates. A line read twice by overlapping regions
   is kept once, but only if the text repeats or it is a weaker reading of the same line, so two
   closely printed lines both survive. Lines are put in reading order.

For a close-up (little text, a strip-shaped crop, or large text), the picture is also read as a
whole, and the reading with more dates is kept. The model runs in four Web Workers with ONNX Runtime
Web; three of them already read lines while the first is still searching for more.

**Zoom.** On a photo of a whole pack the date code is often only 15 to 25 px high. If the first
reading gives no certain expiry date, `src/services/zoomRead.js` does what a person does and looks
closer: small overlapping windows around the place where a label or something date-like was seen are
enlarged and read one by one, and vote. It stops as soon as more windows would not change the result.
For dates stamped across small print, thin strokes are removed first.

**Live auto-detect** (`src/services/liveReader.js`) reads camera pictures one after another in the
same way, zoom included. Once a date was seen, the next pictures are first read only at its place,
which is quick. The same reading twice confirms it (`src/services/liveDetector.js`); a date in the
past could be the manufacturing date, so its expiry label has to be read twice as well.

**Sideways photos.** In the wrong position the model reads only nonsense, with low confidence. So if
nothing clearly read looks like a date or its label, the photo is read turned by quarter turns until
something does, and the whole analysis continues the right way up (`src/services/robustRead.js`).

The **product name** comes from the largest text on the pack
(`src/services/productName.js`):
- packaging text (ingredients, net weight, price, address, storage advice) is pushed down;
- two stacked lines of similar size are joined;
- letter-like digits the model reads inside words are fixed (`FO0DS` → `FOODS`);
- when both engines read a line, Tesseract's spelling is used unless it cut part of it off;
- names of products saved before are matched word by word.

### How it was trained and tested

```bash
cd training
py -m pip install -r requirements.txt       # on this laptop: py -3.14 (Python 3.14 has the packages)
py train.py --steps 4000 --out runs/v1        # stopped at step 1250
py train.py --init runs/v1/last.pt --steps 3000 --lr 1.5e-3 --out runs/v2   # fine-tune, ~2.5 h on CPU
# v3: further fine-tuning; v4: 1500 steps from v3 with short and widely spaced codes (worse on real photos, not used)
py train.py --init runs/v4/best.pt --steps 1000 --lr 8e-4 --out runs/v5     # the version in the app
py evaluate.py runs/v5/best.pt                       # held-out synthetic lines (unseen seeds)
py export.py runs/v5/best.pt ../public/models/datecode
py export_onnx.py runs/v5/best.pt datecode_float.onnx                        # 32-bit ONNX model
py quantize_onnx.py datecode_float.onnx ../public/models/datecode/datecode.onnx   # 8-bit, used by the app
py make_testset.py                                   # held-out close-ups of date codes
py make_fullscenes.py                                # held-out whole-product photos
cd .. && npm run test:model && npm run compare:engines
```

Test data:

- **Training/validation images** are generated with time-based seeds, plus a fixed validation seed used to pick the best checkpoint.
- **Held-out test sets** use different fixed seeds and were never used for training or model selection.
- **The real bottle photo** in `training/realtest/` was supplied by the user and never used for training.
- **Whole-product photos** (`make_fullscenes.py`, 75 images) show invented products: a large product
  name (one or two lines), a tagline, ingredients, net weight, price, a barcode and coloured package
  graphics, with the date code printed small somewhere on the pack (13–30 px text). The photos have
  slight rotation, blur, noise and JPEG artefacts. 40 have synthetic dot-matrix codes, 20 have solid
  print, and 15 have the **real** bottle code pasted onto the package.

### Results

The app uses version 5; each version was fine-tuned from the one before. Validation character error rate: 3.9%.

**Held-out synthetic lines** (1,500 lines per style, seeds of `evaluate.py`, measured on 2026-12-29 with the 8-bit
model of the app; the 32-bit version differs by 0.1 points or less in character errors):

| Print | Character error rate | Lines read exactly | Lines whose dates are read exactly |
|---|---|---|---|
| Dot-matrix / inkjet | 5.8% | 57.9% | 79.0% |
| Solid | 1.9% | 81.3% | 92.4% |

**End to end** (`npm run test:model` / `npm run compare:engines`): finding text → OCR → date
parser, scored against the true dates. "Usable" = the correct date is selected, or offered for the
user to choose when DD/MM vs MM/DD cannot be decided from the label.

| Test set | Tesseract | Trained model | Auto (both) |
|---|---|---|---|
| Real bottle photo + simulated webcam capture of it (4 dates) | 0% | **100%** | **100%** |
| Same two images inverted (light print on dark) | – | **100%** | – |
| 200 close-ups of date codes (376 dates) | 30.3% | 88.8% | **89.4%** |
| 75 whole-product photos (141 dates) | 12.1% | **86.5%** | **86.5%** |
| – of these: 40 with dot-matrix codes | | 91.9% | |
| – of these: 15 with the real bottle code pasted on | | 90.0% | |
| – the 75 shrunk to a 1280x720 webcam frame | | 87.9% | |
| **Product name** on the 75 whole-product photos (full name exactly right) | 41.3% | 85.3% | 81.3% |

In an early version without whole-photo reading, the trained model read only 41% of the dot-matrix dates and 33%
of the real-code dates in the same whole-product photos, against 81–100% on crops. That was the
"works when I crop it, not on the full picture" problem.

The plain-JavaScript engine reproduces PyTorch exactly (max. probability difference 5×10⁻⁷). The
8-bit model used by ONNX Runtime Web reads the same text with the same error rates.
Note: in `compare:engines` Tesseract runs without the app's "enhance" pre-processing, and the closer
look (zoom) is not included.

**Photos of real packs.** Five photos of real packs (medicine boxes, food, a bottle) were used to
develop the zoom; they are not in the repository. The results below show what works on them. They are
not an independent test.

| | Dates read |
|---|---|
| 45 versions of them (straight, tilted, dimmed, blurred, larger, smaller, webcam size) | 44 of 45 expiry dates, 79 of 81 dates in total, none wrong |
| The same photos lying sideways or upside down (60 pictures) | 59 of 60 expiry dates, 106 of 108 dates in total, none wrong |

**Speed** in Edge on this laptop (i7-1355U), until the dates are on screen. The previous version
and this one read the same pictures in turns, because the speed of a laptop varies:

| | Before | Now |
|---|---|---|
| The five photos | 1.9 to 11.1 s, on average 4.0 s | 0.8 to 2.8 s, on average 1.6 s |
| A photo lying sideways or upside down | nothing found after 10 to 14 s | 2.2 to 3.9 s |
| A photo without any date | 8.9 s | 6.8 s |
| Live camera (simulated webcam video of the five packs, 1280x720) | nothing found within 14 s | 1.4 to 3.3 s; the hardest one 8 to 9 s |

### Limitations

- The training images are synthetic. Accuracy on real photos depends on how closely they resemble
  the generated ones; real labels with unusual fonts, heavy glare or strong curvature may still
  fail. **Always check the dates before saving**: the app never saves without your confirmation.
- The whole-product test photos are synthetic too (only the pasted bottle code is real). The
  numbers above show the method works; they are not a measurement on real shelves.
- The live camera was tested with simulated webcam videos of real packs, not with a real webcam.
- The product name is a suggestion: stylised logos, names printed in Urdu, or a name smaller than
  other text on the pack will need typing (once; the next scan of the same product suggests the
  saved name).
- A laptop webcam has fixed focus: a very small date code may not be readable while the whole
  product is in view. Bring the date side closer, or use Capture now + Crop & read again.
- Urdu labels (تاریخ تیاری / تاریخ اختتام) are not read. Only Latin-script codes are, which is how
  dates are printed on almost all packaged goods in Pakistan.
- Ambiguous numeric dates (`05/03/2026`) are resolved from evidence on the label when there is any
  (another date that can only be DD/MM, or manufacturing-before-expiry). Otherwise they are read
  day-first, as printed in Pakistan. An imported pack that prints month-first (US style) with both
  numbers 12 or less will therefore be read wrongly unless you pick the other reading on the
  review page.
