# ExpiryGuard – Smart Product Expiry Tracking

A local, browser-based prototype. Show a product to your laptop webcam and ExpiryGuard finds the
date code by itself, reads the **product name** and the **manufacturing / expiry / best-before
dates** from the same picture, and opens a review page where you confirm or correct them before
saving. Reading the picture happens entirely on your laptop. Products are saved either in an
optional **cloud database** (Supabase: your account, scan photos and scan history, on every
device; see [Cloud database](#cloud-database-supabase)) or, without one, in this browser only.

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

  In *Auto* mode both engines run in parallel. Dates come from the stronger result, and fields it
  missed are filled in from the other engine. The product name is suggested from the text read by
  both, and names of products you saved before are recognised.

## 1. Requirements

- **Node.js 18 or newer** (LTS recommended): download from https://nodejs.org and install with default options.
  Check with `node -v` and `npm -v` in a new terminal.
- A recent **Chrome, Edge or Firefox**.
- A webcam (built-in or USB).

## 2. Install and run

```bash
cd C:\Users\mahma\projects\expiryguard
npm install        # installs React, Vite, Tesseract.js, ONNX Runtime Web; copies their files into public/
npm run dev        # starts http://localhost:5173 and opens it in your browser
```

Other commands:

```bash
npm run build        # production build into dist/
npm run preview      # serve the production build
npm test             # all tests below (the model test takes ~15 min; npm run test:quick ~4 min)
npm run test:parser  # date-parser tests (Pakistani formats, ambiguity rules, OCR noise)
npm run test:inventory # dashboard numbers, tasks, CSV export, stock actions
npm run test:storage # storage layer (browser mode) and the scan-history record
npm run test:scan    # product-name suggestions, live auto-detect decisions, combining engines
npm run test:model   # model parity (JS + ONNX vs PyTorch) + end-to-end accuracy on held-out images
npm run compare:engines  # Tesseract vs trained model vs Auto (dates and product names)
```

Everything runs offline. `npm install` copies the Tesseract worker, WASM engine and English
language data (~11 MB) into `public/tesseract/`, and the ONNX Runtime WebAssembly files (~15 MB)
into `public/ort/`. If the Tesseract files are missing, Tesseract.js downloads them from its CDN
on the first scan instead. If ONNX Runtime cannot start, the model runs on its built-in
JavaScript engine (same results, about 6x slower).

## 3. Allowing camera access

1. Open the app at **http://localhost:5173**. Browsers only allow the camera on `localhost` or HTTPS,
   so an address like `http://192.168.x.x:5173` will not work.
2. Click **Scan New Product**. The browser asks to use your camera; click **Allow**.
3. If you clicked *Block* by mistake: click the camera/lock icon on the left of the address bar,
   set *Camera* to *Allow*, then press **Try again** in the app (or reload).
4. Windows: also check *Settings → Privacy & security → Camera* → "Camera access" and
   "Let desktop apps access your camera" are **On** and your browser is allowed.

## 4. How to use (demo flow)

1. **Dashboard → Scan New Product**. The camera starts and the model loads (a second or two).
2. **Show the product.** Hold the whole product in view, with the side that has the date code facing
   the camera, then turn it slowly. Text the model sees is outlined; lines containing a date turn
   green, and the status line says what was read ("Reading EXP 16/12/27… hold still").
3. When the same date has been read on two frames in a row, the app **continues automatically**. If
   only a manufacturing date is visible, it waits a few frames for the expiry date first. The
   picture is then read in full (both engines, product name and dates) in a few seconds.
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
   **Scan next product** goes straight back to the live camera.

## 5. Features

| Area | What it does |
|---|---|
| Dashboard | Inventory risk: cost and units expiring within 30 days, expired stock, charts by time to expiry and by category (click to filter), suggested actions, CSV export, sample stock for demonstrations |
| Action Center | Today's tasks, most urgent first; record units sold, removed, returned or received; mark tasks done; recent activity and recorded waste |
| Product catalogue | A barcode saved once fills in the name, category and unit cost the next time (searched in your saved products first, then online in Open Food Facts) |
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

### Cloud database (Supabase)

Optional. With it, products are saved in your account (PostgreSQL), together with the **photo** of each
scan and a **scan history** (what was read, what you saved, and which fields you corrected). Without
it, the app works as before with browser storage.

1. Create a free project at https://supabase.com (any name and region).
2. In the project: **SQL Editor → New query**, paste the whole of [`supabase/schema.sql`](supabase/schema.sql),
   and click **Run** (run it again after an update; it only adds what is missing). This creates the
   `products`, `scans` and `stock_actions` tables, the private `scan-photos` bucket,
   and the access rules (each user sees only their own data).
3. **Project Settings → API** (or the **Connect** button): copy the *Project URL* and the *anon* /
   *publishable* key.
4. Copy `.env.example` to `.env.local` in the project folder and fill in both values:
   ```
   VITE_SUPABASE_URL=https://xxxx.supabase.co
   VITE_SUPABASE_ANON_KEY=eyJ...
   ```
   Never use the `service_role` key here. `.env.local` is ignored by git.
5. Restart `npm run dev`. The app asks you to **create an account** / **sign in** (email + password).
   Products saved in this browser before are offered once: **Copy to my account** (the browser copy is
   kept as a backup).

What is stored:

| Table | One row per | Main columns |
|---|---|---|
| `products` | saved product | name, mfg_date, expiry_date, best_before_date (`YYYY-MM-DD` or `YYYY-MM`), quantity, barcode, batch_no, category, unit_cost, ocr_text, photo_path, scan_date, updated_at |
| `stock_actions` | stock change or finished task | product_id, action_type, quantity, note, created_at |
| `scans` | saved scan | source (camera / upload / manual), ocr_text, ocr_confidence, `detected` (what the app read), `saved` (what you saved), `corrections` (fields you changed: detected vs saved), candidates (every date found), warnings, photo_path |
| storage `scan-photos` | product photo | `<user id>/<product id>.jpg`, at most 1280 px |

The `scans` table is the real-world test data the project was missing: for example, in the SQL editor
`select corrections from scans where corrections <> '{}'` lists every date the app got wrong.

### SQL Server (SSMS)

Optional, for a Windows PC with SQL Server. Every product you save goes into a SQL Server table that
you can open in SQL Server Management Studio.

1. In `.env.local` in the project folder (copy `.env.example` if it does not exist), set:
   ```
   SQLSERVER_HOST=localhost
   SQLSERVER_DATABASE=ExpiryGuard
   ```
   Use `localhost\NAME` for a named instance. It signs in with your Windows login (no password), through
   *ODBC Driver 18 for SQL Server*.
2. Restart `npm run dev`. The database and the `Products` table are created on first use.
3. In SSMS, connect to the same server with *Windows Authentication* and run:
   ```sql
   SELECT ProductName, Quantity, MfgDate, ExpiryDate, DaysRemaining, Status
   FROM ExpiryGuard.dbo.Products ORDER BY DaysRemaining;
   ```

`DaysRemaining` and `Status` are calculated by SQL Server from today's date whenever the table is read.
Status is **Expired**, **Expires Today**, **Urgent** (1–7 days), **Expiring Soon** (8–30), **Safe**
(over 30) or **Unknown** (no date), as in the app. `StockCost` is quantity x unit cost, and
`dbo.StockActions` lists what was sold, removed, returned or received.

- Edits and deletions in the app change the table; changes made in SSMS show after reloading the app.
- Products saved in this browser before are offered once: **Copy to SQL Server**.
- While it is on, it is used instead of Supabase. Photos and scan history are not saved.
- It works only on this computer with `npm run dev` or `npm run preview`, not on the Vercel site.
- Tests: `npm run test:sqlserver` (uses a temporary database). Table: `database/sqlserver-schema.sql`.

#### Copying website scans into SQL Server

Products saved on the website (Supabase) can be copied to SQL Server on this computer:

1. Set `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` in `.env.local`, next to the `SQLSERVER_` lines.
2. Run `npm run sync:login` once and sign in with your website account. The password is not saved; the
   sign-in is kept in `%LOCALAPPDATA%\ExpiryGuard\supabase-session.json` (delete it to sign out).
3. While `npm run dev` runs, products are copied every minute. `npm run sync` copies them right away.

- One way only: nothing in Supabase is changed. Stock actions (the history) are not copied, only the
  resulting quantity.
- If a product was edited in both places, the newer edit is kept.
- Deletions are not copied. A product deleted from SQL Server does not come back.
- Only products saved while **signed in** on the website are in Supabase.
- Tests: `npm run test:sync` (stand-in Supabase server, temporary database).

## 6. Project structure

```
src/
  components/   Dashboard, CameraScanner (live auto-detect), DateConfirmation, DateField,
                ProductForm, ImageCropper, ProductTable, ProductCard, ProductDetails, AlertPanel, common
  pages/        Home, Scan, Products, Alerts
  services/     cameraService (getUserMedia), ocrService (Tesseract.js), dateCodeService (model in
                Web Workers), scanPipeline (runs the engines), combineResults (merges them),
                zoomRead (enlarges small date codes),
                productName (name suggestions), liveDetector (when a live date is confirmed),
                dateParser (date recognition, no UI), imageProcessing (canvas),
                storageService (cloud database or localStorage), supabaseClient, authService,
                reminderService, notificationService
  utils/        dateUtils (status/format), validators
  ml/           textRegions.js (finds text blocks in a whole photo), lineDetector.js (text lines),
                dateCodeReader.js (regions -> lines -> model -> words with boxes),
                ortEngine.js (ONNX Runtime inference), convnet.js (plain-JS inference, fallback),
                dateCode.worker.js (Web Worker)
public/models/datecode/   trained model: datecode.onnx (ONNX Runtime) + model.json/weights.bin (JS engine)
scripts/        copy-tesseract-assets.mjs (postinstall: Tesseract + ONNX Runtime files),
                test-date-parser.mjs, test-scan-logic.mjs, test-datecode-model.mjs, compare-engines.mjs
training/       Python: synthetic data generator, model, training, evaluation, export (JS + ONNX),
                test-set generators (close-ups, whole-product photos)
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
  `model.json` and `weights.bin` (they are part of the project; re-export them with
  `training/export_onnx.py` / `training/export.py` if deleted).
- *Small date codes on a photo of the whole pack*: when no clear expiry date is read, the app enlarges
  the area around the code and reads it again (a few seconds longer). Holding the camera closer and
  straight still gives the best result.
- *Sideways or upside-down photos*: an uploaded or captured photo in which no date is found is read
  again turned by ±10°, ±20°, ±30°, then 90°, −90° and 180°. The live camera only tries the small
  tilts, so hold the pack upright in front of the webcam.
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
- Without a cloud database (or with **Use without an account**), products are stored in this browser
  only. Clearing site data or using a private window removes them, and other browsers or profiles
  will not see them.
- *"The database tables are missing"*: run `supabase/schema.sql` in the Supabase SQL editor.
- *"Please confirm your email first"*: open the link Supabase sent, or turn off *Confirm email* in
  Supabase → Authentication → Sign In / Providers → Email (fine for a prototype).
- *Saved, but the photo upload failed*: the product and its dates are saved; check that the
  `scan-photos` bucket exists (it is created by `schema.sql`).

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

A fully convolutional CTC line recogniser (`training/model.py`, about 0.74 M parameters, 3 MB):
32-px-high line image → 9 convolution layers → one character distribution per 2 pixel columns
→ CTC decoding. Text lines are found first by classical image processing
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
   thin or sparse ones). Characters are then joined into line blobs.
3. **Make regions.** Each text line becomes a region. A single label letter set apart from its date
   (the `M` / `E` on bottles) is attached to its line. When two lines touch, the real line height
   is measured from the row profile.
4. **Read each region.** The region is cut out at full resolution and scaled to a standard text
   height. It then goes through the normal line detector and the model.
5. **Merge.** Lines are mapped back to photo coordinates. A line read twice by overlapping regions
   is kept once, but only if the text repeats or it is a weaker reading of the same line, so two
   closely printed lines both survive. Lines are put in reading order.

For a close-up (little text, a strip-shaped crop, or large text), the picture is also read as a
whole, as before, and the reading with more dates is kept. The model runs in four Web Workers with
ONNX Runtime Web: about 6x faster than the plain-JavaScript engine, and about 1 to 1.5 s for a
1280x720 camera frame.

The **live auto-detect** runs this on camera frames, one after another. A date is confirmed when two
consecutive frames give the same reading (`src/services/liveDetector.js`). The confirmed frame is
then read by both engines. The **product name** comes from the largest text on the pack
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
py train.py --steps 4000 --out runs/v1        # stopped at step 1250 (checkpoint runs/v1/last.pt)
py train.py --init runs/v1/last.pt --steps 3000 --lr 1.5e-3 --out runs/v2   # fine-tune, ~2.5 h on CPU
py evaluate.py runs/v2/best.pt                       # held-out synthetic lines (unseen seeds)
py export.py runs/v2/best.pt ../public/models/datecode
py export_onnx.py runs/v2/best.pt ../public/models/datecode/datecode.onnx   # for ONNX Runtime Web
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

Training: 4,000 steps in total (1,250 + 3,000 fine-tuning) × ~64 freshly generated images,
about 4.5 hours on a laptop CPU. Final validation character error rate: 4.3%.

**Held-out synthetic lines** (`py evaluate.py`, 1,500 lines per style, unseen seeds):

| Print | Character error rate | Lines read exactly | Lines whose dates are read exactly |
|---|---|---|---|
| Dot-matrix / inkjet | 4.9% | 60.3% | 76.7% |
| Solid | 1.8% | 79.7% | 91.7% |

**End to end** (`npm run test:model` / `npm run compare:engines`): finding text → OCR → date
parser, scored against the true dates. "Usable" = the correct date is selected, or offered for the
user to choose when DD/MM vs MM/DD cannot be decided from the label.

| Test set | Tesseract | Trained model | Auto (both, as in the app) |
|---|---|---|---|
| Real bottle photo + simulated webcam capture of it (4 dates) | 0% | **100%** | **100%** |
| Same two images inverted (light print on dark) | – | **100%** | – |
| 200 close-ups of date codes (372 dates) | 25.3% | 86.3% | 86.6% |
| 75 whole-product photos (141 dates) | 15.6% | 89.4% | **90.1%** |
| – of these: 40 with dot-matrix codes | | 92.0% | |
| – of these: 15 with the real bottle code pasted on | | 90.0% | |
| – the 75 shrunk to a 1280x720 webcam frame | | 83.7% | |
| **Product name** on the 75 whole-product photos (full name exactly right) | 40.0% | 77.3% | 77.3% |

Before whole-photo reading existed, the trained model read only 41% of the dot-matrix dates and 33%
of the real-code dates in the same whole-product photos, against 81–100% on crops. That was the
"works when I crop it, not on the full picture" problem.

Both inference engines reproduce PyTorch exactly (max. probability difference 5×10⁻⁷). In Chrome on
this laptop, a live camera frame is read in about 1 to 1.5 s. In the browser end-to-end tests (fake
webcam showing a whole package), the date was confirmed after about 4 s, and the review page with
name and dates appeared about 6 s after the camera started.
Note: in `compare:engines` Tesseract ran without the app's "enhance" pre-processing.


### Limitations

- The training images are synthetic. Accuracy on real photos depends on how closely they resemble
  the generated ones; real labels with unusual fonts, heavy glare or strong curvature may still
  fail. **Always check the dates before saving**: the app never saves without your confirmation.
- The whole-product test photos are synthetic too (only the pasted bottle code is real). The
  numbers above show the method works; they are not a measurement on real shelves.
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
