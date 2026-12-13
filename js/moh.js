// The Iraqi Ministry of Health's published medicines list (Health Insurance
// Medicines List 2025: brand, maker, pack, form and the Ministry's price per
// pack in IQD). Loaded only when someone types in the add-drug form, so the
// till never pays for it at start-up.
import { norm } from './i18n.js';

let list = null, loading = null;
export function loadMoh() {
  if (list) return Promise.resolve(list);
  loading ||= fetch('data/moh-drugs-2025.json')
    .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
    .then((doc) => {
      list = doc.rows.map(([code, generic, trade, company, pack, form, price]) => ({
        code, generic, trade, company, pack, form, price, key: norm(`${trade} ${generic}`),
      }));
      list.source = doc.source;
      return list;
    })
    .catch((e) => { loading = null; throw e; });
  return loading;
}

// Best matches for what was typed: brand names that start with it first, then
// brand or ingredient names that contain it.
export function searchMoh(rows, q, limit = 6) {
  const nq = norm(q);
  if (nq.length < 3) return [];
  const out = [];
  for (const r of rows) {
    const trade = norm(r.trade);
    const score = trade.startsWith(nq) ? 3 : trade.includes(' ' + nq) ? 2 : r.key.includes(nq) ? 1 : 0;
    if (score) out.push({ r, score });
  }
  return out.sort((a, b) => b.score - a.score || a.r.price - b.r.price).slice(0, limit).map((x) => x.r);
}

// The ingredient part of the Ministry's generic text, without strength, salt
// notes or dosage form: "Amlodipine ( as besylate ) 5 mg tablet" → "Amlodipine".
export function ingredientOf(generic) {
  const cleanPart = (p) => p
    .replace(/\([^)]*\)/g, ' ')
    .split(/\s+\d/)[0]
    .replace(/\b(tablets?|capsules?|tab|cap|f\.?c\.?|film|coated|scored|oral|vial|ampoule|amp|inj\.?|injection|syrup|suspension|cream|ointment)\b.*$/i, '')
    .replace(/\s+/g, ' ').trim();
  return String(generic || '').split(/\s*\+\s*/).map(cleanPart).filter(Boolean).join(' + ');
}

// The app's 3D pack shape for the Ministry's dosage form.
export function packForm(form) {
  const f = String(form || '').toLowerCase();
  if (/inhal/.test(f)) return 'inhaler';
  if (/spray/.test(f)) return 'spray';
  if (/cream|ointment|gel|paste/.test(f)) return 'tube';
  if (/vial|amp|pen|cartridge|inj/.test(f)) return 'pen';
  if (/syrup|susp|drop|solution|lotion|liquid|elixir/.test(f)) return 'bottle';
  return 'box';
}
