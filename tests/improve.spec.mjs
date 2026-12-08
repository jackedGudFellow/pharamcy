// Second round of fixes from hands-on testing: typo-tolerant search, cart
// warnings that leave room for the cart, an undoable "Clear", today's sales in
// time order, and discounts typed as a percentage.
import { test, expect } from './fixtures.mjs';

test.beforeEach(async ({ page }, info) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e.stack || e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  info.errors = errors;
  await page.addInitScript(() => localStorage.setItem('pharmacy3d.demoBarHidden', '1'));
});
test.afterEach(async ({}, info) => { expect(info.errors, 'console errors').toEqual([]); });

const S = (page, fn, arg) => page.evaluate(async ([src, a]) => { const s = await import('/js/store.js'); return (0, eval)(src)(s, a); }, [fn.toString(), arg]);
async function openTill(page) {
  await page.goto('/');
  await expect(page.locator('#drugGrid .drug-card').first()).toBeVisible({ timeout: 15000 });
}
const idOf = (page, name) => S(page, (s, n) => s.state.drugs.find((d) => d.name === n).id, name);
async function add(page, name) {
  const id = await idOf(page, name);
  await page.locator(`#drugGrid .drug-card[data-id="${id}"] [data-add]`).click();
  return id;
}

test('search finds drugs through common misspellings', async ({ page }) => {
  await openTill(page);
  const found = await page.evaluate(async () => {
    const s = await import('/js/store.js'), i = await import('/js/i18n.js');
    const q = (x) => i.searchDrugs(s.state.drugs, x, 5).map((d) => d.name);
    return { amox: q('amoxcilin'), para: q('paracetmol'), ibu: q('ibuprofin'), none: q('xyzzyq') };
  });
  expect(found.amox).toContain('Amoxil 500mg');
  expect(found.para).toContain('Panadol 500mg');
  expect(found.ibu).toContain('Brufen 400mg');
  expect(found.none).toEqual([]);
});

test('cart warnings are one line each, open on a tap, and mark the drugs', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await openTill(page);
  const plavix = await add(page, 'Plavix 75mg');
  const losec = await add(page, 'Losec 20mg');
  const box = page.locator('#cartWarnings .warn-box.high').first();
  await expect(box).toContainText('Do not combine');
  await expect(box.locator('.warn-more')).toBeHidden();
  await box.click();
  await expect(box.locator('.warn-more')).toBeVisible();
  await expect(box).toHaveAttribute('aria-expanded', 'true');
  for (const id of [plavix, losec]) await expect(page.locator(`#cartList .cart-item[data-id="${id}"]`)).toHaveClass(/warned/);
  // The checkout button and the customer row stay on screen.
  await box.click();
  await expect(page.locator('#checkoutBtn')).toBeInViewport();
});

test('"Clear" empties the sale, and a tap on the message brings it back', async ({ page }) => {
  await openTill(page);
  await add(page, 'Panadol 500mg');
  await add(page, 'Brufen 400mg');
  await page.locator('#discount').fill('500');
  await page.locator('#clearCart').click();
  await expect(page.locator('#cartList .cart-item')).toHaveCount(0);
  await page.locator('#toasts .toast-action', { hasText: 'Sale cleared' }).click();
  await expect(page.locator('#cartList .cart-item')).toHaveCount(2);
  await expect(page.locator('#discount')).toHaveValue('500');
});

test("today's sales are listed newest first", async ({ page }) => {
  await openTill(page);
  await page.locator('#stockTabs .tab[data-tab="sold"]').click();
  await expect(page.locator('#soldList .sale-row').nth(1)).toBeVisible();
  const ids = await page.locator('#soldList .sale-row .sr-top span:nth-child(2)').allTextContents();
  const atOf = await S(page, (s) => Object.fromEntries(s.state.sales.map((x) => [x.id, x.at])));
  const times = ids.map((x) => atOf[x.replace('#', '').trim()]);
  expect(times.every(Boolean)).toBe(true);
  expect(times).toEqual([...times].sort().reverse());
});

test('a discount can be typed as a percentage, and too big an amount is flagged', async ({ page }) => {
  await openTill(page);
  await add(page, 'Panadol 500mg');
  const price = await S(page, (s) => s.state.drugs.find((d) => d.name === 'Panadol 500mg').price);
  await page.locator('#discount').fill('10%');
  await expect(page.locator('#tTotal')).toContainText((price - Math.round(price * 0.1)).toLocaleString('en-US'));
  await page.locator('#discount').fill('١٠٪');                            // Arabic digits and percent sign
  await expect(page.locator('#tTotal')).toContainText((price - Math.round(price * 0.1)).toLocaleString('en-US'));
  await page.locator('#discount').fill(String(price * 10));
  await expect(page.locator('#discount')).toHaveClass(/over/);
  await page.locator('#discount').fill('0');
  await expect(page.locator('#discount')).not.toHaveClass(/over/);
});

test('substitutes suit the same patient and the same kind of product', async ({ page }) => {
  await openTill(page);
  const alt = await S(page, (s) => {
    const by = (n) => s.state.drugs.find((d) => d.name === n);
    const names = (n) => s.alternatives(by(n)).map((d) => d.name);
    return { panadol: names('Panadol 500mg'), extra: names('Panadol Extra'), kids: names('Panadol Kids Syrup'), saline: names('Otrivin Saline Spray') };
  });
  expect(alt.panadol.slice(0, 2)).toContain('Adol 500mg');                     // closest match first
  for (const bad of ['Calpol Infant Suspension', 'Panadol Kids Syrup']) { expect(alt.panadol).not.toContain(bad); expect(alt.extra).not.toContain(bad); }
  expect(alt.kids).not.toContain('Panadol 500mg');                            // and no adult tablets for a child
  expect(alt.saline).not.toContain('Saline 0.9% 500ml');                       // a nose spray is not an IV bag
});

test('typing a drug name suggests products from the Ministry of Health list', async ({ page }) => {
  await openTill(page);
  await page.locator('#addDrugBtn').click();
  await page.locator('.modal [name="name"]').fill('lipit');
  const first = page.locator('.moh-suggest [data-moh="0"]');
  await expect(first).toContainText('Lipitor');
  await expect(page.locator('.moh-suggest')).toContainText('Ministry of Health');
  await first.click();
  await expect(page.locator('.moh-suggest')).toBeHidden();
  await expect(page.locator('.modal [name="name"]')).toHaveValue(/^Lipitor/);
  await expect(page.locator('.modal [name="generic"]')).toHaveValue('Atorvastatin');
  expect(Number(await page.locator('.modal [name="price"]').inputValue())).toBeGreaterThan(0);
  await expect(page.locator('[data-moh-price]')).toContainText('Ministry price');
  await expect(page.locator('.modal [data-form="box"]')).toHaveClass(/on/);
});

test('the Ministry list maps forms and ingredient names sensibly', async ({ page }) => {
  await openTill(page);
  const r = await page.evaluate(async () => {
    const m = await import('/js/moh.js');
    const rows = await m.loadMoh();
    return {
      n: rows.length,
      forms: ['Tablet', 'Syrup', 'Cream', 'Vial', 'Eye Drop', 'inhaler'].map(m.packForm),
      ing: ['Amlodipine ( as besylate ) 5 mg tablet or capsule', 'Rosuvastatin 10mg coated Tablet', 'Paracetamol 500mg'].map(m.ingredientOf),
      metformin: m.searchMoh(rows, 'metformin', 3).length,
    };
  });
  expect(r.n).toBeGreaterThan(3000);
  expect(r.forms).toEqual(['box', 'bottle', 'tube', 'pen', 'bottle', 'inhaler']);
  expect(r.ing).toEqual(['Amlodipine', 'Rosuvastatin', 'Paracetamol']);
  expect(r.metformin).toBe(3);
});

test('on a phone, a pay bar keeps the total and Checkout in reach', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 664 });
  await openTill(page);
  await expect(page.locator('#payBar')).toBeHidden();
  const id = await S(page, (s) => s.state.drugs.find((d) => d.price > 0 && !d.rx && s.sellable(d) > 2).id);
  await page.locator(`#drugGrid .drug-card[data-id="${id}"] [data-add]`).click();
  const bar = page.locator('#payBar');
  await expect(bar).toBeVisible();
  await expect(bar).toBeInViewport();
  await expect(bar.locator('[data-pb-total]')).toHaveText(await page.locator('#tTotal').textContent());
  // Other screens do not show it.
  await page.locator('.nav-btn[data-view="customers"]').click();
  await expect(bar).toBeHidden();
  await page.locator('.nav-btn[data-view="sales"]').click();
  await expect(bar).toBeVisible();
  await bar.locator('[data-pb-pay]').click();
  await expect(page.locator('.success-tick')).toBeVisible();
  await page.locator('.modal-wrap [data-close]').last().click();
  await expect(bar).toBeHidden();
});

test('on a desktop the pay bar never shows', async ({ page }) => {
  await openTill(page);
  await page.locator('#drugGrid .drug-card:not(.is-out) [data-add]').first().click();
  await expect(page.locator('#cartList .cart-item')).toHaveCount(1);
  await expect(page.locator('#payBar')).toBeHidden();
});

test('a card sale is marked on the receipt and kept out of the cash drawer', async ({ page }) => {
  await openTill(page);
  const before = await S(page, (s) => s.cashSince(new Date(Date.now() - 3600e3)));
  await add(page, 'Panadol 500mg');
  await page.locator('#paidInput').fill('5000');
  await page.locator('#quickCash [data-card]').click();
  await expect(page.locator('#quickCash [data-card]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#paidInput')).toBeDisabled();
  await expect(page.locator('#changeRow')).toBeHidden();
  await page.locator('#checkoutBtn').click();
  await expect(page.locator('.success-tick')).toBeVisible();
  await expect(page.locator('.modal .receipt')).toContainText('Paid by card');
  const after = await S(page, (s) => ({ c: s.cashSince(new Date(Date.now() - 3600e3)), last: s.state.sales.at(-1) }));
  expect(after.last.method).toBe('card');
  expect(after.c.sales).toBe(before.sales);
  expect(after.c.card - before.card).toBe(after.last.total);
  await page.locator('.modal-wrap [data-close]').last().click();
  // The next sale starts as cash again.
  await add(page, 'Panadol 500mg');
  await expect(page.locator('#quickCash [data-card]')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('#paidInput')).toBeEnabled();
});

test('editing a stocked drug shows the Ministry price for the same brand and strength', async ({ page }) => {
  await openTill(page);
  await page.evaluate(async () => {
    const s = await import('/js/store.js'), d = await import('/js/dialogs.js');
    d.openDrugForm({ drug: s.state.drugs.find((x) => x.name === 'Glucophage 850mg') });
  });
  await expect(page.locator('[data-moh-price]')).toContainText('Ministry price');
  await expect(page.locator('[data-moh-price]')).toContainText('850');
});

test('refunding a card sale goes back to the card, not out of the drawer', async ({ page }) => {
  await openTill(page);
  const r = await S(page, (s) => {
    const since = new Date(Date.now() - 3600e3);
    const d = s.state.drugs.find((x) => x.name === 'Panadol 500mg');
    const before = s.cashSince(since);
    const sale = s.checkout([{ id: d.id, qty: 2 }], 0, { method: 'card' });
    const mid = s.cashSince(since);
    const refund = s.refundSale(sale.id, [{ id: d.id, qty: 1 }], 'test');
    const after = s.cashSince(since);
    return { before, mid, after, refundMethod: refund.method, price: d.price };
  });
  expect(r.refundMethod).toBe('card');
  expect(r.after.refunds).toBe(r.before.refunds);               // nothing paid out of the drawer
  expect(r.after.sales).toBe(r.before.sales);
  expect(r.mid.card - r.before.card).toBe(r.price * 2);
  expect(r.after.card - r.before.card).toBe(r.price);
});
