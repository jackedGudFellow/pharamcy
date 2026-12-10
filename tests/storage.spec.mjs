// Sales and the audit trail are saved one month per record, so a sale only
// rewrites its own month instead of the whole history. Nothing may be lost or
// reordered by the split, and a month changed in place (a refund) is rewritten.
import { test, expect } from './fixtures.mjs';

const keys = (page) => page.evaluate(() => new Promise((res) => {
  const r = indexedDB.open('pharmacy3d-data', 1);
  r.onsuccess = () => { const g = r.result.transaction('main').objectStore('main').getAllKeys(); g.onsuccess = () => { res(g.result); r.result.close(); }; };
}));
async function openTill(page) {
  await page.goto('/');
  await expect(page.locator('#drugGrid .drug-card').first()).toBeVisible({ timeout: 15000 });
}

test('history is saved by month, reloads unchanged, and a sale writes only its own month', async ({ page }) => {
  await openTill(page);
  // Two old months of history, as a till that has been running a while would have.
  const before = await page.evaluate(async () => {
    const s = await import('/js/store.js');
    const d = s.state.drugs.find((x) => s.sellable(x) > 5);
    for (const [at, id] of [['2026-09-14T10:00:00.000Z', 'S-OLD-SEP'], ['2026-10-02T10:00:00.000Z', 'S-OLD-OCT']]) {
      s.state.sales.unshift({ id, at, items: [{ id: d.id, name: d.name, qty: 1, price: d.price, cost: d.cost, batches: [] }], total: d.price, cost: d.cost, profit: d.price - d.cost, discount: 0 });
    }
    s.state.sales.sort((a, b) => (a.at < b.at ? -1 : 1));
    s.emit('reset'); await s.saved();
    return { ids: s.state.sales.map((x) => x.id), audit: s.state.audit.length, drug: d.id };
  });
  const k = await keys(page);
  expect(k).toContain('sales:2026-09');
  expect(k).toContain('sales:2026-10');
  const stateRec = await page.evaluate(() => new Promise((res) => {
    const r = indexedDB.open('pharmacy3d-data', 1);
    r.onsuccess = () => { const g = r.result.transaction('main').objectStore('main').get('state'); g.onsuccess = () => { res(g.result); r.result.close(); }; };
  }));
  expect(stateRec.sales).toBeUndefined();
  expect(stateRec.audit).toBeUndefined();

  // A sale today writes the state record and this month's sales and audit, nothing older.
  const written = await page.evaluate(async (id) => {
    const s = await import('/js/store.js');
    const put = IDBObjectStore.prototype.put, seen = [];
    IDBObjectStore.prototype.put = function (v, key) { if (this.name === 'main') seen.push(key); return put.call(this, v, key); };
    s.checkout([{ id, qty: 1 }]); await s.saved();
    IDBObjectStore.prototype.put = put;
    return seen;
  }, before.drug);
  const month = new Date().toISOString().slice(0, 7);
  expect(written).toContain('state');
  expect(written).toContain(`sales:${month}`);
  expect(written.filter((x) => x.startsWith('sales:') && x !== `sales:${month}`)).toEqual([]);

  // A refund on the September sale rewrites September.
  const refundWrites = await page.evaluate(async (id) => {
    const s = await import('/js/store.js');
    const put = IDBObjectStore.prototype.put, seen = [];
    IDBObjectStore.prototype.put = function (v, key) { if (this.name === 'main') seen.push(key); return put.call(this, v, key); };
    s.refundSale('S-OLD-SEP', [{ id, qty: 1 }], 'test'); await s.saved();
    IDBObjectStore.prototype.put = put;
    return seen;
  }, before.drug);
  expect(refundWrites).toContain('sales:2026-09');

  // Everything comes back, in the same order, with the refund recorded on the old sale.
  const ids = await page.evaluate(async () => (await import('/js/store.js')).state.sales.map((x) => x.id));
  await page.reload();
  await expect(page.locator('#drugGrid .drug-card').first()).toBeVisible({ timeout: 15000 });
  const after = await page.evaluate(async () => {
    const s = await import('/js/store.js');
    return { ids: s.state.sales.map((x) => x.id), returned: s.getSale('S-OLD-SEP').returned, audit: s.state.audit.length };
  });
  expect(after.ids).toEqual(ids);
  expect(Object.values(after.returned)).toEqual([1]);
  expect(after.audit).toBeGreaterThan(before.audit);
});

test('data saved by the older single-record format still loads and moves to months', async ({ page }) => {
  await openTill(page);
  await page.evaluate(() => new Promise((res) => {
    const r = indexedDB.open('pharmacy3d-data', 1);
    r.onsuccess = () => {
      const tx = r.result.transaction('main', 'readwrite'), st = tx.objectStore('main');
      st.clear();
      st.put({ drugs: [{ id: 'd01', name: 'Old Format Drug', price: 1000, cost: 500, batches: [{ id: 'b1', batch: 'X', expiry: '2030-01-01', qty: 4 }] }],
        sales: [{ id: 'S-LEGACY', at: '2026-08-01T09:00:00.000Z', items: [], total: 0, cost: 0, profit: 0, discount: 0 }],
        audit: [{ at: '2026-08-01T09:00:00.000Z', action: 'x', detail: 'legacy' }], settings: { demoVersion: 99, migrations: ['photo-cabinets-1', 'pack-photos-1', 'theme-coral-1'] }, savedAt: '2026-08-01T09:00:00.000Z' }, 'state');
      tx.oncomplete = () => { r.result.close(); res(); };
    };
  }));
  await page.reload();
  await expect(page.locator('#drugGrid .drug-card').first()).toBeVisible({ timeout: 15000 });
  expect(await page.evaluate(async () => (await import('/js/store.js')).getSale('S-LEGACY')?.id)).toBe('S-LEGACY');
  await page.evaluate(async () => { const s = await import('/js/store.js'); s.setSetting('shopName', 'x'); await s.saved(); });
  await expect.poll(async () => (await keys(page)).includes('sales:2026-08')).toBe(true);
});

test('a till with no sales yet reloads with an empty sales list', async ({ page }) => {
  await openTill(page);
  await page.evaluate(async () => { const s = await import('/js/store.js'); s.startEmpty('Empty Shop'); await s.saved(); });
  await page.reload();
  await expect(page.locator('#posSearch')).toBeVisible({ timeout: 15000 });
  expect(await page.evaluate(async () => { const s = await import('/js/store.js'); return [Array.isArray(s.state.sales), s.state.sales.length]; })).toEqual([true, 0]);
});
