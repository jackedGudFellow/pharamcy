// Shelves: browse the pharmacy from the side menu (shelf → level → drugs) and
// see the chosen shelf as a flat front view. Every drug shows its package form
// (box, bottle, tube…) as a small icon so it's easy to spot on the real shelf.
import { state, status, unitById, getDrug } from './store.js';
import { t, drugName, unitName, money, formName, FORM_KEYS } from './i18n.js';
import { $, esc } from './ui.js';
import { shelfColor } from './themes.js';

const view = { unit: null, level: null, drug: null, q: '', form: 'all', treeOpen: true };

const drugsOn = (unitId) => state.drugs.filter((d) => d.loc?.unit === unitId);
const unplaced = () => state.drugs.filter((d) => !d.loc || !unitById(d.loc.unit));
const placeOf = (d) => `${d.loc.unit}-${d.loc.level + 1}-${d.loc.slot + 1}`;
const STATUS_KEY = { ok: 'inStock', low: 'lowStock', out: 'outOfStock', expiring: 'expiring', expired: 'expired' };

// Small package-shape icons, tinted with the drug's colour.
const ICONS = {
  box: '<rect x="3" y="5" width="14" height="11" rx="1.5"/><path d="M3 8.5h14" opacity=".45"/>',
  bottle: '<path d="M8 2.5h4v2.5l1.8 2.2V16a1.5 1.5 0 0 1-1.5 1.5H7.7A1.5 1.5 0 0 1 6.2 16V7.2L8 5z"/><path d="M6.2 10h7.6" opacity=".45"/>',
  blister: '<rect x="2.5" y="5" width="15" height="10" rx="2"/><circle cx="6.5" cy="8.5" r="1.4" fill="#fff"/><circle cx="10" cy="8.5" r="1.4" fill="#fff"/><circle cx="13.5" cy="8.5" r="1.4" fill="#fff"/><circle cx="6.5" cy="12" r="1.4" fill="#fff"/><circle cx="10" cy="12" r="1.4" fill="#fff"/><circle cx="13.5" cy="12" r="1.4" fill="#fff"/>',
  tube: '<path d="M5 3.5h10l-1.5 10.5h-7z"/><rect x="7.5" y="14" width="5" height="3.5" rx="1"/>',
  inhaler: '<path d="M7 2.5h5a1 1 0 0 1 1 1V12H7z"/><path d="M7 12h6v2.5a1 1 0 0 1-1 1H4.5a1 1 0 0 1-1-1V13a1 1 0 0 1 1-1z"/>',
  spray: '<rect x="6" y="7" width="8" height="10.5" rx="1.5"/><path d="M8.5 3.5h3V7h-3z"/><path d="M11.5 4.5h3" stroke-width="1.4" stroke="currentColor" fill="none"/>',
  pen: '<rect x="8" y="1.5" width="4" height="17" rx="2"/><path d="M8 13h4" stroke="#fff" stroke-width="1"/>',
};
export const formIcon = (form, color = 'currentColor', size = 16) =>
  `<svg class="form-ico" viewBox="0 0 20 20" width="${size}" height="${size}" style="color:${color}" fill="currentColor" aria-hidden="true">${ICONS[form] || ICONS.box}</svg>`;

const dot = (s) => `<i class="sh-dot ${s}" title="${esc(t(STATUS_KEY[s]))}"></i>`;

function unitStats(u) {
  const list = drugsOn(u.id);
  const st = list.map(status);
  const used = new Set(list.map((d) => `${d.loc.level}-${d.loc.slot}`)).size;
  return {
    list, lines: list.length, units: list.reduce((s, d) => s + (d.qty || 0), 0),
    low: st.filter((s) => s === 'low').length, out: st.filter((s) => s === 'out').length,
    expiring: st.filter((s) => s === 'expiring' || s === 'expired').length,
    free: u.levels * u.slots - used,
  };
}

const matches = (d, q) => !q || [d.name, d.nameAr, d.generic, d.barcode, formName(d.form)].some((x) => x && String(x).toLowerCase().includes(q));

function fixView() {
  const units = state.layout.units;
  if (view.unit !== '__none' && !unitById(view.unit)) { view.unit = units[0]?.id || null; view.level = null; }
  const u = unitById(view.unit);
  if (u && view.level !== null && view.level >= u.levels) view.level = null;
  if (view.drug && !getDrug(view.drug)) view.drug = null;
}

// ---------- side menu tree ----------
export function renderShelfNav(active) {
  fixView();
  const box = $('#navShelves'); if (!box) return;
  $('#navShelvesBtn')?.classList.toggle('open', view.treeOpen);
  if (!view.treeOpen) { box.innerHTML = ''; box.hidden = true; return; }
  box.hidden = false;
  const q = view.q.trim().toLowerCase();
  const prevInput = box.querySelector('.nt-search');
  const hadFocus = prevInput && document.activeElement === prevInput;
  const caret = hadFocus ? prevInput.selectionStart : null;
  let h = `<input class="nt-search" type="search" placeholder="${esc(t('findOnShelves'))}" value="${esc(view.q)}" />`;
  let shown = 0;
  for (const u of state.layout.units) {
    const all = drugsOn(u.id);
    const hits = q ? all.filter((d) => matches(d, q)) : all;
    if (q && !hits.length) continue;
    const open = q || (active && view.unit === u.id);
    const s = unitStats(u);
    h += `<button class="nt-item nt-unit ${active && view.unit === u.id && view.level === null && !view.drug ? 'on' : ''} ${open ? 'open' : ''}" data-unit="${u.id}">
      <i class="nt-badge" style="background:${shelfColor(u, state.settings.theme)}">${esc(u.id)}</i><span class="nt-name">${esc(unitName(u))}</span>
      ${s.out ? `<em class="nt-flag out">${s.out}</em>` : ''}<span class="nt-count">${hits.length}</span><span class="nt-chev"></span></button>`;
    if (!open) continue;
    h += '<div class="nt-sub">';
    for (let l = u.levels - 1; l >= 0; l--) {
      const ds = hits.filter((d) => d.loc.level === l).sort((a, b) => a.loc.slot - b.loc.slot);
      if (q && !ds.length) continue;
      const lOpen = q || (active && view.unit === u.id && view.level === l);
      h += `<button class="nt-item nt-level ${active && view.unit === u.id && view.level === l && !view.drug ? 'on' : ''} ${lOpen && ds.length ? 'open' : ''}" data-unit="${u.id}" data-level="${l}">
        <span class="nt-name">${t('level')} ${l + 1}</span><span class="nt-count">${ds.length || '–'}</span>${ds.length ? '<span class="nt-chev"></span>' : ''}</button>`;
      if (!lOpen || !ds.length) continue;
      h += '<div class="nt-sub">';
      for (const d of ds) {
        if (shown++ > 120) break;
        h += `<button class="nt-item nt-drug ${view.drug === d.id ? 'on' : ''}" data-unit="${u.id}" data-level="${l}" data-drug="${d.id}" title="${esc(`${drugName(d)} · ${formName(d.form)} · ${placeOf(d)}`)}">
          ${formIcon(d.form, d.color, 15)}<span class="nt-name">${esc(drugName(d))}</span>${dot(status(d))}<span class="nt-count">${d.qty}</span></button>`;
      }
      h += '</div>';
    }
    h += '</div>';
  }
  const loose = unplaced();
  if (loose.length && !q) h += `<button class="nt-item nt-unit ${view.unit === '__none' && active ? 'on' : ''}" data-unit="__none"><i class="nt-badge" style="background:#64748b">?</i><span class="nt-name">${t('notOnShelf')}</span><span class="nt-count">${loose.length}</span></button>`;
  if (q && !shown && !h.includes('nt-unit')) h += `<div class="nt-empty">${t('noMatches')}</div>`;
  h += `<button class="nt-item nt-walk" data-walk="1"><span class="nt-walk-ico">🚶</span><span class="nt-name">${t('walkIn3d')}</span></button>`;
  box.innerHTML = h;
  if (hadFocus) { const inp = box.querySelector('.nt-search'); inp.focus(); inp.setSelectionRange(caret, caret); }
}

// onNavigate(): show the Shelves page and re-render; onWalk(unitId): start walking.
export function bindShelfNav({ onNavigate, onWalk, isActive }) {
  const box = $('#navShelves');
  box.addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.walk) return onWalk(view.unit !== '__none' ? view.unit : null);
    const { unit, level, drug } = b.dataset;
    if (drug) { view.unit = unit; view.level = Number(level); view.drug = drug; }
    else if (level !== undefined) {
      const lv = Number(level);
      const same = isActive() && view.unit === unit && view.level === lv && !view.drug;
      view.unit = unit; view.level = same ? null : lv; view.drug = null;
    } else if (unit) {
      view.unit = unit; view.level = null; view.drug = null;
    }
    onNavigate();
  });
  box.addEventListener('input', (e) => { if (e.target.classList.contains('nt-search')) { view.q = e.target.value; renderShelfNav(isActive()); } });
  box.addEventListener('keydown', (e) => { if (e.target.classList.contains('nt-search') && e.key === 'Escape' && view.q) { e.stopPropagation(); view.q = ''; renderShelfNav(isActive()); } });
}

export function toggleShelfTree(open = !view.treeOpen) { view.treeOpen = open; }
export const shelfTreeOpen = () => view.treeOpen;

// ---------- main area ----------
// actions: { onOpen(id), onAdd(id), onShowSlot(loc), onShowUnit(unitId), onWalkTo(loc), onLocate(id) }
export function renderShelves(actions) {
  fixView();
  const units = state.layout.units;
  renderMobileList(units);
  const face = $('#shelfFace');
  if (view.unit === '__none') {
    face.innerHTML = `<div class="sh-head"><div class="sh-title"><i class="sh-badge big" style="background:#64748b">?</i><div><h2>${t('notOnShelf')}</h2><small>${t('notOnShelfHint')}</small></div></div></div>
      <div class="sh-loose">${unplaced().map((d) => drugChip(d)).join('')}</div>`;
  } else if (!view.unit) {
    face.innerHTML = `<div class="empty-note">${t('noShelves')}</div>`;
  } else {
    const u = unitById(view.unit); const s = unitStats(u);
    const idx = units.findIndex((x) => x.id === u.id);
    const forms = FORM_KEYS.map((f) => [f, s.list.filter((d) => d.form === f).length]).filter(([, n]) => n);
    if (view.form !== 'all' && !forms.some(([f]) => f === view.form)) view.form = 'all';
    const bySlot = new Map();
    s.list.forEach((d) => { const k = `${d.loc.level}-${d.loc.slot}`; (bySlot.get(k) || bySlot.set(k, []).get(k)).push(d); });
    const rows = [];
    for (let l = u.levels - 1; l >= 0; l--) {
      if (view.level !== null && l !== view.level) continue;
      rows.push(`<div class="sh-row ${view.level === l ? 'focus' : ''}"><button class="sh-level" data-lvl="${l}" title="${t('level')} ${l + 1}">${t('level')} ${l + 1}</button><div class="sh-slots" style="grid-template-columns:repeat(${u.slots},minmax(0,1fr))">${
        Array.from({ length: u.slots }, (_, sl) => {
          const list = bySlot.get(`${l}-${sl}`) || [];
          return `<div class="sh-slot ${list.length ? '' : 'empty'}" data-slot="${l}-${sl}" title="${esc(`${u.id}-${l + 1}-${sl + 1}`)}">
            <span class="sh-slotno">${sl + 1}</span>
            ${list.length ? list.map((d) => drugChip(d)).join('') : `<span class="sh-free">${t('slotEmpty')}</span>`}
          </div>`;
        }).join('')}</div></div>`);
    }
    const sel = view.drug && getDrug(view.drug);
    face.innerHTML = `
      <div class="sh-head">
        <div class="sh-title"><i class="sh-badge big" style="background:${shelfColor(u, state.settings.theme)}">${esc(u.id)}</i>
          <div><h2>${esc(unitName(u))}${view.level !== null ? ` <span class="sh-lvtag">· ${t('level')} ${view.level + 1}</span>` : ''}</h2><small>${t(u.type === 'fridge' ? 'fridgeUnit' : u.type === 'gondola' ? 'gondolaUnit' : 'shelfUnit')} · ${u.levels} × ${u.slots}</small></div></div>
        <div class="sh-nav">
          <button class="icon-btn" data-step="-1" title="${esc(t('prevUnit'))}" aria-label="${esc(t('prevUnit'))}" ${idx <= 0 ? 'disabled' : ''}><svg viewBox="0 0 24 24"><path d="M15 6l-6 6 6 6"/></svg></button>
          <span>${idx + 1} / ${units.length}</span>
          <button class="icon-btn" data-step="1" title="${esc(t('nextUnit'))}" aria-label="${esc(t('nextUnit'))}" ${idx >= units.length - 1 ? 'disabled' : ''}><svg viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"/></svg></button>
        </div>
      </div>
      <div class="sh-stats">
        <span><b>${s.lines}</b> ${t('lines')}</span><span><b>${s.units}</b> ${t('units')}</span>
        <span class="${s.low ? 'warn' : ''}"><b>${s.low}</b> ${t('lowStock')}</span><span class="${s.out ? 'bad' : ''}"><b>${s.out}</b> ${t('outOfStock')}</span>
        <span class="${s.expiring ? 'warn' : ''}"><b>${s.expiring}</b> ${t('expiring')}</span><span><b>${s.free}</b> ${t('freeSlots')}</span>
        <span class="spacer"></span>
        <button class="btn sm" id="photoBuildShelvesBtn" data-photo-build>📷 ${t('pbBtn')}</button>
        <button class="btn sm" id="videoLayoutBtn" data-video-layout title="${t('videoLayoutBtn')}"><svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m10 9 5 3-5 3z"/></svg> ${t('videoLayoutBtn')}</button>
        <button class="btn sm" data-show3d>📍 ${t('showIn3d')}</button>
        <button class="btn sm primary" data-walkhere>🚶 ${t('walkHere')}</button>
      </div>
      ${forms.length > 1 ? `<div class="sh-forms"><span class="sh-forms-l">${t('form')}:</span>
        <button class="sh-form ${view.form === 'all' ? 'on' : ''}" data-form="all">${t('allForms')} <em>${s.lines}</em></button>
        ${forms.map(([f, n]) => `<button class="sh-form ${view.form === f ? 'on' : ''}" data-form="${f}">${formIcon(f, 'currentColor', 15)}${esc(formName(f))} <em>${n}</em></button>`).join('')}</div>` : ''}
      ${sel ? drugCard(sel) : ''}
      <div class="sh-face ${view.form !== 'all' ? 'filtering' : ''}" style="--unit:${shelfColor(u, state.settings.theme)}" data-form-filter="${view.form}">${rows.join('')}<div class="sh-base"></div></div>
      ${view.level !== null ? `<button class="link-btn" data-wholeshelf>${t('showWholeShelf')}</button>` : ''}
      <div class="sh-tip">${t('shelfTip')}</div>`;
  }

  face.onclick = (e) => {
    const u = unitById(view.unit);
    const act = e.target.closest('[data-act]');
    if (act) {
      const id = view.drug;
      if (act.dataset.act === 'details') return actions.onOpen(id);
      if (act.dataset.act === 'add') return actions.onAdd(id);
      if (act.dataset.act === 'locate') return actions.onLocate(id);
      if (act.dataset.act === 'close') { view.drug = null; return refresh(actions); }
    }
    const chip = e.target.closest('[data-drug]');
    if (chip) {
      const d = getDrug(chip.dataset.drug);
      if (view.drug === d.id) return actions.onOpen(d.id);
      view.drug = d.id; if (d.loc && unitById(d.loc.unit)) { view.unit = d.loc.unit; }
      return refresh(actions);
    }
    const step = e.target.closest('[data-step]'); if (step) return stepShelf(Number(step.dataset.step), actions);
    const fb = e.target.closest('[data-form]'); if (fb) { view.form = fb.dataset.form; return refresh(actions); }
    if (e.target.closest('[data-wholeshelf]')) { view.level = null; return refresh(actions); }
    const lvl = e.target.closest('[data-lvl]'); if (lvl) { const l = Number(lvl.dataset.lvl); view.level = view.level === l ? null : l; view.drug = null; return refresh(actions); }
    if (!u) return;
    if (e.target.closest('[data-video-layout]')) return actions.onVideo?.();
    if (e.target.closest('[data-photo-build]')) return actions.onPhotoBuild?.();
    if (e.target.closest('[data-show3d]')) return actions.onShowUnit(u.id);
    if (e.target.closest('[data-walkhere]')) return actions.onWalkTo({ unit: u.id, level: Math.floor((u.levels - 1) / 2), slot: Math.floor(u.slots / 2) });
    const slot = e.target.closest('[data-slot]');
    if (slot) { const [level, s] = slot.dataset.slot.split('-').map(Number); actions.onShowSlot({ unit: u.id, level, slot: s }); }
  };
}

function refresh(actions) { renderShelves(actions); renderShelfNav(true); }

function drugChip(d) {
  const s = status(d);
  const dim = view.form !== 'all' && d.form !== view.form;
  return `<button class="sh-drug ${s} ${view.drug === d.id ? 'sel' : ''} ${dim ? 'dim' : ''}" data-drug="${d.id}" title="${esc(`${drugName(d)} · ${formName(d.form)} · ${d.qty} · ${money(d.price)}`)}">
    ${formIcon(d.form, d.color, 18)}<span class="sh-dtext"><span class="sh-dn">${esc(drugName(d))}</span><small>${esc(formName(d.form))} · ${d.qty}</small></span>${dot(s)}</button>`;
}

function drugCard(d) {
  const s = status(d);
  return `<div class="sh-card">
    <div class="sh-card-ico" style="background:color-mix(in srgb, ${d.color} 14%, transparent)">${formIcon(d.form, d.color, 34)}</div>
    <div class="sh-card-body">
      <div class="sh-card-top"><b>${esc(drugName(d))}</b><span class="pill ${s}">${esc(t(STATUS_KEY[s]))}</span>${d.rx ? `<span class="pill rx">${t('rx')}</span>` : ''}${d.fridge ? `<span class="pill fridge">❄ ${t('fridge')}</span>` : ''}</div>
      <small>${esc(d.generic || '')}</small>
      <div class="sh-card-kv">
        <div><small>${t('location')}</small><b>${d.loc ? placeOf(d) : '—'}</b></div>
        <div><small>${t('form')}</small><b>${esc(formName(d.form))}</b></div>
        <div><small>${t('stock')}</small><b>${d.qty} ${t('units')}</b></div>
        <div><small>${t('price')}</small><b>${money(d.price)}</b></div>
      </div>
      <div class="sh-card-act">
        ${d.qty > 0 ? `<button class="btn sm primary" data-act="add">＋ ${t('addToSale')}</button>` : ''}
        <button class="btn sm" data-act="locate">📍 ${t('showIn3d')}</button>
        <button class="btn sm ghost" data-act="details">${t('details')}</button>
        <button class="icon-btn sh-card-x" data-act="close" title="${esc(t('close'))}" aria-label="${esc(t('close'))}"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
      </div>
    </div></div>`;
}

// Phones have no side tree, so the page shows a compact shelf picker instead.
function renderMobileList(units) {
  const loose = unplaced();
  $('#shelfList').innerHTML = `<div class="sh-units">${units.map((u) => `
      <button class="sh-unit ${u.id === view.unit ? 'on' : ''}" data-unit="${u.id}"><i class="sh-badge" style="background:${shelfColor(u, state.settings.theme)}">${esc(u.id)}</i><span class="sh-uname"><b>${esc(unitName(u))}</b><small>${drugsOn(u.id).length} ${t('lines')}</small></span></button>`).join('')}
      ${loose.length ? `<button class="sh-unit ${view.unit === '__none' ? 'on' : ''}" data-unit="__none"><i class="sh-badge" style="background:#64748b">?</i><span class="sh-uname"><b>${t('notOnShelf')}</b><small>${loose.length} ${t('lines')}</small></span></button>` : ''}</div>`;
  $('#shelfList').onclick = (e) => { const b = e.target.closest('[data-unit]'); if (b) { view.unit = b.dataset.unit; view.level = null; view.drug = null; b.dispatchEvent(new CustomEvent('shelf-change', { bubbles: true })); } };
}

export function stepShelf(dir, actions) {
  const units = state.layout.units; if (!units.length) return;
  const i = Math.max(0, units.findIndex((x) => x.id === view.unit));
  const n = Math.min(units.length - 1, Math.max(0, i + dir));
  if (units[n].id !== view.unit) { view.unit = units[n].id; view.level = null; view.drug = null; refresh(actions); }
}

export function showShelf(unitId) { view.unit = unitId; view.level = null; view.drug = null; }
// Open a shelf focused on one slot (and its first drug, if any).
export function showSlot(unitId, level, drugId) { view.unit = unitId; view.level = level; view.drug = drugId || null; }
