// "Walk me there": from a drug, the 3D pharmacy opens at the front door and
// walks along the floor to the drug's shelf with turn-by-turn directions.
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
async function openDetail(page, name) {
  const id = await S(page, (s, n) => s.state.drugs.find((d) => d.name === n).id, name);
  await page.locator(`#drugGrid .drug-card[data-id="${id}"]`).click({ position: { x: 30, y: 30 } });
  await expect(page.locator('.modal-wrap.open')).toBeVisible();
  return id;
}
const guide = (page) => page.locator('#guideHud');

test('a drug can walk you from the door to its shelf, with directions', async ({ page }) => {
  await openTill(page);
  await openDetail(page, 'Lipitor 20mg');
  await page.locator('.modal-wrap.open [data-act="walk"]').click();
  await expect(guide(page)).toBeVisible({ timeout: 20000 });
  await expect(guide(page)).toBeInViewport();
  await expect(guide(page).locator('[data-gh-name]')).toHaveText('Lipitor 20mg');
  await expect(guide(page).locator('[data-gh-where]')).toContainText('Level 3');
  // It starts at the door: the camera is by the entrance, at eye height.
  const start = await page.evaluate(() => { const sc = window.pharmacyScene, p = sc.camera.position, E = sc.layout.entrance; return { d: Math.hypot(p.x - E.x, p.z - E.z), y: p.y }; });
  expect(start.d).toBeLessThan(2.5);
  expect(start.y).toBeGreaterThan(1.4);
  const steps = await guide(page).locator('.gh-steps li').allTextContents();
  expect(steps[0]).toContain('door');
  expect(steps.at(-1)).toMatch(/On your (left|right)|In front of you/);
  expect(steps.at(-1)).toContain('Level 3 · Slot 3');
  await expect(guide(page).locator('.gh-steps li.now')).toHaveCount(1);
  await expect(guide(page).locator('[data-gh-left]')).toHaveText(/\d+ m/);
  // It really walks: the distance left goes down.
  const left0 = parseInt(await guide(page).locator('[data-gh-left]').textContent(), 10);
  await expect.poll(async () => parseInt(await guide(page).locator('[data-gh-left]').textContent(), 10) || 0, { timeout: 8000 }).toBeLessThan(left0);
  // Skip to the end: standing in front of the shelf, slot highlighted.
  await guide(page).locator('[data-gh="skip"]').click();
  await expect(guide(page)).toHaveClass(/arrived/);
  const end = await page.evaluate(() => {
    const sc = window.pharmacyScene, d = sc.drugs?.find?.((x) => x.name === 'Lipitor 20mg');
    return { guiding: sc.guiding, marker: sc.marker.visible };
  });
  expect(end).toEqual({ guiding: false, marker: true });
  await guide(page).locator('[data-gh="add"]').click();
  await expect(guide(page)).toBeHidden();
  await expect(page.locator('#cartList .cart-item')).toHaveCount(1);
});

test('every placed drug has a route that goes around shelves and the counter', async ({ page }) => {
  await openTill(page);
  await openDetail(page, 'Panadol 500mg');
  await page.locator('.modal-wrap.open [data-act="walk"]').click();
  await expect(guide(page)).toBeVisible({ timeout: 20000 });
  const r = await page.evaluate(async () => {
    const s = await import('/js/store.js'), sc = window.pharmacyScene;
    const bad = [];
    for (const d of s.state.drugs) if (d.loc && !sc.routeClear(sc.pathPoints(d.loc))) bad.push(d.name);
    return { n: s.state.drugs.filter((d) => d.loc).length, bad };
  });
  expect(r.n).toBeGreaterThan(100);
  expect(r.bad).toEqual([]);
});

test('after the shelves are moved, the route finds a way around them', async ({ page }) => {
  await openTill(page);
  await openDetail(page, 'Panadol 500mg');
  await page.locator('.modal-wrap.open [data-act="walk"]').click();
  await expect(guide(page)).toBeVisible({ timeout: 20000 });
  const r = await page.evaluate(async () => {
    const s = await import('/js/store.js'), sc = window.pharmacyScene;
    // A long gondola right across the walkway in front of the door.
    const g = s.state.layout.units.find((u) => u.id === 'G');
    const old = { x: g.x, z: g.z, width: g.width };
    Object.assign(g, { x: 0, z: 4.6, width: 6 });
    const loc = s.state.drugs.find((d) => d.loc?.unit === 'E').loc;
    const pts = sc.pathPoints(loc);
    const res = { clear: sc.routeClear(pts), points: pts.length, startZ: pts[0].z };
    Object.assign(g, old);
    return res;
  });
  expect(r.clear).toBe(true);
  expect(r.points).toBeGreaterThan(2);
});

test('Stop and Esc end the walk; a drug with no shelf place has no Walk button', async ({ page }) => {
  await openTill(page);
  await openDetail(page, 'Concor 5mg');
  await page.locator('.modal-wrap.open [data-act="walk"]').click();
  await expect(guide(page)).toBeVisible({ timeout: 20000 });
  await guide(page).locator('[data-gh="stop"]').click();
  await expect(guide(page)).toBeHidden();
  expect(await page.evaluate(() => window.pharmacyScene.guiding)).toBe(false);
  await page.keyboard.press('Escape');                       // closes the 3D view
  await openDetail(page, 'Concor 5mg');
  await page.locator('.modal-wrap.open [data-act="walk"]').click();
  await expect(guide(page)).toBeVisible({ timeout: 20000 });
  await page.keyboard.press('Escape');
  await expect(guide(page)).toBeHidden();
  await page.keyboard.press('Escape');
  // No place on a shelf: no walk button.
  await S(page, (s) => { s.state.drugs.find((d) => d.name === 'Concor 5mg').loc = null; });
  await page.locator('#posSearch').fill('Concor');
  await openDetail(page, 'Concor 5mg');
  await expect(page.locator('.modal-wrap.open [data-act="walk"]')).toHaveCount(0);
});

test('after Locate, the Walk me there button is on screen and works', async ({ page }) => {
  await openTill(page);
  await openDetail(page, 'Lipitor 20mg');
  await page.locator('.modal-wrap.open [data-act="locate"]').click();
  await expect(page.locator('#walkBtn')).toBeVisible({ timeout: 20000 });
  await expect(page.locator('#walkBtn')).toBeInViewport();
  await page.locator('#walkBtn').click();
  await expect(guide(page)).toBeVisible();
  await expect(page.locator('#walkBtn')).toBeHidden();
});

test('the inventory table has a walk button per drug', async ({ page }) => {
  await openTill(page);
  await page.locator('.nav-btn[data-view="inventory"]').click();
  const btn = page.locator('#invTable [data-walk-to]').first();
  await expect(btn).toBeVisible();
  await btn.click();
  await expect(guide(page)).toBeVisible({ timeout: 20000 });
});

test('the Exit walk button of walk-in mode is on screen', async ({ page }) => {
  await openTill(page);
  await page.locator('#findBtn').click();
  await expect(page.locator('#phWalkBtn')).toBeVisible({ timeout: 20000 });
  await page.locator('#phWalkBtn').click();
  await expect(page.locator('#walkExit')).toBeInViewport();
  await page.locator('#walkExit').click();
  await expect(page.locator('#walkHud')).toBeHidden();
});

test('directions are in Arabic when the app is', async ({ page }) => {
  await openTill(page);
  await page.evaluate(() => document.querySelector('#langBtn').click());
  await openDetail(page, 'Ventolin Inhaler');
  await page.locator('.modal-wrap.open [data-act="walk"]').click();
  await expect(guide(page)).toBeVisible({ timeout: 20000 });
  const steps = await guide(page).locator('.gh-steps li').allTextContents();
  expect(steps[0]).toContain('ادخل من الباب');
  expect(steps.at(-1)).toMatch(/على يسارك|على يمينك|أمامك/);
});
