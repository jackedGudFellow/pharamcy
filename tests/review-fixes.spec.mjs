// Fixes from the 2026-12-10 review: customer debt, invoice prices, month-only
// expiry dates and the bulk price editor's history.
import { test, expect } from './fixtures.mjs';

async function openTill(page) {
  await page.goto('/');
  await expect(page.locator('#drugGrid .drug-card').first()).toBeVisible({ timeout: 15000 });
}
const S = (page, fn, arg) => page.evaluate(async ([src, a]) => { const s = await import('/js/store.js'); return (0, eval)(src)(s, a); }, [fn.toString(), arg]);

test('a customer who owes money, or is owed credit, cannot be deleted; at zero it is, with an audit line', async ({ page }) => {
  await openTill(page);
  const r = await S(page, async (s) => {
    const c = s.saveCustomer({ name: 'Owes Money' });
    const d = s.state.drugs.find((x) => s.sellable(x) > 2 && x.price > 0);
    s.checkout([{ id: d.id, qty: 1 }], 0, { customerId: c.id, credit: d.price });
    const owed = s.balanceOf(c.id);
    const refused = s.removeCustomer(c.id);
    const stillThere = !!s.getCustomer(c.id);
    s.recordPayment(c.id, owed);
    const removed = s.removeCustomer(c.id);
    return { owed, refused, stillThere, removed, gone: !s.getCustomer(c.id), audit: s.state.audit.at(-1) };
  });
  expect(r.owed).toBeGreaterThan(0);
  expect(r.refused).toBe(false);
  expect(r.stillThere).toBe(true);
  expect(r.removed).toBe(true);
  expect(r.gone).toBe(true);
  expect(r.audit.action).toBe('customer-delete');
});

test('the delete button explains the debt instead of deleting', async ({ page }) => {
  await openTill(page);
  await S(page, async (s) => {
    const c = s.saveCustomer({ name: 'Zed Debtor' });
    const d = s.state.drugs.find((x) => s.sellable(x) > 2 && x.price > 0);
    s.checkout([{ id: d.id, qty: 1 }], 0, { customerId: c.id, credit: d.price });
    await s.saved();
  });
  await page.locator('.nav-btn[data-view="customers"]').click();
  await page.locator('.cust-item', { hasText: 'Zed Debtor' }).click();
  const edit = page.locator('[data-edit-cust], [data-edit]').first();
  if (await edit.count()) await edit.click();
  const del = page.locator('.modal-wrap.open [data-del]');
  test.skip(!(await del.count()), 'customer editor not reachable from this layout');
  await del.click();
  await expect(page.locator('#toasts')).toContainText('still owes');
  expect(await S(page, (s) => s.state.customers.some((c) => c.name === 'Zed Debtor'))).toBe(true);
});

test('an invoice that jumps a price or sells below cost asks first; a new drug needs its sale price', async ({ page }) => {
  await openTill(page);
  const r = await S(page, (s) => {
    const d = s.state.drugs.find((x) => x.cost > 0 && x.price > x.cost && x.barcode);
    const before = { cost: d.cost, price: d.price };
    const draft = (lines) => ({ supplierName: 'Price Test Supplier', number: 'PT-' + Math.random().toString(36).slice(2, 7), lines });
    // A misread cost ten times too high: refused until checked, nothing booked.
    const jump = s.confirmInvoice(draft([{ drugId: d.id, name: d.name, qty: 2, cost: d.cost * 10 }]));
    const untouched = s.getDrug(d.id).cost === before.cost;
    // A new medicine with no sale price: refused, with its name.
    const fresh = s.confirmInvoice(draft([{ name: 'Brand New Syrup', qty: 3, cost: 1000 }]));
    // After the person confirms the prices, it books.
    const ok = s.confirmInvoice(draft([{ drugId: d.id, name: d.name, qty: 2, cost: d.cost * 10 }]), { pricesChecked: true });
    // A normal delivery at the usual cost goes straight through.
    const e = s.state.drugs.find((x) => x.id !== d.id && x.cost > 0 && x.price > x.cost);
    const plain = s.confirmInvoice(draft([{ drugId: e.id, name: e.name, qty: 1, cost: e.cost }]));
    return { jump, untouched, fresh, ok: ok.ok, cost: s.getDrug(d.id).cost, want: before.cost * 10, plain: plain.ok };
  });
  expect(r.jump.ok).toBe(false);
  expect(r.jump.error).toBe('prices');
  expect(r.jump.warnings.map((w) => w.kind)).toEqual(expect.arrayContaining(['cost', 'loss']));
  expect(r.untouched).toBe(true);
  expect(r.fresh.error).toBe('newPrice');
  expect(r.fresh.lines).toEqual(['Brand New Syrup']);
  expect(r.ok).toBe(true);
  expect(r.cost).toBe(r.want);
  expect(r.plain).toBe(true);
});

test('month-only expiry dates mean the end of that month, in invoices and spreadsheets', async ({ page }) => {
  await openTill(page);
  const r = await page.evaluate(async () => {
    const p = await import('/js/invoice-parse.js'), imp = await import('/js/importer.js');
    return {
      inv: ['06/2027', 'EXP 06-2027', '2028-02', '6/27', '30/06/2027'].map((x) => p.parseDate(x)),
      header: p.parseDate('2026-11-0', { monthYear: false }),
      sheet: ['06/2027', '2027-06', '15/06/2027'].map((x) => imp.parseCellDate(x)),
      loose: p.parseLoose('6281001100015 Panadol 20 1,750 PN2512 06/2027 2,500')[0]?.expiry,
    };
  });
  expect(r.inv).toEqual(['2027-06-30', '2027-06-30', '2028-02-29', '2027-06-30', '2027-06-30']);
  expect(r.header).toBe('');
  expect(r.sheet).toEqual(['2027-06-30', '2027-06-30', '2027-06-15']);
  expect(r.loose).toBe('2027-06-30');
});

test('the bulk price editor writes each change to the drug price history', async ({ page }) => {
  await openTill(page);
  const h = await S(page, (s) => {
    const d = s.state.drugs.find((x) => x.price > 0);
    const n = (d.priceHistory || []).length;
    s.setPrices([{ id: d.id, cost: d.cost, price: d.price + 250 }]);
    const last = d.priceHistory.at(-1);
    return { added: d.priceHistory.length - n, last };
  });
  expect(h.added).toBe(1);
  expect(h.last.price - h.last.oldPrice).toBe(250);
});

// Readings the CI machine's OCR produced for the Arabic sample: the barcode
// lost (just "5") and one digit of the strength missing. The drug word plus
// the line's cost still finds Brufen 400mg (not its syrup); an unknown word
// finds nothing.
test('an invoice line with a lost barcode still matches by its drug word and cost', async ({ page }) => {
  await openTill(page);
  const r = await page.evaluate(async () => {
    const { matchFor } = await import('/js/invoice.js');
    const m = (line) => { const x = matchFor(line); return x.drug ? `${x.drug.id}:${x.how}` : 'none'; };
    return [
      m({ name: 'بروفين ٠٠ ملغ', barcode: '5', qty: 10, cost: 2000, price: 3000 }),
      m({ name: 'بروفين ٠٠ ملغ', barcode: '5', qty: 10, cost: 0, price: 0 }),
      m({ name: 'نزينترا ٠١ ملغ', barcode: '6291109999998', qty: 5, cost: 4500, price: 6000 }),
      m({ name: 'x', barcode: '5000456012345', codes: ['5000456012345'], qty: 1, cost: 1, price: 1 }),
    ];
  });
  expect(r).toEqual(['d04:name', 'none', 'none', 'd04:barcode']);
});
