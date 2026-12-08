// "Build from photos": a photo (or video) of a shelf unit becomes a unit in the
// 3D pharmacy, with the drugs whose names can be read placed on its levels.
import { test, expect } from './fixtures.mjs';
import { fileURLToPath } from 'node:url';

const PHOTO = fileURLToPath(new URL('./fixtures/shelf-photo.jpg', import.meta.url));

test.beforeEach(async ({ page }, info) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e.stack || e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  info.errors = errors;
  await page.addInitScript(() => localStorage.setItem('pharmacy3d.demoBarHidden', '1'));
});
test.afterEach(async ({}, info) => { expect(info.errors, 'console errors').toEqual([]); });

async function openTill(page) {
  await page.goto('/');
  await expect(page.locator('#drugGrid .drug-card').first()).toBeVisible({ timeout: 15000 });
}

test('a shelf photo is read, reviewed and built as a 3D unit with its drugs', async ({ page }) => {
  test.setTimeout(240000);
  await openTill(page);
  await page.locator('#findBtn').click();
  await page.waitForFunction(() => window.pharmacyScene?.drugMeshes?.size > 0, null, { timeout: 30000 });
  await page.locator('#photoBuildBtn').click();
  await page.locator('.modal-wrap.open [data-pb-files]').setInputFiles([PHOTO]);
  const review = page.locator('.modal-wrap.open .pb-unit');
  await expect(review).toHaveCount(1, { timeout: 200000 });
  // Shelf boards and the drug names on them are found.
  expect(Number(await review.locator('[data-k="levels"]').inputValue())).toBeGreaterThanOrEqual(3);
  const names = await review.locator('.pb-item b').allTextContents();
  expect(names.length).toBeGreaterThanOrEqual(8);
  // Untick one drug: it is not placed.
  const skipped = names[0];
  await review.locator('.pb-item').first().locator('[data-on]').uncheck();
  await expect(page.locator('[data-pbr-total]')).toHaveText(String(names.length - 1));
  await review.locator('[data-k="name"]').fill('Photo shelf');
  await review.locator('[data-k="name"]').dispatchEvent('change');
  await page.locator('.modal-wrap.open input[name=pbmode][value=add]').check();
  const before = await page.evaluate(async () => (await import('/js/store.js')).state.layout.units.length);
  await page.locator('.modal-wrap.open [data-pb-build]').click();
  await expect(page.locator('.modal-wrap.open')).toHaveCount(0);
  const r = await page.evaluate(async (skip) => {
    const s = await import('/js/store.js');
    const u = s.state.layout.units.find((x) => x.name === 'Photo shelf');
    const on = s.state.drugs.filter((d) => d.loc?.unit === u?.id);
    return { units: s.state.layout.units.length, id: u?.id, placed: on.length, skippedThere: on.some((d) => d.name === skip) };
  }, skipped);
  expect(r.units).toBe(before + 1);
  expect(r.placed).toBe(names.length - 1);
  expect(r.skippedThere).toBe(false);
  // The 3D scene has the new unit.
  await expect.poll(() => page.evaluate((id) => !!window.pharmacyScene?.layout?.units?.some((u) => u.id === id), r.id)).toBe(true);
});

test('building replaces or adds units, makes Ministry drugs, and never overlaps', async ({ page }) => {
  await openTill(page);
  const r = await page.evaluate(async () => {
    const s = await import('/js/store.js');
    const pb = await import('/js/photo-build.js');
    const own = s.state.drugs.slice(0, 3);
    const prop = (n, items) => ({ n, name: `Unit ${n}`, type: 'shelf', levels: 4, slots: 6, color: '#336699', bands: [], items });
    const props = [
      prop(1, own.map((d, i) => ({ key: i, on: true, kind: 'own', drugId: d.id, level: i, slot: i + 1, label: d.name }))),
      prop(2, [{ key: 0, on: true, kind: 'moh', moh: { trade: 'Testamol 250mg', generic: 'Paracetamol', form: 'Tablet', price: 1750, code: 'T-1' }, level: 2, slot: 3, label: 'Testamol' }]),
    ];
    const rects = () => s.state.layout.units.map((u) => { const q = Math.abs(Math.sin(u.rot || 0)) > 0.5, d = 0.45; return { id: u.id, x0: u.x - (q ? d : u.width) / 2, x1: u.x + (q ? d : u.width) / 2, z0: u.z - (q ? u.width : d) / 2, z1: u.z + (q ? u.width : d) / 2 }; });
    const overlaps = () => { const R = rects(), bad = []; for (let i = 0; i < R.length; i++) for (let j = i + 1; j < R.length; j++) { const a = R[i], b = R[j]; if (a.x0 < b.x1 && a.x1 > b.x0 && a.z0 < b.z1 && a.z1 > b.z0) bad.push(a.id + '/' + b.id); } return bad; };
    const W = s.state.layout.room.width / 2, D = s.state.layout.room.depth / 2;
    const inside = () => rects().every((r) => r.x0 >= -W - 1e-6 && r.x1 <= W + 1e-6 && r.z0 >= -D - 1e-6 && r.z1 <= D + 1e-6);

    const n0 = s.state.layout.units.length;
    const added = pb.build(props, 'add');
    const afterAdd = { units: s.state.layout.units.length - n0, placed: added.placed, created: added.created, overlaps: overlaps(), inside: inside() };
    const newDrug = s.state.drugs.find((d) => d.name === 'Testamol 250mg');
    const where = own.map((d) => s.getDrug(d.id).loc);

    const replaced = pb.build(props, 'replace');
    const afterReplace = { units: s.state.layout.units.map((u) => u.name), created: replaced.created, overlaps: overlaps(),
      placedNow: s.state.drugs.filter((d) => d.loc).length };
    return { afterAdd, newDrug: { confirm: newDrug?.confirm, mohCode: newDrug?.mohCode, price: newDrug?.price, qty: newDrug?.qty }, where, unit1: added.units[0], afterReplace };
  });
  expect(r.afterAdd).toEqual({ units: 2, placed: 4, created: 1, overlaps: [], inside: true });
  expect(r.newDrug).toEqual({ confirm: true, mohCode: 'T-1', price: 1750, qty: 0 });
  expect(r.where).toEqual([0, 1, 2].map((i) => ({ unit: r.unit1, level: i, slot: i + 1 })));
  // Replace: only the new units remain; the Ministry drug is not made twice.
  expect(r.afterReplace).toEqual({ units: ['Unit 1', 'Unit 2'], created: 0, overlaps: [], placedNow: 4 });
});

test('the shelf reader finds boards and puts names in the right slots', async ({ page }) => {
  await openTill(page);
  const r = await page.evaluate(async () => {
    const ps = await import('/js/photo-scan.js');
    // A drawn shelf: a top board and 3 shelves, 4 packs per level.
    const c = document.createElement('canvas'); c.width = 800; c.height = 600;
    const g = c.getContext('2d');
    g.fillStyle = '#f4f1ea'; g.fillRect(0, 0, 800, 600);
    g.fillStyle = '#5b4632'; for (const y of [20, 200, 390, 580]) g.fillRect(20, y - 10, 760, 12);
    g.fillStyle = '#5b4632'; g.fillRect(14, 0, 8, 600); g.fillRect(778, 0, 8, 600);
    const shelf = ps.findShelves(c);
    const hits = [];
    for (let lv = 0; lv < 3; lv++) for (let s = 0; s < 4; s++) {
      const y = [100, 290, 480][lv];
      hits.push({ kind: 'own', item: { id: `d${lv}${s}` }, word: { text: 'x', x: 34 + s * 193, y, w: 90, h: 20 } });
    }
    const placed = ps.placeHits(hits, shelf, { width: 800 });
    return { bands: shelf.bands.length, slots: placed.slots, items: placed.items.map((i) => [i.item.id, i.level, i.slot]) };
  });
  expect(r.bands).toBe(3);
  expect(r.slots).toBe(4);
  // Bottom level is level 0.
  for (const [id, level, slot] of r.items) expect([level, slot]).toEqual([2 - Number(id[1]), Number(id[2])]);
});

test('the review works in Arabic on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openTill(page);
  await page.evaluate(() => document.querySelector('#langBtn').click());
  await page.evaluate(async () => {
    const pb = await import('/js/photo-build.js');
    pb.openPhotoBuild();
  });
  await expect(page.locator('.modal-wrap.open [data-pb-files]')).toHaveCount(1);
  await expect(page.locator('.modal-wrap.open')).toContainText('ابنِ');
});
