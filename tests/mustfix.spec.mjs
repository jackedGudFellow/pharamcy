// The "must fix" items from the review: true dashboard figures, cost and profit
// kept from cashiers and customers, saved data that is never silently replaced,
// a staff PIN that a browser edit cannot skip, a way to start a real (empty)
// pharmacy, and a sale that is only called done once it is saved.
import { test, expect } from './fixtures.mjs';

test.beforeEach(async ({ page }, info) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e.stack || e)));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const text = m.text();
    // A test that makes saving fail on purpose expects the app's own report of it.
    if (info.allowSaveErrors && /Save failed/.test(text)) return;
    const l = m.location(); errors.push(`${text}  (${(l.url || '').split('/').pop()}:${l.lineNumber})`);
  });
  info.errors = errors;
});
test.afterEach(async ({}, info) => { expect(info.errors, 'console errors').toEqual([]); });

const S = (page, fn, arg) => page.evaluate(async ([src, a]) => { const s = await import('/js/store.js'); return (0, eval)(src)(s, a); }, [fn.toString(), arg]);
async function openTill(page) {
  await page.goto('/');
  await expect(page.locator('#drugGrid .drug-card').first()).toBeVisible({ timeout: 15000 });
}
async function addStaff(page, signedIn = 'u-ca') {
  return page.evaluate(async (who) => {
    const s = await import('/js/store.js');
    const h = async (salt, pin) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${salt}:${pin}`)))].map((b) => b.toString(16).padStart(2, '0')).join('');
    s.state.staff = [
      { id: 'u-ph', name: 'Dr Pharma', role: 'pharmacist', salt: 'aa', pinHash: await h('aa', '1234'), pinLen: 4 },
      { id: 'u-ca', name: 'Cash Ier', role: 'cashier', salt: 'bb', pinHash: await h('bb', '0000'), pinLen: 4 },
    ];
    s.emit('staff'); await s.saved();
    sessionStorage.setItem('pharmacy3d.user', who);
  }, signedIn);
}
async function unlockAs(page, pin) {
  await expect(page.locator('#lockScreen .lock-pin')).toBeVisible();
  await page.keyboard.type(pin);
  await expect(page.locator('#lockScreen')).toHaveCount(0);
}
const readIDB = (page, key) => page.evaluate((k) => new Promise((res, rej) => {
  const r = indexedDB.open('pharmacy3d-data', 1);
  r.onsuccess = () => { const g = r.result.transaction('main').objectStore('main').get(k); g.onsuccess = () => { res(g.result); r.result.close(); }; g.onerror = () => rej(g.error); };
  r.onerror = () => rej(r.error);
}), key);
const idbKeys = (page) => page.evaluate(() => new Promise((res) => {
  const r = indexedDB.open('pharmacy3d-data', 1);
  r.onsuccess = () => { const g = r.result.transaction('main').objectStore('main').getAllKeys(); g.onsuccess = () => { res(g.result); r.result.close(); }; };
}));

test('dashboard figures end on the real totals, even after leaving mid-count', async ({ page }) => {
  await openTill(page);
  const expected = await page.evaluate(async () => {
    const v = await import('/js/views.js'), i = await import('/js/i18n.js');
    return i.money(v.todayStats(0).revenue);
  });
  const nav = (v) => page.locator(`.nav-btn[data-view="${v}"]`).click();
  await nav('dashboard'); await page.waitForTimeout(200);
  await nav('sales'); await page.waitForTimeout(100);
  await nav('dashboard');
  await expect(page.locator('#kpis .kpi .v').first()).toHaveText(expected, { timeout: 5000 });
  await page.waitForTimeout(1500);                                   // and it stays there
  await expect(page.locator('#kpis .kpi .v').first()).toHaveText(expected);
});

test('a cashier never sees cost, profit or margin', async ({ page }) => {
  await openTill(page);
  await addStaff(page);
  await page.reload();
  await unlockAs(page, '0000');
  await page.locator('#drugGrid .drug-card:not(.is-out) [data-add]').first().click();
  await expect(page.locator('#cartList .cart-item')).toHaveCount(1);
  await expect(page.locator('.cost-profit')).toBeHidden();
  await expect(page.locator('#cartList .cart-item .fin')).toBeHidden();
  await expect(page.locator('#drugGrid .drug-card .dc-prices .c').first()).toBeHidden();
  await page.locator('.nav-btn[data-view="dashboard"]').click();
  await expect(page.locator('#kpis .kpi.fin')).toHaveCount(3);
  for (const k of await page.locator('#kpis .kpi.fin').all()) await expect(k).toBeHidden();
  await expect(page.locator('#kpis .kpi').first()).toBeVisible();     // revenue stays
});

test('the owner can hide cost and profit on a screen customers can see', async ({ page }) => {
  await openTill(page);
  await page.locator('#drugGrid .drug-card:not(.is-out) [data-add]').first().click();
  await expect(page.locator('.cost-profit')).toBeVisible();
  await page.locator('#themeBtn').click();
  await page.locator('.modal [data-hide-fin]').check();
  await page.locator('.modal-wrap [data-close]').first().click();
  await expect(page.locator('.cost-profit')).toBeHidden();
  await expect(page.locator('#cartList .cart-item .fin')).toBeHidden();
  // The back office still shows them.
  await page.locator('.nav-btn[data-view="dashboard"]').click();
  await expect(page.locator('#kpis .kpi.fin').first()).toBeVisible();
});

test('unreadable saved data is never overwritten, and a copy is kept', async ({ page }) => {
  await openTill(page);
  const broken = { drugs: 'not a list', sales: [{ id: 'S-REAL', total: 5000 }] };
  await page.evaluate((b) => new Promise((res) => {
    const r = indexedDB.open('pharmacy3d-data', 1);
    r.onsuccess = () => { const tx = r.result.transaction('main', 'readwrite'); tx.objectStore('main').put(b, 'state'); tx.oncomplete = () => { r.result.close(); res(); }; };
  }), broken);
  await page.reload();
  await expect(page.locator('.modal-wrap h3')).toContainText('could not be read');
  // Changes made behind the warning are not written over the unreadable data.
  await S(page, async (s) => { s.setSetting('shopName', 'Should not be saved'); await s.saved(); });
  expect(await readIDB(page, 'state')).toEqual(broken);
  // Closing the warning without choosing brings it back.
  await page.locator('.modal-wrap [data-close]').first().click();
  await expect(page.locator('.modal-wrap')).toHaveCount(1);
  await expect(page.locator('.modal-wrap.open h3')).toContainText('could not be read');
  // Starting fresh keeps a copy under its own key and turns saving back on.
  await page.locator('.modal-wrap.open [data-fresh]').click();
  await page.locator('.modal-wrap.open [data-ok]').click();
  await expect(page.locator('#toasts')).toContainText('Saved');
  await expect.poll(async () => (await idbKeys(page)).filter((k) => k.startsWith('state-damaged-')).length).toBe(1);
  const key = (await idbKeys(page)).find((k) => k.startsWith('state-damaged-'));
  expect(JSON.parse(await readIDB(page, key))).toEqual(broken);
  await expect.poll(async () => Array.isArray((await readIDB(page, 'state'))?.drugs)).toBe(true);
});

test('a staff id kept in the tab does not sign anyone in without a PIN', async ({ page }) => {
  await openTill(page);
  await addStaff(page, 'u-ph');                                       // as if edited in devtools
  await page.reload();
  await expect(page.locator('#lockScreen')).toBeVisible();
  expect(await S(page, (s) => s.currentUser())).toBeNull();
  await page.keyboard.type('9999');                                    // a wrong PIN does not open it
  await page.waitForTimeout(300);
  await expect(page.locator('#lockScreen')).toBeVisible();
  await page.keyboard.type('1234');
  await expect(page.locator('#lockScreen')).toHaveCount(0);
  expect(await S(page, (s) => s.currentUser().role)).toBe('pharmacist');
});

test('backup files carry no PIN or recovery secrets, and restoring keeps the PINs', async ({ page }) => {
  await openTill(page);
  await addStaff(page);
  await S(page, (s) => { s.setSetting('recovery', { salt: 'cc', hash: 'deadbeef' }); });
  const file = JSON.parse(await S(page, (s) => s.exportJSON()));
  for (const m of file.staff) for (const k of ['salt', 'pinHash', 'kdf', 'kdfIterations', 'pinLen']) expect(m).not.toHaveProperty(k);
  expect(file.settings).not.toHaveProperty('recovery');
  await S(page, (s, f) => s.restoreSnapshot(f), file);
  const staff = await S(page, (s) => s.state.staff.map((m) => [m.id, !!m.pinHash]));
  expect(staff).toEqual([['u-ph', true], ['u-ca', true]]);
  expect(await S(page, (s) => s.state.settings.recovery?.hash)).toBe('deadbeef');
});

test('the demo says it is a demo, and a real pharmacy can start empty', async ({ page }) => {
  await openTill(page);
  await expect(page.locator('#demoBar')).toBeVisible();
  await page.locator('#demoBar [data-start-real]').click();
  await page.locator('.modal #startRealName').fill('Al Shifa Pharmacy');
  await page.locator('.modal-wrap [data-ok]').last().click();
  await expect(page.locator('#demoBar')).toBeHidden();
  const s = await S(page, (st) => ({ drugs: st.state.drugs.length, sales: st.state.sales.length, customers: st.state.customers.length, ledger: st.state.ledger.length, name: st.state.settings.shopName }));
  expect(s).toEqual({ drugs: 0, sales: 0, customers: 0, ledger: 0, name: 'Al Shifa Pharmacy' });
  // It stays that way after a reload.
  await page.reload();
  await expect(page.locator('#demoBar')).toBeHidden();
  expect(await S(page, (st) => st.state.drugs.length)).toBe(0);
});

test('the demo bar can be dismissed', async ({ page }) => {
  await openTill(page);
  await page.locator('#demoBar [data-hide-demo]').click();
  await expect(page.locator('#demoBar')).toBeHidden();
  await page.reload();
  await expect(page.locator('#drugGrid .drug-card').first()).toBeVisible();
  await expect(page.locator('#demoBar')).toBeHidden();
});

test('a sale the device could not save is not shown as done', async ({ page }, info) => {
  info.allowSaveErrors = true;
  await openTill(page);
  const id = await S(page, (s) => s.state.drugs.find((d) => d.price > 0 && !d.rx && s.sellable(d) > 2).id);
  await page.locator(`#drugGrid .drug-card[data-id="${id}"] [data-add]`).click();
  // Every write now fails, as on a full disk.
  await page.evaluate(() => {
    const real = IDBObjectStore.prototype.put;
    window.__realPut = real;
    IDBObjectStore.prototype.put = function () { throw new DOMException('disk full', 'QuotaExceededError'); };
  });
  await page.locator('#checkoutBtn').click();
  await expect(page.locator('.modal-wrap h3').last()).toHaveText('Sale NOT saved');
  await expect(page.locator('.success-tick')).toHaveCount(0);
  // Once saving works again, "Try saving again" saves it and shows the receipt.
  await page.evaluate(() => { IDBObjectStore.prototype.put = window.__realPut; });
  await page.locator('.modal-wrap [data-retry]').click();
  await expect(page.locator('.success-tick')).toBeVisible();
});

test('a till linked to a shared pharmacy refuses restore and reset', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('pharmacy3d.sync', JSON.stringify({ device: 'dev-t', shop: 'shop-1' })));
  await openTill(page);
  const n0 = await S(page, (s) => s.state.sales.length);
  await page.locator('.nav-btn[data-view="inventory"]').click();
  await page.locator('#resetBtn').click();
  await expect(page.locator('.modal-wrap.open h3')).toHaveText('Not available while sync is on');
  await page.locator('.modal-wrap.open [data-close]').first().click();
  await expect(page.locator('.modal-wrap')).toHaveCount(0);
  await page.locator('#startRealBtn').click();
  await expect(page.locator('.modal-wrap.open h3')).toHaveText('Not available while sync is on');
  expect(await S(page, (s) => s.state.sales.length)).toBe(n0);       // nothing replaced
});
