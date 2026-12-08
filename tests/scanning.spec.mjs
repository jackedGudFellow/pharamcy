// Feature 2 (7lmiq.md section 7): a USB/Bluetooth reader works on every screen,
// an unknown code opens a one-step quick add, a drug can hold more than one
// code, and camera scanning falls back to ZXing when BarcodeDetector cannot
// read a format (F-09).
import { test, expect } from './fixtures.mjs';

test.beforeEach(async ({ page }, info) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e.stack || e)));
  page.on('console', (m) => { if (m.type() === 'error') { const l = m.location(); errors.push(`${m.text()}  (${(l.url || '').split('/').pop()}:${l.lineNumber})`); } });
  info.errors = errors;
});
test.afterEach(async ({}, info) => { expect(info.errors, 'console errors').toEqual([]); });

async function openTill(page) {
  await page.goto('/');
  await expect(page.locator('#drugGrid .drug-card').first()).toBeVisible();
}
const S = (page, fn, arg) => page.evaluate(async ([src, a]) => { const s = await import('/js/store.js'); return (0, eval)(src)(s, a); }, [fn.toString(), arg]);

// A reader types the whole code in a burst and ends with Enter. Dispatching the
// keydowns together is the same timing a wedge reader produces on the page.
async function sendScan(page, text) {
  await page.evaluate((value) => {
    // A real event carries the time the key arrived, not the time this loop
    // runs. Give synthetic keys the same fast cadence so a busy test worker
    // cannot make a reader look like a person.
    const t0 = performance.now();
    let at = 0;
    const fire = (key, extra = {}) => {
      const ev = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...extra });
      Object.defineProperty(ev, 'timeStamp', { value: t0 + at });
      at += 4;
      window.dispatchEvent(ev);
    };
    for (const ch of value) {
      if (ch === '\x1D') fire(']', { ctrlKey: true }); // GS1 group separator, Ctrl+] on a wedge reader
      else fire(ch);
    }
    fire('Enter');
  }, text);
}

// The same burst into a focused field: keydown, then the character the browser
// would insert, then input. Used where the code must land in a text field so
// the test can prove it is removed again.
async function burstInto(page, selector, text) {
  await page.evaluate(([sel, value]) => {
    const el = document.querySelector(sel);
    el.focus();
    const t0 = performance.now();
    let at = 0;
    const fire = (key) => {
      const ev = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
      Object.defineProperty(ev, 'timeStamp', { value: t0 + at });
      at += 4;
      el.dispatchEvent(ev);
    };
    for (const ch of value) {
      fire(ch);
      el.value += ch;
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }
    fire('Enter');
  }, [selector, text]);
}

// Keys with real gaps, so the timing rule sees what a wedge, a Bluetooth
// reader or a person would produce. Busy waiting (instead of setTimeout) keeps
// the gaps exact and lets timer-based pause detection run after the burst.
async function timedBurst(page, selector, text, delay, { enter = true } = {}) {
  await page.evaluate(([sel, value, ms, sendEnter]) => {
    const el = document.querySelector(sel);
    el.focus();
    const t0 = performance.now();
    let at = 0;
    const wait = (n) => { const start = performance.now(); while (performance.now() - start < n) { /* exact gap */ } };
    [...value].forEach((ch, i) => {
      const gap = ms.length > 1 ? ms[i - 1] : ms[0];
      if (i && gap) { wait(gap); at += gap; }
      // The event time is the intended cadence; the wait only lets the page's
      // own timers run as they would between real keys.
      const ev = new KeyboardEvent('keydown', { key: ch, bubbles: true, cancelable: true });
      Object.defineProperty(ev, 'timeStamp', { value: t0 + at });
      el.dispatchEvent(ev);
      el.value += ch;
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    if (sendEnter) {
      const ev = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
      Object.defineProperty(ev, 'timeStamp', { value: t0 + at + 4 });
      el.dispatchEvent(ev);
    }
  }, [selector, text, delay, enter]);
}

test('a reader adds the drug at the till even when a text field has focus', async ({ page }) => {
  await openTill(page);
  const drug = await S(page, (s) => {
    const d = s.state.drugs.find((x) => /^\d{6,}$/.test(x.barcode || '') && x.price > 0 && s.sellable(x) > 0);
    return { id: d.id, name: d.name, code: d.barcode };
  });

  await burstInto(page, '#paidInput', drug.code);

  await expect(page.locator('#cartList .cart-item')).toHaveCount(1);
  await expect(page.locator('#cartList .cart-item')).toHaveAttribute('data-id', drug.id);
  // The code was removed from the field it happened to land in.
  await expect(page.locator('#paidInput')).toHaveValue('');

  // A prefix and a non-Enter end character are stripped from the code and from
  // the field, so a reader configured that way still sells the right drug.
  await S(page, (s, id) => s.updateDrug(id, { qty: 20 }), drug.id);
  await S(page, (s) => s.setSetting('scanner', { gap: 50, minLength: 6, enter: true, prefix: 'P', suffix: '*' }));
  await burstInto(page, '#paidInput', `P${drug.code}*`);
  await expect(page.locator(`#cartList .cart-item[data-id="${drug.id}"] .stepper span`)).toHaveText('2');
  await expect(page.locator('#paidInput')).toHaveValue('');

  // A person typing at human speed into the same field is left alone.
  await page.locator('#paidInput').click();
  await page.keyboard.type('500', { delay: 130 });
  await page.keyboard.press('Enter');
  await expect(page.locator('#paidInput')).toHaveValue('500');
  await expect(page.locator('#cartList .cart-item')).toHaveCount(1);
});

test('human typing in the search box is not mistaken for a reader', async ({ page }) => {
  await openTill(page);
  await page.locator('#posSearch').click();
  await page.keyboard.type('Adol 500mg', { delay: 110 });
  await page.keyboard.press('Enter');
  await expect(page.locator('#cartList .cart-item')).toHaveCount(1);
  await expect(page.locator('#cartList .cart-item')).toContainText('Adol 500mg');
  await expect(page.locator('#posSearch')).toHaveValue('');
  await expect(page.locator('.modal-wrap')).toHaveCount(0);
});

test('an unknown scan invents no stock and sells only after an explicit receive', async ({ page }) => {
  await openTill(page);
  const code = '2999999999999';

  await sendScan(page, code);

  const dlg = page.locator('.modal-wrap').last();
  await expect(dlg.locator('h3')).toContainText(/scanned drug/i);
  await expect(dlg.locator('[name="barcode"]')).toHaveValue(code);
  await dlg.locator('[name="name"]').fill('Scan Test Drug');
  await dlg.locator('[name="price"]').fill('1500');
  await dlg.locator('[data-save]').click();
  await expect(page.locator('.modal-wrap')).toHaveCount(0);

  const saved = await S(page, (s) => s.state.drugs.find((d) => d.name === 'Scan Test Drug'));
  expect(saved.barcode).toBe(code);
  expect(saved.price).toBe(1500);
  // No units were received, so there is no stock and nothing goes into the cart.
  expect(saved.qty).toBe(0);
  expect(await S(page, (s, id) => s.sellable(s.getDrug(id)), saved.id)).toBe(0);
  await expect(page.locator('#cartList .cart-item')).toHaveCount(0);

  // A second new pack states the units and their cost in the same quick add.
  const code2 = '2999999999998';
  await sendScan(page, code2);
  const dlg2 = page.locator('.modal-wrap').last();
  await dlg2.locator('[name="name"]').fill('Received Scan Drug');
  await dlg2.locator('[name="price"]').fill('2000');
  await dlg2.locator('[name="units"]').fill('5');
  await dlg2.locator('[name="cost"]').fill('1200');
  await dlg2.locator('[name="batch"]').fill('LOT-T1');
  await dlg2.locator('[data-save]').click();
  await expect(page.locator('.modal-wrap')).toHaveCount(0);

  const received = await S(page, (s) => s.state.drugs.find((d) => d.name === 'Received Scan Drug'));
  expect(received.qty).toBe(5);
  expect(received.cost).toBe(1200);
  expect(received.batches).toContainEqual(expect.objectContaining({ batch: 'LOT-T1', qty: 5 }));
  // Only now is the priced drug in the sale.
  await expect(page.locator(`#cartList .cart-item[data-id="${received.id}"]`)).toHaveCount(1);

  // The sale carries the received cost, so the profit is real.
  const sale = await page.evaluate(async (id) => {
    const s = await import('/js/store.js');
    return s.checkout([{ id, qty: 1 }]);
  }, received.id);
  expect(sale.items[0].cost).toBe(1200);
  expect(sale.profit).toBe(800);
});

test('a GS1 pack pre-fills the quick add from the code itself', async ({ page }) => {
  await openTill(page);
  // GTIN, batch, expiry and serial, with the real GS separator before the serial.
  const raw = '01062810011000101727063010PN2511\x1D21X7Q9';
  await sendScan(page, raw);

  const dlg = page.locator('.modal-wrap').last();
  await expect(dlg.locator('[name="barcode"]')).toHaveValue('6281001100010');
  await expect(dlg.locator('[name="batch"]')).toHaveValue('PN2511');
  await expect(dlg.locator('[name="expiry"]')).toHaveValue('2027-06-30');
  await expect(dlg.locator('.quick-code')).toContainText('X7Q9');
  await dlg.locator('[name="name"]').fill('GS1 Scan Drug');
  await dlg.locator('[data-save]').click();
  await expect(page.locator('.modal-wrap')).toHaveCount(0);

  const saved = await S(page, (s) => s.state.drugs.find((d) => d.name === 'GS1 Scan Drug'));
  expect(saved.barcode).toBe('6281001100010');
  expect(saved.barcodes).toContain('06281001100010'); // the 14-digit GTIN stays linked too
  expect(saved.batches[0]).toMatchObject({ batch: 'PN2511', expiry: '2027-06-30' });
});

test('a drug can hold more than one code, and the form keeps them', async ({ page }) => {
  await openTill(page);
  const id = await S(page, (s) => s.addDrug({
    name: 'Multi Code Drug', barcode: '4006381333931', barcodes: ['5901234123457'],
    price: 800, cost: 0, qty: 5, form: 'box', color: '#1d4ed8',
  }).id);
  expect(await S(page, (s) => s.byBarcode('5901234123457')?.id)).toBe(id);

  // The edit form shows the extra code and accepts another one.
  await page.locator('.nav-btn[data-view="inventory"]').click();
  await page.locator(`#invTable [data-edit="${id}"]`).click();
  await expect(page.locator('.modal [name="barcodes"]')).toHaveValue('5901234123457');
  await page.locator('.modal [name="barcodes"]').fill('5901234123457, 1234567890123');
  await page.locator('.modal [data-save]').click();
  await expect(page.locator('.modal-wrap')).toHaveCount(0);
  expect(await S(page, (s) => s.byBarcode('1234567890123')?.id)).toBe(id);

  // Scanning either linked code sells the drug.
  await page.locator('.nav-btn[data-view="sales"]').click();
  await sendScan(page, '5901234123457');
  await sendScan(page, '1234567890123');
  await expect(page.locator(`#cartList .cart-item[data-id="${id}"] .stepper span`)).toHaveText('2');
});

test('scanning in the stock screen opens the drug', async ({ page }) => {
  await openTill(page);
  const drug = await S(page, (s) => {
    const d = s.state.drugs.find((x) => /^\d{6,}$/.test(x.barcode || ''));
    return { id: d.id, name: d.name, code: d.barcode };
  });
  await page.locator('.nav-btn[data-view="inventory"]').click();
  await burstInto(page, '#invSearch', drug.code);

  await expect(page.locator('.modal-wrap').last().locator('h3')).toContainText(drug.name);
  await expect(page.locator('#invSearch')).toHaveValue('');
});

// F-09: only formats the browser says it supports are requested.
test('camera scanning asks BarcodeDetector for supported formats only', async ({ page }) => {
  await page.addInitScript(() => {
    window.__bdFormats = null;
    window.__zxingUsed = false;
    class FakeDetector {
      static getSupportedFormats() { return Promise.resolve(['ean_13', 'code_128']); }
      constructor(opts) { window.__bdFormats = opts.formats; }
      detect() { return Promise.resolve([]); }
    }
    window.BarcodeDetector = FakeDetector;
    HTMLMediaElement.prototype.play = () => Promise.resolve();
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { value: () => Promise.resolve(new MediaStream()) });
    window.ZXing = { BrowserMultiFormatReader: class { decodeFromVideoDevice() { window.__zxingUsed = true; return Promise.resolve(); } reset() {} } };
  });
  await openTill(page);
  await page.locator('#posCamera').click();

  await expect(page.locator('.modal [data-cam-engine]')).toHaveAttribute('data-cam-engine', 'barcode-detector');
  const used = await page.evaluate(() => window.__bdFormats);
  expect([...used].sort()).toEqual(['code_128', 'ean_13']); // no data_matrix request
  expect(await page.evaluate(() => window.__zxingUsed)).toBe(false);
  await page.locator('.modal-wrap [data-close]').first().click();
});

// F-09: if the detector still cannot start, ZXing takes over instead of a
// camera error and no scanning.
test('camera scanning falls back to ZXing when BarcodeDetector fails', async ({ page }) => {
  await page.addInitScript(() => {
    window.__zxingUsed = false;
    class BrokenDetector {
      static getSupportedFormats() { return Promise.resolve(['ean_13']); }
      constructor() { throw new Error('data_matrix not supported'); }
    }
    window.BarcodeDetector = BrokenDetector;
    HTMLMediaElement.prototype.play = () => Promise.resolve();
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { value: () => Promise.resolve(new MediaStream()) });
    window.ZXing = { BrowserMultiFormatReader: class { decodeFromVideoDevice() { window.__zxingUsed = true; return Promise.resolve(); } reset() {} } };
  });
  await openTill(page);
  await page.locator('#posCamera').click();

  await expect(page.locator('.modal [data-cam-engine]')).toHaveAttribute('data-cam-engine', 'zxing');
  expect(await page.evaluate(() => window.__zxingUsed)).toBe(true);
  await page.locator('.modal-wrap [data-close]').first().click();
});

test('the settings reader test tells a reader from typing and saves its settings', async ({ page }) => {
  await openTill(page);
  await page.locator('#themeBtn').click();
  const dlg = page.locator('.modal-wrap').last();
  await expect(dlg).toContainText('Barcode reader');

  const field = dlg.locator('[data-scan-test]');
  await burstInto(page, '.modal [data-scan-test]', '621234567890');
  await expect(dlg.locator('[data-scan-test-out]')).toContainText('Reader detected');
  await expect(dlg.locator('[data-scan-test-out]')).toContainText('621234567890');

  await field.click();
  await page.keyboard.type('445566', { delay: 130 });
  await page.keyboard.press('Enter');
  await expect(dlg.locator('[data-scan-test-out]')).toContainText('typing, not a reader');

  await dlg.locator('[data-scan-gap]').fill('90');
  await dlg.locator('[data-scan-gap]').dispatchEvent('change');
  expect(await S(page, (s) => s.state.settings.scanner.gap)).toBe(90);
});

test('the configured prefix and suffix work in the search boxes and scan-pharmacy', async ({ page }) => {
  // A real 3D scene needs WebGL and about 700 KB; this test only needs the
  // pharmacy to open so its scan panel exists. Stub the lazy module.
  await page.context().route('**/lazy3d.js*', (route) => route.fulfill({
    contentType: 'application/javascript',
    body: `
      class Viewer { constructor() {} setDrug() {} dispose() {} }
      class Scene {
        constructor() { this.drugMeshes = new Map(); this.bouncing = []; this.quality = 'auto'; }
      }
      const scene = new Proxy(new Scene(), {
        get(t, p) {
          // A no-op for any scene method, but never a thenable: the app wraps
          // the scene in Promise.resolve and a fake then() would hang it.
          if (p === 'then' || p === 'catch' || p === 'finally') return undefined;
          return p in t ? t[p] : () => {};
        },
      });
      export function load3D() {
        return Promise.resolve({ DrugViewer: Viewer, PharmacyScene: function () { return scene; } });
      }
      export const loaded3D = () => ({ invalidateTextures() {} });`,
  }));
  await openTill(page);
  const drug = await S(page, (s) => {
    const d = s.addDrug({
      name: 'Prefixed Scan Drug', barcode: '4006381333931', price: 1000, cost: 600, qty: 10,
      loc: { unit: s.state.layout.units[0].id, level: 0, slot: 0 }, form: 'box', color: '#1d4ed8',
    });
    return { id: d.id, name: d.name, code: d.barcode };
  });
  await S(page, (s) => s.setSetting('scanner', { gap: 250, minLength: 6, enter: true, prefix: 'P', suffix: '*' }));

  // The till search is the normal scanner target after a sale.
  await page.locator('#posSearch').fill(`P${drug.code}*`);
  await page.locator('#posSearch').press('Enter');
  await expect(page.locator(`#cartList .cart-item[data-id="${drug.id}"]`)).toHaveCount(1);
  await expect(page.locator('.modal-wrap')).toHaveCount(0);

  // The pharmacy search applies the same setting.
  await page.locator('#findBtn').click();
  await expect(page.locator('#view-pharmacy.open')).toBeVisible({ timeout: 30000 });
  await page.locator('#phSearch').fill(`P${drug.code}*`);
  await page.locator('#phSearch').press('Enter');
  await expect(page.locator('.modal-wrap')).toHaveCount(0);

  // And the scan-pharmacy input, which is the third path with its own Enter
  // handler. The button sits under the pharmacy overlay, so trigger its click.
  await page.evaluate(() => document.querySelector('#scanPharmacyBtn').click());
  await expect(page.locator('#scanPanel.open')).toBeVisible({ timeout: 30000 });
  await expect(page.locator('#scanInput')).toBeVisible({ timeout: 30000 });
  await page.locator('#scanInput').fill(`P${drug.code}*`);
  await page.locator('#scanInput').press('Enter');
  await expect(page.locator('.scan-log .log-item').first()).toContainText(drug.name);
});

test('fast typing is not a reader, while a slow Bluetooth reader and a reader without Enter are', async ({ page }) => {
  await openTill(page);
  const drug = await S(page, (s) => {
    const d = s.addDrug({ name: 'Timing Scan Drug', barcode: '4006381333931', price: 1000, cost: 600, qty: 30, form: 'box', color: '#1d4ed8' });
    return { id: d.id, code: d.barcode };
  });

  // A fast person: 8 digits at 40 ms each. This is between the fast-reader and
  // slow-reader signals, so nothing may be sold and the text must stay.
  await timedBurst(page, '#paidInput', '40063813', [40], { enter: true });
  await expect(page.locator('#cartList .cart-item')).toHaveCount(0);
  await expect(page.locator('#paidInput')).toHaveValue('40063813');

  // A slower person with an uneven rhythm, 8 digits.
  await page.locator('#paidInput').fill('');
  await timedBurst(page, '#paidInput', '40063813', [90, 150, 110, 160, 95, 140, 120], { enter: true });
  await expect(page.locator('#cartList .cart-item')).toHaveCount(0);
  await expect(page.locator('#paidInput')).toHaveValue('40063813');

  // A Bluetooth reader at 100 ms per key, even rhythm.
  await page.locator('#paidInput').fill('');
  await timedBurst(page, '#paidInput', drug.code, [100], { enter: true });
  await expect(page.locator(`#cartList .cart-item[data-id="${drug.id}"]`)).toHaveCount(1);
  await expect(page.locator('#paidInput')).toHaveValue('');

  // A slow Bluetooth reader with no Enter: a long, even code ends on the pause.
  await timedBurst(page, '#paidInput', drug.code, [100], { enter: false });
  await page.waitForTimeout(700);
  await expect(page.locator(`#cartList .cart-item[data-id="${drug.id}"] .stepper span`)).toHaveText('2');
  await expect(page.locator('#paidInput')).toHaveValue('');

  // A fast reader with no Enter also ends on the pause.
  await timedBurst(page, '#paidInput', drug.code, [4], { enter: false });
  await page.waitForTimeout(700);
  await expect(page.locator(`#cartList .cart-item[data-id="${drug.id}"] .stepper span`)).toHaveText('3');
  await expect(page.locator('#paidInput')).toHaveValue('');
});

test('password fields and fields in an open dialog are never stripped', async ({ page }) => {
  await openTill(page);
  await page.evaluate(() => {
    const el = document.createElement('input');
    el.type = 'password'; el.id = 'pwProbe';
    document.body.appendChild(el);
  });
  const secret = '621234567890';
  await burstInto(page, '#pwProbe', secret);
  await expect(page.locator('#pwProbe')).toHaveValue(secret);
  await expect(page.locator('.modal-wrap')).toHaveCount(0);

  await page.locator('#themeBtn').click();
  const dlg = page.locator('.modal-wrap').last();
  await dlg.locator('[data-scan-gap]').fill('');
  await burstInto(page, '.modal [data-scan-gap]', secret);
  await expect(dlg.locator('[data-scan-gap]')).toHaveValue(secret);
  await expect(page.locator('.modal-wrap')).toHaveCount(1);
});

test('quick add checks every linked code, not just the printed barcode', async ({ page }) => {
  await openTill(page);
  await S(page, (s) => s.addDrug({
    name: 'GTIN Owner', barcode: '4006381333931', barcodes: ['06281001100010'],
    price: 1000, cost: 500, qty: 5, form: 'box', color: '#1d4ed8',
  }));
  const raw = '01062810011000101727063010PN2511\x1D21X7Q9';
  // Open the same dialog the scan opens. Set the printed barcode to a free
  // code so only the linked GTIN can clash: this is the case the old check
  // missed when a pack carries two codes.
  await page.evaluate(async (code) => {
    const { openQuickAdd } = await import('/js/dialogs.js');
    openQuickAdd({ code });
  }, raw);
  const dlg = page.locator('.modal-wrap').last();
  await dlg.locator('[name="name"]').fill('Duplicate GTIN Drug');
  await page.evaluate(() => { document.querySelector('.modal-wrap [name="barcode"]').value = '9999999999999'; });
  await dlg.locator('[data-save]').click();

  // The linked GTIN already belongs to GTIN Owner: no second drug, and the
  // field that needs attention has focus (the same behaviour as the full form).
  await expect(page.locator('.modal-wrap')).toHaveCount(1);
  await expect(dlg.locator('[name="barcode"]')).toBeFocused();
  expect(await S(page, (s) => s.state.drugs.filter((d) => d.name === 'Duplicate GTIN Drug').length)).toBe(0);
});

test('the gap setting is labelled as the longest allowed gap in both languages', async ({ page }) => {
  await openTill(page);
  const labels = await page.evaluate(async () => {
    const { state } = await import('/js/store.js');
    const { t } = await import('/js/i18n.js');
    const was = state.settings.lang;
    const en = t('scanGap');
    state.settings.lang = 'ar';
    const ar = t('scanGap');
    state.settings.lang = was;
    return [en, ar];
  });
  expect(labels[0]).toContain('Longest allowed gap');
  expect(labels[1]).toContain('أطول فاصل مسموح');
});

test('a spaced burst rebuilds the inventory table once', async ({ page }) => {
  await openTill(page);
  await page.locator('.nav-btn[data-view="inventory"]').click();
  await expect(page.locator('#invTable')).toBeVisible();
  await page.evaluate(() => {
    window.__invRenders = 0;
    new MutationObserver(() => { window.__invRenders += 1; })
      .observe(document.querySelector('#invTable'), { childList: true, subtree: true });
    const el = document.querySelector('#invSearch');
    el.focus();
    return (async () => {
      for (const ch of '621234567890') {
        el.dispatchEvent(new KeyboardEvent('keydown', { key: ch, bubbles: true, cancelable: true }));
        el.value += ch;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 10));
      }
    })();
  });
  await page.waitForTimeout(300);
  // One rebuild after the burst. The old zero-delay timer rebuilt per key.
  expect(await page.evaluate(() => window.__invRenders)).toBeLessThanOrEqual(2);
});

test('a GS1 group separator survives a scan into an editable field', async ({ page }) => {
  await openTill(page);
  // The pack is already known, so the app adds it to the cart and opens no
  // dialog; the spy listener after it still receives the same code.
  await S(page, (s) => s.addDrug({
    name: 'GS Owner', barcode: '4006381333931', barcodes: ['06281001100010'],
    price: 1000, cost: 500, qty: 5, form: 'box', color: '#1d4ed8',
  }));
  await page.evaluate(async () => {
    window.__gsCodes = [];
    const { listenForScanner } = await import('/js/scanner.js');
    listenForScanner((code) => window.__gsCodes.push(code));
  });
  const raw = '01062810011000101727063010PN2511\x1D21X7Q9';
  await page.evaluate((value) => {
    const el = document.querySelector('#paidInput');
    el.focus();
    for (const ch of value) {
      if (ch === '\x1D') el.dispatchEvent(new KeyboardEvent('keydown', { key: ']', ctrlKey: true, bubbles: true, cancelable: true }));
      else {
        el.dispatchEvent(new KeyboardEvent('keydown', { key: ch, bubbles: true, cancelable: true }));
        el.value += ch;
        el.dispatchEvent(new Event('input', { bubbles: true }));
      }
    }
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  }, raw);
  // The app's own listener stops the Enter event after a scan. The spy has its
  // own pause timer, so give it the same quiet period a reader would get.
  await page.waitForTimeout(600);
  const codes = await page.evaluate(() => window.__gsCodes);
  expect(codes[0]).toContain('\x1D21X7Q9');
});
