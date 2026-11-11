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
- **Tests:** `npm run test:parser`, `npm run test:scan`, `npm run test:model` (~15 min),
  `npm run test:quick`, `npm run compare:engines`
- **Version control:** the project folder is not a git repository yet.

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

### 2026-11-11 – Digit-code date rules, day-first reading, DD/MM/YYYY, rotated photos, v4 training

**Status: code changes done and tested. Model v4 is still training (see section D); the app
still uses model v3 until v4 has been evaluated.**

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
