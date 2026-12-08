// Returns: pick what comes back from a past sale; stock returns to its batch.
import { refundSale, returnedQty, getSale, refundToAccount, refundLimit } from './store.js';
import { t, money, isAr } from './i18n.js';
import { $, esc, openModal, toast } from './ui.js';
import { requirePharmacist, isCashier } from './staff.js';

export async function openReturn(sale) {
  if (!sale || sale.type === 'refund') return;
  if (isCashier()) { toast(t('pharmacistOnlyReturn'), 'warn', 5000); return; }
  if (!(await requirePharmacist('reasonRefund'))) return;
  const factor = sale.total + (sale.discount || 0) ? sale.total / (sale.total + (sale.discount || 0)) : 1;
  const lines = sale.items.map((i) => ({ ...i, max: i.qty - returnedQty(sale, i.id), take: 0 }));
  const body = document.createElement('div');
  const draw = () => {
    const refund = Math.min(lines.reduce((s, l) => s + Math.round(l.price * factor) * l.take, 0), refundLimit(sale));
    // On a pay-later sale part of the refund only cancels what the customer still
    // owes; the cashier must hand back just the rest in cash.
    const acct = refundToAccount(sale, refund), cash = refund - acct;
    body.innerHTML = `
      <div class="sub" style="color:var(--muted);margin-bottom:8px">#${esc(sale.id)} · ${new Date(sale.at).toLocaleString(isAr() ? 'ar-IQ' : 'en-GB')}</div>
      <div class="list" style="padding:0">${lines.map((l, i) => `
        <div class="list-row"><div class="grow"><b>${esc(l.name)}</b><br><small>${l.qty} × ${money(l.price)}${l.qty - l.max ? ` · ${l.qty - l.max} ${t('alreadyReturned')}` : ''}</small></div>
          ${l.max > 0 ? `<div class="stepper"><button data-dec="${i}">−</button><span>${l.take}</span><button data-inc="${i}">+</button></div><button class="link-btn" data-all="${i}">${l.max}</button>` : `<span class="pill loc">✓</span>`}</div>`).join('')}</div>
      <div class="field" style="margin-top:12px"><label>${t('reason')}</label><input data-reason value="${esc(body.dataset.reason || '')}" /></div>
      ${acct > 0
        ? `<div class="margin-box" style="margin-top:12px;background:var(--warn-soft);color:var(--warn)"><small>${t('cashBack')}</small><div class="v" data-cash-back>${money(cash)}</div></div>
           <div class="note" style="margin-top:6px" data-off-account>${t('offAccount')}: <b>${money(acct)}</b> · ${t('refundTotal')} ${money(refund)}</div>`
        : `<div class="margin-box" style="margin-top:12px;background:var(--warn-soft);color:var(--warn)"><small>${sale.method === 'card' ? `💳 ${t('refundToCard')}` : t('refundAmount')}</small><div class="v" data-cash-back>${money(refund)}</div></div>`}`;
  };
  draw();
  const m = openModal({ title: t('returnTitle'), body, footer: `<button class="btn ghost" data-close>${t('cancel')}</button><button class="btn primary" data-ok>${t('returnItems')}</button>` });
  body.addEventListener('input', (e) => { if (e.target.matches('[data-reason]')) body.dataset.reason = e.target.value; });
  body.addEventListener('click', (e) => {
    const inc = e.target.closest('[data-inc]'), dec = e.target.closest('[data-dec]'), all = e.target.closest('[data-all]');
    if (inc) { const l = lines[inc.dataset.inc]; l.take = Math.min(l.max, l.take + 1); }
    else if (dec) { const l = lines[dec.dataset.dec]; l.take = Math.max(0, l.take - 1); }
    else if (all) { const l = lines[all.dataset.all]; l.take = l.max; }
    else return;
    draw();
  });
  $('[data-ok]', m.el).onclick = () => {
    const picked = lines.filter((l) => l.take > 0).map((l) => ({ id: l.id, qty: l.take }));
    if (!picked.length) { toast(t('returnTitle') + ' — 0', 'warn'); return; }
    const r = refundSale(sale.id, picked, body.dataset.reason || '');
    m.close();
    if (r) toast(r.creditReduced
      ? `${t('returnDone')} · ${t('cashBack')} ${money(-r.total - r.creditReduced)} · ${t('offAccount')} ${money(r.creditReduced)}`
      : `${t('returnDone')} · ${money(-r.total)}`, 'ok', 5000);
  };
}

export function openReturnById(id) {
  const s = getSale(String(id).trim().toUpperCase()) || getSale(String(id).trim());
  if (!s || s.type === 'refund') { toast(t('saleNotFound'), 'warn'); return; }
  openReturn(s);
}
