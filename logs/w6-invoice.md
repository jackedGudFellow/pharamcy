# W6: supplier invoice photos (7lmiq.md section 7, feature 4)

Branch `feat/invoice`, worktree `C:\Projects\Pharmacy-3d-systems-agents\wt-invoice`, base `040b7dc`.

## What it does

The Invoices screen takes one or more photos (camera or file) of a supplier invoice or the warehouse sales sheet. The photo is read on the device. The review table shows supplier, invoice number, date, total and lines (name, barcode, qty, unit cost, batch, expiry, sale price). Lines are matched to stock by barcode first, then by a strong name match. Every match is a visible select and can be changed to another drug, "create new drug", or "skip this line".

Nothing is written until Confirm. Confirm books every line through `receiveStock`, the same function the manual receive dialog and `receiveOrder` use, so stock, batches, expiry, cost, sale price and price history move together. The invoice record (supplier, number, date, totals, line list, photo keys) is kept in `state.invoices`; it appears under delivery history and filters by supplier. Each price-history row that an invoice sets carries the invoice number and supplier, shown in the drug detail.

Unknown lines create a drug with qty 0, then receive the invoiced units. No stock is invented. A new drug takes the printed sale price when present; otherwise its price starts at cost, never a guessed margin.

A cashier cannot see the Invoices nav item, cannot open the screen (`go()` refuses), and `confirmInvoice` returns `forbidden`. The server already refuses any record kind outside `p3d_cashier_kind`, so an `invoice` push from a cashier is rejected by `p3d_push_records`. A test adds `invoice` to the existing cashier-refusal matrix.

Duplicate supplier + number: the review returns the existing invoice and the UI warns with its date/total. Booking again is a deliberate second click and records `duplicateOf`.

## Files

- `js/invoice.js` - screen, upload, review table, history, duplicate warning.
- `js/invoice-parse.js` - Arabic/Latin digits, dates, amounts, TSV table columns, loose fallback, two-pass merge.
- `js/invoice-ocr.js` - lazy Tesseract provider, SIMD probe, two language passes, provider registry.
- `css/invoices.css` - cards, review table, RTL logical layout.
- `js/store.js` - `invoices`, invoice photo keys in the photos store, duplicate/receive functions, price-history reference, backup keys.
- `js/sync.js` - `invoice` record kind (not a cashier kind).
- `js/app.js`, `index.html`, `js/i18n.js`, `sw.js`, `js/dialogs.js`, `SECURITY.md`, `vercel.json`.
- Tests: `tests/invoice.spec.mjs`, `tests/invoice-ocr.spec.mjs`, `tests/invoice-fixture.mjs`; `tests/security.spec.mjs` and `tests/fixtures.mjs` small updates.

## OCR engine and size

Vendored Tesseract.js 7.0.0 and tesseract.js-core 6.1.2. No CDN. Language data is `4.0.0_best_int` English and Arabic.

| File | Bytes |
|---|---:|
| `tesseract.esm.min.js` | 63,220 |
| `worker.min.js` | 111,307 |
| `tesseract-core-lstm.wasm.js` | 3,954,181 |
| `tesseract-core-lstm.wasm` | 2,871,085 |
| `tesseract-core-simd-lstm.wasm.js` | 3,954,569 |
| `tesseract-core-simd-lstm.wasm` | 2,871,377 |
| `eng.traineddata.gz` | 2,952,873 |
| `ara.traineddata.gz` | 1,661,906 |
| **Total** | **18,440,518 (17.6 MB)** |

The engine is dynamically imported only when someone opens an invoice. It is not in `index.html` and not in the service worker install list. The worker runtime-caches the files on first use (`vendor/` is cache-first in `sw.js`), so later reads work offline. The first read needs the assets once.

## Measured OCR accuracy

Generated 1880 px wide PNGs, printed tables, Chromium, `invoice-ocr.spec.mjs`. A field counts only when it equals the fixture exactly after numeric normalization. Production runs two passes and picks the invoice's script for names; the table below is the single pass that supplies the winning values, so it is not inflated by the merge.

| Sample | Pass | Time | Confidence | Header | Line fields | Names |
|---|---|---:|---:|---:|---:|---:|
| English | `eng` | 8.8 s | 88 | 4/4 | 18/18 (barcode, qty, cost, batch, expiry, price) | 3/3 |
| Arabic | `eng+ara` | 9.0 s | 82 | 2/4 (date, total missed) | 16/18 | 2/3 |

Arabic detail: the date was read from a data-row expiry (`2027-10-12`) and the total line came back as `Ed VV, 000 Kl`, so both header fields are blank/wrong and the pharmacist must fix them. One expiry was one day off (`2027-10-01` vs `2027-10-31`). Barcodes, quantities, costs and sale prices were right on all three lines; one batch was lost on the third line. Arabic names were partly readable (`بروفين`, `نيكسيوم` fragments) but one came back as `Jgalu 9٠٠ &lo`. This is the honest limit of free local OCR on a clean synthetic invoice; handwriting will be worse. The editable review table is the safety net, and the UI warns when the reader reports low confidence or missing fields.

English price initially failed under the combined model (it read `2,500` as `0`). The app therefore runs an English pass and a combined pass and merges them. On English it uses the English values; on Arabic it uses the combined names and numbers, filling zeros from the other pass. Two passes roughly double read time (about 18 s in the test browser on one photo).

## Decisions taken

1. **Local OCR only, no provider enabled.** `js/invoice-ocr.js` has `registerVisionProvider` for a later paid provider, but none is registered and no key/endpoint exists. Reversal: register a provider and expose a setting; manual entry and the review table stay.
2. **Invoice JSON syncs, photos do not.** The record has `photoKeys`; bytes live in the `photos` store under `invoice:<id>:<n>`, the same pattern as drug photos. Reason: a photo does not belong in a JSON record or a cloud row. Reversal: add an uploader for the photos store; that is a privacy decision for the owner.
3. **No automatic deletion or retention limit.** Reason: deleting the paper trail is not reversible; keeping it is. Reversal: add a retention setting and a delete action, both owner decisions.
4. **CSP additions are the narrowest that work:** `script-src 'self' 'wasm-unsafe-eval'` for WebAssembly compilation and `connect-src ... data:` for the core's embedded base64 module. No `unsafe-eval`, no new network host, `worker-src` unchanged. Reversal: remove both additions and the invoice reader; the rest of the app does not use them.
5. **Duplicate guard is a warning, not a hard block.** A real supplier can send a corrected invoice with the same number; the pharmacist can book it after seeing the first one. Reversal: remove `allowDuplicate` and return the duplicate as an error.
6. **Supplier is matched by normalized name; a new name creates a supplier.** Reason: invoices often arrive before the supplier record. Reversal: require picking an existing supplier in the review table.
7. **New drug price falls back to cost when the paper has no sale price.** Reason: zero would hide the drug from pricing reports; cost is the only number on the paper. Reversal: leave price 0 and force the owner to price it.
8. **Cashier refusal is in the UI, the store and the server.** The server needed no schema change because `p3d_cashier_kind` already allow-lists cashier kinds; `invoice` is not one. Reversal: add `invoice` to that function, which would be wrong.

## Owner questions

- How long should invoice photos be kept, and should the owner be able to delete an invoice record and its photo?
- Should invoice records sync to Supabase (without photos) by default? They do in this build because they are a normal record list.
- Is a paid vision provider wanted for Arabic/handwriting, under what monthly cap, and who holds the key?
- Should a corrected invoice with the same number replace the first record instead of creating a second?
- For a new drug with no printed sale price, should the app ask for the price before confirm instead of using cost?

## Proof

- `tests/invoice.spec.mjs`: English photo read -> review -> edit -> confirm -> stock/cost/batch/price history/invoice/photo assertions; Arabic photo read -> corrected review -> confirm; duplicate warning and second booking; cancel changes nothing; cashier hidden/refused in UI and store.
- `tests/invoice-ocr.spec.mjs`: measured table above.
- Red proof: same tests in a detached worktree at `040b7dc` fail because `#invoiceFiles`/`data-view="invoices"` do not exist.
- Existing `scanning`, `money`, `security`, `service-worker`, `smoke` specs pass after the CSP/test updates.

## Undone

- No live-camera capture test; the file input has `capture="environment"` and the existing camera scanner code is untouched.
- No handwriting sample. Printed only, best effort by the same engine.
- No photo retention UI.

## Handoff state (2026-12-03)

Head: the handoff commit at the tip of `feat/invoice`; its parent `9ac2fd4` is the merge of `d7b83ff` into `feat/invoice`. Worktree clean after the handoff commit. Log: `logs/w6-invoice.md`.

Finished and verified:

- Invoice flow tests `invoice.spec.mjs`: 5/5 pass. Covered English and Arabic photo read, review edits, confirm, stock/cost/batch/price-history/invoice/photo assertions, reload persistence, duplicate warning and second booking, cancel changing nothing, cashier hidden and refused in UI and store.
- OCR measurement `invoice-ocr.spec.mjs`: 2/2 pass. English 4/4 header, 18/18 line fields, 3/3 names. Arabic 2/4 header (date/total missed), 16/18 fields, 2/3 names. Numbers in the table are measured, not estimates.
- Pre-merge full suite: 106/106 pass in 11.9 minutes (`--workers=1`, temp config on port 4319, heavy.lock held).
- Post-merge targeted run: 57/58 pass (`low`, `medium`, `security`, `invoice`, `invoice-ocr`, `smoke`). The one failure was `security.spec.mjs` "role refresh: cached only offline, sign-in on 401, retry on a server error"; it passed alone immediately afterwards (1/1), so it is a timing flake in the batch, not a code change.
- Red proof: in a detached worktree at `040b7dc` with the new tests copied in, `invoice.spec.mjs` fails waiting for `[data-view="invoices"]`, and `invoice-ocr.spec.mjs` fails importing `/js/invoice-ocr.js`. Red worktree removed.
- `git diff --check` clean before the handoff edit.

Unfinished:

- Full suite was not rerun after the `d7b83ff` merge, because the hard stop arrived before a 12-minute run could finish. Run it first next session.
- `npm.cmd run test:db` (real Postgres via Docker/WSL) was not run. The server side needed no invoice-specific SQL: `p3d_push_records` already refuses any kind outside `p3d_cashier_kind`, and `invoice` is not in it. The UI cashier push is covered in `security.spec.mjs`.
- No retention/delete UI for invoice photos. No live-camera capture test. Handwriting is untested; printed only.
- Oracle self-review could not run: its default model `opencode-go/hungerg-free` was unavailable. No oracle findings were received. Manual review found no open Critical/High issue, but a second reviewer should inspect `confirmInvoice`, the two-pass merge and the photo-key cleanup in `store.js`.
- The merge resolved `js/app.js` by combining the invoice access callback with `syncRoleControls`, and `js/dialogs.js` by keeping the cashier write-off hide and the invoice price source line. Re-read those two hunks first.

Exact next steps:

1. Take `C:\Projects\Pharmacy-3d-systems-agents\heavy.lock` with `feat/invoice`, run `npx.cmd playwright test --config <temp config on a free port> --workers=1`, release the lock.
2. Run `npm.cmd run test:db` in `tests/` under the same lock; confirm the existing role matrix still passes.
3. Re-run the single security role-refresh test if it flakes again; it is not invoice code.
4. Decide photo retention and whether invoice photos should ever sync. Both are owner questions below.
5. A second reviewer should inspect the two merge hunks and the Arabic OCR limits before calling the feature finished.

Owner questions (same as above, repeated for handoff):

- How long are invoice photos kept, and who can delete an invoice record and its photo?
- Should invoice records sync (they do, without photos), or stay only on the device that booked them?
- Is a paid vision provider wanted for Arabic and handwriting, under what cap, and who holds the key?
- Should a corrected invoice with the same supplier and number replace the first record instead of adding a second?
- For a new drug with no printed sale price, should the app require a price before confirm instead of starting at cost?
