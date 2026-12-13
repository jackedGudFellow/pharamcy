// Shelves panel attached to the "Shelves" button in the side rail.
//  - desktop: hover (or keyboard focus) opens a preview next to the rail
//  - wide screens: pin it open as a docked side panel
//  - phones / touch: the same content as a bottom sheet
// Every shelf is a live mini-map of its slots. You can search, switch to a sales-heat view, hover a slot for
// details, click it to jump there, drag a slot onto another to move/swap drugs, and restock a shelf in one tap.
import { state, status, subscribe, velocity, setLocation, slotOccupants, locLabel } from './store.js';
import { t, unitName, drugName, money, searchDrugs } from './i18n.js';
import { $, esc, toast, hasModal } from './ui.js';
import { shelfColor } from './themes.js';
import { suggestOrders } from './orders.js';

const OPEN_DELAY = 110, CLOSE_DELAY = 240, DOCK_MIN = 1180;
const RANK = { out: 4, expired: 4, low: 3, expiring: 2, ok: 1 };      // worst status wins a slot's colour
const store = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } } };

const S = { mode: 'status', q: '', pinned: store.get('p3d.foPin') === '1', drag: null, justDragged: false };

const sheetMode = () => matchMedia('(hover: none)').matches || matchMedia('(max-width: 760px)').matches;
const panelMode = () => (sheetMode() ? 'sheet' : S.pinned && innerWidth >= DOCK_MIN ? 'dock' : 'pop');

// ---------- data ----------
function collect() {
  const v = velocity(), sold14 = (id) => Math.round((v.perDay[id] || 0) * 14);
  const hitSet = S.q.trim() ? new Set(searchDrugs(state.drugs, S.q, 400).map((d) => d.id)) : null;
  let maxHeat = 0, hitCount = 0, firstHit = null;
  const infos = state.layout.units.map((u) => {
    const list = state.drugs.filter((d) => d.loc?.unit === u.id);
    const slots = new Map(), hits = [];
    let out = 0, low = 0, exp = 0, soldTotal = 0;
    for (const d of list) {
      const s = status(d);
      if (s === 'out') out++; else if (s === 'low') low++; else if (s === 'expiring' || s === 'expired') exp++;
      const k = `${d.loc.level}-${d.loc.slot}`;
      let c = slots.get(k);
      if (!c) slots.set(k, (c = { st: s, drugs: [], sold: 0, l: d.loc.level, s: d.loc.slot })); else if (RANK[s] > RANK[c.st]) c.st = s;
      c.drugs.push(d);
      const sd = sold14(d.id); c.sold += sd; soldTotal += sd;
      if (hitSet?.has(d.id)) { c.hit = true; hits.push(d); hitCount++; if (!firstHit) firstHit = { u: u.id, l: d.loc.level, d }; }
    }
    slots.forEach((c) => { maxHeat = Math.max(maxHeat, c.sold); });
    return { u, list, slots, hits, out, low, exp, free: u.levels * u.slots - slots.size, soldTotal };
  });
  return { infos, hitSet, hitCount, firstHit, maxHeat, sold14 };
}

function miniMap(info, data) {
  const { u, slots } = info; let cells = '';
  for (let l = u.levels - 1; l >= 0; l--) for (let s = 0; s < u.slots; s++) {
    const c = slots.get(`${l}-${s}`);
    let cls = c ? (S.mode === 'heat' ? 'heat' : c.st) : 'empty';
    if (data.hitSet && c) cls += c.hit ? ' hit' : ' dim';
    const style = S.mode === 'heat' && c ? ` style="--h:${data.maxHeat ? (c.sold / data.maxHeat).toFixed(2) : 0}"` : '';
    const label = `${u.id}-${l + 1}-${s + 1}${c ? ': ' + c.drugs.map((d) => drugName(d)).join(', ') : ': ' + t('foEmptySlot')}`;
    cells += `<button type="button" class="fc ${cls}" data-u="${esc(u.id)}" data-l="${l}" data-s="${s}" ${c ? 'draggable="true"' : ''}${style} aria-label="${esc(label)}"></button>`;
  }
  return `<span class="fo-map" style="--cols:${u.slots};--rows:${u.levels}">${cells}</span>`;
}

function renderBody(pop) {
  const data = collect(), { infos } = data;
  const lines = infos.reduce((n, i) => n + i.list.length, 0);
  const alerts = infos.reduce((n, i) => n + i.out + i.low, 0);
  const img = $('#shelfMiniImg'), snap = img && img.src.startsWith('data:') ? img.src : '';
  pop.querySelector('.fo-sub').innerHTML = S.q.trim()
    ? `<em>${data.hitCount}</em> ${esc(t('foMatches'))}`
    : `${infos.length} · ${lines} ${esc(t('lines'))}${alerts ? ` · <em>${alerts} ⚠</em>` : ''}`;
  pop.querySelectorAll('[data-fo-mode]').forEach((b) => b.classList.toggle('on', b.dataset.foMode === S.mode));
  const legend = S.mode === 'heat'
    ? `<span class="fo-legend"><small>${esc(t('foCold'))}</small><i class="grad"></i><small>${esc(t('foHot'))}</small><small class="fo-note">${esc(t('foSold14'))}</small></span>`
    : `<span class="fo-legend"><i class="d ok"></i><small>${esc(t('inStock'))}</small><i class="d low"></i><small>${esc(t('lowStock'))}</small><i class="d out"></i><small>${esc(t('outOfStock'))}</small><i class="d expiring"></i><small>${esc(t('expiring'))}</small></span>`;
  const noHit = data.hitSet && !data.hitCount;
  pop.querySelector('.fo-body').innerHTML = `
    ${legend}
    ${snap && !S.q.trim() && S.mode === 'status' && panelMode() !== 'sheet' ? `<button class="fo-snap" data-fo-front type="button"><img alt="" src="${snap}" /><span>${esc(t('shelfView'))}<svg viewBox="0 0 24 24"><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/></svg></span></button>` : ''}
    ${noHit ? `<div class="fo-empty">${esc(t('foNoHits'))} “${esc(S.q.trim())}”</div>` : ''}
    <div class="fo-list">${infos.map((i) => {
      const need = i.out + i.low;
      return `<div class="fo-unit ${data.hitSet && !i.hits.length ? 'nohit' : ''}" data-fo-row="${esc(i.u.id)}">
        <button class="fo-unit-main" type="button" data-fo-unit="${esc(i.u.id)}" role="menuitem">
          <i class="fo-badge" style="background:${shelfColor(i.u, state.settings.theme)}">${esc(i.u.id)}</i>
          <span class="fo-meta"><b>${esc(unitName(i.u))}${i.u.type === 'fridge' ? ' ❄' : ''}</b>
            <small>${i.hits.length
              ? esc(i.hits.slice(0, 2).map((d) => drugName(d)).join(' · ')) + (i.hits.length > 2 ? ` +${i.hits.length - 2}` : '')
              : S.mode === 'heat' ? `${i.soldTotal} ${esc(t('foSold'))}` : `${i.list.length} ${esc(t('lines'))} · ${i.free} ${esc(t('freeSlots'))}`}</small></span>
        </button>
        ${miniMap(i, data)}
        ${(need || i.exp) && S.mode === 'status' ? `<span class="fo-flags">${i.out ? `<em class="out">${i.out} ${esc(t('outOfStock'))}</em>` : ''}${i.low ? `<em class="low">${i.low} ${esc(t('lowStock'))}</em>` : ''}${i.exp ? `<em class="exp">${i.exp} ${esc(t('expiring'))}</em>` : ''}${need ? `<button type="button" class="fo-restock" data-fo-restock="${esc(i.u.id)}">↻ ${esc(t('foRestock'))}</button>` : ''}</span>` : ''}
      </div>`;
    }).join('')}</div>
    <div class="fo-hint">${esc(t('foDragHint'))}</div>
    <div class="fo-foot"><button type="button" data-fo-walk>🚶 ${esc(t('walkIn'))}</button><button type="button" data-fo-find>📍 ${esc(t('findOnShelf'))}</button>${panelMode() === 'sheet' ? `<button type="button" data-fo-page class="primary">${esc(t('foOpenPage'))}</button>` : ''}</div>`;
  return data;
}

export function initShelfFlyout({ onPick, onPickSlot, onFront, onWalk, onFind, onPage, isOnShelves }) {
  const anchor = $('#navShelvesBtn');
  if (!anchor) return;

  const pop = document.createElement('aside');
  pop.id = 'shelfFlyout'; pop.className = 'flyout'; pop.setAttribute('aria-label', t('navShelves')); pop.hidden = true;
  pop.innerHTML = `
    <div class="fo-head"><div><b>${esc(t('navShelves'))}</b><span class="fo-sub"></span></div>
      <button type="button" class="fo-pin icon-btn" data-fo-pin></button>
      <button type="button" class="fo-x icon-btn" data-fo-close title="${esc(t('foClose'))}" aria-label="${esc(t('foClose'))}"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>
    <div class="fo-tools">
      <label class="fo-search"><svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg><input type="search" autocomplete="off" spellcheck="false" placeholder="${esc(t('foSearch'))}" /></label>
      <span class="fo-seg"><button type="button" data-fo-mode="status">${esc(t('foStock'))}</button><button type="button" data-fo-mode="heat">${esc(t('foHeat'))}</button></span>
    </div>
    <div class="fo-body"></div>`;
  const backdrop = document.createElement('div'); backdrop.className = 'fo-backdrop'; backdrop.hidden = true;
  const tip = document.createElement('div'); tip.className = 'fo-tip'; tip.hidden = true;
  document.body.append(backdrop, pop, tip);

  const input = pop.querySelector('.fo-search input');
  let openT, closeT, isOpen = false, rt;

  const pinIcon = () => {
    const b = pop.querySelector('[data-fo-pin]');
    const label = t(S.pinned ? 'foUnpin' : 'foPin');
    b.title = label; b.setAttribute('aria-label', label); b.classList.toggle('on', S.pinned);
    b.innerHTML = '<svg viewBox="0 0 24 24"><path d="M9 3h6l-1 6 3 3v2H7v-2l3-3zM12 14v7"/></svg>';
  };
  const syncStatic = () => {
    pop.setAttribute('aria-label', t('navShelves'));
    const h = pop.querySelector('.fo-head b'); if (h) h.textContent = t('navShelves');
    const x = pop.querySelector('[data-fo-close]'); if (x) { x.title = t('foClose'); x.setAttribute('aria-label', t('foClose')); }
    if (input) { input.placeholder = t('foSearch'); input.setAttribute('aria-label', t('foSearch')); }
    const sBtn = pop.querySelector('[data-fo-mode="status"]'); if (sBtn) sBtn.textContent = t('foStock');
    const hBtn = pop.querySelector('[data-fo-mode="heat"]'); if (hBtn) hBtn.textContent = t('foHeat');
    pinIcon();
  };

  function place() {
    if (panelMode() !== 'pop') return;
    const r = anchor.getBoundingClientRect(), rtl = document.documentElement.dir === 'rtl';
    pop.style.top = '0px';
    const h = pop.offsetHeight, top = Math.max(12, Math.min(r.top - 10, innerHeight - h - 12));
    pop.style.top = top + 'px';
    if (rtl) { pop.style.left = 'auto'; pop.style.right = (innerWidth - r.left + 16) + 'px'; }
    else { pop.style.right = 'auto'; pop.style.left = (r.right + 16) + 'px'; }
    pop.style.setProperty('--arrow', Math.max(18, r.top + r.height / 2 - top) + 'px');
  }
  function applyMode() {
    const m = panelMode();
    pop.dataset.mode = m;
    if (m !== 'pop') { pop.style.top = pop.style.left = pop.style.right = ''; }
    document.body.classList.toggle('fo-docked', m === 'dock');
    backdrop.hidden = !(m === 'sheet' && isOpen);
    pinIcon();
  }
  function paint() { if (!isOpen) return; syncStatic(); renderBody(pop); place(); }

  function show() {
    clearTimeout(closeT);
    if (isOpen) return;
    isOpen = true;
    pop.hidden = false; applyMode(); syncStatic(); renderBody(pop); place();
    document.body.classList.add('fo-open'); anchor.setAttribute('aria-expanded', 'true');
    requestAnimationFrame(() => pop.classList.add('on'));
    const g = window.gsap;
    if (g && !matchMedia('(prefers-reduced-motion: reduce)').matches && panelMode() !== 'sheet')
      g.from(pop.querySelectorAll('.fo-head, .fo-tools, .fo-snap, .fo-unit, .fo-foot'), { opacity: 0, x: -14, duration: .45, stagger: .04, ease: 'power3.out', clearProps: 'opacity,transform' });
  }
  function hide(force) {
    clearTimeout(openT);
    if (!isOpen || (panelMode() === 'dock' && !force)) return;
    isOpen = false; pop.classList.remove('on'); tip.hidden = true;
    document.body.classList.remove('fo-open'); anchor.setAttribute('aria-expanded', 'false'); backdrop.hidden = true;
    setTimeout(() => { if (!isOpen) pop.hidden = true; }, 240);
  }
  const hoverOK = () => panelMode() === 'pop';
  const scheduleOpen = () => { if (!hoverOK()) return; clearTimeout(closeT); clearTimeout(openT); openT = setTimeout(show, OPEN_DELAY); };
  const scheduleClose = () => { if (!hoverOK()) return; clearTimeout(openT); clearTimeout(closeT); closeT = setTimeout(hide, CLOSE_DELAY); };

  anchor.setAttribute('aria-haspopup', 'true'); anchor.setAttribute('aria-expanded', 'false');
  [anchor, pop].forEach((el) => { el.addEventListener('pointerenter', scheduleOpen); el.addEventListener('pointerleave', scheduleClose); });
  anchor.addEventListener('focus', () => { if (hoverOK()) show(); });
  pop.addEventListener('focusin', () => clearTimeout(closeT));
  anchor.addEventListener('click', () => { if (panelMode() === 'pop') hide(); });
  // Phones: the first tap opens the sheet instead of leaving the current screen.
  anchor.addEventListener('click', (e) => {
    if (panelMode() !== 'sheet' || isOnShelves()) return;
    e.preventDefault(); e.stopImmediatePropagation();
    isOpen ? hide() : show();
  }, true);
  backdrop.addEventListener('click', () => hide(true));
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !isOpen || hasModal()) return;
    if (e.target === input && S.q) return;           // the search box handles its own Esc
    if (panelMode() !== 'dock') { hide(); anchor.focus({ preventScroll: true }); }
  });
  addEventListener('resize', () => {
    const was = pop.dataset.mode; applyMode();
    if (panelMode() === 'dock' && !isOpen) show();
    else if (was === 'dock' && panelMode() !== 'dock') hide(true);
    else paint();
  });

  // ---- search ----
  input.addEventListener('input', () => { S.q = input.value; paint(); });
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Escape' && S.q) { S.q = input.value = ''; paint(); }
    if (e.key === 'Enter') { const f = collect().firstHit; if (f) { hide(); onPickSlot(f.u, f.l, f.d.id); } }
  });

  // ---- clicks ----
  pop.addEventListener('click', (e) => {
    const q = (s) => e.target.closest(s);
    if (q('[data-fo-pin]')) { S.pinned = !S.pinned; store.set('p3d.foPin', S.pinned ? '1' : '0'); applyMode(); if (!S.pinned) { place(); } else paint(); return; }
    if (q('[data-fo-close]')) return hide(true);
    const mode = q('[data-fo-mode]'); if (mode) { S.mode = mode.dataset.foMode; paint(); return; }
    const rs = q('[data-fo-restock]');
    if (rs) { suggestOrders(state.drugs.filter((d) => d.loc?.unit === rs.dataset.foRestock)); paint(); return; }
    const cell = q('.fc');
    if (cell) {
      if (S.justDragged) return;
      const loc = { unit: cell.dataset.u, level: +cell.dataset.l, slot: +cell.dataset.s };
      hide(); onPickSlot(loc.unit, loc.level, slotOccupants(loc)[0]?.id); return;
    }
    const unit = q('[data-fo-unit]'), front = q('[data-fo-front]'), walk = q('[data-fo-walk]'), find = q('[data-fo-find]'), page = q('[data-fo-page]');
    if (!(unit || front || walk || find || page)) return;
    hide();
    if (unit) onPick(unit.dataset.foUnit); else if (front) onFront(); else if (walk) onWalk(); else if (find) onFind(); else onPage();
  });

  // ---- slot tooltip ----
  pop.addEventListener('pointerover', (e) => {
    const cell = e.target.closest('.fc');
    if (!cell || panelMode() === 'sheet' || S.drag) return;
    const loc = { unit: cell.dataset.u, level: +cell.dataset.l, slot: +cell.dataset.s };
    const occ = slotOccupants(loc), v = velocity();
    tip.innerHTML = `<b>${esc(locLabel(loc))}</b>` + (occ.length
      ? occ.slice(0, 3).map((d) => `<div><span>${esc(drugName(d))}</span><small>${d.qty} · ${money(d.price)} · ${Math.round((v.perDay[d.id] || 0) * 14)} ${esc(t('foSold'))}</small></div>`).join('') + (occ.length > 3 ? `<small>+${occ.length - 3}</small>` : '')
      : `<div><small>${esc(t('foEmptySlot'))}</small></div>`);
    tip.hidden = false;
    const r = cell.getBoundingClientRect(), w = tip.offsetWidth, h = tip.offsetHeight;
    let x = r.right + 10; if (x + w > innerWidth - 8) x = r.left - w - 10;
    tip.style.left = Math.max(8, x) + 'px'; tip.style.top = Math.max(8, Math.min(r.top - 4, innerHeight - h - 8)) + 'px';
  });
  pop.addEventListener('pointerout', (e) => { if (e.target.closest('.fc')) tip.hidden = true; });
  pop.addEventListener('scroll', () => { tip.hidden = true; }, { passive: true });

  // ---- drag a slot onto another to move / swap ----
  const slotOf = (el) => ({ unit: el.dataset.u, level: +el.dataset.l, slot: +el.dataset.s });
  pop.addEventListener('dragstart', (e) => {
    const cell = e.target.closest?.('.fc[draggable]'); if (!cell) return;
    S.drag = slotOf(cell); tip.hidden = true;
    e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', locLabel(S.drag));
    cell.classList.add('drag-src'); pop.classList.add('dragging');
  });
  pop.addEventListener('dragover', (e) => { if (S.drag && e.target.closest?.('.fc')) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; } });
  pop.addEventListener('dragenter', (e) => { const c = e.target.closest?.('.fc'); if (S.drag && c) c.classList.add('drop'); });
  pop.addEventListener('dragleave', (e) => { e.target.closest?.('.fc')?.classList.remove('drop'); });
  pop.addEventListener('dragend', () => {
    S.drag = null; S.justDragged = true; setTimeout(() => { S.justDragged = false; }, 60);
    pop.classList.remove('dragging'); pop.querySelectorAll('.drag-src, .drop').forEach((c) => c.classList.remove('drag-src', 'drop'));
    paint();
  });
  pop.addEventListener('drop', (e) => {
    const cell = e.target.closest?.('.fc'); if (!S.drag || !cell) return;
    e.preventDefault();
    const from = S.drag, to = slotOf(cell);
    if (from.unit === to.unit && from.level === to.level && from.slot === to.slot) return;
    const a = slotOccupants(from), b = slotOccupants(to);
    a.forEach((d) => setLocation(d.id, { ...d.loc, ...to }));
    b.forEach((d) => setLocation(d.id, { ...d.loc, ...from }));
    toast(`${b.length ? t('foSwapped') : t('foMoved')} ${locLabel(to)}${b.length ? ' ↔ ' + locLabel(from) : ''}`, 'ok');
  });

  // ---- live updates ----
  subscribe(() => { if (!isOpen || S.drag) return; clearTimeout(rt); rt = setTimeout(paint, 140); });

  applyMode();
  if (panelMode() === 'dock') show();
}
