// Feature 3 (7lmiq.md section 7): a short shelf video is read on the device,
// the codes found are mapped to shelf places, and nothing is written until a
// pharmacist confirms the review. Codes that match no drug are listed, never
// invented. Real WebM clips and real ZXing decodes prove the production path.
import { test, expect } from './fixtures.mjs';

test.beforeEach(async ({ page }, info) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e.stack || e)));
  page.on('console', (m) => { if (m.type() === 'error') { const l = m.location(); errors.push(`${m.text()}  (${(l.url || '').split('/').pop()}:${l.lineNumber})`); } });
  info.errors = errors;
});
test.afterEach(async ({}, info) => { expect(info.errors, 'console errors').toEqual([]); });

const S = (page, fn, arg) => page.evaluate(async ([src, a]) => { const s = await import('/js/store.js'); return (0, eval)(src)(s, a); }, [fn.toString(), arg]);

async function openShelves(page) {
  await page.goto('/');
  await expect(page.locator('#drugGrid .drug-card').first()).toBeVisible();
  await page.locator('.nav-btn[data-view="shelves"]').click();
  await expect(page.locator('#view-shelves')).toHaveClass(/active/);
}

const setCodes = (page, id, codes) => S(page, async (s, [drugId, list]) => {
  s.getDrug(drugId).barcodes = list;
  s.emit('drugs');
  await s.saved();
}, [id, codes]);

// A real, tiny WebM made in the browser, so the fixture stays in the repo as a
// few lines of code instead of a binary nobody can inspect. With `barcode`, the
// clip carries a rendered CODE128 that only ZXing can read.
async function makeClip(page, { barcode = '' } = {}) {
  if (barcode) await page.addScriptTag({ url: '/vendor/JsBarcode.min.js' });
  const b64 = await page.evaluate(async ({ code }) => {
    const width = code ? 480 : 320, height = code ? 360 : 240;
    let bars = null;
    if (code) {
      bars = document.createElement('canvas');
      window.JsBarcode(bars, code, { format: 'CODE128', width: 3, height: 100, displayValue: false, margin: 12 });
    }
    const canvas = document.createElement('canvas');
    canvas.width = width; canvas.height = height;
    const ctx = canvas.getContext('2d');
    const stream = canvas.captureStream(10);
    const mime = ['video/webm;codecs=vp8', 'video/webm;codecs=vp9', 'video/webm'].find((m) => MediaRecorder.isTypeSupported(m));
    const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: code ? 1200000 : 200000 });
    const chunks = [];
    rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    const stopped = new Promise((r) => { rec.onstop = r; });
    rec.start();
    for (let i = 0; i < 14; i++) {
      ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, width, height);
      if (bars) {
        const scale = Math.min(1, (width * 0.78) / bars.width);
        ctx.drawImage(bars, (width - bars.width * scale) / 2, height * 0.16, bars.width * scale, bars.height * scale);
        ctx.fillStyle = '#111111'; ctx.font = '18px sans-serif'; ctx.fillText(`SHELF ${i}`, 20, height - 20);
      } else {
        ctx.fillStyle = i % 2 ? '#ffffff' : '#eeeeee'; ctx.fillRect(0, 0, width, height);
        ctx.fillStyle = '#111111'; ctx.font = '20px sans-serif'; ctx.fillText(`SHELF ${i}`, 20, height / 2);
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    rec.stop(); await stopped;
    const bytes = new Uint8Array(await new Blob(chunks, { type: 'video/webm' }).arrayBuffer());
    let s = '';
    for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return btoa(s);
  }, { code: barcode });
  return Buffer.from(b64, 'base64');
}

// Deterministic stand-in for the browser barcode reader. `frames` lists the
// codes the native reader reports for each detect() call, one array per frame.
async function stubDetector(page, frames, { delay = 0 } = {}) {
  await page.evaluate(({ list, wait }) => {
    window.__detectCalls = 0;
    window.BarcodeDetector = class {
      static async getSupportedFormats() { return ['ean_13', 'code_128', 'qr_code', 'data_matrix']; }
      async detect() {
        const i = window.__detectCalls++;
        if (wait) await new Promise((r) => setTimeout(r, wait));
        return (list[Math.min(i, list.length - 1)] || []).map((c) => ({
          rawValue: c.raw, format: c.format || 'ean_13', boundingBox: c.box,
        }));
      }
    };
  }, { list: frames, wait: delay });
}

const panFrame = [{ raw: '6281001100015', box: { x: 0, y: 10, width: 40, height: 40 } }];
const adolFrame = [{ raw: '6291100200103', box: { x: 280, y: 190, width: 40, height: 40 } }];

async function chooseClip(page, buffer) {
  await page.locator('#vlFile').setInputFiles({ name: 'shelf.webm', mimeType: 'video/webm', buffer });
  await page.locator('#vlUnit').selectOption('A');
  await page.locator('#vlAnalyse').click();
  await expect(page.locator('.vl-row, .vl-empty').first()).toBeVisible({ timeout: 45_000 });
}

async function openVideo(page) {
  await openShelves(page);
  await page.locator('#videoLayoutBtn').click();
  await expect(page.locator('.vl')).toBeVisible();
}

test('a video proposes places, nothing is saved before confirm, and undo restores the old place', async ({ page }) => {
  await openShelves(page);
  const before = await S(page, (s) => ({ d01: s.getDrug('d01').loc, d03: s.getDrug('d03').loc }));
  const clip = await makeClip(page);
  await stubDetector(page, [panFrame, adolFrame]);

  await page.locator('#videoLayoutBtn').click();
  await expect(page.locator('.vl')).toBeVisible();
  await chooseClip(page, clip);

  await expect(page.locator('.vl-row')).toHaveCount(2);
  await expect(page.locator('.vl-summary')).toContainText('2 drugs matched');
  // The review is a suggestion only: the catalogue is untouched.
  expect(await S(page, (s) => s.getDrug('d01').loc)).toEqual(before.d01);
  expect(await S(page, (s) => s.getDrug('d03').loc)).toEqual(before.d03);

  // Panadol sits high on the left of the frame, Adol low on the right.
  const pan = page.locator('.vl-row[data-drug="d01"]');
  const adol = page.locator('.vl-row[data-drug="d03"]');
  await expect(pan.locator('[data-loc="level"]')).toHaveValue('4');
  await expect(pan.locator('[data-loc="slot"]')).toHaveValue('0');
  await expect(adol.locator('[data-loc="level"]')).toHaveValue('0');
  await expect(adol.locator('[data-loc="slot"]')).toHaveValue('5');

  // Correct one place and drop the other.
  await pan.locator('[data-loc="level"]').selectOption('2');
  await pan.locator('[data-loc="slot"]').selectOption('1');
  await adol.locator('[data-drop]').click();
  await expect(page.locator('.vl-row')).toHaveCount(1);

  await page.locator('#vlApply').click();
  await expect(page.locator('.vl')).toHaveCount(0);
  expect(await S(page, (s) => s.getDrug('d01').loc)).toEqual({ unit: 'A', level: 2, slot: 1 });
  expect(await S(page, (s) => s.getDrug('d03').loc)).toEqual(before.d03);
  const rec = await S(page, (s) => s.state.settings.videoLayout);
  expect(rec.previous).toContainEqual({ drugId: 'd01', loc: before.d01, applied: { unit: 'A', level: 2, slot: 1 } });

  // Undo from the toast puts the old place back.
  await page.locator('.toast-ok.toast-action').click();
  await expect.poll(() => S(page, (s) => s.getDrug('d01').loc)).toEqual(before.d01);
});

test('a code that matches no drug is listed as scanned and never creates a drug', async ({ page }) => {
  await openShelves(page);
  const clip = await makeClip(page);
  await stubDetector(page, [[{ raw: '0123456789012', box: { x: 100, y: 90, width: 90, height: 40 } }]]);

  await page.locator('#videoLayoutBtn').click();
  await chooseClip(page, clip);

  await expect(page.locator('.vl-row')).toHaveCount(0);
  await expect(page.locator('.vl-unknown code')).toHaveText('0123456789012');
  await expect(page.locator('#vlApply')).toBeDisabled();
  expect(await S(page, (s) => s.state.drugs.some((d) => d.barcode === '0123456789012' || (d.barcodes || []).includes('0123456789012')))).toBe(false);
});

test('one match reads as one drug in English and Arabic', async ({ page }) => {
  await openVideo(page);
  const clip = await makeClip(page);
  await stubDetector(page, [panFrame]);
  await chooseClip(page, clip);

  await expect(page.locator('.vl-summary')).toContainText('1 drug matched');
  await expect(page.locator('.vl-summary')).not.toContainText('1 drugs matched');
  const ar = await page.evaluate(async () => {
    const i = await import('/js/i18n.js');
    const s = await import('/js/store.js');
    const old = s.state.settings.lang;
    s.state.settings.lang = 'ar';
    const out = { one: i.t('videoMatchOne'), many: i.t('videoMatchMany'), skipped: i.t('videoSkipped') };
    s.state.settings.lang = old;
    return out;
  });
  expect(ar.one).toContain('دواء');
  expect(ar.many).toContain('أدوية');
  expect(ar.skipped).toContain('تخط');
});

test('each review row names the box and frame it came from', async ({ page }) => {
  await openVideo(page);
  const clip = await makeClip(page);
  await stubDetector(page, [panFrame, adolFrame]);
  await chooseClip(page, clip);

  await expect(page.locator('.vl-row')).toHaveCount(2);
  await expect(page.locator('.vl-thumbwrap .vl-box')).toHaveCount(2);
  await expect(page.locator('.vl-row[data-drug="d01"] .vl-idx')).toHaveText('1');
  await expect(page.locator('.vl-row[data-drug="d03"] .vl-idx')).toHaveText('2');
  const left = await page.locator('.vl-row[data-drug="d01"] .vl-box').evaluate((el) => el.style.left);
  const right = await page.locator('.vl-row[data-drug="d03"] .vl-box').evaluate((el) => el.style.left);
  expect(parseFloat(left)).toBeLessThan(parseFloat(right));
});

test('closing the review stops reading the clip', async ({ page }) => {
  await openVideo(page);
  const clip = await makeClip(page);
  await stubDetector(page, [adolFrame], { delay: 150 });
  await page.locator('#vlFile').setInputFiles({ name: 'shelf.webm', mimeType: 'video/webm', buffer: clip });
  await page.locator('#vlUnit').selectOption('A');
  await page.locator('#vlAnalyse').click();
  await page.waitForFunction(() => window.__detectCalls >= 1, null, { timeout: 30_000 });
  await page.evaluate(() => document.querySelector('.modal-wrap [data-close]')?.click());
  await expect(page.locator('.modal-wrap')).toHaveCount(0);
  await page.waitForTimeout(1500);
  const calls = await page.evaluate(() => window.__detectCalls);
  expect(calls).toBeLessThanOrEqual(3);
});

test('a shelf layout survives a reload and can be undone after it', async ({ page }) => {
  await openVideo(page);
  const before = await S(page, (s) => s.getDrug('d01').loc);
  const clip = await makeClip(page);
  await stubDetector(page, [panFrame]);
  await chooseClip(page, clip);
  await page.locator('.vl-row[data-drug="d01"] [data-loc="level"]').selectOption('2');
  await page.locator('#vlApply').click();
  await expect(page.locator('.vl')).toHaveCount(0);
  expect(await S(page, (s) => s.state.audit.some((a) => a.action === 'move' && a.detail.includes('Panadol')))).toBe(true);

  await openVideo(page);
  await expect(page.locator('#vlRestore')).toBeVisible();
  await page.locator('#vlRestore').click();
  await page.locator('.modal-wrap [data-ok]').click();
  await expect.poll(() => S(page, (s) => s.getDrug('d01').loc)).toEqual(before);
  const rec = await S(page, (s) => s.state.settings.videoLayout);
  expect(rec.previous).toBeNull();
  expect(rec.undoneAt).toBeTruthy();
});

test('a GS1 GTIN linked to a drug matches that drug', async ({ page }) => {
  await openVideo(page);
  await setCodes(page, 'd01', ['4006381333931']);
  const clip = await makeClip(page);
  await stubDetector(page, [[{ raw: '(01)04006381333931(17)270630(10)PN2511', box: { x: 40, y: 40, width: 120, height: 60 } }]]);
  await chooseClip(page, clip);

  await expect(page.locator('.vl-row[data-drug="d01"]')).toHaveCount(1);
  await expect(page.locator('.vl-unknown')).toHaveCount(0);
});

test('ZXing reads a whole video when the browser has no BarcodeDetector', async ({ page }) => {
  await openVideo(page);
  await setCodes(page, 'd01', ['P3D-ZX-ONLY']);
  const clip = await makeClip(page, { barcode: 'P3D-ZX-ONLY' });
  await page.evaluate(() => { try { delete window.BarcodeDetector; } catch (_) { /* not configurable */ } });
  await chooseClip(page, clip);

  await expect(page.locator('.vl-row[data-drug="d01"]')).toHaveCount(1);
});

test('a second code in the same frame is kept alongside the native code', async ({ page }) => {
  await openVideo(page);
  await setCodes(page, 'd01', ['P3D-MIX-2']);
  const clip = await makeClip(page, { barcode: 'P3D-MIX-2' });
  await stubDetector(page, [adolFrame]);
  await chooseClip(page, clip);

  await expect(page.locator('.vl-row')).toHaveCount(2);
  await expect(page.locator('.vl-row[data-drug="d01"]')).toHaveCount(1);
  await expect(page.locator('.vl-row[data-drug="d03"]')).toHaveCount(1);
});

test('restore skips a drug moved by hand after the import', async ({ page }) => {
  await openVideo(page);
  const before = await S(page, (s) => s.getDrug('d01').loc);
  const clip = await makeClip(page);
  await stubDetector(page, [panFrame]);
  await chooseClip(page, clip);
  await page.locator('.vl-row[data-drug="d01"] [data-loc="level"]').selectOption('2');
  await page.locator('#vlApply').click();
  await expect(page.locator('.vl')).toHaveCount(0);
  await S(page, async (s) => { s.setLocation('d01', { unit: 'A', level: 4, slot: 4 }); await s.saved(); });

  await openVideo(page);
  await page.locator('#vlRestore').click();
  await page.locator('.modal-wrap [data-ok]').click();
  await expect.poll(() => S(page, (s) => s.getDrug('d01').loc)).toEqual({ unit: 'A', level: 4, slot: 4 });
  await expect(page.locator('.toast').last()).toContainText('Skipped');
  expect(await S(page, (s) => s.getDrug('d01').loc)).not.toEqual(before);
});

test('a cashier is refused and the video screen never opens', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#drugGrid .drug-card').first()).toBeVisible();
  await page.evaluate(async () => {
    const s = await import('/js/store.js');
    const hex = async (v) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(v)))].map((b) => b.toString(16).padStart(2, '0')).join('');
    s.state.staff = [
      { id: 'u-cash', name: 'Sara Cashier', role: 'cashier', salt: 'aa', pinHash: await hex('aa:1234'), pinLen: 4 },
      { id: 'u-ph', name: 'Dr Pharma', role: 'pharmacist', salt: 'bb', pinHash: await hex('bb:5678'), pinLen: 4 },
    ];
    s.emit('staff'); await s.saved();
    sessionStorage.setItem('pharmacy3d.user', 'u-cash');
  });
  await page.reload();
  // The lock screen asks the cashier for her PIN again after a reload.
  await expect(page.locator('#lockScreen .lock-pin')).toBeVisible();
  await page.keyboard.type('1234');
  await expect(page.locator('#lockScreen')).toHaveCount(0);
  await expect(page.locator('#drugGrid .drug-card').first()).toBeVisible();
  await page.locator('.nav-btn[data-view="shelves"]').click();
  const before = await S(page, (s) => s.getDrug('d01').loc);
  await page.locator('#videoLayoutBtn').click();

  const approval = page.locator('.modal-wrap').last();
  await expect(approval.locator('h3')).toContainText(/pharmacist/i);
  await expect(page.locator('.vl')).toHaveCount(0);
  await approval.locator('[data-close]').first().click();
  await expect(page.locator('.modal-wrap')).toHaveCount(0);
  expect(await S(page, (s) => s.getDrug('d01').loc)).toEqual(before);
});
