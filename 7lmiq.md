# Pharmacy 3D: handoff review and build guide

Repository: https://github.com/CyberSec-TN/Pharmacy-3d-systems-
Commit reviewed: `224f7202378337cc81d33dafb22a1ddeebd60c17`
Review date: 2 December 2026
Review type: read only. No application code was changed, committed or pushed.
Purpose: give a new owner enough context to run the system, judge its faults and plan the five requested features.

Every file and line in this document was opened at the commit above. The earlier audit was treated as a claim and rechecked. Where a claim did not hold, this document uses the corrected fact. Where behaviour was not exercised, the text says unverified.

## Review of 2026-12-10 (read first)

A full read of `main` at `d1380d9` plus a full test run (160/166). Fixed on branch `fix/review-2026-12-10`:

1. **Sync could delete records for every till.** Sync bookkeeping lived in localStorage, the data in IndexedDB. A failed or interrupted IndexedDB save after a pull left the bookkeeping ahead of the data, and the next push sent the missing records as deletions. The bookkeeping is now saved in the same IndexedDB transaction as the data (`store.js`, `setSyncMeta`). A till whose saved data is unreadable no longer syncs at all. Test: `tests/sync-durability.spec.mjs`.
2. **Stock moves could be counted twice.** Moves now go through an outbox saved before sending and are re-sent with the same ids after a failure or restart; the server ignores ids it has. The bookkeeping is no longer capped by the 5 MB localStorage limit. Test: `tests/sync-durability.spec.mjs`.
3. **Slower with every month of history.** Sales and the audit trail are stored one IndexedDB record per month (`sales:YYYY-MM`, `audit:YYYY-MM`); a save writes only months that changed (a sale with one year of history: about 80 ms, was about 210 ms). Sync caches the hash of records that are never changed in place and skips the push walk when nothing changed. Refunds now replace the sale object instead of editing it. Older data loads and moves to months on the first save. Test: `tests/storage.spec.mjs`.
4. **Deleting a customer erased their debt.** Refused while the balance is not zero, needs a pharmacist, writes an audit line. The server no longer lets a cashier delete any record.
5. **Invoices changed prices silently.** A cost or price change above 30%, or a sale price below cost, is shown for confirmation before booking. The second OCR pass is now `ara+eng` (Arabic first), and Arabic invoices get a third, Arabic-only pass used for drug names: Arabic sample header 1/4 → 2/4, names 1/3 → 2/3, English unchanged. Date and total on the Arabic sample are still not read.
6. **Month-only expiry dates.** `06/2027`, `2027-06`, `6/27`, `EXP 06-2027` now mean the last day of the month in invoices (they were dropped) and spreadsheets (they were the 28th). The invoice's own date still needs a full date.
7. **Server traceability.** Every row written through `p3d_push_*` records `author` (the signed-in account, set by the database). A device can no longer mark a row as `server`; till audit lines keep their own device id.
8. **Bulk price editor** now writes the drug's price history.
9. **Sign-in flake.** The till focused its search box behind the sign-in screen at start-up, so typing (and Playwright's fill) could land behind it. Nothing behind the sign-in or lock screen takes focus now. This was the cause of three consistently failing tests.
10. A new drug from an invoice needs its sale price (it used to be priced at cost).
11. The service worker keeps a cached page with its cached code for a minute, so a slow network cannot start the app with mixed old and new files. Cache version `p3d-review-1`.

**Database:** run `supabase/migrations/20261210_review.sql` (adds `author` columns and replaces the three `p3d_push_*` functions). It was checked against PostgreSQL 16 with `tests/db/stub.sql`: schema applied twice, then the migration, then the cashier and pharmacist cases. `tests/db/verify.mjs` was not run (it needs Docker and a Windows shell).

**Not in this repository:** the `logs/*.md` files this document points to, except `logs/w6-invoice.md`, were never committed. Treat references to them as unavailable.

**Still open, owner decisions:** a size limit on a cashier's stock reductions (now traceable by `author`, not limited), and questions 1–20 below.

## Status at handoff, 2026-12-03

Read this before section 1. It says what is done, what is not, and what to do next. The rest of the document keeps its original review wording; where a fault is now fixed, section 6 says so.

### Where the code is

At the end of the shift (2026-12-03) everything was merged into `main` and pushed to GitHub on the user's instruction, including three branches that were **not finished checking**: `feat/video-layout` (merge `a1005c5`), `feat/trials` (merge `bb1ffd1`) and `feat/invoice` (merge `f474c2d`). Treat those three as unverified code that is already in `main`. See "Merged without full checks" below. No full test suite and no `test:db` run has been done on the combined `main`; only `node --check` on every JS file passed.

`main` holds five lanes that were reviewed and tested before merging:

| Lane | Covers | Logs |
|---|---|---|
| Correctness | F-03, F-10, F-11, F-13, F-14 | `logs/w2-correctness.md`, `logs/r2-correctness-review.md` |
| 3D look | Feature 1, F-08, F-12, F-16 | `logs/w3-3d-look.md`, `logs/r3-3d-review.md` |
| Security | F-01, F-02, F-04, F-05, F-06, F-07, F-15, F-16, then a follow-up on visible cashier refusals and hidden cashier controls | `logs/w1-security.md`, `logs/r1-security-review.md`, `logs/r1b-security-review.md` |
| Scanning | Feature 2, F-09 | `logs/w4-scanning.md`, `logs/r4-scanning-review.md` |
| Linked barcodes | F-10 follow-up: one canonical `barcodes` shape both ways, and a barcode edit or cashier quick add needs a pharmacist | `logs/w4b-barcodes-sync.md`, `logs/r4b-barcodes-sync-review.md` |

`logs/c1-integration.md` checked the four lanes together. It found no cross-merge defect.

F-11 needs a note. The review said the refund cap added prior refunds instead of subtracting them. That was wrong: the base expression `sale.total - sum(-x.total)` was already algebraically the same. The code now adds signed totals, which reads better but changes no behaviour, and a two-part refund test pins the result. Do not treat F-11 as a money bug that was fixed.

### Test evidence on main

The last full suite on the security branch at `--workers=1` was 101 passed, 0 failed. `npm run test:db` was 45/45 on a fresh schema.

The suite is not stable at high parallelism on a busy machine. Observed failures:

- `tests/scanning.spec.mjs` reader timing test failed once at 4 workers, then passed alone and 16/16 at 1 worker (`logs/c1-integration.md`).
- `tests/medium.spec.mjs` startup failed once at 4 workers, then passed alone and five times in a stressed rerun (`logs/w4b-barcodes-sync.md`).
- `logs/w7-video-layout.md` records 102 passed, 1 failed at 2 workers.

Use `--workers=1`, or `--workers=2` on an idle machine. Treat a lone timing or startup failure at higher worker counts as a flake only after that test passes alone.

Branch test counts differ because features add tests: 102 on `fix/barcodes-sync`, 104 on `feat/trials`, 102 plus one failure on `feat/video-layout`.

### Merged without full checks

These three were merged into `main` at shift end on the user's instruction, before the checks listed as "still missing" below were done. The branches are also on GitHub at the heads shown. Conflicts resolved at merge time: `tests/fixtures.mjs` kept the any-loopback-port CSP relaxation; `index.html`, `js/app.js` and `sw.js` kept both the video-layout and invoice additions; the service-worker cache version became `p3d-merged-4` so devices refresh. Check those hunks first.

| Branch | Head | What it adds | State |
|---|---|---|---|
| `feat/trials` | `a677257` | Feature 5: operator-issued 7-day trial codes bound to an email, one trial per account and email, database-enforced expiry and quotas, operator-only cleanup | Review `logs/r5-trials-review.md` was accept with fixes. Commit `dc4cabf` fixes F1 to F5; the state is recorded in `logs/w5-trials.md` under Handoff state. Branch checks: trial spec 8/8, security + sync + trial 41/42 (one role-demotion timeout, 3/3 alone), `test:db` fresh 45/45, trials 55/55, base 6/6, catalog 57=57, not under `heavy.lock`. Still missing: a full suite run and a re-review of the fixes. It stays unmerged today. |
| `feat/video-layout` | `5e87a63` | Feature 3: on-device frame sampling and barcode reading, review table, apply to shelves with undo, no paid vision | Review `logs/r7-video-layout-review.md` was accept with fixes. Commit `e209501` fixes all R7 findings: native and ZXing results on every frame merged by value, cancel on close through an `AbortSignal`, numbered frame boxes, test gaps. Layout-video spec was red 7/11 at `a62f1f9` and green 11/11; layout-video plus security 35/35 at two workers. Still missing: a re-review of the fixes, a full suite at `--workers=1`, `test:db`, a phone-width visual check, and a real shelf video. |
| `feat/invoice` | `60081c7` | Feature 4: invoice photo OCR on device, review table, receive through the normal stock path, supplier and price history | Not reviewed. Its log is `logs/w6-invoice.md` on the branch, not in the shared logs folder. Checks: invoice 5/5, invoice-ocr 2/2, full suite 106/106 at `--workers=1` before the merge, targeted 57/58 after (one security role-refresh timing flake, passed alone). Still missing: the review, a post-merge full suite, and `test:db`. |

`feat/invoice` uses vendored Tesseract, 17.6 MB of assets loaded only when someone opens the invoice screen. On a clean printed sample English was strong (88 confidence, all header and line fields right) and Arabic was weak (2 of 4 header fields, 16 of 18 line fields, 2 of 3 names). Two passes take about 18 seconds per photo in the test browser. Handwriting is untested.

### Remaining work, in order

1. Re-review the two fix commits: `e209501` on `feat/video-layout` and `dc4cabf` on `feat/trials`. Neither set of fixes has been reviewed. Both reviews accepted with fixes, so the re-review is the gate that closes them.
2. Give `feat/invoice` the same Hy4-style review the other branches had. It has not been reviewed at all.
3. These three are already merged (see above). Fix any review finding on `main` directly, on a short branch merged with `--no-ff`.
4. On combined `main`: full suite at `--workers=1`, `npm run test:db`, and `node --check` on every JS file. This has not been done yet; expect some failures from the merge and fix them before anything else.
5. Run the migrations on the real Supabase project in one maintenance window, and update all devices in that window. Do not leave a device on the old client against the new schema.
6. Rotate every PIN and recovery code that synced to the old shared project. The security work stops new exposure; it cannot undo the old one.

Do not deploy `main` to a real pharmacy before steps 1 to 4 pass. The database work in step 5 is the only step that touches live customer data.

### Owner questions

One list, deduplicated from the work logs. None of these blocks the review fixes or the merge order; several block the release.

Money and stock:

1. May a pharmacist override the short-stock block on checkout, for a counted stock correction?
2. Cashier credit amounts and negative stock moves have no size limit. What limits do you want?
3. Audit rows are immutable for cashiers but not for owners and pharmacists. Is that intended?

Visibility and access:

4. Should cost and margin be visible to every shop member, or only to owners and pharmacists?
5. Which accounts are trials operators? Each needs a row in `p3d_operators`, added by the database owner.
6. Should operators get an in-app screen for issuing and converting trials, or is `supabase/operator.sql` in the SQL editor enough?

3D:

7. `auto` picks a high preset on capable tills. Is that what you want, or should a shop opt in to high quality?

Trials:

8. Are a 7-day trial and a 14-day unused-code life the right pair?
9. Are the limits right: 200 medicines, 1000 saved rows, 3000 stock moves, 256 KB per row?
10. After payment, should conversion stay a manual SQL step, or should a billing integration do it?
11. After the 14-day grace, should trial data be archived instead of deleted?
12. If a customer changes email, should the one-trial block follow the old address, the new one, or both?

Video layout:

13. Is one face-on shelf per clip acceptable? The app asks the pharmacist to choose the shelf and cannot detect it without a vision model.
14. Should the chosen frames be kept as local evidence? They are currently held in memory only, because shelf images show layout and prices.

Invoices:

15. How long should invoice photos be kept, and should an owner be able to delete an invoice and its photo?
16. Invoice records sync to Supabase by default; photos do not. Is that right?
17. A corrected invoice with the same supplier and number can be booked again after a warning. Should it replace the first record instead?
18. For a new drug with no printed sale price, the app uses cost. Should it ask for the price before confirm instead?

Paid vision:

19. Both video and invoices now run local only. Do you want a paid vision provider for Arabic and handwriting, with what monthly cap per shop, and who holds the key?

Deployment:

20. Which maintenance window should the migrations and the all-device update use?

`docs/LEAD-DECISIONS.md` records the technical decisions taken inside the code, with the reversal path for each. `SECURITY.md` records the trust boundary: the database is the gate, and local PIN approval is a convenience, not a boundary.

## Contents

- Status at handoff, 2026-12-03 (read this first)
1. What this system is
2. How it is built
3. Get it running
4. Run the tests
5. Decisions made during the review
6. Known faults
7. Requested features
8. What to do next
9. Open for the business owner
10. Confidence and limits

## 1. What this system is

Pharmacy 3D is a browser point of sale for a pharmacy. A cashier scans or types a drug, sees cost, price and profit, sells it, and can find the same drug in a 3D model of the shop. The interface is English and Arabic with a right-to-left layout. Prices use the Iraqi dinar.

It is a prototype with real depth: stock batches with expiry, returns, customer credit, supplier orders, deliveries, cash counts, backups, staff PINs, and optional cloud sync.

The app has no build step. It is static files served by any web server.

## 2. How it is built

### Stack

- Vanilla JavaScript ES modules. No framework, no bundler, no package install for the app itself.
- Three.js for the 3D shop. The copy is vendored in `vendor/three.module.js`.
- IndexedDB for data, with localStorage as a fallback. Database name `pharmacy3d-data`, object stores `main` and `photos`; the state object sits under key `state` in `main`.
- Supabase for optional accounts and sync. Postgres, REST and Auth.
- Plain DOM templates with an `esc()` helper. GSAP, Flip and Lenis for motion.
- Playwright for tests.

### Entry points

`index.html` is the only page.

- Lines 17 to 27 run a small inline script that applies the saved theme and language before paint.
- Line 224 loads `js/app.js` as a module.
- Lines 225 to 228 load the motion libraries and `js/motion.js`.
- `sw.js` registers a service worker. Cache name `p3d-accounts-1` at line 3.

The 3D code is split out and loaded on demand by `js/lazy3d.js`. The till starts without Three.js.

### Folder map

| Path | What is there |
|---|---|
| `js/app.js` | Navigation, sales screen, cart, checkout, scan-pharmacy mode, 3D orchestration |
| `js/store.js` | State, stock batches, checkout, returns, customers, orders, backups, persistence |
| `js/scene3d.js` | Three.js scene, shelves, picking, fly-to, walk path, heatmap, quality control |
| `js/packages3d.js` | Generated drug packages and label textures |
| `js/scanner.js` | Keyboard-wedge scanner detection and camera barcode reading |
| `js/gs1.js` | GS1 DataMatrix parsing |
| `js/cloud.js` | Supabase accounts, session, REST calls, role cache |
| `js/cloud-config.js` | Built-in Supabase URL and publishable key |
| `js/cloud-sql.js` | The setup SQL as a JavaScript template string |
| `js/account-ui.js` | Sign-in, shop picker, device linking |
| `js/sync.js` | Push, pull, stock moves, sync loop |
| `js/sync-ui.js` | Sync setup screen |
| `js/staff.js` | Local PIN logins, lock screen, pharmacist approval |
| `js/orders.js` | Suggested orders, send, receive |
| `js/importer.js` | Excel and CSV import with English and Arabic headers |
| `js/dialogs.js` | Add and edit drug form, photo shrinking |
| `js/layout-editor.js` | Dragging and editing shelves in 3D |
| `js/shelf-flyout.js` | Live slot mini-map in the side rail |
| `js/themes.js` | Seven colour themes, including coral |
| `js/i18n.js` | English and Arabic strings, bilingual search |
| `supabase/schema.sql` | Tables, functions, row level security, grants |
| `tests/` | Playwright specs, fake Supabase, static test server |
| `vendor/` | Three.js, OrbitControls, ZXing, XLSX, JsBarcode, QR code, GSAP, Flip, Lenis |

### Data model

`js/store.js` keeps one state object:

`drugs`, `sales`, `customers`, `ledger`, `suppliers`, `orders`, `writeoffs`, `parked`, `staff`, `closings`, `audit`, `settings`, `layout`.

A drug has `id`, names, generic, barcode, package fields, `photo` as a data URL, `cost`, `price`, `batches[]`, derived `qty`, `expiry` and `batch`, `loc`, stock alerts and `priceHistory[]`.

Stock is the batch list. Checkout consumes the earliest non-expired batch first. Expired batches are never sold.

One tab is the writer. The app uses `navigator.locks` with the name `pharmacy3d-till` and a `BroadcastChannel` named `pharmacy3d-tabs`. Other tabs are read only.

### Accounts and local staff

There are two separate login systems.

1. Local PIN staff, in `js/staff.js`. A staff record holds a salt and `pinHash` built from SHA-256 over `salt:pin`. A session lives in sessionStorage. Five wrong PINs start an escalating lockout kept in localStorage under `pharmacy3d.pinTries`. A recovery hash lives in `settings.recovery`.
2. Supabase accounts, in `js/cloud.js` and `js/account-ui.js`. Email and password, or Google. A `p3d_members` row holds the role `owner`, `pharmacist` or `cashier`. Cashier actions ask a pharmacist to approve.

The app picks accounts mode whenever a Supabase project is configured. `js/cloud-config.js:6` always configures one, so a fresh copy of this commit opens on the sign-in screen. The tests replace that file with empty values through `tests/fixtures.mjs:8` to reach the demo.

### Sync

`js/sync.js` writes drugs to `p3d_drugs`, other records to `p3d_records`, and stock changes to `p3d_moves`. It keeps a local shadow hash of what was last synced. Pull runs every 7 seconds. A local change triggers a push after 1.2 seconds. A shop invite QR encodes `P3D-LINK:` plus base64 JSON with the URL and key.

### 3D view

`js/scene3d.js` builds a room, shelves, cabinets, a fridge and a counter from code. `js/packages3d.js` builds seven package shapes with canvas labels in English and Arabic.

Performance work is already present:

- Quality presets at `js/scene3d.js:28-31`.
- Geometry merging at `js/scene3d.js:52`.
- Render only when dirty, at `js/scene3d.js:892-896`.
- Automatic downgrade when frames average over 45 ms, at `js/scene3d.js:173-182`.

### Scanning

`js/scanner.js:17-29` detects a keyboard-wedge USB or Bluetooth scanner by keystroke timing. A gap over 100 ms resets the buffer, Enter finishes, and the accepted characters are `[0-9A-Za-z-()]`.

Camera scanning at `js/scanner.js:43-90` uses the native `BarcodeDetector` when present, and ZXing when the API is absent.

`js/gs1.js:12-17` understands 20 application identifiers, including 01, 02, 10, 17 and 21. It handles the GS separator, the printed `(01)...` form and the `]d2` prefix.

In `js/app.js:652-656`, an exact barcode adds to the cart. A GS1 payload opens the add-drug form with batch and expiry filled in. A bare numeric code of six digits or more opens the same form. The scan-pharmacy mode at `js/app.js:1158-1246` places scanned drugs into a chosen slot.

### Receiving and invoices

`js/orders.js:104-130` opens the receive dialog. `js/store.js:538-546` books a delivery once and refuses a second booking. `js/store.js:300-309` adds a batch. `js/store.js:294-298` records a price change in `priceHistory`.

There is no invoice photo upload, no Arabic invoice OCR, no video capture of shelves, and no trial account or expiry feature.

## 3. Get it running

### Requirements

- Node.js. The review machine used v26.13.1.
- Python 3 for the simple static server. The review machine used 3.10.11.
- Git. The review machine used 2.54.0.windows.1.
- A modern browser.

### Serve the app

```powershell
cd C:\Projects\Pharmacy-3d-systems
python -m http.server 8000
```

Open http://localhost:8000. On systems where the binary is `python3`, use `python3 -m http.server 8000`.

Camera scanning needs HTTPS or localhost. A plain file open will not grant camera access.

### Use the demo

At this commit the built-in Supabase values make the app open on the sign-in screen. The demo data is still on the device, but the gate sits over it. You have three ways in:

1. Create a free Supabase account from the gate and sign in. This uses the built-in project, so read F-04 first.
2. Serve a copy with `js/cloud-config.js:6` set to `{ url: '', key: '' }`. Do not edit the repository if you are keeping this review read only.
3. Restore a browser profile that already has a signed-in session for the built-in project.

With `js/cloud-config.js` empty, the app opens on the demo till with no account. That is the path the Playwright suite uses.

Staff PIN logins are off until someone turns them on. They are a separate system from Supabase accounts.

### Connect a Supabase project, optional

1. Create a Supabase project.
2. Open the SQL editor.
3. Paste the SQL that the app shows, or `supabase/schema.sql`.
4. Run it once.
5. In the app, open Settings, then Sync between devices, and paste the Project URL and the publishable key.

Do not use a secret key. The app refuses `sb_secret_` keys and legacy `service_role` keys.

## 4. Run the tests

Run from the `tests` folder.

```powershell
cd C:\Projects\Pharmacy-3d-systems\tests
npm.cmd install --no-audit --no-fund
npx.cmd playwright install chromium
npm.cmd test
```

Then wait about 1.7 minutes.

### Windows gotchas

`npm` fails in PowerShell on this machine:

```
npm.ps1 cannot be loaded because running scripts is disabled on this system
```

That is the PowerShell execution policy, not a project fault. Use `npm.cmd` as above, or wrap the command:

```powershell
cmd /c "cd /d C:\Projects\Pharmacy-3d-systems\tests && npm.cmd test"
```

Playwright needs its own Chromium. Without the `npx.cmd playwright install chromium` step, every test fails at browser launch. The download is separate from `npm install`.

### Observed result

At the review commit, the suite was 44 tests, 43 passed, 1 failed. The failure was `tests/sync.spec.mjs:246`, the SQL-file comparison, because `supabase/schema.sql` was checked out with CRLF while the template in `js/cloud-sql.js` normalises to LF. F-14 fixed it with `.gitattributes`.

That number is history. On local `main` at `d7b83ff` the suite is 101 tests, all passing at `--workers=1`. Branch runs add tests for their features. The status section at the top gives the current counts and the flake pattern at higher worker counts.

Node also prints `ExperimentalWarning: localStorage is not available`. It is harmless.

The test server starts itself at `http://127.0.0.1:4173` through `tests/serve.mjs` and `tests/playwright.config.mjs:21`. Service workers are blocked in tests so the fake Supabase always answers. The old specs evaluate stored source with `eval`, so the test CSP relaxation only allows a non-standard port. `tests/fixtures.mjs` now accepts any loopback port; `?strict=1` still gets the shipped policy.

## 5. Decisions made during the review

- The review was read only by the owner's choice. It changed no application code; this document is the only change, committed separately.
- The earlier audit was done by a model reading the code directly.
- Every fault claim was rechecked by opening the cited file. Faults that did not hold were corrected or dropped. The corrections are listed under Corrections to the earlier audit below.
- Cloud behaviour was tested only against `tests/fake-supabase.mjs`. No live Supabase project was available. Multi-device timing, real RLS enforcement and real Auth behaviour are unverified.
- No barcode reader and no camera were tested. The test run used headless Chromium. Wedge timing, GS1 DataMatrix decoding in the field, and phone camera behaviour are unverified.
- The test failure was reproduced on Windows with the commands above. It is described as a line-ending fault, not as an application failure.
- A local copy was opened in headless Chromium against a plain Python server. It showed the open sign-in gate, which the test suite hides by replacing `js/cloud-config.js`. This behaviour is recorded in F-04. The public GitHub Pages demo was not opened.
- Cost figures for paid vision are public list prices or planning estimates. They were not quoted for this project and are unverified.
- The owner of the built-in Supabase project in `js/cloud-config.js:6` is unverified. So is the content of that project.

### Corrections to the earlier audit

These corrections are applied in the text above.

1. GS1 coverage is 20 application identifiers. `js/gs1.js:12-17` lists 20 keys. The audit named only 5, and an earlier draft of this document said 19; both were counting errors.
2. IndexedDB has object stores `main` and `photos`. The state object is a key inside `main`, not a store. Evidence `js/store.js:18,25,38`.
3. The quality choices are rendered at `js/app.js:503-504` and include `auto`. `js/app.js:538-543` is the handler.
4. F-07: the audit's "wasted writes and oscillation" is dropped. Push compares the local object with the local shadow, so there is no re-push. Evidence `js/sync.js:98-99`.
5. Feature 3: the audit's "shelf photos" claim is dropped. `js/shelf-flyout.js` is a slot mini-map, not a photo pipeline.
6. F-02: `p3d_my_role` does cover shop, member and invite policies. The gap is limited to the data tables.
7. F-14: `core.autocrlf` comes from the system Git config, not the global config.
8. F-04: the audit missed that the built-in project forces the sign-in gate. This document adds that consequence, verified in a browser.

## 6. Known faults

Counts: 1 critical, 4 high, 8 medium, 3 low.

The Status column says whether each fault is still open. The body text below is the original review text and is not rewritten, except F-11.

| ID | Severity | Area | One line | Status at 2026-12-03 |
|---|---|---|---|---|
| F-01 | Critical | Sync and auth | PIN and recovery hashes sync to Supabase and every shop member can read them | Fixed on local `main`. PINs already synced still need rotating. |
| F-02 | High | Database | Row level security checks membership, not role, so a cashier can write anything | Fixed on local `main`, with a follow-up on visible cashier refusals. |
| F-03 | High | Sales | Checkout books the cart quantity even when stock is short | Fixed on local `main`. |
| F-04 | High | Cloud config | The built-in Supabase project overrides the owner's project and forces the sign-in gate | Fixed on local `main`. |
| F-05 | High | Auth | Local PIN authorization is client side and cached roles are not refreshed | Fixed on local `main`, with a follow-up on hidden cashier controls. |
| F-06 | Medium | Web security | Session tokens sit in localStorage and there is no Content Security Policy | Fixed on local `main`. |
| F-07 | Medium | Sync | Hash comparison can re-apply the same drug row every cycle on other devices | Fixed on local `main`. |
| F-08 | Medium | 3D | Antialias is fixed when the renderer is created, so the quality selector cannot change it | Fixed on local `main`. |
| F-09 | Medium | Scanning | A `BarcodeDetector` format failure never falls back to ZXing | Fixed on local `main`. |
| F-10 | Medium | Backup | Restore accepts arbitrary state keys and import assumes a name | Fixed on local `main`, including the linked-barcode follow-up merged as `e25299c`. |
| F-11 | Medium | Returns | Refund limit adds prior refunds instead of subtracting them | Clarified on local `main`. The base code was already correct; only readability and a test changed. |
| F-12 | Medium | 3D | The animation loop can run twice after a stop and start | Fixed on local `main`. |
| F-13 | Medium | Offline | Service worker install is all or nothing and a fetch can resolve undefined | Fixed on local `main`. |
| F-14 | Low | Tests | The SQL test fails on Windows because of CRLF | Fixed on local `main` with `.gitattributes`. |
| F-15 | Low | Accounts | Weak password minimum and no rate limit on staff creation | Fixed on local `main`. |
| F-16 | Low | Hardening | Texture anisotropy, theme JSON, and the shared built-in project | Fixed on local `main`. |

### Critical

#### F-01: PIN and recovery hashes sync to Supabase

Evidence:

- `js/sync.js:19` puts `recovery` in `SHARED_SETTINGS`.
- `js/sync.js:20` maps `staff` into the synced record lists.
- `js/staff.js:19-28` hashes a 4 to 6 digit PIN with one SHA-256 pass over `salt:pin`.
- `js/staff.js:287` writes the recovery hash into `settings.recovery`.
- `supabase/schema.sql:225` and `:227` allow any shop member to read and write `p3d_drugs` and `p3d_records`.
- `supabase/schema.sql:235` grants select, insert and update on both tables to `authenticated`.

Why it matters: any cashier in the same shop can read the pharmacist's `salt` and `pinHash` from the synced record. A 4 to 6 digit PIN has between 10,000 and 1,000,000 values. One SHA-256 pass per guess is cheap, so an offline brute force finishes quickly. The cashier can then approve refunds, discounts, write-offs and staff changes as the pharmacist. The recovery code is exposed the same way.

Fix:

1. Remove `staff` and `recovery` from the sync lists. Keep PIN material on the device that uses it.
2. Move privileged decisions to server-side checks. See F-02.
3. If local PINs stay, use PBKDF2 with at least 100,000 iterations, or Argon2id. Keep the verifier out of any synced object.
4. Rotate every PIN and recovery code that was already synced. Treat them as exposed.

### High

#### F-02: No server-side role separation

Evidence:

- `supabase/schema.sql:225` and `:227` use `p3d_is_member(shop)` for all operations.
- `supabase/schema.sql:235-236` grant broad write access.
- `p3d_my_role` exists at `supabase/schema.sql:94-97` and is used for shop, member and invite policies, but not for `p3d_drugs`, `p3d_records` or `p3d_moves`.
- The role checks in the UI go through `js/staff.js:204-229`, which is JavaScript in the browser.

Why it matters: RLS only asks "is this person a member". A cashier can skip the app and call the Supabase REST API directly to change sales, ledger rows, prices, settings, staff records or layout. They can also insert records. The UI approval step guards nothing at the database.

App-flow constraint: `js/sync.js:74-127` writes directly to `p3d_drugs`, `p3d_moves` and `p3d_records` for every kind in `LISTS` at `js/sync.js:20`, plus layout, settings and audit rows at `js/sync.js:56-58`. Kind-aware policies or revoked grants must ship with those writes moved to the new functions, or a normal sale from a cashier till will fail to sync.

Fix:

1. Inventory the direct writes in `js/sync.js:74-127` first. Move each write to its matching RPC, or keep a narrow insert policy per kind, before any grant is revoked.
2. Make the write policies kind-aware, or route every write through `SECURITY DEFINER` functions.
3. Recheck `p3d_my_role(shop)` inside each function for sensitive kinds: price changes, refunds, write-offs, staff, settings.
4. Allow cashiers to create only the records a sale needs, such as `sale` and stock moves.
5. Revoke direct update grants on the sensitive tables after the functions exist.
6. Add database tests that sign in as a cashier and try each forbidden write. Add a positive test that a cashier can still record a sale and push its stock move.

#### F-03: Checkout books more than the stock it took

Evidence:

- `js/store.js:379-391`. The loop takes `Math.min(b.qty, left)` and leaves `left` above zero when stock runs out.
- Line 390 returns `qty: c.qty` even when `left > 0`.
- There is no `sellable(dr) >= c.qty` check before the loop.

Why it matters: stock can shrink between adding to the cart and checkout. Another till, a sync pull, an expired batch, or a return can do it. The sale then records and invoices a quantity that was never removed from inventory. Stock and revenue become inconsistent.

Fix:

1. At the start of each cart line, compare `sellable(dr)` with `c.qty`.
2. If stock is short, either clamp the sold quantity to `c.qty - left`, or abort with an insufficient-stock result and let the UI ask for a new quantity.
3. Add a regression test: add 10 to the cart, sell 6 elsewhere, then check out 10. The recorded sale must not exceed the stock taken.

#### F-04: The built-in Supabase project wins and forces the gate

Evidence:

- `js/cloud.js:31-35` returns the built-in `CLOUD` first whenever it has a URL and key.
- `js/cloud-config.js:6` always fills that constant.
- `js/sync-ui.js:150` saves the user's project with `saveCloudConfig(cfg)`.
- `js/cloud.js:33-34` only reads the saved project when the built-in one is missing.
- `README.md:77` tells the owner to use their own Supabase project.
- `js/cloud.js:36` turns accounts mode on whenever a project exists.
- `js/staff.js:71-72` sends startup to `startAccounts`, and `js/account-ui.js:45-50` shows the gate when no session is cached.
- Observed on a local server at this commit: `#accountGate` exists and has the `open` class on load. The gate has no close button and no escape handler at `js/account-ui.js:119-191`.

Why it matters: an owner who follows the documented flow still writes drugs, sales, staff and hashes into the shared built-in project. That is a data isolation and privacy failure. The advertised bring-your-own-project feature does not work. A fresh copy also cannot reach the demo or work offline on first load without an account, because the gate has no bypass.

Fix:

1. Read the saved config first.
2. Fall back to the built-in project only when no user project is configured.
3. Or ship the built-in values empty and offer the shared project as an explicit demo choice.
4. Make the demo reachable without an account, for example a "use the demo" button on the gate, or no gate when the built-in project is a demo.
5. Update `tests/sync.spec.mjs` to cover both paths.

Whether the built-in project is a demo or a production project is unverified. Treat it as shared until the owner confirms.

#### F-05: Client-side authorization and stale roles

Evidence:

- `js/staff.js:204-229` asks for a PIN in a JavaScript dialog and resolves with a staff object.
- `js/app.js:602`, `:892`, `:907`, `:1325` and `:1331` call `requirePharmacist`.
- `js/staff.js:15` defines `isPharmacist` and nothing calls it. It is dead code.
- `js/cloud.js:172-177` caches the membership in localStorage under `pharmacy3d.member`.
- `js/account-ui.js:45-50` reads that cached membership and enters without asking the server.

Why it matters: anyone with developer tools can change the in-memory actor or the DOM and approve their own refund, discount or staff edit. With accounts, a demotion or removal stays invisible until a token refresh fails. The client check is useful as interface guidance, but it is not a security boundary.

Fix:

1. In Supabase accounts mode, make the server the authority for every privileged action. This is the same work as F-01 and F-02.
2. Note the limit: local PIN mode runs with no Supabase project and no server, by design. Keep its approval as a convenience, not a security boundary, and say so in the staff UI or the docs.
3. On start in accounts mode, call `p3d_my_shops()` and refresh the cached role.
4. Treat the local check as a convenience only.
5. Delete `isPharmacist` or use it.

### Medium

#### F-06: Tokens in localStorage and no CSP

Evidence:

- `js/cloud.js:13` defines the session key.
- `js/cloud.js:41` reads it, and `js/cloud.js:48-55` writes the access and refresh tokens into localStorage.
- `js/cloud.js:128-137` stores the redirect session the same way.
- `vercel.json:1-20` sets only Cache-Control headers.
- `index.html` has no Content Security Policy meta tag, checked at lines 1-27 and the module tags at 224-228.

Why it matters: any cross-site scripting can read the refresh token and take over the account. Most dynamic HTML uses `esc()`, but a single missed path or a malicious imported image or name is enough. There is no second layer.

Fix:

1. Add a strict CSP: `default-src 'self'; script-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'`.
2. List the exact sources the app needs. The app uses inline scripts in `index.html` and style attributes, so plan the loosening deliberately, or move the inline script to a file.
3. Prefer httpOnly, Secure, SameSite cookies where the Supabase flow allows. If tokens must stay in JavaScript, shorten their life and add a strict CSP.

#### F-07: Hash comparison and jsonb key order

Evidence:

- `js/sync.js:45` hashes a string with FNV-1a.
- `js/sync.js:98` hashes `JSON.stringify(v)` for the local record.
- `js/sync.js:194` hashes `JSON.stringify(r.data)` from Postgres.
- `js/sync.js:200-202` resets the shadow to a local hash for drugs and to the remote hash for other kinds.

What happens: Postgres `jsonb` does not preserve JavaScript object key order. When a second device pulls a drug row, it rebuilds the object locally and stores a shadow hash in local key order. The next pull hashes the server copy in jsonb order. The two hashes can differ, so the device applies and renders the same row every 7 seconds.

Correction to the earlier audit: the device does not re-push the row, because `push` compares the local object with the local shadow. The extra work is repeated apply, render, and a chance to overwrite a local edit made in the same window. Whether this happens with the real project is unverified without a live Supabase instance. The mechanism is present in the code.

Fix:

1. Canonicalise keys recursively before hashing, with sorted keys at every level.
2. Or hash a fixed subset of fields and compare those.
3. Add a two-device test against a real or faithful fake Postgres that returns jsonb key order.

#### F-08: The quality selector cannot change antialias

Evidence:

- `js/scene3d.js:28-31` gives each quality preset an `antialias` value.
- `js/scene3d.js:119` passes that value once when the renderer is created.
- `js/scene3d.js:151-154` says smoothing is fixed at creation.
- `js/scene3d.js:154-168` changes pixel ratio, shadows and anisotropy, not antialias.
- `js/app.js:503-504` renders the choices, which are `auto`, `low`, `normal` and `high`. `js/app.js:538-543` is the click handler.

Why it matters: a device that starts at low can never gain smooth edges without a full reload. The selector promises a change it does not deliver.

Fix:

1. Always create the renderer with antialias on, and vary pixel ratio, shadows and anisotropy for quality.
2. Or recreate the renderer when antialias changes, move the canvas into the DOM again, and reattach controls and resize handling.
3. Keep the automatic downgrade path consistent with the chosen approach.

#### F-09: No ZXing fallback when a format is unsupported

Evidence:

- `js/scanner.js:68` checks only that `BarcodeDetector` exists.
- `js/scanner.js:72` constructs it with formats that include `data_matrix`.
- `js/scanner.js:85-88` catches any error and shows a camera error.
- The ZXing branch at `js/scanner.js:79-84` runs only when the API is absent.

Why it matters: on browsers that expose `BarcodeDetector` but reject an unsupported format, camera scanning fails with no fallback. GS1 DataMatrix on medicine boxes is the format most likely to hit this.

Fix:

1. Call `BarcodeDetector.getSupportedFormats()` first.
2. Request only the supported formats.
3. Wrap construction in try/catch and load ZXing on any failure.
4. Test with a browser that reports partial support.

#### F-10: Backup restore accepts arbitrary keys, import assumes a name

Evidence:

- `js/store.js:630-639` copies the whole backup object into state with `Object.assign`, then normalises drugs, layout and settings.
- Any other top-level key in a crafted backup becomes part of state.
- `js/store.js:599` calls `r.name.toLowerCase()` with no guard.
- `js/importer.js:86-87` drops rows without a name, so the import path is safe today.

Why it matters: a crafted backup file can inject state fields that later code trusts. The name call crashes if a future caller passes a row without a name.

Fix:

1. Validate the restored object against an explicit schema of top-level keys and types.
2. Reject unknown keys, or ignore them.
3. Guard the name lookup in `upsertMany` and skip or report the row.
4. Keep the existing colour and image sanitising.

#### F-11: Refund limit (clarified, no behaviour change)

Status: the base code is already correct; this is not a behavioural defect. The branch makes the rule explicit and pins it with a test.

Evidence:

- `js/store.js:417` computes `sale.total - refunds.reduce((s, x) => s - x.total, 0)`.
- Refund line items use negative quantity at `js/store.js:452`, so a refund `total` is negative at `js/store.js:456`.
- `s - x.total` therefore adds the refunded amount, and the outer `sale.total - ...` subtracts it again. That is algebraically `sale.total + sum(x.total)`: the cap already shrinks by every prior refund, and the base test confirms a two-part refund stops at what was paid.

Why it still changes: the double negative reads like a sign error and invites a "fix" that would raise the cap. Rewrite it as signed totals so the rule can be audited at a glance. Behaviour stays the same.

Fix:

1. State the rule as `sale.total + refunds.reduce((s, x) => s + x.total, 0)`, floored at zero.
2. Keep the two-part refund test as a characterisation test, and label it as such so nobody counts it as a regression test for a base defect.

#### F-12: The render loop can double start

Evidence:

- `js/scene3d.js:885-889` starts the loop and queues a frame without keeping its id.
- `js/scene3d.js:890` stops by setting `running = false` only.
- `js/scene3d.js:894-896` checks `running` and queues the next frame.

Why it matters: if `stop()` runs while a frame is queued and `start()` runs before that frame fires, two chains of frames run. The scene renders twice per frame and the extra chain keeps running.

Fix:

1. Store the request id from `requestAnimationFrame`.
2. Call `cancelAnimationFrame` in `stop()`.
3. Guard `start()` with the same id.

#### F-13: Service worker install and fetch can fail hard

Evidence:

- `sw.js:92-96` calls `cache.addAll` on the file list. One 404 aborts the whole install.
- `sw.js:104-111` races the network against a cache lookup.
- In `sw.js:110`, `net.catch(() => caches.match(key))` can resolve to `undefined` when both the network and the cache miss.
- `sw.js:116-123` returns that value from `respondWith`.

Why it matters: a single missing asset prevents the offline cache from installing. A navigation with no network and no cache can produce a failed response instead of an offline page.

Fix:

1. Install with `Promise.allSettled`, report the failures, and keep the successful files.
2. Always return a `Response`. Use a small offline HTML fallback for navigations.
3. Add a version bump when the file list changes.

#### F-14: The SQL test fails on Windows line endings

Evidence:

- `tests/sync.spec.mjs:246-251` reads `supabase/schema.sql` and compares it byte for byte with `SETUP_SQL`.
- `supabase/schema.sql` on this clone has 243 CRLF pairs and no bare LF. `git ls-files --eol` reports `i/lf w/crlf`.
- `js/cloud-sql.js:4` holds the SQL in a template literal, which becomes LF when parsed.
- There is no `.gitattributes`.
- `core.autocrlf=true` is set in the system Git config at `C:/Program Files/Git/etc/gitconfig`, not in the global config.

Why it matters: the suite is red on Windows for a reason unrelated to the product. A new owner will waste time on it.

Fix:

1. Normalise `\r\n` to `\n` on both sides before comparing.
2. Add `.gitattributes` with `* text=auto eol=lf` and renormalise the repository.
3. Choose one. The test change is local. The attributes change affects every clone.

#### F-15: Weak password rule and no staff creation limit

Evidence:

- `supabase/schema.sql:148` and `:189` enforce only a minimum length of 8.
- `p3d_add_staff` at `supabase/schema.sql:164-182` has no throttle and no audit row.

Why it matters: an owner can create accounts with weak passwords, and a stolen owner session can create accounts in a loop.

Fix:

1. Enforce a longer minimum and a small set of checks, or use Supabase's password policy settings.
2. Add a rate limit or a counter per shop.
3. Write an audit row for each staff creation.

#### F-16: Small hardening items

Evidence:

- `js/scene3d.js:20` sets texture anisotropy to 4 when the texture is made. Low quality later sets 1 through `js/scene3d.js:163`.
- `index.html:17-27` parses the saved theme JSON without checking its shape.
- `js/cloud-config.js:6` embeds one Supabase project for every shipped copy.

Why it matters: the items are small, but they add up. A malformed theme object can set unexpected values. The shared project is the same issue as F-04.

Fix:

1. Validate the parsed theme object: allowed theme id, language `en` or `ar`, and a boolean dark flag.
2. Move the built-in project to an explicit demo setting, or leave it empty.
3. Keep the anisotropy value in one place.

## 7. Requested features

The owner asked for five changes. The wording below is quoted from the request.

### Feature 1: better 3D appearance

Owner wording: "Make the 3D appearance better like looking without affecting if it's smooth or not"

Status at handoff: built and merged on local `main`. Details in `logs/w3-3d-look.md`.

#### What exists

A fully generated Three.js pharmacy. Room, shelves, cabinets, fridge, counter, seven package shapes, bilingual labels, lights and shadows. Orbit, fly-to, walking path, heatmap, layout editor. The performance design is already good: quality presets, merged geometry, render on demand, automatic downgrade.

#### Recommended design

Treat this as a visual pass with a fixed performance budget.

1. Improve materials in `js/scene3d.js:204-360` and `js/packages3d.js:107-185`. Add roughness and metalness variation, a subtle procedural noise map, and a small bevel on package edges.
2. Improve the room at `js/scene3d.js:196-273` and the units at `js/scene3d.js:274-374`. Add shelf edge trim, a floor seam, a ceiling light fixture, and a contact shadow plane under each unit.
3. Improve labels in `js/packages3d.js`. Increase padding, use a clearer type scale, and keep the Arabic line at the same visual weight as the English line.
4. Add one or two hero details only on high quality: a glass reflection on the fridge, a soft glow on the counter screen.
5. Keep `mergeMeshes`, the dirty loop and the automatic downgrade unchanged. Put every new object behind `quality === 'high'` unless it costs almost nothing.
6. Fix F-08 if the quality selector is meant to change edge smoothing.

#### Alternatives

- Post-processing with SSAO and bloom. Strong look, but it needs an effect composer, more GPU time and more memory. Restrict it to high quality or skip it on low-end tills.
- An HDR environment map. Better metal and glass, but adds a large asset and another download. It also complicates offline caching.
- Real package photos. The app already supports `drug.photo`, so better photography is cheaper than more geometry.

#### Effort

3 to 5 developer days, including a visual pass on low, normal and high quality (estimate; planning figure, not measured).

#### Risks

- Frame time regressions on the low-end devices this app targets.
- Texture memory growth from new canvas textures.
- New assets increase the service worker cache and slow the first offline install.
- Extra meshes can cover slot hit areas and make picking worse.

### Feature 2: easier scanning and barcode reader support

Owner wording: "Make scanning easier for newer drugs and for it to be linkable with a barcode reader"

Status at handoff: built and merged on local `main`. Details in `logs/w4-scanning.md`.

#### What exists

Keyboard-wedge scanning at `js/scanner.js:17-29`. Camera scanning at `js/scanner.js:43-90`. GS1 parsing with 20 application identifiers at `js/gs1.js:12-17`. Unknown barcode opens a prefilled add-drug form at `js/app.js:686-695`. Scan-to-slot mode at `js/app.js:1158-1246`.

#### Recommended design

1. Fix F-09 first. Without the fallback, camera scanning is unreliable on some Android and Chrome builds.
2. Add a quick-add dialog for unknown codes. Ask for name, barcode, price, batch and expiry only. Open it from `js/app.js:686-695` instead of the full form.
3. Add a local GTIN to drug index. Build it from `state.drugs` on load and update it when a drug is added or imported. This needs no network and no new dependency.
4. Add scanner settings to `state.settings`: inter-key gap, required suffix, optional prefix to strip, and whether Enter is required. Read them in `js/scanner.js:17-29`.
5. In scan-pharmacy mode, an unknown code should create the drug and place it in the chosen slot in one step. The mode already has the slot, so this is a small change at `js/app.js:1230-1246`.

#### Alternatives

- Web Serial API for direct serial scanners. More control and no keystroke guessing, but Chrome desktop only and more setup for the shop.
- A paid GTIN product database. Better coverage for new drugs, but a per-lookup cost, a network dependency and product data leaving the device.
- A hardware scanner with a configured prefix and suffix. Cheap and reliable, but it shifts work to the shop and still needs the app settings.

#### Effort

2 to 4 developer days, with F-09 included (estimate; planning figure, not measured).

#### Risks

- Wedge detection can misread fast typing as a scan.
- Web Serial support is narrow.
- A local index only knows drugs the shop already has.
- New settings can confuse non-technical staff if the defaults are not safe.

### Feature 3: video of the shelves becomes the layout

Owner wording: "After you scan the pharmacy drugs you upload a small video of the drugs places and it copies the layout and places of drugs"

Status at handoff: built on `feat/video-layout` (`5e87a63`), not merged. Review `logs/r7-video-layout-review.md` was accept with fixes; `e209501` fixes them, and that fix commit has not been re-reviewed.

#### What exists

The data model already stores the target: `drug.loc` with unit, level and slot, written by `setLocation` at `js/store.js:370-376`. The scan-pharmacy mode at `js/app.js:1158-1246` places scanned drugs into slots. `js/layout-editor.js` edits the shelf geometry. `js/shelf-flyout.js:1-40` is a live slot mini-map.

Correction to the earlier audit: there is no shelf-photo capture feature. `js/shelf-flyout.js` draws a symbolic mini-map, not photos. The app does store one photo per drug box through `js/dialogs.js:40`, and the demo data was seeded from one static shelf photo. That is not a capture pipeline.

#### Recommended design

Add a new module, for example `js/layout-video.js`.

1. Accept a short video with `<input type="file" accept="video/*" capture="environment">`.
2. Sample 8 to 12 frames with a canvas, spread across the clip.
3. Try barcode reading on each frame with the same `BarcodeDetector` and ZXing path used by the scanner. A visible code gives the drug with high confidence.
4. Send unmatched frames to OCR or a vision model only when the owner has approved that cost.
5. Show each frame with numbered boxes. Let the operator assign a drug and a slot to each box.
6. Write only after confirmation, through `setLocation`, so the 3D view, the picker and the shelf panel all stay consistent.
7. Store the chosen frames as compressed evidence in the photo store. Cap the size and count.
8. Never write `loc` automatically. A wrong location corrupts both the 3D view and the "find on shelf" path.

#### Alternatives

- Local only: Tesseract.js with Arabic data plus OpenCV.js template matching. Free and offline. Weak on glare, rotation and handwritten labels. The earlier audit estimated 50 to 75 percent on real shelf video, unverified.
- Paid vision: a multimodal model or a cloud OCR service. Much better scene and Arabic text understanding. Rough list prices from the audit, unverified: about $0.0002 to $0.02 per image depending on model and resolution, Google Cloud Vision OCR about $1.50 per 1,000 images, AWS Textract about $0.0015 per page.
- Manual only: keep the layout editor and scan-to-slot mode. No automation, but correct and free. This is the fallback if the vision pilot disappoints.

Recommended: barcode first, paid vision only for unmatched frames, human confirmation always.

#### Effort

4 to 7 developer days for the paid hybrid, plus API key and privacy review. 6 to 10 days local only (estimate; planning figure, not measured).

#### Risks

- A wrong mapping puts a drug on the wrong shelf and breaks picking.
- Video and shelf images can show labels, prices and shop layout. Treat them as private.
- Large uploads on a phone with weak internet.
- Arabic handwriting and glare reduce OCR accuracy.
- The feature needs a clear undo path for a bad import.

### Feature 4: invoice photos become stock, prices and history

Owner wording: "Upload photos of فاتورة / الورقة مال مبيعات المذخر (Iraqi Arabic invoice/warehouse slip) and save the shipment, prices and history"

The Arabic phrase is quoted exactly as the owner wrote it: فاتورة / الورقة مال مبيعات المذخر

Status at handoff: built on `feat/invoice` (`60081c7`), not merged and not reviewed. It uses local Tesseract, not a paid provider; measurements are in `logs/w6-invoice.md` on that branch.

#### What exists

A complete receiving path. `js/orders.js:104-130` opens the receive dialog. `js/store.js:538-546` books a delivery once and refuses a double booking. `js/store.js:300-309` adds a batch. `js/store.js:294-298` records the price change in `priceHistory`. `js/importer.js:9` and `:71-81` match English and Arabic column headers. `js/dialogs.js:40` shrinks a photo to a 384 pixel JPEG.

#### Recommended design

Add an invoice record and reuse the tested receiving path.

1. Add `invoice` to the `LISTS` map in `js/sync.js:20`, with fields `id`, `at`, `shop`, `supplier`, `lines[]`, `total`, `source` and an image reference.
2. Keep the image in the IndexedDB photo store, not in a synced JSON field. Store a small thumbnail and a hash.
3. Build an upload screen: camera or file, preview, rotate, crop.
4. Extract lines with OCR or a vision model. Ask for drug name, quantity, batch, expiry, unit cost and line total.
5. Match each line to a drug by barcode first, then by normalized Arabic or English name. Show unmatched lines clearly.
6. Show an editable table with a confidence mark per field. The operator must confirm before anything is written.
7. On confirm, call `receiveOrder` when the invoice belongs to an order, or `receiveStock` per line when it does not. This keeps the double-book guard and the price history.
8. Add the invoice to the activity log and keep the original image as evidence.
9. Allow a manual-only mode where the operator types the lines while looking at the photo. This is the safe fallback.

#### Alternatives

- Local Tesseract.js with Arabic data. Free and offline. The audit estimated 50 to 70 percent on low-resolution, rotated Iraqi slips, especially handwritten prices. Unverified. Plan for heavy correction.
- Paid vision with structured JSON output. Better layout and Arabic understanding. Cost estimates are the same as feature 3 and are unverified.
- Manual entry only. No OCR cost and no privacy exposure, but slower and still useful as the first release.

Recommended: a paid-vision pilot on 20 to 30 real slips, then choose. Ship the editable preview and manual fallback from day one.

#### Effort

5 to 8 developer days for the paid hybrid. 8 to 12 days local only (estimate; planning figure, not measured).

#### Risks

- A wrong quantity or cost corrupts stock and margin.
- Invoice images can contain supplier data and, sometimes, patient or prescriber data.
- Arabic-Indic digits, decimal marks and handwriting.
- Duplicate invoices booked twice if the operator uploads the same slip again. Add a hash check.
- The image store can fill browser storage. Enforce a quota and a retention rule.

### Feature 5: seven-day trial accounts

Owner wording: "A small branch of the system / trial accounts that expire in 7 days"

Status at handoff: built on `feat/trials` (`a677257`), not merged. Review `logs/r5-trials-review.md` was accept with fixes; commit `dc4cabf` says it closes F1 to F5, not yet re-reviewed.

#### What exists

Shop accounts, roles and memberships in `supabase/schema.sql`. `p3d_shops.created_at` at `supabase/schema.sql:9`. `p3d_create_shop` at `supabase/schema.sql:122-135`, with a limit of five shops per owner at line 128. Membership and role helpers at `supabase/schema.sql:90-97`. Client entry at `js/account-ui.js:33-60`. There is no expiry, no trial role, no seed data and no cleanup.

#### Recommended design

Keep trials inside the same deployment but isolate them with data and time rules.

1. Add `trial` as an allowed role, or add `expires_at` to `p3d_members`.
2. Add a `p3d_trials` table with `shop`, `started_at`, `expires_at`, `created_by` and a status.
3. Add `p3d_create_trial_shop`. It creates a shop, seeds demo data, and sets `expires_at = now() + interval '7 days'`.
4. Change `p3d_is_member` and `p3d_my_role` to return false or null when the trial has expired. This is the important part: expiry must be enforced by the database, not by a banner.
5. Add a countdown banner and a clear "export your data" action before expiry.
6. Add a cleanup job or function that deletes or archives expired trial shops after a grace period.
7. Add quotas: row counts, image size, and a separate shop allowance so trials do not consume the five-shop limit.
8. Keep trial shops out of any shared demo data and out of the built-in project if the owner wants hard isolation.

#### Alternatives

- A separate demo deployment with its own Supabase project and seeded data. Strongest isolation and no risk to real data. Cost: a second configuration, a second deployment, feature drift and more maintenance.
- Trials in the same project with RLS isolation. Cheaper and simpler. Risk: one policy mistake exposes real data.
- Manual expiry. No code, but easy to forget and impossible to enforce.

Recommended: same deployment, server-enforced expiry, RLS isolation, quotas, and a separate deployment only if the owner requires hard isolation.

#### Effort

2 to 4 developer days, after the security work (estimate; planning figure, not measured).

#### Risks

- An expiry check that lives only in the client is an authorization bypass.
- Trial data left behind can pollute reports or storage.
- Supabase email limits and Auth quotas can block sign-ups.
- Deleting a trial can destroy data the user expected to keep. Offer export first.

## 8. What to do next

Security first. Features wait.

This order was written before the work started. It is kept for context. The order that applies now is under Status at handoff.

### Phase 0: owner decisions

Get answers on the items in section 9 before feature work starts. Two decisions block design: the OCR budget and the trial isolation model.

### Phase 1: security, one week

1. F-01. Stop syncing `staff` and `recovery`. Rotate exposed PINs and recovery codes.
2. F-02. Move the direct sync writes at `js/sync.js:74-127` to the new RPCs or per-kind policies first. Then tighten RLS and revoke grants.
3. F-05. In accounts mode, refresh the cached role on start and treat client checks as interface only. Keep local PIN approval documented as a convenience, not a boundary.
4. F-15 while the schema is open: password rule and staff creation limit.

Acceptance, negative: a cashier account cannot change prices, refunds, write-offs, settings or staff through the REST API.
Acceptance, positive: a cashier can complete a sale, and the sale and its stock move reach Supabase, after the change.

### Phase 2: money correctness

1. F-03 with the short-stock regression test.
2. F-11 with a two-part refund test.
3. F-10 with a backup schema check.

Acceptance: stock, sale totals and refund caps stay consistent when stock changes under a cart.

### Phase 3: cloud promises

1. F-04. Make the bring-your-own-project flow work, or remove the promise.
2. F-06. Add a CSP and move tokens out of localStorage where possible.
3. F-07. Canonicalise the hash, then test with two devices against a real project.

Acceptance: a new Supabase project receives the data, and a second device does not re-apply unchanged rows.

### Phase 4: test and offline hygiene

1. F-14. Fix the Windows test.
2. F-13. Make the service worker install resilient and always return a response.
3. F-09. Add the barcode fallback. This unblocks feature 2.
4. F-08, F-12 and F-16.

Acceptance: the full suite is green on Windows and Linux, and offline reload works with one missing asset.

### Phase 5: features

1. Feature 1, the 3D visual pass. Cheapest visible win.
2. Feature 2, scanning. It depends on F-09.
3. Feature 4, invoice photos. Run the paid-vision pilot before committing.
4. Feature 3, video layout. Reuse the feature 4 vision pipeline.
5. Feature 5, trials. Do it after the security work so a trial cannot become an authorization hole.

Acceptance for each feature: the full suite still passes at `--workers=1`, plus new tests for the added path, and a manual run on a phone-sized screen.

## 9. Open for the business owner

These calls are not technical. They set the design. The list below is the original seven. Status at handoff has the full deduplicated list, including the ones raised by the new work.

1. Paid vision or local OCR. Paid vision costs money per image and sends invoice or shelf images to a vendor. Local OCR is free and private but less accurate. Decide, and set a monthly budget per shop and a maximum per image.
2. Trial isolation. Same Supabase project with RLS, or a separate demo deployment. Also decide what a trial user may see and whether trial data is deleted, archived or exportable after seven days.
3. Who holds the Supabase project. The built-in project in `js/cloud-config.js:6` is shared by every shipped copy. Decide whether the owner, the developer or the pharmacy holds the project, who has the secret key, and whether that built-in project is a demo or production.
4. Invoice privacy. Decide where uploaded invoices are stored, how long they are kept, who can read them, and whether images may leave the device for OCR. Invoices can contain supplier, prescriber and patient data.
5. Rotation. Approve rotating every PIN and recovery code that may already have synced, and name the person who will do it.
6. Hardware. Decide whether to standardise on keyboard-wedge scanners, camera scanning on phones, or direct serial scanners. That choice changes feature 2.
7. Trial quotas. Decide the row, image and shop limits for a trial, and what happens when a trial converts to a paid shop.

## 10. Confidence and limits

Verified by direct reading at the commit above: the substantive content behind all 16 faults and their cited files, with three minor citation and count details corrected in the P1 review; the feature anchors in the code; the 43 of 44 test result; the CRLF failure; the Windows `npm.ps1` block; and the open sign-in gate on a fresh local copy.

Not verified: live Supabase RLS and multi-device sync, real camera and barcode hardware, GS1 DataMatrix decoding on physical packs, the ownership and content of the built-in Supabase project, vendor prices, OCR accuracy, and whether the public GitHub Pages demo matches this commit.

Where this document says unverified, treat the statement as a planning assumption, not a fact.
