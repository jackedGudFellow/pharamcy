// Medium-severity fixes: store credit, pharmacist approval for price/stock edits,
// PIN lockout, delivery expiry dates, out-of-stock suggestions, reorders of
// all-expired stock and per-till cash counts.
import { test, expect } from './fixtures.mjs';

test.beforeEach(async ({ page }, info) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e.stack || e)));
  page.on('console', (m) => { if (m.type() === 'error') { const l = m.location(); errors.push(`${m.text()}  (${(l.url || '').split('/').pop()}:${l.lineNumber})`); } });
  info.errors = errors;
});
test.afterEach(async ({}, info) => { expect(info.errors, 'console errors').toEqual([]); });

async function openTill(page) {
  await page.goto('/');
  await expect(page.locator('#drugGrid .drug-card').first()).toBeVisible({ timeout: 15000 });
}
const S = (page, fn, arg) => page.evaluate(async ([src, a]) => { const s = await import('/js/store.js'); return (0, eval)(src)(s, a); }, [fn.toString(), arg]);
// After a reload the lock screen asks the last person for their PIN again: the
// id kept in the tab is only a hint and no longer signs anyone in by itself.
async function unlockAs(page, pin) {
  await expect(page.locator('#lockScreen .lock-pin')).toBeVisible();
  await page.keyboard.type(pin);
  await expect(page.locator('#lockScreen')).toHaveCount(0);
}
const closeModals = async (page) => { while (await page.locator('.modal-wrap').count()) { await page.locator('.modal-wrap [data-close]').first().click(); await page.waitForTimeout(300); } };

// Staff accounts as the app stores them: SHA-256 of "salt:pin".
async function addStaff(page) {
  return page.evaluate(async () => {
    const s = await import('/js/store.js');
    const h = async (salt, pin) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${salt}:${pin}`)))].map((b) => b.toString(16).padStart(2, '0')).join('');
    const ph = { id: 'u-ph', name: 'Dr Pharma', role: 'pharmacist', salt: 'aa', pinHash: await h('aa', '1234'), pinLen: 4 };
    const ca = { id: 'u-ca', name: 'Cash Ier', role: 'cashier', salt: 'bb', pinHash: await h('bb', '0000'), pinLen: 4 };
    s.state.staff = [ph, ca]; s.emit('staff'); await s.saved();
    sessionStorage.setItem('pharmacy3d.user', 'u-ca');   // the cashier was working in this tab
    return true;
  });
}

test('store credit is shown, confirmed and can be paid back', async ({ page }) => {
  await openTill(page);
  const c = await S(page, (s) => { const c = s.state.customers.find((x) => s.balanceOf(x.id) > 0); return { id: c.id, owed: s.balanceOf(c.id) }; });
  await page.locator('.nav-btn[data-view="customers"]').click();
  await page.locator(`#custList [data-cust="${c.id}"]`).click();
  await page.locator('#custDetail [data-pay]').click();
  await page.locator('.modal [name="amt"]').fill(String(c.owed + 10000));
  await page.locator('.modal [data-ok]').click();
  await expect(page.locator('.modal-wrap').last().locator('h3')).toContainText('store credit');   // asks first
  await page.locator('.modal-wrap').last().locator('[data-ok]').click();
  await expect(page.locator('#custDetail [data-balance]')).toContainText('In credit');
  await expect(page.locator('#custDetail [data-balance]')).toContainText('10,000');
  await expect(page.locator(`#custList [data-cust="${c.id}"] .pill.ok`)).toContainText('10,000');
  // pay it back in cash; the cash count treats it as money out
  const before = await S(page, (s) => s.cashSince(new Date(Date.now() - 3600e3)).net);
  await page.locator('#custDetail [data-payout]').click();
  await page.locator('.modal [data-ok]').click();
  await expect.poll(() => S(page, (s, id) => s.balanceOf(id), c.id)).toBe(0);
  expect(await S(page, (s) => s.cashSince(new Date(Date.now() - 3600e3)).net)).toBe(before - 10000);
});

test('a cashier cannot open the price editor, and is told why', async ({ page }) => {
  await openTill(page);
  await addStaff(page);
  await page.reload();
  await unlockAs(page, '0000');
  await expect(page.locator('#drugGrid .drug-card').first()).toBeVisible();
  await expect(page.locator('#addDrugBtn')).toBeHidden();
  await expect(page.locator('#pricesBtn')).toBeHidden();
  await page.locator('.nav-btn[data-view="inventory"]').click();
  const id = await S(page, (s) => s.state.drugs.find((d) => d.name === 'Adol 500mg').id);
  const p0 = await S(page, (s, i) => s.getDrug(i).price, id);
  await expect(page.locator(`#invTable [data-edit="${id}"]`)).toHaveCount(0);                          // no edit control
  // Reaching the form another way is refused with a message, not a silent drop.
  await page.evaluate(async () => { const d = await import('/js/dialogs.js'); d.openDrugForm(); });
  await expect(page.locator('#toasts .toast').last()).toContainText('A pharmacist has to do this');
  await expect(page.locator('.modal-wrap')).toHaveCount(0);
  expect(await S(page, (s, i) => s.getDrug(i).price, id)).toBe(p0);                                    // unchanged
});

test('the PIN lockout survives a reload', async ({ page }) => {
  await openTill(page);
  await addStaff(page);
  await page.reload();
  await unlockAs(page, '0000');
  await expect(page.locator('#drugGrid .drug-card').first()).toBeVisible();
  // five wrong pharmacist PINs through an approval prompt
  await page.locator('.nav-btn[data-view="inventory"]').click();
  await page.locator('#resetBtn').click();                                                             // needs a pharmacist
  for (let i = 0; i < 5; i++) { await page.keyboard.type('9999'); await page.waitForTimeout(250); }
  await closeModals(page);
  await page.reload();
  await unlockAs(page, '0000');
  await expect(page.locator('#drugGrid .drug-card').first()).toBeVisible();
  await page.locator('.nav-btn[data-view="inventory"]').click();
  await page.locator('#resetBtn').click();
  await page.keyboard.type('1234');                                                                    // right PIN, but locked
  await expect(page.locator('#toasts')).toContainText(/too many/i);
  const locked = await page.evaluate(() => JSON.parse(localStorage.getItem('pharmacy3d.pinTries') || '{}')['u-ph']);
  expect(locked.until).toBeGreaterThan(Date.now());
});

test('a delivery needs the real expiry date', async ({ page }) => {
  await openTill(page);
  const id = await S(page, (s) => s.state.drugs.find((d) => d.name === 'Norvasc 5mg').id);
  await S(page, (s, i) => s.saveOrder({ supplierId: s.state.suppliers[0].id, lines: [{ drugId: i, qty: 5, cost: 6000 }], status: 'sent' }), id);
  const q0 = await S(page, (s, i) => s.getDrug(i).qty, id);
  await page.locator('.nav-btn[data-view="orders"]').click();
  await page.locator('#ordersGrid > *').first().click();
  await page.locator('.modal button', { hasText: /receive/i }).click();
  const dlg = page.locator('.modal-wrap').last();
  await expect(dlg.locator('[data-re="0"]')).toHaveValue('');                                          // no made-up date
  await dlg.locator('[data-ok]').click();
  await expect(page.locator('#toasts')).toContainText('expiry');
  expect(await S(page, (s, i) => s.getDrug(i).qty, id)).toBe(q0);                                      // nothing booked yet
  await dlg.locator('[data-re="0"]').fill('2028-03-31');
  await dlg.locator('[data-ok]').click();
  await expect.poll(() => S(page, (s, i) => s.getDrug(i).qty, id)).toBe(q0 + 5);
  expect(await S(page, (s, i) => s.getDrug(i).batches.some((b) => b.expiry === '2028-03-31' && b.qty === 5), id)).toBe(true);
});

test('out-of-stock suggestions are grouped by ingredients', async ({ page }) => {
  await openTill(page);
  const id = await S(page, (s) => s.state.drugs.find((d) => d.name === 'Panadol Extra').id);   // paracetamol + caffeine, out of stock
  await page.locator(`#drugGrid .drug-card[data-id="${id}"] [data-add]`).click();
  const card = (name) => page.locator('.modal .alt-card').filter({ has: page.locator('.ac-main > b', { hasText: new RegExp(`^${name}$`) }) });
  const adol = card('Adol 500mg');
  await expect(adol).toHaveAttribute('data-kind', 'partial');
  await expect(adol).toContainText('without: caffeine');
  await expect(page.locator('.modal [data-alt-group="partial"]')).toContainText('only some');
  await expect(card('Panadol Night')).toHaveAttribute('data-kind', 'other');
});

test('a drug whose stock has all expired is reordered', async ({ page }) => {
  await openTill(page);
  const r = await S(page, (s) => {
    const d = s.state.drugs.find((x) => x.name === 'Vaseline Original');
    d.batches = [{ id: 'x', batch: 'OLD', expiry: '2020-01-31', qty: 30 }]; s.derive(d);
    return { status: s.status(d), sellable: s.sellable(d), needsReorder: s.needsReorder(d), qty: s.reorderQty(d) };
  });
  expect(r).toMatchObject({ status: 'expired', sellable: 0, needsReorder: true });
  expect(r.qty).toBeGreaterThan(0);
});

test('the cash count only adds up this till\'s sales', async ({ page }) => {
  await openTill(page);
  const r = await S(page, (s) => {
    const from = new Date(Date.now() - 60e3);
    const before = s.cashSince(from).sales;
    s.state.sales.push({ id: 'OTHER1', at: new Date().toISOString(), items: [], total: 50000, cost: 0, profit: 0, till: 'till-other' });   // synced from another till
    const withOther = s.cashSince(from).sales;
    const d = s.state.drugs.find((x) => x.name === 'Adol 500mg');
    const sale = s.checkout([{ id: d.id, qty: 1 }], 0, {});
    return { before, withOther, after: s.cashSince(from).sales, saleTotal: sale.total, tagged: sale.till === s.tillId() };
  });
  expect(r.withOther).toBe(r.before);
  expect(r.after).toBe(r.before + r.saleTotal);
  expect(r.tagged).toBe(true);
});

// F-10: a crafted or corrupt backup is refused before it can touch live data.
test('a backup with unknown keys or bad shapes is refused and current data survives', async ({ page }) => {
  await openTill(page);
  const r = await S(page, (s) => {
    const before = { drugs: s.state.drugs.length, sales: s.state.sales.length, name: s.state.drugs[0].name };
    const snap = JSON.parse(JSON.stringify(s.snapshot()));
    const tryRestore = (data) => { try { s.restoreSnapshot(data); return 'ok'; } catch (e) { return e.message; } };
    const unknown = tryRestore({ ...snap, injected: { evil: true } });
    const badDrugs = tryRestore({ ...snap, drugs: 'nope' });
    const badSales = tryRestore({ ...snap, sales: {} });
    const badLayout = tryRestore({ ...snap, layout: { units: 'nope' } });
    const badSettings = tryRestore({ ...snap, settings: [] });
    const after = { drugs: s.state.drugs.length, sales: s.state.sales.length, name: s.state.drugs[0].name, injected: 'injected' in s.state };
    const good = tryRestore(snap);
    return { unknown, badDrugs, badSales, badLayout, badSettings, good, before, after };
  });
  expect(r.unknown).toContain('unexpected injected');
  expect(r.badDrugs).toContain('drugs must be a list');
  expect(r.badSales).toContain('sales must be a list');
  expect(r.badLayout).toContain('layout must have a list of units');
  expect(r.badSettings).toContain('settings must be an object');
  expect(r.good).toBe('ok');
  expect(r.after).toEqual({ ...r.before, injected: false });               // every refused file left the till as it was
});

test('import skips rows without a name instead of crashing', async ({ page }) => {
  await openTill(page);
  const r = await S(page, (s) => {
    const n0 = s.state.drugs.length;
    const out = s.upsertMany([{ price: 100 }, { name: '   ' }, null, { name: 'Adol 500mg', price: 2500 }]);
    return { n0, n: s.state.drugs.length, out };
  });
  expect(r.out).toEqual({ added: 0, updated: 1, skipped: 3 });
  expect(r.n).toBe(r.n0);
});

// The shape check alone is not enough: a nested value can pass it and still
// throw in normalize/sanitize. Restore must build the candidate first and
// replace live state only when the whole file is accepted.
test('a backup with a broken nested value is refused and live data is untouched', async ({ page }) => {
  await openTill(page);
  const r = await S(page, (s) => {
    const before = JSON.stringify(s.snapshot());
    const snap = JSON.parse(before);
    const tryRestore = (data) => { try { s.restoreSnapshot(data); return 'ok'; } catch (e) { return e.message; } };
    const badDrug = tryRestore({ ...snap, drugs: [{ id: 'evil', name: 'Evil', batches: [null] }] });
    const afterDrug = JSON.stringify(s.snapshot());
    const badUnit = tryRestore({ ...snap, layout: { ...snap.layout, units: [null] } });
    const afterUnit = JSON.stringify(s.snapshot());
    return { before, afterDrug, afterUnit, badDrug, badUnit, name: s.state.drugs[0].name };
  });
  expect(r.afterDrug).toBe(r.before);            // the refused file changed nothing
  expect(r.badDrug).toContain('each batch must be an object');
  expect(r.afterUnit).toBe(r.before);
  expect(r.badUnit).toContain('each layout unit must be an object');
});

// The deeper checks must not become so strict that a real export stops working.
test('a backup exported by the current app still restores', async ({ page }) => {
  await openTill(page);
  const r = await S(page, (s) => {
    const d = s.state.drugs[0];
    const oldPrice = d.price;
    d.price = oldPrice + 111; s.derive(d);
    s.state.settings.shopName = 'Restore Test Pharmacy';
    const text = s.exportJSON();
    const saved = JSON.parse(text);
    d.price = oldPrice; s.state.settings.shopName = 'Changed after export';
    s.importJSON(text);
    return {
      name: s.state.settings.shopName, price: s.state.drugs[0].price, expected: saved.drugs[0].price,
      drugs: s.state.drugs.length, savedDrugs: saved.drugs.length,
      sales: s.state.sales.length, savedSales: saved.sales.length,
      units: s.state.layout.units.length, savedUnits: saved.layout.units.length,
    };
  });
  expect(r.name).toBe('Restore Test Pharmacy');
  expect(r.price).toBe(r.expected);
  expect(r.price).toBeGreaterThan(0);
  expect(r.drugs).toBe(r.savedDrugs);
  expect(r.sales).toBe(r.savedSales);
  expect(r.units).toBe(r.savedUnits);
});
