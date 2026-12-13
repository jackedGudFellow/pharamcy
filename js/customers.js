// Customer accounts: list, details with history, "pay later" balances, payments.
import { state, getCustomer, balanceOf, saveCustomer, recordPayment, removeCustomer, getSale, payOutCredit } from './store.js';
import { t, money, isAr, norm } from './i18n.js';
import { $, esc, openModal, toast, confirmBox } from './ui.js';
import { isCashier, requirePharmacist } from './staff.js';
import { accountsOn } from './cloud.js';

let selected = null, query = '';
const fmt = (iso) => new Date(iso).toLocaleString(isAr() ? 'ar-IQ' : 'en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const initials = (n) => n.split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase();

export function totalOwed() { return state.customers.reduce((s, c) => s + Math.max(0, balanceOf(c.id)), 0); }

export function renderCustomers(actions) {
  $('#custSearch').placeholder = t('chooseCustomer') + '…';
  const q = norm(query);
  const list = state.customers.filter((c) => !q || norm(c.name).includes(q) || (c.phone || '').replace(/\s/g, '').includes(q.replace(/\s/g, '')))
    .map((c) => ({ c, bal: balanceOf(c.id) })).sort((a, b) => b.bal - a.bal || a.c.name.localeCompare(b.c.name));
  $('#custTotal').innerHTML = `${t('totalOwed')}: <b>${money(totalOwed())}</b>`;
  $('#custList').innerHTML = list.map(({ c, bal }) => `
    <button class="cust-item ${selected === c.id ? 'on' : ''}" data-cust="${esc(c.id)}"><span class="avatar">${esc(initials(c.name))}</span>
      <span class="grow"><b>${esc(c.name)}</b><small>${('<bdi dir="ltr">' + esc(c.phone || '') + '</bdi>')}</small></span>${bal > 0 ? `<span class="pill out">${money(bal)}</span>` : bal < 0 ? `<span class="pill ok" title="${esc(t('inCredit'))}">+${money(-bal)}</span>` : ''}</button>`).join('')
    || `<div class="empty-note">${t('noCustomers')}</div>`;
  if (!selected && list[0]) selected = list[0].c.id;
  renderDetail(actions);
  if (!renderCustomers.bound) {
    renderCustomers.bound = true;
    $('#custSearch').addEventListener('input', (e) => { query = e.target.value; renderCustomers(actions); });
    $('#custList').addEventListener('click', (e) => { const b = e.target.closest('[data-cust]'); if (b) { selected = b.dataset.cust; renderCustomers(actions); } });
    $('#addCustomerBtn').addEventListener('click', () => openCustomerForm(null, (c) => { selected = c.id; }));
  }
}

function renderDetail(actions) {
  const box = $('#custDetail');
  const c = selected && getCustomer(selected);
  if (!c) { box.innerHTML = `<div class="empty-note">${t('noCustomers')}</div>`; return; }
  const bal = balanceOf(c.id);
  const sales = state.sales.filter((s) => s.customerId === c.id);
  const ledger = state.ledger.filter((l) => l.customerId === c.id);
  const events = [
    ...sales.map((s) => ({ at: s.at, html: `<span class="pill ${s.type === 'refund' ? 'out' : 'loc'}">${s.type === 'refund' ? t('refund') : '#' + esc(s.id)}</span><div class="grow">${s.items.map((i) => `${Math.abs(i.qty)}× ${esc(i.name)}`).join(' · ')}${s.credit ? ` <small class="rx-tag">${t('onAccount')} ${money(s.credit)}</small>` : ''}</div><b>${money(s.total)}</b>${s.type !== 'refund' && !isCashier() ? `<button class="btn sm ghost" data-return="${esc(s.id)}">${t('returnItems')}</button>` : ''}` })),
    ...ledger.filter((l) => l.type === 'payment').map((l) => ({ at: l.at, html: `<span class="pill ok">${t('payment')}</span><div class="grow"></div><b style="color:var(--ok)">−${money(-l.amount)}</b>` })),
    ...ledger.filter((l) => l.type === 'payout').map((l) => ({ at: l.at, html: `<span class="pill loc">${t('payOutCredit')}</span><div class="grow"></div><b>${money(l.amount)}</b>` })),
  ].sort((a, b) => new Date(b.at) - new Date(a.at));
  const spent = sales.reduce((s, x) => s + x.total, 0);
  box.innerHTML = `
    <div class="cd-head"><span class="avatar big">${esc(initials(c.name))}</span><div class="grow"><h3>${esc(c.name)}</h3><div class="sub">${('<bdi dir="ltr">' + esc(c.phone || '') + '</bdi>')}${c.notes ? ' · ' + esc(c.notes) : ''}</div>${c.allergies ? `<div class="allergy-tag">⚠ ${t('allergies')}: ${esc(c.allergies)}</div>` : ''}</div>
      <button class="btn ghost sm" data-edit-cust>${t('edit')}</button></div>
    <div class="kv" style="grid-template-columns:repeat(3,1fr)">
      <div data-balance><small>${bal < 0 ? t('inCredit') : t('balance')}</small><b style="color:${bal > 0 ? 'var(--danger)' : 'var(--ok)'}">${money(Math.abs(bal))}</b></div>
      <div><small>${t('salesCount')}</small><b>${sales.filter((s) => s.type !== 'refund').length}</b></div>
      <div><small>${t('revenue')}</small><b>${money(spent)}</b></div>
    </div>
    <div class="detail-actions" style="margin:0 0 14px">${bal > 0 ? `<button class="btn primary" data-pay>${t('recordPayment')}</button>` : ''}${bal < 0 ? `<span class="note" style="margin:0">${t('creditHelp')}</span>${isCashier() ? '' : `<button class="btn" data-payout>${t('payOutCredit')}</button>`}` : ''}</div>
    <h4 style="margin:0 0 6px">${t('history')}</h4>
    <div class="list" style="padding:0">${events.map((e) => `<div class="list-row"><small style="width:110px">${fmt(e.at)}</small>${e.html}</div>`).join('') || '<div class="empty-note">—</div>'}</div>`;
  box.querySelector('[data-edit-cust]').onclick = () => openCustomerForm(c);
  box.querySelector('[data-pay]')?.addEventListener('click', () => openPayment(c));
  box.querySelector('[data-payout]')?.addEventListener('click', async () => {
    if (isCashier()) { toast(t('pharmacistOnlyReturn'), 'warn', 5000); return; }
    const credit = -balanceOf(c.id);
    if (!(await confirmBox(`${t('payOutCreditQ')} ${money(credit)} — ${c.name}`, t('payOutCredit')))) return;
    const a = payOutCredit(c.id, credit); if (a) toast(`${t('payOutCredit')} · ${money(a)}`, 'ok');
  });
  box.querySelectorAll('[data-return]').forEach((b) => (b.onclick = () => {
    if (isCashier()) { toast(t('pharmacistOnlyReturn'), 'warn', 5000); return; }
    actions.onReturn(getSale(b.dataset.return));
  }));
}

export function openCustomerForm(c, onSaved) {
  const body = `<div class="fields">
    <div class="field full"><label>${t('name')} *</label><input name="name" value="${esc(c?.name || '')}" /></div>
    <div class="field"><label>${t('phone')}</label><input name="phone" inputmode="tel" value="${esc(c?.phone || '')}" /></div>
    <div class="field"><label>${t('notes')}</label><input name="notes" value="${esc(c?.notes || '')}" /></div>
    <div class="field full"><label>⚠ ${t('allergies')}</label><input name="allergies" value="${esc(c?.allergies || '')}" placeholder="${t('allergiesPh')}" /><small class="note">${t('allergiesHelp')}</small></div></div>`;
  const m = openModal({ title: c ? `${t('edit')} · ${c.name}` : t('addCustomer'), body, footer: `${c ? `<button class="btn ghost danger" data-del>${t('delete')}</button><span class="spacer"></span>` : ''}<button class="btn ghost" data-close>${t('cancel')}</button><button class="btn primary" data-ok>${t('save')}</button>` });
  const f = (n) => m.body.querySelector(`[name="${n}"]`);
  setTimeout(() => f('name').focus(), 60);
  m.el.querySelector('[data-ok]').onclick = () => {
    const name = f('name').value.trim(); if (!name) { f('name').focus(); return; }
    const saved = saveCustomer({ ...(c || {}), name, phone: f('phone').value.trim(), notes: f('notes').value.trim(), allergies: f('allergies').value.trim() });
    m.close(); onSaved?.(saved);
  };
  m.el.querySelector('[data-del]')?.addEventListener('click', async () => {
    if (accountsOn() && isCashier()) { toast(t('pharmacistOnly'), 'warn', 5000); return; }
    const bal = Math.round(balanceOf(c.id));
    if (bal !== 0) { toast(`${t(bal > 0 ? 'customerStillOwes' : 'customerHasCredit')} ${money(Math.abs(bal))}`, 'error', 7000); return; }
    if (!(await requirePharmacist('reasonDeleteCustomer'))) return;
    if (await confirmBox(`${t('delete')} ${c.name}?`, t('delete'))) { if (removeCustomer(c.id)) { selected = null; m.close(); } }
  });
}

function openPayment(c) {
  const bal = Math.max(0, balanceOf(c.id));
  const m = openModal({ title: `${t('recordPayment')} · ${c.name}`, body: `<p>${t('balance')}: <b>${money(bal)}</b></p><div class="field"><label>${t('paymentAmount')}</label><input type="number" min="0" step="250" name="amt" value="${bal}" /></div>`,
    footer: `<button class="btn ghost" data-close>${t('cancel')}</button><button class="btn primary" data-ok>${t('save')}</button>` });
  const inp = m.body.querySelector('[name=amt]'); setTimeout(() => inp.select(), 60);
  m.el.querySelector('[data-ok]').onclick = async () => {
    const v = Math.round(Number(inp.value));
    if (!(v > 0)) { m.close(); return; }
    // Paying more than is owed leaves store credit: say so before taking it.
    if (v > bal && !(await confirmBox(`${t('overpayQ')} ${money(v - bal)}`, t('keepAsCredit')))) { inp.focus(); return; }
    if (!m.el.isConnected) return;
    m.close();
    recordPayment(c.id, v); toast(`${t('payment')} · ${money(v)}${v > bal ? ` · ${t('inCredit')} ${money(v - bal)}` : ''}`, 'ok');
  };
}

// Quick picker used at checkout.
export function pickCustomer(onPick) {
  const body = document.createElement('div');
  body.innerHTML = `<div class="search-box small" style="margin-bottom:10px"><svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg><input data-q placeholder="${t('name')} / ${t('phone')}" /></div><div class="cust-list" data-list style="max-height:50vh"></div>`;
  const m = openModal({ title: t('chooseCustomer'), body, footer: `<button class="btn ghost" data-none>${t('noCustomer')}</button><span class="spacer"></span><button class="btn" data-new>＋ ${t('addCustomer')}</button>` });
  const draw = () => {
    const q = norm(body.querySelector('[data-q]').value);
    body.querySelector('[data-list]').innerHTML = state.customers.filter((c) => !q || norm(c.name).includes(q) || (c.phone || '').replace(/\s/g, '').includes(q.replace(/\s/g, '')))
      .map((c) => { const bal = balanceOf(c.id); return `<button class="cust-item" data-cust="${c.id}"><span class="avatar">${esc(initials(c.name))}</span><span class="grow"><b>${esc(c.name)}</b><small>${('<bdi dir="ltr">' + esc(c.phone || '') + '</bdi>')}</small></span>${bal > 0 ? `<span class="pill out">${money(bal)}</span>` : ''}</button>`; }).join('') || `<div class="empty-note">${t('noCustomers')}</div>`;
  };
  draw(); setTimeout(() => body.querySelector('[data-q]').focus(), 60);
  body.querySelector('[data-q]').addEventListener('input', draw);
  body.addEventListener('click', (e) => { const b = e.target.closest('[data-cust]'); if (b) { m.close(); onPick(b.dataset.cust); } });
  m.el.querySelector('[data-none]').onclick = () => { m.close(); onPick(null); };
  m.el.querySelector('[data-new]').onclick = () => { m.close(); openCustomerForm(null, (c) => onPick(c.id)); };
}
