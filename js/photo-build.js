// "Build from photos": photos or videos of the real pharmacy become shelf units
// in the 3D model, with the drugs seen in each picture placed on them.
//
// One photo (or one video filmed along a shelf, left to right) is one unit: a
// wall of shelves, a cabinet, a gondola. The picture is read on this device:
// shelf boards give the levels, brand names and barcodes on the packs give the
// drugs (your own first, then the Ministry of Health list), and where each one
// sits gives its level and slot. A person checks everything before it is built.
import { state, addUnit, updateUnit, removeUnit, addDrug, updateDrug, setLocation, getDrug, byBarcode, logEvent } from './store.js';
import { t, money, drugName, isAr } from './i18n.js';
import { $, esc, toast, openModal } from './ui.js';
import { requirePharmacist } from './staff.js';
import { canvasFromFile, findShelves, readWords, makeIndex, matchWords, placeHits, cropPack, signName, videoFrames, scaled } from './photo-scan.js';
import { loadMoh, ingredientOf, packForm } from './moh.js';
import { productCode } from './gs1.js';

const DEPTH = { shelf: 0.45, gondola: 0.5, fridge: 0.7, cabinet: 0.42 };
const TYPES = ['shelf', 'cabinet', 'gondola', 'fridge'];
const MAX_FILES = 12;

export async function openPhotoBuild({ onBuilt } = {}) {
  if (!(await requirePharmacist('reasonPhotoBuild'))) return;
  const body = document.createElement('div');
  body.className = 'pb-intro';
  body.innerHTML = `
    <p>${t('pbIntro')}</p>
    <ul class="pb-tips"><li>📷 ${t('pbTipPhoto')}</li><li>🎥 ${t('pbTipVideo')}</li><li>🔒 ${t('pbTipPrivate')}</li></ul>
    <label class="btn primary pb-pick"><input type="file" accept="image/*,video/*" multiple hidden data-pb-files /> ${t('pbChoose')}</label>`;
  const m = openModal({ title: t('pbTitle'), body, footer: `<button class="btn ghost" data-close>${t('cancel')}</button>` });
  body.querySelector('[data-pb-files]').addEventListener('change', async (e) => {
    const files = [...e.target.files].filter((f) => /^(image|video)\//.test(f.type)).slice(0, MAX_FILES);
    if (!files.length) return;
    m.close();
    const proposals = await analyseFiles(files);
    if (proposals) review(proposals, onBuilt);
  });
}

// ---------- reading the pictures ----------
async function analyseFiles(files) {
  const body = document.createElement('div');
  body.innerHTML = `<div class="pb-progress"><b data-pb-step></b><div class="pb-bar"><i data-pb-bar></i></div><small data-pb-note>${t('pbFirstTime')}</small></div>`;
  let cancelled = false;
  const ctrl = new AbortController();
  const m = openModal({ title: t('pbReading'), body, footer: `<button class="btn ghost" data-pb-cancel>${t('cancel')}</button>`, onClose: () => { cancelled = true; ctrl.abort(); } });
  m.el.querySelector('[data-pb-cancel]').addEventListener('click', () => m.close());
  const step = (i, frac, label) => {
    body.querySelector('[data-pb-step]').textContent = `${label} · ${i + 1} / ${files.length}`;
    body.querySelector('[data-pb-bar]').style.width = `${Math.round(((i + Math.min(1, frac)) / files.length) * 100)}%`;
  };
  let terminate = null;
  try {
    const [{ recognizeCanvas, terminateOcr }, mohRows] = await Promise.all([import('./invoice-ocr.js'), loadMoh().catch(() => [])]);
    terminate = terminateOcr;
    const recognize = (canvas, opts) => {
      if (cancelled || ctrl.signal.aborted) throw new DOMException('cancelled', 'AbortError');
      return recognizeCanvas(canvas, { ...opts, signal: ctrl.signal });
    };
    const index = makeIndex(state.drugs, mohRows);
    const out = [];
    for (let i = 0; i < files.length; i++) {
      if (cancelled) return null;
      const f = files[i];
      try {
        const p = f.type.startsWith('video/')
          ? await readVideo(f, index, recognize, (x) => step(i, x, f.name))
          : await readPhoto(f, index, recognize, (x) => step(i, x, f.name));
        p.file = f.name; p.n = i + 1;
        out.push(p);
      } catch (err) {
        if (cancelled || err?.name === 'AbortError') return null;
        console.warn('photo build', f.name, err);
        toast(`${f.name}: ${t('pbUnreadable')}`, 'warn', 6000);
      }
    }
    m.close();
    if (!out.length) { toast(t('pbNothing'), 'warn', 6000); return null; }
    return out;
  } catch (err) {
    m.close();
    if (!cancelled && err?.name !== 'AbortError') toast(`${t('pbFailed')}: ${err.message || err}`, 'error', 8000);
    return null;
  } finally {
    terminate?.().catch(() => {});
  }
}

async function codeHits(canvas) {
  try {
    const { readCodesFromCanvas } = await import('./scanner.js');
    const codes = await readCodesFromCanvas(canvas);
    return codes.map((c) => ({ d: byBarcode(productCode(c.raw) || c.raw), box: c.box })).filter((c) => c.d && c.box)
      .map((c) => ({ kind: 'own', item: c.d, conf: 100, word: { x: c.box.x, y: c.box.y, w: c.box.width, h: c.box.height, conf: 100 } }));
  } catch (_) { return []; }
}

async function readPhoto(file, index, recognize, progress) {
  const canvas = await canvasFromFile(file, 2000);
  const shelf = findShelves(canvas);
  const words = await readWords(canvas, shelf, recognize, { onProgress: (x) => progress(x * 0.95) });
  const hits = [...matchWords(words, index), ...(await codeHits(canvas))];
  const placed = placeHits(hits, shelf, { width: canvas.width });
  progress(1);
  return proposal({ canvas, shelf, words, placed, frames: 1 });
}

// A clip along one shelf: a few frames spread over it. Neighbouring frames
// overlap, so the same pack is seen twice; how far it moved between them tells
// how far the camera moved. Frames are lined up that way (or, with nothing in
// common, assumed to follow on) and the packs placed along the whole shelf.
async function readVideo(file, index, recognize, progress) {
  const frames = await videoFrames(file, { count: 6, onProgress: (x) => progress(x * 0.15) });
  const per = []; let best = null, words0 = [];
  for (let i = 0; i < frames.length; i++) {
    const c = frames[i], shelf = findShelves(c);
    if (!best || shelf.bands.length > best.shelf.bands.length) best = { canvas: c, shelf };
    const words = await readWords(c, shelf, recognize, { onProgress: (x) => progress(0.15 + ((i + x) / frames.length) * 0.8) });
    if (i === Math.floor(frames.length / 2)) words0 = words;
    const hits = [];
    for (const h of [...matchWords(words, index), ...(await codeHits(c))]) {
      const lvl = levelIn(shelf, h.word.y + h.word.h / 2);
      if (lvl >= 0) hits.push({ ...h, lvl, rx: h.word.x / c.width, key: h.kind === 'own' ? h.item.id : h.item.code + h.item.trade });
    }
    per.push({ c, shelf, hits });
  }
  // Camera position of each frame, in frame widths.
  const offset = [0];
  for (let i = 1; i < per.length; i++) {
    const moved = [];
    // Panning right moves packs left: pair each pack with the nearest copy of
    // it that was further right in the frame before.
    for (const h of per[i].hits) {
      let d = Infinity;
      for (const g of per[i - 1].hits) if (g.key === h.key && g.lvl === h.lvl && g.rx - h.rx > -0.02) d = Math.min(d, g.rx - h.rx);
      if (d < 0.9) moved.push(d);
    }
    moved.sort((a, b) => a - b);
    const step = moved.length ? moved[moved.length >> 1] : null;
    offset.push(offset[i - 1] + (step !== null && step > -0.05 ? Math.max(0, step) : 1));
  }
  const all = [];
  for (let i = 0; i < per.length; i++) for (const h of per[i].hits) {
    all.push({ ...h, word: { ...h.word, x: (offset[i] + h.rx) * 10000 }, frame: per[i].c, frameShelf: per[i].shelf, frameWord: h.word });
  }
  const levels = best.shelf.bands.length;
  // A clip rarely starts exactly at the shelf's edge: the shelf starts just
  // before the first pack seen and ends just after the last.
  const xs = all.map((h) => h.word.x);
  const first = xs.length ? Math.min(...xs) : 0, last = xs.length ? Math.max(...xs) : (offset.at(-1) + 1) * 10000;
  const pad = (last - first) * 0.04 + 200;
  const left = Math.max(0, first - pad), right = last + pad * 3;
  const placed = placeHits(all.map((h) => ({ ...h, lvl: Math.min(levels - 1, h.lvl) })), { bands: best.shelf.bands, left, right, color: best.shelf.color }, { width: right });
  progress(1);
  return proposal({ canvas: best.canvas, shelf: best.shelf, words: words0, placed, frames: frames.length, video: true });
}
const levelIn = (shelf, y) => { const i = shelf.bands.findIndex((b) => y >= b.top - 8 && y <= b.bottom + 8); return i < 0 ? -1 : shelf.bands.length - 1 - i; };

function proposal({ canvas, shelf, words, placed, frames, video }) {
  const levels = Math.max(1, Math.min(7, shelf.bands.length));
  const slots = Math.max(1, Math.min(12, placed.slots));
  const thumb = scaled(canvas, canvas.width, canvas.height, 720).toDataURL('image/jpeg', 0.8);
  const items = placed.items.map((it, i) => {
    const src = it.frame || canvas, srcShelf = it.frameShelf || shelf, box = it.frameWord || it.box;
    const band = srcShelf.bands[srcShelf.bands.length - 1 - Math.min(it.level, srcShelf.bands.length - 1)] || { top: 0, bottom: src.height };
    const own = it.kind === 'own';
    return {
      key: i, kind: it.kind, on: true,
      drugId: own ? it.item.id : null, moh: own ? null : it.item,
      label: own ? drugName(it.item) : it.item.trade,
      level: Math.min(levels - 1, it.level), slot: Math.min(slots - 1, it.slot),
      crop: cropPack(src, box, band),
      // Where it was read, for the marker on the picture (only for photos).
      at: video ? null : { x: box.x / canvas.width, y: box.y / canvas.height, w: box.w / canvas.width, h: box.h / canvas.height },
    };
  });
  return {
    thumb, levels, slots, items, video, frames,
    color: shelf.color || '#0ea5e9',
    name: signName(words, shelf),
    type: 'shelf',
    bands: video ? [] : shelf.bands.map((b) => ({ top: b.top / canvas.height, bottom: b.bottom / canvas.height })),
  };
}

// ---------- review ----------
function review(props, onBuilt) {
  const hasPlaced = state.drugs.some((d) => d.loc);
  const body = document.createElement('div');
  body.className = 'pb-review';
  let mode = hasPlaced ? 'add' : 'replace';
  const unitName = (p) => p.name || `${t('pbUnitName')} ${p.n}`;
  const levelOpts = (p, v) => Array.from({ length: p.levels }, (_, i) => `<option value="${i}" ${i === v ? 'selected' : ''}>${i + 1}</option>`).join('');
  const slotOpts = (p, v) => Array.from({ length: p.slots }, (_, i) => `<option value="${i}" ${i === v ? 'selected' : ''}>${i + 1}</option>`).join('');
  const draw = () => {
    const total = props.reduce((n, p) => n + p.items.filter((i) => i.on).length, 0);
    body.innerHTML = `
      <p class="pbr-sum">${t('pbFound')}: <b data-pbr-units>${props.length}</b> ${t('pbUnits')} · <b data-pbr-total>${total}</b> ${t('pbDrugs')}</p>
      ${props.map((p, pi) => `
      <section class="pb-unit" data-pi="${pi}">
        <div class="pb-pic"><img src="${p.thumb}" alt="${esc(p.file)}">
          ${p.bands.map((b) => `<i class="pb-band" style="top:${b.top * 100}%;height:${(b.bottom - b.top) * 100}%"></i>`).join('')}
          ${p.items.filter((i) => i.at && i.on).map((i) => `<i class="pb-mark" style="left:${i.at.x * 100}%;top:${i.at.y * 100}%;width:${Math.max(2, i.at.w * 100)}%;height:${Math.max(2, i.at.h * 100)}%" title="${esc(i.label)}"></i>`).join('')}
          <small class="pb-file">${p.video ? '🎥' : '📷'} ${esc(p.file)}</small></div>
        <div class="pb-form">
          <div class="field"><label>${t('pbUnitLabel')}</label><input data-k="name" value="${esc(unitName(p))}" /></div>
          <div class="pb-row">
            <div class="field"><label>${t('pbType')}</label><select data-k="type">${TYPES.map((x) => `<option value="${x}" ${p.type === x ? 'selected' : ''}>${t('pbType_' + x)}</option>`).join('')}</select></div>
            <div class="field"><label>${t('pbLevels')}</label><input data-k="levels" type="number" min="1" max="7" value="${p.levels}" /></div>
            <div class="field"><label>${t('pbSlots')}</label><input data-k="slots" type="number" min="1" max="12" value="${p.slots}" /></div>
          </div>
        </div>
        <div class="pb-items">${p.items.length ? p.items.map((i) => `
          <div class="pb-item ${i.on ? '' : 'off'}" data-ii="${i.key}">
            <input type="checkbox" data-on ${i.on ? 'checked' : ''} aria-label="${esc(i.label)}" />
            ${i.crop ? `<img class="pb-crop" src="${i.crop}" alt="">` : '<span class="pb-crop"></span>'}
            <div class="grow"><b>${esc(i.label)}</b>${i.kind === 'own'
              ? `<small class="pb-tag own">${t('pbInStock')}</small>`
              : `<small class="pb-tag new">${t('pbNew')} · ${t('mohPrice')} ${money(i.moh.price)}</small>`}</div>
            <label class="pb-pos">${t('level')}<select data-lvl aria-label="${t('level')}">${levelOpts(p, i.level)}</select></label>
            <label class="pb-pos">${t('slot')}<select data-slot aria-label="${t('slot')}">${slotOpts(p, i.slot)}</select></label>
          </div>`).join('') : `<p class="pb-none">${t('pbNoneHere')}</p>`}</div>
      </section>`).join('')}
      <fieldset class="pb-mode"><legend>${t('pbWhere')}</legend>
        <label><input type="radio" name="pbmode" value="add" ${mode === 'add' ? 'checked' : ''}/> ${t('pbAdd')}</label>
        <label><input type="radio" name="pbmode" value="replace" ${mode === 'replace' ? 'checked' : ''}/> ${t('pbReplace')}</label>
        ${mode === 'replace' && hasPlaced ? `<small class="pb-warn">⚠ ${t('pbReplaceWarn')}</small>` : ''}
      </fieldset>`;
  };
  draw();
  const m = openModal({ title: t('pbReview'), body, wide: true,
    footer: `<button class="btn ghost" data-close>${t('cancel')}</button><button class="btn primary" data-pb-build>🧊 ${t('pbBuild')}</button>` });
  body.addEventListener('change', (e) => {
    const sec = e.target.closest('[data-pi]');
    if (e.target.name === 'pbmode') { mode = e.target.value; draw(); return; }
    if (!sec) return;
    const p = props[Number(sec.dataset.pi)];
    const k = e.target.dataset.k;
    if (k === 'name') p.name = e.target.value.trim();
    else if (k === 'type') p.type = e.target.value;
    else if (k === 'levels' || k === 'slots') {
      p[k] = Math.max(1, Math.min(k === 'levels' ? 7 : 12, Math.round(Number(e.target.value) || 1)));
      for (const i of p.items) { i.level = Math.min(i.level, p.levels - 1); i.slot = Math.min(i.slot, p.slots - 1); }
      draw(); return;
    }
    const row = e.target.closest('[data-ii]'); if (!row) return;
    const it = p.items.find((x) => x.key === Number(row.dataset.ii));
    if (e.target.matches('[data-on]')) { it.on = e.target.checked; draw(); }
    if (e.target.matches('[data-lvl]')) it.level = Number(e.target.value);
    if (e.target.matches('[data-slot]')) it.slot = Number(e.target.value);
  });
  m.el.querySelector('[data-pb-build]').addEventListener('click', () => {
    const made = build(props, mode);
    m.close();
    toast(`🧊 ${made.units.length} ${t('pbUnits')} · ${made.placed} ${t('pbDrugs')}${made.created ? ` · ${made.created} ${t('pbNewDrugs')}` : ''}${made.crowded ? ` · ${t('pbCrowded')}` : ''}`, made.crowded ? 'warn' : 'ok', 7000);
    onBuilt?.(made.units);
  });
}

// ---------- building ----------
export function build(props, mode = 'add') {
  if (mode === 'replace') for (const u of [...state.layout.units]) removeUnit(u.id);
  const units = []; let placed = 0, created = 0, crowded = false;
  for (const p of props) {
    const u = addUnit(p.type || 'shelf'); if (!u) { crowded = true; break; }
    const width = Math.round(Math.max(1.2, Math.min(4.8, p.slots * 0.5)) * 10) / 10;
    const spot = findSpot(width, DEPTH[u.type] || 0.45, u.id);
    if (!spot.free) crowded = true;
    updateUnit(u.id, {
      name: p.name || `${t('pbUnitName')} ${p.n}`, nameAr: p.name || `${t('pbUnitName')} ${p.n}`,
      levels: p.levels, slots: p.slots, width, color: p.color || u.color, x: spot.x, z: spot.z, rot: spot.rot, fromPhoto: true,
    });
    units.push(u.id);
    for (const it of p.items) {
      if (!it.on) continue;
      const loc = { unit: u.id, level: it.level, slot: it.slot };
      let d = it.drugId ? getDrug(it.drugId) : null;
      if (!d && it.moh) {
        d = state.drugs.find((x) => x.name.toLowerCase() === it.moh.trade.toLowerCase());
        if (!d) {
          d = addDrug({
            name: it.moh.trade, generic: ingredientOf(it.moh.generic) || it.moh.generic, form: packForm(it.moh.form),
            price: it.moh.price, cost: 0, qty: 0, category: 'Other', color: p.color || '#64748b', confirm: true, mohCode: it.moh.code,
            batches: [{ id: 'b' + Math.random().toString(36).slice(2, 8), batch: '', expiry: '', qty: 0 }],
          });
          created++;
        }
      }
      if (!d) continue;
      setLocation(d.id, loc); placed++;
      if (it.crop && !d.photo) updateDrug(d.id, { photo: it.crop });
    }
  }
  logEvent('layout', `built ${units.length} units from photos (${placed} drugs, ${created} new)`);
  return { units, placed, created, crowded };
}

// A free place for a new unit: along the back wall, then the side walls, then
// out on the floor, never on another unit or the counter, and never in front
// of the door. Units are axis aligned (rotations are quarter turns).
export function findSpot(width, depth, selfId) {
  const { room, counter, entrance } = state.layout;
  const W = room.width, D = room.depth, gap = 0.9, wallGap = 0.12;
  const rect = (x, z, rot, w, d) => { const q = Math.abs(Math.sin(rot)) > 0.5; return { x0: x - (q ? d : w) / 2, x1: x + (q ? d : w) / 2, z0: z - (q ? w : d) / 2, z1: z + (q ? w : d) / 2 }; };
  const others = state.layout.units.filter((u) => u.id !== selfId).map((u) => rect(u.x, u.z, u.rot || 0, u.width, DEPTH[u.type] || 0.45));
  if (counter) others.push(rect(counter.x, counter.z, 0, counter.width, counter.depth));
  const door = { x0: entrance.x - 1.4, x1: entrance.x + 1.4, z0: entrance.z - 2.6, z1: entrance.z + 1 };
  const hit = (a, b, m) => a.x0 < b.x1 + m && a.x1 > b.x0 - m && a.z0 < b.z1 + m && a.z1 > b.z0 - m;
  const ok = (r) => r.x0 >= -W / 2 && r.x1 <= W / 2 && r.z0 >= -D / 2 && r.z1 <= D / 2 && !hit(r, door, 0) && !others.some((o) => hit(r, o, gap));
  const cands = [];
  for (let x = -W / 2 + width / 2 + wallGap; x <= W / 2 - width / 2; x += 0.25) cands.push({ x, z: -D / 2 + depth / 2 + wallGap, rot: 0 });
  for (let z = -D / 2 + width / 2 + 0.3; z <= D / 2 - width / 2; z += 0.25) {
    cands.push({ x: -W / 2 + depth / 2 + wallGap, z, rot: Math.PI / 2 });
    cands.push({ x: W / 2 - depth / 2 - wallGap, z, rot: -Math.PI / 2 });
  }
  for (let z = -D / 2 + 1.5; z <= D / 2 - 1.5; z += 0.5) for (let x = -W / 2 + width / 2 + 1; x <= W / 2 - width / 2 - 1; x += 0.5) cands.push({ x, z, rot: 0 });
  for (const c of cands) if (ok(rect(c.x, c.z, c.rot, width, depth))) return { ...c, free: true };
  return { x: 0, z: 0.4, rot: 0, free: false };
}
