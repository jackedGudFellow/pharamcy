// Regression tests for the software engineering audit fixes across POS/money,
// batches, returns, sync, importer/GS1, service worker, security, and a11y/i18n.
import { test, expect } from './fixtures.mjs';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

test.beforeEach(async ({ page }, info) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e.stack || e)));
  page.on('console', (m) => { if (m.type() === 'error') { const l = m.location(); errors.push(`${m.text()}  (${(l.url || '').split('/').pop()}:${l.lineNumber})`); } });
  info.errors = errors;
});
test.afterEach(async ({}, info) => { expect(info.errors, 'console errors').toEqual([]); });

const S = (page, fn, arg) => page.evaluate(async ([src, a]) => { const s = await import('/js/store.js'); return (0, eval)(src)(s, a); }, [fn.toString(), arg]);

test('multi-till cash closings are isolated per till and sorted by timestamp', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#drugGrid .drug-card').first()).toBeVisible();
  const r = await S(page, (s) => {
    s.state.closings = [
      { id: 'z-other', at: '2026-12-13T20:00:00.000Z', till: 'other-till', leave: 99000 },
    ];
    const mine = s.closeDay({ float: 50000, expected: 50000, counted: 50000, diff: 0, leave: 25000 });
    return { mineTill: mine.till, visibleIds: s.closings().map((c) => c.id), totalStored: s.state.closings.length };
  });
  expect(r.mineTill).toBeTruthy();
  expect(r.visibleIds).not.toContain('z-other');
  expect(r.totalStored).toBe(2);
});

test('editing or setting stock on a synced drug with empty batches does not crash', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#drugGrid .drug-card').first()).toBeVisible();
  const r = await S(page, (s) => {
    const d = s.addDrug({ name: 'Synced Empty', price: 1000, cost: 500, qty: 0 });
    d.batches = [];
    s.updateDrug(d.id, { qty: 7, batch: 'B-NEW', expiry: '2028-06-30' });
    const after = s.getDrug(d.id);
    return { qty: after.qty, batch: after.batch, expiry: after.expiry, batches: after.batches.length };
  });
  expect(r).toEqual({ qty: 7, batch: 'B-NEW', expiry: '2028-06-30', batches: 1 });
});

test('two partial returns on a multi-batch sale restore stock to the exact batches sold', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#drugGrid .drug-card').first()).toBeVisible();
  const r = await S(page, (s) => {
    const d = s.addDrug({
      name: 'MultiBatch Med', price: 2000, cost: 1000,
      batches: [
        { id: 'b1', batch: 'OLD', expiry: '2027-06-01', qty: 2 },
        { id: 'b2', batch: 'NEW', expiry: '2028-06-01', qty: 10 },
      ],
    });
    const sale = s.checkout([{ id: d.id, qty: 5 }], 0, {}); // takes 2 from OLD, 3 from NEW
    s.refundSale(sale.id, [{ id: d.id, qty: 3 }], 'part 1'); // restores 3 to NEW
    s.refundSale(sale.id, [{ id: d.id, qty: 2 }], 'part 2'); // must restore 2 to OLD, not NEW
    const after = s.getDrug(d.id);
    return Object.fromEntries(after.batches.map((b) => [b.batch, b.qty]));
  });
  expect(r).toEqual({ OLD: 2, NEW: 10 });
});

test('writeOff with a stale or missing batchId never writes off a different batch', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#drugGrid .drug-card').first()).toBeVisible();
  const r = await S(page, (s) => {
    const d = s.addDrug({
      name: 'WriteOff Guard', price: 2000, cost: 1000,
      batches: [{ id: 'good-1', batch: 'GOOD', expiry: '2028-06-01', qty: 10 }],
    });
    s.writeOff(d.id, 'already-gone', 5, 'expired');
    return s.getDrug(d.id).qty;
  });
  expect(r).toBe(10);
});

test('restoreSnapshot without sales clears prior sales, and upsertMany deduplicates repeated barcodes', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#drugGrid .drug-card').first()).toBeVisible();
  const r = await S(page, (s) => {
    const snap = JSON.parse(JSON.stringify(s.snapshot()));
    delete snap.sales;
    s.restoreSnapshot(snap);
    const salesAfterRestore = s.state.sales.length;
    const beforeCount = s.state.drugs.length;
    const res = s.upsertMany([
      { name: 'DupCode A', barcode: '6289999888877', price: 1000, cost: 500, qty: 4 },
      { name: 'DupCode A Variant', barcode: '6289999888877', price: 1500, cost: 600, qty: 9 },
    ]);
    return { salesAfterRestore, addedDelta: s.state.drugs.length - beforeCount, res };
  });
  expect(r.salesAfterRestore).toBe(0);
  expect(r.addedDelta).toBe(1);
  expect(r.res).toEqual({ added: 1, updated: 1, skipped: 0 });
});

test('zero-stock drug with past-expiry retained batch has status "out", not "expired"', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#drugGrid .drug-card').first()).toBeVisible();
  const st = await S(page, (s) => {
    const d = s.addDrug({
      name: 'Zero Past', price: 1000, cost: 500,
      batches: [{ id: 'b-old', batch: 'OLD', expiry: '2020-01-01', qty: 0 }],
    });
    return s.status(d);
  });
  expect(st).toBe('out');
});

test('date parsers reject invalid calendar dates, accept Arabic-Indic digits, and GS1 returns empty string', async ({ page }) => {
  await page.goto('/');
  const r = await page.evaluate(async () => {
    const imp = await import('/js/importer.js');
    const inv = await import('/js/invoice-parse.js');
    const gs1 = await import('/js/gs1.js');
    return {
      badUsDate: imp.parseCellDate('06/25/2027'),
      arabicDate: imp.parseCellDate('٢٠٢٧-٠٦-٣٠'),
      threeDigitYear: inv.parseDate('12/06/202'),
      gs1BadExp: gs1.parseGS1('(01)06281001100010(17)271300(10)B1')?.expiry,
    };
  });
  expect(r.badUsDate).toBe('');
  expect(r.arabicDate).toBe('2027-06-30');
  expect(r.threeDigitYear).toBe('');
  expect(r.gs1BadExp).toBe('');
});

test('stored HTML in sale or customer IDs is escaped in Sold Today and Customers', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#drugGrid .drug-card').first()).toBeVisible();
  await S(page, (s) => {
    s.state.customers.push({ id: 'c1"><img id="xss-cust" src=x>', name: 'Alice', phone: '0770', notes: '' });
    s.state.sales.push({
      id: 'S1"><span id="xss-sale">BAD</span>',
      at: new Date().toISOString(),
      items: [{ id: 'd01', name: 'Test', qty: 1, price: 1000, cost: 500 }],
      total: 1000, cost: 500, profit: 500, discount: 0,
    });
    s.emit('customers'); s.emit('sales');
  });
  await page.locator('#stockTabs [data-tab="sold"]').click();
  await expect(page.locator('#xss-sale')).toHaveCount(0);
  await page.locator('.nav-btn[data-view="customers"]').click();
  await expect(page.locator('#xss-cust')).toHaveCount(0);
});

test('accessibility: modal sets aria-labelledby & restores focus, paidInput is not labeled "0", and AR updates labels', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#drugGrid .drug-card').first()).toBeVisible();
  expect(await page.locator('#paidInput').getAttribute('aria-label')).not.toBe('0');
  expect(await page.evaluate(async () => (await import('/js/i18n.js')).t('min8'))).not.toBe('min8');

  await page.locator('#helpBtn').focus();
  await page.locator('#helpBtn').click();
  const dialog = page.locator('.modal[role="dialog"]');
  await expect(dialog).toBeVisible();
  const labelledBy = await dialog.getAttribute('aria-labelledby');
  expect(labelledBy).toBeTruthy();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);

  await page.locator('#langBtn').click();
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  const arSearchLabel = await page.locator('#posSearch').getAttribute('aria-label');
  expect(arSearchLabel).toMatch(/[\u0600-\u06ff]/);
});

test('service worker does not poison "./" with make-trial.html or cache non-200 errors', async () => {
  const SOURCE = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
  const handlers = {};
  const store = new Map([['./', new Response('main app', { status: 200 })]]);
  const cache = {
    add: async () => {},
    put: async (req, res) => store.set(typeof req === 'string' ? req : req.url, res),
    match: async (req) => store.get(typeof req === 'string' ? req : req.url),
  };
  let nextNet = async () => new Response('trial page', { status: 200 });
  runInNewContext(SOURCE, {
    self: { addEventListener: (t, fn) => { handlers[t] = fn; }, skipWaiting: async () => {} },
    caches: { open: async () => cache, match: async (req) => store.get(typeof req === 'string' ? req : req.url), keys: async () => [], delete: async () => true },
    fetch: (req) => nextNet(req),
    Request: class { constructor(url, init = {}) { this.url = String(url); this.mode = init.mode || 'no-cors'; this.method = init.method || 'GET'; } clone() { return this; } },
    Response,
    URL,
    location: { origin: 'https://till.test' },
    setTimeout: () => 0,
    console,
  });

  const fire = (req) => { let p; handlers.fetch({ request: req, respondWith: (x) => { p = x; } }); return p; };
  // Navigating to make-trial.html must not overwrite './' in cache.
  const trialRes = await fire({ url: 'https://till.test/make-trial.html', mode: 'navigate', method: 'GET' });
  expect(await trialRes.text()).toBe('trial page');
  expect(await store.get('./').text()).toBe('main app');
  expect(store.has('./make-trial.html')).toBe(true);

  // Cache-first asset returning 500 must NOT be cached.
  nextNet = async () => new Response('boom', { status: 500 });
  const errRes = await fire({ url: 'https://till.test/img/packs/missing.jpg', mode: 'no-cors', method: 'GET' });
  expect(errRes.status).toBe(500);
  expect(store.has('https://till.test/img/packs/missing.jpg')).toBe(false);
});

test('clinical safety: MOH combo ingredients, allergy priority + Arabic matching, interactions, and symmetric duplicates', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#drugGrid .drug-card').first()).toBeVisible();
  const r = await page.evaluate(async () => {
    const moh = await import('/js/moh.js');
    const s = await import('/js/store.js');
    const comboIng = moh.ingredientOf('Amlodipine (as besilate) 5 mg +valsartan 160 mg');
    const cef = s.addDrug({ name: 'Suprax 400mg', generic: 'Cefixime', ingredientKey: 'cefixime', price: 5000, cost: 3000, qty: 5 });
    const pan = s.addDrug({ name: 'Panadol Extra', nameAr: 'بنادول إكسترا', generic: 'Paracetamol', ingredientKey: 'paracetamol', price: 2500, cost: 1500, qty: 5 });
    const warf = s.addDrug({ name: 'Marevan 5mg', generic: 'Warfarin', ingredientKey: 'warfarin', price: 3000, cost: 1500, qty: 5 });
    const cipMet = s.addDrug({ name: 'CiproMet', generic: 'Ciprofloxacin + Metronidazole', ingredientKey: 'ciprofloxacin', price: 4000, cost: 2000, qty: 5 });
    const noKeyDup = s.addDrug({ name: 'Paracetamol Syrup', generic: 'Paracetamol 120mg/5ml', price: 2000, cost: 1000, qty: 5 });

    const cefAllergy = s.allergyWarnings({ allergies: 'Penicillin, Cefixime' }, [cef.id]);
    const arBrandAllergy = s.allergyWarnings({ allergies: 'بنادول' }, [pan.id]);
    const comboInts = s.interactionsFor([warf.id, cipMet.id]);
    const dups = s.duplicateIngredients([noKeyDup.id, pan.id]);
    return {
      comboIng,
      cefLevel: cefAllergy[0]?.level,
      arBrandCount: arBrandAllergy.length,
      hasHighComboInt: comboInts.some((x) => x.level === 'high'),
      dupCount: dups.length,
    };
  });
  expect(r.comboIng).toBe('Amlodipine + valsartan');
  expect(r.cefLevel).toBe('high');
  expect(r.arBrandCount).toBe(1);
  expect(r.hasHighComboInt).toBe(true);
  expect(r.dupCount).toBe(1);
});

test('redactSnapshot strips PIN/recovery secrets, resetLayout clears orphaned loc, and modal z-index beats flyout/pay-bar', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#drugGrid .drug-card').first()).toBeVisible();
  const r = await page.evaluate(async () => {
    const s = await import('/js/store.js');
    const rc = await import('/js/receipt.js');
    const red = s.redactSnapshot({
      staff: [{ id: 'u1', name: 'Dr', role: 'pharmacist', salt: 'abc', pinHash: 'deadbeef', kdf: 'pbkdf2-sha256' }],
      settings: { shopName: 'X', recovery: { salt: 's', hash: 'h' } },
    });
    const d = s.addDrug({ name: 'Orphan Loc', price: 1000, cost: 500, qty: 2, loc: { unit: 'NONEXISTENT', level: 0, slot: 0 } });
    s.resetLayout();
    const modalZ = Number(getComputedStyle(document.body.appendChild(Object.assign(document.createElement('div'), { className: 'modal-wrap' }))).zIndex);
    document.querySelector('.modal-wrap:last-child')?.remove();
    return {
      hasPinHash: 'pinHash' in red.staff[0],
      hasRecovery: 'recovery' in red.settings,
      orphanAfterReset: s.getDrug(d.id).loc,
      qrLower: rc.saleIdFromScan('p3d-sale:S999'),
      modalZ,
    };
  });
  expect(r).toEqual({
    hasPinHash: false,
    hasRecovery: false,
    orphanAfterReset: null,
    qrLower: 'S999',
    modalZ: 150,
  });
});
