// UI lane: these tests drive the browser against tests/fake-supabase.mjs. The
// same cashier/pharmacist/owner matrix against real PostgreSQL (schema.sql and
// the migration) is tests/db/verify.mjs.
// Security fixes from 7lmiq.md: local PIN hashing, hashes that must not sync,
// server-side roles for cashiers, cloud-config precedence, the offline gate
// escape, the Content Security Policy and canonical sync hashing.
import { readFileSync } from 'node:fs';
import { test, expect } from './fixtures.mjs';
import { fakeSupabase, seedPharmacy, adminPharmacy, URL_, KEY } from './fake-supabase.mjs';

test.beforeEach(async ({ page }, info) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e.stack || e)));
  info.pageErrors = errors;
  // A real jsonb column does not keep the key order JSON was written in.
  info.db = fakeSupabase(page, { jsonbOrder: true });
});
test.afterEach(async ({}, info) => { expect(info.pageErrors, 'page errors').toEqual([]); });

const gate = (page) => page.locator('#accountGate');
const connected = (page) => page.addInitScript(([url, key]) => {
  if (!sessionStorage.getItem('t-init')) { sessionStorage.setItem('t-init', '1'); localStorage.setItem('pharmacy3d.cloud', JSON.stringify({ url, key })); }
}, [URL_, KEY]);
async function signIn(page, email, password) {
  const f = gate(page).locator('[data-form="signin"]');
  await f.locator('[name="email"]').fill(email);
  await f.locator('[name="password"]').fill(password);
  await f.locator('[type="submit"]').click();
}
// A REST call from inside the signed-in page, so it carries that person's token.
const restCall = (page, path, { method = 'POST', body, prefer } = {}) => page.evaluate(async ({ path, method, body, prefer, URL_, KEY }) => {
  const s = JSON.parse(localStorage.getItem('pharmacy3d.session'));
  const r = await fetch(`${URL_}/rest/v1/${path}`, {
    method,
    headers: { apikey: KEY, Authorization: `Bearer ${s.access_token}`, 'Content-Type': 'application/json', ...(prefer ? { Prefer: prefer } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, body: await r.text() };
}, { path, method, body, prefer, URL_, KEY });
const rpc = (page, fn, args) => restCall(page, `rpc/${fn}`, { body: args });

// ---------- F-01: PIN and recovery hashes stay on the device ----------

// A staff record as older versions stored it: one SHA-256 pass over "salt:pin".
async function legacyStaff(page, pin = '1234') {
  await page.evaluate(async (pin) => {
    const s = await import('/js/store.js');
    const h = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`aa:${pin}`)))].map((b) => b.toString(16).padStart(2, '0')).join('');
    s.state.staff = [{ id: 'u-ph', name: 'Dr Pharma', role: 'pharmacist', salt: 'aa', pinHash: h, pinLen: 4 }];
    s.emit('staff'); await s.saved();
    sessionStorage.removeItem('pharmacy3d.user');
    localStorage.removeItem('pharmacy3d.pinTries');
  }, pin);
}

async function signInWithPin(page, pin) {
  await expect(page.locator('.lock-screen .pin-keys')).toBeVisible();
  await page.keyboard.type(pin, { delay: 50 });
  await expect(page.locator('#userChip')).toContainText('Dr Pharma', { timeout: 15000 });
}

test('a legacy PIN hash still works and is upgraded to PBKDF2 on the device', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#drugGrid .drug-card').first()).toBeVisible();
  await legacyStaff(page, '1234');
  await page.reload();
  await signInWithPin(page, '1234');
  const rec = await page.evaluate(async () => (await import('/js/store.js')).state.staff[0]);
  expect(rec.kdf).toBe('pbkdf2-sha256');
  expect(rec.kdfIterations).toBeGreaterThanOrEqual(100000);
  expect(rec.salt.length).toBe(32);
  // The upgraded verifier still accepts the same PIN after a reload.
  await page.evaluate(() => sessionStorage.removeItem('pharmacy3d.user'));
  await page.reload();
  await signInWithPin(page, '1234');
});

test('a wrong PIN is still rejected after the upgrade', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#drugGrid .drug-card').first()).toBeVisible();
  await legacyStaff(page, '1234');
  await page.reload();
  await page.keyboard.type('9999');
  await expect(page.locator('#userChip')).not.toContainText('Dr Pharma');
  await expect(page.locator('.lock-screen')).toBeVisible();
});

test('PIN material and the recovery hash are never pushed, and are stripped when pulled', async ({ page }, info) => {
  const db = info.db;
  const shop = seedPharmacy(db);
  // Data an older version left in the cloud: a staff row and recovery in settings.
  db.p3d_records.push({ shop, kind: 'staff', id: 'u-old', data: { id: 'u-old', name: 'Old', role: 'pharmacist', salt: 'aa', pinHash: 'deadbeef' }, deleted: false, device: 'dev-old', seq: ++db.seq });
  db.p3d_records.push({ shop, kind: 'settings', id: 'shared', data: { shopName: 'Al-Shifa', recovery: { salt: 'aa', hash: 'deadbeef' } }, deleted: false, device: 'dev-old', seq: ++db.seq });
  await connected(page);
  await page.goto('/');
  await signIn(page, 'owner@x.iq', 'owner-pass-1');
  await expect(gate(page)).toHaveCount(0, { timeout: 15000 });
  // The pull dropped the remote staff row and the recovery hash.
  const local = await page.evaluate(async () => { const s = await import('/js/store.js'); return { staff: s.state.staff, recovery: s.state.settings.recovery }; });
  expect(local.staff.some((s) => s.id === 'u-old')).toBe(false);
  expect(local.recovery).toBeUndefined();
  // A local PIN hash + recovery hash must not appear in anything this device pushes.
  await page.evaluate(async () => {
    const s = await import('/js/store.js');
    s.state.staff = [{ id: 'u-ph', name: 'Dr Pharma', role: 'pharmacist', salt: 'aa', pinHash: 'deadbeef', pinLen: 4 }];
    s.setSetting('recovery', { salt: 'bb', hash: 'cafebabe' });
    s.setSetting('shopName', 'Al-Shifa Changed');
    await s.saved();
  });
  await page.evaluate(async () => (await import('/js/sync.js')).syncNow());
  await expect.poll(() => db.p3d_records.filter((r) => r.kind === 'settings').length).toBeGreaterThan(0);
  // The old staff row is removed from the cloud: any row left is a tombstone
  // with no data, never a verifier.
  await expect.poll(() => db.p3d_records.filter((r) => r.kind === 'staff' && !r.deleted).length).toBe(0);
  for (const r of db.p3d_records.filter((r) => r.kind === 'staff')) expect(r.data).toBeNull();
  for (const r of db.p3d_records.filter((x) => x.kind === 'settings')) {
    expect(JSON.stringify(r.data)).not.toContain('recovery');
    expect(JSON.stringify(r.data)).not.toContain('deadbeef');
  }
});

// ---------- F-02 / F-05: the server decides what a cashier may write ----------

test('UI lane: a cashier cannot change medicines, prices, settings, write-offs, audit lines or refunds through REST', async ({ page }, info) => {
  const db = info.db;
  const shop = seedPharmacy(db);
  // A row the server wrote (p3d_add_staff leaves one like this).
  db.p3d_records.push({ shop, kind: 'audit', id: 'a-server', data: { id: 'a-server', action: 'staff' }, deleted: false, device: 'server', seq: ++db.seq });
  db.invites.push({ shop, email: 'cash@x.iq', name: 'Sara', role: 'cashier' });
  db.invites.push({ shop, email: 'keep@x.iq', name: 'Keep', role: 'cashier' });
  await connected(page);
  await page.goto('/');
  await gate(page).locator('[data-google]').click();
  await expect(gate(page)).toHaveCount(0, { timeout: 15000 });
  await expect(page.locator('#drugGrid .drug-card')).toHaveCount(1, { timeout: 15000 });
  const price = db.p3d_drugs[0].data.price;

  // A direct table write is refused by the grants, whatever the role.
  const direct = await restCall(page, 'p3d_drugs', { body: [{ shop, id: 'c1', data: { ...db.p3d_drugs[0].data, price: 1 }, deleted: false, device: 'x' }] });
  expect(direct.status).toBe(403);
  expect(direct.body).toMatch(/permission denied/i);

  const change = (data) => rpc(page, 'p3d_push_drugs', { p_rows: [{ shop, id: 'c1', data, deleted: false, device: 'cash-till' }] });
  // A cashier may append an audit line...
  const appended = await rpc(page, 'p3d_push_records', { p_rows: [{ shop, kind: 'audit', id: 'a-cash', data: { id: 'a-cash', action: 'sale' }, deleted: false, device: 'cash-till' }] });
  expect(appended.status).toBe(200);
  // ...but not rewrite it or a row the server wrote.
  for (const [label, call] of [
    ['price', () => change({ ...db.p3d_drugs[0].data, price: 1 })],
    ['new drug', () => change({ id: 'new-1', name: 'Fake', price: 1, cost: 0, batches: [] })],
    ['settings', () => rpc(page, 'p3d_push_records', { p_rows: [{ shop, kind: 'settings', id: 'shared', data: { shopName: 'Hacked' }, deleted: false, device: 'cash-till' }] })],
    ['writeoff', () => rpc(page, 'p3d_push_records', { p_rows: [{ shop, kind: 'writeoff', id: 'w1', data: { id: 'w1', qty: 1 }, deleted: false, device: 'cash-till' }] })],
    ['invoice', () => rpc(page, 'p3d_push_records', { p_rows: [{ shop, kind: 'invoice', id: 'i1', data: { id: 'i1', supplierName: 'X', number: 'Y', lines: [] }, deleted: false, device: 'cash-till' }] })],
    ['refund', () => rpc(page, 'p3d_push_records', { p_rows: [{ shop, kind: 'sale', id: 'r1', data: { id: 'r1', type: 'refund', total: 1 }, deleted: false, device: 'cash-till' }] })],
    ['delete a sale', () => rpc(page, 'p3d_push_records', { p_rows: [{ shop, kind: 'sale', id: 's9', data: null, deleted: true, device: 'cash-till' }] })],
    ['delete a customer (and what they owe)', () => rpc(page, 'p3d_push_records', { p_rows: [{ shop, kind: 'customer', id: 'cu9', data: null, deleted: true, device: 'cash-till' }] })],
    ['overwrite an audit line', () => rpc(page, 'p3d_push_records', { p_rows: [{ shop, kind: 'audit', id: 'a-cash', data: { id: 'a-cash', action: 'edited' }, deleted: false, device: 'cash-till' }] })],
    ['overwrite a server row', () => rpc(page, 'p3d_push_records', { p_rows: [{ shop, kind: 'audit', id: 'a-server', data: { id: 'a-server', action: 'edited' }, deleted: false, device: 'cash-till' }] })],
  ]) {
    const r = await call();
    expect(r.status, label).toBeGreaterThanOrEqual(400);
    expect(r.body, label).toMatch(/pharmacist|permission|cannot be changed/i);
  }
  // Nor can the cashier promote themselves or remove the owner.
  await restCall(page, `p3d_members?shop=eq.${shop}&user_id=eq.u-cash`, { method: 'PATCH', body: { role: 'owner' } });
  await restCall(page, `p3d_members?shop=eq.${shop}&user_id=eq.u-owner`, { method: 'DELETE' });
  await restCall(page, `p3d_invites?shop=eq.${shop}&email=eq.keep@x.iq`, { method: 'DELETE' });
  expect(db.members.find((m) => m.user_id === 'u-cash').role).toBe('cashier');
  expect(db.members.some((m) => m.user_id === 'u-owner')).toBe(true);
  expect(db.invites.some((i) => i.email === 'keep@x.iq')).toBe(true);
  // Nothing changed on the server.
  expect(db.p3d_drugs.find((d) => d.id === 'c1').data.price).toBe(price);
  expect(db.p3d_drugs.some((d) => d.id === 'new-1')).toBe(false);
  expect(db.p3d_records.filter((r) => ['settings', 'writeoff', 'sale', 'invoice'].includes(r.kind))).toEqual([]);
  expect(db.p3d_records.find((r) => r.id === 'a-cash').data.action).toBe('sale');
  // The line keeps the till it came from and the account that wrote it: only the
  // database itself writes rows marked 'server'.
  expect(db.p3d_records.find((r) => r.id === 'a-cash').device).toBe('cash-till');
  expect(db.p3d_records.find((r) => r.id === 'a-cash').author).toBe('u-cash');
  const forged = await rpc(page, 'p3d_push_records', { p_rows: [{ shop, kind: 'audit', id: 'a-forged', data: { id: 'a-forged', action: 'staff' }, deleted: false, device: 'server' }] });
  expect(forged.status).toBe(200);
  expect(db.p3d_records.find((r) => r.id === 'a-forged').device).toBeNull();
  expect(db.p3d_records.find((r) => r.id === 'a-server').data.action).toBe('staff');
});

test('UI lane: a cashier cannot add or change a drug barcode without a pharmacist', async ({ page }, info) => {
  const db = info.db;
  const shop = seedPharmacy(db);
  db.invites.push({ shop, email: 'cash@x.iq', name: 'Sara', role: 'cashier' });
  await connected(page);
  await page.goto('/');
  await gate(page).locator('[data-google]').click();
  await expect(gate(page)).toHaveCount(0, { timeout: 15000 });
  await expect(page.locator('#drugGrid .drug-card')).toHaveCount(1, { timeout: 15000 });

  await page.evaluate(async () => {
    const { openDrugForm } = await import('/js/dialogs.js');
    const { getDrug } = await import('/js/store.js');
    openDrugForm({ drug: getDrug('c1') });
  });
  // The security branch closes the edit form for a cashier outright, which is
  // stronger than asking for approval; either way no code is written.
  await expect(page.locator('.modal-wrap')).toHaveCount(0);
  const codes = await page.evaluate(async () => (await import('/js/store.js')).getDrug('c1').barcodes || []);
  expect(codes).not.toContain('CASH-CODE-1');
});

test('UI lane: a cashier cannot create a drug and code through quick add', async ({ page }, info) => {
  const db = info.db;
  const shop = seedPharmacy(db);
  db.invites.push({ shop, email: 'cash@x.iq', name: 'Sara', role: 'cashier' });
  await connected(page);
  await page.goto('/');
  await gate(page).locator('[data-google]').click();
  await expect(gate(page)).toHaveCount(0, { timeout: 15000 });
  await expect(page.locator('#drugGrid .drug-card')).toHaveCount(1, { timeout: 15000 });
  const before = await page.evaluate(async () => (await import('/js/store.js')).state.drugs.length);

  await page.evaluate(async () => {
    const { openQuickAdd } = await import('/js/dialogs.js');
    openQuickAdd({ code: 'R4B-NEW-CODE' });
  });
  await page.locator('.modal [name="name"]').fill('Cash quick drug');
  await page.locator('.modal [name="price"]').fill('500');
  await page.locator('.modal [data-save]').click();

  // The approval dialog appears and nothing is written locally.
  await expect(page.locator('.modal-wrap')).toHaveCount(2);
  await expect(page.locator('.modal-wrap').last()).toContainText(/barcode/i);
  expect(await page.evaluate(async () => (await import('/js/store.js')).state.drugs.length)).toBe(before);
  expect(await page.evaluate(async () => {
    const { byBarcode } = await import('/js/store.js');
    return byBarcode('R4B-NEW-CODE')?.id || null;
  })).toBeNull();
});

test('UI lane: a cashier can still complete a sale and its stock move reaches Supabase', async ({ page }, info) => {
  const db = info.db;
  const shop = seedPharmacy(db);
  db.invites.push({ shop, email: 'cash@x.iq', name: 'Sara', role: 'cashier' });
  await connected(page);
  await page.goto('/');
  await gate(page).locator('[data-google]').click();
  await expect(gate(page)).toHaveCount(0, { timeout: 15000 });
  await expect(page.locator('#drugGrid .drug-card')).toHaveCount(1, { timeout: 15000 });
  const moves = db.p3d_moves.length;

  await page.locator('#drugGrid .drug-card:not(.is-out) [data-add]').first().click();
  await page.locator('#checkoutBtn').click();
  const doctor = page.locator('.modal input[name="doctor"]');
  if (await doctor.isVisible().catch(() => false)) { await doctor.fill('Dr Test'); await page.locator('.modal [data-ok]').click(); }
  await expect.poll(() => db.p3d_records.filter((r) => r.kind === 'sale').length, { timeout: 15000 }).toBe(1);
  expect(db.p3d_moves.length).toBeGreaterThan(moves);
  const sale = db.p3d_records.find((r) => r.kind === 'sale');
  expect(sale.data.total).toBeGreaterThan(0);
});

test('UI lane: a cashier is told when a change cannot sync, and return is refused with a message', async ({ page }, info) => {
  const db = info.db;
  const shop = seedPharmacy(db);
  db.invites.push({ shop, email: 'cash@x.iq', name: 'Sara', role: 'cashier' });
  await connected(page);
  await page.goto('/');
  await gate(page).locator('[data-google]').click();
  await expect(gate(page)).toHaveCount(0, { timeout: 15000 });
  await expect(page.locator('#drugGrid .drug-card')).toHaveCount(1, { timeout: 15000 });
  await page.evaluate(async () => (await import('/js/sync.js')).stopSync());
  const price = db.p3d_drugs[0].data.price;

  // A change the server would refuse is dropped, and the cashier is told once.
  await page.evaluate(async () => {
    const s = await import('/js/store.js');
    s.state.drugs[0].price += 500;
    s.emit('drugs'); await s.saved();
  });
  await page.evaluate(async () => (await import('/js/sync.js')).syncNow());
  await expect(page.locator('#toasts .toast').last()).toContainText('was not sent to the shared pharmacy');
  expect(db.p3d_drugs.find((d) => d.id === 'c1').data.price).toBe(price);

  // Return and price screens are closed to a cashier, with a clear reason.
  await page.evaluate(async () => (await import('/js/returns.js')).openReturn({ id: 's1', total: 100 }));
  await expect(page.locator('#toasts .toast').last()).toContainText('Only a pharmacist can return a sale');
  await expect(page.locator('.modal-wrap')).toHaveCount(0);
});

test('UI lane: a cashier scan of an unknown code is refused, while a known code still sells', async ({ page }, info) => {
  const db = info.db;
  const shop = seedPharmacy(db);
  db.invites.push({ shop, email: 'cash@x.iq', name: 'Sara', role: 'cashier' });
  await connected(page);
  await page.goto('/');
  await gate(page).locator('[data-google]').click();
  await expect(gate(page)).toHaveCount(0, { timeout: 15000 });
  await expect(page.locator('#drugGrid .drug-card')).toHaveCount(1, { timeout: 15000 });
  const scan = (code) => page.evaluate((value) => {
    for (const ch of value) window.dispatchEvent(new KeyboardEvent('keydown', { key: ch, bubbles: true, cancelable: true }));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  }, code);

  // An unknown code would mean adding a medicine and receiving stock: not a cashier.
  await scan('2999999999999');
  await expect(page.locator('#toasts .toast').last()).toContainText('A pharmacist has to do this');
  await expect(page.locator('.modal-wrap')).toHaveCount(0);
  expect(await page.evaluate(async () => (await import('/js/store.js')).state.drugs.length)).toBe(1);

  // A known code still sells at the till.
  await scan('6200000000017');
  await expect(page.locator('#cartList .cart-item')).toHaveCount(1);
  await expect(page.locator('#cartList .cart-item')).toContainText('Cloudamol 250mg');
});

test('a cashier can take stock out but not add it, and cannot rewrite a recorded sale', async ({ page }, info) => {
  const db = info.db;
  const shop = seedPharmacy(db);
  db.invites.push({ shop, email: 'cash@x.iq', name: 'Sara', role: 'cashier' });
  await connected(page);
  await page.goto('/');
  await gate(page).locator('[data-google]').click();
  await expect(gate(page)).toHaveCount(0, { timeout: 15000 });
  await expect(page.locator('#drugGrid .drug-card')).toHaveCount(1, { timeout: 15000 });

  const move = (delta, id) => rpc(page, 'p3d_push_moves', { p_moves: [{ shop, id, drug: 'c1', bkey: 'c1|b1', meta: { batch: 'B1', expiry: '2030-01-01' }, delta, device: 'cash-till' }] });
  // Adding stock is a pharmacist's job; taking it out is the sale.
  expect((await move(5, 'm-add')).status).toBe(400);
  expect((await move(-1, 'm-out')).status).toBe(200);
  // A sale is a receipt: the same retry is accepted, a rewrite is not.
  const sale = { id: 's1', total: 100, items: [], at: '2026-12-03T10:00:00.000Z' };
  const pushSale = (data, id = 's1') => rpc(page, 'p3d_push_records', { p_rows: [{ shop, kind: 'sale', id, data, deleted: false, device: 'cash-till' }] });
  expect((await pushSale(sale)).status).toBe(200);
  expect((await pushSale(sale)).status).toBe(200);
  expect((await pushSale({ ...sale, total: 1 })).status).toBe(400);
  expect((await pushSale({ ...sale, id: 's2', total: -5 }, 's2')).status).toBe(400);
  expect(db.p3d_records.find((r) => r.kind === 'sale' && r.id === 's1').data.total).toBe(100);
});

test('an owner may still push medicines, settings and write-offs', async ({ page }, info) => {
  const db = info.db;
  const shop = adminPharmacy(db);
  await connected(page);
  await page.goto('/');
  await signIn(page, 'owner@x.iq', 'owner-pass-1');
  await expect(gate(page)).toHaveCount(0, { timeout: 15000 });
  expect((await rpc(page, 'p3d_push_drugs', { p_rows: [{ shop, id: 'own-1', data: { id: 'own-1', name: 'Owner drug', price: 5, cost: 1, batches: [] }, deleted: false, device: 'owner-till' }] })).status).toBe(200);
  expect((await rpc(page, 'p3d_push_records', { p_rows: [{ shop, kind: 'settings', id: 'shared', data: { shopName: 'Main' }, deleted: false, device: 'owner-till' }] })).status).toBe(200);
  expect((await rpc(page, 'p3d_push_records', { p_rows: [{ shop, kind: 'writeoff', id: 'w-own', data: { id: 'w-own', qty: 1 }, deleted: false, device: 'owner-till' }] })).status).toBe(200);
  expect(db.p3d_drugs.some((d) => d.id === 'own-1')).toBe(true);
});

test('a cashier may record only the two ledger lines a sale makes', async ({ page }, info) => {
  const db = info.db;
  const shop = seedPharmacy(db);
  db.invites.push({ shop, email: 'cash@x.iq', name: 'Sara', role: 'cashier' });
  await connected(page);
  await page.goto('/');
  await gate(page).locator('[data-google]').click();
  await expect(gate(page)).toHaveCount(0, { timeout: 15000 });
  await expect(page.locator('#drugGrid .drug-card')).toHaveCount(1, { timeout: 15000 });
  const line = (id, type, amount) => rpc(page, 'p3d_push_records', { p_rows: [{ shop, kind: 'ledger', id, data: { id, type, amount, customerId: 'cu1' }, deleted: false, device: 'cash-till' }] });
  expect((await line('l-credit', 'credit', 1000)).status).toBe(200);
  expect((await line('l-payment', 'payment', -500)).status).toBe(200);
  for (const [label, type, amount] of [
    ['payout', 'payout', 500], ['refund', 'refund', -500], ['credit negative', 'credit', -1],
    ['payment positive', 'payment', 1], ['unknown type', 'adjust', 1],
  ]) {
    const r = await line('l-' + label.replace(/\s+/g, '-'), type, amount);
    expect(r.status, label).toBe(400);
  }
  expect(db.p3d_records.filter((r) => r.kind === 'ledger').map((r) => r.id).sort()).toEqual(['l-credit', 'l-payment']);
});

test('even an owner cannot store PIN or recovery material as a generic record', async ({ page }, info) => {
  const db = info.db;
  const shop = adminPharmacy(db);
  await connected(page);
  await page.goto('/');
  await signIn(page, 'owner@x.iq', 'owner-pass-1');
  await expect(gate(page)).toHaveCount(0, { timeout: 15000 });
  for (const [label, row] of [
    ['staff', { shop, kind: 'staff', id: 'u-old', data: { id: 'u-old', salt: 'aa', pinHash: 'deadbeef' }, deleted: false, device: 'owner-till' }],
    ['recovery', { shop, kind: 'settings', id: 'shared', data: { shopName: 'Main', recovery: { salt: 'bb', hash: 'cafebabe' } }, deleted: false, device: 'owner-till' }],
    ['drug as record', { shop, kind: 'drug', id: 'd-old', data: { id: 'd-old', name: 'Fake', price: 1 }, deleted: false, device: 'owner-till' }],
  ]) {
    const r = await rpc(page, 'p3d_push_records', { p_rows: [row] });
    expect(r.status, label).toBe(400);
    expect(r.body, label).toMatch(/device|p3d_push_drugs/);
  }
  expect(db.p3d_records.filter((r) => ['staff', 'drug'].includes(r.kind))).toEqual([]);
  expect(db.p3d_records.some((r) => r.kind === 'settings' && r.data.recovery)).toBe(false);
});

test('a role demoted or removed on the server is used on the next start', async ({ page }, info) => {
  const db = info.db;
  seedPharmacy(db);
  await connected(page);
  await page.goto('/');
  await signIn(page, 'owner@x.iq', 'owner-pass-1');
  await expect(gate(page)).toHaveCount(0, { timeout: 15000 });
  await expect(page.locator('#userChip')).toContainText(/owner/i);

  db.members.find((m) => m.user_id === 'u-owner').role = 'cashier';
  await page.reload();
  await expect(page.locator('#userChip')).toContainText(/cashier/i, { timeout: 15000 });
  expect(await page.evaluate(async () => (await import('/js/cloud.js')).myMember().role)).toBe('cashier');

  db.members = db.members.filter((m) => m.user_id !== 'u-owner');
  await page.reload();
  await expect(gate(page)).toBeVisible();
  await expect(gate(page)).toContainText(/not in a pharmacy yet/i);
});

test('role refresh: cached only offline, sign-in on 401, retry on a server error', async ({ page }, info) => {
  const db = info.db;
  const shop = seedPharmacy(db);
  await connected(page);
  await page.goto('/');
  await signIn(page, 'owner@x.iq', 'owner-pass-1');
  await expect(gate(page)).toHaveCount(0, { timeout: 15000 });
  await expect(page.locator('#userChip')).toContainText(/owner/i);

  // Network unreachable: the last known member is all there is.
  db.down = true;
  await page.reload();
  await expect(gate(page)).toHaveCount(0, { timeout: 15000 });
  await expect(page.locator('#userChip')).toContainText(/owner/i);

  // The server answered 401: the cached role is not trusted; sign in again.
  db.down = false;
  db.tokens.clear();
  await page.reload();
  await expect(gate(page)).toBeVisible({ timeout: 15000 });
  await expect(gate(page).locator('[data-form="signin"]')).toBeVisible();
  await expect(gate(page).locator('[data-msg]')).toContainText(/session ended/i);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('pharmacy3d.session') || 'null'))).toBeNull();

  // Sign in again, then make membership lookup fail with a server error.
  await signIn(page, 'owner@x.iq', 'owner-pass-1');
  await expect(gate(page)).toHaveCount(0, { timeout: 15000 });
  db.myShopsError = 500;
  await page.reload();
  await expect(gate(page)).toBeVisible({ timeout: 15000 });
  await expect(gate(page).locator('[data-msg]')).toContainText(/could not check your account/i);
  await expect(gate(page).locator('[data-gate-retry]')).toBeVisible();
  expect(await page.locator('#userChip').textContent()).toBe('');

  // A retry after the server recovers uses the account again.
  db.myShopsError = 0;
  await gate(page).locator('[data-gate-retry]').click();
  await expect(gate(page)).toHaveCount(0, { timeout: 15000 });
  await expect(page.locator('#userChip')).toContainText(/owner/i);

  // The new messages exist in Arabic too.
  const arabic = await page.evaluate(async () => {
    const s = await import('/js/store.js');
    const before = s.state.settings.lang;
    s.state.settings.lang = 'ar';
    const { t } = await import('/js/i18n.js');
    const out = [t('serverBusy'), t('sessionExpired')];
    s.state.settings.lang = before;
    return out;
  });
  expect(arabic[0]).toMatch(/حاول مرة/);
  expect(arabic[1]).toMatch(/انتهت/);
});

// ---------- F-04 / F-16: the owner's project, and a way out of the gate ----------

test('the owner\'s saved Supabase project wins over one built into the app', async ({ page }, info) => {
  const db = info.db;
  adminPharmacy(db);
  // Pretend an older copy still ships a different project in cloud-config.js.
  await page.route('**/js/cloud-config.js', (r) => r.fulfill({ contentType: 'text/javascript', body: "export const CLOUD = { url: 'https://built-in.supabase.co', key: 'sb_publishable_BUILTIN' };" }));
  await connected(page);
  await page.goto('/');
  await signIn(page, 'owner@x.iq', 'owner-pass-1');
  await expect(gate(page)).toHaveCount(0, { timeout: 15000 });
  expect(db.members.find((m) => m.user_id === 'u-owner')?.role).toBe('owner');
  // Nothing was sent to the project baked into the file.
  expect(db.seen.every((r) => r.kind !== 'rest' || !String(r.table).includes('built-in'))).toBe(true);
});

test('a fresh copy opens the offline demo, and the sign-in gate has a way out', async ({ page }) => {
  // No project configured: the till and the demo open without an account.
  await page.goto('/');
  await expect(gate(page)).toHaveCount(0);
  await expect(page.locator('#drugGrid .drug-card').first()).toBeVisible();

  // With a project configured, the gate appears but can be left for this device only.
  await connected(page);
  await page.reload();
  await expect(gate(page)).toBeVisible();
  await gate(page).locator('[data-local]').click();
  await expect(gate(page)).toHaveCount(0, { timeout: 15000 });
  await expect(page.locator('#drugGrid .drug-card').first()).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('pharmacy3d.localOnly'))).toBe('1');
  expect(await page.evaluate(async () => (await import('/js/cloud.js')).accountsOn())).toBe(false);

  // Setting up accounts again clears the offline choice.
  expect(await page.evaluate(async ([url, key]) => {
    const c = await import('/js/cloud.js');
    c.saveCloudConfig({ url, key });
    return c.accountsOn();
  }, [URL_, KEY])).toBe(true);
  expect(await page.evaluate(() => localStorage.getItem('pharmacy3d.localOnly'))).toBeNull();
});

// ---------- F-15: password strength, staff-creation throttle and audit ----------

test('staff passwords need 10 characters with a letter and a number', async ({ page }, info) => {
  const db = info.db;
  adminPharmacy(db);
  await connected(page);
  await page.goto('/');
  await signIn(page, 'owner@x.iq', 'owner-pass-1');
  await expect(gate(page)).toHaveCount(0, { timeout: 15000 });
  await page.locator('#themeBtn').click();
  await page.locator('.modal [data-members]').click();
  const staff = page.locator('.modal-wrap').last();
  const form = staff.locator('[data-add]');
  await form.locator('[name="name"]').fill('New Person');
  await form.locator('[name="email"]').fill('new@x.iq');
  for (const weak of ['short1', 'nodigitshere']) {
    await form.locator('[name="password"]').fill(weak);
    await form.locator('[type="submit"]').click();
    await expect(page.locator('#toasts')).toContainText(/10 characters/);
  }
  await form.locator('[name="password"]').fill('GoodPass123');
  await form.locator('[type="submit"]').click();
  await expect(staff).toContainText('new@x.iq');
  expect(db.users.find((u) => u.email === 'new@x.iq').password).toBe('GoodPass123');
  expect(db.p3d_records.some((r) => r.kind === 'audit' && /new@x\.iq/.test(r.data.detail))).toBe(true);
});

test('staff creation is throttled per pharmacy and leaves an audit trail', async ({ page }, info) => {
  const db = info.db;
  const shop = adminPharmacy(db);
  await connected(page);
  await page.goto('/');
  await signIn(page, 'owner@x.iq', 'owner-pass-1');
  await expect(gate(page)).toHaveCount(0, { timeout: 15000 });
  for (let i = 0; i < 10; i++) {
    const r = await rpc(page, 'p3d_add_staff', { p_shop: shop, p_email: `rate${i}@x.iq`, p_password: 'RatePass123', p_name: `Rate ${i}`, p_role: 'cashier' });
    expect(r.status, `add ${i}`).toBe(200);
  }
  expect(db.p3d_records.filter((r) => r.kind === 'audit').length).toBeGreaterThanOrEqual(10);
  const blocked = await rpc(page, 'p3d_add_staff', { p_shop: shop, p_email: 'rate10@x.iq', p_password: 'RatePass123', p_name: 'Rate 10', p_role: 'cashier' });
  expect(blocked.status).toBe(400);
  expect(blocked.body).toMatch(/too many staff/i);
  expect(db.users.some((u) => u.email === 'rate10@x.iq')).toBe(false);
});

// ---------- F-06: a CSP the app actually works under ----------

test('the app runs under the strict CSP with no violations', async ({ page }) => {
  await page.addInitScript(() => {
    window.__csp = [];
    document.addEventListener('securitypolicyviolation', (e) => window.__csp.push({ directive: e.violatedDirective, blocked: e.blockedURI }));
  });
  await page.goto('/?strict=1');
  await expect(page.locator('#drugGrid .drug-card').first()).toBeVisible();
  // Exercise the main path: theme/settings and a sale.
  await page.locator('#themeBtn').click();
  await page.keyboard.press('Escape');
  await page.locator('#drugGrid .drug-card:not(.is-out) [data-add]').first().click();
  await page.locator('#checkoutBtn').click();
  const doctor = page.locator('.modal input[name="doctor"]');
  if (await doctor.isVisible().catch(() => false)) { await doctor.fill('Dr Test'); await page.locator('.modal [data-ok]').click(); }
  await page.waitForTimeout(800);
  expect(await page.evaluate(() => window.__csp)).toEqual([]);
  const meta = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content');
  expect(meta).toContain("script-src 'self'");
  expect(meta).toContain("connect-src 'self' data: https://*.supabase.co");
  const vercel = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));
  const header = vercel.headers.flatMap((h) => h.headers).find((h) => h.key === 'Content-Security-Policy')?.value || '';
  expect(header).toContain("frame-ancestors 'none'");
  expect(header).toContain("object-src 'none'");
});

// ---------- F-07: a row is applied once, not on every 7-second pull ----------

test('a row from another device is applied once, even when the server returns jsonb key order', async ({ page }, info) => {
  const db = info.db;
  seedPharmacy(db);
  await connected(page);
  await page.goto('/');
  await signIn(page, 'owner@x.iq', 'owner-pass-1');
  await expect(gate(page)).toHaveCount(0, { timeout: 15000 });
  await expect(page.locator('#drugGrid .drug-card')).toHaveCount(1, { timeout: 15000 });
  await page.evaluate(async () => (await import('/js/sync.js')).stopSync());
  await page.evaluate(async () => {
    window.__applies = 0;
    (await import('/js/store.js')).subscribe((type) => { if (type === 'sync') window.__applies++; });
  });
  // A second till adds a field; jsonb returns its keys in a different order.
  const row = db.p3d_drugs.find((d) => d.id === 'c1');
  row.data.note = 'from another device';
  row.device = 'dev-other';
  row.seq = ++db.seq;

  await page.evaluate(async () => (await import('/js/sync.js')).syncNow());
  await expect.poll(() => page.evaluate(() => window.__applies)).toBe(1);
  await page.evaluate(async () => (await import('/js/sync.js')).syncNow());
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => window.__applies)).toBe(1);
  expect(await page.evaluate(async () => (await import('/js/store.js')).state.drugs[0].note)).toBe('from another device');
});

// ---------- the accounts sign-in path also runs under the real strict CSP ----------

test('signing in to Supabase works under the strict CSP with no violations', async ({ page }, info) => {
  adminPharmacy(info.db);
  await connected(page);
  await page.addInitScript(() => {
    window.__csp = [];
    document.addEventListener('securitypolicyviolation', (e) => window.__csp.push({ directive: e.violatedDirective, blocked: e.blockedURI }));
  });
  await page.goto('/?strict=1');
  await signIn(page, 'owner@x.iq', 'owner-pass-1');
  await expect(gate(page)).toHaveCount(0, { timeout: 15000 });
  expect(await page.evaluate(() => window.__csp)).toEqual([]);
});

// ---------- a plain-HTTP LAN has no crypto.subtle: signing in must still work ----------

test('a device without crypto.subtle can still sign in and is not locked out', async ({ page }) => {
  await page.addInitScript(() => {
    try { Object.defineProperty(window.crypto, 'subtle', { configurable: true, value: undefined }); } catch (_) { /* leave it */ }
  });
  await page.goto('/');
  await expect(page.locator('#drugGrid .drug-card').first()).toBeVisible();
  await page.evaluate(async () => {
    // The old one-pass fallback this app used when subtle was unavailable.
    const data = new TextEncoder().encode('aa:1234');
    let h = 0x811c9dc5;
    for (let r = 0; r < 2000; r++) for (const b of data) { h ^= b; h = Math.imul(h, 0x01000193) >>> 0; }
    const s = await import('/js/store.js');
    s.state.staff = [{ id: 'u-ph', name: 'Dr Pharma', role: 'pharmacist', salt: 'aa', pinHash: 'f' + h.toString(16), pinLen: 4 }];
    s.emit('staff'); await s.saved();
    sessionStorage.removeItem('pharmacy3d.user');
    localStorage.removeItem('pharmacy3d.pinTries');
  });
  await page.reload();
  await signInWithPin(page, '1234');
  const rec = await page.evaluate(async () => (await import('/js/store.js')).state.staff[0]);
  expect(rec.kdf).toBeUndefined();
});

// ---------- configuration and migration checks ----------

test('only a Supabase project or a local development server is accepted', async ({ page }) => {
  await page.goto('/');
  const ok = await page.evaluate(async () => {
    const { validUrl } = await import('/js/cloud.js');
    return [validUrl('https://abc.supabase.co'), validUrl('https://evil.example.com'), validUrl('http://127.0.0.1:54321')];
  });
  expect(ok).toEqual([true, false, true]);
});

test('the migration never uses the invalid ALTER FUNCTION comma list', async () => {
  const sql = readFileSync(new URL('../supabase/migrations/20261203_security.sql', import.meta.url), 'utf8');
  for (const line of sql.split('\n')) {
    if (!/^\s*alter\s+function\b/i.test(line)) continue;
    // Commas inside one signature, and in set search_path, are valid; a comma
    // between two signatures is not.
    const head = line.split(/\bset\s+search_path/i)[0].replace(/\([^)]*\)/g, '()');
    expect(head, line).not.toContain(',');
  }
});

test('the down migration keeps pg_temp last and says deleted data cannot come back', async () => {
  const sql = readFileSync(new URL('../supabase/migrations/20261203_security_down.sql', import.meta.url), 'utf8');
  const paths = [...sql.matchAll(/set\s+search_path\s*=\s*([^\n]+)/gi)].map((m) => m[1].split(/\s+as\s+/i)[0].trim());
  expect(paths.length).toBeGreaterThan(0);
  for (const p of paths) expect(p.endsWith('pg_temp')).toBe(true);
  expect(sql).toMatch(/cannot be undone|cannot restore/i);
});
