// Supplier invoices: photo in, checked lines out, then the existing receive path
// books stock. Nothing is written until the pharmacist presses Confirm.
import {
  state, byBarcode, confirmInvoice, getInvoice, getInvoicePhoto,
  invoiceLinesTotal, currentUser,
} from './store.js';
import { loginsOn } from './staff.js';
import { t, money, isAr, drugName, searchDrugs, norm } from './i18n.js';
import { $, esc, toast, openModal } from './ui.js';
import { parseInvoice, mergeInvoices } from './invoice-parse.js';

let supplierFilter = '';

export function canUseInvoices() {
  const u = currentUser();
  if (u?.role === 'cashier') return false;
  if (!loginsOn()) return true;
  return ['owner', 'pharmacist'].includes(u?.role);
}

export function syncInvoiceAccess() {
  const nav = $('.nav-btn[data-view="invoices"]');
  if (nav) nav.hidden = !canUseInvoices();
}

const fmtDate = (s) => {
  if (!s) return '—';
  const d = new Date(`${s}T00:00:00`);
  if (Number.isNaN(d.getTime())) return esc(s);
  return d.toLocaleDateString(isAr() ? 'ar-IQ' : 'en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
};

const invoiceValue = (i) => invoiceLinesTotal(i.lines);

export function renderInvoices() {
  syncInvoiceAccess();
  const view = $('#view-invoices');
  if (!view) return;
  if (!canUseInvoices()) {
    view.innerHTML = `<div class="card empty-note invoice-blocked">${esc(t('invoiceCashier'))}</div>`;
    return;
  }
  const all = [...(state.invoices || [])].sort((a, b) => (String(b.at) > String(a.at) ? 1 : -1));
  const suppliers = [...new Set(all.map((i) => i.supplierName).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  if (supplierFilter && !suppliers.includes(supplierFilter)) supplierFilter = '';
  const list = supplierFilter ? all.filter((i) => i.supplierName === supplierFilter) : all;
  const value = list.reduce((s, i) => s + invoiceValue(i), 0);
  view.innerHTML = `
    <div class="toolbar invoice-toolbar">
      <label class="btn primary invoice-upload">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h3l2-2h6l2 2h3v13H4z"/><circle cx="12" cy="13" r="3.5"/></svg>
        <span>${esc(t('invoiceUpload'))}</span>
        <input type="file" id="invoiceFiles" accept="image/*" multiple capture="environment" hidden />
      </label>
      <button class="btn" id="invoiceManualBtn">${esc(t('invoiceManual'))}</button>
      <div class="spacer"></div>
      <label class="invoice-filter"><span>${esc(t('invoiceSupplier'))}</span>
        <select id="invoiceSupplierFilter">
          <option value="">${esc(t('invoiceAllSuppliers'))}</option>
          ${suppliers.map((s) => `<option value="${esc(s)}"${s === supplierFilter ? ' selected' : ''}>${esc(s)}</option>`).join('')}
        </select>
      </label>
    </div>
    <p class="invoice-intro note">${esc(t('invoiceIntro'))}</p>
    <div class="invoice-stats">
      <span><b>${list.length}</b> ${esc(t('invoiceHistory'))}</span>
      <span><b>${esc(money(value))}</b> ${esc(t('invoiceTotal'))}</span>
    </div>
    <div class="invoice-grid" id="invoiceGrid">
      ${list.length ? list.map(invoiceCard).join('') : `<div class="card empty-note">${esc(t('invoiceNoHistory'))}</div>`}
    </div>`;

  $('#invoiceFiles')?.addEventListener('change', (e) => {
    const files = [...(e.target.files || [])];
    e.target.value = '';
    if (files.length) openInvoiceReview(files);
  });
  $('#invoiceManualBtn')?.addEventListener('click', () => openInvoiceReview([], { manual: true }));
  $('#invoiceSupplierFilter')?.addEventListener('change', (e) => { supplierFilter = e.target.value; renderInvoices(); });
  $('#invoiceGrid')?.addEventListener('click', (e) => {
    const card = e.target.closest('[data-invoice]');
    if (card) openInvoiceDetail(card.dataset.invoice);
  });
  $('#invoiceGrid')?.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const card = e.target.closest('[data-invoice]');
    if (!card) return;
    e.preventDefault();
    openInvoiceDetail(card.dataset.invoice);
  });
  loadPhotos(view);
}

function invoiceCard(inv) {
  const first = inv.photoKeys?.[0] || '';
  return `<article class="card invoice-card" data-invoice="${esc(inv.id)}" tabindex="0">
    <div class="invoice-thumb">${first ? `<img data-photo="${esc(first)}" alt="" />` : `<span class="invoice-thumb-empty">${esc(t('invoiceNoPhoto'))}</span>`}</div>
    <div class="invoice-card-main">
      <div class="invoice-card-head"><b>${esc(inv.supplierName || '—')}</b><span class="pill ok">${esc(t('invoiceReceived'))}</span></div>
      <div class="invoice-card-meta"><span>${esc(inv.number || '—')}</span><span>${fmtDate(inv.date)}</span></div>
      <div class="invoice-card-foot"><span>${inv.lines?.length || 0} ${esc(t('invoiceLinesCount'))}</span><b>${esc(money(invoiceValue(inv)))}</b></div>
    </div>
  </article>`;
}

function loadPhotos(root) {
  root.querySelectorAll('img[data-photo]').forEach((img) => {
    const src = getInvoicePhoto(img.dataset.photo);
    if (src) img.src = src; else img.closest('.invoice-thumb')?.classList.add('missing');
  });
}

function openInvoiceDetail(id) {
  const inv = getInvoice(id);
  if (!inv) return;
  const body = `<div class="invoice-detail">
    <div class="invoice-detail-head">
      <div><small>${esc(t('invoiceSupplier'))}</small><b>${esc(inv.supplierName)}</b></div>
      <div><small>${esc(t('invoiceNumber'))}</small><b>${esc(inv.number)}</b></div>
      <div><small>${esc(t('invoiceDate'))}</small><b>${fmtDate(inv.date)}</b></div>
      <div><small>${esc(t('invoiceTotal'))}</small><b>${esc(money(invoiceValue(inv)))}</b></div>
    </div>
    ${inv.photoKeys?.length ? `<div class="invoice-photo-strip">${inv.photoKeys.map((k) => `<img data-photo="${esc(k)}" alt="${esc(t('invoicePhoto'))}" />`).join('')}</div>` : `<p class="note">${esc(t('invoiceNoPhoto'))}</p>`}
    <div class="invoice-table-wrap"><table class="invoice-table">
      <thead><tr><th>${esc(t('invoiceDrug'))}</th><th>${esc(t('invoiceBarcode'))}</th><th>${esc(t('invoiceQty'))}</th><th>${esc(t('invoiceUnitCost'))}</th><th>${esc(t('invoiceBatch'))}</th><th>${esc(t('invoiceExpiry'))}</th><th>${esc(t('invoiceSalePrice'))}</th></tr></thead>
      <tbody>${(inv.lines || []).map((l) => `<tr>
        <td>${esc(l.drugName || l.name)}</td><td class="num">${esc(l.barcode || '—')}</td>
        <td class="num">${l.qty}</td><td class="num">${esc(money(l.cost))}</td>
        <td>${esc(l.batch || '—')}</td><td>${fmtDate(l.expiry)}</td><td class="num">${l.price ? esc(money(l.price)) : '—'}</td>
      </tr>`).join('')}</tbody>
    </table></div>
    <p class="note">${esc(t('invoiceConfirmHint'))}</p>
  </div>`;
  const m = openModal({ title: `${t('invoiceReview')} · ${inv.number}`, body, wide: true, footer: `<button class="btn primary" data-close>${t('close')}</button>` });
  loadPhotos(m.body);
}

// ---------- review ----------
const fold = (s) => norm(String(s || '')).replace(/[^\w\u0600-\u06ff]+/g, ' ').trim();

export function matchFor(line) {
  for (const code of [line.barcode, ...(line.codes || [])]) {
    if (!code) continue;
    const exact = byBarcode(code);
    if (exact) {
      // The matched reading becomes the line's barcode, so booking finds it too.
      if (code !== line.barcode) line.barcode = code;
      return { drug: exact, how: 'barcode', score: 100 };
    }
  }
  const q = fold(line.name);
  if (q.length < 3) return { drug: null, how: '', score: 0 };
  const top = searchDrugs(state.drugs, line.name, 5);
  const strong = top.find((d) => {
    const n = fold(`${d.name} ${d.nameAr || ''} ${d.generic || ''}`);
    return n === q || (q.length >= 4 && n.includes(q)) || (n.length >= 4 && q.includes(n));
  });
  if (strong) return { drug: strong, how: 'name', score: 70 };
  // OCR often gets the drug's word right and a digit of the strength wrong
  // ("بروفين ٠٠ ملغ" for "بروفين ٤٠٠ ملغ"). A word of four or more letters that
  // names exactly one drug is a match by name; the row says so for a check.
  const words = q.split(/\s+/).filter((w) => w.length >= 4 && /[a-z\u0621-\u064a]/.test(w) && !/\d/.test(w));
  for (const w of words) {
    const hits = state.drugs.filter((d) => fold(`${d.name} ${d.nameAr || ''}`).split(/\s+/).includes(w));
    if (hits.length === 1) return { drug: hits[0], how: 'name', score: 60 };
    // Several drugs share the word (a tablet and its syrup): the one whose
    // current cost or price is the line's.
    const same = hits.filter((d) => (Number(line.cost) > 0 && d.cost === Number(line.cost)) || (Number(line.price) > 0 && d.price === Number(line.price)));
    if (same.length === 1) return { drug: same[0], how: 'name', score: 55 };
  }
  return { drug: null, how: '', score: 0 };
}

function optionsFor(line) {
  const m = matchFor(line);
  const picks = m.drug ? [m.drug] : [];
  if (!line.name && !line.barcode) {
    // A hand-typed invoice starts with no line text: let the person pick any
    // drug from the list, then fill the rest.
    return { picks: [...state.drugs].sort((a, b) => drugName(a).localeCompare(drugName(b))), match: m };
  }
  for (const d of searchDrugs(state.drugs, line.name, 4)) if (!picks.includes(d)) picks.push(d);
  return { picks, match: m };
}

function lineRow(line, n) {
  const { picks, match } = optionsFor(line);
  const selected = line.drugId || (match.drug ? match.drug.id : '');
  const status = selected
    ? `<span class="invoice-match ok">${esc(match.how === 'barcode' ? t('invoiceMatched') : t('invoiceByName'))}</span>`
    : `<span class="invoice-match new">${esc(t('invoiceUnknownDrug'))}</span>`;
  return `<tr data-line="${n}">
    <td class="invoice-match-cell">
      <select data-match aria-label="${esc(t('invoiceMatch'))}">
        <option value="create"${!selected ? ' selected' : ''}>${esc(t('invoiceCreate'))}</option>
        ${picks.map((d) => `<option value="${esc(d.id)}"${d.id === selected ? ' selected' : ''}>${esc(drugName(d))} · ${esc(money(d.price))}</option>`).join('')}
        <option value="skip">${esc(t('invoiceSkip'))}</option>
      </select>
      <span data-match-note>${status}</span>
    </td>
    <td data-label="${esc(t('invoiceDrug'))}"><input data-f="name" value="${esc(line.name || '')}" aria-label="${esc(t('invoiceDrug'))}" /></td>
    <td data-label="${esc(t('invoiceBarcode'))}"><input data-f="barcode" value="${esc(line.barcode || '')}" inputmode="numeric" aria-label="${esc(t('invoiceBarcode'))}" /></td>
    <td data-label="${esc(t('invoiceQty'))}"><input data-f="qty" type="number" min="0" step="1" value="${line.qty || ''}" aria-label="${esc(t('invoiceQty'))}" /></td>
    <td data-label="${esc(t('invoiceUnitCost'))}"><input data-f="cost" type="number" min="0" step="250" value="${line.cost || ''}" aria-label="${esc(t('invoiceUnitCost'))}" /></td>
    <td data-label="${esc(t('invoiceBatch'))}"><input data-f="batch" value="${esc(line.batch || '')}" aria-label="${esc(t('invoiceBatch'))}" /></td>
    <td data-label="${esc(t('invoiceExpiry'))}"><input data-f="expiry" type="date" value="${esc(line.expiry || '')}" aria-label="${esc(t('invoiceExpiry'))}" /></td>
    <td data-label="${esc(t('invoiceSalePrice'))}"><input data-f="price" type="number" min="0" step="250" value="${line.price || ''}" aria-label="${esc(t('invoiceSalePrice'))}" /></td>
    <td class="invoice-remove-cell"><button class="icon-btn invoice-remove" data-remove title="${esc(t('invoiceRemoveLine'))}" aria-label="${esc(t('invoiceRemoveLine'))}">✕</button></td>
  </tr>`;
}

function blankLine() { return { name: '', barcode: '', qty: '', cost: '', batch: '', expiry: '', price: '' }; }

export async function openInvoiceReview(files, { manual = false } = {}) {
  if (!canUseInvoices()) { toast(t('invoiceCashier'), 'error'); return; }
  const photos = [];
  const draft = {
    supplierName: '', number: '', date: new Date().toISOString().slice(0, 10), total: 0,
    lines: manual ? [blankLine()] : [], source: manual ? 'manual' : 'photo', photos,
  };
  const body = document.createElement('div');
  body.className = 'invoice-review';
  body.innerHTML = `<div class="invoice-reading"${manual ? ' hidden' : ''}>
      <div class="invoice-progress-text">${esc(t('invoiceReading'))}…</div>
      <div class="invoice-progress"><i></i></div>
      <button class="btn ghost sm" data-stop>${esc(t('invoiceCancelRead'))}</button>
      <p class="note">${esc(t('invoiceReadNote'))}</p>
    </div>
    <div class="invoice-review-form"${manual ? '' : ' hidden'}></div>`;
  const footer = `<button class="btn ghost" data-close>${esc(t('cancel'))}</button><button class="btn primary" data-confirm hidden>${esc(t('invoiceConfirm'))}</button>`;
  const m = openModal({ title: t('invoiceReview'), body, footer, wide: true, onClose: () => { stop.abort(); import('./invoice-ocr.js').then((x) => x.terminateOcr()).catch(() => {}); } });
  const stop = new AbortController();
  const progressText = $('.invoice-progress-text', body);
  const bar = $('.invoice-progress i', body);
  const form = $('.invoice-review-form', body);
  const confirmBtn = $('[data-confirm]', m.el);
  $('[data-stop]', body)?.addEventListener('click', () => stop.abort());

  if (!manual) {
    try {
      const { recognizeInvoice } = await import('./invoice-ocr.js');
      const per = 1 / Math.max(1, files.length);
      for (let i = 0; i < files.length; i++) {
        if (stop.signal.aborted) break;
        const file = files[i];
        photos.push(await filePhoto(file));
        const result = await recognizeInvoice(file, {
          signal: stop.signal,
          onProgress: (p) => {
            const overall = Math.min(0.99, i * per + (Number(p.progress) || 0) * per);
            progressText.textContent = `${t('invoiceReading')} · ${Math.round(overall * 100)}%`;
            bar.style.width = `${Math.round(overall * 100)}%`;
          },
        });
        const parsed = parseInvoice(result.text, result.tsv);
        const alt = result.alt ? parseInvoice(result.alt.text, result.alt.tsv) : null;
        const names = result.names ? parseInvoice(result.names.text, result.names.tsv) : null;
        const merged = alt ? mergeInvoices(parsed, alt, names) : parsed;
        if (!draft.supplierName && merged.supplierName) draft.supplierName = merged.supplierName;
        if (!draft.number && merged.number) draft.number = merged.number;
        if (merged.date) draft.date = merged.date;
        if (merged.total) draft.total = merged.total;
        draft.lines.push(...merged.lines);
        if (merged.warnings.length) draft.warnings = [...(draft.warnings || []), ...merged.warnings];
      }
      if (!draft.lines.length) throw new Error(t('invoiceOcrFailed'));
      renderReviewForm(form, draft, photos, m, confirmBtn);
    } catch (err) {
      if (stop.signal.aborted) { m.close(); return; }
      draft.lines = [blankLine()];
      draft.warnings = [String(err?.message || err)];
      renderReviewForm(form, draft, photos, m, confirmBtn);
      toast(t('invoiceOcrFailed'), 'warn', 5000);
    }
  } else {
    renderReviewForm(form, draft, photos, m, confirmBtn);
  }
}

function renderReviewForm(form, draft, photos, modal, confirmBtn) {
  $('.invoice-reading', form.closest('.invoice-review'))?.setAttribute('hidden', '');
  form.hidden = false;
  const suppliers = [...new Set((state.suppliers || []).map((s) => s.name).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  form.innerHTML = `
    <div class="invoice-photo-strip">${photos.map((p) => `<img src="${esc(p)}" alt="${esc(t('invoicePhoto'))}" />`).join('')}</div>
    <p class="note">${esc(t('invoiceConfirmHint'))}${draft.warnings?.length ? ` ${esc(t('invoiceLowConfidence'))}` : ''}</p>
    <div class="invoice-fields">
      <label class="field"><span>${esc(t('invoiceSupplier'))}</span><input data-h="supplierName" list="invoiceSuppliers" value="${esc(draft.supplierName)}" /></label>
      <datalist id="invoiceSuppliers">${suppliers.map((s) => `<option value="${esc(s)}"></option>`).join('')}</datalist>
      <label class="field"><span>${esc(t('invoiceNumber'))}</span><input data-h="number" value="${esc(draft.number)}" /></label>
      <label class="field"><span>${esc(t('invoiceDate'))}</span><input data-h="date" type="date" value="${esc(draft.date)}" /></label>
      <label class="field"><span>${esc(t('invoiceTotal'))}</span><output data-total>${esc(money(draft.total || invoiceLinesTotal(draft.lines)))}</output></label>
    </div>
    <div class="invoice-table-wrap"><table class="invoice-table invoice-edit-table">
      <thead><tr><th>${esc(t('invoiceMatch'))}</th><th>${esc(t('invoiceDrug'))}</th><th>${esc(t('invoiceBarcode'))}</th><th>${esc(t('invoiceQty'))}</th><th>${esc(t('invoiceUnitCost'))}</th><th>${esc(t('invoiceBatch'))}</th><th>${esc(t('invoiceExpiry'))}</th><th>${esc(t('invoiceSalePrice'))}</th><th></th></tr></thead>
      <tbody>${draft.lines.map(lineRow).join('')}</tbody>
    </table></div>
    <button class="btn ghost sm" data-add-line>${esc(t('invoiceAddLine'))}</button>`;
  confirmBtn.hidden = false;
  const tbody = $('tbody', form);
  const total = $('[data-total]', form);

  const redrawTotals = () => {
    const rows = readLines(tbody);
    total.textContent = money(invoiceLinesTotal(rows));
  };
  tbody.addEventListener('input', redrawTotals);
  form.addEventListener('click', (e) => {
    if (e.target.closest('[data-add-line]')) {
      tbody.insertAdjacentHTML('beforeend', lineRow(blankLine(), Date.now()));
      $('tr:last-child [data-f="name"]', tbody)?.focus();
    }
    const rm = e.target.closest('[data-remove]');
    if (rm) { rm.closest('tr')?.remove(); redrawTotals(); }
  });
  tbody.addEventListener('change', (e) => {
    const sel = e.target.closest('[data-match]');
    if (!sel) return;
    const tr = sel.closest('tr');
    const note = $('[data-match-note]', tr);
    if (sel.value === 'skip') { tr.classList.add('skipped'); note.textContent = t('invoiceSkip'); note.className = 'invoice-match skip'; redrawTotals(); return; }
    tr.classList.remove('skipped');
    if (sel.value === 'create') {
      tr.dataset.drugId = '';
      note.textContent = t('invoiceUnknownDrug'); note.className = 'invoice-match new';
      redrawTotals();
      return;
    }
    tr.dataset.drugId = sel.value;
    const drug = state.drugs.find((d) => d.id === sel.value);
    if (drug) {
      const name = $(`[data-f="name"]`, tr);
      const code = $('[data-f="barcode"]', tr);
      if (!name.value.trim()) name.value = drugName(drug);
      if (!code.value.trim() && drug.barcode) code.value = drug.barcode;
      note.textContent = t('invoiceMatched'); note.className = 'invoice-match ok';
    }
    redrawTotals();
  });
  confirmBtn.onclick = async () => {
    const fields = {};
    form.querySelectorAll('[data-h]').forEach((el) => { fields[el.dataset.h] = el.value.trim(); });
    const lines = readLines(tbody);
    const draftNow = { ...draft, ...fields, lines, photos, source: draft.source };
    tbody.querySelectorAll('tr.needs-price').forEach((tr) => tr.classList.remove('needs-price'));
    // Each warning the person accepts is remembered for the next attempt.
    const attempt = (opts) => {
      const r = confirmInvoice(draftNow, opts);
      if (r.ok) return booked(r.invoice, modal);
      if (r.error === 'duplicate') return askDuplicate(r.duplicate, () => attempt({ ...opts, allowDuplicate: true }));
      if (r.error === 'prices') return askPrices(r.warnings, () => attempt({ ...opts, pricesChecked: true }));
      if (r.error === 'newPrice') {
        [...tbody.querySelectorAll('tr')].forEach((tr, i) => {
          const l = lines[i];
          if (l && !l.skip && !l.drugId && l.qty > 0 && !l.price) { tr.classList.add('needs-price'); $('[data-f="price"]', tr)?.focus(); }
        });
        return toast(`${t('invoiceNeedPrice')}: ${r.lines.join(', ')}`, 'warn', 7000);
      }
      toast(errorText(r.error), 'warn');
    };
    attempt({});
  };
}

function readLines(tbody) {
  return [...tbody.querySelectorAll('tr')].map((tr) => {
    const get = (k) => $(`[data-f="${k}"]`, tr)?.value.trim() || '';
    const match = $('[data-match]', tr)?.value || 'create';
    return {
      drugId: match === 'create' || match === 'skip' ? '' : (tr.dataset.drugId || match),
      skip: match === 'skip',
      name: get('name'), barcode: get('barcode'), qty: Number(get('qty')) || 0,
      cost: Number(get('cost')) || 0, batch: get('batch'), expiry: get('expiry'), price: Number(get('price')) || 0,
    };
  });
}

function errorText(code) {
  if (code === 'fields') return t('invoiceNeedSupplier');
  if (code === 'lines') return t('invoiceNeedLines');
  if (code === 'names') return t('invoiceNeedNames');
  if (code === 'forbidden') return t('invoiceCashier');
  return t('invoiceNothingSaved');
}

function booked(invoice, modal) {
  modal.close();
  toast(`${t('invoiceSaved')} · ${invoice.number}`, 'ok', 4000);
  renderInvoices();
}

// Prices that jumped, or that would sell below cost: shown before anything is booked.
function askPrices(warnings, again) {
  const what = { cost: t('invoiceUnitCost'), price: t('invoiceSalePrice'), loss: t('invoiceBelowCost') };
  const rows = warnings.map((w) => `<tr><td>${esc(w.name)}</td><td>${esc(what[w.kind])}</td><td class="num">${esc(money(w.from))}</td><td>→</td><td class="num"><b>${esc(money(w.to))}</b></td></tr>`).join('');
  const m = openModal({
    title: t('invoicePriceCheck'),
    body: `<p>${esc(t('invoicePriceCheckBody'))}</p><table class="invoice-price-check">${rows}</table>`,
    footer: `<button class="btn ghost" data-close>${esc(t('invoiceFixFirst'))}</button><button class="btn danger" data-again>${esc(t('invoiceBookAnyway'))}</button>`,
  });
  $('[data-again]', m.el).addEventListener('click', () => { m.close(); again(); });
}

function askDuplicate(existing, again) {
  const body = `<p>${esc(t('invoiceDuplicateBody'))}</p>
    <div class="invoice-duplicate"><b>${esc(existing.supplierName)}</b><span>${esc(existing.number)}</span><span>${fmtDate(existing.date)}</span><b>${esc(money(invoiceValue(existing)))}</b></div>`;
  const m = openModal({
    title: t('invoiceDuplicate'), body,
    footer: `<button class="btn ghost" data-close>${esc(t('cancel'))}</button><button class="btn danger" data-again>${esc(t('invoiceBookAgain'))}</button>`,
  });
  $('[data-again]', m.el).addEventListener('click', () => { m.close(); again(); });
}

// A stored copy of the paper: big enough to read, small enough for IndexedDB.
async function filePhoto(file, max = 1800) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close?.();
  return canvas.toDataURL('image/jpeg', 0.82);
}
