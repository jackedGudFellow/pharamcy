// Printable receipt: shop header with logo, items, totals, a QR code of the sale
// number (scan it later to find the sale for a return), in English and/or Arabic.
import qrcode from '../vendor/qrcode.mjs';
import { state, getDrug, getCustomer } from './store.js';
import { esc } from './ui.js';

const L = {
  en: { total: 'Total', discount: 'Discount', paid: 'Paid', change: 'Change', onAccount: 'On account', customer: 'Customer', sale: 'Sale', qty: 'Qty', item: 'Item', amount: 'Amount', thanks: 'Thank you — get well soon', rx: 'Prescribed by', scan: 'Scan for returns', cashier: 'Cashier', card: 'Paid by card' },
  ar: { total: 'الإجمالي', discount: 'الخصم', paid: 'المدفوع', change: 'الباقي', onAccount: 'على الحساب', customer: 'الزبون', sale: 'فاتورة', qty: 'الكمية', item: 'الصنف', amount: 'المبلغ', thanks: 'شكراً لكم — مع تمنياتنا بالشفاء', rx: 'وصفة من', scan: 'امسح للإرجاع', cashier: 'الكاشير', card: 'مدفوع بالبطاقة' },
};

// QR payload the app recognises when scanned back.
export const saleQrText = (id) => `P3D-SALE:${id}`;
export const saleIdFromScan = (code) => { const m = /^P3D-SALE:(\S+)$/i.exec(String(code || '').trim()); return m ? m[1] : null; };

export function qrSvg(text, px = 104) {
  const q = qrcode(0, 'M'); q.addData(text); q.make();
  const n = q.getModuleCount(), quiet = 2, size = n + quiet * 2;
  let d = '';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) d += `M${c + quiet},${r + quiet}h1v1h-1z`;
  return `<svg class="rc-qr" viewBox="0 0 ${size} ${size}" width="${px}" height="${px}" shape-rendering="crispEdges"><rect width="${size}" height="${size}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
}

const fmt = (n, lang) => `${Math.round(n).toLocaleString(lang === 'ar' ? 'ar-IQ' : 'en-US')} ${lang === 'ar' ? 'د.ع' : 'IQD'}`;
const nm = (i, lang) => { const d = getDrug(i.id); return (lang === 'ar' && d?.nameAr) || d?.name || i.name; };

export function receiptHTML(sale, uiLang = 'en') {
  const s = state.settings;
  const both = s.receiptBoth !== false;
  const langs = both ? (uiLang === 'ar' ? ['ar', 'en'] : ['en', 'ar']) : [uiLang];
  const [a, b] = langs;
  // "Label · التسمية" when printing both languages.
  const lab = (k) => esc(b ? `${L[a][k]} · ${L[b][k]}` : L[a][k]);
  const shopName = (uiLang === 'ar' && s.shopNameAr) || s.shopName || (uiLang === 'ar' ? 'صيدلية' : 'Pharmacy');
  const other = b && (b === 'ar' ? s.shopNameAr : s.shopName);
  const when = new Date(sale.at);
  const date = when.toLocaleString(uiLang === 'ar' ? 'ar-IQ' : 'en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  const row = (label, val, cls = '') => `<div class="rc-row ${cls}"><span>${label}</span><span>${val}</span></div>`;
  const items = sale.items.filter((i) => i.qty > 0);
  return `<div class="receipt" dir="${uiLang === 'ar' ? 'rtl' : 'ltr'}">
    <div class="rc-head">
      ${s.shopLogo ? `<img class="rc-logo" src="${esc(s.shopLogo)}" alt="">` : ''}
      <div class="rc-shop">${esc(shopName)}</div>${other && other !== shopName ? `<div class="rc-shop2">${esc(other)}</div>` : ''}
      ${s.shopAddress ? `<div class="rc-sub">${esc(s.shopAddress)}</div>` : ''}
      ${s.shopPhone ? `<div class="rc-sub"><bdi dir="ltr">☎ ${esc(s.shopPhone)}</bdi></div>` : ''}
    </div>
    <div class="rc-meta"><span>${lab('sale')} <b>#${esc(sale.id)}</b></span><span>${esc(date)}</span></div>
    ${sale.by ? `<div class="rc-meta"><span>${lab('cashier')}: ${esc(sale.by)}</span></div>` : ''}
    <div class="rc-items">
      <div class="rc-irow rc-ihead"><span>${lab('item')}</span><span>${esc(L[a].qty)}</span><span>${esc(L[a].amount)}</span></div>
      ${items.map((i) => `<div class="rc-irow"><span>${esc(nm(i, a))}${b && nm(i, b) !== nm(i, a) ? `<small>${esc(nm(i, b))}</small>` : ''}<small>${fmt(i.price, a)}</small></span><span>${i.qty}</span><span>${fmt(i.price * i.qty, a)}</span></div>`).join('')}
    </div>
    ${sale.discount ? row(lab('discount'), '−' + fmt(sale.discount, a)) : ''}
    ${row(lab('total'), `<b>${fmt(sale.total, a)}</b>`, 'rc-total')}
    ${sale.paid ? row(lab('paid'), fmt(sale.paid, a)) + row(lab('change'), fmt(Math.max(0, sale.paid - sale.total), a)) : ''}
    ${sale.method === 'card' ? row(lab('card'), fmt(sale.total - (sale.credit || 0), a)) : ''}
    ${sale.credit ? row(lab('onAccount'), fmt(sale.credit, a)) : ''}
    ${sale.customerId ? row(lab('customer'), esc(getCustomer(sale.customerId)?.name || '')) : ''}
    ${sale.rx ? row(lab('rx'), esc(sale.rx.doctor)) : ''}
    <div class="rc-foot">
      ${qrSvg(saleQrText(sale.id))}
      <div><small>${lab('scan')}</small>
        <div class="rc-thanks">${esc(s.receiptNote || L[a].thanks)}</div>${b && !s.receiptNote ? `<div class="rc-thanks2">${esc(L[b].thanks)}</div>` : ''}</div>
    </div>
  </div>`;
}

// Shrinks a chosen logo to a small data URL so it fits in saved settings.
export function readLogo(file, max = 220) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onerror = reject;
    fr.onload = () => {
      const img = new Image();
      img.onerror = reject;
      img.onload = () => {
        const k = Math.min(1, max / Math.max(img.width, img.height));
        const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        resolve(c.toDataURL('image/png'));
      };
      img.src = fr.result;
    };
    fr.readAsDataURL(file);
  });
}
