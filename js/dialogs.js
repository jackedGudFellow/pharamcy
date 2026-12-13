// Add/edit drug form and drug detail dialog, both with a live 3D model.
import { requirePharmacist, isCashier } from './staff.js';
import { loadMoh, searchMoh, ingredientOf, packForm } from './moh.js';
import { state, dayStart, addDrug, updateDrug, removeDrug, byBarcode, alternatives, status, daysToExpiry, locLabel, unitById, receiveStock, getDrug, forecast, writeOff, getSupplier, isExpired } from './store.js';
import { t, money, drugName, formName, FORM_KEYS, unitName, isAr, norm } from './i18n.js';
import { openModal, esc, toast, confirmBox, $ } from './ui.js';
import { load3D, loaded3D } from './lazy3d.js';

// Pack textures only exist once 3D has been loaded; nothing to clear before that.
const invalidateTextures = (id) => loaded3D()?.invalidateTextures(id);
// Rotating 3D pack preview, created once the 3D code has loaded (if the dialog is still open).
function makeViewer(host, then) {
  load3D().then(({ DrugViewer }) => { if (host.isConnected) then(new DrugViewer(host)); }).catch(() => { /* no 3D on this device */ });
}
import { openCameraScanner, keepGS } from './scanner.js';
import { parseGS1, normCode } from './gs1.js';

// Lets a field take a GS1 pack scan (USB scanner or camera) and spread it into
// barcode / batch / expiry inputs. onPack(pack) runs after filling.
function acceptPackScans(input, fill, onPack) {
  const apply = (raw) => { const p = parseGS1(raw); if (!p) return false; fill(p); onPack?.(p); return true; };
  input.addEventListener('keydown', (e) => {
    if (keepGS(e, input)) return;
    if (e.key === 'Enter' && apply(input.value)) e.preventDefault();
  });
  input.addEventListener('change', () => apply(input.value));
  return apply;
}

// The shortest path for a pack the shop has never stocked: the name is the only
// required field, the scanned code is linked to the drug, and a GS1 pack fills
// its own batch and expiry.
export function openQuickAdd(opts = {}) {
  const raw = String(opts.code || '').trim();
  const pack = parseGS1(raw);
  const code = pack?.ean || raw;
  const linked = [...new Set([pack?.gtin, pack?.ean].filter(Boolean))].filter((c) => c !== code);
  const body = document.createElement('div');
  body.innerHTML = `
    <div class="quick-code">
      <small>${t('scannedCode')}</small><b>${esc(code || '?')}</b>
      ${pack ? `<div class="quick-tags"><span class="pill ok">${t('gtin')}: ${esc(pack.gtin)}</span>
        ${pack.batch ? `<span class="pill loc">${t('batch')}: ${esc(pack.batch)}</span>` : ''}
        ${pack.expiry ? `<span class="pill loc">${t('expiry')}: ${esc(pack.expiry)}</span>` : ''}
        ${pack.serial ? `<span class="pill loc">${t('serial')}: ${esc(pack.serial)}</span>` : ''}</div>` : ''}
    </div>
    <div class="fields">
      <div class="field full"><label>${t('name')} *</label><input name="name" placeholder="Panadol 500mg" autocomplete="off" /></div>
      <div class="field full"><label>${t('barcode')}</label><input name="barcode" value="${esc(code)}" readonly /></div>
      <div class="field"><label>${t('price')} (IQD)</label><input name="price" type="number" min="0" step="250" /></div>
      <div class="field"><label>${t('unitsReceived')}</label><input name="units" type="number" min="0" step="1" placeholder="0" /></div>
      <div class="field"><label>${t('costPerUnit')} (IQD)</label><input name="cost" type="number" min="0" step="250" placeholder="0" /></div>
      <div class="field"><label>${t('batch')}</label><input name="batch" value="${esc(pack?.batch || '')}" /></div>
      <div class="field"><label>${t('expiry')}</label><input name="expiry" type="date" value="${esc(pack?.expiry || '')}" /></div>
    </div>
    <p class="note">${t('quickAddHint')}</p>
    <p class="note">${t('quickAddStockHint')}</p>`;
  const footer = `<button class="btn ghost" data-close>${t('cancel')}</button><button class="btn primary" data-save>${t('save')}</button>`;
  const m = openModal({ title: t('quickAddTitle'), body, footer });
  const f = (n) => body.querySelector(`[name="${n}"]`);
  setTimeout(() => f('name').focus(), 60);
  $('[data-save]', m.el).addEventListener('click', async () => {
    const name = f('name').value.trim();
    if (!name) { f('name').focus(); toast(`${t('name')} *`, 'warn'); return; }
    const barcode = f('barcode').value.trim();
    // Every code this drug will answer to must be free: the printed barcode
    // and the GTIN from a GS1 pack, exactly as the full drug form checks.
    const clash = [barcode, ...linked].filter(Boolean).map(byBarcode).find(Boolean);
    if (clash) { toast(`${t('barcode')}: ${drugName(clash)}`, 'error'); f('barcode').focus(); return; }
    const units = Math.max(0, Math.round(Number(f('units').value) || 0));
    const cost = Math.max(0, Number(f('cost').value) || 0);
    if (units > 0 && !(cost > 0)) { f('cost').focus(); toast(t('costRequired'), 'warn'); return; }
    const defaultBatch = 'LOT-' + new Date().toISOString().slice(2, 10).replace(/-/g, '');
    const batch = f('batch').value.trim() || (units > 0 ? defaultBatch : '');
    const expiry = f('expiry').value;
    // Creating a drug with a code is a pharmacist's edit, like changing one.
    // The till and scan-pharmacy already hide this from cashiers; this guard
    // keeps any other caller from writing a drug without approval (F10).
    if (!(await requirePharmacist('reasonCodes'))) return;
    // No invented stock: a new drug starts at zero. Units entered here go
    // through the normal receiving path, so they carry a cost and an audit row.
    const saved = addDrug({
      name, barcode, barcodes: linked,
      price: Math.max(0, Number(f('price').value) || 0), cost,
      qty: 0, batch, expiry,
      loc: opts.loc || null, fridge: !!opts.fridge,
      form: 'box', color: PALETTE[Math.floor(Math.random() * PALETTE.length)],
    });
    if (units > 0) receiveStock(saved.id, { batch: batch || defaultBatch, expiry, qty: units, cost });
    toast(`${t('saved')} · ${drugName(saved)}`, 'ok');
    m.close();
    opts.onSaved?.(saved);
  });
  return m;
}

const PALETTE = ['#1d4ed8', '#0891b2', '#0f766e', '#16a34a', '#65a30d', '#ca8a04', '#ea580c', '#dc2626', '#db2777', '#9333ea', '#4f46e5', '#334155'];

export function statusPill(d) {
  const s = status(d);
  const label = { ok: t('inStock'), low: t('lowStock'), out: t('outOfStock'), expiring: t('expiring'), expired: t('expired') }[s];
  return `<span class="pill ${s}">${esc(label)}</span>`;
}

const roundTo = (n, step = 250) => Math.round(n / step) * step;

// Shrinks a photo to a small JPEG data URL so it fits in browser storage.
function readPhoto(file, max = 384) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const k = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(img.src);
      resolve(c.toDataURL('image/jpeg', 0.78));
    };
    img.onerror = reject;
    img.src = URL.createObjectURL(file);
  });
}

// opts: { drug?, prefill?: {barcode, loc}, onSaved? }
export function openDrugForm(opts = {}) {
  // A cashier may not add or edit medicines; the shared pharmacy would refuse
  // the change, so say so before opening a form (7lmiq.md F-02).
  if (isCashier()) { toast(t('pharmacistOnly'), 'warn', 5000); return; }
  const editing = opts.drug;
  const d = editing ? { ...editing, loc: editing.loc ? { ...editing.loc } : null } : {
    name: '', nameAr: '', generic: '', barcode: '', category: '', form: 'box', color: PALETTE[Math.floor(Math.random() * PALETTE.length)],
    cost: '', price: '', qty: 1, minStock: 5, expiry: '', batch: '', rx: false, fridge: false, loc: null, ...(opts.prefill || {}),
  };
  const cats = [...new Set(state.drugs.map((x) => x.category).filter(Boolean))];
  const units = state.layout.units;
  const loc = d.loc || { unit: '', level: 0, slot: 0 };

  const body = document.createElement('div');
  body.innerHTML = `
    ${opts.prefill ? `<div class="note" style="margin-bottom:12px">${esc(t('prefilled'))}</div>` : ''}
    <div class="form-grid">
      <div class="fields">
        <div class="field moh-field"><label>${t('name')} *</label><input name="name" value="${esc(d.name)}" placeholder="${t('nameHint')}" autocomplete="off" aria-autocomplete="list" aria-controls="mohSuggest" /><div class="moh-suggest" id="mohSuggest" role="listbox" hidden></div></div>
        <div class="field"><label>${t('nameAr')}</label><input name="nameAr" dir="rtl" value="${esc(d.nameAr)}" placeholder="بنادول ٥٠٠ ملغ" /></div>
        <div class="field"><label>${t('generic')}</label><input name="generic" value="${esc(d.generic)}" placeholder="Paracetamol" /></div>
        <div class="field"><label>${t('category')}</label><input name="category" list="catList" value="${esc(d.category)}" /><datalist id="catList">${cats.map((c) => `<option value="${esc(c)}">`).join('')}</datalist></div>
        <div class="field full"><label>${t('supplier')}</label><select name="supplierId">${state.suppliers.map((s) => `<option value="${s.id}" ${d.supplierId === s.id ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select></div>
        <div class="field full"><label>${t('barcode')}</label><div class="inline"><input name="barcode" inputmode="numeric" value="${esc(d.barcode)}" /><button type="button" class="icon-btn" data-cam title="${t('camera')}"><svg viewBox="0 0 24 24"><path d="M3 8a2 2 0 0 1 2-2h2l2-2h6l2 2h2a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><circle cx="12" cy="13" r="3.5"/></svg></button></div></div>
        <div class="field full"><label>${t('otherBarcodes')}</label><input name="barcodes" value="${esc((Array.isArray(d.barcodes) ? d.barcodes : []).join(', '))}" placeholder="${t('otherBarcodesHint')}" /></div>
        <div class="field full"><label>${t('form')}</label><div class="form-forms">${FORM_KEYS.map((f) => `<button type="button" data-form="${f}" class="${d.form === f ? 'on' : ''}">${esc(formName(f))}</button>`).join('')}</div></div>
        <div class="field full"><label>${t('color')}</label><div class="colors">${PALETTE.map((c) => `<button type="button" data-color="${c}" style="background:${c}" class="${d.color === c ? 'on' : ''}" aria-label="${t('color')} ${c}" aria-pressed="${d.color === c}"></button>`).join('')}<input type="color" name="color" value="${esc(d.color)}" /></div></div>
        <div class="field full"><label>${t('photo')}</label>
          <div class="photo-row"><div class="photo-thumb" data-thumb>${d.photo ? `<img src="${d.photo}" alt="">` : '📷'}</div>
            <div><label class="btn sm"><input type="file" accept="image/*" capture="environment" data-photo hidden />${t('photo').split(' (')[0]}</label>
            <button type="button" class="link-btn" data-nophoto ${d.photo ? '' : 'hidden'}>${t('removePhoto')}</button>
            <div style="color:var(--muted);font-size:12px;margin-top:4px">${t('photoHint')}</div></div></div></div>
        <div class="field"><label>${t('cost')} (IQD) *</label><input name="cost" type="number" min="0" step="250" value="${esc(d.cost)}" /></div>
        <div class="field"><label>${t('price')} (IQD) *</label><input name="price" type="number" min="0" step="250" value="${esc(d.price)}" /><small class="moh-price" data-moh-price hidden></small></div>
        ${editing && d.batches?.length > 1 ? `<div class="field full note">${t('stockEditNote')}</div>` : ''}
        <div class="field"><label>${t('stock')}</label><input name="qty" type="number" min="0" value="${esc(d.qty)}" /></div>
        <div class="field"><label>${t('minStock')}</label><input name="minStock" type="number" min="0" value="${esc(d.minStock)}" /></div>
        <div class="field"><label>${t('expiry')}</label><input name="expiry" type="date" value="${esc(d.expiry)}" /></div>
        <div class="field"><label>${t('batch')}</label><input name="batch" value="${esc(d.batch)}" /></div>
        <div class="field full"><div class="checks">
          <label class="toggle"><input type="checkbox" name="rx" ${d.rx ? 'checked' : ''}/> ${t('rx')}</label>
          <label class="toggle"><input type="checkbox" name="fridge" ${d.fridge ? 'checked' : ''}/> ${t('fridge')}</label>
        </div></div>
        <div class="field full"><label>${t('location')}</label>
          <div class="sp-selects">
            <select name="unit"><option value="">—</option>${units.map((u) => `<option value="${u.id}" ${loc.unit === u.id ? 'selected' : ''}>${u.id} · ${esc(unitName(u))}</option>`).join('')}</select>
            <select name="level"></select><select name="slot"></select>
          </div>
        </div>
      </div>
      <div class="form-side">
        <div class="preview3d" data-preview><div class="cap">${t('preview')}</div></div>
        <div class="margin-box fin"><small>${t('profit')} / ${t('each')}</small><div class="v" data-margin>—</div></div>
      </div>
    </div>`;

  const footer = `${editing ? `<button class="btn ghost danger" data-del>${t('delete')}</button><span class="spacer"></span>` : ''}<button class="btn ghost" data-close>${t('cancel')}</button><button class="btn primary" data-save>${t('save')}</button>`;
  let viewer, closed = false, previewTimer;
  const m = openModal({ title: editing ? `${t('edit')} · ${drugName(editing)}` : t('addDrug'), body, footer, wide: true, onClose: () => { closed = true; clearTimeout(previewTimer); viewer?.dispose(); } });
  const f = (n) => body.querySelector(`[name="${n}"]`);

  const fillLevels = () => {
    const u = unitById(f('unit').value);
    f('level').innerHTML = u ? Array.from({ length: u.levels }, (_, i) => `<option value="${i}">${t('level')} ${i + 1}</option>`).join('') : '<option>—</option>';
    f('slot').innerHTML = u ? Array.from({ length: u.slots }, (_, i) => `<option value="${i}">${t('slot')} ${i + 1}</option>`).join('') : '<option>—</option>';
    f('level').disabled = f('slot').disabled = !u;
  };
  fillLevels();
  if (loc.unit) { f('level').value = loc.level; f('slot').value = loc.slot; }
  f('unit').addEventListener('change', () => { fillLevels(); if (f('unit').value === 'F') f('fridge').checked = true; });

  const read = () => ({
    name: f('name').value.trim(), nameAr: f('nameAr').value.trim(), generic: f('generic').value.trim(), category: f('category').value.trim(),
    barcode: f('barcode').value.trim(), barcodes: f('barcodes').value.split(/[\s,;]+/).map((c) => c.trim()).filter(Boolean),
    form: d.form, color: f('color').value,
    cost: Number(f('cost').value) || 0, price: Number(f('price').value) || 0, qty: Math.max(0, Number(f('qty').value) || 0),
    minStock: Math.max(0, Number(f('minStock').value) || 0), expiry: f('expiry').value, batch: f('batch').value.trim(),
    rx: f('rx').checked, fridge: f('fridge').checked, photo: d.photo || undefined, supplierId: f('supplierId').value,
    ingredientKey: f('generic').value.trim().toLowerCase().split(/[+,]/)[0].trim().replace(/\s+/g, '-') || undefined,
    loc: f('unit').value ? { unit: f('unit').value, level: Number(f('level').value), slot: Number(f('slot').value) } : null,
  });

  const refresh = () => {
    const v = read();
    const per = v.price - v.cost;
    body.querySelector('[data-margin]').innerHTML = v.price ? `${money(per)} <small>(${v.price ? Math.round((per / v.price) * 100) : 0}%)</small>` : '—';
    body.querySelector('.margin-box').style.opacity = v.price ? 1 : 0.6;
    if (!f('price').value && v.cost) f('price').placeholder = String(roundTo(v.cost * 1.35));
    clearTimeout(previewTimer);
    previewTimer = setTimeout(() => {
      if (closed) return;
      invalidateTextures('__preview');
      viewer?.setDrug({ ...v, id: '__preview', name: v.name || 'New drug' });
    }, 120);
  };

  setTimeout(() => { f('name').focus(); makeViewer(body.querySelector('[data-preview]'), (v) => { if (closed) { v.dispose(); return; } viewer = v; refresh(); }); }, 60);
  body.addEventListener('input', refresh);
  bindMohLookup(body, f, d, (form) => body.querySelectorAll('[data-form]').forEach((x) => x.classList.toggle('on', x.dataset.form === form)), refresh);
  body.querySelectorAll('[data-form]').forEach((b) => b.addEventListener('click', () => {
    d.form = b.dataset.form; body.querySelectorAll('[data-form]').forEach((x) => x.classList.toggle('on', x === b)); refresh();
  }));
  body.querySelectorAll('[data-color]').forEach((b) => b.addEventListener('click', () => {
    f('color').value = b.dataset.color; body.querySelectorAll('[data-color]').forEach((x) => { x.classList.toggle('on', x === b); x.setAttribute('aria-pressed', String(x === b)); }); refresh();
  }));
  body.querySelector('[data-photo]').addEventListener('change', async (e) => {
    const file = e.target.files[0]; if (!file) return;
    try {
      d.photo = await readPhoto(file);
      body.querySelector('[data-thumb]').innerHTML = `<img src="${d.photo}" alt="">`;
      body.querySelector('[data-nophoto]').hidden = false; refresh();
    } catch (_) { toast(t('imageError'), 'error'); }
  });
  body.querySelector('[data-nophoto]').addEventListener('click', (e) => {
    d.photo = undefined; body.querySelector('[data-thumb]').textContent = '📷'; e.target.hidden = true; refresh();
  });
  const fillPack = (p) => {
    f('barcode').value = p.ean;
    if (p.batch && !editing) f('batch').value = p.batch;
    if (p.expiry && !editing) f('expiry').value = p.expiry;
    refresh();
  };
  const applyPack = acceptPackScans(f('barcode'), fillPack, () => { if (!editing) toast(t('gs1Filled'), 'ok'); });
  body.querySelector('[data-cam]').addEventListener('click', () => openCameraScanner((code) => { if (!applyPack(code)) { f('barcode').value = code; refresh(); } }));

  $('[data-save]', m.el).addEventListener('click', async () => {
    const v = read();
    if (!v.name) { f('name').focus(); toast(`${t('name')} *`, 'warn'); return; }
    if (!f('price').value && f('price').placeholder) v.price = Number(f('price').placeholder);
    // Prices and cost can't be negative; selling below cost needs a second look.
    for (const k of ['price', 'cost']) if (Number(v[k]) < 0) { f(k).focus(); toast(t('priceNegative'), 'error'); return; }
    if (v.price > 0 && v.cost > 0 && v.price < v.cost && !(await confirmBox(`${t('priceBelowCostQ')} (${money(v.price)} < ${money(v.cost)})`, t('saveAnyway')))) { f('price').focus(); return; }
    // Changing an existing drug's price, cost, stock or codes needs a
    // pharmacist (as "Set prices" already did) when staff logins are on.
    // Codes are a drug edit too: a cashier must not add or change them.
    const codesOf = (x) => [x.barcode, ...(x.barcodes || [])].filter(Boolean).map((c) => c.trim()).sort().join('\n');
    const priceStockChanged = editing && (v.price !== editing.price || v.cost !== editing.cost || v.qty !== editing.qty);
    const codesChanged = editing && codesOf(v) !== codesOf(editing);
    if (editing && (priceStockChanged || codesChanged)
      && !(await requirePharmacist(codesChanged && !priceStockChanged ? 'reasonCodes' : 'reasonPriceStock'))) return;
    if (!m.el.isConnected) return;
    const clash = [v.barcode, ...v.barcodes].filter(Boolean).map(byBarcode).find((x) => x && x.id !== editing?.id);
    if (clash) { toast(`${t('barcode')}: ${drugName(clash)}`, 'error'); f('barcode').focus(); return; }
    // A new drug is a pharmacist's edit too. The form already closes for a
    // cashier; this keeps the rule beside the write itself (F10).
    if (!editing && !(await requirePharmacist('reasonCodes'))) return;
    let saved;
    if (editing) { invalidateTextures(editing.id); updateDrug(editing.id, v); saved = editing; }
    else saved = addDrug(v);
    toast(`${t('saved')} · ${drugName(saved)}`, 'ok');
    m.close();
    opts.onSaved?.(saved);
  });
  $('[data-del]', m.el)?.addEventListener('click', async () => {
    if (await requirePharmacist('reasonDelete') && await confirmBox(t('confirmDelete'), t('delete'))) { removeDrug(editing.id); m.close(); }
  });
  return m;
}

// Drug detail: rotating model, prices, stock, location, alternatives.
export function openDrugDetail(drug, actions = {}) {
  const alts = alternatives(drug);
  const days = daysToExpiry(drug);
  const margin = drug.price ? Math.round(((drug.price - drug.cost) / drug.price) * 100) : 0;
  const u = drug.loc && unitById(drug.loc.unit);
  const fc = forecast(drug);
  const sup = getSupplier(drug.supplierId);
  const locale = isAr() ? 'ar-IQ' : 'en-GB';
  const ph = [...(drug.priceHistory || [])].reverse().slice(0, 6);
  const body = document.createElement('div');
  body.innerHTML = `
    <div class="detail">
      <div><div class="preview3d" data-preview><div class="cap">↻ ${esc(formName(drug.form))}</div></div></div>
      <div>
        <h4>${esc(drugName(drug))}</h4>
        <div class="sub">${[isAr() ? (drug.nameAr ? drug.name : '') : drug.nameAr, drug.generic].filter(Boolean).map(esc).join(' · ')}</div>
        <div class="tt-row" style="display:flex;gap:6px;flex-wrap:wrap">${statusPill(drug)}${drug.rx ? `<span class="pill rx">${t('rx')}</span>` : ''}${drug.fridge ? `<span class="pill fridge">❄ ${t('fridge')}</span>` : ''}<span class="pill loc">${esc(locLabel(drug.loc))}</span></div>
        <div class="kv">
          <div class="fin"><small>${t('cost')}</small><b>${money(drug.cost)}</b></div>
          <div><small>${t('price')}</small><b>${money(drug.price)}</b></div>
          <div class="fin"><small>${t('margin')}</small><b style="color:var(--ok)">${money(drug.price - drug.cost)} · ${margin}%</b></div>
          <div><small>${t('stock')}</small><b>${drug.qty} ${t('units')}</b></div>
          <div><small>${t('expiry')}</small><b>${esc(drug.expiry || '—')}</b>${Number.isFinite(days) ? `<small>${days} ${t('days')}</small>` : ''}</div>
          <div><small>${t('barcode')}</small><b style="font-size:12.5px">${esc(drug.barcode || '—')}</b><small>${t('batch')}: ${esc(drug.batch || '—')}</small></div>
        </div>
        <div class="forecast-line">📈 ${fc.perDay > 0 ? `${fc.perDay.toFixed(1)} ${t('perDay')} · ${t('lastsAbout')} ${Math.round(fc.daysLeft)} ${t('days')}` : t('neverSold')}${fc.lastSold !== null ? ` · ${t('lastSold')} ${fc.lastSold} ${t('daysAgo')}` : ''}${sup ? ` · 🚚 ${esc(sup.name)}` : ''}</div>
        <b style="font-size:13px">${t('batches')}</b>
        <div class="batch-list">${drug.batches.map((b, i) => { const bd = b.expiry ? Math.round((dayStart(b.expiry) - new Date(new Date().toDateString())) / 864e5) : null; return `
          <div class="batch-row ${i === 0 && drug.qty > 0 ? 'first' : ''}"><span class="pill loc">${esc(b.batch || '—')}</span><span>${esc(b.expiry || '—')}${bd !== null ? ` <small>(${bd} ${t('days')})</small>` : ''}</span><b>${b.qty} ${t('units')}</b>${isExpired(b) ? `<span class="pill expired">${t('expiredR')}</span>` : i === 0 && drug.qty > 0 ? `<span class="pill ok">${t('sellsFirst')}</span>` : ''}${b.qty > 0 && !isCashier() ? `<button class="link-btn" data-wo="${b.id}" title="${t('writeOff')}">🗑</button>` : ''}</div>`; }).join('')}</div>
        <details class="ph-hist fin"><summary>${t('priceHistory')} (${(drug.priceHistory || []).length})</summary>${ph.length ? ph.map((p) => `<div class="batch-row"><small>${new Date(p.at).toLocaleDateString(locale, { day: 'numeric', month: 'short', year: '2-digit' })}</small><span>${t('cost')} ${money(p.oldCost)} → <b>${money(p.cost)}</b></span><span>${t('price')} ${money(p.oldPrice)} → <b>${money(p.price)}</b></span>${p.by ? `<small>${esc(p.by)}</small>` : ''}${p.invoiceNumber ? `<small class="ph-invoice">${t('invoicePriceFrom')}: ${esc(p.invoiceNumber)}${p.supplier ? ` · ${esc(p.supplier)}` : ''}</small>` : ''}</div>`).join('') : `<small style="color:var(--muted)">${t('noPriceChanges')}</small>`}</details>
        ${(drug.barcodes || []).length ? `<div class="sub">${t('linkedCodes')}: ${drug.barcodes.map(esc).join(', ')}</div>` : ''}
        ${u ? `<div class="sub">📍 ${esc(unitName(u))} · ${t('level')} ${drug.loc.level + 1} · ${t('slot')} ${drug.loc.slot + 1}</div>` : ''}
        <b style="font-size:13px">${t('alternativesTitle')}</b>
        <div class="alt-list">${alts.length ? alts.map((a) => `
          <div class="alt" data-alt="${a.id}"><span class="swatch" style="background:${a.color};height:26px;width:6px"></span>
            <div class="grow"><b>${esc(drugName(a))}</b><div style="color:var(--muted);font-size:12px">${a.qty} ${t('units')} · ${esc(locLabel(a.loc))}</div></div><b>${money(a.price)}</b></div>`).join('') : `<div style="color:var(--muted);font-size:13px">${t('noAlternatives')}</div>`}</div>
        <div class="detail-actions">
          ${drug.qty > 0 && actions.onAdd ? `<button class="btn primary" data-act="add">＋ ${t('addToSale')}</button>` : ''}
          ${drug.loc && actions.onWalk ? `<button class="btn" data-act="walk">🚶 ${t('walk')}</button>` : ''}
          <button class="btn" data-act="locate">📍 ${t('locate')}</button>
          ${isCashier() ? '' : `<button class="btn" data-act="receive">📦 ${t('receiveStock')}</button>`}
          <button class="btn ghost" data-act="label">🏷 ${t('labels')}</button>
          ${isCashier() ? '' : `<button class="btn ghost" data-act="edit">${t('edit')}</button>`}
        </div>
      </div>
    </div>`;
  let viewer;
  let closed = false;
  const m = openModal({ title: drugName(drug), body, wide: true, onClose: () => { closed = true; viewer?.dispose(); } });
  setTimeout(() => makeViewer(body.querySelector('[data-preview]'), (v) => { if (closed) { v.dispose(); return; } viewer = v; viewer.setDrug(drug); }), 50);
  body.querySelectorAll('[data-alt]').forEach((el) => el.addEventListener('click', () => { m.close(); actions.onOpen?.(el.dataset.alt); }));
  body.querySelector('[data-act="add"]')?.addEventListener('click', () => { actions.onAdd(drug.id); m.close(); });
  body.querySelector('[data-act="locate"]').addEventListener('click', () => { m.close(); actions.onLocate?.(drug.id); });
  body.querySelector('[data-act="walk"]')?.addEventListener('click', () => { m.close(); actions.onWalk(drug.id); });
  body.querySelector('[data-act="edit"]')?.addEventListener('click', () => { m.close(); openDrugForm({ drug }); });
  body.querySelector('[data-act="label"]').addEventListener('click', () => { m.close(); actions.onLabel?.(drug.id); });
  body.querySelectorAll('[data-wo]').forEach((btn) => btn.addEventListener('click', () => { m.close(); openWriteOff(drug, btn.dataset.wo, () => openDrugDetail(getDrug(drug.id), actions)); }));
  body.querySelector('[data-act="receive"]')?.addEventListener('click', () => { m.close(); openReceiveStock(drug, () => openDrugDetail(getDrug(drug.id), actions)); });
  return m;
}

// Receiving a delivery adds a new batch with its own expiry date.
export function openReceiveStock(drug, after) {
  if (isCashier()) { toast(t('pharmacistOnly'), 'warn', 5000); return; }
  const body = document.createElement('div');
  body.innerHTML = `
    <div class="note" style="margin-bottom:12px">${esc(t('scanPackHint'))}</div>
    <div class="fields">
      <div class="field"><label>${t('batch')}</label><div class="inline"><input name="batch" placeholder="e.g. LOT-2611" autocomplete="off" /><button type="button" class="icon-btn" data-cam title="${t('camera')}"><svg viewBox="0 0 24 24"><path d="M3 8a2 2 0 0 1 2-2h2l2-2h6l2 2h2a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><circle cx="12" cy="13" r="3.5"/></svg></button></div></div>
      <div class="field"><label>${t('expiry')}</label><input name="expiry" type="date" /></div>
      <div class="field"><label>${t('qty')} *</label><input name="qty" type="number" min="1" value="10" /></div>
      <div class="field"><label>${t('costPerUnit')}</label><input name="cost" type="number" min="0" step="250" placeholder="${drug.cost}" /></div>
    </div>`;
  const m = openModal({ title: `${t('receiveStock')} · ${drugName(drug)}`, body, footer: `<button class="btn ghost" data-close>${t('cancel')}</button><button class="btn primary" data-ok>${t('save')}</button>` });
  const f = (n) => body.querySelector(`[name="${n}"]`);
  setTimeout(() => f('batch').focus(), 60);
  // Scanning the box's DataMatrix into the batch field fills batch and expiry.
  const applyPack = acceptPackScans(f('batch'), (p) => {
    f('batch').value = p.batch || '';
    if (p.expiry) f('expiry').value = p.expiry;
  }, (p) => {
    if (drug.barcode && normCode(drug.barcode) !== normCode(p.gtin)) toast(`${t('wrongProduct')} (${p.ean})`, 'error', 5000);
    else toast(t('gs1Filled'), 'ok');
    f('qty').focus(); f('qty').select();
  });
  body.querySelector('[data-cam]').addEventListener('click', () => openCameraScanner((code) => { if (!applyPack(code)) f('batch').value = code; }));
  $('[data-ok]', m.el).addEventListener('click', () => {
    const qty = Math.round(Number(f('qty').value));
    if (!(qty > 0)) { f('qty').focus(); return; }
    receiveStock(drug.id, { batch: f('batch').value.trim() || 'LOT-' + new Date().toISOString().slice(2, 10).replace(/-/g, ''), expiry: f('expiry').value, qty, cost: Number(f('cost').value) || 0 });
    toast(`${t('received')} · +${qty}`, 'ok');
    m.close(); after?.();
  });
}

// Remove damaged or expired units from a batch and record the loss.
export async function openWriteOff(drug, batchId, after) {
  if (isCashier()) { toast(t('pharmacistOnly'), 'warn', 5000); return; }
  if (!(await requirePharmacist('reasonWriteOff'))) return;
  const b = drug.batches.find((x) => x.id === batchId); if (!b) return;
  const body = `<p>${esc(drugName(drug))} · ${t('batch')} <b>${esc(b.batch)}</b> · ${esc(b.expiry || '—')}</p>
    <div class="fields"><div class="field"><label>${t('qty')}</label><input type="number" min="1" max="${b.qty}" name="q" value="${b.qty}" /></div>
    <div class="field"><label>${t('reason')}</label><select name="r"><option value="expired" ${isExpired(b) ? 'selected' : ''}>${t('expiredR')}</option><option value="damaged" ${isExpired(b) ? '' : 'selected'}>${t('damaged')}</option></select></div></div>`;
  const m = openModal({ title: t('writeOff'), body, footer: `<button class="btn ghost" data-close>${t('cancel')}</button><button class="btn primary" data-ok>${t('writeOff')}</button>` });
  $('[data-ok]', m.el).addEventListener('click', () => {
    const q = Math.max(1, Math.min(b.qty, Math.round(Number(m.body.querySelector('[name=q]').value) || 0)));
    writeOff(drug.id, b.id, q, m.body.querySelector('[name=r]').value);
    toast(`${t('writtenOff')} · ${q} · ${money(q * drug.cost)}`, 'ok'); m.close(); after?.();
  });
}

// Typing a name suggests matching products from the Ministry of Health's list;
// picking one fills the brand, active ingredient, pack shape and the Ministry
// price (as the selling price when none is set yet, and always as a reference).
function bindMohLookup(body, f, d, markForm, refresh) {
  const box = body.querySelector('#mohSuggest'), hint = body.querySelector('[data-moh-price]');
  let rows = [], timer = 0, shown = [];
  const close = () => { box.hidden = true; box.innerHTML = ''; f('name').setAttribute('aria-expanded', 'false'); };
  const pick = (r) => {
    f('name').value = r.trade;
    if (!f('generic').value.trim()) f('generic').value = ingredientOf(r.generic);
    d.form = packForm(r.form); markForm(d.form);
    if (!Number(f('price').value)) f('price').value = r.price;
    hint.hidden = false;
    hint.textContent = `${t('mohPrice')}: ${money(r.price)} · ${r.pack} · ${r.company}`;
    close(); refresh(); f('generic').focus();
  };
  // Editing a drug that is already on the shelves: show what the Ministry lists
  // for the same brand and strength (with its pack size, which may differ).
  if (d.name) loadMoh().then((all) => {
    const m = /^(\S+).*?(\d+(?:\.\d+)?)/.exec(d.name), first = norm(d.name.split(/\s+/)[0]);
    const r = all.find((x) => { const tr = norm(x.trade); return tr.startsWith(first) && (!m || new RegExp(`(^|\\D)${m[2]}(\\D|$)`).test(x.trade + ' ' + x.generic)); });
    if (r && hint.hidden) { hint.hidden = false; hint.textContent = `${t('mohPrice')}: ${money(r.price)} · ${r.trade} · ${r.pack}`; }
  }).catch(() => {});
  f('name').addEventListener('input', () => {
    clearTimeout(timer);
    const q = f('name').value;
    if (q.trim().length < 3) { close(); return; }
    timer = setTimeout(async () => {
      try { rows = await loadMoh(); } catch (_) { close(); return; }   // offline: the form works as before
      if (f('name').value !== q) return;
      shown = searchMoh(rows, q);
      if (!shown.length) { close(); return; }
      box.innerHTML = `<div class="moh-head">${t('mohList')}</div>` + shown.map((r, i) => `<button type="button" role="option" data-moh="${i}">
        <b>${esc(r.trade)}</b><small>${esc(r.generic)} · ${esc(r.company)} · ${esc(r.pack)} ${esc(r.form)}</small><span>${money(r.price)}</span></button>`).join('');
      box.hidden = false; f('name').setAttribute('aria-expanded', 'true');
    }, 150);
  });
  box.addEventListener('mousedown', (e) => e.preventDefault());       // keep focus in the name field
  box.addEventListener('click', (e) => { const b = e.target.closest('[data-moh]'); if (b) pick(shown[Number(b.dataset.moh)]); });
  f('name').addEventListener('keydown', (e) => {
    if (box.hidden) return;
    const btns = [...box.querySelectorAll('[data-moh]')];
    if (e.key === 'ArrowDown') { e.preventDefault(); btns[0]?.focus(); }
    if (e.key === 'Escape') { e.stopPropagation(); close(); }
  });
  box.addEventListener('keydown', (e) => {
    const btns = [...box.querySelectorAll('[data-moh]')], i = btns.indexOf(document.activeElement);
    if (e.key === 'ArrowDown') { e.preventDefault(); btns[Math.min(btns.length - 1, i + 1)]?.focus(); }
    if (e.key === 'ArrowUp') { e.preventDefault(); (i <= 0 ? f('name') : btns[i - 1]).focus(); }
    if (e.key === 'Escape') { e.stopPropagation(); close(); f('name').focus(); }
  });
  // Close when the person moves on to another field. Focus dropping to the page
  // (a re-render, the 3D preview) is not moving on, so the list stays.
  f('name').addEventListener('blur', () => setTimeout(() => {
    const a = document.activeElement;
    if (a && a !== document.body && a !== f('name') && !box.contains(a)) close();
  }, 150));
  body.addEventListener('pointerdown', (e) => { if (!box.hidden && !box.contains(e.target) && e.target !== f('name')) close(); });
}
