// Sales-screen helpers: quick-sale tiles, parked sales, bulk pricing and alternatives.
import { state, setSetting, getDrug, quickTiles, togglePin, setPrices, alternatives, sellable, locLabel, getCustomer } from './store.js';
import { t, money, drugName, isAr, searchDrugs } from './i18n.js';
import { $, $$, esc, toast, openModal } from './ui.js';
import { requirePharmacist, isCashier } from './staff.js';

// ---------- quick-sale tiles ----------
export function renderQuickTiles(box) {
  const tiles = quickTiles(12);
  // Missing prices are shown on the Dashboard ("Needs attention") and on the
  // Inventory "Set prices" button, not here: the till needs the room for the cart.
  const hidden = !!state.settings.quickHidden;
  box.classList.toggle('collapsed', hidden);
  box.innerHTML = (tiles.length
    ? `<div class="qt-head"><span>${t('quickSale')}</span><small>${t('quickHint')}</small><button class="link-btn" data-qt-toggle>${hidden ? t('show') : t('hide')}</button></div>
       <div class="qt-grid">${tiles.map(({ d, pinned }, i) => {
        const out = sellable(d) <= 0;
        return `<button class="qt ${out ? 'is-out' : ''}" data-qt="${esc(d.id)}" style="--c:${d.color};animation-delay:${i * 22}ms" title="${esc(drugName(d))}">
          ${pinned ? '<span class="qt-pin">📌</span>' : ''}
          <span class="qt-name">${esc(drugName(d))}</span>
          <span class="qt-price">${money(d.price)}</span>
        </button>`;
      }).join('')}</div>`
    : '');
}

export function bindQuickTiles(box, { onAdd, onPrices }) {
  let pressTimer = null, longPressed = false;
  const pin = (id) => { const d = getDrug(id); if (!d) return; const on = togglePin(id); toast(`${drugName(d)}: ${on ? t('pinned') : t('unpinned')}`, 'info'); };
  box.addEventListener('click', (e) => {
    if (e.target.closest('[data-set-prices]')) return onPrices();
    if (e.target.closest('[data-qt-toggle]')) { setSetting('quickHidden', !state.settings.quickHidden); renderQuickTiles(box); return; }
    const b = e.target.closest('[data-qt]'); if (!b) return;
    if (longPressed) { longPressed = false; return; }
    b.classList.remove('tap'); void b.offsetWidth; b.classList.add('tap');
    onAdd(b.dataset.qt);
  });
  // Right-click (computer) or press-and-hold (phone) pins / unpins a tile.
  box.addEventListener('contextmenu', (e) => { const b = e.target.closest('[data-qt]'); if (!b) return; e.preventDefault(); pin(b.dataset.qt); });
  box.addEventListener('touchstart', (e) => {
    const b = e.target.closest('[data-qt]'); if (!b) return;
    longPressed = false;
    pressTimer = setTimeout(() => { longPressed = true; pin(b.dataset.qt); navigator.vibrate?.(30); }, 550);
  }, { passive: true });
  ['touchend', 'touchmove', 'touchcancel'].forEach((ev) => box.addEventListener(ev, () => clearTimeout(pressTimer), { passive: true }));
}

// ---------- parked sales ----------
export function renderParkedBar(box) {
  const list = state.parked || [];
  const locale = isAr() ? 'ar-IQ' : 'en-GB';
  box.hidden = !list.length;
  box.innerHTML = list.length
    ? `<span class="pk-label"><svg class="ic-pause" viewBox="0 0 24 24"><path d="M9 5v14M15 5v14"/></svg> ${t('parked')}</span>${list.map((p) => {
      const items = p.cart.reduce((s, c) => s + c.qty, 0);
      const total = p.cart.reduce((s, c) => s + (getDrug(c.id)?.price || 0) * c.qty, 0);
      const who = p.customerId ? getCustomer(p.customerId)?.name : p.label;
      return `<button class="pk" data-resume="${esc(p.id)}"><b>${esc(who || new Date(p.at).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' }))}</b><small>${items} ${t('items')} · ${money(total)}</small></button>`;
    }).join('')}`
    : '';
}

// Asks for an optional name to tell parked sales apart.
export function askParkLabel(defaultLabel = '') {
  return new Promise((resolve) => {
    let done = false;
    const m = openModal({
      title: t('parkSale'),
      body: `<p style="margin-top:0">${t('parkIntro')}</p><div class="field full"><label>${t('parkLabel')}</label><input name="label" value="${esc(defaultLabel)}" placeholder="${t('parkLabelPh')}" /></div>`,
      footer: `<button class="btn ghost" data-close>${t('cancel')}</button><button class="btn primary" data-ok><svg class="ic-pause" viewBox="0 0 24 24"><path d="M9 5v14M15 5v14"/></svg> ${t('parkSale')}</button>`,
      onClose: () => { if (!done) resolve(null); },
    });
    const inp = m.body.querySelector('input');
    setTimeout(() => inp.focus(), 60);
    const ok = () => { done = true; resolve({ label: inp.value.trim() }); m.close(); };
    $('[data-ok]', m.el).addEventListener('click', ok);
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); ok(); } });
  });
}

// ---------- bulk pricing ----------
export async function openPricing({ onlyMissing } = {}) {
  if (isCashier()) { toast(t('pharmacistOnly'), 'warn', 5000); return; }
  if (!(await requirePharmacist('reasonPrices'))) return;
  const missing = () => state.drugs.filter((d) => !(d.price > 0));
  let mode = (onlyMissing ?? missing().length > 0) ? 'missing' : 'all';
  let q = '';
  const edits = new Map(); // id -> {cost, price}
  const val = (d, k) => (edits.has(d.id) ? edits.get(d.id)[k] : d[k]);

  const body = document.createElement('div');
  body.className = 'pricing';
  body.innerHTML = `
    <div class="pr-top">
      <div class="seg" data-mode><button data-m="missing">${t('missingPrice')} <em data-mc></em></button><button data-m="all">${t('allDrugs')}</button></div>
      <div class="search-box small"><svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg><input data-q placeholder="${t('searchPlaceholder')}" /></div>
    </div>
    <div class="pr-markup"><span>${t('fillFromCost')}</span>${[20, 30, 40, 50].map((p) => `<button class="chip-btn" data-mk="${p}">+${p}%</button>`).join('')}<small>${t('fillFromCostHint')}</small></div>
    <div class="pr-list" data-list></div>`;
  const m = openModal({
    title: t('setPrices'), body, wide: true,
    footer: `<span class="pr-count" data-count></span><span class="spacer"></span><button class="btn ghost" data-close>${t('cancel')}</button><button class="btn primary" data-save>${t('savePrices')}</button>`,
  });

  const rows = () => {
    let list = mode === 'missing' ? state.drugs.filter((d) => !(d.price > 0) || edits.has(d.id)) : state.drugs;
    if (q) list = searchDrugs(list, q, 999);
    else list = [...list].sort((a, b) => drugName(a).localeCompare(drugName(b)));
    return list;
  };
  const marginOf = (c, p) => (p > 0 ? Math.round(((p - c) / p) * 100) : null);
  const render = () => {
    $$('[data-m]', body).forEach((b) => b.classList.toggle('on', b.dataset.m === mode));
    $('[data-mc]', body).textContent = missing().length;
    const list = rows();
    $('[data-list]', body).innerHTML = list.length ? `
      <div class="pr-row pr-headrow"><span>${t('name')}</span><span>${t('cost')}</span><span>${t('price')}</span><span>${t('margin')}</span></div>
      ${list.map((d) => {
        const c = val(d, 'cost'), p = val(d, 'price'), mg = marginOf(c, p);
        return `<div class="pr-row ${edits.has(d.id) ? 'changed' : ''} ${p > 0 ? '' : 'empty'}" data-id="${esc(d.id)}">
          <div class="pr-name"><span class="swatch" style="background:${d.color}"></span><div><b>${esc(drugName(d))}</b><small>${esc(d.generic || '')}${d.confirm ? ` · <span class="pill low">${t('checkName')}</span>` : ''}</small></div></div>
          <input type="number" inputmode="numeric" min="0" step="250" data-k="cost" value="${c || ''}" placeholder="0" />
          <input type="number" inputmode="numeric" min="0" step="250" data-k="price" value="${p || ''}" placeholder="—" />
          <span class="pr-margin ${mg === null ? '' : mg < 0 ? 'neg' : mg < 15 ? 'low' : 'ok'}">${mg === null ? '—' : mg + '%'}</span>
        </div>`;
      }).join('')}` : `<div class="empty-note">${mode === 'missing' ? '✓ ' + t('allPriced') : t('noResults')}</div>`;
    $('[data-count]', m.el).textContent = edits.size ? `${t('changed')}: ${edits.size}` : '';
  };
  const setEdit = (id, k, v) => {
    const d = getDrug(id);
    const e = edits.get(id) || { cost: d.cost, price: d.price };
    e[k] = Math.max(0, Number(v) || 0);
    if (e.cost === d.cost && e.price === d.price) edits.delete(id); else edits.set(id, e);
  };

  $('[data-mode]', body).addEventListener('click', (e) => { const b = e.target.closest('[data-m]'); if (b) { mode = b.dataset.m; render(); } });
  $('[data-q]', body).addEventListener('input', (e) => { q = e.target.value.trim(); render(); });
  $('[data-list]', body).addEventListener('input', (e) => {
    const inp = e.target.closest('input[data-k]'); if (!inp) return;
    const row = inp.closest('[data-id]');
    setEdit(row.dataset.id, inp.dataset.k, inp.value);
    const d = getDrug(row.dataset.id), mg = marginOf(val(d, 'cost'), val(d, 'price'));
    const el = $('.pr-margin', row);
    el.textContent = mg === null ? '—' : mg + '%';
    el.className = `pr-margin ${mg === null ? '' : mg < 0 ? 'neg' : mg < 15 ? 'low' : 'ok'}`;
    row.classList.toggle('changed', edits.has(d.id));
    $('[data-count]', m.el).textContent = edits.size ? `${t('changed')}: ${edits.size}` : '';
  });
  // Enter moves to the next box, like a spreadsheet.
  $('[data-list]', body).addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || !e.target.matches('input[data-k]')) return;
    e.preventDefault();
    const all = $$('input[data-k]', body); const i = all.indexOf(e.target);
    (all[i + 1] || all[i]).focus(); all[i + 1]?.select();
  });
  $('.pr-markup', body).addEventListener('click', (e) => {
    const b = e.target.closest('[data-mk]'); if (!b) return;
    const pct = Number(b.dataset.mk); let n = 0;
    for (const d of rows()) {
      const c = val(d, 'cost');
      if (c > 0 && !(val(d, 'price') > 0)) { setEdit(d.id, 'price', Math.ceil((c * (1 + pct / 100)) / 250) * 250); n++; }
    }
    render();
    toast(n ? `${t('pricesFilled')}: ${n}` : t('needCostFirst'), n ? 'ok' : 'warn');
  });
  $('[data-save]', m.el).addEventListener('click', () => {
    const n = setPrices([...edits.entries()].map(([id, v]) => ({ id, ...v })));
    m.close();
    toast(n ? `${t('pricesSaved')}: ${n}` : t('noChanges'), n ? 'ok' : 'info');
  });
  render();
  setTimeout(() => $('input[data-k="cost"]', body)?.focus(), 80);
}

// ---------- out of stock: try one of these ----------
export function openAlternatives(drug, { onAdd, onLocate, onDetail }) {
  // Grouped by how the active ingredients compare with the missing drug:
  //   exact   — the same ingredients;
  //   partial — only some of them (named: what's missing);
  //   more    — all of them plus other medicines;
  //   other   — a different mix that shares the main ingredient.
  // (Before, anything not identical was filed under "contain other medicines
  // too", even plain paracetamol offered for paracetamol + caffeine.)
  const parts = (d) => new Set((d.generic || '').toLowerCase().split(/\s*(?:\+|,|&|\/| and | with )\s*/).map((s) => s.trim()).filter(Boolean));
  const want = parts(drug);
  const RANK = { exact: 0, partial: 1, more: 2, other: 3 };
  const alts = alternatives(drug).filter((a) => sellable(a) > 0 && a.price > 0)
    .map((a) => {
      const have = parts(a);
      const missing = [...want].filter((x) => !have.has(x)), extra = [...have].filter((x) => !want.has(x));
      const kind = !missing.length && !extra.length ? 'exact' : !extra.length ? 'partial' : !missing.length ? 'more' : 'other';
      return { a, kind, missing };
    })
    .sort((x, y) => RANK[x.kind] - RANK[y.kind] || (x.a.price - y.a.price));
  const HEAD = { exact: t('altIntro'), partial: t('altPartial'), more: t('altCombos'), other: t('altOther') };
  let lastKind = null;
  const body = `
    <div class="alt-hero"><span class="swatch" style="background:${drug.color}"></span><div><b>${esc(drugName(drug))}</b><small>${esc(drug.generic || '')}</small></div><span class="pill out">${t('outOfStock')}</span></div>
    ${alts.length ? `<div class="alt-cards">${alts.map(({ a, kind, missing }) => {
      const diff = a.price - drug.price;
      const divider = kind !== lastKind ? ((lastKind = kind), `<div class="${kind === 'exact' ? 'alt-intro' : 'alt-divider'}" data-alt-group="${kind}">${HEAD[kind]}</div>`) : '';
      const note = missing.length ? `<small class="alt-missing">${t('altWithout')}: ${esc(missing.join(', '))}</small>` : '';
      return divider + `<div class="alt-card ${kind === 'exact' ? '' : 'combo'}" data-alt="${esc(a.id)}" data-kind="${kind}" style="--c:${a.color}">
        <div class="ac-main"><b>${esc(drugName(a))}</b><small>${esc(a.generic || '')}</small>${note}
          <div class="ac-meta"><span class="pill loc">📍 ${esc(locLabel(a.loc))}</span><span>${sellable(a)} ${t('units')}</span>
          ${drug.price > 0 && diff ? `<span class="${diff > 0 ? 'up' : 'down'}">${diff > 0 ? '+' : '−'}${money(Math.abs(diff))}</span>` : ''}</div></div>
        <div class="ac-side"><b>${money(a.price)}</b>
          <div class="ac-btns"><button class="icon-btn" data-show title="${t('locate')}"><svg viewBox="0 0 24 24"><path d="M12 22s7-6.2 7-12a7 7 0 1 0-14 0c0 5.8 7 12 7 12z"/><circle cx="12" cy="10" r="2.5"/></svg></button>
          <button class="btn primary sm" data-use>${t('addToSale')}</button></div></div>
      </div>`;
    }).join('')}</div>`
    : `<div class="empty-note">${t('noAlternatives')}</div>`}`;
  const m = openModal({ title: t('tryInstead'), body, footer: `<button class="btn ghost" data-detail>${t('details')}</button><span class="spacer"></span><button class="btn ghost" data-close>${t('close')}</button>` });
  m.body.addEventListener('click', (e) => {
    const card = e.target.closest('[data-alt]'); if (!card) return;
    const id = card.dataset.alt;
    if (e.target.closest('[data-show]')) { m.close(); onLocate(id); }
    else if (e.target.closest('[data-use]')) { m.close(); onAdd(id); }
  });
  $('[data-detail]', m.el).addEventListener('click', () => { m.close(); onDetail(drug.id); });
  setTimeout(() => $('[data-use]', m.el)?.focus(), 60);
}
