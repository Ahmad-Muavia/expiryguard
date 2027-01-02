# ExpiryGuard contribution starter pack

Target: Ahmad-Muavia/expiryguard (React, Vite, Tesseract.js 5, Supabase). The public README and package.json were reviewed; the complete source tree could not be downloaded. These are isolated implementation modules, not a verified patch to the application. No existing files are overwritten. Do not describe them as integrated features until wired and tested.

| Folder | Feature | Integration needed |
|---|---|---|
| contributions/export | Excel-compatible CSV and browser Print/Save as PDF | Add two buttons on My Products; pass normalized records |
| contributions/barcode | Retail barcode detection, checksum, optional Open Food Facts lookup | Pass captured image; present suggested name for confirmation; manual input fallback |
| contributions/urdu | English + Urdu OCR with digit normalization | Add opt-in OCR mode; pass image; send text to existing date parser; test Urdu labels and local language assets |
| contributions/batch | Sequential multi-image scan queue with progress and errors | Add multiple file input; pass current single-image recognition function; review each result before saving |
| contributions/email | Reminder selection and server-only Resend sender | Connect authorized, opted-in user records; configure durable claim/release, scheduler and verified sender; do not import into frontend |

## Normalized data contract
`{id, name, manufacturingDate, expiryDate, bestBeforeDate}`. Date strings for email must be valid YYYY-MM-DD. Adapt these names to the actual repository storage schema; do not change existing stored records. Month-only dates are intentionally skipped by the email module until the app's end-of-month rules are connected. CSV exports are not native XLSX files; PDF uses the browser print dialog. Barcode detection depends on browser support and lookup requires internet; product metadata may be missing. Urdu language data is downloaded by Tesseract unless configured locally. Batch mode processes one product per image, not multiple objects within one photo.

## Examples (inside existing React handlers)
```js
import { downloadCsv, printReport } from './contributions/export/export.mjs';
// Adjust relative path to the importing file.
// downloadCsv(normalizedProducts); printReport(normalizedProducts);
```
```js
import { readBarcode, lookupProduct } from './contributions/barcode/barcode.mjs';
// const [code] = await readBarcode(image);
// if (code) { const suggestion = await lookupProduct(code); /* show suggestion */ }
```
```js
import { readUrduAndEnglish } from './contributions/urdu/urdu.mjs';
// const {text, confidence} = await readUrduAndEnglish(image);
// Feed text to the existing parser and review UI.
```
```js
import { scanBatch } from './contributions/batch/batch.mjs';
// const results = await scanBatch(input.files, existingRecognizeFunction, setProgress);
// Show results for individual review. Do not save automatically.
```
Email: run on a trusted server, never in browser code. `sendReminders` accepts `{recipient, products, today, claim, release, apiKey, from}`. `claim` must atomically reserve the unique key in persistent storage and `release` must remove failed claims for retries. Use a verified sender, opt-in and unsubscribe, authorization per user, server secrets, and daily scheduler. Production delivery needs retry/reconciliation for interrupted requests. No real email was sent.

## Test
From repository root run `node scripts/test-contributions.mjs`. Standalone tests passed with Node 22. Browser features, Urdu OCR, live API, actual email delivery and the existing application build were not tested here.

## Git workflow (PowerShell)
From your existing local clone, check `git status` and ensure your work is saved. Run `git switch main`, `git pull --ff-only`, `git switch -c feature/optional-expiry-tools`. Copy the contents of this ZIP into the repository root. Run standalone tests. Review the files and integrate the relevant handlers before claiming complete features. Commit with your own GitHub-linked email. Use `git add contributions scripts/test-contributions.mjs README-CONTRIBUTIONS.md`, `git commit -m "Add optional expiry tracking feature modules"`, `git push -u origin feature/optional-expiry-tools`. If origin is read-only, push to your fork instead and open a pull request targeting Ahmad-Muavia/expiryguard:main. Ask Ahmad to review and merge. Do not commit secrets or pretend the integration has been tested.
