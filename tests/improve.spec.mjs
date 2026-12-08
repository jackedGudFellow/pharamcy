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
