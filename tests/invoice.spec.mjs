// Feature 4 (7lmiq.md section 7): a photographed supplier invoice is read on
// the device, checked in an editable table, and only then booked through the
// same receive path as a manual delivery. The invoice keeps its photo and shows
// up in the supplier's delivery history.
import { test, expect } from './fixtures.mjs';
import { INVOICE, renderInvoice } from './invoice-fixture.mjs';

test.setTimeout(300000);

const S = (page, fn, arg) => page.evaluate(async ([src, a]) => {
  const s = await import(window.location.origin + '/js/store.js');
  return (0, eval)(src)(s, a);
}, [fn.toString(), arg]);

async function openInvoices(page) {
  await page.goto('/');
  await expect(page.locator('#drugGrid .drug-card').first()).toBeVisible();
  await page.locator('[data-view="invoices"]').click();
  await expect(page.locator('#view-invoices')).toBeVisible();
}

async function upload(page, png, name = 'invoice.png') {
  await page.locator('#invoiceFiles').setInputFiles({ name, mimeType: 'image/png', buffer: png });
  await expect(page.locator('.invoice-review-form')).toBeVisible({ timeout: 120000 });
  await expect(page.locator('.invoice-edit-table tbody tr').first()).toBeVisible();
}

function field(page, head) { return page.locator(`[data-h="${head}"]`); }
function row(page, n) { return page.locator('.invoice-edit-table tbody tr').nth(n); }
async function fillRow(page, n, line) {
  const tr = row(page, n);
  for (const k of ['name', 'barcode', 'qty', 'cost', 'batch', 'expiry', 'price']) {
    if (line[k] !== undefined) await tr.locator(`[data-f="${k}"]`).fill(String(line[k]));
  }
}

test('reads an English invoice, reviews it, books stock, cost and history', async ({ page, browser }) => {
  const png = await renderInvoice(browser, 'en');
  await openInvoices(page);
  const before = await S(page, (s) => {
    const d = s.getDrug('d01');
    return { qty: d.qty, cost: d.cost, price: d.price, invoices: s.state.invoices.length };
  });
  await upload(page, png);

  await expect(field(page, 'supplierName')).toHaveValue(INVOICE.supplier);
  await expect(field(page, 'number')).toHaveValue(INVOICE.en.number);
  await expect(page.locator('.invoice-edit-table tbody tr')).toHaveCount(3);
  await expect(row(page, 0).locator('[data-f="barcode"]')).toHaveValue(INVOICE.lines[0].barcode);
  await expect(row(page, 0).locator('[data-f="qty"]')).toHaveValue('20');
  await expect(row(page, 0).locator('[data-match]')).toHaveValue('d01');
  await expect(row(page, 1).locator('[data-match]')).toHaveValue('d04');
  await expect(row(page, 2).locator('[data-match]')).toHaveValue('create');

  // The pharmacist corrects the cost and sale price, and names the unknown drug.
  await fillRow(page, 0, { cost: '1800', price: '2600' });
  await fillRow(page, 2, { name: 'Zentra 20mg', barcode: '6291109999998', qty: '5', cost: '4500', batch: 'NX2602', expiry: '2028-01-31', price: '6000' });
  await page.locator('[data-confirm]').click();

  await expect(page.locator('#invoiceGrid .invoice-card')).toHaveCount(1);
  await expect(page.locator('#invoiceGrid .invoice-card')).toContainText('INV-2026-045');
  await expect(page.locator('#invoiceGrid .invoice-card')).toContainText(INVOICE.supplier);

  const after = await S(page, (s) => {
    const d = s.getDrug('d01');
    const neu = s.state.drugs.find((x) => x.barcode === '6291109999998');
    const inv = s.state.invoices[0];
    return {
      qty: d.qty, cost: d.cost, price: d.price,
      hist: d.priceHistory.at(-1),
      newQty: neu?.qty, newCost: neu?.cost, newPrice: neu?.price, newBatch: neu?.batches.find((b) => b.batch === 'NX2602'),
      invoices: s.state.invoices.length, number: inv.number, total: inv.total, lines: inv.lines.length,
      photoKeys: inv.photoKeys, supplier: inv.supplierName,
    };
  });
  expect(after.qty).toBe(before.qty + 20);
  expect(after.cost).toBe(1800);
  expect(after.price).toBe(2600);
  expect(after.hist.invoiceNumber).toBe('INV-2026-045');
  expect(after.hist.supplier).toBe(INVOICE.supplier);
  expect(after.newQty).toBe(5);
  expect(after.newCost).toBe(4500);
  expect(after.newPrice).toBe(6000);
  expect(after.newBatch?.qty).toBe(5);
  expect(after.invoices).toBe(before.invoices + 1);
  expect(after.number).toBe('INV-2026-045');
  expect(after.total).toBe(78500);
  expect(after.lines).toBe(3);
  expect(after.supplier).toBe(INVOICE.supplier);
  expect(after.photoKeys.length).toBe(1);

  // The photo is in the photos store, not in the synced invoice record.
  await S(page, (s) => s.saved());
  const photo = await S(page, (s, key) => s.getInvoicePhoto(key), after.photoKeys[0]);
  expect(photo.startsWith('data:image/')).toBe(true);
  const inRecord = await S(page, (s) => JSON.stringify(s.state.invoices[0]).includes('data:image'));
  expect(inRecord).toBe(false);

  // The card thumbnail is painted from that stored photo.
  await expect(page.locator('#invoiceGrid .invoice-card img')).toHaveAttribute('src', /^data:image\//);

  // Both the invoice record and the photo survive a reload from IndexedDB.
  await page.reload();
  await expect(page.locator('#drugGrid .drug-card').first()).toBeVisible();
  await page.locator('[data-view="invoices"]').click();
  await expect(page.locator('#invoiceGrid .invoice-card')).toHaveCount(1);
  await expect(page.locator('#invoiceGrid .invoice-card img')).toHaveAttribute('src', /^data:image\//);
});

test('reads an Arabic invoice and the review table lets the pharmacist correct it', async ({ page, browser }) => {
  const png = await renderInvoice(browser, 'ar');
  await openInvoices(page);
  await upload(page, png);

  await expect(page.locator('.invoice-edit-table tbody tr')).toHaveCount(3);
  // What the reader produced, in the log: the OCR differs between machines (fonts).
  console.log('REVIEW_ROWS ' + JSON.stringify(await page.locator('.invoice-edit-table tbody tr').evaluateAll((trs) => trs.map((tr) => ({
    match: tr.querySelector('[data-match]')?.value, name: tr.querySelector('[data-f="name"]')?.value, barcode: tr.querySelector('[data-f="barcode"]')?.value })))));
  await expect(row(page, 2).locator('[data-match]')).toHaveValue('create');
  // Barcodes survive even when the Arabic text is rough, so the first two lines
  // already point at the right drugs. The third is new and is typed correctly.
  await expect(row(page, 0).locator('[data-match]')).toHaveValue('d01');
  await expect(row(page, 1).locator('[data-match]')).toHaveValue('d04');
  await field(page, 'supplierName').fill('شركة الرافدين للأدوية');
  await field(page, 'number').fill(INVOICE.ar.number);
  await field(page, 'date').fill(INVOICE.ar.date);
  await fillRow(page, 2, { name: 'Zentra 20mg', barcode: '6291109999998', qty: '5', cost: '4500', batch: 'NX2602', expiry: '2028-01-31', price: '6000' });
  await page.locator('[data-confirm]').click();

  await expect(page.locator('#invoiceGrid .invoice-card')).toContainText(INVOICE.ar.number);
  const got = await S(page, (s) => {
    const inv = s.state.invoices.at(-1);
    return { lines: inv.lines.length, supplier: inv.supplierName, number: inv.number, qty: s.getDrug('d01').qty };
  });
  expect(got.lines).toBe(3);
  expect(got.supplier).toBe('شركة الرافدين للأدوية');
  expect(got.number).toBe(INVOICE.ar.number);
});

test('warns on a duplicate invoice and books only after the warning is accepted', async ({ page }) => {
  await openInvoices(page);
  const base = await S(page, (s) => ({ qty: s.getDrug('d01').qty, invoices: s.state.invoices.length }));
  await bookManual(page, { number: 'INV-DUP-1', qty: '4' });
  await expect(page.locator('#invoiceGrid .invoice-card')).toHaveCount(base.invoices + 1);

  await bookManual(page, { number: 'INV-DUP-1', qty: '4' }, { stopAtConfirm: true });
  await expect(page.locator('.modal-wrap').last()).toContainText('already booked');
  const mid = await S(page, (s) => ({ qty: s.getDrug('d01').qty, invoices: s.state.invoices.length }));
  expect(mid.qty).toBe(base.qty + 4);
  expect(mid.invoices).toBe(base.invoices + 1);

  await page.locator('.modal-wrap').last().locator('[data-again]').click();
  const done = await S(page, (s) => ({ qty: s.getDrug('d01').qty, invoices: s.state.invoices.length }));
  expect(done.qty).toBe(base.qty + 8);
  expect(done.invoices).toBe(base.invoices + 2);
  await expect(page.locator('#invoiceGrid .invoice-card').last()).toContainText('INV-DUP-1');
});

test('cancelling the review saves no invoice and changes no stock', async ({ page }) => {
  await openInvoices(page);
  const base = await S(page, (s) => ({ qty: s.getDrug('d01').qty, invoices: s.state.invoices.length }));
  await page.locator('#invoiceManualBtn').click();
  await fillManual(page, { number: 'INV-CANCEL', qty: '9' });
  await page.locator('.modal-wrap').last().locator('footer [data-close]').click();
  await expect(page.locator('.modal-wrap')).toHaveCount(0, { timeout: 5000 });
  const after = await S(page, (s) => ({ qty: s.getDrug('d01').qty, invoices: s.state.invoices.length }));
  expect(after).toEqual(base);
});

test('a cashier cannot open invoices or book one from the store', async ({ page }) => {
  await openInvoices(page);
  await page.evaluate(async () => { const staff = await import(window.location.origin + '/js/staff.js'); staff.actAs({ id: 'u-cash', name: 'Cashier', role: 'cashier' }); });
  await expect(page.locator('[data-view="invoices"]')).toBeHidden();
  await page.evaluate(() => document.querySelector('[data-view="invoices"]').click());
  await expect(page.locator('#view-invoices')).not.toBeVisible();
  const result = await S(page, (s) => s.confirmInvoice({ supplierName: 'X', number: 'Y', lines: [{ name: 'Panadol', qty: 1, cost: 1 }] }));
  expect(result.ok).toBe(false);
  expect(result.error).toBe('forbidden');
});

async function fillManual(page, { supplier = 'Al-Rafidain Pharma', number, date = '2026-11-20', name = 'Panadol 500mg', barcode = '6281001100015', qty = '1', cost = '1750', batch = 'PN2512', expiry = '2027-10-31', price = '2500' }) {
  await field(page, 'supplierName').fill(supplier);
  await field(page, 'number').fill(number);
  await field(page, 'date').fill(date);
  await row(page, 0).locator('[data-match]').selectOption('d01');
  await fillRow(page, 0, { name, barcode, qty, cost, batch, expiry, price });
}

async function bookManual(page, opts, { stopAtConfirm = false } = {}) {
  await page.locator('#invoiceManualBtn').click();
  await fillManual(page, opts);
  await page.locator('[data-confirm]').click();
  if (!stopAtConfirm) await expect(page.locator('.modal-wrap')).toHaveCount(0, { timeout: 5000 });
}
