# Lead decisions

Lead engineering calls, with reason and how to reverse. Add new entries at the top of the log section, newest first, and keep the date.

## 2026-12-03

### Shift end: only branches with a passing review and test proof were merged

At the end of the shift, `fix/barcodes-sync` was the only unmerged branch with a finished review. `feat/trials`, `feat/video-layout` and `feat/invoice` stay on their branches. `feat/trials` also carries a database migration, and it has neither a full suite run nor a re-review of its review fixes.

Reason: merging a branch that carries a schema change without a full suite and a review puts an untested migration behind a live project. A branch that is not merged is cheap to finish; a bad migration in production is not.

Reverse: after the steps in the status section of `7lmiq.md`, merge the three branches with `--no-ff` in the order given there, then run the suite and `test:db` on combined `main`.

### Trials are issued by an operator as a one-time code bound to an email

An operator runs `p3d_issue_trial(email, shop name, days)`. It returns a one-time code bound to the lower-case address, valid for 14 days by default. Redeeming it requires the signed-in confirmed email to match. One trial per account and per email, forever. There is no self-service trial button.

Reason: a trial is given to someone to try, and an open create call let any signed-in account make shops. Binding the code to the email and recording the use in `p3d_trial_uses` also stops the same person starting a fresh trial each week.

Reverse: this is an owner decision first. Then edit `p3d_redeem_trial` and `p3d_create_trial_shop`, or delete the row from `p3d_trial_uses`. Do not expose `p3d_create_trial_shop` to the browser again.

### A barcode reader is recognised by key timing, and its text is removed from the wrong field (7lmiq.md section 7)

A burst is a reader when it shows one of two timing signals: a fast burst (average key gap 30 ms or less), or a long code of at least 10 characters with a very even slow rhythm (70-220 ms average, no more than 20 ms between its shortest and longest gap). A person typing 6-8 digits at 40 ms is between those signals and is never acted on. Enter or the configured end character ends a code early; a pause ends a fast reader without Enter, and also ends a long slow code of 12 or more characters without Enter. If the accepted burst landed in a text field, its text is removed. Password fields are never touched, and a field inside an open dialog is left alone because the dialog owns it. Search boxes and the scan-pharmacy input are marked `data-scan-field` because they read scans themselves, so the global listener leaves them alone. A GS1 group separator is kept in the buffer even when the target is an editable field.

Reason: one timing threshold cannot separate a 40 ms typist from a 100 ms Bluetooth reader. Two signals do: a wedge reader is much faster, and a slow reader is much more even than a person. Removing text from an unrelated field is the destructive step, so it runs only after a burst passes one of those signals.

Reverse: change `scanner.gap` in Settings (it is the longest allowed pause, not a speed threshold), or remove the `data-scan-field` attribute from a search box. Turning the listener off means scanners only work in the two search boxes.

### A scanned code the app does not know opens a one-field quick add (7lmiq.md section 7)

The dialog asks for the name and shows the scanned code plus any GTIN, batch, expiry and serial the code carries. Price is optional. Saving links every code the pack carries (the printed barcode and the GTIN) to the new drug, and refuses if any of them already belongs to another drug. The drug is always created with zero units: the dialog does not invent stock. Units can be entered in the same dialog; they are received through the normal `receiveStock` path with a cost, batch and expiry, so the unit has a cost and an audit row. Only after that does a priced drug go into the cart at the till. In scan-pharmacy mode it is placed in the slot that was being scanned, still with zero stock, because placement is not receiving.

Reason: adding a new pack should not start with the full drug form. The name is the only field a person must decide. Stock that was never received must not become a sale with invented profit, which is what a default of one unit and a cost of zero did.

Reverse: in `js/app.js`, call `openDrugForm` from `unknownBarcode` and the unknown branch of `scanCode` again. The full form still accepts extra codes and has its own stock field.

### A drug keeps a list of codes, not one barcode (7lmiq.md section 7)

`barcode` stays the printed primary code. `barcodes` holds any other codes linked to the same drug, and `byBarcode` checks both through a local map built from `state.drugs`. The map is rebuilt after any store change, with no network.

Reason: the same pack can arrive with a case code, an inner code or an older label. One code per drug forces duplicate drug records.

Reverse: ignore `barcodes` in `js/store.js` and delete the extra field from the form. No existing `barcode` changes.

### Linked barcodes travel with the drug record (F10)

`barcodes` is part of the drug payload in `js/sync.js`, both ways. Push sends it to the server-checked `p3d_push_drugs` RPC, which only an owner or pharmacist may call; pull applies it with the rest of the drug. The local code index is rebuilt after a sync, so another device can scan the new code at once.

`drugMeta()` cleans the list with the same `cleanCodes()` the store uses and leaves an empty list out entirely. A drug with no extra codes therefore hashes the same on every device, including an older row that stored `barcodes: []`, so the canonical hash neither re-pushes nor re-applies it.

Changing a barcode or a linked code in the drug form now asks for a pharmacist, like a price, cost or stock change. A cashier cannot add or change codes locally, and the server would reject the drug push anyway.

Reason: a code linked on one till is useless if the other tills cannot scan it, and an empty list is not a different product from a missing one.

Reverse: remove `barcodes` from `drugMeta` and the extra-code comparison in `openDrugForm`, and restore the device-local note. No server or table change is needed: the RPC already stores the whole drug jsonb.

### Camera formats are requested only when BarcodeDetector supports them (F-09)

`getSupportedFormats()` is asked first and the detector is built with the intersection. If the call or the constructor fails, ZXing is loaded instead of showing a camera error. The modal records which engine ran in `data-cam-engine`.

Reason: a browser can expose BarcodeDetector and still reject `data_matrix`, which used to leave the camera with no reader at all.

Reverse: build the detector with the full format list and remove the try/catch. Do not: that is the original fault.

### Work is split across three branches

`fix/security`, `fix/correctness`, then `feat/3d-look`. After those come scanning, trials, invoice OCR and the video layout, in the order of section 8 in `7lmiq.md`.

Reason: security and money first. A feature built on a cashier who can rewrite prices, or a till that oversells, has to be rebuilt.

Reverse: reorder the branches and the merge order. The code does not depend on this order.

### Invoice and shelf-video reading default to free local recognition

Any paid vision API is an optional provider setting and is off by default.

Reason: no spending without the owner, and invoice or shelf images can contain supplier, prescriber or patient data.

Reverse: switch the provider setting to the paid service and set a monthly limit. The manual entry path stays either way.

### Overselling is blocked at checkout (F-03)

A cart line above the stock that can still be sold stops the whole sale before anything is recorded. There is no partial sale and no negative stock. The cashier sees the drug, the requested quantity and the available quantity.

Reason: a sale that books more than the stock it took makes stock, revenue and profit disagree. Blocking is reversible; a wrong balance is not.

Reverse: in `js/store.js`, `checkout()` could clamp each line to what is left instead of throwing `INSUFFICIENT_STOCK`, and `runCheckout` in `js/app.js` would drop its early `stockShortages` check. That partial-sale behaviour needs a visible warning on the receipt.

Owner question: should a pharmacist be able to override the block for a counted stock correction at the counter? The current answer is no.

### A backup restore rejects the whole file when its shape is wrong (F-10)

Unknown top-level keys, non-list record groups, a layout without a units list, malformed batch entries, malformed layout units and settings that are not an object all throw `Invalid backup`. Restore then builds and normalises a candidate copy and replaces the live state only after every step succeeds, so a nested value that still throws cannot wipe the current data. Existing data is left untouched by any refused file.

Reason: a crafted or corrupt backup must not inject fields that later code trusts, and a failed import must not be worse than no import.

Reverse: change `checkBackup()` in `js/store.js` to ignore unknown keys, and assign the candidate before normalising. Do not: that reopens both the injection and the data-loss path.

### The refund cap states the signed-total rule (F-11) (clarified, no behaviour change)

`refundLimit()` now reads as the sale total plus the (negative) totals of its refunds, floored at zero. The base commit already produced the same number through a double-negative `reduce`; this change makes the rule auditable and the new test is a characterisation test, not proof of a base defect.

Reason: a cap that is hard to read is a cap that gets "fixed" into an over-refund. The limit, not the rounding guard, must be the thing that stops a second refund.

Reverse: restore the old expression in `js/store.js`. The numbers are the same at this commit; the old form is just harder to audit.

### Service worker install is best effort, and every fetch gets a response (F-13)

One missing optional file no longer aborts the offline cache. A navigation with no network and no cache gets a small offline page with status 503; any other uncached request gets an empty 504. Cache version is `p3d-accounts-3` (was 2 before the invoice files).

Reason: a single 404 used to leave the till with no offline cache, and `respondWith(undefined)` produced a failed network response.

Reverse: restore `cache.addAll` and the unguarded race in `sw.js`. Do not, because it makes offline install fragile again.

### Text files use LF in the repository (F-14)

`.gitattributes` sets `text=auto eol=lf` for text, with binary rules for images and fonts. `supabase/schema.sql` was re-checked out with LF in this change; no other file's line endings were rewritten.

Reason: the SQL test compares the file byte for byte with the template literal in `js/cloud-sql.js`, and Windows checkouts used CRLF.

Reverse: delete `.gitattributes` and let each clone's `core.autocrlf` decide. The test then fails again on Windows.
