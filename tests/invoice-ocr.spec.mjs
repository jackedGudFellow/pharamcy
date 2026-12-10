// Feature 4 (7lmiq.md section 7): measure the vendored on-device OCR on the same
// two invoices the flow tests use. The table is printed, so the accuracy in the
// report is measured, not estimated. Assertions only guard against a reader that
// stops producing a usable table; the review screen is the safety net.
import { test, expect } from './fixtures.mjs';
import { INVOICE, renderInvoice } from './invoice-fixture.mjs';

test.describe.configure({ mode: 'serial' });
test.setTimeout(300000);

async function read(page, png, lang) {
  await page.goto('/?strict=1');
  await expect(page.locator('#drugGrid .drug-card').first()).toBeVisible();
  return page.evaluate(async ([b64, lang]) => {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const file = new File([bytes], 'invoice.png', { type: 'image/png' });
    const ocr = await import(window.location.origin + '/js/invoice-ocr.js');
    const parse = await import(window.location.origin + '/js/invoice-parse.js');
    const started = performance.now();
    // No language: the passes the app itself runs, merged the way the review screen merges them.
    const result = await ocr.recognizeInvoice(file, lang ? { lang } : {});
    const one = (r) => (r ? parse.parseInvoice(r.text, r.tsv) : null);
    const parsed = result.alt ? parse.mergeInvoices(one(result), one(result.alt), one(result.names)) : one(result);
    await ocr.terminateOcr();
    return { ...parsed, ms: Math.round(performance.now() - started), confidence: result.confidence };
  }, [png.toString('base64'), lang]);
}

const num = (v) => Number(String(v ?? '').replace(/[^\d.]/g, ''));
const same = (a, b) => {
  const na = num(a), nb = num(b);
  return Number.isFinite(na) && Number.isFinite(nb) && na === nb;
};
const nameHit = (got, want) => {
  const g = String(got || '').toLowerCase();
  const tokens = String(want || '').split(/\s+/).filter((w) => w.length >= 3);
  return tokens.some((w) => g.includes(w.toLowerCase()));
};

function report(label, got, lang) {
  const header = [
    ['supplier', got.supplierName, lang === 'ar' ? INVOICE.supplierAr : INVOICE.supplier],
    ['number', got.number, lang === 'ar' ? INVOICE.ar.number : INVOICE.en.number],
    ['date', got.date, lang === 'ar' ? INVOICE.ar.date : INVOICE.en.date],
    ['total', got.total, 77500],
  ];
  const hh = header.filter(([, a, b]) => (typeof b === 'number' ? same(a, b) : String(a || '').includes(b))).length;
  const fields = ['barcode', 'qty', 'cost', 'batch', 'expiry', 'price'];
  let fh = 0, nh = 0;
  const rows = INVOICE.lines.map((want, i) => {
    const line = got.lines[i] || {};
    const hits = {};
    for (const f of fields) hits[f] = f === 'qty' || f === 'cost' || f === 'price' ? same(line[f], want[f]) : String(line[f] || '') === String(want[f]);
    fh += Object.values(hits).filter(Boolean).length;
    const nameOk = nameHit(line.name, lang === 'ar' ? want.ar : want.en);
    if (nameOk) nh++;
    return { name: line.name, priceValue: line.price, costValue: line.cost, ...hits, nameOk };
  });
  const out = {
    label, ms: got.ms, confidence: got.confidence,
    header: `${hh}/${header.length}`, fields: `${fh}/${fields.length * INVOICE.lines.length}`,
    names: `${nh}/${INVOICE.lines.length}`, headerMissing: header.filter(([, a, b]) => !(typeof b === 'number' ? same(a, b) : String(a || '').includes(b))).map(([k]) => k),
    rows,
  };
  console.log('OCR_RESULT ' + JSON.stringify(out));
  return { hh, fh, nh, out };
}

test('reads the English invoice', async ({ page, browser }) => {
  const got = await read(page, await renderInvoice(browser, 'en'), 'eng');
  const { hh, fh } = report('English', got, 'en');
  expect(got.lines.length).toBe(3);
  expect(hh).toBeGreaterThanOrEqual(3);
  expect(fh).toBeGreaterThanOrEqual(15);
});

test('reads the Arabic invoice', async ({ page, browser }) => {
  const got = await read(page, await renderInvoice(browser, 'ar'), null);
  const { hh, fh, nh } = report('Arabic', got, 'ar');
  expect(got.lines.length).toBe(3);
  expect(hh).toBeGreaterThanOrEqual(2);
  expect(fh).toBeGreaterThanOrEqual(12);
  expect(nh).toBeGreaterThanOrEqual(2);
});
