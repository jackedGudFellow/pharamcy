// Accounts and sync with Supabase, against a stand-in Supabase (fake-supabase.mjs):
// setting up, signing in (e-mail and Google), creating the pharmacy, uploading
// the medicines, staff roles, pharmacist approval, offline, signing out.
import { test, expect } from './fixtures.mjs';
import { fakeSupabase, seedPharmacy, adminPharmacy, URL_, KEY } from './fake-supabase.mjs';

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const jwt = (role) => `eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.${b64({ iss: 'supabase', ref: 'demo-ref', role })}.c2lnbmF0dXJl`;

test.beforeEach(async ({ page }, info) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e.stack || e)));
  info.pageErrors = errors;
  info.db = fakeSupabase(page);
});
test.afterEach(async ({}, info) => { expect(info.pageErrors, 'page errors').toEqual([]); });

// This device already knows the project (as after the setup, or built into the app).
const connected = (page) => page.addInitScript(([url, key]) => {
  if (!sessionStorage.getItem('t-init')) { sessionStorage.setItem('t-init', '1'); localStorage.setItem('pharmacy3d.cloud', JSON.stringify({ url, key })); }
}, [URL_, KEY]);
const gate = (page) => page.locator('#accountGate');
async function signIn(page, email, password) {
  const f = gate(page).locator('[data-form="signin"]');
  await f.locator('[name="email"]').fill(email);
  await f.locator('[name="password"]').fill(password);
  await f.locator('[type="submit"]').click();
}

test('two devices: a linked code reaches the other device and scans there', async ({ browser }) => {
  const ctxA = await browser.newContext();
  const ctxB = await browser.newContext();
  const pageA = await ctxA.newPage();
  const pageB = await ctxB.newPage();
  try {
    const db = fakeSupabase(pageA);
    seedPharmacy(db);
    fakeSupabase(pageB, { db });
    await connected(pageA); await connected(pageB);
    for (const page of [pageA, pageB]) {
      await page.goto('/');
      await signIn(page, 'owner@x.iq', 'owner-pass-1');
      await expect(gate(page)).toHaveCount(0, { timeout: 15000 });
      await expect(page.locator('#drugGrid .drug-card')).toHaveCount(1, { timeout: 15000 });
    }

    // Device A links a second code and syncs it through p3d_push_drugs.
    await pageA.evaluate(async () => {
      const s = await import('/js/store.js');
      s.updateDrug('c1', { barcodes: ['EXTRA-123'] });
      await (await import('/js/sync.js')).syncNow();
    });
    await expect.poll(() => db.p3d_drugs.find((d) => d.id === 'c1')?.data.barcodes).toEqual(['EXTRA-123']);

    // Device B pulls it, finds the medicine by that code, and the till sells it.
    await pageB.evaluate(async () => { await (await import('/js/sync.js')).syncNow(); });
    await expect.poll(() => pageB.evaluate(async () => (await import('/js/store.js')).byBarcode('EXTRA-123')?.id)).toBe('c1');
    await pageB.locator('#posSearch').fill('EXTRA-123');
    await pageB.locator('#posSearch').press('Enter');
    await expect(pageB.locator('#cartList .cart-item[data-id="c1"]')).toHaveCount(1);
  } finally {
    await ctxA.close(); await ctxB.close();
  }
});

test('a drug with no extra codes syncs without a barcodes key or a re-apply loop', async ({ page }, info) => {
  const db = info.db;
  seedPharmacy(db);
  await connected(page);
  await page.goto('/');
  await signIn(page, 'owner@x.iq', 'owner-pass-1');
  await expect(gate(page)).toHaveCount(0, { timeout: 15000 });
  await page.evaluate(async () => (await import('/js/sync.js')).stopSync());
  // The local row has no barcodes key. An older device wrote an empty list to
  // the server, which must hash the same and not be applied again (F10 + F-07).
  await page.evaluate(async () => {
    const s = await import('/js/store.js');
    delete s.getDrug('c1').barcodes;
    window.__applies = 0;
    s.subscribe((type) => { if (type === 'sync') window.__applies++; });
  });
  const row = db.p3d_drugs.find((d) => d.id === 'c1');
  row.data.barcodes = [];
  row.device = 'dev-old';
  row.seq = ++db.seq;
  await page.evaluate(async () => (await import('/js/sync.js')).syncNow());
  await page.evaluate(async () => (await import('/js/sync.js')).syncNow());
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => window.__applies)).toBe(0);

  // A new drug saved with an empty list is stored without the key at all.
  await page.evaluate(async () => {
    const s = await import('/js/store.js');
    s.addDrug({ id: 'c-nocodes', name: 'No extra codes', barcode: '4006381333931', price: 1000, cost: 600, qty: 1, batches: [], barcodes: [] });
  });
  await page.evaluate(async () => (await import('/js/sync.js')).syncNow());
  await expect.poll(() => db.p3d_drugs.find((d) => d.id === 'c-nocodes')).toBeTruthy();
  const pushed = db.p3d_drugs.find((d) => d.id === 'c-nocodes');
  expect(pushed.data).not.toHaveProperty('barcodes');
});

test('owner (made by admin.sql): set up, sign in, the device\'s medicines go to the database, staff added', async ({ page }, info) => {
  const db = info.db;
  const shop = adminPharmacy(db);
  await page.goto('/');
  await expect(page.locator('#drugGrid .drug-card').first()).toBeVisible();
  const localDrugs = await page.evaluate(async () => (await import('/js/store.js')).state.drugs.length);
  // Settings → Accounts & sync → first device.
  await page.locator('#themeBtn').click();
  await page.locator('.modal [data-sync-setup]').click();
  const dlg = page.locator('.modal-wrap').last();
  await dlg.locator('[data-path="first"]').click();
  await expect(dlg.locator('.sql-box pre')).toContainText('create table if not exists p3d_drugs');
  await dlg.locator('[data-url]').fill(URL_);
  await dlg.locator('[data-key]').fill(KEY);
  await dlg.locator('[data-go]').click();
  // The sign-in screen, with Google turned on in the project.
  await expect(gate(page)).toBeVisible();
  await expect(gate(page).locator('[data-google]')).toBeVisible();
  await signIn(page, 'owner@x.iq', 'wrong');
  await expect(gate(page).locator('[data-msg]')).toContainText(/wrong/i);
  await signIn(page, 'owner@x.iq', 'owner-pass-1');
  // The owner's pharmacy is empty in the cloud and this device was never synced: its list goes up.
  await expect(gate(page)).toHaveCount(0, { timeout: 15000 });
  await expect(page.locator('#userChip')).toContainText('Ali Owner');
  await expect(page.locator('#userChip')).toContainText('Owner');
  // Every medicine on this device is now a row in p3d_drugs, with its stock as moves.
  await expect.poll(() => db.p3d_drugs.length).toBe(localDrugs);
  expect(db.p3d_drugs[0].data.name).toBeTruthy();
  expect(db.p3d_moves.length).toBeGreaterThan(0);
  // The demo's made-up sales and customers are not uploaded.
  expect(db.p3d_records.filter((r) => ['sale', 'customer'].includes(r.kind))).toEqual([]);
  // Every request used the publishable key; database calls carried the person's own token.
  for (const r of db.seen) expect(r.apikey).toBe(KEY);
  // (Only the setup's check that the tables exist goes out before anyone signs in.)
  for (const r of db.seen.filter((x) => x.kind === 'rest' && x.table !== 'p3d_shops')) expect(r.auth).toMatch(/^Bearer at-u-owner-/);
  expect(db.seen.filter((x) => x.table === 'p3d_shops').every((x) => x.auth === undefined)).toBe(true);

  // A sale on this till reaches the database.
  const before = db.p3d_moves.length;
  await page.locator('#drugGrid .drug-card:not(.is-out) [data-add]').first().click();
  await page.locator('#checkoutBtn').click();
  const doctor = page.locator('.modal input[name="doctor"]');
  if (await doctor.isVisible().catch(() => false)) { await doctor.fill('Dr Test'); await page.locator('.modal [data-ok]').click(); }
  await expect.poll(() => db.p3d_records.filter((r) => r.kind === 'sale').length, { timeout: 15000 }).toBe(1);
  expect(db.p3d_moves.length).toBeGreaterThan(before);

  // The owner adds a cashier by e-mail.
  await page.locator('.modal-wrap [data-close]').first().click(); // the receipt
  await expect(page.locator('.modal-wrap')).toHaveCount(0);
  await page.locator('#themeBtn').click();
  await page.locator('.modal [data-members]').click();
  const staff = page.locator('.modal-wrap').last();
  await staff.locator('[data-add] [name="name"]').fill('Sara');
  await staff.locator('[data-add] [name="email"]').fill('Cash@X.iq');
  await staff.locator('[data-add] [type="submit"]').click();
  await expect(staff).toContainText('cash@x.iq');
  expect(db.invites).toEqual([expect.objectContaining({ email: 'cash@x.iq', role: 'cashier', name: 'Sara' })]);
  // …and makes a ready account for a pharmacist, with a password.
  await staff.locator('[data-add] [name="name"]').fill('Huda');
  await staff.locator('[data-add] [name="email"]').fill('huda@x.iq');
  await staff.locator('[data-add] [name="role"]').selectOption('pharmacist');
  await staff.locator('[data-add] [name="password"]').fill('short');
  await staff.locator('[data-add] [type="submit"]').click();
  await expect(page.locator('#toasts')).toContainText(/10 characters/);
  await staff.locator('[data-add] [name="password"]').fill('huda-pass-1');
  await staff.locator('[data-add] [type="submit"]').click();
  await expect(staff).toContainText('huda@x.iq');
  expect(db.members.find((m) => m.email === 'huda@x.iq')).toEqual(expect.objectContaining({ shop, role: 'pharmacist', name: 'Huda' }));
  // The owner can give that account a new password.
  await staff.locator('.list-row', { hasText: 'huda@x.iq' }).locator('[data-pw]').click();
  const pwd = page.locator('.modal-wrap').last();
  await pwd.locator('input').fill('huda-pass-2');
  await pwd.locator('[data-ok]').click();
  await expect.poll(() => db.users.find((u) => u.email === 'huda@x.iq').password).toBe('huda-pass-2');
  await expect(async () => { // close the open windows one by one
    if (await page.locator('.modal-wrap').count()) await page.keyboard.press('Escape');
    await expect(page.locator('.modal-wrap')).toHaveCount(0, { timeout: 500 });
  }).toPass();

  // Huda signs in on this till: same pharmacy, the data is already here.
  await page.locator('#userChip').click();
  await page.locator('.modal-wrap').last().locator('[data-ok]').click();
  await signIn(page, 'huda@x.iq', 'huda-pass-2');
  await expect(gate(page)).toHaveCount(0, { timeout: 15000 });
  await expect(page.locator('#userChip')).toContainText('Huda');
  await expect(page.locator('#drugGrid .drug-card')).toHaveCount(localDrugs);
});

test('a new account that starts its own pharmacy starts empty, even on a till used by another pharmacy', async ({ page }, info) => {
  const db = info.db;
  const mine = adminPharmacy(db);
  await connected(page);
  await page.goto('/');
  // The owner uses this computer first: its medicines go to the owner's pharmacy.
  await signIn(page, 'owner@x.iq', 'owner-pass-1');
  await expect(gate(page)).toHaveCount(0, { timeout: 15000 });
  await expect.poll(() => db.p3d_drugs.length).toBeGreaterThan(10);
  const ownerRows = db.p3d_drugs.length;
  await page.locator('#userChip').click();
  await page.locator('.modal-wrap').last().locator('[data-ok]').click();
  // Someone else signs in on the same computer and starts a new pharmacy.
  await signIn(page, 'cash@x.iq', 'cash-pass-1');
  await gate(page).locator('[data-form="shop"] [name="name"]').fill('New Pharmacy');
  await gate(page).locator('[data-form="shop"] [type="submit"]').click();
  await expect(gate(page)).toHaveCount(0, { timeout: 15000 });
  await expect(page.locator('#userChip')).toContainText(/owner/i);
  // Nothing of the owner's pharmacy: no medicines here, and none copied into the new pharmacy.
  expect(await page.evaluate(async () => (await import('/js/store.js')).state.drugs.length)).toBe(0);
  expect(await page.evaluate(async () => (await import('/js/store.js')).state.sales.length)).toBe(0);
  const newShop = db.shops.find((s) => s.name === 'New Pharmacy').id;
  expect(newShop).not.toBe(mine);
  expect(db.p3d_drugs.filter((r) => r.shop === newShop)).toEqual([]);
  expect(db.p3d_moves.filter((r) => r.shop === newShop)).toEqual([]);
  expect(db.p3d_drugs.length).toBe(ownerRows);
  // The new pharmacy's name is on the till.
  expect(await page.evaluate(async () => (await import('/js/store.js')).state.settings.shopName)).toBe('New Pharmacy');
});

test('cashier: Google sign-in joins the pharmacy, takes its medicines, needs a pharmacist to approve', async ({ page }, info) => {
  const db = info.db;
  const shop = seedPharmacy(db);
  db.invites.push({ shop, email: 'cash@x.iq', name: 'Sara', role: 'cashier' });
  await connected(page);
  await page.goto('/');
  await expect(gate(page)).toBeVisible();
  await gate(page).locator('[data-google]').click(); // → Google → back with the session
  await expect(gate(page)).toHaveCount(0, { timeout: 15000 });
  await expect(page.locator('#userChip')).toContainText('Sara');
  await expect(page.locator('#userChip')).toContainText(/cashier/i);
  expect(db.members.find((m) => m.user_id === 'u-cash')?.role).toBe('cashier');
  // This device now has the pharmacy's medicines (with stock from the moves), not the demo list.
  await expect(page.locator('#drugGrid .drug-card')).toHaveCount(1, { timeout: 15000 });
  await expect(page.locator('#drugGrid')).toContainText('Cloudamol');
  expect(await page.evaluate(async () => (await import('/js/store.js')).state.drugs[0].qty)).toBe(30);

  // A pharmacist approves with their e-mail and password; the cashier stays signed in.
  const approval = page.evaluate(async () => (await import('/js/staff.js')).requirePharmacist('reasonReset'));
  const dlg = page.locator('.modal-wrap').last();
  await dlg.locator('[name="email"]').fill('cash@x.iq');
  await dlg.locator('[name="password"]').fill('cash-pass-1');
  await dlg.locator('[data-ok]').click();
  await expect(dlg.locator('[data-msg]')).toContainText(/not a pharmacist/i);
  await dlg.locator('[name="email"]').fill('owner@x.iq');
  await dlg.locator('[name="password"]').fill('owner-pass-1');
  await dlg.locator('[data-ok]').click();
  expect(await approval).toEqual(expect.objectContaining({ name: 'Ali Owner', role: 'pharmacist' }));
  await expect(page.locator('#userChip')).toContainText('Sara');

  // Offline (Supabase unreachable): the till still opens, signed in, with its data.
  db.down = true;
  await page.reload();
  await expect(page.locator('#drugGrid')).toContainText('Cloudamol');
  await expect(gate(page)).toHaveCount(0);
  await expect(page.locator('#userChip')).toContainText('Sara');
  db.down = false;

  // Signing out goes back to the sign-in screen.
  await page.locator('#userChip').click();
  await page.locator('.modal-wrap').last().locator('[data-ok]').click();
  await expect(gate(page)).toBeVisible();
});

test('someone not added by the owner waits, and sees nothing', async ({ page }, info) => {
  seedPharmacy(info.db);
  await connected(page);
  await page.goto('/');
  await signIn(page, 'cash@x.iq', 'cash-pass-1');
  await expect(gate(page)).toContainText('cash@x.iq');
  await expect(gate(page).locator('[data-form="shop"]')).toBeVisible(); // could only start their own pharmacy
  expect(info.db.members.filter((m) => m.user_id === 'u-cash')).toEqual([]);
  // If they do, it starts empty: the demo medicines on this new browser are not uploaded.
  await gate(page).locator('[data-form="shop"] [name="name"]').fill('Corner Pharmacy');
  await gate(page).locator('[data-form="shop"] [type="submit"]').click();
  await expect(gate(page)).toHaveCount(0, { timeout: 15000 });
  await expect(page.locator('#drugGrid .drug-card')).toHaveCount(0);
  expect(info.db.p3d_drugs.filter((r) => r.shop !== 'ph-' + 'a'.repeat(24))).toEqual([]);
  await expect(page.locator('#resetBtn')).toBeHidden(); // no "load the demo" into a real pharmacy
});

test('Supabase\'s e-mail limit is explained, not shown as a raw error', async ({ page }, info) => {
  info.db.emailLimit = true;
  await connected(page);
  await page.goto('/');
  await gate(page).locator('[data-go="signup"]').click();
  const f = gate(page).locator('[data-form="signup"]');
  await f.locator('[name="name"]').fill('New Person');
  await f.locator('[name="email"]').fill('new@x.iq');
  await f.locator('[name="password"]').fill('new-pass-123');
  await f.locator('[type="submit"]').click();
  await expect(gate(page).locator('[data-msg]')).toContainText(/e-mails this hour/);
});

test('a legacy anon key still goes in both headers', async ({ page }) => {
  await page.goto('/');
  const r = await page.evaluate(async (k) => (await import('/js/cloud.js')).authHeaders(k), jwt('anon'));
  expect(r.apikey).toBe(jwt('anon'));
  expect(r.Authorization).toBe(`Bearer ${jwt('anon')}`);
  const p = await page.evaluate(async () => (await import('/js/cloud.js')).authHeaders('sb_publishable_x'));
  expect(p).toEqual({ apikey: 'sb_publishable_x' });
});

for (const [label, key] of [['sb_secret_ key', 'sb_secret_ABCDEF123456'], ['legacy service_role key', jwt('service_role')]]) {
  test(`a ${label} is refused`, async ({ page }, info) => {
    await page.goto('/');
    await page.locator('#themeBtn').click();
    await page.locator('.modal [data-sync-setup]').click();
    const dlg = page.locator('.modal-wrap').last();
    await dlg.locator('[data-path="first"]').click();
    await dlg.locator('[data-url]').fill(URL_);
    await dlg.locator('[data-key]').fill(key);
    await dlg.locator('[data-go]').click();
    await expect(dlg.locator('[data-result]')).toContainText('secret key');
    expect(info.db.seen).toEqual([]); // nothing was sent to Supabase
  });
}

test('the SQL file matches the SQL shown in the app', async ({ page }) => {
  const { readFileSync, existsSync } = await import('fs');
  const { join } = await import('path');
  // process.cwd() is this worktree's tests folder; import.meta.url can be
  // served from Playwright's cache for an identical spec in another worktree.
  const root = existsSync(join(process.cwd(), 'supabase', 'schema.sql')) ? process.cwd() : join(process.cwd(), '..');
  await page.goto('/');
  const inApp = await page.evaluate(async () => (await import('/js/cloud-sql.js')).SETUP_SQL);
  expect(readFileSync(join(root, 'supabase', 'schema.sql'), 'utf8')).toBe(inApp);
});

test('the project built into the app uses a public key, never a secret one', async () => {
  const { CLOUD } = await import('../js/cloud-config.js');
  const { isSecretKey } = await import('../js/cloud.js').catch(() => ({ isSecretKey: (k) => /^sb_secret_/.test(k) }));
  if (!CLOUD.key) return;
  expect(CLOUD.url).toMatch(/^https:\/\/[a-z0-9]+\.supabase\.co$/);
  expect(CLOUD.key).toMatch(/^sb_publishable_/);
  expect(isSecretKey(CLOUD.key)).toBe(false);
});
