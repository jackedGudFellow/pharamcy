// Printable shelf price labels and barcode stickers.
import { state, getDrug, locLabel } from './store.js';
import { t, money, drugName } from './i18n.js';
import { esc, openModal, toast } from './ui.js';

let loading;
function loadBarcode() {
  if (window.JsBarcode) return Promise.resolve(window.JsBarcode);
  loading ||= new Promise((res, rej) => { const s = document.createElement('script'); s.src = 'vendor/JsBarcode.min.js'; s.onload = () => res(window.JsBarcode); s.onerror = rej; document.head.appendChild(s); });
  return loading;
}

function barcodeSVG(JB, code) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const fmt = /^\d{13}$/.test(code) ? 'EAN13' : /^\d{8}$/.test(code) ? 'EAN8' : 'CODE128';
  try { JB(svg, code, { format: fmt, height: 34, width: 1.4, fontSize: 11, margin: 0, displayValue: true }); }
  catch (_) { JB(svg, code, { format: 'CODE128', height: 34, width: 1.3, fontSize: 11, margin: 0 }); }
  return svg.outerHTML;
}

export async function labelsHTML(ids, type, copies) {
  const JB = await loadBarcode();
  const drugs = ids.map(getDrug).filter(Boolean);
  const one = (d) => type === 'shelf'
    ? `<div class="lbl lbl-shelf" style="--c:${d.color}"><div class="lbl-name">${esc(d.name)}</div>${d.nameAr ? `<div class="lbl-ar" dir="rtl">${esc(d.nameAr)}</div>` : ''}<div class="lbl-gen">${esc(d.generic || '')}</div>
        <div class="lbl-price">${money(d.price)}</div><div class="lbl-foot"><span>${esc(locLabel(d.loc))}</span>${d.barcode ? barcodeSVG(JB, d.barcode) : ''}</div></div>`
    : `<div class="lbl lbl-sticker"><div class="lbl-name">${esc(d.name)}</div>${d.barcode ? barcodeSVG(JB, d.barcode) : ''}<div class="lbl-price">${money(d.price)}</div></div>`;
  return `<div class="lbl-sheet ${type}">${drugs.flatMap((d) => Array(copies).fill(one(d))).join('')}</div>`;
}

export function openLabels(preselect = []) {
  const sel = new Set(preselect.length ? preselect : []);
  const body = document.createElement('div');
  body.innerHTML = `
    <div class="fields" style="grid-template-columns:1fr 1fr 1fr;margin-bottom:10px">
      <div class="field"><label>${t('labelType')}</label><select data-type><option value="shelf">${t('shelfLabel')}</option><option value="sticker">${t('stickerLabel')}</option></select></div>
      <div class="field"><label>${t('copies')}</label><input type="number" min="1" max="50" value="1" data-copies></div>
      <div class="field"><label>&nbsp;</label><button class="btn" data-all>${t('selectAll')}</button></div>
    </div>
    <div class="label-pick">${state.drugs.map((d) => `<label class="toggle"><input type="checkbox" value="${esc(d.id)}" ${sel.has(d.id) ? 'checked' : ''}/> ${esc(drugName(d))}</label>`).join('')}</div>
    <div class="label-preview" data-prev></div>`;
  const m = openModal({ title: t('labels'), body, wide: true, footer: `<button class="btn ghost" data-close>${t('cancel')}</button><button class="btn primary" data-print>${t('print')}</button>` });
  const ids = () => [...body.querySelectorAll('.label-pick input:checked')].map((i) => i.value);
  const preview = async () => {
    const list = ids();
    body.querySelector('[data-prev]').innerHTML = list.length ? await labelsHTML(list.slice(0, 6), body.querySelector('[data-type]').value, 1) : '';
  };
  body.addEventListener('change', preview);
  body.querySelector('[data-all]').onclick = () => { const boxes = body.querySelectorAll('.label-pick input'); const on = [...boxes].some((b) => !b.checked); boxes.forEach((b) => (b.checked = on)); preview(); };
  m.el.querySelector('[data-print]').onclick = async () => {
    const list = ids(); if (!list.length) { toast(t('selectAll'), 'warn'); return; }
    const copies = Math.max(1, Math.min(50, Number(body.querySelector('[data-copies]').value) || 1));
    document.getElementById('printArea').innerHTML = await labelsHTML(list, body.querySelector('[data-type]').value, copies);
    window.print();
  };
  preview();
}
