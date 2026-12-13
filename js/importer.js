// Import a drug list from Excel (.xlsx/.xls) or CSV. Column names are matched
// loosely in English and Arabic, then a preview shows what will change.
import { state, byBarcode, upsertMany } from './store.js';
import { t, money } from './i18n.js';
import { openModal, esc, toast, download, $ } from './ui.js';
import { monthEnd } from './invoice-parse.js';

const COLS = {
  name: ['name', 'drug', 'drug name', 'brand', 'product', 'item', 'الاسم', 'اسم الدواء', 'الدواء', 'المادة'],
  nameAr: ['arabic name', 'name ar', 'name_ar', 'الاسم بالعربي', 'الاسم العربي'],
  generic: ['generic', 'active ingredient', 'ingredient', 'scientific name', 'المادة الفعالة', 'الاسم العلمي'],
  barcode: ['barcode', 'ean', 'code', 'sku', 'upc', 'الباركود', 'الرمز'],
  category: ['category', 'group', 'class', 'type', 'الصنف', 'الفئة', 'المجموعة'],
  form: ['form', 'package', 'dosage form', 'شكل العبوة', 'الشكل'],
  cost: ['cost', 'cost price', 'purchase price', 'buy price', 'الكلفة', 'سعر الشراء', 'سعر الكلفة'],
  price: ['price', 'selling price', 'sell price', 'retail', 'سعر البيع', 'السعر'],
  qty: ['qty', 'quantity', 'stock', 'count', 'الكمية', 'العدد', 'المخزون'],
  minStock: ['min', 'min stock', 'reorder level', 'alert', 'الحد الأدنى'],
  expiry: ['expiry', 'expiry date', 'exp', 'expiration', 'تاريخ الانتهاء', 'الانتهاء'],
  batch: ['batch', 'lot', 'batch no', 'الدفعة', 'رقم الدفعة', 'الوجبة'],
  location: ['location', 'shelf', 'position', 'الموقع', 'الرف'],
  rx: ['rx', 'prescription', 'وصفة'],
  fridge: ['fridge', 'cold', 'refrigerated', 'ثلاجة', 'مبرد'],
};
const FORMS = { box: ['box', 'tablet', 'tab', 'caps', 'capsule', 'علبة', 'حبوب', 'كبسول'], bottle: ['bottle', 'syrup', 'susp', 'قنينة', 'شراب'], tube: ['tube', 'cream', 'gel', 'ointment', 'كريم', 'مرهم', 'جل'], spray: ['spray', 'drops', 'بخاخ', 'قطرة'], inhaler: ['inhaler', 'بخاخ استنشاق'], pen: ['pen', 'vial', 'injection', 'amp', 'insulin', 'إبرة', 'حقنة', 'أمبول'], blister: ['blister', 'lozenge', 'شريط'] };
const PALETTE = ['#1d4ed8', '#0891b2', '#0f766e', '#16a34a', '#ca8a04', '#ea580c', '#dc2626', '#db2777', '#9333ea', '#4f46e5'];

const clean = (s) => String(s ?? '').trim().toLowerCase().replace(/[_\-.]+/g, ' ').replace(/\s+/g, ' ');
const yes = (v) => /^(1|y|yes|true|x|✓|نعم)$/i.test(String(v ?? '').trim());
// A number from a cell, or undefined for an empty/unreadable cell (so it never
// overwrites a value that's already there). Arabic-Indic digits (١٥٠٠ / ۱۵۰۰) and
// the Arabic decimal/thousands marks are understood. (Before, a blank cell became 0
// and wiped the drug's price, and Arabic digits were all read as 0.)
const num = (v) => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined;
  const s = String(v ?? '').trim()
    .replace(/[٠-٩]/g, (c) => String(c.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (c) => String(c.charCodeAt(0) - 0x06F0))
    .replace(/٫/g, '.').replace(/[٬,\s]/g, '')
    .replace(/[^\d.\-]/g, '');
  if (!s || s === '-' || s === '.') return undefined;
  const n = Number(s);
  return Number.isFinite(n) ? n : undefined;
};
const nonNeg = (v) => (v === undefined ? undefined : Math.max(0, v));
export const parseCellNumber = num; // for tests
export const parseCellDate = (v) => toISODate(v); // for tests

let xlsxLoading;
function loadXLSX() {
  if (window.XLSX) return Promise.resolve(window.XLSX);
  xlsxLoading ||= new Promise((res, rej) => { const s = document.createElement('script'); s.src = 'vendor/xlsx.min.js'; s.onload = () => res(window.XLSX); s.onerror = (e) => { xlsxLoading = null; s.remove(); rej(e); }; document.head.appendChild(s); });
  return xlsxLoading;
}

function validISO(y, m, d) {
  if (!(y >= 2000 && y <= 2099) || m < 1 || m > 12 || d < 1 || d > 31) return '';
  const dt = new Date(y, m - 1, d);
  if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) return '';
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}
function toISODate(v) {
  if (!v) return '';
  if (v instanceof Date && !isNaN(v)) return new Date(v.getTime() - v.getTimezoneOffset() * 6e4).toISOString().slice(0, 10);
  const s = String(v).replace(/[٠-٩]/g, (c) => '٠١٢٣٤٥٦٧٨٩'.indexOf(c)).replace(/[۰-۹]/g, (c) => '۰۱۲۳۴۵۶۷۸۹'.indexOf(c)).trim();
  let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/); if (m) return validISO(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})/); if (m) return validISO(+m[3], +m[2], +m[1]);
  // Month and year only (06/2027, 2027-06): the last day of that month, as
  // printed expiries mean. It used to be the 28th, two or three days early.
  m = s.match(/^(\d{1,2})[-/.](\d{4})$/); if (m) return monthEnd(+m[2], +m[1]);
  m = s.match(/^(\d{4})[-/.](\d{1,2})$/); if (m) return monthEnd(+m[1], +m[2]);
  return '';
}

function parseLoc(v) {
  const m = String(v ?? '').toUpperCase().match(/([A-Z])\s*[-\s]\s*(\d+)\s*[-\s]\s*(\d+)/);
  if (!m) return undefined;
  const u = state.layout.units.find((x) => x.id === m[1]); if (!u) return undefined;
  return { unit: u.id, level: Math.max(0, Math.min(Number(m[2]) - 1, u.levels - 1)), slot: Math.max(0, Math.min(Number(m[3]) - 1, u.slots - 1)) };
}

function mapHeaders(headers) {
  const map = {};
  headers.forEach((h, i) => {
    const c = clean(h);
    for (const [key, names] of Object.entries(COLS)) if (!(key in map) && names.some((n) => c === clean(n))) { map[key] = i; return; }
  });
  headers.forEach((h, i) => { // looser second pass: header contains a known word
    const c = clean(h);
    for (const [key, names] of Object.entries(COLS)) if (!(key in map) && !Object.values(map).includes(i) && names.some((n) => clean(n).length > 3 && c.includes(clean(n)))) { map[key] = i; return; }
  });
  return map;
}

function rowToDrug(row, map, i) {
  const get = (k) => (k in map ? row[map[k]] : undefined);
  const name = String(get('name') ?? '').trim();
  if (!name) return null;
  const formRaw = clean(get('form'));
  const form = Object.keys(FORMS).find((f) => FORMS[f].some((w) => formRaw.includes(w))) || undefined;
  const generic = String(get('generic') ?? '').trim();
  const d = {
    name, nameAr: String(get('nameAr') ?? '').trim() || undefined, generic: generic || undefined,
    barcode: String(get('barcode') ?? '').replace(/\.0$/, '').trim() || undefined, category: String(get('category') ?? '').trim() || undefined,
    form, cost: 'cost' in map ? nonNeg(num(get('cost'))) : undefined, price: 'price' in map ? nonNeg(num(get('price'))) : undefined,
    qty: 'qty' in map && num(get('qty')) !== undefined ? Math.max(0, Math.round(num(get('qty')))) : undefined,
    minStock: 'minStock' in map ? nonNeg(num(get('minStock'))) : undefined,
    expiry: toISODate(get('expiry')) || undefined, batch: String(get('batch') ?? '').trim() || undefined,
    loc: parseLoc(get('location')), rx: 'rx' in map ? yes(get('rx')) : undefined, fridge: 'fridge' in map ? yes(get('fridge')) : undefined,
    ingredientKey: generic ? generic.toLowerCase().split(/[+,]/)[0].trim().replace(/\s+/g, '-') : undefined,
  };
  const existing = (d.barcode && byBarcode(d.barcode)) || state.drugs.find((x) => x.name.toLowerCase() === name.toLowerCase());
  if (!existing) { d.color = PALETTE[i % PALETTE.length]; d.form ||= 'box'; d.cost ??= 0; d.price ??= 0; d.qty ??= 0; }
  Object.keys(d).forEach((k) => d[k] === undefined && delete d[k]);
  return { d, existing };
}

export async function importSheetFile(file) {
  let rows;
  try {
    const X = await loadXLSX();
    const wb = X.read(await file.arrayBuffer(), { type: 'array', cellDates: true });
    const ws = wb.Sheets[wb.SheetNames[0]];
    rows = X.utils.sheet_to_json(ws, { header: 1, raw: true, defval: '' }).filter((r) => r.some((c) => String(c).trim() !== ''));
  } catch (err) { toast(String(err.message || err), 'error'); return; }
  if (rows.length < 2) { toast(t('noResults'), 'warn'); return; }
  const headers = rows[0].map(String); const map = mapHeaders(headers);
  if (!('name' in map)) { toast(`${t('name')}? — ${headers.join(', ')}`, 'error', 6000); return; }
  const parsed = rows.slice(1).map((r, i) => rowToDrug(r, map, i));
  const ok = parsed.filter(Boolean);
  const nNew = ok.filter((x) => !x.existing).length, nUpd = ok.length - nNew, nSkip = parsed.length - ok.length;
  const body = `
    <div class="kv" style="grid-template-columns:repeat(3,1fr)"><div><small>${t('willAdd')}</small><b style="color:var(--ok)">${nNew}</b></div><div><small>${t('willUpdate')}</small><b style="color:var(--info)">${nUpd}</b></div><div><small>${t('skipped')}</small><b>${nSkip}</b></div></div>
    <small style="color:var(--muted)">${t('columnsFound')}</small>
    <div class="import-cols">${Object.entries(map).map(([k, i]) => `<span class="pill loc">${esc(headers[i])} → ${esc(k)}</span>`).join('')}</div>
    <div class="import-scroll"><table class="import-table"><thead><tr><th></th><th>${t('name')}</th><th>${t('barcode')}</th><th>${t('cost')}</th><th>${t('price')}</th><th>${t('qty')}</th><th>${t('expiry')}</th><th>${t('location')}</th></tr></thead>
    <tbody>${ok.slice(0, 200).map(({ d, existing }) => `<tr><td class="${existing ? 'upd' : 'new'}">${existing ? '↻' : '＋'}</td><td>${esc(d.name)}</td><td>${esc(d.barcode || '')}</td><td>${d.cost !== undefined ? money(d.cost) : ''}</td><td>${d.price !== undefined ? money(d.price) : ''}</td><td>${d.qty ?? ''}</td><td>${esc(d.expiry || '')}</td><td>${d.loc ? `${d.loc.unit}-${d.loc.level + 1}-${d.loc.slot + 1}` : ''}</td></tr>`).join('')}</tbody></table></div>`;
  const m = openModal({ title: `${t('importPreview')} · ${file.name}`, body, wide: true, footer: `<button class="btn ghost" data-close>${t('cancel')}</button><button class="btn primary" data-go ${ok.length ? '' : 'disabled'}>${t('doImport')} (${ok.length})</button>` });
  $('[data-go]', m.el).addEventListener('click', () => {
    const r = upsertMany(ok.map((x) => x.d));
    toast(`${t('imported')} · +${r.added} / ↻${r.updated}`, 'ok', 4000);
    m.close();
  });
}

export function downloadTemplate() {
  const head = 'Name,Arabic name,Active ingredient,Barcode,Category,Form,Cost,Price,Qty,Min stock,Expiry,Batch,Location,Rx,Fridge';
  const ex = 'Panadol 500mg,بنادول ٥٠٠ ملغ,Paracetamol,6281001100015,Pain,box,1750,2500,50,10,2027-06-30,PN2506,A-4-1,no,no';
  download('drug-import-template.csv', '﻿' + head + '\n' + ex + '\n', 'text/csv;charset=utf-8');
}
