// Reads the text an OCR engine returns from a supplier invoice and turns it into
// the fields the review table shows. OCR output is never trusted: every value is
// a best guess that the pharmacist edits before anything is booked.
// No dependencies and no network, so the same parser runs in the page and in a
// test.

const AR_DIGITS = '٠١٢٣٤٥٦٧٨٩';
const FA_DIGITS = '۰۱۲۳۴۵۶۷۸۹';

export function latinDigits(s) {
  return String(s ?? '').replace(/[٠-٩۰-۹]/g, (c) => {
    const a = AR_DIGITS.indexOf(c);
    return a >= 0 ? a : FA_DIGITS.indexOf(c);
  });
}

// Arabic uses U+066B as the decimal mark and U+066C for thousands. Invoice
// photos often show both, mixed with Latin punctuation.
export function normalizeMarks(s) {
  return latinDigits(s).replace(/٫/g, '.').replace(/٬/g, ',').replace(/[−–—]/g, '-');
}

export function parseNumber(value) {
  const s = normalizeMarks(value).replace(/[^\d.,-]/g, '').replace(/,/g, '');
  if (!s) return 0;
  const n = Number(s);
  return Number.isFinite(n) ? n : 0;
}

// Returns YYYY-MM-DD or ''. Accepts the orders used on printed invoices:
// 2026-11-20, 20/11/2026, 20-11-2026, 20.11.2026 and two-digit years.
// A month and year only (06/2027, 2027-06, 06/27, EXP 06-2027), the usual way
// an expiry is printed, means the last day of that month. These used to come
// back empty, and stock booked without an expiry was never flagged as expired.
export function parseDate(value, { monthYear = true } = {}) {
  const s = normalizeMarks(value);
  const iso = /\b(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})\b/.exec(s);
  if (iso) { const d = isoDate(+iso[1], +iso[2], +iso[3]); if (d) return d; }
  const dayFirst = /\b(\d{1,2})[-/.](\d{1,2})[-/.](20\d{2}|\d{2})\b/.exec(s);
  if (dayFirst) {
    let year = +dayFirst[3];
    if (year < 100) year += 2000;
    const d = isoDate(year, +dayFirst[2], +dayFirst[1]);
    if (d) return d;
  }
  if (!monthYear) return '';
  const yearMonth = /\b(20\d{2})[-/.](\d{1,2})\b/.exec(s);
  if (yearMonth) { const d = monthEnd(+yearMonth[1], +yearMonth[2]); if (d) return d; }
  const monthFirst = /(?:^|[^\d/.-])(\d{1,2})[-/.](20\d{2}|\d{2})(?![\d/.-])/.exec(s);
  if (monthFirst) {
    let year = +monthFirst[2];
    if (year < 100) year += 2000;
    const d = monthEnd(year, +monthFirst[1]);
    if (d) return d;
  }
  return '';
}
export function monthEnd(y, m) {
  if (!(m >= 1 && m <= 12) || !(y >= 2000 && y <= 2099)) return '';
  return isoDate(y, m, new Date(y, m, 0).getDate());
}
function isoDate(y, m, d) {
  if (!(y >= 2000 && y <= 2099) || m < 1 || m > 12 || d < 1 || d > 31) return '';
  const dt = new Date(y, m - 1, d);
  if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) return '';
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
// Words in a cell come back left to right. An Arabic phrase reads the other way,
// so reverse those words before joining. Numbers and Latin text keep their order.
function joinWords(words) {
  const list = [...words].sort((a, b) => a.left - b.left);
  if (list.some((w) => /[\u0600-\u06ff]/.test(w.text))) list.reverse();
  return clean(list.map((w) => w.text).join(' '));
}
const fold = (s) => normalizeMarks(s).toLowerCase()
  .replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي')
  .replace(/[^\w\u0600-\u06ff]+/g, ' ').trim();

const LABELS = {
  supplier: ['supplier', 'vendor', 'from', 'seller', 'المجهز', 'المورد', 'البائع', 'اسم المجهز', 'اسم المورد'],
  number: ['invoice no', 'invoice number', 'invoice #', 'invoice', 'bill no', 'رقم الفاتورة', 'فاتورة رقم', 'رقم الوصل', 'رقم السند'],
  date: ['invoice date', 'date', 'التاريخ', 'تاريخ الفاتورة', 'تاريخ'],
  total: ['grand total', 'total', 'المجموع الكلي', 'المجموع', 'الاجمالي', 'الإجمالي', 'الكلي'],
};

function labelLine(lines, aliases) {
  const keys = aliases.map(fold).sort((a, b) => b.length - a.length);
  for (const line of lines) {
    const f = fold(line);
    for (const key of keys) {
      if (f === key) continue;
      if (f.startsWith(key + ' ') || f.endsWith(' ' + key) || f.includes(' ' + key + ' ')) return line;
    }
  }
  return '';
}

function afterLabel(line, aliases) {
  const s = normalizeMarks(line);
  const keys = aliases.map((a) => normalizeMarks(a)).sort((a, b) => b.length - a.length);
  const low = s.toLowerCase();
  for (const key of keys) {
    const at = low.indexOf(key.toLowerCase());
    if (at < 0) continue;
    let tail = s.slice(at + key.length).replace(/^[\s:：#.-]+/, '').trim();
    if (tail) return tail;
    const head = s.slice(0, at).replace(/[\s:：#.-]+$/, '').trim();
    if (head) return head;
  }
  return '';
}

function numberFrom(line) {
  const s = normalizeMarks(line);
  const code = /\b(INV|BILL|S|PO)[\s-]*([A-Z0-9][A-Z0-9/-]{2,})/i.exec(s);
  if (code) return `${code[1].toUpperCase()}-${code[2]}`.replace(/-+$/, '');
  const tokens = s.split(/[\s:：#]+/).filter(Boolean);
  for (let i = tokens.length - 1; i >= 0; i--) {
    if (/\d/.test(tokens[i]) && !/^\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}$/.test(tokens[i])) {
      return tokens[i].replace(/^[.,#-]+|[.,#-]+$/g, '');
    }
  }
  return '';
}

function totalFrom(line) {
  const nums = (normalizeMarks(line).match(/\b\d[\d.,]*/g) || [])
    .map(parseNumber).filter((n) => n > 0);
  return nums.length ? Math.max(...nums) : 0;
}

// A word is one token Tesseract placed on the page, with its box.
export function tsvWords(tsv) {
  const out = [];
  const rows = String(tsv || '').trim().split(/\r?\n/).slice(1);
  for (const row of rows) {
    const c = row.split('\t');
    if (c.length < 12 || c[0] !== '5') continue;
    const text = clean(c[11]);
    if (!text) continue;
    const left = Number(c[6]), top = Number(c[7]), width = Number(c[8]), height = Number(c[9]);
    const conf = Number(c[10]);
    if (!Number.isFinite(left) || !Number.isFinite(top)) continue;
    out.push({ page: +c[1] || 1, block: +c[2] || 1, par: +c[3] || 1, line: +c[4] || 1, text, left, top, width, height, conf });
  }
  return out;
}

// Words grouped into visual lines, left to right. Tesseract's own line order is
// kept inside a page, then pages are read in order.
export function visualLines(tsv) {
  const groups = new Map();
  for (const w of tsvWords(tsv)) {
    const key = `${w.page}:${w.block}:${w.par}:${w.line}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(w);
  }
  const lines = [...groups.values()].map((words) => {
    words.sort((a, b) => a.left - b.left);
    return {
      words,
      top: Math.min(...words.map((w) => w.top)),
      bottom: Math.max(...words.map((w) => w.top + w.height)),
      left: Math.min(...words.map((w) => w.left)),
      text: words.map((w) => w.text).join(' '),
    };
  }).sort((a, b) => a.top - b.top || a.left - b.left);
  // Tesseract sometimes puts the last table column in its own block on the same
  // physical row. Overlapping vertical spans are one row, so the price stays
  // with the drug it belongs to.
  const merged = [];
  for (const line of lines) {
    const last = merged[merged.length - 1];
    if (last && line.top < last.bottom - 2) {
      last.words.push(...line.words);
      last.words.sort((a, b) => a.left - b.left);
      last.text = last.words.map((w) => w.text).join(' ');
      last.bottom = Math.max(last.bottom, line.bottom);
      last.top = Math.min(last.top, line.top);
      last.left = Math.min(last.left, line.left);
    } else merged.push({ ...line });
  }
  return merged;
}

const HEADER = ['barcode', 'code', 'drug name', 'name', 'description', 'item', 'qty', 'quantity', 'unit cost', 'cost', 'batch', 'lot', 'expiry', 'exp', 'sale price', 'price',
  'الباركود', 'باركود', 'الرمز', 'اسم الدواء', 'الصنف', 'الدواء', 'البيان', 'الكمية', 'كمية', 'العدد', 'سعر الشراء', 'الكلفة', 'التكلفة', 'الدفعة', 'رقم الدفعة', 'الانتهاء', 'انتهاء', 'الصلاحية', 'سعر البيع', 'سعر'];

export function looksLikeHeader(text) {
  const f = fold(text);
  const hits = HEADER.filter((h) => f.includes(fold(h)));
  return hits.length >= 3;
}

// Classifies a header word to a column. Arabic "سعر" needs the next word.
function headerKind(word, next) {
  const f = fold(word), n = fold(next || '');
  if (/باركود|barcode|^code$|الرمز/.test(f)) return 'barcode';
  if (/دفعه|batch|^lot$/.test(f)) return 'batch';
  if (/انتهاء|expiry|^exp$|صلاحيه/.test(f)) return 'expiry';
  if (/كميه|qty|quantity|^عدد$/.test(f)) return 'qty';
  if (/شراء|كلفه|تكلفه|cost|purchase/.test(f)) return 'cost';
  if (/بيع|sale|sell|retail/.test(f)) return 'price';
  if (/^سعر$|^price$/.test(f)) return /شراء|cost/.test(n) ? 'cost' : 'price';
  if (/اسم|دواء|صنف|بيان|name|drug|description|item/.test(f)) return 'name';
  return '';
}

// Boundaries between columns, from the header word boxes.
export function columnsFrom(headerLine) {
  const anchors = [];
  headerLine.words.forEach((w, i) => {
    const kind = headerKind(w.text, headerLine.words[i + 1]?.text);
    if (!kind) return;
    anchors.push({ kind, x: w.left + w.width / 2 });
  });
  // A repeated kind (e.g. "Drug name") keeps the widest span; the extra anchor
  // is dropped so rows are not cut in two.
  const seen = new Map();
  for (const a of anchors) {
    if (!seen.has(a.kind)) seen.set(a.kind, a);
  }
  const cols = [...seen.values()].sort((a, b) => a.x - b.x);
  if (cols.length < 3) return null;
  const cuts = cols.slice(1).map((c, i) => (cols[i].x + c.x) / 2);
  return { cols, cuts };
}

function cellFor(word, area) {
  const x = word.left + word.width / 2;
  let i = 0;
  while (i < area.cuts.length && x > area.cuts[i]) i++;
  return area.cols[i].kind;
}

const TOTAL_LINE = /^(grand )?total|المجموع|الاجمالي|الإجمالي|الكلي/;

// Reads a table whose header row is present. This is the path printed invoices
// take; the x positions survive Arabic right-to-left text, where the words come
// back in a different order.
export function parseTable(tsv) {
  const lines = visualLines(tsv);
  const hi = lines.findIndex((l) => looksLikeHeader(l.text));
  if (hi < 0) return { lines: [], warnings: ['no table header'] };
  const area = columnsFrom(lines[hi]);
  if (!area) return { lines: [], warnings: ['no table columns'] };

  const out = [];
  let last = null;
  for (const line of lines.slice(hi + 1)) {
    if (TOTAL_LINE.test(fold(line.text))) break;
    if (looksLikeHeader(line.text)) continue;
    const cells = {};
    for (const w of line.words) {
      const kind = cellFor(w, area);
      (cells[kind] ||= []).push(w);
    }
    const join = (k) => joinWords(cells[k] || []);
    const name = join('name');
    const row = {
      name,
      barcode: clean((cells.barcode || []).map((w) => w.text).join('')).replace(/[^\d]/g, ''),
      qty: parseNumber(join('qty')),
      cost: parseNumber(join('cost')),
      batch: join('batch'),
      expiry: parseDate(join('expiry')),
      price: parseNumber(join('price')),
    };
    if (!name && !row.barcode) continue;
    // A wrapped name (two visual lines) continues the row above.
    if (!row.qty && !row.cost && !row.barcode && last && name) { last.name = clean(`${last.name} ${name}`); continue; }
    if (!row.qty && !row.cost) continue;
    out.push(row);
    last = row;
  }
  return { lines: out, warnings: out.length ? [] : ['table header found, no lines read'] };
}

// Last resort when no header row came through: read numbers off each line.
export function parseLoose(text) {
  const out = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = normalizeMarks(raw).trim();
    if (!line || looksLikeHeader(line) || TOTAL_LINE.test(fold(line))) continue;
    const barcode = (line.match(/\b\d{8,14}\b/) || [])[0] || '';
    const dates = line.match(/\b(?:20\d{2}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}|\d{1,2}[-/.]20\d{2})\b/g) || [];
    const expiry = dates.length ? parseDate(dates[dates.length - 1]) : '';
    const batch = (line.match(/\b[A-Z]{1,4}[-/]?\d{2,6}\b/) || [])[0] || '';
    const nums = (line.replace(barcode, ' ').replace(dates.join(' '), ' ').match(/\d[\d.,]*/g) || [])
      .map(parseNumber).filter((n) => n > 0);
    if (barcode.length < 8 && nums.length < 2) continue;
    const name = line
      .replace(barcode, ' ').replace(dates.join(' '), ' ').replace(batch, ' ')
      .replace(/\d[\d.,]*/g, ' ').replace(/[|;:]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!name || name.length < 2) continue;
    out.push({
      name,
      barcode,
      qty: nums.length >= 3 ? nums[nums.length - 3] : 0,
      cost: nums.length >= 2 ? nums[nums.length - 2] : 0,
      batch,
      expiry,
      price: nums.length >= 1 ? nums[nums.length - 1] : 0,
    });
  }
  return out;
}

function metaKind(word) {
  const f = fold(word);
  if (/supplier|vendor|seller|مجهز|مورد|بائع/.test(f)) return 'supplier';
  if (/invoice|bill|فاتوره|وصل|سند/.test(f)) return 'number';
  if (/date|تاريخ/.test(f)) return 'date';
  return '';
}

// The common printed layout: a row of labels (SUPPLIER / INVOICE NO / DATE) with
// the values underneath, boxes aligned. Reading by x position survives Arabic
// right-to-left labels and OCR joining words.
function metaFields(lines) {
  for (let i = 0; i < lines.length - 1; i++) {
    const anchors = [];
    for (const w of lines[i].words) {
      const kind = metaKind(w.text);
      if (!kind || anchors.some((a) => a.kind === kind)) continue;
      anchors.push({ kind, x: w.left + w.width / 2 });
    }
    if (!anchors.some((a) => a.kind === 'supplier') || !anchors.some((a) => a.kind === 'date')) continue;
    anchors.sort((a, b) => a.x - b.x);
    const cuts = anchors.slice(1).map((a, n) => (anchors[n].x + a.x) / 2);
    const labels = new Set(lines[i].words);
    const cells = {};
    for (const w of [...lines[i].words, ...lines[i + 1].words]) {
      if (labels.has(w)) continue;
      const x = w.left + w.width / 2;
      let at = 0;
      while (at < cuts.length && x > cuts[at]) at++;
      const kind = anchors[at].kind;
      (cells[kind] ||= []).push(w);
    }
    const join = (k) => joinWords(cells[k] || []);
    const supplier = join('supplier');
    const numberText = join('number');
    const date = parseDate(join('date'), { monthYear: false });
    if (!supplier || supplier.length < 2) continue;
    return { supplierName: supplier, number: numberFrom(numberText), date };
  }
  return null;
}

function headerFields(text, tsv) {
  const lines = String(text || '').split(/\r?\n/).map(clean).filter(Boolean);
  const visual = tsv ? visualLines(tsv) : [];
  const meta = visual.length ? metaFields(visual) : null;
  let supplierName = meta?.supplierName || '';
  let number = meta?.number || '';
  let date = meta?.date || '';
  if (!supplierName) {
    const supplierLine = labelLine(lines, LABELS.supplier);
    supplierName = afterLabel(supplierLine, LABELS.supplier);
  }
  if (!number) {
    const all = normalizeMarks(text);
    const code = /\b(INV|BILL|S|PO)[\s-]*([A-Z0-9][A-Z0-9/-]{2,})/i.exec(all);
    if (code) number = `${code[1].toUpperCase()}-${code[2]}`.replace(/-+$/, '');
  }
  if (!number) {
    const numberLine = labelLine(lines, LABELS.number);
    number = numberFrom(afterLabel(numberLine, LABELS.number) || numberLine);
  }
  if (!date) {
    const dateLine = labelLine(lines, LABELS.date);
    date = parseDate(afterLabel(dateLine, LABELS.date) || dateLine, { monthYear: false });
  }
  if (!date) {
    for (const line of lines) { date = parseDate(line, { monthYear: false }); if (date) break; }
  }
  const totalLine = labelLine(lines, LABELS.total);
  let total = totalFrom(afterLabel(totalLine, LABELS.total) || totalLine);
  if (!total) total = 0;
  return { supplierName: supplierName.replace(/[|]+$/, '').trim(), number, date, total };
}

// Main entry: text + optional TSV from Tesseract. Returns fields plus lines and
// warnings, never throws on odd OCR output.
export function parseInvoice(text, tsv) {
  const header = headerFields(text, tsv);
  let table = { lines: [], warnings: [] };
  if (tsv) table = parseTable(tsv);
  let lines = table.lines;
  const warnings = [...table.warnings];
  if (!lines.length) {
    lines = parseLoose(text);
    if (lines.length) warnings.push('read without column positions');
  }
  if (!lines.length) warnings.push('no lines read');
  if (!header.supplierName) warnings.push('supplier not found');
  if (!header.number) warnings.push('invoice number not found');
  if (!header.date) warnings.push('date not found');
  return { ...header, lines, warnings };
}

const arabicCount = (s) => (String(s || '').match(/[\u0600-\u06ff]/g) || []).length;

// Two passes see different things. The English model is better at Latin rows and
// printed sale prices; the combined model is better at Arabic names. Pick the
// invoice's own script for names, and keep the first non-empty number.
export function mergeInvoices(latin, arabic, names) {
  if (!latin) return arabic;
  if (!arabic) return latin;
  const merged = mergeTwo(latin, arabic);
  return names ? takeNames(merged, names) : merged;
}
// Names from the Arabic-only pass, where they hold more Arabic than what the
// mixed passes read. A name is only taken from a line that is plainly the same
// line: the same barcode, or the same quantity, cost or price. Pairing by
// position alone once put one drug's name on another drug's line.
function takeNames(inv, names) {
  const same = (x, y) => Number(x) > 0 && Number(x) === Number(y);
  const used = new Set();
  const lines = inv.lines.map((l) => {
    const codes = [l.barcode, ...(l.codes || [])].filter(Boolean);
    const pick = (fn) => names.lines.find((n) => !used.has(n) && fn(n));
    const other = pick((n) => n.barcode && codes.includes(n.barcode))
      || pick((n) => [['qty', 'qty'], ['cost', 'cost'], ['price', 'price']].filter(([k]) => same(n[k], l[k])).length >= 2);
    if (other) used.add(other);
    if (other?.barcode && String(other.barcode).length >= 8 && !(l.codes || []).includes(other.barcode)) l = { ...l, codes: [...(l.codes || []), other.barcode] };
    const name = String(other?.name || '').replace(/[\u200e\u200f]/g, '').trim();
    return other && arabicCount(name) >= 3 && arabicCount(name) > arabicCount(l.name) ? { ...l, name } : l;
  });
  return { ...inv, lines, supplierName: arabicCount(names.supplierName) > arabicCount(inv.supplierName) + 2 ? names.supplierName : inv.supplierName };
}
function mergeTwo(latin, arabic) {
  const arabicInvoice = arabicCount(arabic.supplierName) > arabicCount(latin.supplierName) + 1
    || arabic.lines.filter((l) => arabicCount(l.name) >= 2).length > latin.lines.filter((l) => arabicCount(l.name) >= 2).length;
  const base = arabicInvoice ? arabic : latin;
  const other = arabicInvoice ? latin : arabic;
  const baseLines = base.lines.length ? base.lines : other.lines;
  const lines = baseLines.map((a, i) => {
    const b = other.lines[i] || {};
    // Every pass's reading of the barcode is kept: one misread digit in the
    // chosen pass must not hide a drug the other pass read correctly.
    const codes = [...new Set([a.barcode, b.barcode, ...(a.codes || []), ...(b.codes || [])].map((c) => String(c || '')).filter((c) => c.length >= 8))];
    return {
      codes,
      name: arabicInvoice && arabicCount(b.name) > arabicCount(a.name) ? b.name : (a.name || b.name || ''),
      barcode: String(a.barcode || '').length >= 8 ? a.barcode : (String(b.barcode || '').length >= 8 ? b.barcode : (a.barcode || b.barcode || '')),
      qty: a.qty || b.qty || 0,
      cost: a.cost || b.cost || 0,
      price: a.price || b.price || 0,
      batch: a.batch || b.batch || '',
      expiry: a.expiry || b.expiry || '',
    };
  });
  return {
    supplierName: base.supplierName || other.supplierName || '',
    number: base.number || other.number || '',
    date: base.date || other.date || '',
    total: base.total || other.total || 0,
    lines,
    warnings: [...new Set([...(base.warnings || []), ...(other.warnings || [])])],
  };
}
