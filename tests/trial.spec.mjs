// UI lane for operator-issued seven-day trials (7lmiq.md section 7, feature 5).
// The same expiry, code and renewal rules against real PostgreSQL are in
// tests/db/verify.mjs.
import { test, expect } from './fixtures.mjs';
import { fakeSupabase, seedTrial, seedTrialCode, URL_, KEY } from './fake-supabase.mjs';

test.beforeEach(async ({ page }, info) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e.stack || e)));
  info.pageErrors = errors;
  info.db = fakeSupabase(page, { jsonbOrder: true });
});
test.afterEach(async ({}, info) => { expect(info.pageErrors, 'page errors').toEqual([]); });

const gate = (page) => page.locator('#accountGate');
const connected = (page) => page.addInitScript(([url, key]) => {
  localStorage.setItem('pharmacy3d.cloud', JSON.stringify({ url, key }));
}, [URL_, KEY]);

async function signIn(page) {
  const f = gate(page).locator('[data-form="signin"]');
  await f.locator('[name="email"]').fill('owner@x.iq');
  await f.locator('[name="password"]').fill('owner-pass-1');
  await f.locator('[type="submit"]').click();
}

async function redeem(page, code) {
  await gate(page).locator('[data-trial-open]').click();
  const f = gate(page).locator('[data-form="trial"]');
  await expect(f).toBeVisible();
  await f.locator('[name="code"]').fill(code);
  await f.locator('[type="submit"]').click();
}

test('a trial code creates the trial, and the open trial button is gone', async ({ page }, info) => {
  const code = seedTrialCode(info.db, { email: 'owner@x.iq', shopName: 'Demo Trial' });
  await connected(page);
  await page.goto('/');
  await signIn(page);

  // Self-service is gone: the only trial door is a code.
  await expect(gate(page).locator('[data-trial]')).toHaveCount(0);
  await expect(gate(page).locator('[data-trial-open]')).toBeVisible();
  await expect(gate(page).locator('[data-form="trial"]')).toBeHidden();
  await redeem(page, code);

  await expect(gate(page)).toHaveCount(0, { timeout: 20000 });
  const bar = page.locator('#trialBar');
  await expect(bar).toBeVisible();
  await expect(bar).toContainText('Demo Trial');
  await expect(bar).toContainText('7 days left');

  expect(info.db.trials).toHaveLength(1);
  expect(info.db.trialUses).toHaveLength(1);
  expect(info.db.trialCodes[0].used_at).toBeTruthy();
  const member = await page.evaluate(() => JSON.parse(localStorage.getItem('pharmacy3d.member')));
  expect(member.role).toBe('owner');
  expect(member.trialExpired).toBe(false);
  expect(Date.parse(member.trialEndsAt)).toBeGreaterThan(Date.now());
  const trialDrug = info.db.p3d_drugs.find((d) => d.shop === member.shop);
  expect(trialDrug?.data?.name).toContain('Trial Panadol');
});

test('a code bound to another e-mail is refused', async ({ page }, info) => {
  const code = seedTrialCode(info.db, { email: 'cash@x.iq' });
  await connected(page);
  await page.goto('/');
  await signIn(page);
  await redeem(page, code);

  await expect(gate(page)).toContainText('another e-mail');
  expect(info.db.trials).toEqual([]);
  expect(info.db.trialUses).toEqual([]);
});

test('an expired code is refused', async ({ page }, info) => {
  const code = seedTrialCode(info.db, { email: 'owner@x.iq', expired: true });
  await connected(page);
  await page.goto('/');
  await signIn(page);
  await redeem(page, code);

  await expect(gate(page)).toContainText('has expired');
  expect(info.db.trials).toEqual([]);
});

test('an account that used a trial cannot redeem a second code', async ({ page }, info) => {
  const first = seedTrialCode(info.db, { email: 'owner@x.iq' });
  const second = seedTrialCode(info.db, { email: 'owner@x.iq' });
  await connected(page);
  await page.goto('/');
  await signIn(page);
  await redeem(page, first);
  await expect(gate(page)).toHaveCount(0, { timeout: 20000 });

  // A second code issued by mistake is still refused by the permanent record.
  const r = await page.evaluate(async ({ url, key, code }) => {
    const s = JSON.parse(localStorage.getItem('pharmacy3d.session'));
    const res = await fetch(`${url}/rest/v1/rpc/p3d_redeem_trial`, {
      method: 'POST', headers: { apikey: key, Authorization: `Bearer ${s.access_token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ p_code: code }),
    });
    return { status: res.status, body: await res.text() };
  }, { url: URL_, key: KEY, code: second });
  expect(r.status).toBe(400);
  expect(r.body).toContain('already used its trial');
  expect(info.db.trials).toHaveLength(1);
  expect(info.db.trialUses).toHaveLength(1);
  expect(info.db.trialCodes.find((c) => c.code === second).used_at).toBeNull();
});

test('an expired trial opens the export screen instead of the till', async ({ page }, info) => {
  const shop = seedTrial(info.db, { expired: true });
  await connected(page);
  await page.goto('/');
  await signIn(page);

  await expect(gate(page)).toBeVisible();
  await expect(gate(page)).toContainText('Your trial has ended');
  await expect(gate(page)).toContainText('Export data');

  const [downloaded] = await Promise.all([
    page.waitForEvent('download'),
    gate(page).locator('[data-trial-export]').click(),
  ]);
  expect(downloaded.suggestedFilename()).toMatch(/^pharmacy-trial-\d{4}-\d{2}-\d{2}\.json$/);
  await expect(gate(page)).toContainText('A copy was downloaded');

  const fetched = info.db.seen.filter((x) => x.kind === 'rest' && x.table === 'p3d_drugs');
  expect(fetched).toEqual([]);
  expect(info.db.shops.some((s) => s.id === shop)).toBe(true);
});

test('a converted trial opens the till, not the lock screen', async ({ page }, info) => {
  seedTrial(info.db, { status: 'converted' });
  await connected(page);
  await page.goto('/');
  await signIn(page);

  await expect(gate(page)).toHaveCount(0, { timeout: 20000 });
  await expect(page.locator('#userChip')).toBeVisible();
  await expect(page.locator('#trialBar')).toBeHidden();
  const member = await page.evaluate(() => JSON.parse(localStorage.getItem('pharmacy3d.member')));
  expect(member.trialStatus).toBe('converted');
  expect(member.trialEndsAt).toBeNull();
  expect(member.trialExpired).toBe(false);
});

test('a code needs a confirmed e-mail', async ({ page }, info) => {
  info.db.users.find((u) => u.id === 'u-owner').confirmed = false;
  const code = seedTrialCode(info.db, { email: 'owner@x.iq' });
  await connected(page);
  await page.goto('/');
  await signIn(page);
  await redeem(page, code);

  await expect(gate(page)).toContainText(/confirm your e-mail/i);
  expect(info.db.trials).toEqual([]);
});

test('a trial quota refusal is shown in Arabic, not raw English', async ({ page }, info) => {
  const code = seedTrialCode(info.db, { email: 'owner@x.iq' });
  await connected(page);
  await page.goto('/');
  await signIn(page);
  await redeem(page, code);
  await expect(gate(page)).toHaveCount(0, { timeout: 20000 });
  const shop = await page.evaluate(() => JSON.parse(localStorage.getItem('pharmacy3d.member')).shop);

  // The demo has t1. Fill the shop to 200, then push one more from this device.
  for (let i = 0; i < 199; i++) info.db.p3d_drugs.push({ shop, id: 'q' + i, seq: ++info.db.seq, device: 'seed', deleted: false, data: { id: 'q' + i, name: 'Q' + i } });
  await page.evaluate(async () => {
    const s = await import('/js/store.js');
    const d = { id: 'quota-extra', name: 'Quota Extra', price: 1000, cost: 500, form: 'box', color: '#0f766e', batches: [{ id: 'b1', batch: 'B1', expiry: '2030-01-01', qty: 1 }], minStock: 5, rx: false, fridge: false };
    s.normalize(d); s.state.drugs.push(d); s.emit('drugs'); await s.saved();
  });
  await expect.poll(() => page.evaluate(async () => (await import('/js/sync.js')).syncStatus().error), { timeout: 20000 }).toContain('trial limit');

  await page.evaluate(async () => { const s = await import('/js/store.js'); s.setSetting('lang', 'ar'); });
  await page.locator('#themeBtn').click();
  await expect(page.locator('.sync-state small')).toContainText('وصلت التجربة حدها');
});
