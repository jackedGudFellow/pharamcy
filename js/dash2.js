// Dashboard extras: "needs attention" row, today-by-hour chart, sales by shelf,
// KPI trend lines and "show all" for long lists.
import { state, status, salesBetween, expiredBatches, unitById } from './store.js';
import { t, money, isAr, unitName } from './i18n.js';
import { $, $$, esc } from './ui.js';
import { shelfColor } from './themes.js';

const dayStart = (offset = 0) => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() + offset); return d; };
const fmtK = (n) => (Math.abs(n) >= 1e6 ? (n / 1e6).toFixed(1).replace(/\.0$/, '') + 'M' : Math.abs(n) >= 1000 ? Math.round(n / 1000) + 'k' : String(Math.round(n)));

// ---------- needs attention ----------
export function renderAttention(box) {
  const out = state.drugs.filter((d) => status(d) === 'out').length;
  const low = state.drugs.filter((d) => status(d) === 'low').length;
  const exp = state.drugs.filter((d) => status(d) === 'expiring').length;
  const expired = expiredBatches().length;
  const noPrice = state.drugs.filter((d) => !(d.price > 0)).length;
  const items = [
    { n: out, key: 'out', icon: '⛔', label: t('outOfStock'), tone: 'critical' },
    { n: low, key: 'low', icon: '📉', label: t('lowStock'), tone: 'warning' },
    { n: exp, key: 'expiring', icon: '⏳', label: t('expiring'), tone: 'warning' },
    { n: expired, key: 'expired', icon: '🗑', label: t('expiredStock'), tone: 'critical' },
    { n: noPrice, key: 'noprice', icon: '💲', label: t('missingPrice'), tone: 'serious' },
  ];
  const any = items.some((i) => i.n);
  box.innerHTML = any
    ? `<span class="att-title">${t('needsAttention')}</span>` + items.filter((i) => i.n).map((i, k) => `<button class="att ${i.tone}" data-att="${i.key}" style="animation-delay:${k * 50}ms"><span class="att-ic">${i.icon}</span><b>${i.n}</b><span>${esc(i.label)}</span></button>`).join('')
    : `<span class="att-ok">✓ ${t('allGood')}</span>`;
}

// ---------- KPI trend lines ----------
// Small 7-day line under a KPI value; one series, so no legend — the KPI names it.
export function sparkline(values, fmt = money) {
  const W = 120, H = 30, max = Math.max(...values, 1), min = Math.min(...values, 0);
  const x = (i) => 2 + (i * (W - 4)) / (values.length - 1);
  const y = (v) => H - 3 - ((v - min) * (H - 8)) / (max - min || 1);
  const pts = values.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  const last = values.length - 1;
  return `<svg class="spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-label="${t('last7')}"><title>${values.map(fmt).join(' · ')}</title>
    <polyline points="${pts}" /><circle cx="${x(last)}" cy="${y(values[last])}" r="2.6" /></svg>`;
}

// ---------- today by hour (cumulative takings, today vs yesterday) ----------
export function renderHourChart(box) {
  const now = new Date();
  const busy = new Set();
  const cum = (offset, untilHour) => {
    const per = Array(24).fill(0);
    salesBetween(dayStart(offset), dayStart(offset + 1)).forEach((s) => { const h = new Date(s.at).getHours(); per[h] += s.total; busy.add(h); });
    let run = 0; return per.map((v, h) => (h <= untilHour ? (run += v) : null));
  };
  const today = cum(0, now.getHours()), yest = cum(-1, 23);
  // Show the hours that had sales (with a little margin), at least 8:00–22:00.
  const active = [...busy, now.getHours()];
  const h0 = Math.max(0, Math.min(8, ...active) - 1), h1 = Math.min(23, Math.max(22, ...active));
  const hours = Array.from({ length: h1 - h0 + 1 }, (_, i) => h0 + i);
  const min = Math.min(0, ...hours.map((h) => Math.min(today[h] || 0, yest[h] || 0)));
  const max = Math.max(1, ...hours.map((h) => Math.max(today[h] || 0, yest[h] || 0)));
  const span = Math.max(1, max - min);
  const W = Math.max(320, Math.round((box.clientWidth || 720) - 20)), H = 210, L = 44, R = 14, T = 14, B = 26;
  const x = (h) => L + ((h - h0) * (W - L - R)) / (h1 - h0);
  const y = (v) => T + (H - T - B) * (1 - (v - min) / span);
  const line = (arr) => hours.filter((h) => arr[h] !== null).map((h) => `${x(h).toFixed(1)},${y(arr[h]).toFixed(1)}`).join(' ');
  const ticks = [min, min + span * 0.5, max];
  const tAt = today[now.getHours()] || 0, yAt = yest[now.getHours()] || 0;
  const pace = yAt > 0 ? Math.round(((tAt - yAt) / yAt) * 100) : null;
  const locale = isAr() ? 'ar-IQ' : 'en-GB';
  const hl = (h) => new Date(2000, 0, 1, h).toLocaleTimeString(locale, { hour: 'numeric' });
  box.innerHTML = `
    <div class="hc-top">
      <div class="hc-hero"><small>${t('takenSoFar')}</small><b>${money(tAt)}</b>${pace === null ? '' : `<span class="delta ${pace >= 0 ? 'up' : 'down'}">${pace >= 0 ? '▲' : '▼'} ${Math.abs(pace)}% ${t('vsYesterdayNow')}</span>`}</div>
      <div class="legend"><span><i class="ln today"></i>${t('today')}</span><span><i class="ln yest"></i>${t('yesterdayDay')}</span></div>
    </div>
    <div class="hc-wrap">
      <svg class="hour-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${t('todayByHour')}">
        ${ticks.map((v) => `<line class="grid" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/><text class="ax" x="${L - 6}" y="${y(v) + 4}" text-anchor="end">${fmtK(v)}</text>`).join('')}
        ${hours.filter((h) => h % 3 === 0).map((h) => `<text class="ax" x="${x(h)}" y="${H - 6}" text-anchor="middle">${hl(h)}</text>`).join('')}
        <polyline class="l-yest" points="${line(yest)}"/>
        <polyline class="l-today" points="${line(today)}"/>
        <circle class="l-dot" cx="${x(now.getHours())}" cy="${y(tAt)}" r="4.5"/>
        <line class="xhair" x1="0" x2="0" y1="${T}" y2="${H - B}" style="opacity:0"/>
        <rect class="hit" x="${L}" y="0" width="${W - L - R}" height="${H}" fill="transparent"/>
      </svg>
      <div class="hc-tip" hidden></div>
    </div>`;
  const svg = $('svg', box), tip = $('.hc-tip', box), xh = $('.xhair', box);
  const move = (ev) => {
    const r = svg.getBoundingClientRect();
    const px = ((ev.clientX - r.left) / r.width) * W;
    const h = Math.max(h0, Math.min(h1, Math.round(h0 + ((px - L) / (W - L - R)) * (h1 - h0))));
    xh.setAttribute('x1', x(h)); xh.setAttribute('x2', x(h)); xh.style.opacity = 1;
    tip.hidden = false;
    tip.innerHTML = `<b>${hl(h)}</b><div><i class="ln today"></i>${t('today')} <b>${today[h] === null ? '—' : money(today[h])}</b></div><div><i class="ln yest"></i>${t('yesterdayDay')} <b>${money(yest[h] || 0)}</b></div>`;
    const left = (x(h) / W) * r.width;
    tip.style.left = Math.min(Math.max(left, 70), r.width - 70) + 'px';
  };
  svg.addEventListener('pointermove', move);
  svg.addEventListener('pointerdown', move);
  svg.addEventListener('pointerleave', () => { tip.hidden = true; xh.style.opacity = 0; });
  // Redraw at the new width when the card is resized (window or sidebar changes).
  if (!box._ro && 'ResizeObserver' in window) {
    let w = box.clientWidth, timer;
    box._ro = new ResizeObserver(() => { if (Math.abs(box.clientWidth - w) < 30) return; w = box.clientWidth; clearTimeout(timer); timer = setTimeout(() => renderHourChart(box), 150); });
    box._ro.observe(box);
  }
}

// ---------- sales by shelf (7 days) ----------
export function renderShelfSales(box) {
  const per = {};
  salesBetween(dayStart(-6), dayStart(1)).forEach((s) => s.items.forEach((i) => {
    const d = state.drugs.find((x) => x.id === i.id); const u = d?.loc?.unit || '—';
    per[u] = (per[u] || 0) + i.price * i.qty;
  }));
  const rows = Object.entries(per).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
  const max = rows[0]?.[1] || 1, total = rows.reduce((s, [, v]) => s + v, 0) || 1;
  box.innerHTML = `<div class="list">${rows.slice(0, 8).map(([id, v], i) => {
    const u = unitById(id);
    return `<div class="list-row shelf-sale" title="${money(v)}"><span class="unit-tag" style="background:${u ? shelfColor(u, state.settings.theme) : 'var(--muted)'}">${esc(id)}</span>
      <div class="grow"><b>${esc(u ? unitName(u) : t('notOnShelf'))}</b><div class="hbar"><i style="width:${(v / max) * 100}%;animation-delay:${i * 60}ms"></i></div></div>
      <small class="num"><b>${money(v)}</b><br>${Math.round((v / total) * 100)}%</small></div>`;
  }).join('') || `<div class="empty-note">—</div>`}</div>`;
}

// ---------- long lists: show 6, then "show all" ----------
export function capLists(root, n = 6) {
  $$('.dash-grid .card > div > .list', root).forEach((list) => {
    const rows = $$(':scope > .list-row', list);
    const card = list.closest('.card');
    card.querySelector('.show-all')?.remove();
    if (rows.length <= n) return;
    const open = card.dataset.open === '1';
    rows.forEach((r, i) => { r.hidden = !open && i >= n; });
    const b = document.createElement('button');
    b.className = 'link-btn show-all';
    b.textContent = open ? t('showLess') : `${t('showAll')} (${rows.length})`;
    b.addEventListener('click', () => { card.dataset.open = open ? '0' : '1'; capLists(root, n); });
    list.after(b);
  });
}
