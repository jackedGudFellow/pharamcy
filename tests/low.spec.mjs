// Low-severity fixes: bell badge, card prices, shortcuts, Arabic sort order,
// refund rounding, expiry dates in any time zone, end-of-day report, allergy
// wording, unsafe colours/images from backups, duplicate translations.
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

test('the bell badge is fully visible', async ({ page }) => {
  const r = await page.evaluate(() => {
    const b = document.querySelector('#alertCount'), btn = document.querySelector('#alertsBtn');
    const rb = b.getBoundingClientRect();
    const hit = document.elementFromPoint(rb.right - 3, rb.top + 3);              // the corner that used to be cut off
    return { overflow: getComputedStyle(btn).overflow, text: b.textContent, cornerHitsBadge: hit === b || b.contains(hit) };
  });
  expect(r.overflow).toBe('visible');
  expect(Number(r.text)).toBeGreaterThan(0);
  expect(r.cornerHitsBadge).toBe(true);
});

test('drug card price, cost and margin stay on one line', async ({ page }) => {
  const wrapped = await page.evaluate(() => [...document.querySelectorAll('#drugGrid .drug-card')].slice(0, 30)
    .filter((c) => { const p = c.querySelector('.dc-prices .p').getBoundingClientRect(), m = c.querySelector('.dc-prices .m').getBoundingClientRect(); return m.top > p.bottom - 4; })
    .map((c) => c.querySelector('.dc-name').textContent));
  expect(wrapped).toEqual([]);
});

test('Alt+6 / Alt+7 follow the menu, help lists every shortcut', async ({ page }) => {
  await page.locator('body').click({ position: { x: 5, y: 790 } });
  await page.keyboard.press('Alt+6');
  await expect(page.locator('.nav-btn.active')).toHaveAttribute('data-view', 'shelves');
  await page.keyboard.press('Alt+7');
  await expect(page.locator('.nav-btn.active')).toHaveAttribute('data-view', 'dashboard');
  await page.locator('#helpBtn').click();
  await expect(page.locator('.modal')).toContainText('Alt+1–7');
  await expect(page.locator('.modal')).toContainText('Ctrl+Z');
  await expect(page.locator('.modal')).toContainText('3*');
});

test('in Arabic the stock list starts with priced drugs', async ({ page }) => {
  await page.locator('#langBtn').click();
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  const first = await page.evaluate(async () => { const s = await import('/js/store.js'); const ids = [...document.querySelectorAll('#drugGrid .drug-card')].slice(0, 12).map((c) => c.dataset.id); return ids.map((id) => s.getDrug(id).price); });
  expect(first.every((p) => p > 0)).toBe(true);
});

test('a full refund never pays back more than was paid', async ({ page }) => {
  const r = await S(page, (s) => {
    const d = s.state.drugs.find((x) => x.price > 0 && x.qty > 5 && !x.rx);
    const keep = d.price; d.price = 1250;                                         // 3 × 1,250 − 250 discount = 3,500 paid
    const sale = s.checkout([{ id: d.id, qty: 3 }], 250, {});
    d.price = keep;
    const r1 = s.refundSale(sale.id, [{ id: d.id, qty: 3 }]);
    return { paid: sale.total, refunded: -r1.total };
  });
  expect(r.paid).toBe(3500);
  expect(r.refunded).toBe(3500);                                                  // it used to be 3,501
});

test('end-of-day report leaves out items that were sold and returned', async ({ page }) => {
  await S(page, (s) => {
    const start = new Date(); start.setHours(0, 0, 0, 0);
    s.state.sales = s.state.sales.filter((x) => new Date(x.at) < start);           // only this test's sales today
    const d = s.state.drugs.find((x) => x.name === 'Vaseline Original');
    const a = s.state.drugs.find((x) => x.name === 'Adol 500mg');
    const sale = s.checkout([{ id: d.id, qty: 1 }], 0, {});
    s.refundSale(sale.id, [{ id: d.id, qty: 1 }]);
    s.checkout([{ id: a.id, qty: 1 }], 0, {});
  });
  await page.locator('.nav-btn[data-view="dashboard"]').click();
  await page.locator('#eodBtn').click();
  const top = page.locator('.modal h4', { hasText: 'Top sellers' }).locator('xpath=following-sibling::div[1]');
  await expect(top).toContainText('Adol 500mg');
  await expect(top).not.toContainText('Vaseline Original');
});

test('allergy messages show the allergy as it was typed', async ({ page }) => {
  const w = await S(page, (s) => { const d = s.state.drugs.find((x) => /ibuprofen/i.test(x.generic || '')); return s.allergyWarnings({ allergies: 'NSAIDs' }, [d.id])[0]?.allergy; });
  expect(w).toBe('NSAIDs');
});

test('unsafe colours and images from a backup are dropped', async ({ page }) => {
  const r = await S(page, (s) => {
    const snap = JSON.parse(JSON.stringify(s.snapshot()));
    snap.drugs[0].color = '#fff" onmouseover="alert(1)';
    snap.drugs[0].photo = 'javascript:alert(1)';
    snap.settings.shopLogo = '" onerror="alert(1)';
    snap.layout.units[0].color = 'red;background:url(x)';
    s.restoreSnapshot(snap);
    return { color: s.state.drugs[0].color, photo: s.state.drugs[0].photo, logo: s.state.settings.shopLogo, unit: s.state.layout.units[0].color, okPhoto: s.safeImage('img/packs/q13.jpg') };
  });
  expect(r).toEqual({ color: '#0f766e', photo: undefined, logo: '', unit: '#64748b', okPhoto: 'img/packs/q13.jpg' });
});

test('no translation key is defined twice', async ({ page }) => {
  const src = await (await page.request.get('/js/i18n.js')).text();
  const keys = [...src.matchAll(/^ {2}([A-Za-z0-9_]+): \[/gm)].map((m) => m[1]);
  const dups = keys.filter((k, i) => keys.indexOf(k) !== i);
  expect(dups).toEqual([]);
});

test.describe('in a time zone west of UTC', () => {
  test.use({ timezoneId: 'America/New_York' });
  test('a batch is still sellable on its expiry date', async ({ page }) => {
    const r = await S(page, (s) => {
      const today = s.localDay(), y = new Date(); y.setDate(y.getDate() - 1);
      return { todayExpired: s.isExpired({ expiry: today }), yesterdayExpired: s.isExpired({ expiry: s.localDay(y) }), daysLeft: s.daysToExpiry({ expiry: today }) };
    });
    expect(r).toEqual({ todayExpired: false, yesterdayExpired: true, daysLeft: 0 });   // used to expire a day early here
  });
});
