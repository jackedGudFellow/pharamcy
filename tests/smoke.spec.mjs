// Smoke and speed checks for the till. Each test starts from a fresh browser
// profile (demo data). They guard against the problems found so far: a frozen
// page, lost carts, two tabs overwriting each other, 3D loaded at startup and
// missing daily backups.
import { test, expect } from './fixtures.mjs';

// Console errors and uncaught exceptions fail the test that caused them.
// CPU_SLOWDOWN=6 npm test runs everything on a simulated slow till PC.
test.beforeEach(async ({ page }, info) => {
  const slow = Number(process.env.CPU_SLOWDOWN || 0);
  if (slow > 1) { const cdp = await page.context().newCDPSession(page); await cdp.send('Emulation.setCPUThrottlingRate', { rate: slow }); }
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e.stack || e)));
  page.on('console', (m) => { if (m.type() === 'error') { const l = m.location(); errors.push(`${m.text()}  (${(l.url || '').split('/').pop()}:${l.lineNumber})`); } });
  info.errors = errors;
});
test.afterEach(async ({}, info) => {
  expect(info.errors, 'console errors').toEqual([]);
});

async function openTill(page) {
  await page.goto('/');
  await expect(page.locator('#drugGrid .drug-card').first()).toBeVisible();
}
const store = (page, fn) => page.evaluate(fn);

test('loads the till with the demo stock', async ({ page }) => {
  await openTill(page);
  const cards = await page.locator('#drugGrid .drug-card').count();
  expect(cards).toBeGreaterThan(100);
  // The Stock tab count matches the cards shown.
  await expect(page.locator('#availCount')).toHaveText(String(cards));
  await expect(page.locator('#checkoutBtn')).toBeInViewport();
});

test('stays responsive while idle (no endless re-render loop)', async ({ page }) => {
  await openTill(page);
  await page.waitForTimeout(1500);
  const r = await page.evaluate(async () => {
    const longTasks = [];
    new PerformanceObserver((l) => l.getEntries().forEach((e) => longTasks.push(e.duration))).observe({ type: 'longtask' });
    let gridChanges = 0;
    const mo = new MutationObserver((m) => { gridChanges += m.length; });
    mo.observe(document.querySelector('#drugGrid'), { childList: true, subtree: true });
    await new Promise((res) => setTimeout(res, 3000));
    mo.disconnect();
    return { worst: Math.max(0, ...longTasks), gridChanges };
  });
  expect(r.gridChanges, 'drug grid changed while nobody touched it').toBe(0);
  expect(r.worst, 'longest blocked stretch while idle (ms)').toBeLessThan(200);
});

test('sells: add items, survive a reload, check out', async ({ page }) => {
  await openTill(page);
  const adds = page.locator('#drugGrid .drug-card:not(.is-out) [data-add]');
  await adds.nth(0).click();
  await adds.nth(1).click();
  await expect(page.locator('#cartList .cart-item')).toHaveCount(2);
  const total = await page.locator('#tTotal').textContent();

  // A refresh mid-sale brings the cart back.
  await page.reload();
  await expect(page.locator('#cartList .cart-item')).toHaveCount(2);
  await expect(page.locator('#tTotal')).toHaveText(total);

  const before = await store(page, async () => (await import('/js/store.js')).state.sales.length);
  await page.locator('#checkoutBtn').click();
  const doctor = page.locator('.modal input[name="doctor"]');
  if (await doctor.isVisible().catch(() => false)) { await doctor.fill('Dr Test'); await page.locator('.modal [data-ok]').click(); }
  await expect(page.locator('.success-tick')).toBeVisible();
  const after = await store(page, async () => (await import('/js/store.js')).state.sales.length);
  expect(after).toBe(before + 1);
  await expect(page.locator('#cartList .cart-item')).toHaveCount(0);
});

test('a second tab is read-only until it takes over', async ({ page, context }) => {
  await openTill(page);
  const second = await context.newPage();
  await second.goto('/');
  await expect(second.locator('#tabNotice')).toBeVisible();
  expect(await second.evaluate(async () => (await import('/js/store.js')).tab.owner)).toBe(false);

  await second.locator('#tabNotice [data-takeover]').click();
  await expect(page.locator('#tabNotice')).toBeVisible();          // the first tab steps back
  await expect(second.locator('#tabNotice')).toBeHidden();         // the second reloads as the till
  expect(await second.evaluate(async () => (await import('/js/store.js')).tab.owner)).toBe(true);
});

test('does not load 3D at startup, loads it on demand', async ({ page }) => {
  const threeRequests = [];
  page.on('request', (r) => { if (/three\.module\.js$/.test(r.url())) threeRequests.push(r.url()); });
  // A saved shelf thumbnail means a returning device: no reason to load 3D on start.
  await page.addInitScript(() => { try { localStorage.setItem('pharmacy3d.shelfMini', 'data:image/gif;base64,R0lGODlhAQABAAAAACw='); } catch (_) {} });
  await openTill(page);
  await page.waitForTimeout(1500);
  expect(threeRequests, 'three.js requested at startup').toEqual([]);

  await page.locator('#findBtn').click();
  await expect(page.locator('#fullSlot canvas')).toBeAttached({ timeout: 20_000 });
  await expect(page.locator('#fullSlot')).not.toHaveAttribute('data-loading', /./);

  // Once the camera has settled, a still 3D view draws nothing, and a frame
  // stays well under the ~4,600 draw calls it used to take.
  await page.waitForTimeout(3500);
  const r = await page.evaluate(async () => {
    const sc = window.pharmacyScene;
    const f0 = sc.frames; await new Promise((res) => setTimeout(res, 1500));
    const still = sc.frames - f0;
    sc.invalidate(); await new Promise((res) => setTimeout(res, 300));
    return { still, calls: sc.renderer.info.render.calls };
  });
  expect(r.still, 'frames drawn while nothing moved').toBe(0);
  expect(r.calls, 'draw calls per frame').toBeLessThan(1500);
});

test('takes the automatic daily backup', async ({ page }) => {
  await openTill(page);
  await expect.poll(async () => page.evaluate(async () => (await (await import('/js/backup.js')).listBackups()).length), { timeout: 10_000 }).toBeGreaterThan(0);
});
