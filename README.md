# Pharmacy 3D: POS and virtual pharmacy (prototype)

A browser-based pharmacy system. You scan or type a drug to sell it, see its cost, selling price and profit, and find exactly where it sits in a **3D model of the pharmacy**.

**Live demo:** https://jackedgudfellow.github.io/pharamcy/

It needs no install or build step and works offline once loaded. All data is stored in the browser (localStorage). The demo catalog uses Iraqi dinar (IQD).

## What's inside

### Sales screen (home)
- **Scan or type.** A USB/Bluetooth barcode scanner works anywhere on the page. You can also use the phone or laptop camera (📷) or type a name.
- **2D pack codes (GS1 DataMatrix).** Scanning the square code on a medicine box reads the product, batch, expiry and serial. At the till an expired pack is refused and a batch that was never received is flagged. In *Receive stock* and *Add drug*, one scan fills batch and expiry.
- **Search** that works in English and Arabic, matches brand name, active ingredient or barcode, and tolerates typos.
- **Cart.** Each line shows the selling price, cost, profit, shelf location and the stock left after the sale. Totals count up live, and you can add a discount.
- **Safety checks.** It warns about interactions between drugs in the same sale and asks you to confirm a prescription for Rx drugs. Out-of-stock drugs suggest in-stock alternatives with the same active ingredient.
- **Checkout.** You get an animated receipt you can print, and stock goes down automatically.
- **Available / Sold today tabs.** The Available tab shows drug cards with stock status, cost → price, margin and location, with filters for low stock, expiring, out of stock, fridge and Rx. The Sold today tab lists today's sales and the day's revenue, cost and profit.
- **Live mini virtual pharmacy.** Every scanned drug makes the camera fly to its shelf.

### Virtual pharmacy (3D)
- A full store: wall shelves, a fridge (2–8 °C), the island, and the counter with a register and scanner.
- **Every drug is rendered in 3D** in its own slot. The model (box, bottle, blister, tube, inhaler, spray or insulin pen) is generated from the package type and colour, with a printed label in English and Arabic. Out-of-stock drugs show as a transparent "ghost".
- **Search a drug** and the camera glides to its shelf. The slot glows, a beacon marks it, the boxes bounce, and an animated walking path is drawn from the entrance.
- A **sales heatmap** shows which shelves sell most.
- Hover a drug for its price and stock, or click it to open a rotatable 3D detail view.

### ➕ Add drug
- Fields include English and Arabic name, active ingredient, barcode (typed or scanned with the camera), package type, colour, cost, price, stock, alert level, expiry, batch, Rx, fridge and shelf location.
- A **live 3D preview** of the package updates as you type, along with the profit per unit.

### 📡 Scan pharmacy (build the virtual pharmacy from the real one)
1. Pick a shelf slot by clicking it in 3D or choosing shelf, level and slot.
2. Scan every drug sitting there.
   - A **known barcode** is moved to that slot in the 3D model.
   - A **new barcode** opens the Add drug form, with the barcode and slot already filled in.
   - **Count stock** mode sets each drug's quantity to the number of times you scan it.
   - **Auto next slot** moves to the next slot after each new drug.

A continuous camera mode lets you walk the shelves with a phone.

### Inventory and dashboard
- **Inventory:** a sortable table with stock bars, margins, days to expiry and status. You can export or import JSON and reset the demo data.
- **Dashboard:** today's revenue, cost, profit, margin and sales compared with yesterday; a 7-day revenue/profit chart; top sellers; a reorder list with suggested quantities; an expiring-soon list; and an activity log.

### Everywhere
- English ⇄ Arabic (full right-to-left layout), light/dark mode, smooth view transitions, and a layout that works on phones.
- Shortcuts: `/` search · `F9` checkout · `Esc` clear/close · `Alt+1–7` switch screens.

> ⚠️ The drug-interaction rules are a small demo set and are **not clinical advice**.

## New: faster selling, nicer screens, safer sales, sync

**Selling faster**
- **Quick-sale tiles**: your best sellers, one tap each. Hold a tile (or right-click it) to pin it.
- **Park a sale (F8)**: put a customer's cart aside, serve the next person, then tap it to bring it back.
- **Set prices**: one table for every drug without a price. You can fill prices from the cost (+20–50%).
- **Out of stock**: the app offers drugs with the same active ingredient that are in stock, showing where they sit and the price difference.

**Nicer to look at**
- **Dashboard**: a "needs attention" row, today hour by hour against yesterday, sales by shelf, and trend lines.
- **Real pack pictures**: cut from the shelf photo and shown on the 3D boxes and drug cards.
- **Receipt**: shows your pharmacy's name, logo, address and phone, in Arabic and English. Its QR code opens the sale for a return.

**Safer**
- **Staff logins (optional)**: pharmacist and cashier accounts with a PIN. A cashier needs a pharmacist's PIN to:
  - sell past a safety warning
  - give a refund
  - change prices
  - delete drugs, write off stock, or restore or reset data
- **Customer allergies**: written as drug families, so an allergy to penicillin catches amoxicillin.
- **"Same medicine twice"**: a warning when two products in one sale share an active ingredient.
- **Interaction rules**: 459 drug pairs.
- **End-of-day cash count**: count the notes and see whether the drawer is over or short.

**Sync between devices** (Settings → Sync between devices)
- **Where your data goes**: your own free Supabase project. Create it, paste the SQL the app shows into the SQL editor, then paste the Project URL and the anon key into the app.
- **Linking other devices**: each one scans the link QR shown on the first device.
- **Stock**: shared as ups and downs, not as a single number. Two tills selling the same drug at once both count.
- **Privacy**: each pharmacy can only read its own rows, using a secret code built into the link.

## Free trial links (no sign-up)
- **Make a link** on `make-trial.html` (e.g. `https://jackedgudfellow.github.io/pharamcy/make-trial.html`): load your signing key file once, type the pharmacy's name and how they reach you, choose 7 days, and press **Make link**. Copy it or send it on WhatsApp.
- **The client opens the link** on the computer or tablet they will use as the till. The full app opens with demo data, nothing to sign up for. A strip shows **Free trial · N days left** and your contact. Their data stays on their device.
- **When the days run out** the till locks and offers only **Export data**, so they can take their records with them. It locks at that moment even if the till is open.
- **It can't be stretched.** The end date is inside the link and signed with your private key (ECDSA P-256); the app checks it with the public key in `js/licence-config.js`. Editing the link, clearing the browser, or turning the device clock back does not add days.
- **Paid customers**: choose **Paid licence** and the number of days (365 by default). Sending a new link before the old one ends extends it.
- **Who needs a link**: only a new browser. Any browser that already had the app before links existed (saved data or a cloud account) keeps working without one. A new browser opening the site with no link sees **A trial link is needed**.
- **The signing key** (`pharmacy3d-trial-signing-key.json`) is the only way to make links. Keep it private, out of the repository (`.gitignore` blocks it), and backed up. If it leaks, make a new pair, put the new public key in `js/licence-config.js`, and remove the old one.
- **Local development**: on `localhost` no link is needed unless `localStorage['pharmacy3d.licenceForce']` is set.

## Seven-day trial accounts
- **Trials are given, not self-served.** The Pharmacy 3D team issues a one-time code tied to the customer's e-mail. On the sign-in screen, **Have a trial code?** opens the box for it. There is no open "start a trial" button.
- **The database owns the clock.** After seven days `p3d_is_member` and `p3d_my_role` stop answering for that shop, so every row policy and every sync write refuses it. The banner and the export screen only show what the server already does.
- **Before it ends**, the strip under the title counts the days and offers **Export data**. After it ends, the app opens an export screen instead of the till.
- **One trial per account and e-mail, ever.** A permanent use record survives cleanup, so deleting the trial shop does not allow a second free trial.
- **Removal**: 14 days after the trial ends, `p3d_cleanup_trials()` deletes the trial shop and its data. Only an operator, or the database owner with a schedule, runs it. The app never calls it.
- **Limits**: 200 medicines, 1000 saved rows, 3000 stock moves and 256 KB for any one row. A trial does not use one of the five shops an account may own.
- **Keeping it**: after payment an operator calls `p3d_convert_trial` with the shop id. The shop becomes a normal pharmacy and the limits stop.
- **Operators**: the database owner adds operator accounts in `p3d_operators` and issues codes with `supabase/operator.sql`. No client can make itself an operator.

## Your real pharmacy, and interaction warnings
- **Your two wall cabinets** (from the shelf photo) are in the 3D store: white cabinets with blue doors and glass shelves on top, holding 38 medicines in the same spots as in the photo. Prices are not set yet, and a medicine can't be sold until it has a price. Stock counts are estimates. A few names are marked "To confirm".
- **Shelf view in the side menu:** a small live picture of your cabinets sits under the menu buttons. Tap it to open the full front view.
- **Shelf colours follow the app theme.** In Edit layout, any shelf can use the theme colour or a colour of your choice. There's also a new **Add cabinet** button.
- **Contraindication warnings:** ringing up clopidogrel (Plavix) with omeprazole or esomeprazole (Losec, Nexium, generic omeprazole) shows a red **Do not combine** warning, plays an alert sound and shows a notice. Checkout then asks for confirmation, and an override is recorded with the sale. Other pairs are also covered: clopidogrel with warfarin or NSAIDs, and warfarin with aspirin or NSAIDs. Medicines are matched by their active ingredient, so any brand you add is checked. This is a small, hand-picked list, not a full interaction database.

## New in round 4
- **Returns and refunds:** return any part of a sale from Sold today, from the receipt, from a customer's history, or by typing the receipt number. Stock goes back into the batch it came from, and the refund shows in every total.
- **Customers:** customer accounts with purchase history. At checkout, choose a customer and **Pay later** to put the sale on their account. Payments are recorded on the Customers screen, and the dashboard shows the total owed.
- **Supplier orders:** **Create orders from low stock** makes one draft per supplier, with quantities based on how fast each drug sells. You can then edit, **Mark as sent** (copies the order text for WhatsApp) and **Receive delivery**, which adds each line as a new batch with its expiry.
- **Expired stock:** expired batches are never sold. The dashboard lists them with **Write off** buttons and shows **Losses this month**. Damaged items can be written off from a drug's details.
- **Sales forecast:** each drug shows how many it sells per day and how many days its stock will last. There's a **Running out soon** list, and **Slow movers** lists drugs with no sale in 30 days.
- **Price history:** every cost or price change is recorded, with who made it (set your name in Settings).
- **Labels:** print shelf price labels or small stickers with real barcodes (EAN-13 / Code 128).
- **Layout editor:** in the 3D store, **Edit layout** lets you drag shelves on the floor, rotate them, change their width, levels and slots, rename and recolour them, and add or remove shelves, islands and fridges.
- **Walk me there:** the 🚶 button on a drug (its detail window, the inventory table, or after Locate) opens the 3D pharmacy at the front door and walks at eye height along the floor arrows to its shelf. Directions on screen say which way to turn and how many metres are left, then which side the shelf is on and the level and slot. You can skip to the shelf, stop, walk again, or add the drug to the sale. The route goes around shelves and the counter, even after you rearrange them in Edit layout.
- **Build from photos:** in the 3D pharmacy (or Shelves), 📷 Build from photos takes photos or videos of your shelf units. Each one becomes a unit in 3D: the shelf boards set its levels, and drug names that can be read on the packs are placed on the right level and slot (your own drugs first, then drugs from the Ministry of Health list, added as new drugs marked for checking). For a video, film one shelf slowly from left to right. You review everything before it is built: the unit's name, kind, levels and slots, and each drug's place, and choose to add the units or replace your current ones. Pictures are read on the device and never uploaded. Limits: the room itself is not measured (units are placed along the walls, then you can move them in Edit layout), and small or unreadable labels (bottles, blisters, far-away packs) are missed.
- **Cashier mode** (in Settings): bigger text and buttons for touch screens. Quick cash buttons (Exact / 10,000 / 25,000 / 50,000) fill in the Paid box.
- **Backups:** a copy is saved automatically once a day in the browser (the last 14 are kept). Settings lets you back up now, download a backup or restore one.
- **Works offline and installs like an app:** a service worker caches the app, so it opens without internet, and on a phone you can choose "Add to Home screen". The top bar shows "Saved on this device" or "Offline".

Still to do: shared stock across devices with logins (needs a Supabase or Firebase project) and a real drug-interaction database (needs a medical data source, reviewed by a pharmacist).

## Colour themes
Open **Settings** (⚙ at the bottom of the sidebar) to choose one of six themes: Mint clinic, Pharmacy green, Ocean blue, Lavender, Warm sand or Night teal. Each one tints the sidebar, background, cards and the 3D store. Settings also has the language and how many days ahead to warn about expiry.

## The virtual pharmacy opens on demand
The 3D pharmacy no longer takes space on the screen. It opens only when you look for a drug: the 📍 pin next to a search result or a drug card, **Find on shelf** in the top bar (or `F3`), **Locate** in a drug's details or the inventory, and **Scan pharmacy**. Close it with ✕ or `Esc` to go back to where you were.

## New in round 2
- **Faster cashier:** type `3*` before scanning to add 3; the cursor stays in the search box; **Undo last** (or `Ctrl+Z`); a **Paid** box that works out the change.
- **Batches (first-expiry-first-out):** each drug keeps its stock as batches with their own expiry dates. Sales take from the earliest batch first, and **Receive stock** adds a new delivery as a batch.
- **Prescription record:** selling an Rx drug asks for the doctor, the patient and the prescription number. These appear on the receipt, in Sold today and in the dashboard's prescription log.
- **Import from Excel or CSV:** column names are matched in English or Arabic, and a preview shows new and updated drugs before anything changes. Use **Template** for an example file.
- **Box photos:** photograph the front of a box in Add drug and it is printed on the 3D model.
- **Fairer dashboard:** today is compared with yesterday at the same time of day. There's also an **End-of-day report** (print, or copy as text).
- **Phones:** the scan-pharmacy panel becomes a bottom sheet, and the 3D view keeps the selected shelf above it.

## Run locally

```bash
# any static server works
python3 -m http.server 8000
# open http://localhost:8000
```

Camera scanning needs HTTPS or `localhost`.

## Project structure

```
index.html          app shell
css/styles.css      design system, light/dark, RTL, responsive
js/app.js           navigation, sales screen, virtual pharmacy, scan mode
js/store.js         state, persistence, stock/sales logic, alerts, alternatives
js/importer.js      Excel/CSV import with column matching
js/sample-data.js   demo catalog (36 drugs), store layout, interaction rules
js/scene3d.js       Three.js pharmacy: shelves, fly-to, paths, heatmap, slot picking
js/packages3d.js    procedural 3D drug packages + live preview viewer
js/dialogs.js       add/edit drug form, drug detail
js/views.js         inventory table, dashboard
js/scanner.js       USB scanner detection + camera barcode reading
js/gs1.js           GS1 DataMatrix parsing (GTIN, batch, expiry, serial)
js/themes.js        the six colour themes
js/customers.js     customer accounts and pay-later balances
js/orders.js        supplier orders: draft, send, receive
js/returns.js       returns and refunds
js/labels.js        printable price labels and barcodes
js/backup.js        daily backups in IndexedDB
js/layout-editor.js 3D layout editor and walk-through
sw.js               offline cache (service worker)
js/i18n.js          English/Arabic strings, bilingual fuzzy search
vendor/             three.js, OrbitControls, ZXing (barcode fallback)
```

## Ideas for next steps
- A backend (e.g. Supabase or Firebase) so several devices share one stock, with sign-in and roles (cashier, pharmacist, owner).
- A real drug database import (Excel/CSV), supplier orders and purchase invoices.
- Batch-level stock (first-expiry-first-out), returns, customer accounts and debts.
- A layout editor to drag shelves around so the 3D store matches your real floor plan.
- Photo-based package textures (photograph the real box and wrap it on the model).
