// GS1 barcode parsing for medicine packs.
// The 2D DataMatrix on a box holds the product code (GTIN), expiry, batch and
// serial, e.g. "01062810011000151727063010PN2511" + GS + "21X7Q9". We accept:
//   - raw scans with the GS separator (camera scans keep it)
//   - raw scans where the separator was lost (most USB scanners in keyboard mode)
//   - the printed form "(01)06281001100015(17)270630(10)PN2511"
//   - symbology prefixes such as "]d2" or "]C1"

const GS = '\x1D';

// Application identifiers we read. len = fixed length; max = variable, up to max.
const AIS = {
  '00': { len: 18 }, '01': { len: 14 }, '02': { len: 14 },
  '10': { max: 20 }, '11': { len: 6 }, '13': { len: 6 }, '15': { len: 6 }, '16': { len: 6 }, '17': { len: 6 },
  '21': { max: 20 }, '22': { max: 20 }, '30': { max: 8 }, '37': { max: 8 },
  '240': { max: 30 }, '241': { max: 30 }, '710': { max: 20 }, '711': { max: 20 }, '712': { max: 20 }, '713': { max: 20 }, '714': { max: 20 },
};
const DATE_AIS = new Set(['11', '13', '15', '16', '17']);

const aiAt = (s, i) => (AIS[s.substr(i, 2)] ? s.substr(i, 2) : AIS[s.substr(i, 3)] ? s.substr(i, 3) : null);

export function gtinValid(code) {
  if (!/^\d{8}$|^\d{12,14}$/.test(code)) return false;
  const digits = code.split('').map(Number);
  const check = digits.pop();
  const sum = digits.reverse().reduce((s, d, i) => s + d * (i % 2 === 0 ? 3 : 1), 0);
  return (10 - (sum % 10)) % 10 === check;
}

// GS1 YYMMDD → "YYYY-MM-DD". Day 00 means the last day of the month.
export function gs1Date(v) {
  if (!/^\d{6}$/.test(v)) return null;
  const yy = Number(v.slice(0, 2)), mm = Number(v.slice(2, 4));
  let dd = Number(v.slice(4, 6));
  if (mm < 1 || mm > 12) return null;
  const nowYY = new Date().getFullYear() % 100, century = Math.floor(new Date().getFullYear() / 100) * 100;
  const diff = yy - nowYY;
  const year = century + yy + (diff >= 51 ? -100 : diff <= -50 ? 100 : 0);
  const last = new Date(year, mm, 0).getDate();
  if (dd === 0) dd = last;
  if (dd > last) return null;
  return `${year}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
}

function valueOk(ai, v) {
  if (ai === '01' || ai === '02') return gtinValid(v);
  if (DATE_AIS.has(ai)) return !!gs1Date(v);
  if (AIS[ai].len) return /^\d+$/.test(v);
  return v.length > 0;
}

// Parses a GS-less run of fields. Variable-length fields have no end marker,
// so we try each possible end and keep the one whose remainder parses cleanly,
// preferring splits where the next field is a checkable one (a valid date or GTIN).
function parseRun(s, seen = new Set()) {
  if (!s) return [];
  const ai = aiAt(s, 0); if (!ai || seen.has(ai)) return null;
  const spec = AIS[ai], body = s.slice(ai.length);
  if (spec.len) {
    const v = body.slice(0, spec.len);
    if (v.length !== spec.len || !valueOk(ai, v)) return null;
    const rest = parseRun(body.slice(spec.len), new Set([...seen, ai]));
    return rest && [[ai, v], ...rest];
  }
  const maxEnd = Math.min(spec.max, body.length);
  let fallback = null;
  for (let end = 1; end <= maxEnd; end++) {
    const v = body.slice(0, end), tail = body.slice(end);
    if (!tail) { fallback ||= [[ai, v]]; break; }
    const next = aiAt(tail, 0); if (!next) continue;
    const rest = parseRun(tail, new Set([...seen, ai]));
    if (!rest) continue;
    if (AIS[next].len) return [[ai, v], ...rest]; // strong: next field validated by format
    fallback ||= [[ai, v], ...rest];
  }
  return fallback;
}

// Returns { gtin, ean, batch, expiry, serial, fields } or null if the text is not GS1.
export function parseGS1(raw) {
  if (raw == null) return null;
  let s = String(raw).trim().replace(/^\][A-Za-z]\d/, '');
  let fields = [];
  if (/^\(\d{2,4}\)/.test(s)) {
    const re = /\((\d{2,4})\)([^(]*)/g; let m;
    while ((m = re.exec(s))) fields.push([m[1], m[2].replace(/\x1D/g, '').trim()]);
  } else {
    s = s.replace(/^\x1D+/, '');
    if (!/^\d{2}/.test(s)) return null;
    for (const part of s.split(GS)) {
      const run = parseRun(part, new Set(fields.map((f) => f[0])));
      if (!run) return null;
      fields.push(...run);
    }
  }
  const get = (ai) => fields.find((f) => f[0] === ai)?.[1];
  const gtin = get('01') || get('02');
  // A plain 13/14-digit product barcode would also "parse" as nothing useful: insist on a GTIN
  // plus at least one more field, so ordinary EAN-13 scans are left alone.
  if (!gtin || !gtinValid(gtin) || fields.length < 2) return null;
  const expRaw = get('17');
  return {
    gtin,
    ean: gtin.startsWith('0') ? gtin.slice(1) : gtin,
    batch: get('10') || '',
    expiry: (expRaw && gs1Date(expRaw)) || '',
    serial: get('21') || '',
    fields,
  };
}

// The product code to store/look up for any scan: the EAN-13 for GS1 packs, else the scan itself.
export const productCode = (raw) => parseGS1(raw)?.ean ?? String(raw ?? '').trim();

// Normalises numeric product codes so EAN-13, UPC-A and GTIN-14 of the same item compare equal.
export const normCode = (c) => {
  const s = String(c ?? '').trim();
  return /^\d{8}$|^\d{12,14}$/.test(s) ? s.padStart(14, '0') : s;
};
