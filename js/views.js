// Inventory table and profit dashboard.
import { state, status, daysToExpiry, locLabel, salesBetween, forecast, expiredBatches, writeOff, writeOffAllExpired, needsReorder, reorderQty, sellable } from './store.js';
import { totalOwed } from './customers.js';
import { t, money, drugName, searchDrugs, isAr } from './i18n.js';
import { esc, $, openModal, toast } from './ui.js';
import { statusPill } from './dialogs.js';
import { requirePharmacist, isCashier } from './staff.js';
import { renderAttention, renderHourChart, renderShelfSales, sparkline, capLists } from './dash2.js';

// ---------- inventory ----------
const inv = { q: '', filter: 'all', sort: 'name', dir: 1 };
export function setInvFilter(f) { inv.filter = f; inv.q = ''; }

export function matchesFilter(d, f) {
  const s = status(d);
  if (f === 'low') return s === 'low' || s === 'out';
  if (f === 'out') return s === 'out';
  if (f === 'expiring') return s === 'expiring' || s === 'expired';
  if (f === 'fridge') return d.fridge;
  if (f === 'rx') return d.rx;
  if (f === 'noprice') return !(d.price > 0);
  return true;
}

export function filterChips(active) {
  return ['all', 'low', 'expiring', 'out', 'fridge', 'rx', 'noprice'].map((f) => {
    const n = f === 'all' ? state.drugs.length : state.drugs.filter((d) => matchesFilter(d, f)).length;
    if (f === 'noprice' && !n && active !== f) return '';
    const label = { all: t('all'), low: t('lowStock'), expiring: t('expiring'), out: t('outOfStock'), fridge: t('fridge'), rx: t('rx'), noprice: t('missingPrice') }[f];
    return `<button class="chip-btn ${active === f ? 'on' : ''}" data-filter="${f}">${esc(label)} · ${n}</button>`;
  }).join('');
}

export function renderInventory(actions) {
  $('#invSearch').placeholder = t('searchPlaceholder');
  $('#invFilters').innerHTML = filterChips(inv.filter);
  let rows = inv.q ? searchDrugs(state.drugs, inv.q, 999) : [...state.drugs];
  rows = rows.filter((d) => matchesFilter(d, inv.filter));
  const key = {
    name: (d) => drugName(d).toLowerCase(), barcode: (d) => d.barcode || '', loc: (d) => locLabel(d.loc), qty: (d) => d.qty,
    cost: (d) => d.cost, price: (d) => d.price, margin: (d) => (d.price ? (d.price - d.cost) / d.price : 0), expiry: (d) => daysToExpiry(d),
  }[inv.sort];
  if (!inv.q) rows.sort((a, b) => (key(a) > key(b) ? 1 : key(a) < key(b) ? -1 : 0) * inv.dir);
  const th = (k, label, cls = '') => `<th data-sort="${k}" class="${inv.sort === k ? 'sorted' : ''} ${cls}">${esc(label)} ${inv.sort === k ? (inv.dir > 0 ? '↑' : '↓') : ''}</th>`;
  $('#invTable').innerHTML = `
    <thead><tr>${th('name', t('name'))}${th('barcode', t('barcode'))}${th('loc', t('location'))}${th('qty', t('stock'))}${th('cost', t('cost'), 'fin')}${th('price', t('price'))}${th('margin', t('margin'), 'fin')}${th('expiry', t('expiry'))}<th>${t('status')}</th><th></th></tr></thead>
    <tbody>${rows.map((d) => {
      const pct = Math.min(100, (d.qty / Math.max(1, d.minStock * 4)) * 100);
      const s = status(d); const col = s === 'out' ? 'var(--danger)' : s === 'low' ? 'var(--warn)' : 'var(--ok)';
      const days = daysToExpiry(d);
      return `<tr data-id="${esc(d.id)}">
        <td><div class="t-name"><span class="swatch" style="background:${d.color}"></span><div><b>${esc(drugName(d))}</b><small>${esc(d.generic || '')}${d.rx ? ' · Rx' : ''}${d.fridge ? ' · ❄' : ''}</small></div></div></td>
        <td class="num">${esc(d.barcode || '—')}</td>
        <td><span class="pill loc">${esc(locLabel(d.loc))}</span></td>
        <td class="num"><b>${d.qty}</b><div class="stockbar"><i style="width:${pct}%;background:${col}"></i></div></td>
        <td class="num fin">${money(d.cost)}</td>
        <td class="num"><b>${money(d.price)}</b></td>
        <td class="num ok-text fin">${d.price ? Math.round(((d.price - d.cost) / d.price) * 100) : 0}%</td>
        <td class="num">${esc(d.expiry || '—')}<br><small style="color:var(--muted)">${Number.isFinite(days) ? `${days} ${t('days')}` : ''}</small></td>
        <td>${statusPill(d)}</td>
        <td>${d.loc ? `<button class="icon-btn" data-walk-to="${esc(d.id)}" title="${esc(t('walk'))}" aria-label="${esc(t('walk'))}"><svg viewBox="0 0 24 24"><circle cx="13" cy="4" r="2"/><path d="M10 21l2-6 3 3v3M9 12l1-4 4 1 2 3 3 1M10 8l-3 2v3"/></svg></button>` : ''}<button class="icon-btn" data-locate="${esc(d.id)}" title="${esc(t('locate'))}" aria-label="${esc(t('locate'))}"><svg viewBox="0 0 24 24"><path d="M12 22s7-6.2 7-12a7 7 0 1 0-14 0c0 5.8 7 12 7 12z"/><circle cx="12" cy="10" r="2.5"/></svg></button>${isCashier() ? '' : `<button class="icon-btn" data-edit="${esc(d.id)}" title="${esc(t('edit'))}" aria-label="${esc(t('edit'))}"><svg viewBox="0 0 24 24"><path d="M4 20h4L19 9l-4-4L4 16z"/></svg></button>`}</td>
      </tr>`;
    }).join('')}</tbody>`;
  if (!rows.length) $('#invTable').innerHTML += `<tbody><tr><td colspan="10" class="empty-note">${t('noResults')}</td></tr></tbody>`;
  if (!renderInventory.bound) {
    renderInventory.bound = true;
    // Rebuilding the whole table on every key can take longer than a reader's
    // gap between keys, which would split the scan. One rebuild after a short
    // quiet period keeps up with typing and leaves a scan burst uninterrupted.
    let invTimer = 0;
    $('#invSearch').addEventListener('input', (e) => {
      inv.q = e.target.value;
      clearTimeout(invTimer);
      invTimer = setTimeout(() => renderInventory(actions), 100);
    });
    $('#invFilters').addEventListener('click', (e) => { const b = e.target.closest('[data-filter]'); if (b) { inv.filter = b.dataset.filter; renderInventory(actions); } });
    $('#invTable').addEventListener('click', (e) => {
      const th = e.target.closest('[data-sort]');
      if (th) { const k = th.dataset.sort; inv.dir = inv.sort === k ? -inv.dir : 1; inv.sort = k; renderInventory(actions); return; }
      const loc = e.target.closest('[data-locate]'); if (loc) return actions.onLocate(loc.dataset.locate);
      const wk = e.target.closest('[data-walk-to]'); if (wk) return actions.onWalk?.(wk.dataset.walkTo);
      const ed = e.target.closest('[data-edit]'); if (ed) return actions.onEdit(ed.dataset.edit);
      const tr = e.target.closest('tr[data-id]'); if (tr) actions.onOpen(tr.dataset.id);
    });
  }
}

// ---------- dashboard ----------
const dayStart = (offset = 0) => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() + offset); return d; };
const sum = (arr, f) => arr.reduce((s, x) => s + f(x), 0);

// cutoff limits the day to a clock time, so "yesterday" can be compared fairly
// with "so far today".
export function todayStats(offset = 0, cutoff) {
  let end = dayStart(offset + 1);
  if (cutoff && cutoff < end) end = cutoff;
  const sales = salesBetween(dayStart(offset), end);
  const revenue = sum(sales, (s) => s.total), cost = sum(sales, (s) => s.cost), profit = sum(sales, (s) => s.profit);
  return { sales, revenue, cost, profit, items: sum(sales, (s) => sum(s.items, (i) => i.qty)), count: sales.filter((s) => s.type !== 'refund').length, margin: revenue ? (profit / revenue) * 100 : 0 };
}

export function renderDashboard(actions) {
  const a = todayStats(0), b = todayStats(-1, new Date(Date.now() - 864e5));
  const locale0 = isAr() ? 'ar-IQ' : 'en-GB';
  $('#dashNote').textContent = `${t('today')} · ${new Date().toLocaleDateString(locale0, { weekday: 'long', day: 'numeric', month: 'long' })} · ${t('soFarToday')} (${new Date().toLocaleTimeString(locale0, { hour: '2-digit', minute: '2-digit' })})`;
  const delta = (x, y) => (y > 0 ? Math.round(((x - y) / y) * 100) : null);
  const week = Array.from({ length: 7 }, (_, i) => todayStats(i - 6));
  const kpi = (label, val, d, color, spark = '', cls = '') => `<div class="card kpi ${cls}" style="--k:${color}"><small>${esc(label)}</small><div class="v">${val}</div>${d === null ? '' : `<div class="delta ${d >= 0 ? 'up' : 'down'}">${d >= 0 ? '▲' : '▼'} ${Math.abs(d)}% <span style="color:var(--muted);font-weight:500">${t('sameTime')}</span></div>`}${spark}</div>`;
  $('#kpis').innerHTML = [
    kpi(t('revenue') + ' · ' + t('today'), money(a.revenue), delta(a.revenue, b.revenue), '#2563eb', sparkline(week.map((w) => w.revenue))),
    kpi(t('cost'), money(a.cost), null, '#64748b', '', 'fin'),
    kpi(t('profit'), money(a.profit), delta(a.profit, b.profit), '#16a34a', sparkline(week.map((w) => w.profit)), 'fin'),
    kpi(t('margin'), Math.round(a.margin) + '%', null, '#0d9488', '', 'fin'),
    kpi(t('salesCount'), a.count, delta(a.count, b.count), '#9333ea', sparkline(week.map((w) => w.count), String)),
    kpi(t('itemsSold'), a.items, delta(a.items, b.items), '#ea580c', sparkline(week.map((w) => w.items), String)),
    kpi(t('losses'), money(lossesThisMonth()), null, '#e11d48'),
    kpi(t('totalOwed'), money(totalOwed()), null, '#d97706'),
  ].join('');

  // 7-day revenue / profit chart (hand-built SVG).
  const days = Array.from({ length: 7 }, (_, i) => todayStats(i - 6));
  const max = Math.max(1, ...days.map((d) => Math.max(0, d.revenue, d.profit)));
  const W = 700, H = 220, pad = 28, bw = (W - pad * 2) / 7;
  const fmtK = (n) => (Math.abs(n) >= 1000 ? Math.round(n / 1000) + 'k' : n);
  const locale = isAr() ? 'ar-IQ' : 'en-US';
  const showProfit = !isCashier();
  const bars = days.map((d, i) => {
    const x = pad + i * bw + bw * 0.18, w = bw * 0.64;
    const h1 = Math.max(0, ((H - 50) * d.revenue) / max), h2 = Math.max(0, ((H - 50) * d.profit) / max);
    const label = dayStart(i - 6).toLocaleDateString(locale, { weekday: 'short' });
    return `<rect class="bar" x="${x}" y="${H - 24 - h1}" width="${w}" height="${h1}" rx="6" fill="var(--accent-soft)" style="animation-delay:${i * 50}ms"><title>${money(d.revenue)}</title></rect>
      ${showProfit ? `<rect class="bar fin" x="${x + w * 0.2}" y="${H - 24 - h2}" width="${w * 0.6}" height="${h2}" rx="4" fill="var(--accent)" style="animation-delay:${i * 50 + 120}ms"><title>${money(d.profit)}</title></rect>` : ''}
      <text x="${x + w / 2}" y="${H - 6}" text-anchor="middle">${esc(label)}</text>
      <text x="${x + w / 2}" y="${H - 30 - h1}" text-anchor="middle">${fmtK(d.revenue)}</text>`;
  }).join('');
  $('#chart7').innerHTML = `<div class="legend"><span><i style="background:var(--accent-soft)"></i>${t('revenue')}</span>${showProfit ? `<span class="fin"><i style="background:var(--accent)"></i>${t('profit')}</span>` : ''}</div><div class="chart"><svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">${bars}</svg></div>`;

  // Top sellers (7 days)
  const counts = {};
  salesBetween(dayStart(-6), dayStart(1)).forEach((s) => s.items.forEach((i) => { counts[i.id] = (counts[i.id] || 0) + i.qty; }));
  const top = Object.entries(counts).sort((x, y) => y[1] - x[1]).slice(0, 6);
  const topMax = top[0]?.[1] || 1;
  $('#topSellers').innerHTML = `<div class="list">${top.map(([id, n], i) => {
    const d = state.drugs.find((x) => x.id === id); if (!d) return '';
    return `<div class="list-row" data-open="${esc(id)}" style="cursor:pointer"><b style="width:18px;color:var(--muted)">${i + 1}</b><div class="grow"><b>${esc(drugName(d))}</b><div class="hbar"><i style="width:${(n / topMax) * 100}%;animation-delay:${i * 60}ms"></i></div></div><small>${n} ${t('sold')}</small></div>`;
  }).join('') || `<div class="empty-note">—</div>`}</div>`;

  const low = state.drugs.filter(needsReorder).sort((x, y) => sellable(x) - sellable(y)); // includes drugs whose stock has all expired
  $('#reorderList').innerHTML = `<div class="list">${low.map((d) => `<div class="list-row" data-open="${esc(d.id)}" style="cursor:pointer"><span class="swatch" style="background:${d.color};height:24px;width:6px"></span><div class="grow"><b>${esc(drugName(d))}</b><br><small>${sellable(d)} / ${d.minStock} · ${esc(locLabel(d.loc))}</small></div>${statusPill(d)}<b class="num">${t('suggested')} ${reorderQty(d)}</b></div>`).join('') || `<div class="empty-note">✓</div>`}</div>`;

  // Forecast: what will run out within 10 days at the current pace.
  const runOut = state.drugs.map((d) => ({ d, f: forecast(d) })).filter(({ d, f }) => d.qty > 0 && f.daysLeft < 10).sort((x, y) => x.f.daysLeft - y.f.daysLeft);
  $('#runningOutList').innerHTML = `<div class="list">${runOut.map(({ d, f }) => `<div class="list-row" data-open="${esc(d.id)}" style="cursor:pointer"><span class="swatch" style="background:${d.color};height:24px;width:6px"></span><div class="grow"><b>${esc(drugName(d))}</b><br><small>${f.perDay.toFixed(1)} ${t('perDay')} · ${d.qty} ${t('units')}</small></div><span class="pill ${f.daysLeft < 4 ? 'out' : 'low'}">~${Math.max(0, Math.round(f.daysLeft))} ${t('days')}</span></div>`).join('') || `<div class="empty-note">✓</div>`}</div>`;

  const slow = state.drugs.map((d) => ({ d, f: forecast(d) })).filter(({ d, f }) => d.qty > 0 && (f.lastSold === null || f.lastSold >= 30)).sort((x, y) => y.d.qty * y.d.cost - x.d.qty * x.d.cost);
  $('#slowList').innerHTML = `<div class="list">${slow.map(({ d, f }) => `<div class="list-row" data-open="${esc(d.id)}" style="cursor:pointer"><span class="swatch" style="background:${d.color};height:24px;width:6px"></span><div class="grow"><b>${esc(drugName(d))}</b><br><small>${f.lastSold === null ? t('neverSold') : `${t('lastSold')} ${f.lastSold} ${t('daysAgo')}`}</small></div><small>${d.qty} ${t('units')}<span class="fin"> · ${money(d.qty * d.cost)}</span></small></div>`).join('') || `<div class="empty-note">✓</div>`}</div>`;

  const expired = expiredBatches();
  $('#writeOffAllBtn').hidden = !expired.length || isCashier();
  $('#expiredList').innerHTML = `<div class="list">${expired.map(({ d, b }) => `<div class="list-row"><span class="swatch" style="background:${d.color};height:24px;width:6px"></span><div class="grow"><b>${esc(drugName(d))}</b><br><small>${t('batch')} ${esc(b.batch)} · ${esc(b.expiry)} · ${b.qty} ${t('units')}</small></div><small class="fin">${money(b.qty * d.cost)}</small>${isCashier() ? '' : `<button class="btn sm danger" data-wo="${esc(d.id)}|${esc(b.id)}">${t('writeOff')}</button>`}</div>`).join('') || `<div class="empty-note">✓</div>`}</div>`;

  const exp = state.drugs.filter((d) => daysToExpiry(d) <= (state.settings.expiryDays || 60)).sort((x, y) => daysToExpiry(x) - daysToExpiry(y));
  $('#expiringList').innerHTML = `<div class="list">${exp.map((d) => { const dd = daysToExpiry(d); return `<div class="list-row" data-open="${esc(d.id)}" style="cursor:pointer"><span class="swatch" style="background:${d.color};height:24px;width:6px"></span><div class="grow"><b>${esc(drugName(d))}</b><br><small>${t('batch')} ${esc(d.batch || '—')} · ${d.qty} ${t('units')}</small></div><span class="pill ${dd < 0 ? 'expired' : 'expiring'}">${dd} ${t('days')}</span></div>`; }).join('') || `<div class="empty-note">✓</div>`}</div>`;

  const rxSales = state.sales.filter((s) => s.rx).slice(-10).reverse();
  $('#rxList').innerHTML = `<div class="list">${rxSales.map((s) => `<div class="list-row"><small style="width:110px">${new Date(s.at).toLocaleString(locale, { hour: '2-digit', minute: '2-digit', day: 'numeric', month: 'short' })}</small><div class="grow"><b>${esc(s.rx.doctor)}</b>${s.rx.patient ? ` → ${esc(s.rx.patient)}` : ''}${s.rx.ref ? ` <small>#${esc(s.rx.ref)}</small>` : ''}<br><small>${s.items.map((i) => `${i.qty}× ${esc(i.name)}`).join(' · ')}</small></div></div>`).join('') || `<div class="empty-note">—</div>`}</div>`;

  const audit = [...state.audit].reverse().slice(0, 12);
  $('#auditList').innerHTML = `<div class="list">${audit.map((x) => `<div class="list-row"><small style="width:120px">${new Date(x.at).toLocaleString(locale, { hour: '2-digit', minute: '2-digit', day: 'numeric', month: 'short' })}</small><b style="width:70px">${esc(x.action)}</b><div class="grow">${esc(x.detail)}</div></div>`).join('') || `<div class="empty-note">—</div>`}</div>`;

  renderAttention($('#attention'));
  renderHourChart($('#hourChart'));
  renderShelfSales($('#shelfSales'));
  capLists($('#view-dashboard'));

  if (!renderDashboard.bound) {
    renderDashboard.bound = true;
    $('#attention').addEventListener('click', (e) => { const b = e.target.closest('[data-att]'); if (b) actions.onFilter?.(b.dataset.att); });
    $('#view-dashboard').addEventListener('click', (e) => { const r = e.target.closest('[data-open]'); if (r) actions.onOpen(r.dataset.open); });
    $('#eodBtn').addEventListener('click', openEodReport);
    $('#writeOffAllBtn').addEventListener('click', async () => { if (!(await requirePharmacist('reasonWriteOff'))) return; const n = writeOffAllExpired(); toast(`${t('writtenOff')} · ${n}`, 'ok'); });
    $('#view-dashboard').addEventListener('click', async (e) => { const w = e.target.closest('[data-wo]'); if (w) { if (!(await requirePharmacist('reasonWriteOff'))) return; const [d, b] = w.dataset.wo.split('|'); writeOff(d, b, undefined, 'expired'); toast(t('writtenOff'), 'ok'); } });
  }
}

export function lossesThisMonth() {
  const m = new Date(); m.setDate(1); m.setHours(0, 0, 0, 0);
  return state.writeoffs.filter((w) => new Date(w.at) >= m).reduce((s, w) => s + w.value, 0);
}

// ---------- end-of-day report ----------
export function openEodReport() {
  const a = todayStats(0);
  const locale = isAr() ? 'ar-IQ' : 'en-GB';
  const disc = sum(a.sales, (s) => s.discount || 0);
  const byCat = {}, byItem = {};
  a.sales.forEach((s) => s.items.forEach((i) => {
    const d = state.drugs.find((x) => x.id === i.id);
    const c = d?.category || '—';
    byCat[c] = byCat[c] || { rev: 0, profit: 0, n: 0 };
    byCat[c].rev += i.price * i.qty; byCat[c].profit += (i.price - i.cost) * i.qty; byCat[c].n += i.qty;
    byItem[i.name] = (byItem[i.name] || 0) + i.qty;
  }));
  const rx = a.sales.filter((s) => s.rx);
  // Items sold and then returned the same day net to 0: leave them out
  // (they showed as "top sellers" with 0 units).
  const cats = Object.entries(byCat).filter(([, v]) => v.n > 0 || v.rev).sort((x, y) => y[1].rev - x[1].rev);
  const top = Object.entries(byItem).filter(([, q]) => q > 0).sort((x, y) => y[1] - x[1]).slice(0, 8);
  const date = new Date().toLocaleDateString(locale, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  const body = `<div class="report">
    <div class="sub" style="color:var(--muted)">${esc(date)} · ${new Date().toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })}</div>
    <div class="kv">
      <div><small>${t('revenue')}</small><b>${money(a.revenue)}</b></div>
      <div class="fin"><small>${t('cost')}</small><b>${money(a.cost)}</b></div>
      <div class="fin"><small>${t('profit')}</small><b style="color:var(--ok)">${money(a.profit)}</b></div>
      <div><small>${t('salesCount')}</small><b>${a.count}</b></div>
      <div><small>${t('itemsSold')}</small><b>${a.items}</b></div>
      <div><small>${t('discounts')}</small><b>${money(disc)}</b></div>
    </div>
    <h4>${t('byCategory')}</h4>
    <div class="list" style="padding:0">${cats.map(([c, v]) => `<div class="list-row"><div class="grow"><b>${esc(c)}</b> <small>${v.n} ${t('units')}</small></div><span>${money(v.rev)}</span><small class="fin" style="color:var(--ok);width:110px;text-align:end">+${money(v.profit)}</small></div>`).join('') || '<div class="empty-note">—</div>'}</div>
    <h4>${t('topSellers')}</h4>
    <div class="list" style="padding:0">${top.map(([n, q]) => `<div class="list-row"><div class="grow">${esc(n)}</div><b>${q}</b></div>`).join('') || '<div class="empty-note">—</div>'}</div>
    <h4>${t('rxLog')} (${rx.length})</h4>
    <div class="list" style="padding:0">${rx.map((s) => `<div class="list-row"><div class="grow"><b>${esc(s.rx.doctor)}</b>${s.rx.patient ? ` → ${esc(s.rx.patient)}` : ''}<br><small>${s.items.map((i) => `${i.qty}× ${esc(i.name)}`).join(' · ')}</small></div></div>`).join('') || '<div class="empty-note">—</div>'}</div>
  </div>`;
  const text = [
    `${t('eodReport')} — ${date}`,
    `${t('revenue')}: ${money(a.revenue)}`, ...(isCashier() ? [] : [`${t('cost')}: ${money(a.cost)}`, `${t('profit')}: ${money(a.profit)}`]),
    `${t('salesCount')}: ${a.count} · ${t('itemsSold')}: ${a.items} · ${t('discounts')}: ${money(disc)}`,
    '', `${t('byCategory')}:`, ...cats.map(([c, v]) => `  ${c}: ${money(v.rev)}${isCashier() ? '' : ` (+${money(v.profit)})`}`),
    '', `${t('topSellers')}:`, ...top.map(([n, q]) => `  ${n} × ${q}`),
    '', `${t('rxLog')}: ${rx.length}`,
  ].join('\n');
  const m = openModal({ title: t('eodReport'), body, wide: true, footer: `<button class="btn ghost" data-copy>${t('copyText')}</button><button class="btn primary" data-print>${t('print')}</button>` });
  m.el.querySelector('[data-copy]').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(text); toast(t('copied'), 'ok'); } catch (_) { toast(t('copyBlocked'), 'warn'); }
  });
  m.el.querySelector('[data-print]').addEventListener('click', () => {
    document.getElementById('printArea').innerHTML = `<h2>${esc(t('appName'))} — ${esc(t('eodReport'))}</h2>${body}`;
    window.print();
  });
}
