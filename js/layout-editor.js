// Layout editor: move, rotate, resize, add and remove shelves in the 3D store.
import { state, unitById, updateUnit, addUnit, removeUnit, resetLayout } from './store.js';
import { t, unitName, isAr } from './i18n.js';
import { $, esc, confirmBox, toast, linkLabels } from './ui.js';
import { shelfColor } from './themes.js';
import { requirePharmacist } from './staff.js';

let ctx, editing = false, sel = null;

// The 3D scene is created on first use (after this runs), so the button is
// bound now and the scene's callbacks are attached when editing starts.
export function bindLayoutEditor(c) {
  ctx = c;
  $('#editLayoutBtn').addEventListener('click', () => (editing ? stop() : start()));
}

export function isEditingLayout() { return editing; }

async function start() {
  if (!(await requirePharmacist('reasonVideoLayout'))) return;
  const scene = ctx.scene(); if (!scene) return;
  scene.cb.onUnitSelect = (id) => { sel = id; render(); };
  scene.cb.onUnitMoved = (id, x, z) => updateUnit(id, { x: Math.round(x * 10) / 10, z: Math.round(z * 10) / 10 });
  ctx.stopScan();
  editing = true; sel = null;
  $('#editLayoutBtn').classList.add('on');
  scene.setEditMode(true);
  if (innerWidth <= 760) scene.setPanelOffset(Math.round(innerHeight * 0.45), 'bottom');
  else scene.setPanelOffset(380, isAr() ? 'left' : 'right');
  scene.resetView();
  $('#layoutPanel').classList.add('open');
  render();
}

export function stop() {
  if (!editing) return;
  editing = false;
  const scene = ctx.scene();
  $('#editLayoutBtn').classList.remove('on');
  $('#layoutPanel').classList.remove('open');
  scene?.setEditMode(false); scene?.setPanelOffset(0);
}

function render() {
  const p = $('#layoutPanel');
  const u = sel && unitById(sel);
  const n = u ? state.drugs.filter((d) => d.loc?.unit === u.id).length : 0;
  const themed = u ? (u.themed ?? u.type === 'cabinet') : false;
  p.innerHTML = `
    <div class="sp-head"><span class="live"></span><h3>${t('editLayout')}</h3><span style="flex:1"></span><button class="btn sm primary" data-done>${t('doneEditing')}</button></div>
    <div class="sp-body">
      <div class="note">${t('layoutHint')}</div>
      <div class="detail-actions" style="margin:0"><button class="btn sm" data-add="shelf">＋ ${t('addShelf')}</button><button class="btn sm" data-add="gondola">＋ ${t('addGondola')}</button><button class="btn sm" data-add="fridge">＋ ${t('addFridge')}</button><button class="btn sm" data-add="cabinet">＋ ${t('addCabinet')}</button></div>
      ${u ? `
        <div class="slot-info"><div class="si-title"><span class="pill loc" style="background:${esc(shelfColor(u, state.settings.theme))};color:#fff;border:0">${esc(u.id)}</span>${esc(unitName(u))}</div>${n} ${t('lines')}</div>
        <div class="fields">
          <div class="field"><label>${t('name')}</label><input data-k="name" value="${esc(u.name)}" /></div>
          <div class="field"><label>${t('nameAr')}</label><input data-k="nameAr" dir="rtl" value="${esc(u.nameAr || '')}" /></div>
          <div class="field"><label>${t('width')} · <b data-wv>${u.width}</b></label><input type="range" min="1" max="6" step="0.2" data-k="width" value="${u.width}" /></div>
          <div class="field"><label>${t('color')}</label><input type="color" data-k="color" value="${esc(shelfColor(u, state.settings.theme))}" ${themed ? 'disabled' : ''} /></div>
          <div class="field full"><label class="toggle"><input type="checkbox" data-k="themed" ${themed ? 'checked' : ''} /> ${t('matchTheme')}</label></div>
          <div class="field"><label>${t('levels')}</label><input type="number" min="1" max="7" data-k="levels" value="${u.levels}" /></div>
          <div class="field"><label>${t('slots')}</label><input type="number" min="1" max="12" data-k="slots" value="${u.slots}" /></div>
        </div>
        <div class="detail-actions" style="margin:0"><button class="btn sm" data-rot="-1">⟲ ${t('rotate')}</button><button class="btn sm" data-rot="1">⟳ ${t('rotate')}</button><span style="flex:1"></span><button class="btn sm danger" data-remove>${t('removeShelf')}</button></div>`
      : `<div class="slot-info" style="color:var(--muted)">${t('pickShelf')}</div>`}
      <div class="legend-list">${state.layout.units.map((x) => `<button class="legend-item" data-sel="${esc(x.id)}"><i style="background:${esc(shelfColor(x, state.settings.theme))}">${esc(x.id)}</i>${esc(unitName(x))}<span>${x.levels}×${x.slots}</span></button>`).join('')}</div>
      <button class="link-btn" data-reset style="align-self:flex-start">${t('resetLayout')}</button>
    </div>`;
  linkLabels(p);
  p.onclick = async (e) => {
    const scene = ctx.scene();
    if (e.target.closest('[data-done]')) return stop();
    const add = e.target.closest('[data-add]');
    if (add) { const nu = addUnit(add.dataset.add); if (nu) { sel = nu.id; scene.selectUnit(nu.id); render(); } return; }
    const s = e.target.closest('[data-sel]'); if (s) { sel = s.dataset.sel; scene.selectUnit(sel); render(); return; }
    const r = e.target.closest('[data-rot]');
    if (r && u) { updateUnit(u.id, { rot: Math.round(((u.rot || 0) + Number(r.dataset.rot) * Math.PI / 2) * 1e4) / 1e4 }); return; }
    if (e.target.closest('[data-remove]') && u) {
      if (await confirmBox(t('confirmRemoveShelf'), t('removeShelf'))) { removeUnit(u.id); sel = null; render(); }
      return;
    }
    if (e.target.closest('[data-reset]') && await confirmBox(t('resetLayout') + '?', t('resetLayout'))) { resetLayout(); sel = null; render(); toast(t('saved'), 'ok'); }
  };
  p.oninput = (e) => { if (e.target.dataset.k === 'width') p.querySelector('[data-wv]').textContent = e.target.value; };
  p.onchange = (e) => {
    const k = e.target.dataset.k; if (!k || !u) return;
    if (k === 'themed') {
      // Turning "match theme" off keeps the current theme colour as the shelf's own colour to start from.
      updateUnit(u.id, e.target.checked ? { themed: true } : { themed: false, color: shelfColor(u, state.settings.theme) });
      render(); return;
    }
    let v = e.target.value;
    if (['width'].includes(k)) v = Math.max(1, Math.min(6, Number(v)));
    if (['levels', 'slots'].includes(k)) {
      v = Math.max(1, Math.min(k === 'levels' ? 7 : 12, Math.round(Number(v) || 1)));
      // Drugs on levels/slots that no longer exist lose their place.
      state.drugs.forEach((d) => { if (d.loc?.unit === u.id && ((k === 'levels' && d.loc.level >= v) || (k === 'slots' && d.loc.slot >= v))) d.loc = null; });
    }
    updateUnit(u.id, { [k]: v });
    render();
  };
}

export function startWalk(scene, drug) {
  if (!scene || !drug?.loc) return;
  stop();
  scene.walkTo(drug.loc);
}
