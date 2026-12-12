// Trial and licence links (js/licence.js, make-trial.html). The test serves its
// own public key in place of licence-config.js and signs links with the
// matching private key, made fresh for each run. On localhost links are only
// checked when 'pharmacy3d.licenceForce' is set, as here.
import { test, expect } from './fixtures.mjs';
import { webcrypto as crypto } from 'node:crypto';

const DAY = 864e5;
const b64url = (buf) => Buffer.from(buf).toString('base64url');
let keys;
test.beforeAll(async () => {
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const priv = await crypto.subtle.exportKey('jwk', kp.privateKey);
  keys = { priv: { kid: 'test-1', ...priv }, pub: { kid: 'test-1', kty: 'EC', crv: 'P-256', x: priv.x, y: priv.y }, key: kp.privateKey };
});
async function token(over = {}) {
  const now = Date.now();
  const p = { v: 1, k: 'trial', exp: now + 7 * DAY, iat: now, name: 'Test Pharmacy', contact: 'WhatsApp 0770 000 0000', id: 'abc', kid: 'test-1', ...over };
  const body = b64url(JSON.stringify(p));
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.key, new TextEncoder().encode(body));
  return `${body}.${b64url(sig)}`;
}
// A browser where links are checked, with the test key trusted.
async function enforce(page, { legacyData = false } = {}) {
  await page.route('**/js/licence-config.js', (route) => route.fulfill({
    contentType: 'text/javascript',
    body: `export const LICENCE_KEYS = [${JSON.stringify(keys.pub)}];\nexport const LICENCE_REQUIRED = true;\n`,
  }));
  await page.addInitScript(() => { localStorage.setItem('pharmacy3d.licenceForce', '1'); });
}
const lock = (page) => page.locator('#licenceGate');
const till = (page) => expect(page.locator('#drugGrid .drug-card').first()).toBeVisible({ timeout: 15000 });

test('a new browser without a link is locked, and saving the demo does not unlock it', async ({ page }) => {
  await enforce(page);
  await page.goto('/');
  await expect(lock(page)).toContainText('A trial link is needed');
  await page.evaluate(async () => { const s = await import('/js/store.js'); s.emit('settings'); await s.saved(); });
  await page.reload();
  await expect(lock(page)).toContainText('A trial link is needed');
});

test('a trial link opens the till, shows the days left, and keeps working without the link', async ({ page }) => {
  await enforce(page);
  await page.goto('/?key=' + await token());
  await till(page);
  await expect(lock(page)).toHaveCount(0);
  expect(page.url()).not.toContain('key=');
  await expect(page.locator('#trialBar')).toBeVisible();
  await expect(page.locator('#trialBar')).toContainText('Free trial');
  await expect(page.locator('#trialBar')).toContainText('7 days left');
  await expect(page.locator('#trialBar')).toContainText('0770 000 0000');
  await page.goto('/');
  await till(page);
  await expect(lock(page)).toHaveCount(0);
});

test('an ended trial locks with an export of the data and the contact', async ({ page }) => {
  await enforce(page);
  await page.goto('/?key=' + await token({ exp: Date.now() - 60e3, iat: Date.now() - 7 * DAY }));
  await expect(lock(page)).toContainText('Your free trial has ended');
  await expect(lock(page)).toContainText('0770 000 0000');
  const dl = page.waitForEvent('download');
  await lock(page).locator('[data-lic-export]').click();
  expect((await dl).suggestedFilename()).toMatch(/^pharmacy-trial-.*\.json$/);
});

test('an edited or foreign link is refused', async ({ page }) => {
  await enforce(page);
  const good = await token();
  const [body, sig] = good.split('.');
  const p = JSON.parse(Buffer.from(body, 'base64url').toString());
  const stretched = `${b64url(JSON.stringify({ ...p, exp: p.exp + 365 * DAY }))}.${sig}`;
  await page.goto('/?key=' + stretched);
  await expect(lock(page)).toContainText('A trial link is needed');
  await expect(lock(page)).toContainText('not valid');
  await page.goto('/?key=' + (await token({ kid: 'someone-else' })));
  await expect(lock(page)).toContainText('A trial link is needed');
});

test('turning the clock back does not bring an ended trial back', async ({ page }) => {
  await enforce(page);
  // This browser has already seen a time past the link's end.
  const t = await token({ exp: Date.now() + DAY });
  await page.addInitScript((later) => { if (!localStorage.getItem('pharmacy3d.licenceSeen')) localStorage.setItem('pharmacy3d.licenceSeen', String(later)); }, Date.now() + 3 * DAY);
  await page.goto('/?key=' + t);
  await expect(lock(page)).toContainText('Your free trial has ended');
});

test('a browser that already used the app keeps working with no link', async ({ page }) => {
  // First start: the app as before (no links), saving its data.
  await page.goto('/');
  await till(page);
  await page.evaluate(async () => { const s = await import('/js/store.js'); s.emit('settings'); await s.saved(); localStorage.removeItem('pharmacy3d.licence'); });
  await enforce(page);
  await page.reload();
  await till(page);
  await expect(lock(page)).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('pharmacy3d.licence'))).toBe('legacy');
});

test('a trial that runs out while the till is open locks within a minute', async ({ page }) => {
  await enforce(page);
  await page.clock.install();
  await page.goto('/?key=' + await token({ exp: Date.now() + 90e3 }));
  await till(page);
  await expect(lock(page)).toHaveCount(0);
  await page.clock.fastForward('03:00');
  await expect(lock(page)).toContainText('Your free trial has ended');
});

test('make-trial.html signs a link with the loaded key, and that link opens the till', async ({ page }) => {
  await enforce(page);
  await page.goto('/make-trial.html');
  await page.locator('#keyFile').setInputFiles({ name: 'key.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(keys.priv)) });
  await expect(page.locator('#keyState')).toContainText('loaded');
  await page.locator('#name').fill('Al-Noor Pharmacy');
  await page.locator('#contact').fill('Call 0780 111 2222');
  await page.locator('#make').click();
  const link = await page.locator('#link').inputValue();
  expect(link).toContain('?key=');
  await expect(page.locator('#outInfo')).toContainText('Al-Noor Pharmacy');
  await expect(page.locator('#history tbody')).toContainText('Al-Noor Pharmacy');
  // A key whose public half the app does not trust is refused.
  await page.locator('#keyFile').setInputFiles({ name: 'k.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ ...keys.priv, kid: 'other' })) });
  await expect(page.locator('#keyState')).toContainText('does not belong');

  await page.goto(new URL(link).pathname + new URL(link).search);
  await till(page);
  await expect(page.locator('#trialBar')).toContainText('0780 111 2222');
});
