// End-of-day cash count: what should be in the drawer vs what was counted.
import { state, cashSince, closings, closeDay } from './store.js';
import { t, money, isAr } from './i18n.js';
import { $, $$, esc, openModal, toast } from './ui.js';

const NOTES = [50000, 25000, 10000, 5000, 1000, 500, 250];

export function openCashCount() {
  const last = closings()[closings().length - 1];
  const from = last ? new Date(last.at) : (() => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; })();
  const c = cashSince(from);
  const locale = isAr() ? 'ar-IQ' : 'en-GB';
  const counts = Object.fromEntries(NOTES.map((n) => [n, 0]));
  let float = last?.leave ?? state.settings.defaultFloat ?? 0;

  const body = document.createElement('div');
  body.className = 'cash';
  body.innerHTML = `
    <div class="sub" style="color:var(--muted)">${t('since')} ${esc(from.toLocaleString(locale, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }))}${last ? ` (${t('lastCount')})` : ''}</div>
    <div class="cash-grid">
      <div class="cash-col">
        <h4>${t('expectedInDrawer')}</h4>
        <div class="cash-line"><span>${t('openingFloat')}</span><input type="number" min="0" step="250" data-float value="${float || ''}" placeholder="0" /></div>
        <div class="cash-line"><span>+ ${t('cashSales')}</span><b>${money(c.sales)}</b></div>
        <div class="cash-line"><span>+ ${t('debtPayments')}</span><b>${money(c.payments)}</b></div>
        <div class="cash-line"><span>− ${t('refundsPaid')}</span><b>${money(c.refunds)}</b></div>
        ${c.card ? `<div class="cash-line muted" data-card-total><span>${t('cardSales')}</span><b>${money(c.card)}</b></div>` : ''}
        <div class="cash-line total"><span>${t('expected')}</span><b data-expected></b></div>
      </div>
      <div class="cash-col">
        <h4>${t('countTheDrawer')}</h4>
        <div class="notes">${NOTES.map((n) => `<label class="note-row"><span class="note-chip">${n.toLocaleString(isAr() ? 'ar-IQ' : 'en-US')}</span><span>×</span><input type="number" min="0" step="1" inputmode="numeric" data-note="${n}" placeholder="0" /><b data-sub="${n}">0</b></label>`).join('')}</div>
        <div class="cash-line"><span>${t('orTypeTotal')}</span><input type="number" min="0" step="250" data-total placeholder="0" /></div>
      </div>
    </div>
    <div class="cash-result" data-result></div>
    <div class="fields" style="margin-top:10px">
      <div class="field"><label>${t('leaveForTomorrow')}</label><input type="number" min="0" step="250" data-leave value="${float || ''}" placeholder="0" /></div>
      <div class="field"><label>${t('note')}</label><input data-note-text placeholder="${t('cashNotePh')}" /></div>
    </div>
    ${closings().length ? `<h4 style="margin:16px 0 6px">${t('pastCounts')}</h4><div class="list" style="padding:0">${closings().slice(-7).reverse().map((z) => `<div class="list-row"><small style="width:120px">${esc(new Date(z.at).toLocaleString(locale, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }))}</small><div class="grow">${esc(z.by || '')}${z.note ? ` · <small>${esc(z.note)}</small>` : ''}</div><small>${money(z.counted)}</small><span class="pill ${z.diff === 0 ? 'loc' : z.diff > 0 ? 'low' : 'out'}">${z.diff === 0 ? t('exactCount') : (z.diff > 0 ? '+' : '−') + money(Math.abs(z.diff))}</span></div>`).join('')}</div>` : ''}`;

  const m = openModal({ title: t('cashCount'), body, wide: true, footer: `<button class="btn ghost" data-close>${t('cancel')}</button><button class="btn primary" data-close-day>${t('closeDay')}</button>` });
  let typedTotal = null;
  const floatVal = () => Math.max(0, Number($('[data-float]', body).value) || 0);
  const expected = () => floatVal() + c.net;
  const counted = () => (typedTotal !== null ? typedTotal : NOTES.reduce((s, n) => s + n * counts[n], 0));
  const draw = () => {
    $('[data-expected]', body).textContent = money(expected());
    NOTES.forEach((n) => { $(`[data-sub="${n}"]`, body).textContent = money(n * counts[n]); });
    const diff = counted() - expected();
    const any = typedTotal !== null || NOTES.some((n) => counts[n]);
    $('[data-result]', body).innerHTML = any
      ? `<div class="cr ${diff === 0 ? 'ok' : diff > 0 ? 'over' : 'short'}"><div><small>${t('counted')}</small><b>${money(counted())}</b></div><div><small>${t('expected')}</small><b>${money(expected())}</b></div>
          <div class="cr-diff"><small>${diff === 0 ? t('exactCount') : diff > 0 ? t('over') : t('cashShort')}</small><b>${diff === 0 ? '✓' : (diff > 0 ? '+' : '−') + money(Math.abs(diff))}</b></div></div>`
      : `<div class="empty-note">${t('countHint')}</div>`;
  };
  body.addEventListener('input', (e) => {
    const n = e.target.dataset.note;
    if (n) { counts[n] = Math.max(0, Math.floor(Number(e.target.value) || 0)); typedTotal = null; $('[data-total]', body).value = ''; }
    if (e.target.matches('[data-total]')) {
      typedTotal = e.target.value === '' ? null : Math.max(0, Number(e.target.value) || 0);
      if (typedTotal !== null) { NOTES.forEach((k) => { counts[k] = 0; const inp = $(`[data-note="${k}"]`, body); if (inp) inp.value = ''; }); }
    }
    draw();
  });
  // Enter jumps to the next note box.
  body.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || !e.target.matches('input')) return;
    e.preventDefault(); const all = $$('input', body); all[all.indexOf(e.target) + 1]?.focus();
  });
  $('[data-close-day]', m.el).addEventListener('click', () => {
    if (typedTotal === null && !NOTES.some((n) => counts[n])) { toast(t('countHint'), 'warn'); return; }
    const rec = {
      from: from.toISOString(), float: floatVal(),
      sales: c.sales, payments: c.payments, refunds: c.refunds,
      expected: expected(), counted: counted(), diff: counted() - expected(),
      notes: typedTotal === null ? { ...counts } : undefined,
      leave: Math.max(0, Number($('[data-leave]', body).value) || 0), note: $('[data-note-text]', body).value.trim() || undefined,
    };
    closeDay(rec);
    m.close();
    const d = rec.diff;
    toast(d === 0 ? `${t('dayClosed')} · ${t('exactCount')} ✓` : `${t('dayClosed')} · ${d > 0 ? t('over') : t('cashShort')} ${money(Math.abs(d))}`, d === 0 ? 'ok' : 'warn', 5000);
  });
  draw();
  setTimeout(() => $('[data-note="50000"]', body)?.focus(), 80);
}
