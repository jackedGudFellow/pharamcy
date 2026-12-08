# Security notes

## Where the Supabase session lives

The access token and refresh token are saved in `localStorage` (`pharmacy3d.session`), and the pharmacy membership is cached next to them (`pharmacy3d.member`). This is a static site with no server of its own, so there is no place to set an `HttpOnly` cookie: the browser talks to Supabase directly.

The trade-off: a script injected into the page could read the session. The app reduces that risk by serving no inline scripts, by using a strict Content Security Policy, and by keeping user text out of HTML. Access tokens are short lived; signing out clears the stored session.

If this is deployed behind a small backend later, move the session there and set `HttpOnly; Secure; SameSite=Strict` cookies. That is the stronger option. Do not put a Supabase secret key in the app: `js/cloud.js` refuses one, and the built-in project is empty on purpose.

## What the server decides

- Device writes go through `p3d_push_drugs`, `p3d_push_records` and `p3d_push_moves`. These read the caller's role from `p3d_members` on every call, so a cached role cannot grant more.
- A cashier may write sales, customers, closings, audit lines, stock moves that take stock out, and the two ledger lines a sale makes (a positive `credit`, a negative `payment`). Medicines, prices, settings, write-offs, staff accounts, refunds, payouts, other ledger lines, and stock additions need an owner or pharmacist. A cashier may append an audit line but never change one; client-supplied `device` is ignored for audit rows.
- A recorded sale or credit payment is append-only for a cashier: the same retry is accepted, but its amount cannot be rewritten. A sale total cannot be negative.
- The data tables are select-only for the browser. Direct inserts, updates and deletes are refused.
- Staff passwords need 10 characters with a letter and a number. Adding staff is limited to 10 per pharmacy per 10 minutes and writes an audit row.

## Trials

- A trial is a normal shop plus a row in `p3d_trials`. `p3d_is_member` and `p3d_my_role` refuse an expired trial, so RLS and every write function refuse it. The countdown is only the visible part.
- Trials are issued, not self-served. `p3d_operators` can be written only in the SQL editor by the database owner: the browser has no insert grant and no policy. An operator calls `p3d_issue_trial(email, shop name, days)` and gets a one-time code bound to that confirmed e-mail. The code expires unused after 14 days by default.
- `p3d_redeem_trial(code)` locks the code row, checks the signed-in confirmed e-mail, creates the shop and its private demo, and writes `p3d_trial_uses`. That use row is permanent: cleanup never deletes it, so the account and the e-mail get one trial for good.
- `p3d_create_trial_shop` is internal; the browser has no execute grant.
- Quotas: 200 medicines, 1000 saved rows, 3000 stock moves and 256 KB per row. A trial does not use one of the five paid shops.
- Grace deletion: `p3d_cleanup_trials()` deletes a trial shop and its data 14 days after expiry. Only an operator or the database owner runs it, by hand or with a schedule such as pg_cron. The app never calls it.
- Conversion: after payment an operator calls `p3d_convert_trial(shop)`. Access and the five-shop limit return, the use row stays, and the quotas stop.

The trust boundary: audit rows are immutable for cashiers only. Owners and pharmacists can edit them, so the audit list is an operational trail, not tamper-proof evidence. A cashier can also choose any positive credit amount and any negative stock move; there is no size limit on either. That means a cashier can still overstate a customer's credit or write stock down. Both are open business decisions, not accidental gaps.

## PINs

PIN and recovery verifiers never leave the device. New verifiers use PBKDF2-SHA256 (210,000 iterations); an older SHA-256 hash is upgraded on the next successful sign-in. See `js/staff.js` and the F-01 cleanup in `supabase/migrations/20261203_security.sql`.

## Applying the database change

Run `supabase/schema.sql` for a new install. For an existing install, run `supabase/migrations/20261203_security.sql` and then `supabase/migrations/20261204_trials.sql`. The trial down migration also removes operators, codes and the permanent use records, and deletes trial shops. The security down file cannot restore PIN or recovery material that the up file deleted.

Apply the migration and update every device in the same maintenance window. A new device cannot sync before the migration, because the functions it calls do not exist yet. An old device cannot sync after it, because direct table writes are revoked.

Operators and trial codes are made from the SQL editor with `supabase/operator.sql`. The app never issues a code.

After running it, check the functions and grants:

```sql
select proname, prosecdef, proconfig from pg_proc where proname like 'p3d_%' order by proname;
select has_table_privilege('authenticated', 'p3d_records', 'INSERT') as records_insert;  -- false
```

The app accepts a project URL only on `*.supabase.co`, or a local `localhost` / `127.0.0.1` server, because that is what the CSP allows. A self-hosted Supabase on another domain needs that host added to `connect-src` first.

`frame-ancestors 'none'` is sent by the Vercel header. A meta tag cannot set it, so a different static host needs that header added there too.

## Invoice photos and the OCR policy

Invoice reading is local and off the network. The photo goes to a Web Worker on the same device, and the pharmacy's Supabase connection never receives the image. `js/invoice-ocr.js` has a small provider registry if a paid vision service is approved later; no provider is registered and no key or endpoint ships in this build.

The engine is Tesseract.js, vendored under `vendor/tesseract/` with its English and Arabic language files. Nothing loads from a CDN. The bundle is 17.6 MB (18,440,518 bytes), so it is not in the first-load path and not in the service worker's install list: `js/invoice-ocr.js` imports it only when someone opens an invoice. After the first successful read the service worker keeps the files in its runtime cache, so later reads work offline. The first read needs the files once, either from the deployment or from that cache.

The Content Security Policy needed two small additions for this: `script-src 'self' 'wasm-unsafe-eval'` and `connect-src ... data:`. The WebAssembly engine compiles its module from bytes (the wrapped core file is a base64 data URL), which `script-src 'self'` alone refuses. `wasm-unsafe-eval` permits WebAssembly compilation and nothing else: it does not allow `eval`, `new Function`, string timers, or remote scripts. `data:` in `connect-src` lets the engine fetch that local base64 module; it does not add a network host. The worker is a blob built from a local file, which the existing `worker-src 'self' blob:` already allows. The CSP change is in `index.html` and `vercel.json`; it is the narrowest permission the engine needs.

Photos are kept in the `photos` IndexedDB store under `invoice:<invoice id>:<n>`, not in the synced JSON. They are not uploaded by `js/sync.js`. Deleting the browser's site data deletes them, like drug photos. Retention is an owner decision; there is no automatic deletion in this build.
