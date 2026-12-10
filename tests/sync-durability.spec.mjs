// Sync bookkeeping is saved in the same IndexedDB write as the data. Before,
// it lived in localStorage and ran ahead of the data: if the IndexedDB write
// after a pull failed (storage full) or the tab closed before it landed, the
// next push read the missing records as deleted and removed them for every till.
import { test, expect } from './fixtures.mjs';
import { fakeSupabase, seedPharmacy, URL_, KEY } from './fake-supabase.mjs';

const connected = (page) => page.addInitScript(([url, key]) => {
  if (!sessionStorage.getItem('t-init')) { sessionStorage.setItem('t-init', '1'); localStorage.setItem('pharmacy3d.cloud', JSON.stringify({ url, key })); }
}, [URL_, KEY]);
const gate = (page) => page.locator('#accountGate');
async function signIn(page) {
  const f = gate(page).locator('[data-form="signin"]');
  await f.locator('[name="email"]').fill('owner@x.iq');
  await f.locator('[name="password"]').fill('owner-pass-1');
  await f.locator('[type="submit"]').click();
  await expect(gate(page)).toHaveCount(0, { timeout: 15000 });
}

test('a failed local save after a pull never deletes the record on the server', async ({ browser }) => {
  const ctxA = await browser.newContext(), ctxB = await browser.newContext();
  const pageA = await ctxA.newPage(), pageB = await ctxB.newPage();
  try {
    const db = fakeSupabase(pageA); seedPharmacy(db); fakeSupabase(pageB, { db });
    await connected(pageA); await connected(pageB);
    for (const p of [pageA, pageB]) { await p.goto('/'); await signIn(p); await expect(p.locator('#drugGrid .drug-card')).toHaveCount(1, { timeout: 15000 }); }

    // Till A records a customer and syncs it up.
    const cid = await pageA.evaluate(async () => {
      const s = await import('/js/store.js');
      const c = s.saveCustomer({ name: 'Repro Customer', phone: '0770' });
      await (await import('/js/sync.js')).syncNow();
      return c.id;
    });
    await expect.poll(() => db.p3d_records.find((r) => r.kind === 'customer' && r.id === cid)?.deleted).toBe(false);

    // Till B: storage is full, so IndexedDB writes fail. It pulls the customer.
    await pageB.evaluate(async () => {
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function () { throw new DOMException('full', 'QuotaExceededError'); };
      window.__restorePut = () => { IDBObjectStore.prototype.put = put; };
      await (await import('/js/sync.js')).syncNow();
      await new Promise((r) => setTimeout(r, 500));
    });
    const hadIt = await pageB.evaluate(async (id) => !!(await import('/js/store.js')).getCustomer(id), cid);
    expect(hadIt).toBe(true);

    // B reloads (tab closed / till restarted). Its IndexedDB copy never got the customer,
    // but localStorage sync meta says it is already in sync.
    await pageB.reload();
    await expect(pageB.locator('#drugGrid .drug-card').first()).toBeVisible({ timeout: 15000 });
    if (await gate(pageB).count()) await signIn(pageB);
    await pageB.evaluate(async () => { await (await import('/js/sync.js')).syncNow(); });

    const row = db.p3d_records.find((r) => r.kind === 'customer' && r.id === cid);
    expect(row?.deleted).toBe(false);
    // And B gets the customer again, since its bookkeeping went back with its data.
    await expect.poll(() => pageB.evaluate(async (id) => { await (await import('/js/sync.js')).syncNow(); return !!(await import('/js/store.js')).getCustomer(id); }, cid)).toBe(true);
  } finally { await ctxA.close(); await ctxB.close(); }
});

// Stock moves go through an outbox saved before sending. If the device sends a
// move but cannot note that it did (storage full, tab closed), a restart sends
// the same move id again and the server ignores it: never counted twice.
test('a stock move sent but not noted on disk is not counted twice after a restart', async ({ page }) => {
  const db = fakeSupabase(page); seedPharmacy(db);
  await connected(page);
  await page.goto('/'); await signIn(page);
  await expect.poll(() => page.evaluate(async () => (await import('/js/store.js')).getDrug('c1')?.qty)).toBe(30);
  await page.evaluate(async () => (await import('/js/sync.js')).stopSync());

  // The moment the move reaches the server, this device loses the ability to save.
  await page.route('**/rest/v1/rpc/p3d_push_moves', async (route) => {
    await page.evaluate(() => { window.__put = IDBObjectStore.prototype.put; IDBObjectStore.prototype.put = function () { throw new DOMException('full', 'QuotaExceededError'); }; });
    await route.fallback();
  });
  await page.evaluate(async () => {
    const s = await import('/js/store.js');
    s.checkout([{ id: 'c1', qty: 2 }]); await s.saved();
    await (await import('/js/sync.js')).syncNow();
  });
  const mine = () => db.p3d_moves.filter((m) => m.drug === 'c1' && m.device !== 'dev-other');
  await expect.poll(() => mine().length).toBe(1);

  await page.unroute('**/rest/v1/rpc/p3d_push_moves');
  await page.reload();
  if (await gate(page).count()) await signIn(page);
  await page.evaluate(async () => { const y = await import('/js/sync.js'); await y.syncNow(); await y.syncNow(); });
  expect(mine().reduce((s, m) => s + m.delta, 0)).toBe(-2);
  expect(await page.evaluate(async () => (await import('/js/store.js')).getDrug('c1').qty)).toBe(28);
});
