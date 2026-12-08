// Money and stock: one test per high-severity bug found on the live site.
// Each starts from a fresh browser profile with the demo data.
import { test, expect } from './fixtures.mjs';

test.beforeEach(async ({ page }, info) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e.stack || e)));
  page.on('console', (m) => { if (m.type() === 'error') { const l = m.location(); errors.push(`${m.text()}  (${(l.url || '').split('/').pop()}:${l.lineNumber})`); } });
  info.errors = errors;
  await page.goto('/');
  await expect(page.locator('#drugGrid .drug-card').first()).toBeVisible();
});
test.afterEach(async ({}, info) => { expect(info.errors, 'console errors').toEqual([]); });

const S = (page, fn, arg) => page.evaluate(async ([src, a]) => { const s = await import('/js/store.js'); return (0, eval)(src)(s, a); }, [fn.toString(), arg]);
const drugId = (page, name) => S(page, (s, n) => s.state.drugs.find((d) => d.name === n).id, name);
async function add(page, name, times = 1) {
  const id = await drugId(page, name);
  for (let i = 0; i < times; i++) await page.locator(`#drugGrid .drug-card[data-id="${id}"] [data-add]`).click();
  return id;
}
async function pickCustomer(page, name) {
  await page.locator('[data-cust-pick]').click();
  const id = await S(page, (s, n) => s.state.customers.find((c) => c.name === n).id, name);
  await page.locator(`.modal [data-cust="${id}"]`).click();
  return id;
}
const closeModals = async (page) => { while (await page.locator('.modal-wrap').count()) { await page.locator('.modal-wrap [data-close]').first().click(); await page.waitForTimeout(300); } };

test('Clear starts a completely fresh sale', async ({ page }) => {
  await pickCustomer(page, 'Hassan Ali');
  await page.locator('[data-pay="later"]').click();
  await add(page, 'Vaseline Original');
  await page.locator('#discount').fill('500');
  await page.locator('#paidInput').fill('1000');
  await page.locator('#clearCart').click();
  await expect(page.locator('#cartList .cart-item')).toHaveCount(0);
  await expect(page.locator('[data-cust-pick]')).toBeVisible();          // no customer left selected
  await expect(page.locator('#discount')).toHaveValue('0');
  await expect(page.locator('#paidInput')).toHaveValue('');
});

test('an underpaid sale is stopped unless it goes on an account', async ({ page }) => {
  await add(page, 'Adol 500mg', 3);                                        // 6,000
  await page.locator('#paidInput').fill('2000');
  const n0 = await S(page, (s) => s.state.sales.length);
  await page.locator('#checkoutBtn').click();
  await expect(page.locator('#toasts')).toContainText('still owed');
  expect(await S(page, (s) => s.state.sales.length)).toBe(n0);           // nothing recorded

  await pickCustomer(page, 'Zainab Kareem');
  await page.locator('[data-pay="later"]').click();
  await page.locator('#checkoutBtn').click();
  await expect(page.locator('.success-tick')).toBeVisible();
  const sale = await S(page, (s) => { const x = s.state.sales.at(-1); return { total: x.total, paid: x.paid, credit: x.credit }; });
  expect(sale).toEqual({ total: 6000, paid: 2000, credit: 4000 });
});

test('a double-click on Checkout records one sale', async ({ page }) => {
  await add(page, 'Adol 500mg', 2);
  const n0 = await S(page, (s) => s.state.sales.length);
  await page.locator('#checkoutBtn').dblclick();
  await expect(page.locator('.success-tick')).toBeVisible();
  await page.waitForTimeout(800);
  const added = await S(page, (s, n) => s.state.sales.slice(n).map((x) => x.items.length), n0);
  expect(added).toEqual([1]);
  expect(await page.locator('.modal-wrap').count()).toBe(1);             // one receipt
});

test('a double-click on Return refunds once', async ({ page }) => {
  const id = await add(page, 'Adol 500mg', 3);
  await page.locator('#checkoutBtn').click();
  await expect(page.locator('.success-tick')).toBeVisible();
  await closeModals(page);
  const saleId = await S(page, (s) => s.state.sales.at(-1).id);
  const stock0 = await S(page, (s, i) => s.getDrug(i).qty, id);
  await page.locator('#stockTabs [data-tab="sold"]').click();
  await page.locator(`[data-return-sale="${saleId}"]`).click();
  await page.locator('.modal [data-inc="0"]').click();                     // return 1 of 3
  await page.locator('.modal [data-ok]').dblclick();
  await page.waitForTimeout(800);
  const refunds = await S(page, (s, sid) => s.state.sales.filter((x) => x.refundOf === sid).map((x) => x.total), saleId);
  expect(refunds).toEqual([-2000]);
  expect(await S(page, (s, i) => s.getDrug(i).qty, id)).toBe(stock0 + 1);
});

test('a double-click on "Receive delivery" books the stock once', async ({ page }) => {
  const id = await drugId(page, 'Amoxil 500mg');
  await S(page, (s, i) => s.saveOrder({ supplierId: s.state.suppliers[0].id, lines: [{ drugId: i, qty: 6, cost: 3000 }], status: 'sent' }), id);
  const q0 = await S(page, (s, i) => s.getDrug(i).qty, id);
  await page.locator('.nav-btn[data-view="orders"]').click();
  await page.locator('#ordersGrid > *').first().click();
  await page.locator('.modal button', { hasText: /receive/i }).click();
  await page.locator('.modal-wrap').last().locator('[data-re="0"]').fill('2028-06-30');   // expiry from the packs
  await page.locator('.modal-wrap').last().locator('[data-ok]').dblclick();
  await page.waitForTimeout(800);
  expect(await S(page, (s, i) => s.getDrug(i).qty, id)).toBe(q0 + 6);
  // and the store refuses a second booking outright
  expect(await S(page, (s) => s.receiveOrder(s.state.orders[0].id, [{ drugId: s.state.orders[0].lines[0].drugId, qty: 6 }]))).toBe(false);
});

test('order numbers are never reused after a delete', async ({ page }) => {
  const ids = await S(page, (s) => {
    const mk = () => s.saveOrder({ supplierId: s.state.suppliers[0].id, lines: [{ drugId: s.state.drugs[0].id, qty: 1, cost: 1 }] });
    const a = mk(), b = mk(); s.removeOrder(a.id); const c = mk();
    return [a.id, b.id, c.id];
  });
  expect(new Set(ids).size).toBe(3);
  expect(ids[2]).not.toBe(ids[1]);
});

test('a stock count keeps good batches sellable', async ({ page }) => {
  const r = await S(page, (s) => {
    const d = s.state.drugs.find((x) => x.name === 'Vaseline Original');
    d.batches = [{ id: 'old', batch: 'OLD', expiry: '2020-01-31', qty: 5 }, { id: 'new', batch: 'NEW', expiry: '2099-06-30', qty: 20 }];
    s.derive(d);
    s.updateDrug(d.id, { qty: 15 });                                       // counted 15 on the shelf
    return { qty: d.qty, sellable: s.sellable(d), batches: d.batches.map((b) => `${b.batch}:${b.qty}`) };
  });
  expect(r.qty).toBe(15);
  expect(r.sellable).toBe(15);                                             // all 15 from the good batch
  expect(r.batches).toEqual(['NEW:15']);
});

test('returning a pay-later sale shows the cash to hand back', async ({ page }) => {
  await pickCustomer(page, 'Zainab Kareem');
  await page.locator('[data-pay="later"]').click();
  const id = await add(page, 'Vaseline Original');                        // 2,750
  await add(page, 'Panadol 500mg');                                         // 2,500 → total 5,250
  await page.locator('#paidInput').fill('3000');                           // 2,250 on account
  await page.locator('#checkoutBtn').click();
  await expect(page.locator('.success-tick')).toBeVisible();
  await closeModals(page);
  const saleId = await S(page, (s) => s.state.sales.at(-1).id);
  await page.locator('#stockTabs [data-tab="sold"]').click();
  await page.locator(`[data-return-sale="${saleId}"]`).click();
  await page.locator('.modal .list-row', { hasText: 'Vaseline' }).locator('[data-inc]').click(); // return the Vaseline (2,750)
  await expect(page.locator('.modal [data-cash-back]')).toHaveText('500 IQD');
  await expect(page.locator('.modal [data-off-account]')).toContainText('2,250 IQD');
  await page.locator('.modal [data-ok]').click();
  const r = await S(page, (s, sid) => { const x = s.state.sales.find((y) => y.refundOf === sid); return { total: x.total, creditReduced: x.creditReduced }; }, saleId);
  expect(r).toEqual({ total: -2750, creditReduced: 2250 });
  expect(id).toBeTruthy();
});

test('discounts: never negative, large ones need a yes', async ({ page }) => {
  await add(page, 'Adol 500mg', 2);                                        // 4,000
  await page.locator('#discount').fill('-5000');
  await expect(page.locator('#tTotal')).toHaveText('4,000 IQD');
  await page.locator('#discount').fill('3000');                            // 75 %
  const n0 = await S(page, (s) => s.state.sales.length);
  await page.locator('#checkoutBtn').click();
  await expect(page.locator('.modal h3')).toContainText('discount');
  await page.locator('.modal [data-close]').first().click();               // say no
  await page.waitForTimeout(400);
  expect(await S(page, (s) => s.state.sales.length)).toBe(n0);            // no sale without the yes
  const s0 = await S(page, (s) => s.checkout([], -999).discount);          // the store clamps too
  expect(s0).toBe(0);
});

test('a drug can\'t be saved with a negative price', async ({ page }) => {
  await page.locator('#addDrugBtn').click();
  await page.locator('.modal [name="name"]').fill('ZZ Negative');
  await page.locator('.modal [name="price"]').fill('-500');
  const n0 = await S(page, (s) => s.state.drugs.length);
  await page.locator('.modal [data-save]').click();
  await expect(page.locator('#toasts')).toContainText("can't be negative");
  expect(await S(page, (s) => s.state.drugs.length)).toBe(n0);
});

test('import: blank cells keep values, Arabic digits read, re-import keeps stock', async ({ page }) => {
  const r = await page.evaluate(async () => {
    const { parseCellNumber: n } = await import('/js/importer.js');
    const s = await import('/js/store.js');
    const parsed = { blank: n(''), arabic: n('١٬٥٠٠'), persian: n('۲۵۰'), plain: n('1,250'), number: n(3000) };
    const d = s.state.drugs.find((x) => x.name === 'Adol 500mg');
    const price0 = d.price;
    s.upsertMany([{ name: d.name, price: undefined, qty: 40 }]);
    const after1 = { price: d.price, qty: d.qty };
    s.upsertMany([{ name: d.name, price: undefined, qty: 40 }]);
    return { parsed, price0, after1, after2: { price: d.price, qty: d.qty } };
  });
  expect(r.parsed).toEqual({ blank: undefined, arabic: 1500, persian: 250, plain: 1250, number: 3000 });
  expect(r.after1.price).toBe(r.price0);
  expect(r.after1.qty).toBe(40);
  expect(r.after2).toEqual(r.after1);                                      // same sheet twice = same stock
});

// F-03: stock can fall under a cart between adding and checkout.
test('checkout is refused when stock fell below the cart', async ({ page }) => {
  const r = await S(page, (s) => {
    const d = s.state.drugs.find((x) => x.name === 'Adol 500mg');
    d.batches = [{ id: 'fx1', batch: 'FX', expiry: '2099-01-31', qty: 10 }];
    s.derive(d);
    const sales0 = s.state.sales.length;
    s.checkout([{ id: d.id, qty: 6 }]);                                    // 6 sold elsewhere first
    let err = null;
    try { s.checkout([{ id: d.id, qty: 10 }]); } catch (e) { err = { code: e.code, short: e.shortages[0] }; }
    return { sales0, sales: s.state.sales.length, stock: s.sellable(d), err };
  });
  expect(r.err.code).toBe('INSUFFICIENT_STOCK');
  expect(r.err.short).toMatchObject({ want: 10, have: 4 });
  expect(r.stock).toBe(4);                                                 // nothing taken by the refused sale
  expect(r.sales).toBe(r.sales0 + 1);                                      // only the 6-unit sale was recorded
});

test('the till blocks checkout with a clear message when stock fell under the cart', async ({ page }) => {
  const id = await add(page, 'Adol 500mg', 3);
  await S(page, (s, i) => {
    const d = s.getDrug(i);
    d.batches = [{ id: 'fx2', batch: 'FX', expiry: '2099-01-31', qty: 1 }];
    s.derive(d);
  }, id);
  const n0 = await S(page, (s) => s.state.sales.length);
  await page.locator('#checkoutBtn').click();
  await expect(page.locator('#toasts')).toContainText('Not enough stock');
  expect(await S(page, (s) => s.state.sales.length)).toBe(n0);             // nothing recorded
  expect(await S(page, (s, i) => s.getDrug(i).qty, id)).toBe(1);           // stock untouched
  await expect(page.locator('#cartList .cart-item')).toHaveCount(1);       // cart kept to correct the quantity
});

// F-11: the cap must shrink by every refund already given.
test('the refund cap counts refunds already given', async ({ page }) => {
  const r = await S(page, (s) => {
    const d = s.state.drugs.find((x) => x.name === 'Adol 500mg');
    const keep = d.price; d.price = 1000;
    const sale = s.checkout([{ id: d.id, qty: 4 }]);                       // 4,000 paid
    d.price = keep;
    const first = s.refundSale(sale.id, [{ id: d.id, qty: 1 }]);           // 1,000 back
    const limit = s.refundLimit(sale);
    const second = s.refundSale(sale.id, [{ id: d.id, qty: 3 }]);          // the remaining 3,000
    return { paid: sale.total, first: first.total, limit, second: second.total, left: s.refundLimit(sale) };
  });
  expect(r).toEqual({ paid: 4000, first: -1000, limit: 3000, second: -3000, left: 0 });
});
