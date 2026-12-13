// Supplier orders: draft from low stock, send (copy text), receive into batches.
import { state, getDrug, getSupplier, saveSupplier, getOrder, saveOrder, removeOrder, receiveOrder, status, forecast, needsReorder, reorderQty, localDay } from './store.js';
import { t, money, drugName, isAr, searchDrugs } from './i18n.js';
import { $, esc, openModal, toast, confirmBox } from './ui.js';
import { isCashier } from './staff.js';

const statusPill = (s) => `<span class="pill ${s === 'received' ? 'ok' : s === 'sent' ? 'fridge' : 'loc'}">${t({ draft: 'draft', sent: 'sent', received: 'receivedSt' }[s])}</span>`;
const orderTotal = (o) => o.lines.reduce((s, l) => s + (l.cost || 0) * (l.qty || 0), 0);
const fmt = (iso) => new Date(iso).toLocaleDateString(isAr() ? 'ar-IQ' : 'en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

export function renderOrders() {
  const list = [...state.orders].sort((a, b) => ({ draft: 0, sent: 1, received: 2 }[a.status] - { draft: 0, sent: 1, received: 2 }[b.status]) || new Date(b.createdAt) - new Date(a.createdAt));
  $('#ordersGrid').innerHTML = list.map((o) => {
    const sup = getSupplier(o.supplierId);
    return `<div class="card order-card" data-order="${esc(o.id)}">
      <div class="oc-top"><b>${esc(o.id)}</b>${statusPill(o.status)}</div>
      <div class="oc-sup">${esc(sup?.name || '—')}</div>
      <div class="oc-lines">${o.lines.slice(0, 4).map((l) => `${l.qty}× ${esc(drugName(getDrug(l.drugId) || { name: '?' }))}`).join(' · ')}${o.lines.length > 4 ? ' …' : ''}</div>
      <div class="oc-foot"><small>${fmt(o.createdAt)} · ${o.lines.length} ${t('lines')}</small><b>${money(orderTotal(o))}</b></div></div>`;
  }).join('') || `<div class="empty-note">${t('noOrders')}</div>`;
  if (!renderOrders.bound) {
    renderOrders.bound = true;
    $('#ordersGrid').addEventListener('click', (e) => { const c = e.target.closest('[data-order]'); if (c) openOrder(getOrder(c.dataset.order)); });
    $('#suggestOrdersBtn').addEventListener('click', suggestOrders);
    $('#newOrderBtn').addEventListener('click', () => openOrder({ supplierId: state.suppliers[0]?.id, lines: [] }));
    $('#suppliersBtn').addEventListener('click', openSuppliers);
  }
}

// One draft per supplier with everything that is low, out, or will run out within a week.
// Pass a list of drugs to limit it to those (e.g. one shelf); a click event or nothing means everything.
export function suggestOrders(only) {
  if (isCashier()) { toast(t('pharmacistOnly'), 'warn', 5000); return; }
  const busy = new Set(state.orders.filter((o) => o.status !== 'received').flatMap((o) => o.lines.map((l) => l.drugId)));
  const groups = {};
  for (const d of Array.isArray(only) ? only : state.drugs) {
    if (busy.has(d.id)) continue;
    const f = forecast(d);
    const need = needsReorder(d) || f.daysLeft < 7;
    if (!need) continue;
    const qty = reorderQty(d);
    (groups[d.supplierId || state.suppliers[0]?.id] ||= []).push({ drugId: d.id, qty, cost: d.cost });
  }
  const ids = Object.keys(groups);
  if (!ids.length) { toast(t('nothingToOrder'), 'info'); return; }
  ids.forEach((sid) => saveOrder({ supplierId: sid, lines: groups[sid] }));
  toast(`${t('ordersCreated')} · ${ids.length}`, 'ok');
}

function orderText(o) {
  const sup = getSupplier(o.supplierId);
  return [`${t('orderMsg')} ${o.id} — ${sup?.name || ''}`, ...o.lines.map((l) => `• ${getDrug(l.drugId)?.name || '?'} × ${l.qty}`), '', `${t('appName')}`].join('\n');
}

export function openOrder(order) {
  const o = JSON.parse(JSON.stringify(order));
  const locked = o.status === 'received' || isCashier();
  const body = document.createElement('div');
  const draw = () => {
    body.innerHTML = `
      <div class="fields" style="margin-bottom:10px"><div class="field full"><label>${t('supplier')}</label>
        <select data-sup ${locked ? 'disabled' : ''}>${state.suppliers.map((s) => `<option value="${esc(s.id)}" ${s.id === o.supplierId ? 'selected' : ''}>${esc(s.name)}${s.phone ? ' · ' + esc(s.phone) : ''}</option>`).join('')}</select></div></div>
      <table class="import-table"><thead><tr><th>${t('name')}</th><th>${t('stock')}</th><th>${t('qty')}</th><th>${t('cost')}</th><th></th></tr></thead><tbody>
      ${o.lines.map((l, i) => { const d = getDrug(l.drugId); return `<tr><td>${esc(d ? drugName(d) : '?')}</td><td>${d ? d.qty : ''}</td>
        <td>${locked ? l.qty : `<input type="number" min="1" data-q="${i}" value="${l.qty}" style="width:80px">`}</td>
        <td>${locked ? money(l.cost) : `<input type="number" min="0" step="250" data-c="${i}" value="${l.cost}" style="width:110px">`}</td>
        <td>${locked ? '' : `<button class="icon-btn" data-rm="${i}">✕</button>`}</td></tr>`; }).join('')}</tbody></table>
      ${locked ? '' : `<div class="ph-search" style="position:relative;margin-top:10px;width:auto;inset:auto"><div class="search-box small"><svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg><input data-add placeholder="${t('addLine')}…" /></div><div class="results" data-res></div></div>`}
      <div class="margin-box" style="margin-top:12px;background:var(--info-soft);color:var(--info)"><small>${t('orderTotal')}</small><div class="v">${money(orderTotal(o))}</div></div>`;
  };
  draw();
  const footer = locked ? `<button class="btn ghost" data-copy>${t('copyText')}</button>`
    : `<button class="btn ghost danger" data-del>${t('delete')}</button><span class="spacer"></span><button class="btn ghost" data-copy>${t('copyText')}</button>
       ${o.status === 'draft' ? `<button class="btn" data-sent>${t('markSent')}</button>` : ''}<button class="btn" data-save>${t('save')}</button><button class="btn primary" data-recv>${t('receiveOrder')}</button>`;
  const m = openModal({ title: `${t('orderMsg')} ${o.id || ''}`, body, footer, wide: true });
  body.addEventListener('input', (e) => {
    if (e.target.matches('[data-q]')) o.lines[e.target.dataset.q].qty = Math.max(1, Math.round(Number(e.target.value) || 1));
    if (e.target.matches('[data-c]')) o.lines[e.target.dataset.c].cost = Math.max(0, Number(e.target.value) || 0);
    if (e.target.matches('[data-q],[data-c]')) body.querySelector('.margin-box .v').textContent = money(orderTotal(o));
    if (e.target.matches('[data-add]')) {
      const res = body.querySelector('[data-res]'), q = e.target.value.trim();
      const list = searchDrugs(state.drugs, q, 6);
      res.innerHTML = list.map((d) => `<div class="result" data-pick="${esc(d.id)}"><span class="swatch" style="background:${d.color}"></span><div class="r-main"><div class="r-name">${esc(drugName(d))}</div><div class="r-sub">${d.qty} ${t('units')}</div></div><div class="r-price">${money(d.cost)}</div></div>`).join('');
      res.classList.toggle('open', !!(q && list.length));
    }
  });
  body.addEventListener('change', (e) => { if (e.target.matches('[data-sup]')) o.supplierId = e.target.value; });
  body.addEventListener('click', (e) => {
    const rm = e.target.closest('[data-rm]'); if (rm) { o.lines.splice(Number(rm.dataset.rm), 1); draw(); return; }
    const pk = e.target.closest('[data-pick]');
    if (pk) { const d = getDrug(pk.dataset.pick); const ex = o.lines.find((l) => l.drugId === d.id); if (ex) ex.qty++; else o.lines.push({ drugId: d.id, qty: Math.max(1, forecast(d).suggest || d.minStock), cost: d.cost }); draw(); body.querySelector('[data-add]')?.focus(); }
  });
  const persist = (extra = {}) => saveOrder({ ...o, ...extra });
  m.el.querySelector('[data-copy]').onclick = async () => { try { await navigator.clipboard.writeText(orderText(o)); toast(t('copied'), 'ok'); } catch (_) { toast(t('copyBlocked'), 'warn'); } };
  m.el.querySelector('[data-save]')?.addEventListener('click', () => { if (o.lines.length) persist(); m.close(); });
  m.el.querySelector('[data-sent]')?.addEventListener('click', async () => { const saved = persist({ status: 'sent', sentAt: new Date().toISOString() }); try { await navigator.clipboard.writeText(orderText(saved)); toast(`${t('sent')} · ${t('copied')}`, 'ok'); } catch (_) { toast(t('sent'), 'ok'); } m.close(); });
  m.el.querySelector('[data-recv]')?.addEventListener('click', () => { const saved = persist(); m.close(); openReceive(saved); });
  m.el.querySelector('[data-del]')?.addEventListener('click', async () => { if (await confirmBox(`${t('delete')} ${o.id || ''}?`, t('delete'))) { if (o.id) removeOrder(o.id); m.close(); } });
}

// Expiry is left empty to be read off the packs: it used to be pre-filled with
// "one year from today", so an unchanged form recorded made-up dates and the
// expiry warnings / first-expiry-first-out went wrong. Required for any drug
// that has expiry dates (gauze, bandages etc. may have none).
const needsExpiry = (d) => !!d && (d.batches.some((b) => b.expiry) || !!d.expiry);
function openReceive(o) {
  const today = localDay();
  const body = `<p class="note">${t('receiveHint')} ${t('expiryFromPack')}</p>
    <div class="import-scroll"><table class="import-table"><thead><tr><th>${t('name')}</th><th>${t('qty')}</th><th>${t('batch')}</th><th>${t('expiry')}</th><th>${t('cost')}</th></tr></thead><tbody>
    ${o.lines.map((l, i) => `<tr><td>${esc(drugName(getDrug(l.drugId) || { name: '?' }))}</td>
      <td><input type="number" min="0" data-rq="${i}" value="${l.qty}" style="width:70px"></td>
      <td><input data-rb="${i}" value="" placeholder="${esc(o.id)}" style="width:110px"></td>
      <td><input type="date" data-re="${i}" value="" min="${today}" ${needsExpiry(getDrug(l.drugId)) ? 'required' : ''}></td>
      <td><input type="number" min="0" step="250" data-rc="${i}" value="${l.cost}" style="width:100px"></td></tr>`).join('')}</tbody></table></div>`;
  const m = openModal({ title: `${t('receiveOrder')} · ${o.id}`, body, wide: true, footer: `<button class="btn ghost" data-close>${t('cancel')}</button><button class="btn primary" data-ok>${t('receiveOrder')}</button>` });
  m.el.querySelector('[data-ok]').onclick = () => {
    const v = (k, i) => m.body.querySelector(`[data-${k}="${i}"]`).value;
    const lines = o.lines.map((l, i) => ({ drugId: l.drugId, qty: Math.max(0, Math.round(Number(v('rq', i)) || 0)), batch: v('rb', i).trim(), expiry: v('re', i), cost: Math.max(0, Number(v('rc', i)) || l.cost || 0) }));
    const missing = lines.findIndex((l, i) => l.qty > 0 && !l.expiry && m.body.querySelector(`[data-re="${i}"]`).required);
    if (missing >= 0) {
      const inp = m.body.querySelector(`[data-re="${missing}"]`);
      inp.classList.add('invalid'); inp.focus();
      toast(`${t('expiryNeeded')}: ${drugName(getDrug(lines[missing].drugId))}`, 'warn');
      return;
    }
    m.close();
    if (receiveOrder(o.id, lines)) toast(`${t('received')} · ${lines.reduce((s, l) => s + l.qty, 0)} ${t('units')}`, 'ok');
  };
}

function openSuppliers() {
  if (isCashier()) { toast(t('pharmacistOnly'), 'warn', 5000); return; }
  const body = document.createElement('div');
  const draw = () => {
    body.innerHTML = `<div class="list" style="padding:0">${state.suppliers.map((s) => `<div class="list-row"><div class="grow"><input data-n="${esc(s.id)}" value="${esc(s.name)}" aria-label="${esc(t('supplier'))}"></div><div style="width:40%"><input data-p="${esc(s.id)}" value="${esc(s.phone || '')}" placeholder="${esc(t('phone'))}"></div><small style="width:70px;text-align:end">${state.drugs.filter((d) => d.supplierId === s.id).length} ${t('lines')}</small></div>`).join('')}</div>
      <button class="btn" data-addsup style="margin-top:10px">＋ ${t('addSupplier')}</button>`;
  };
  draw();
  const m = openModal({ title: t('suppliers'), body, footer: `<button class="btn primary" data-close>${t('doneEditing')}</button>` });
  body.addEventListener('change', (e) => {
    const n = e.target.dataset.n, p = e.target.dataset.p;
    if (n) saveSupplier({ ...getSupplier(n), name: e.target.value.trim() || getSupplier(n).name });
    if (p) saveSupplier({ ...getSupplier(p), phone: e.target.value.trim() });
  });
  body.addEventListener('click', (e) => { if (e.target.closest('[data-addsup]')) { saveSupplier({ name: t('supplier') + ' ' + (state.suppliers.length + 1), phone: '' }); draw(); body.querySelector('[data-n]:last-of-type'); } });
}
