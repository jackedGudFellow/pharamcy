// Two printed supplier invoices, rendered to PNG in the test browser. The app
// tests upload these like a photo from a phone, so the OCR path is exercised
// without committing binary fixtures or calling any service.
export const INVOICE = {
  supplier: 'Al-Rafidain Pharma',
  supplierAr: 'شركة الرافدين للأدوية',
  en: { number: 'INV-2026-045', date: '2026-11-20', total: '77,500' },
  ar: { number: 'INV-2026-046', date: '2026-11-20', total: '٧٧٬٥٠٠' },
  lines: [
    { barcode: '6281001100015', en: 'Panadol 500mg', ar: 'بنادول ٥٠٠ ملغ', qty: 20, cost: '1,750', price: '2,500', batch: 'PN2512', expiry: '2027-10-31' },
    { barcode: '5000456012345', en: 'Brufen 400mg', ar: 'بروفين ٤٠٠ ملغ', qty: 10, cost: '2,000', price: '3,000', batch: 'BR2601', expiry: '2027-06-30' },
    { barcode: '6291109999998', en: 'Zentra 20mg', ar: 'زينترا ٢٠ ملغ', qty: 5, cost: '4,500', price: '6,000', batch: 'NX2602', expiry: '2028-01-31' },
  ],
};

export function invoiceHtml(lang = 'en') {
  const ar = lang === 'ar';
  const data = ar ? INVOICE.ar : INVOICE.en;
  const rows = INVOICE.lines.map((l) => ar ? `
    <tr><td>${l.barcode}</td><td>${l.ar}</td><td>${l.qty}</td><td>${l.cost}</td><td>${l.batch}</td><td>${l.expiry}</td><td>${l.price}</td></tr>` : `
    <tr><td>${l.barcode}</td><td>${l.en}</td><td>${l.qty}</td><td>${l.cost}</td><td>${l.batch}</td><td>${l.expiry}</td><td>${l.price}</td></tr>`).join('');
  const head = ar
    ? ['الباركود', 'اسم الدواء', 'الكمية', 'سعر الشراء', 'الدفعة', 'الانتهاء', 'سعر البيع']
    : ['Barcode', 'Drug name', 'Qty', 'Unit cost', 'Batch', 'Expiry', 'Sale price'];
  return `<!doctype html><html lang="${lang}" dir="${ar ? 'rtl' : 'ltr'}"><head><meta charset="utf-8"><style>
    * { box-sizing: border-box; }
    body { margin: 0; background: #fff; color: #111; font-family: "Segoe UI", Tahoma, Arial, sans-serif; }
    .sheet { width: 940px; min-height: 720px; padding: 42px 46px; position: relative; }
    .top { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 3px solid #111; padding-bottom: 18px; }
    .brand { font-size: 30px; font-weight: 700; }
    .sub { font-size: 15px; color: #444; margin-top: 4px; }
    .doc { text-align: ${ar ? 'left' : 'right'}; }
    .doc b { display: block; font-size: 24px; letter-spacing: .04em; }
    .doc span { font-size: 14px; color: #444; }
    .meta { display: grid; grid-template-columns: 1.4fr 1fr 1fr; gap: 20px; margin: 24px 0 22px; }
    .meta small { display: block; font-size: 13px; color: #555; text-transform: uppercase; letter-spacing: .03em; margin-bottom: 4px; }
    .meta b { font-size: 19px; }
    table { width: 100%; border-collapse: collapse; font-size: 18px; }
    th, td { border: 0; border-bottom: 1px solid #ccc; padding: 14px 12px; text-align: ${ar ? 'right' : 'left'}; }
    th { background: #fff; font-size: 18px; font-weight: 600; white-space: nowrap; border-bottom: 2px solid #333; }
    td:nth-child(1), td:nth-child(3), td:nth-child(4), td:nth-child(6), td:nth-child(7) { font-variant-numeric: tabular-nums; white-space: nowrap; }
    td:nth-child(3) { text-align: center; }
    .total { margin-top: 22px; display: flex; justify-content: ${ar ? 'flex-start' : 'flex-end'}; gap: 24px; align-items: baseline; font-size: 22px; }
    .total small { font-size: 15px; color: #444; }
    .foot { position: absolute; bottom: 26px; ${ar ? 'right' : 'left'}: 46px; font-size: 13px; color: #555; }
  </style></head><body><section class="sheet">
    <div class="top">
      <div><div class="brand">${ar ? INVOICE.supplierAr : INVOICE.supplier}</div><div class="sub">${ar ? 'تجارة الأدوية بالجملة · بغداد' : 'Wholesale medicines · Baghdad'}</div></div>
      <div class="doc"><b>${ar ? 'فاتورة مجهز' : 'SUPPLIER INVOICE'}</b><span>${ar ? 'نسخة أصلية' : 'Original copy'}</span></div>
    </div>
    <div class="meta">
      <div><small>${ar ? 'المجهز' : 'Supplier'}</small><b>${ar ? INVOICE.supplierAr : INVOICE.supplier}</b></div>
      <div><small>${ar ? 'رقم الفاتورة' : 'Invoice No'}</small><b>${data.number}</b></div>
      <div><small>${ar ? 'التاريخ' : 'Date'}</small><b>${data.date}</b></div>
    </div>
    <table><colgroup><col style="width:18%"><col style="width:20%"><col style="width:12%"><col style="width:13%"><col style="width:12%"><col style="width:13%"><col style="width:12%"></colgroup><thead><tr>${head.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table>
    <div class="total"><small>${ar ? 'المجموع الكلي' : 'Grand Total'}</small><b>${data.total} ${ar ? 'د.ع' : 'IQD'}</b></div>
    <div class="foot">${ar ? 'شكراً لتعاملكم معنا' : 'Thank you for your business'} · ${data.number}</div>
  </section></body></html>`;
}

export async function renderInvoice(browser, lang) {
  const context = await browser.newContext({ viewport: { width: 980, height: 780 }, deviceScaleFactor: 2 });
  const page = await context.newPage();
  await page.setContent(invoiceHtml(lang));
  const png = await page.locator('.sheet').screenshot({ type: 'png' });
  await context.close();
  return png;
}
